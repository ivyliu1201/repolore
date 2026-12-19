"""Coordinate commit-scoped analysis and validated results."""
from contextlib import contextmanager, suppress
from pathlib import Path
import json
import tempfile
import threading
from app.graph import add_features
from app.indexer import index_repository, status_summary
from app.repository import Repository
from app.source_policy import ExclusionPolicy
from app.storage import Storage
from app.source_tools import SourceTools
from app.settings import resolve_model, resolve_send_limit
from .codex_backend import CodexBackend, ModelStopped
from .disclosure import disclosure_rows, read_receipts, sent_items, sent_usage
from .validation import CandidateValidationError, validate_answer, reading_context
from .models import validate_effort
from .prompt_loader import load_prompt
from .telemetry import Timings


class SendingNotConfirmed(ValueError):
    def __init__(self):
        super().__init__('此專案尚未確認送出告知；本機功能仍可使用，確認後才會把片段送給模型')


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
        self._turn_lock = threading.Lock()
        self._running = False
        self._stopped = False
        self.timings = Timings(database)
        self.thread_id = None
        self.on_thread = None
        self.on_model = None
        self._temporary = tempfile.TemporaryDirectory(prefix="pua-session-")

    def stop(self):
        with self._turn_lock:
            if not self._running or self._stopped:
                return False
            self._stopped = True
            self.backend.stop()
            return True

    @contextmanager
    def _model_turn(self):
        with self._turn_lock:
            self._running = True
        try:
            yield
        finally:
            # Settle a racing stop before validation or publication, even if
            # the SDK returned successfully while its client was closing.
            with self._turn_lock:
                self._running = False
                if self._stopped:
                    self._stopped = False
                    stopped = getattr(self.backend, 'stopped', None)
                    if isinstance(stopped, threading.Event):
                        stopped.clear()
                    raise ModelStopped() from None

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

    def ask(self, mode, question, revision=None, model=None, reasoning_effort=None,
            progress=None, knowledge=None, check_overview=None, *, reference=None, carried=None):
        if mode not in {"overview", "explain", "chat"}:
            raise ValueError("Unknown question mode")
        root = str(self.repository.root)
        pinned = revision is not None
        revision = revision or self.repository.head()
        with Storage(self.database) as store:
            if not store.sending_confirmed(root):
                raise SendingNotConfirmed()
            existing = store.snapshot(root)
            requested = store.snapshot(root, revision)
            policy = ExclusionPolicy(store.exclusions(root))
        if existing is None:
            raise ValueError("尚未建立索引，請先執行 index")
        if not policy.matches_snapshot(requested):
            index_repository(self.repository.root, self.database, revision)
        elif not pinned and existing['commit'] != revision:
            with Storage(self.database) as store:
                store.save(requested)
        log = Path(self._temporary.name) / f"{revision}-{policy.fingerprint}.jsonl"
        tools = SourceTools(self.repository.root, self.database, revision, log, send_limit=resolve_send_limit(mode=mode))
        request = question
        if mode == 'chat' and knowledge and knowledge.get('commit') == revision:
            # Saved prose helps locate relevant evidence; it never creates read
            # ranges or bypasses the normal source/answer validation below.
            context = {key: knowledge[key] for key in ('commit', 'summary', 'claims', 'risks', 'features', 'source_hints', 'related_knowledge', 'partial') if key in knowledge}
            question = load_prompt('chat-knowledge', knowledge=json.dumps(context, ensure_ascii=False), question=question)
        backend = self.get_backend()
        model = resolve_model(model)
        options = {'model': model} if model else {}
        if reasoning_effort is not None:
            # Resolve the concrete SDK model in the backend when using its default.
            options['reasoning_effort'] = reasoning_effort
        offset = None

        def run_model(prompt, run_options, **fields):
            with self.timings.measure('model', mode=mode, commit=revision, model=model,
                                      reasoning_effort=reasoning_effort, tokens=None, **fields) as timing:
                try:
                    if self._stopped:
                        raise ModelStopped()
                    response = backend.run(mode, prompt, tools, **run_options)
                    timing['model'] = self.model
                    return response
                finally:
                    # Both runs use the same offset. Log errors are handled when saving disclosures.
                    with suppress(OSError, ValueError):
                        timing.update(sent_usage(read_receipts(log, offset)))

        result = None
        try:
            with self._model_turn():
                if progress:
                    progress.begin(revision, log)
                if reasoning_effort is not None and model:
                    validate_effort(reasoning_effort, model, self.list_models())
                offset = tools.begin_turn(carried=carried)
                response = run_model(question, options)
            if progress:
                progress.update('validation')
            try:
                answer = validate_answer(response, tools, mode=mode)
            except CandidateValidationError as error:
                # One repair turn in the same conversation, pinned to the same
                # snapshot and options. Never publish or silently drop bad items.
                correction = load_prompt('repair-candidates', question=question, errors=str(error))
                with self._model_turn():
                    if progress:
                        progress.update('repair')
                    repair_options = {**options, **({'timeout_seconds': 90} if isinstance(backend, CodexBackend) else {})}
                    response = run_model(correction, repair_options, repair=True)
                if progress:
                    progress.update('validation')
                answer = validate_answer(response, tools, mode=mode)
            if mode == 'explain':
                reads, _ = tools.session_evidence()
                self.analysis_paths = {item['path'] for item in reads}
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
            result = answer_result(answer, request, snapshot)
        except ModelStopped:
            raise
        except Exception:
            if offset is None or mode != 'overview' or check_overview is not None:
                raise
            with Storage(self.database) as store:
                snapshot = store.snapshot(str(self.repository.root), revision)
                snapshot["semantic_state"] = "failed"
                store.save(snapshot, select=False)
            raise
        finally:
            try:
                receipts = read_receipts(log, offset) if offset is not None else []
                if receipts:
                    with Storage(self.database) as store:
                        store.save_disclosures(disclosure_rows(receipts, root, mode, reference))
            except Exception:
                # Preserve the original model or validation failure during unwinding.
                if result is not None:
                    raise
        result['sent'] = sent_items(receipts)
        if not result['sent']['limit_reached']:
            result['unread'] = []
        return result

    def close(self):
        if self.backend and hasattr(self.backend, "close"):
            self.backend.close()
        self._temporary.cleanup()

