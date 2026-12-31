from contextlib import closing
import json
import threading

import pytest

from app.agent.history import conversation_digest
from app.storage import Storage
from tests.support.fake_backend import Backend
from tests.test_web import prepare


def test_storage_limits_completed_answers_before_retry_with_tied_timestamps(tmp_path):
    with Storage(tmp_path / 'chat.sqlite3') as store:
        conversation = store.current_conversation('project')['id']
        for i in range(7):
            store.begin_message(conversation, str(i), str(i), None, 'commit', None)
            if i == 3:
                store.finish_message(conversation, str(i), error='failed')
            else:
                store.finish_message(conversation, str(i), answer={'summary': str(i)})
        with store.connection:
            store.connection.execute("UPDATE messages SET created_at='same'")
        prior = store.completed_before(conversation, '5', 3)
        assert [m['id'] for m in prior] == ['1', '2', '4']


def test_lost_previous_thread_does_not_block_next_question(repository, sdk_backend, monkeypatch):
    from openai_codex.errors import CodexRpcError

    project, _ = prepare(repository, sdk_backend)
    with closing(project):
        project.dispatch({'action': 'index'})
        project.ask({'question': '前一題'})
        client = sdk_backend.client

        def lost(method, params, **kwargs):
            assert method == 'thread/unsubscribe' and params['threadId'] == 'thread-1'
            raise CodexRpcError(-32000, 'private SDK details')

        monkeypatch.setattr(client, 'request', lost)
        assert project.ask({'question': '追問'})['status'] == 'complete'
        assert sdk_backend.client is not client and sdk_backend.starts == ['thread-1', 'thread-2']
        assert '前一題' in sdk_backend.turns[-1][1]


@pytest.mark.parametrize('module', ['openai_codex', 'mcp.server'])
def test_blocked_model_component_explains_next_action(repository, sdk_backend, monkeypatch, module):
    from types import SimpleNamespace
    import openai_codex.client
    import app.agent.codex_backend as codex_backend

    def load(name):
        if name == module:
            raise ImportError('DLL load failed while importing pywintypes')

    monkeypatch.setattr(codex_backend, 'import_module', load)
    if module == 'mcp.server':
        request = openai_codex.client.CodexClient.request

        def without_tools(client, method, params, **options):
            if method == 'mcpServerStatus/list':
                return SimpleNamespace(data=[], next_cursor=None)
            return request(client, method, params, **options)

        monkeypatch.setattr(openai_codex.client.CodexClient, 'request', without_tools)
    project, _ = prepare(repository, sdk_backend)
    with closing(project):
        project.dispatch({'action': 'index'})
        with pytest.raises(RuntimeError, match='封鎖.*更新 RepoLore'):
            project.ask({'question': '無法載入'})


