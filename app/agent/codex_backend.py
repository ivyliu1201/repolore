"""SDK process, thread lifecycle and bounded model calls."""
from contextlib import closing
from importlib import import_module
import json
from pathlib import Path
import threading
from app.settings import env, resolve_model, resolve_reasoning_effort
from .models import effective_effort, list_models, read_models, validate_effort
from .schema import ANSWER_SCHEMA
from .prompt_loader import INSTRUCTIONS
from .runtime_policy import ENABLED_TOOLS, runtime_config, toml_value, validate_thread


LOGIN = 'Codex 尚未登入或登入已失效。請關閉 RepoLore 後從桌面捷徑重新開啟，依畫面完成登入。'
QUOTA = 'Codex 使用額度已達上限，請稍後再試，或在模型選單改用較低推理程度。'
CONTEXT = '這題需要讀的內容超過模型上限，請縮小問題範圍後再問。'
BUSY = 'Codex 服務暫時忙碌，請稍後重試。'
DISCONNECTED = '與 Codex 的連線中斷，請確認網路後重試。'
TIMEOUT = 'Codex 分析逾時；請檢查連線或縮小問題範圍，靜態索引仍保留'
BLOCKED = 'AI 功能的元件無法載入，可能遭 Windows 封鎖。索引與來源閱讀仍可使用，請更新 RepoLore 後重試。'
UNKNOWN = 'Codex 呼叫失敗；請檢查登入狀態、模型可用性與連線，結構索引仍保留'


class CodexFailure(RuntimeError):
    def __init__(self, message, error):
        super().__init__(message)
        self.error_type = type(error).__name__


def _error_message(error):
    from openai_codex.errors import ServerBusyError, TransportClosedError
    from openai_codex.generated.v2_all import CodexErrorInfo

    if isinstance(error, TransportClosedError):
        return DISCONNECTED
    if isinstance(error, ServerBusyError):
        return BUSY
    data = getattr(error, 'data', None)
    info = getattr(error, 'codex_error_info', None)
    if isinstance(data, dict):
        info = data.get('codexErrorInfo', data.get('codex_error_info', data.get('errorInfo')))
    if isinstance(info, CodexErrorInfo):
        info = info.model_dump(by_alias=True, mode='json')
    if isinstance(info, dict):
        for code in ('httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected',
                     'responseTooManyFailedAttempts'):
            if code in info:
                if isinstance(info[code], dict) and info[code].get('httpStatusCode') == 401:
                    return LOGIN
                return BUSY if code == 'responseTooManyFailedAttempts' else DISCONNECTED
    if info == 'unauthorized' or getattr(error, 'code', None) == 401:
        return LOGIN
    if info == 'usageLimitExceeded':
        return QUOTA
    if info == 'contextWindowExceeded':
        return CONTEXT
    if info in ('serverOverloaded', 'rateLimitExceeded'):
        return BUSY
    return UNKNOWN


def _check_turn(turn):
    from openai_codex.generated.v2_all import TurnStatus
    if turn.error or turn.status != TurnStatus.completed:
        raise CodexFailure(_error_message(turn.error), turn.error or turn.status)


def _run_turn(thread, prompt, **options):
    # SDK 0.167.1 raises RuntimeError(error.message) before returning a failed
    # TurnResult. Check the typed completion first, retaining SDK item collection.
    from openai_codex._run import _collect_turn_result
    from openai_codex.generated.v2_all import TurnCompletedNotification
    handle = thread.turn(prompt, **options)

    def checked(events):
        for event in events:
            if isinstance(event.payload, TurnCompletedNotification) and event.payload.turn.id == handle.id:
                _check_turn(event.payload.turn)
            yield event

    with closing(handle.stream()) as stream:
        return _collect_turn_result(checked(stream), turn_id=handle.id)


def _require(module):
    try:
        import_module(module)
    except ImportError as error:
        raise CodexFailure(BLOCKED, error) from None


class ModelStopped(RuntimeError):
    def __init__(self):
        super().__init__('已停止，可重試')


def _token_counts(usage):
    return dict(input=usage.input_tokens, cached_input=usage.cached_input_tokens,
                output=usage.output_tokens, reasoning=usage.reasoning_output_tokens, total=usage.total_tokens)


