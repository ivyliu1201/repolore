"""Coordinate one selected project, its model sessions and its workspace operations."""
from contextlib import closing, contextmanager
import json
from pathlib import Path

from app.agent.session import AgentSession, ModelStopped, SendingNotConfirmed, answer_result
from app.agent.disclosure import merge_sent
from app.agent.schema import ANSWER_SCHEMA
from app.agent.progress import QuestionProgress
from app.agent.prompt_loader import load_prompt
from app.agent.explanations import file_explanation, node_prompt, structural_explanation
from app.questions import validate_question
from app.repository import Repository, validate_database
from app.source_policy import ExclusionPolicy
from app.storage import Storage
from app.source_tools import SourceTools
from app.settings import resolve_model
from app.workspace.cache import ExplanationCache
from app.workspace.knowledge import question_knowledge
from app.workspace.readers import read_source, read_conversation, read_disclosures
from app.workspace.catalog import ProjectCatalog


class WebProject:
    def __init__(self, repository, database, backend=None, backend_factory=None):
        self.repository = Repository(repository)
        self.database = Path(database)
        validate_database(self.repository.root, self.database)
        self.session = AgentSession(self.repository.root, self.database, backend)
        self._general = None
        self._backend_factory = backend_factory or (lambda: backend)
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

    def read_disclosures(self, request):
        return read_disclosures(self.repository.root, self.database)

    def ask(self, request):
        question, message_id = validate_question(request)
        current = self.project()
        if not current['sending_confirmed']:
            raise SendingNotConfirmed()
        selected = next((n for n in current['nodes'] if n['id'] == request.get('node')), None)
        context = {key: selected[key] for key in ('id', 'type', 'name', 'path', 'line', 'end_line') if key in selected} if selected else None
        if context:
            context['commit'] = selected.get('evidence_commit', current['commit'])
        with Storage(self.database) as store:
            message = store.begin_message(self.saved_conversation['id'], message_id, question, context,
                                          self.repository.head(), request.get('model'), request.get('reasoning_effort'))
        if message['status'] == 'complete':
            answer = ExclusionPolicy(current['exclusions']).mark_evidence(message['answer'])
            return {'answer': answer, 'model': message['model'], 'reasoning_effort': message['reasoning_effort'], 'message_id': message_id,
                    'status': 'complete', 'project': current}
        context = message['context']
        prefix = load_prompt('chat-context', type=context['type'], name=context['name'], commit=context['commit']) if context else ''
        with self.session.timings.measure('knowledge', commit=current['commit']) as timing:
            knowledge = question_knowledge(question, current, self.cache.explanations, current['overview'], context)
            timing.update(related_nodes=len((knowledge or {}).get('related_knowledge', [])),
                          characters=len(json.dumps(knowledge, ensure_ascii=False)) if knowledge else 0)
        self.active_message = message_id
        try:
            if current['commit'] and current['needs_index']:
                self.catalog.refresh(current, self.session.timings)
            answer = self.session.ask('chat', prefix + question, model=request.get('model'), reasoning_effort=request.get('reasoning_effort'),
                                      progress=QuestionProgress(self.database, message_id, message['updated_at']),
                                      knowledge=knowledge, reference=message_id)
            with Storage(self.database) as store:
                store.finish_message(self.saved_conversation['id'], message_id, answer=answer, model=self.session.model)
            return {'answer': answer, 'model': self.session.model, 'reasoning_effort': self.session.reasoning_effort, 'message_id': message_id,
                    'status': 'complete', 'project': self.project()}
        except Exception as error:
            with Storage(self.database) as store:
                store.finish_message(self.saved_conversation['id'], message_id, model=self.session.model,
                                     error=str(error) if isinstance(error, ModelStopped) else
                                     getattr(self.session.backend, 'resume_error', None) or str(error))
            raise
        finally:
            self.active_message = None

    def continue_answer(self, request):
        current = self.project()
        if not current['sending_confirmed']:
            raise SendingNotConfirmed()
        conversation_id = self.saved_conversation['id']
        message_id = request.get('message_id')
        with Storage(self.database) as store:
            message = store.latest_message(conversation_id)
            if not message or message['id'] != message_id or message['status'] != 'complete':
                raise ValueError('只能繼續查證最新且已完成的回答')
            previous = message['answer']
            revision = message['commit']
            if not previous or previous.get('sent', {}).get('limit_reached') is not True:
                raise ValueError('此回答未達送出上限')
            if revision != current['head'] or revision != current['commit']:
                raise ValueError('專案版本已變更，請重新提問')
            carried = store.carried_reads(str(self.repository.root), revision, message_id)
            self.catalog.check_read_paths(previous, current, carried)
            paths = {item['path'] for item in current['files']} - {item['path'] for item in carried}
            data = dict(question=message['question'], carried=carried,
                        answer={key: previous[key] for key in ANSWER_SCHEMA['properties']
                                if key in previous and key != 'unread'},
                        unread=[item for item in previous.get('unread', []) if item['path'] in paths])
            prompt = load_prompt('chat-continue', data=json.dumps(data, ensure_ascii=False))
            attempt = store.begin_continuation(message)
        self.active_message = message_id
        try:
            answer = self.session.ask('chat', prompt, revision=revision, carried=carried, reference=message_id,
                                      progress=QuestionProgress(self.database, message_id, attempt),
                                      model=request.get('model'), reasoning_effort=request.get('reasoning_effort'))
            answer['sent'] = merge_sent(previous['sent'], answer['sent'])
            answer['request'] = previous.get('request', message['question'])
            with Storage(self.database) as store:
                store.finish_continuation(conversation_id, message_id, answer, self.session.model,
                                          self.session.reasoning_effort)
        except Exception as error:
            with Storage(self.database) as store:
                store.fail_continuation(conversation_id, message_id, str(error) or '繼續查證失敗')
            raise
        finally:
            self.active_message = None
        return {'answer': answer, 'model': self.session.model, 'reasoning_effort': self.session.reasoning_effort,
                'message_id': message_id, 'status': 'complete', 'project': current}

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

    def load_explanations(self, revision):
        if not isinstance(revision, str) or not revision:
            raise ValueError('指定 commit 尚未建立索引')
        source = SourceTools(self.repository.root, self.database, revision)
        catalog = source.snapshot['nodes']
        with self.session.timings.measure('cache', commit=revision) as timing:
            reused = self.reuse_explanations(source)
            self._save_local_explanations(source, 'rules', structural_explanation)
            self._save_local_explanations(source, 'derived',
                                          lambda node, tools: file_explanation(node, tools, self.cache.explanations))
            answers = self.cached_answers(revision)
            pending = [node['id'] for node in self.cache.pending_nodes(revision, catalog)]
            pending_ids = set(pending)
            for item in answers:
                item['answer'] = source.policy.mark_evidence(item['answer'])
                if item['node'] in pending_ids:
                    item['needs_style_refresh'] = True
            timing.update(reused=len(reused), hits=len(answers), total=len(catalog),
                          files=len(source.snapshot['files']),
                          bytes=sum(entry['size'] for entry in source.snapshot['files'].values()))
        return {'answers': answers, 'total': len(catalog), 'pending': pending}

    def _save_local_explanations(self, source, provenance, explain):
        generated = []
        failed = 0
        with self.session.timings.measure('validation', commit=source.revision, provenance=provenance) as timing:
            for node in source.snapshot['nodes']:
                if (source.revision, node['id']) in self.cache.records:
                    continue
                result = explain(node, source)
                if not result:
                    continue
                failed += len(result['errors'])
                for item in result['answers']:
                    item['answer'] = answer_result(item['answer'], node_prompt(node), source.snapshot)
                    generated.append(item)
            timing.update(completed=len(generated), failed=failed)
        if generated:
            self.save_explanations(source.revision, generated, source, provenance=provenance)

    def stop_model(self):
        return (self._general or self.session).stop()

    @contextmanager
    def _general_session(self):
        # A separate session keeps general descriptions from inheriting or rewriting chat history.
        with closing(AgentSession(self.repository.root, self.database, self._backend_factory())) as session:
            self._general = session
            try:
                yield session
            finally:
                self._general = None

    def dispatch(self, request):
        action = request.get('action')
        effort = request.get('reasoning_effort')
        if effort is not None and (not isinstance(effort, str) or not effort):
            raise ValueError('推理程度必須是支援的文字選項')
        if action == 'project':
            return {'project': self.project()}
        if action == 'exclusions':
            return {'project': self.catalog.update_exclusions(request.get('patterns'))}
        if action == 'consent':
            if request.get('accepted') is not True:
                raise ValueError('請明確確認送出告知')
            with Storage(self.database) as store:
                store.confirm_sending(str(self.repository.root))
            return {'project': self.project()}
        if action == 'disclosures_clear':
            with Storage(self.database) as store:
                store.clear_disclosures(str(self.repository.root))
            return self.read_disclosures(request)
        if action == 'disclosures':
            return self.read_disclosures(request)
        if action == 'explanations':
            return self.load_explanations(request.get('commit'))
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
            if 'refresh_overview' in request:
                raise ValueError('請改用建立功能地圖')
            current = self.catalog.refresh(self.project(), self.session.timings, retry_parser=request.get('retry_parser'))
            return {'project': current}
        if action == 'map':
            rebuild = request.get('rebuild', False)
            if not isinstance(rebuild, bool):
                raise ValueError('rebuild 必須是布林值')
            continue_ = request.get('continue', False)
            if not isinstance(continue_, bool):
                raise ValueError('continue 必須是布林值')
            current = self.project()
            if not continue_:
                current = self.catalog.refresh(current, self.session.timings)
            return {'project': self.catalog.build_map(current, self._general_session, rebuild=rebuild, continue_=continue_,
                                                      model=request.get('model'), reasoning_effort=effort)}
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
                if selected.get('implementation_changed'):
                    question += (f"\n此功能的入口與 evidence 僅適用於舊版 {selected['evidence_commit']}。"
                                 "請重新查證目前版本，不可沿用舊路徑與行號作為依據。")
                with self._general_session() as general:
                    answer = general.ask('explain', question, revision=revision, model=request.get('model'),
                                         reasoning_effort=effort, reference=selected['id'])
                    self.save_explanations(revision, [{'node': selected['id'], 'answer': answer}], source, session=general)
            record = self.cache.records[key]
            result = {field: record[field] for field in ('answer', 'model', 'reasoning_effort')}
            result['answer'] = source.policy.mark_evidence(result['answer'])
            if self.cache.needs_style_refresh(revision, selected):
                result['needs_style_refresh'] = True
            return result
        if action == 'source':
            return self.read_source(request)
        if action == 'ask_continue':
            return self.continue_answer(request)
        if action == 'ask':
            return self.ask(request)
        raise ValueError('不支援的操作')

    def is_alive(self):
        return not self.closed

    def close(self):
        self.closed = True
        self.session.close()

    def read_source(self, request):
        return read_source(self.repository.root, self.database, request)
