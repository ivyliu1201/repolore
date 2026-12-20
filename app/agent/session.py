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
from app.settings import resolve_auto_rounds, resolve_model, resolve_send_limit
from .codex_backend import CodexBackend, CodexFailure, ModelStopped
from .disclosure import disclosure_rows, merge_sent, read_receipts, sent_items, sent_usage, sum_tokens
from .history import HISTORY_LIMIT, conversation_digest
from .validation import CandidateValidationError, validate_answer, reading_context
from .schema import ANSWER_SCHEMA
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


def continuation_prompt(question, previous, carried, paths=None):
    unread = (item['path'] for item in previous.get('unread', [])) if paths is None else paths
    unread = set(unread) - {item['path'] for item in carried}
    data = dict(question=question, carried=carried,
                answer={key: previous[key] for key in ANSWER_SCHEMA['properties']
                        if key in previous and key != 'unread'},
                unread=[item for item in previous.get('unread', []) if item['path'] in unread])
    return load_prompt('chat-continue', data=json.dumps(data, ensure_ascii=False))


class AgentSession:
    def __init__(self, repository, database, backend=None):
        self.repository = Repository(repository)
        self.database = database
        self.backend = backend
        self._turn_lock = threading.Lock()
        self._running = False
        self._stopped = False
        self.timings = Timings(database)
        self.on_model = None
        self._temporary = tempfile.TemporaryDirectory(prefix="repolore-session-")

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
        self.backend.on_model = self.on_model
        return self.backend

    def reset(self):
        if self.backend is not None:
            self.backend.reset()
        self._temporary.cleanup()
        self._temporary = tempfile.TemporaryDirectory(prefix="repolore-session-")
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
            progress=None, knowledge=None, check_overview=None, *, reference=None, carried=None,
            defer_map=False, original_question=None, conversation_id=None, context_prefix='', sides=None):
        options = dict(model=model, reasoning_effort=reasoning_effort, progress=progress, reference=reference)
        rounds = resolve_auto_rounds() if mode == 'chat' and carried is None else 1
        result = self._ask_round(mode, question, revision, knowledge=knowledge, check_overview=check_overview,
                                 carried=carried, defer_map=defer_map, conversation_id=conversation_id,
                                 context_prefix=context_prefix, sides=sides, **options)
        for number in range(2, rounds + 1):
            if not result['sent']['limit_reached'] or not result['unread']:
                break
            revision = result['commit']
            carried = [dict(commit=revision, path=item['path'], start=item['start'], end=item['end'])
                       for item in result['sent']['items'] if item['kind'] == 'read']
            prompt = continuation_prompt(original_question or question, result, carried)
            try:
                updated = self._ask_round(mode, prompt, revision, carried=carried, automatic=True, **options)
            except Exception:
                result['sent']['incomplete_round'] = number
                break
            updated['sent'] = merge_sent(result['sent'], updated['sent'])
            updated['request'] = result['request']
            result = updated
        return result

    def _ask_round(self, mode, question, revision, *, model, reasoning_effort, progress, reference,
                   knowledge=None, check_overview=None, carried=None, defer_map=False,
                   conversation_id=None, context_prefix='', automatic=False, sides=None):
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
            history = []
            if mode == 'chat' and conversation_id and reference:
                previous = store.completed_before(conversation_id, reference, HISTORY_LIMIT)
                history = conversation_digest(m for m in previous if not policy.evidence_excluded(m['answer']))
        if existing is None:
            raise ValueError("尚未建立索引，請先執行 index")
        if not policy.matches_snapshot(requested):
            index_repository(self.repository.root, self.database, revision)
        elif not pinned and existing['commit'] != revision:
            with Storage(self.database) as store:
                store.save(requested)
        log = Path(self._temporary.name) / f"{revision}-{policy.fingerprint}.jsonl"
        tools = SourceTools(self.repository.root, self.database, revision, log, send_limit=resolve_send_limit(mode=mode),
                            sides=sides if mode == 'overview' else None)
        request = context_prefix + question
        if mode == 'chat' and knowledge and knowledge.get('commit') == revision:
            # Saved prose helps locate relevant evidence; it never creates read
            # ranges or bypasses the normal source/answer validation below.
            context = {key: knowledge[key] for key in ('commit', 'summary', 'claims', 'risks', 'features', 'source_hints', 'related_knowledge', 'partial') if key in knowledge}
            question = load_prompt('chat-knowledge', knowledge=json.dumps(context, ensure_ascii=False), question=question)
        if history:
            prefix = load_prompt('chat-history', history=json.dumps(history, ensure_ascii=False))
            question = prefix + '\n' + question
        question = context_prefix + question
        backend = self.get_backend()
        model = resolve_model(model)
        options = {'model': model} if model else {}
        if reasoning_effort is not None:
            # Resolve the concrete SDK model in the backend when using its default.
            options['reasoning_effort'] = reasoning_effort
        offset = None
        tokens = None

        def run_model(prompt, *, repair=False):
            nonlocal tokens
            with self.timings.measure('model', mode=mode, commit=revision, model=model,
                                      reasoning_effort=reasoning_effort, tokens=None) as timing:
                if repair:
                    timing['repair'] = True
                try:
                    if self._stopped:
                        raise ModelStopped()
                    if (automatic or repair) and hasattr(backend, 'continue_turn'):
                        response = backend.continue_turn(mode, prompt, tools, repair=repair, **options)
                    else:
                        response = backend.run(mode, prompt, tools, **options)
                    timing['model'] = self.model
                    return response
                except Exception as error:
                    timing['error_type'] = error.error_type if isinstance(error, CodexFailure) else type(error).__name__
                    raise
                finally:
                    timing.update(reasoning_effort=self.reasoning_effort, tokens=getattr(backend, 'tokens', None))
                    tokens = sum_tokens(tokens, timing['tokens'])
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
                response = run_model(question)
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
                    response = run_model(correction, repair=True)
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
                    if not defer_map:
                        store.save(snapshot, select=False)
            result = answer_result(answer, request, snapshot)
        except ModelStopped:
            raise
        except Exception:
            if defer_map or offset is None or mode != 'overview' or check_overview is not None:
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
        result['sent'] = dict(sent_items(receipts), tokens=tokens)
        if not result['sent']['limit_reached']:
            result['unread'] = []
        return result

    def close(self):
        if self.backend and hasattr(self.backend, "close"):
            self.backend.close()
        self._temporary.cleanup()

