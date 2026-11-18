"""Coordinate commit-scoped analysis and validated results."""
from pathlib import Path
from contextlib import contextmanager
import json
import tempfile
from app.graph import add_features
from app.indexer import index_repository, status_summary
from app.repository import Repository
from app.storage import Storage
from app.source_tools import SourceTools
from app.settings import resolve_model
from .codex_backend import CodexBackend
from .validation import CandidateValidationError, validate_answer, reading_context
from .models import validate_effort
from .prompt_loader import load_prompt
from .explanations import node_prompt, validate_explanations, preparation_prompt, expand_preparation
from .telemetry import Timings


def answer_result(answer, question, snapshot):
    evidence = [{**item, 'status': claim['status'], 'claim': claim['text']}
                for claim in answer['claims'] for item in claim['evidence']]
    evidence.extend({**item, 'status': 'Inferred', 'symbol': candidate['symbol'], 'claim': candidate['reason']}
                    for candidate in answer['candidates'] for item in candidate['evidence'])
    return {'root': snapshot['root'], 'request': question, **answer,
            'evidence': evidence, 'coverage': status_summary(snapshot), 'reading': reading_context(answer, snapshot)}


class AgentSession:
    def __init__(self, repository, database, backend=None):
        self.repository = Repository(repository)
        self.database = database
        self.backend = backend
        self.timings = Timings(database)
        self.thread_id = None
        self.on_thread = None
        self.on_model = None
        self._temporary = tempfile.TemporaryDirectory(prefix="pua-session-")

    def get_backend(self):
        if self.backend is None:
            self.backend = CodexBackend(self._temporary.name)
            self.backend.thread_id = self.thread_id
        self.backend.on_thread = self.on_thread
        self.backend.on_model = self.on_model
        return self.backend

    def restore(self, thread_id, on_thread, on_model):
        self.thread_id, self.on_thread, self.on_model = thread_id, on_thread, on_model
        if self.backend is not None:
            self.backend.thread_id = thread_id
            self.backend.on_thread = on_thread
            self.backend.on_model = on_model

    def reset(self):
        self.thread_id = None
        if self.backend is not None:
            self.backend.reset()
        self._temporary.cleanup()
        self._temporary = tempfile.TemporaryDirectory(prefix="pua-session-")
        if self.backend is not None and hasattr(self.backend, "cwd"):
            self.backend.cwd = self._temporary.name

    @contextmanager
    def isolated(self):
        """Suspend chat while generating reusable content in a fresh SDK thread.

        The worker serializes foreground operations. Keep chat evidence and its
        persisted thread intact, including when analysis or validation fails.
        """
        backend = self.get_backend()
        attributes = ('thread_id', 'thread', 'revision', 'model', 'reasoning_effort',
                      'default_effort', 'resume_error', 'cwd', 'on_thread', 'on_model')
        saved = {name: getattr(backend, name) for name in attributes if hasattr(backend, name)}
        original = self._temporary, self.thread_id, self.on_thread, self.on_model
        close = getattr(backend, 'close', lambda: None)
        close()
        self._temporary = tempfile.TemporaryDirectory(prefix='pua-analysis-')
        self.thread_id = self.on_thread = self.on_model = None
        backend.thread_id = None
        backend.thread = None
        if hasattr(backend, 'cwd'):
            backend.cwd = self._temporary.name
        try:
            yield
        finally:
            try:
                close()
            finally:
                self._temporary.cleanup()
                self._temporary, self.thread_id, self.on_thread, self.on_model = original
                for name, value in saved.items():
                    setattr(backend, name, value)

    def list_models(self):
        return self.get_backend().list_models()

    @property
    def model(self):
        return getattr(self.backend, 'model', None)

    @property
    def reasoning_effort(self):
        return getattr(self.backend, 'reasoning_effort', None)

    def ask(self, mode, question, revision=None, model=None, reasoning_effort=None, explanation_nodes=None,
            progress=None, knowledge=None, check_overview=None):
        if mode not in {"overview", "explain", "explain_batch", "prepare", "analyze", "chat"}:
            raise ValueError("Unknown question mode")
        if mode in {'explain_batch', 'prepare'} and not explanation_nodes:
            raise ValueError('批次說明需要明確節點')
        pinned = revision is not None
        revision = revision or self.repository.head()
        with Storage(self.database) as store:
            existing = store.snapshot(str(self.repository.root))
            requested = store.snapshot(str(self.repository.root), revision)
        if existing is None:
            raise ValueError("尚未建立索引，請先執行 index")
        if requested is None:
            index_repository(self.repository.root, self.database, revision)
        elif not pinned and existing['commit'] != revision:
            with Storage(self.database) as store:
                store.save(requested)
        log = Path(self._temporary.name) / (revision + ".jsonl")
        tools = SourceTools(self.repository.root, self.database, revision, log)
        request = question
        if mode == 'chat' and knowledge and knowledge.get('commit') == revision:
            # Saved prose helps locate relevant evidence; it never creates read
            # ranges or bypasses the normal source/answer validation below.
            reference = {key: knowledge[key] for key in ('commit', 'summary', 'claims', 'risks', 'features', 'source_hints', 'related_knowledge', 'partial') if key in knowledge}
            question = load_prompt('chat-knowledge', knowledge=json.dumps(reference, ensure_ascii=False), question=question)
        if progress:
            progress.begin(revision, log)
        backend = self.get_backend()
        model = resolve_model(model)
        options = {'model': model} if model else {}
        if reasoning_effort is not None:
            # Resolve the concrete SDK model in the backend when using its default.
            if model:
                validate_effort(reasoning_effort, model, self.list_models())
            options['reasoning_effort'] = reasoning_effort
        try:
            if mode == 'prepare':
                with self.timings.measure('source', commit=revision):
                    question = preparation_prompt(explanation_nodes, tools)
            with self.timings.measure('model', mode=mode, commit=revision, model=model,
                                      reasoning_effort=reasoning_effort, tokens=None,
                                      nodes=len(explanation_nodes or [])) as timing:
                response = backend.run(mode, question, tools, **options)
                timing['model'] = self.model
            if mode in {'explain_batch', 'prepare'}:
                if mode == 'prepare':
                    response = expand_preparation(response, revision, explanation_nodes, sorted(tools.snapshot['files']))
                with self.timings.measure('validation', commit=revision) as timing:
                    result = validate_explanations(response, explanation_nodes, tools)
                    timing.update(completed=len(result['answers']), failed=len(result['errors']))
                if self.on_model and self.model:
                    self.on_model(self.model)
                prompts = {node['id']: node_prompt(node) for node in explanation_nodes}
                for item in result['answers']:
                    item['answer'] = answer_result(item['answer'], prompts[item['node']], tools.snapshot)
                self.analysis_paths = {item['path'] for item in tools.read_ranges}
                if log.exists():
                    # The continuing model thread can use any previously read
                    # source in this session, not only this turn's tool calls.
                    with log.open('rb') as stream:
                        self.analysis_paths.update(json.loads(line)['path'] for line in stream if line.strip())
                return result
            if progress:
                progress.update('validation')
            try:
                answer = validate_answer(response, tools)
            except CandidateValidationError as error:
                # One repair turn in the same conversation, pinned to the same
                # snapshot and options. Never publish or silently drop bad items.
                correction = load_prompt('repair-candidates', question=question, errors=str(error))
                if progress:
                    progress.update('repair')
                repair_options = {**options, **({'timeout_seconds': 90} if isinstance(backend, CodexBackend) else {})}
                with self.timings.measure('model', mode=mode, commit=revision, repair=True,
                                          model=model, reasoning_effort=reasoning_effort, tokens=None):
                    response = backend.run(mode, correction, tools, **repair_options)
                if progress:
                    progress.update('validation')
                answer = validate_answer(response, tools)
            if self.on_model and self.model:
                self.on_model(self.model)
            with Storage(self.database) as store:
                snapshot = store.snapshot(str(self.repository.root), revision)
                if mode == 'overview':
                    if check_overview is not None:
                        check_overview(answer, snapshot)
                    add_features(snapshot, answer["features"])
                    snapshot["semantic_state"] = "complete"
                    store.save(snapshot, select=False)
            return answer_result(answer, request, snapshot)
        except Exception:
            if mode != 'overview' or check_overview is not None:
                raise
            with Storage(self.database) as store:
                snapshot = store.snapshot(str(self.repository.root), revision)
                snapshot["semantic_state"] = "failed"
                store.save(snapshot, select=False)
            raise

    def close(self):
        if self.backend and hasattr(self.backend, "close"):
            self.backend.close()
        self._temporary.cleanup()

