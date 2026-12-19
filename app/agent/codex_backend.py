"""SDK process, thread lifecycle and bounded model calls."""
import json
import os
from pathlib import Path
import threading
from app.settings import resolve_model
from .models import list_models, validate_effort
from .schema import ANSWER_SCHEMA
from .prompt_loader import INSTRUCTIONS
from .runtime_policy import ENABLED_TOOLS, runtime_config, toml_value, validate_thread


class ModelStopped(RuntimeError):
    def __init__(self):
        super().__init__('已停止，可重試')


class CodexBackend:
    def __init__(self, cwd):
        self.cwd = str(Path(cwd).resolve())
        self.client = None
        self.thread = None
        self.thread_id = None
        self.revision = None
        self.exclusion_fingerprint = None
        self.disabled_servers = set()
        self.model = None
        self.reasoning_effort = None
        self.default_effort = None
        self.environment_efforts = {}
        self.catalog = None
        self.on_thread = None
        self.on_model = None
        self.resume_error = None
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
            self.catalog = list_models(self.cwd)
        return self.catalog

    def run(self, mode, question, tools, model=None, reasoning_effort=None, timeout_seconds=180):
        from openai_codex.errors import CodexError
        expired = threading.Event()
        def timeout():
            expired.set()
            self.close()
        timer = threading.Timer(timeout_seconds, timeout)
        timer.daemon = True
        timer.start()
        try:
            self._check_stop()
            result = self._run(mode, question, tools, resolve_model(model), reasoning_effort)
            self._check_stop()
            return result
        except Exception as error:
            if self.stopped.is_set():
                self.resume_error = None
                raise ModelStopped() from None
            if expired.is_set():
                raise RuntimeError("Codex 分析逾時；請檢查連線或縮小問題範圍，靜態索引仍保留") from None
            if isinstance(error, CodexError):
                raise RuntimeError("Codex 呼叫失敗；請檢查登入狀態、模型可用性與連線，結構索引仍保留") from None
            raise
        finally:
            timer.cancel()

    def _run(self, mode, question, tools, model=None, reasoning_effort=None):
        from openai_codex import Thread
        from openai_codex.client import CodexClient, CodexConfig
        from openai_codex.generated.v2_all import (ThreadStartResponse, ThreadResumeResponse,
                                                   ListMcpServerStatusResponse)
        if model and model not in {item['id'] for item in self.list_models()}:
            raise ValueError('所選模型不在目前 Codex 環境的可用清單中')
        if model and reasoning_effort is not None:
            validate_effort(reasoning_effort, model, self.list_models())
        # Resume also preserves turn overrides. Keep an independent environment
        # baseline and explicitly send it when returning to default.
        # The stdio MCP process holds a snapshot in memory across turns.
        fingerprint = getattr(tools, 'snapshot', {}).get('exclusion_fingerprint')
        if (self.client is None or self.revision != tools.revision or self.exclusion_fingerprint != fingerprint
                or model and model != self.model
                or reasoning_effort is None and self.reasoning_effort is not None):
            thread_id = self.thread_id
            self.close()
            try:
                for attempt in range(2):
                    config = runtime_config(tools, self.cwd)
                    config["mcp_servers"].update({name: {"enabled": False} for name in self.disabled_servers})
                    overrides = tuple(key + "=" + toml_value(value) for key, value in config.items())
                    # Never detach a client between assigning it and starting
                    # its subprocess, or a racing close could miss that process.
                    with self._client_lock:
                        self._check_stop()
                        self.client = CodexClient(CodexConfig(cwd=self.cwd, config_overrides=overrides,
                                                             codex_bin=os.environ.get('PUA_DESKTOP_CODEX_BIN'),
                                                             client_name="project_understanding_agent"))
                        self.client.start()
                    self._check_stop()
                    self.client.initialize()
                    params = {"cwd": self.cwd, "approvalPolicy": "never", "sandbox": "read-only",
                              "baseInstructions": INSTRUCTIONS, "developerInstructions": "",
                              "config": config}
                    if model:
                        params['model'] = model
                    if thread_id:
                        params["threadId"] = thread_id
                        started = self.client.request("thread/resume", params, response_model=ThreadResumeResponse)
                    else:
                        started = self.client.request("thread/start", params, response_model=ThreadStartResponse)
                    validate_thread(started)
                    self.thread = Thread(self.client, started.thread.id)
                    catalog = self.client.request("mcpServerStatus/list", {"threadId": self.thread.id},
                                                  response_model=ListMcpServerStatusResponse)
                    enabled = [server for server in catalog.data if server.tools]
                    foreign = {server.name for server in catalog.data} - {"pua"} - self.disabled_servers
                    if foreign and attempt == 0 and not catalog.next_cursor:
                        self.disabled_servers.update(foreign)
                        self.close()
                        continue
                    if catalog.next_cursor or {server.name for server in enabled} != {"pua"}:
                        raise RuntimeError("Codex 工具範圍不符合本專案限制；已停止分析")
                    break
                if set(enabled[0].tools) != set(ENABLED_TOOLS):
                    raise RuntimeError("受控來源工具未完整就緒")
                self.revision = tools.revision
                self.exclusion_fingerprint = fingerprint
                self.model = started.model
                if not thread_id:
                    self.environment_efforts[self.model] = getattr(started, 'reasoning_effort', None)
                elif reasoning_effort is None and self.model not in self.environment_efforts:
                    # An ephemeral, turn-free thread exposes only the SDK's
                    # resolved defaults; never read the user's raw configuration.
                    from openai_codex.generated.v2_all import ThreadUnsubscribeResponse
                    baseline_params = {**params, 'ephemeral': True, 'model': self.model}
                    baseline_params.pop('threadId', None)
                    baseline = self.client.request('thread/start', baseline_params, response_model=ThreadStartResponse)
                    validate_thread(baseline)
                    self.environment_efforts[self.model] = getattr(baseline, 'reasoning_effort', None)
                    self.client.request('thread/unsubscribe', {'threadId': baseline.thread.id}, response_model=ThreadUnsubscribeResponse)
                self.default_effort = self.environment_efforts.get(self.model)
                if thread_id and reasoning_effort is None and self.default_effort is None:
                    selected = next((item for item in self.list_models() if item['id'] == self.model), {})
                    self.default_effort = selected.get('default_reasoning_effort')
                    if self.default_effort is None:
                        raise RuntimeError('無法確認此模型的預設推理程度；請明確選擇程度後重試')
                self.thread_id = self.thread.id
                self.resume_error = None
                if self.on_thread:
                    self.on_thread(self.thread_id)
            except Exception:
                self.close()
                if thread_id:
                    self.resume_error = '無法接續保存的對話；紀錄仍保留，可重試或開始新對話'
                raise
        if reasoning_effort is not None:
            validate_effort(reasoning_effort, self.model, self.list_models())
        self.reasoning_effort = reasoning_effort
        instruction = "Use only this commit. Verify every citation using read_source."
        if mode == 'chat' and getattr(tools, 'carried', None):
            instruction = ("Use only this commit. The host-provided carried ranges were verified using "
                           "read_source for this question. Cite them without reading them again. "
                           "Verify all other citations using read_source during this turn.")
        elif mode == 'chat':
            instruction += (" Read every cited range with read_source during this turn, even if the same commit "
                            "or source appeared in earlier conversation turns. Prior conversation "
                            "is context, not a current source-read record; reopening may discard those records.")
        prompt = json.dumps({"mode": mode, "question": question, "commit": tools.revision,
                             "source_char_limit": tools.send_limit, "instruction": instruction}, ensure_ascii=False)
        if self.on_model:
            self.on_model(model or self.model)
        self._check_stop()
        result = self.thread.run(prompt, output_schema=ANSWER_SCHEMA, model=model or self.model,
                                 effort=reasoning_effort if reasoning_effort is not None else self.default_effort)
        self.thread_id = self.thread.id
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
        if client:
            client.close()

    def reset(self):
        self.close()
        self.thread = None
        self.thread_id = None
        self.revision = None
        self.exclusion_fingerprint = None
        self.model = None
        self.reasoning_effort = None
        self.default_effort = None
        self.environment_efforts.clear()
        self.resume_error = None

