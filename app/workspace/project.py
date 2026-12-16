"""Coordinate one selected project, its model sessions and its workspace operations."""
from contextlib import closing, contextmanager
import json
import threading
from pathlib import Path

from app.agent.preparation import Preparation
from app.agent.session import AgentSession, answer_result
from app.agent.progress import QuestionProgress
from app.agent.prompt_loader import load_prompt
from app.agent.explanations import (node_prompt, preparation_groups,
                                    structural_explanation, file_explanation)
from app.questions import validate_question
from app.repository import Repository, validate_database
from app.storage import Storage
from app.source_tools import SourceTools
from app.settings import resolve_model
from app.workspace.cache import ExplanationCache
from app.workspace.knowledge import question_knowledge
from app.workspace.readers import read_source, read_conversation
from app.workspace.catalog import ProjectCatalog


class WebProject:
    def __init__(self, repository, database, backend=None, preparation_backend_factory=None):
        self.repository = Repository(repository)
        self.database = Path(database)
        validate_database(self.repository.root, self.database)
        self.session = AgentSession(self.repository.root, self.database, backend)
        self._backend_factory = preparation_backend_factory or (lambda: backend)
        self.preparation = Preparation(self.repository.root, self.database, self._backend_factory)
        self._turn_lock = threading.Lock()
        self._turns = {}
        self._active = None
        self._interrupt = None
        self.active_message = None
        with Storage(self.database) as store:
            self.saved_conversation = store.current_conversation(str(self.repository.root))
            store.interrupt_messages(self.saved_conversation['id'])
        self.session.restore(self.saved_conversation['thread_id'], self.save_thread, self.save_model)
        self.catalog = ProjectCatalog(self.repository, self.database)
        self.cache = ExplanationCache(self.database.with_suffix('.explanations.json'), self.session.timings)
        self.closed = False
        self.explanations_path = self.cache.explanations_path
        self.explanations = self.cache.explanations
        self.catalog.reconcile()

    @property
    def overview(self):
        return self.catalog.overview

    @property
    def overview_path(self):
        return self.catalog.overview_path

    def save_thread(self, thread_id):
        with Storage(self.database) as store:
            store.save_thread(self.saved_conversation['id'], thread_id)

    def save_model(self, model):
        with Storage(self.database) as store:
            store.save_model(self.saved_conversation['id'], model, self.active_message, self.session.reasoning_effort)

    def conversation(self):
        result = read_conversation(self.repository.root, self.database)['conversation']
        result['resume_error'] = getattr(self.session.backend, 'resume_error', None)
        return result

    def read_conversation(self, request):
        return {'conversation': self.conversation()}

    def ask(self, request):
        question, message_id = validate_question(request)
        current = self.project()
        selected = next((n for n in current['nodes'] if n['id'] == request.get('node')), None)
        context = {key: selected[key] for key in ('id', 'type', 'name', 'path', 'line', 'end_line') if key in selected} if selected else None
        if context:
            context['commit'] = current['commit']
        with Storage(self.database) as store:
            message = store.begin_message(self.saved_conversation['id'], message_id, question, context,
                                          self.repository.head(), request.get('model'), request.get('reasoning_effort'))
        if message['status'] == 'complete':
            return {'answer': message['answer'], 'model': message['model'], 'reasoning_effort': message['reasoning_effort'], 'message_id': message_id,
                    'status': 'complete', 'project': current}
        context = message['context']
        prefix = load_prompt('chat-context', type=context['type'], name=context['name'], commit=context['commit']) if context else ''
        with self.session.timings.measure('knowledge', commit=current['commit']) as timing:
            knowledge = question_knowledge(question, current, self.cache.explanations, self.catalog.overview, context)
            timing.update(related_nodes=len((knowledge or {}).get('related_knowledge', [])),
                          characters=len(json.dumps(knowledge, ensure_ascii=False)) if knowledge else 0)
        self.active_message = message_id
        try:
            answer = self.session.ask('chat', prefix + question, model=request.get('model'), reasoning_effort=request.get('reasoning_effort'),
                                      progress=QuestionProgress(self.database, message_id, message['updated_at']), knowledge=knowledge)
            with Storage(self.database) as store:
                store.finish_message(self.saved_conversation['id'], message_id, answer=answer, model=self.session.model)
            return {'answer': answer, 'model': self.session.model, 'reasoning_effort': self.session.reasoning_effort, 'message_id': message_id,
                    'status': 'complete', 'project': self.project()}
        except Exception as error:
            with Storage(self.database) as store:
                store.finish_message(self.saved_conversation['id'], message_id, model=self.session.model,
                                     error=getattr(self.session.backend, 'resume_error', None) or str(error))
            raise
        finally:
            self.active_message = None

    def project(self):
        return self.catalog.state()

    def save_explanations(self, revision, answers, source=None, provenance='model', analysis_paths=None, session=None):
        if session is None:
            session = self.session
        if analysis_paths is None:
            analysis_paths = getattr(session, 'analysis_paths', ())
        self.cache.save(revision, answers, source, model=session.model,
                        reasoning_effort=session.reasoning_effort, provenance=provenance,
                        analysis_paths=analysis_paths)

    def cached_answers(self, revision):
        return self.cache.cached_answers(revision)

    def reuse_explanations(self, source):
        reused = self.cache.revalidated_answers(source)
        if reused:
            self.save_explanations(source.revision, reused, source, provenance='revalidated')
        return reused

    def queue_preparation(self, request_id):
        # Register before submitting work so an earlier-running read can cancel it.
        with self._turn_lock:
            self._turns[request_id] = threading.Event()

    def yield_preparation(self, target=None):
        with self._turn_lock:
            if target is None:
                target = self._active
            cancelled = self._turns.get(target)
            if cancelled is None or cancelled.is_set():
                return
            cancelled.set()
            if target == self._active:
                self._interrupt = threading.Thread(target=self.preparation.interrupt,
                                                   args=(self._done,), daemon=True)
                self._interrupt.start()

    @contextmanager
    def _preparation_turn(self, request_id):
        with self._turn_lock:
            # In-process callers dispatch directly, without the worker's queue.
            cancelled = self._turns.setdefault(request_id, threading.Event())
            self._active = request_id
            self._done = threading.Event()
        try:
            yield cancelled
        finally:
            with self._turn_lock:
                self._done.set()
                del self._turns[request_id]
                self._active = None
                interrupt, self._interrupt = self._interrupt, None
            if interrupt:
                interrupt.join()

    def prepare(self, request, cancelled=None):
        source = SourceTools(self.repository.root, self.database, request['commit'])
        catalog = source.snapshot['nodes']
        priority = request.get('priority_node')
        if priority is not None and (not isinstance(priority, str) or not any(n['id'] == priority for n in catalog)):
            raise ValueError('無效的優先節點')
        # Cache-only load avoids a round trip per file on complete reopen.
        if request.get('cached_only'):
            with self.session.timings.measure('cache', commit=source.revision) as timing:
                reused = self.reuse_explanations(source)
                cached = self.cache.cached_answers(source.revision)
                missing = self.cache.pending_nodes(source.revision, catalog)
                pending_ids = {node['id'] for node in missing}
                for item in cached:
                    if item['node'] in pending_ids:
                        item['needs_style_refresh'] = True
                timing.update(reused=len(reused), hits=len(cached),
                              total=len(catalog), files=len(source.snapshot['files']),
                              bytes=sum(entry['size'] for entry in source.snapshot['files'].values()))
            return {'answers': cached, 'errors': [],
                    'total': len(catalog), 'pending': [n['id'] for n in missing],
                    'next': [n['id'] for group in preparation_groups(missing, source.snapshot, priority) for n in group]}
        excluded = request.get('exclude', [])
        if not isinstance(excluded, list) or any(not isinstance(n, str) for n in excluded):
            raise ValueError('無效的排除節點清單')
        missing = self.cache.pending_nodes(source.revision, (n for n in catalog if n['id'] not in excluded))
        generated = []
        with self.session.timings.measure('validation', commit=source.revision, provenance='rules') as timing:
            for node in missing:
                structural = structural_explanation(node, source)
                if structural and structural['answers']:
                    item = structural['answers'][0]
                    item['answer'] = answer_result(item['answer'], node_prompt(node), source.snapshot)
                    generated.append(item)
            timing.update(completed=len(generated), failed=0)
        if generated:
            self.save_explanations(source.revision, generated, source, provenance='rules')
            missing = self.cache.pending_nodes(source.revision, missing)
        groups = preparation_groups(missing, source.snapshot, priority)
        nodes = [node for group in groups for node in group]
        result = {'answers': [], 'errors': []}
        self.preparation.catalog = getattr(self.session.backend, 'catalog', None)
        cancelled = cancelled or threading.Event()
        if nodes and not cancelled.is_set():
            for part, paths in self.preparation.run(groups, source.revision, request.get('model'), request.get('reasoning_effort'), cancelled):
                if part['answers']:
                    self.save_explanations(source.revision, part['answers'], source, analysis_paths=paths)
                result['answers'].extend(part['answers'])
                result['errors'].extend(part['errors'])
        if cancelled.is_set():
            result['errors'] = []
            result['interrupted'] = True
        derived = []
        with self.session.timings.measure('validation', commit=source.revision, provenance='derived') as timing:
            for node in catalog:
                if (source.revision, node['id']) in self.cache.explanations or node['id'] in excluded:
                    continue
                explanation = file_explanation(node, source, self.cache.explanations)
                if explanation and explanation['answers']:
                    item = explanation['answers'][0]
                    item['answer'] = answer_result(item['answer'], node_prompt(node), source.snapshot)
                    derived.append(item)
            timing.update(completed=len(derived), failed=0)
        if derived:
            self.save_explanations(source.revision, derived, source, provenance='derived')
        remaining = self.cache.pending_nodes(source.revision, missing)
        pending = remaining if cancelled.is_set() else [n for n in remaining if n not in nodes]
        if not nodes and not generated and not derived:
            result['errors'].extend({'node': n['id'], 'error': '所需的成員說明尚未通過驗證，請重試未完成說明。'} for n in pending)
        return {**result, 'answers': generated + result['answers'] + derived, 'total': len(catalog),
                'attempted': [item['node'] for item in generated + derived] + [n['id'] for n in nodes],
                'pending': [n['id'] for n in pending],
                'next': [n['id'] for group in preparation_groups(remaining, source.snapshot, priority) for n in group]}

    def _general_session(self):
        # A separate session keeps general descriptions from inheriting or rewriting chat history.
        return closing(AgentSession(self.repository.root, self.database, self._backend_factory()))

    def dispatch(self, request):
        if request.get('action') == 'prepare' and not request.get('cached_only'):
            with self._preparation_turn(request.get('id', object())) as cancelled:
                return self._dispatch(request, cancelled)
        return self._dispatch(request)

    def _dispatch(self, request, cancelled=None):
        action = request.get('action')
        effort = request.get('reasoning_effort')
        if effort is not None and (not isinstance(effort, str) or not effort):
            raise ValueError('推理程度必須是支援的文字選項')
        if action == 'project':
            return {'project': self.project()}
        if action == 'prepare':
            return self.prepare(request, cancelled)
        if action == 'conversation':
            return {'conversation': self.conversation()}
        if action == 'conversation_new':
            with Storage(self.database) as store:
                self.saved_conversation = store.new_conversation(str(self.repository.root))
            self.session.reset()
            self.session.restore(None, self.save_thread, self.save_model)
            return {'conversation': self.conversation()}
        if action == 'models':
            return {'models': self.session.list_models(), 'default': resolve_model()}
        if action == 'index':
            current = self.project()
            with self._general_session() as general:
                refreshed = self.catalog.refresh(current, general, refresh_overview=request.get('refresh_overview') is True,
                                                 retry_parser=request.get('retry_parser'), model=request.get('model'),
                                                 reasoning_effort=effort)
            if refreshed:
                current = self.project()
            return {'project': current}
        if action == 'explain':
            revision = request['commit']
            if 'refresh' in request and not isinstance(request['refresh'], bool):
                raise ValueError('更新旗標必須是布林值')
            refresh = request.get('refresh') is True
            if refresh and revision != self.repository.head():
                raise ValueError('僅可更新目前版本的單一節點')
            source = SourceTools(self.repository.root, self.database, revision)
            selected = next((n for n in source.snapshot['nodes'] if n['id'] == request.get('node')), None)
            if selected is None:
                raise ValueError('指定節點不在此版本中')
            key = (revision, selected['id'])
            if refresh or key not in self.cache.records:
                question = node_prompt(selected)
                with self._general_session() as general:
                    answer = general.ask('explain', question, revision=revision, model=request.get('model'),
                                         reasoning_effort=effort)
                    self.save_explanations(revision, [{'node': selected['id'], 'answer': answer}], source, session=general)
            record = self.cache.records[key]
            result = {field: record[field] for field in ('answer', 'model', 'reasoning_effort')}
            if self.cache.needs_style_refresh(revision, selected):
                result['needs_style_refresh'] = True
            return result
        if action == 'source':
            return self.read_source(request)
        if action == 'ask':
            return self.ask(request)
        raise ValueError('不支援的操作')

    def is_alive(self):
        return not self.closed

    def close(self):
        self.closed = True
        self.preparation.close()
        self.session.close()

    def read_source(self, request):
        return read_source(self.repository.root, self.database, request)