def test_digest_does_not_authorize_previous_reads_or_history(repository):
    class CitePrevious(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if len(self.calls) == 1:
                tools.blame('service.py', 1, 2)
                self.read = False
            elif len(self.calls) == 3:
                answer['summary'] = f'commit:{tools.revision}'
            return answer

    backend = CitePrevious()
    project, _ = prepare(repository, backend)
    with closing(project):
        project.dispatch({'action': 'index'})
        project.ask({'question': '資料來源'})
        with pytest.raises(ValueError, match='尚未讀取'):
            project.ask({'question': '沿用來源'})
        with pytest.raises(ValueError, match='未查證的 commit'):
            project.ask({'question': '沿用歷史'})
        prompt = backend.calls[-1][1]
        assert '資料來源' in prompt and '沿用來源' not in prompt


def test_digest_bounds_and_selects_only_recent_completed_answers():
    evidence = [dict(path='f.py', start=i, end=i + 1, claim='private text') for i in range(1, 9)]
    messages = [dict(status='complete', commit=str(i), question='題' * 600,
                     answer=dict(summary='第一句。' + '字' * 596, evidence=evidence)) for i in range(5)]
    messages.extend(dict(status=status, answer=messages[0]['answer']) for status in ('pending', 'failed', 'interrupted'))
    assert conversation_digest([]) == conversation_digest(messages[5:]) == []
    assert conversation_digest(messages) == [
        dict(commit=str(i), question='題' * 400, summary='第一句。',
             evidence=[f'f.py:{line}-{line + 1}' for line in range(1, 6)]) for i in (2, 3, 4)]
    messages[4]['answer']['summary'] = '界' * 399 + ' ' + '尾' * 200
    assert conversation_digest(messages, 1)[0]['summary'] == '界' * 399
    messages[4]['answer']['summary'] = '🌲' * 600
    assert conversation_digest(messages, 1)[0]['summary'] == '🌲' * 400


@pytest.mark.parametrize('code,expected', [
    ('unauthorized', 'Codex 尚未登入或登入已失效。請關閉 RepoLore 後從桌面捷徑重新開啟，依畫面完成登入。'),
    ('usageLimitExceeded', 'Codex 使用額度已達上限，請稍後再試，或在模型選單改用較低推理程度。'),
    ('contextWindowExceeded', '這題需要讀的內容超過模型上限，請縮小問題範圍後再問。'),
    ('serverOverloaded', 'Codex 服務暫時忙碌，請稍後重試。'),
    ({'responseTooManyFailedAttempts': {}}, 'Codex 服務暫時忙碌，請稍後重試。'),
    ('ServerBusyError', 'Codex 服務暫時忙碌，請稍後重試。'),
    ('RetryLimitExceededError', 'Codex 服務暫時忙碌，請稍後重試。'),
    ('TransportClosedError', '與 Codex 的連線中斷，請確認網路後重試。'),
    ('CodexError', 'Codex 呼叫失敗；請檢查登入狀態、模型可用性與連線，結構索引仍保留'),
])
def test_sdk_failure_saves_safe_message_and_logs_only_type(repository, sdk_backend, code, expected):
    from openai_codex import errors
    exception = getattr(errors, code, None) if isinstance(code, str) else None
    if exception and issubclass(exception, errors.JsonRpcError):
        sdk_backend.failure = exception(-32000, 'private SDK details')
    elif exception:
        sdk_backend.failure = exception('private SDK details unauthorized')
    else:
        sdk_backend.failure = code
    project, _ = prepare(repository, sdk_backend)
    with closing(project):
        project.dispatch({'action': 'index'})
        with pytest.raises(RuntimeError) as error:
            project.ask({'question': 'private question'})
        message, = project.conversation()['messages']
        assert message['status'] == 'failed' and message['answer'] is None
        assert message['error'] == str(error.value) == expected
        timings = project.session.timings.path.read_text(encoding='utf-8')
        assert 'private' not in timings
        model = json.loads(timings.splitlines()[-1])
        assert model['error_type'] == (code if exception else 'TurnError')
        assert model['stage'] == 'model' and not model['success']
        assert model['reasoning_effort'] == 'medium' and model['tokens'] is None


@pytest.mark.parametrize('stop', [True, False])
def test_transport_failure_preserves_stop_and_timeout_priority(tmp_path, monkeypatch, stop):
    from openai_codex.errors import TransportClosedError
    from app.agent.codex_backend import CodexBackend, ModelStopped
    from types import SimpleNamespace

    closed = threading.Event()
    with closing(CodexBackend(tmp_path)) as backend:
        backend.client = SimpleNamespace(close=closed.set)

        def blocked(*args):
            if stop:
                backend.stop()
            assert closed.wait(3)
            raise TransportClosedError('private SDK details')

        monkeypatch.setattr(backend, '_run', blocked)
        with pytest.raises(ModelStopped if stop else RuntimeError) as error:
            backend.run('chat', 'question', None, timeout_seconds=3 if stop else 0.05)
        assert str(error.value) == ('已停止，可重試' if stop else 'Codex 分析逾時；請檢查連線或縮小問題範圍，靜態索引仍保留')