class CodexBackend:
    def __init__(self, cwd):
        self.cwd = str(Path(cwd).resolve())
        self.client = None
        self.thread = None
        self.revision = None
        self.exclusion_fingerprint = None
        self.disabled_servers = set()
        self.model = None
        self.reasoning_effort = None
        self.default_effort = None
        self.tokens = None
        self._thread_tokens = {}
        self._reserve_sides = False
        self.catalog = None
        self.on_model = None
        self.stopped = threading.Event()
        self._client_lock = threading.Lock()

    def stop(self):
        self.stopped.set()
        self.close()

    def _check_stop(self):
        if self.stopped.is_set():
            raise ModelStopped()

    def list_models(self):
        if self.catalog is None:
            _require('openai_codex')
            self.catalog = read_models(self.client) if self.client else list_models(self.cwd)
        return self.catalog

    def continue_turn(self, mode, question, tools, *, repair=False, **options):
        if repair:
            options['timeout_seconds'] = 90
        return self.run(mode, question, tools, reuse_thread=True, **options)

    def run(self, mode, question, tools, model=None, reasoning_effort=None, timeout_seconds=None, *, reuse_thread=False):
        _require('openai_codex')
        from openai_codex.errors import CodexError, TransportClosedError
        self.tokens = None
        self.reasoning_effort = None
        if timeout_seconds is None:
            timeout_seconds = 300 if mode == 'overview' else 180
        expired = threading.Event()

        def timeout():
            expired.set()
            self.close()

        timer = threading.Timer(timeout_seconds, timeout)
        timer.daemon = True
        timer.start()
        try:
            self._check_stop()
            result = self._run(mode, question, tools, resolve_model(model), reasoning_effort, reuse_thread)
            self._check_stop()
            if expired.is_set():
                raise TimeoutError()
            return result
        except Exception as error:
            if self.stopped.is_set():
                raise ModelStopped() from None
            if expired.is_set() or isinstance(error, TimeoutError):
                self.close()
                raise CodexFailure(TIMEOUT, error) from None
            if isinstance(error, TransportClosedError):
                self.close()
            if isinstance(error, CodexError):
                raise CodexFailure(_error_message(error), error) from None
            raise
        finally:
            timer.cancel()

    def _start_thread(self, tools, model):
        from openai_codex import Thread
        from openai_codex.client import CodexClient, CodexConfig
        from openai_codex.errors import CodexError, TransportClosedError
        from openai_codex.generated.v2_all import (ThreadStartResponse, ThreadUnsubscribeResponse,
                                                   ListMcpServerStatusResponse)

        with self._client_lock:
            self._check_stop()
            client, previous = self.client, self.thread
        if client and previous:
            try:
                client.request("thread/unsubscribe", {"threadId": previous.id}, response_model=ThreadUnsubscribeResponse)
            except CodexError:
                # Failure to release an old thread must not block a fresh question.
                self.close()
                client = None
        for attempt in range(2):
            config = runtime_config(tools)
            config["mcp_servers"].update({name: {"enabled": False} for name in self.disabled_servers})
            if client is None:
                overrides = tuple(key + "=" + toml_value(value) for key, value in config.items())
                # Never detach a client between assigning it and starting its process.
                with self._client_lock:
                    self._check_stop()
                    client = self.client = CodexClient(CodexConfig(cwd=self.cwd, config_overrides=overrides,
                                                                  codex_bin=env('DESKTOP_CODEX_BIN'),
                                                                  client_name="repolore"))
                    client.start()
                self._check_stop()
                client.initialize()
            params = {"cwd": self.cwd, "approvalPolicy": "never", "sandbox": "read-only",
                      "baseInstructions": INSTRUCTIONS, "developerInstructions": "", "config": config}
            if model:
                params['model'] = model
            # Blocking RPCs must remain interruptible by stop() and the timer.
            started = client.request("thread/start", params, response_model=ThreadStartResponse)
            validate_thread(started)
            catalog = client.request("mcpServerStatus/list", {"threadId": started.thread.id},
                                     response_model=ListMcpServerStatusResponse)
            enabled = [server for server in catalog.data if server.tools]
            foreign = {server.name for server in catalog.data} - {"repolore"} - self.disabled_servers
            if foreign and attempt == 0 and not catalog.next_cursor:
                self.disabled_servers.update(foreign)
                self.close()
                client = None
                continue
            if not enabled:
                # The tool server runs under Codex, which hides why it failed to start.
                _require('mcp.server')
            if catalog.next_cursor or {server.name for server in enabled} != {"repolore"}:
                raise RuntimeError("Codex 工具範圍不符合本專案限制；已停止分析")
            if set(enabled[0].tools) != set(ENABLED_TOOLS):
                raise RuntimeError("受控來源工具未完整就緒")
            with self._client_lock:
                self._check_stop()
                if self.client is not client:
                    raise TransportClosedError()
                self.thread = Thread(client, started.thread.id)
                self._thread_tokens = {}
                self.model = started.model
                self.default_effort = getattr(started, 'reasoning_effort', None)
            return

    def _run(self, mode, question, tools, model, reasoning_effort, reuse_thread):
        if model and model not in {item['id'] for item in self.list_models()}:
            raise ValueError('所選模型不在目前 Codex 環境的可用清單中')
        if model and reasoning_effort is not None:
            validate_effort(reasoning_effort, model, self.list_models())
        # The stdio MCP process holds a snapshot in memory across turns.
        fingerprint = getattr(tools, 'snapshot', {}).get('exclusion_fingerprint')
        reserve_sides = bool(getattr(tools, 'sides', None))
        if (self.revision != tools.revision or self.exclusion_fingerprint != fingerprint
                or reserve_sides != self._reserve_sides or model and model != self.model):
            self.close()
        if self.client is None or self.thread is None or (mode == 'chat' and not reuse_thread):
            try:
                self._start_thread(tools, model)
                self.revision = tools.revision
                self.exclusion_fingerprint = fingerprint
                self._reserve_sides = reserve_sides
            except Exception:
                self.close()
                raise
        if reasoning_effort is not None:
            validate_effort(reasoning_effort, self.model, self.list_models())
        else:
            configured = resolve_reasoning_effort()
            if configured:
                selected = next((item for item in self.list_models() if item['id'] == self.model), {})
                reasoning_effort = effective_effort(selected, configured, self.default_effort)
            else:
                reasoning_effort = self.default_effort
        self.reasoning_effort = reasoning_effort
        instruction = "Use only this commit. Verify every citation using read_source."
        if mode == 'chat' and getattr(tools, 'carried', None):
            instruction = ("Use only this commit. The host-provided carried ranges were verified using "
                           "read_source for this question. Cite them without reading them again. "
                           "Verify all other citations using read_source during this turn.")
        elif mode == 'chat':
            instruction += (" Read every cited range with read_source during this turn, even if the same commit "
                            "or source appeared in the conversation history.")
        prompt = json.dumps({"mode": mode, "question": question, "commit": tools.revision,
                             "source_char_limit": tools.send_limit, "instruction": instruction}, ensure_ascii=False)
        if self.on_model:
            self.on_model(model or self.model)
        self._check_stop()
        result = _run_turn(self.thread, prompt, output_schema=ANSWER_SCHEMA, model=model or self.model,
                           effort=reasoning_effort)
        # total spans the thread, including intermediate tool calls. Count only this turn.
        usage = getattr(result, 'usage', None)
        if usage is not None:
            total = _token_counts(usage.total)
            self.tokens = {key: value - self._thread_tokens.get(key, 0) for key, value in total.items()}
            self._thread_tokens = total
        _check_turn(result)
        for item in result.items:
            event = item.root if hasattr(item, "root") else item
            kind = getattr(event, "type", "")
            if kind in {"commandExecution", "fileChange", "webSearch", "imageView", "collabAgentToolCall"}:
                raise RuntimeError("Codex 使用了不在分析範圍內的工具，結果已拒絕")
        if not result.final_response:
            raise RuntimeError("Codex 未回傳分析結果")
        return json.loads(result.final_response)

    def close(self):
        with self._client_lock:
            client, self.client = self.client, None
            self.thread = None
        if client:
            client.close()

    def reset(self):
        self.close()
        self.tokens = None
        self.revision = None
        self.exclusion_fingerprint = None
        self.model = None
        self.reasoning_effort = None
        self.default_effort = None

