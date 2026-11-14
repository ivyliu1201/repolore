"""Coordinate commit-scoped analysis and validated results."""
from pathlib import Path
import tempfile
from app.graph import add_features
from app.indexer import Repository, index_repository, status_summary
from app.storage import Storage
from app.tools import SourceTools
from app.settings import resolve_model
from .codex_backend import CodexBackend
from .validation import validate_answer
from .models import validate_effort
from .explanations import node_prompt, validate_explanations


def answer_result(answer, question, snapshot):
    evidence = [{**item, 'status': claim['status'], 'claim': claim['text']}
                for claim in answer['claims'] for item in claim['evidence']]
    evidence.extend({**item, 'status': 'Inferred', 'symbol': candidate['symbol'], 'claim': candidate['reason']}
                    for candidate in answer['candidates'] for item in candidate['evidence'])
    return {'root': snapshot['root'], 'request': question, **answer,
            'evidence': evidence, 'coverage': status_summary(snapshot)}


class AgentSession:
    def __init__(self, repository, database, backend=None):
        self.repository = Repository(repository)
        self.database = database
        self.backend = backend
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

    def list_models(self):
        return self.get_backend().list_models()

    @property
    def model(self):
        return getattr(self.backend, 'model', None)

    @property
    def reasoning_effort(self):
        return getattr(self.backend, 'reasoning_effort', None)

    def ask(self, mode, question, revision=None, model=None, reasoning_effort=None, explanation_nodes=None):
        if mode not in {"overview", "explain", "explain_batch", "analyze", "chat"}:
            raise ValueError("Unknown question mode")
        if mode == 'explain_batch' and not explanation_nodes:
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
        backend = self.get_backend()
        model = resolve_model(model)
        options = {'model': model} if model else {}
        if reasoning_effort is not None:
            # Resolve the concrete SDK model in the backend when using its default.
            if model:
                validate_effort(reasoning_effort, model, self.list_models())
            options['reasoning_effort'] = reasoning_effort
        try:
            response = backend.run(mode, question, tools, **options)
            if mode == 'explain_batch':
                result = validate_explanations(response, explanation_nodes, tools)
                if self.on_model and self.model:
                    self.on_model(self.model)
                prompts = {node['id']: node_prompt(node) for node in explanation_nodes}
                for item in result['answers']:
                    item['answer'] = answer_result(item['answer'], prompts[item['node']], tools.snapshot)
                return result
            answer = validate_answer(response, tools)
            if self.on_model and self.model:
                self.on_model(self.model)
            with Storage(self.database) as store:
                snapshot = store.snapshot(str(self.repository.root), revision)
                if mode == 'overview':
                    add_features(snapshot, answer["features"])
                snapshot["semantic_state"] = "complete"
                store.save(snapshot, select=False)
            return answer_result(answer, question, snapshot)
        except Exception:
            if mode == 'explain_batch':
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

