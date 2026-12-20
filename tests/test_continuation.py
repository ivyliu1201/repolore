from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import threading
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from app.agent.codex_backend import CodexBackend
from app.agent.session import ModelStopped
from app.source_tools import SendLimitReached
from app.storage import Storage
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server
from app.workspace.project import WebProject
from tests.support.fake_backend import Backend, sdk_turn

FRONT = 'web/App.vue'
SOURCE = dict(path='service.py', start=1, end=2)
VIEW = dict(path=FRONT, start=1, end=3)
VUE_LINES = ['<script setup>', 'function submitBatch() { return 1; }', '</script>']
VIEW_CHARS = len('\n'.join(f'{n}: {line}' for n, line in enumerate(VUE_LINES, 1)))
ASK = dict(action='ask', question='怎麼新增？', message_id='batch')
MORE = dict(action='ask_continue', message_id='batch')
MAP = {'action': 'map', 'continue': True}


class Limited(Backend):
    def __init__(self):
        super().__init__(read=False)
        self.started = threading.Event()
        self.failure = None

    def run(self, mode, question, tools):
        answer = super().run(mode, question, tools)
        if mode == 'chat' and len(self.calls) > 1:
            assert '本對話先前的問答摘要' not in question
            assert tools.carried
        if len(self.calls) == 1:
            tools.read_source('service.py')
            if mode == 'overview':
                # Exhaust the total budget without exceeding either side's share.
                tools.read_source('service.py')
                tools.read_source('service.py')
            with pytest.raises(SendLimitReached):
                tools.read_source(FRONT)
            answer.update(unread=[dict(path=FRONT, reason='確認操作')], risks=['缺少前端'],
                          features=[dict(name=name, description=name, evidence=[SOURCE])
                                    for name in ('批次新增', '查詢')])
            return answer

        self.data = json.loads(question.splitlines()[-1])
        if mode == 'chat' and len(self.calls) > 2:
            assert self.data['unread'] == []
            assert dict(commit=tools.revision, **VIEW) in self.data['carried']
        else:
            assert tools.read_source(FRONT)['remaining_chars'] == (50 if mode == 'overview' else 0)
        self.started.set()
        if self.failure == 'stop':
            assert self.stopped.wait(5)
        if self.failure == 'error':
            raise RuntimeError('模型失敗')
        if mode == 'chat':
            answer.update(summary='完整回答', features=[], claims=[dict(text='前後端', status='Verified',
                                                               evidence=[SOURCE, VIEW])])
            if self.failure == 'limit':
                with pytest.raises(SendLimitReached):
                    tools.read_source('service.py')
                answer['unread'] = [dict(path='service.py', reason='已讀')]
        else:
            answer.update(summary='', claims=[], risks=['需要確認權限'],
                          features=[dict(name=name, description='前後端說明', evidence=[VIEW, VIEW])
                                    for name in ('批次新增', '匯出')],
                          layers=[dict(path=FRONT, symbol='', layer='入口', side='前端', reason='操作入口'),
                                  dict(path=FRONT, symbol='submitBatch', layer='流程', side='前端', reason='送出批次')])
        return answer


@pytest.fixture
def auto_workspace(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write('service.py', 'x = 1\ny = 2\n')
    write(FRONT, '\n'.join(VUE_LINES) + '\n')
    commit()
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: VIEW_CHARS + (50 if mode == 'overview' else 0))
    backend = Limited()
    with closing(Workspace(factory=lambda root: WebProject(root, database, backend))) as workspace:
        workspace.open_project(repo)
        workspace.execute(dict(action='consent', accepted=True))
        workspace.execute(dict(action='index'))
        yield workspace


@pytest.fixture
def workspace(auto_workspace, monkeypatch):
    # Exercise the single manual round independently of the automatic loop.
    monkeypatch.setattr('app.agent.session.resolve_auto_rounds', lambda: 1)
    monkeypatch.setattr('app.workspace.catalog.resolve_auto_rounds', lambda: 1)
    return auto_workspace


@pytest.mark.parametrize('limited', [False, True])
def test_continue_after_restart_uses_only_this_messages_receipts(repository, workspace, limited):
    repo, database, *_ = repository
    first = workspace.execute(ASK.copy())['answer']
    assert first['sent']['limit_reached'] and first['unread']
    backend = workspace.worker.session.backend
    workspace.worker.close()
    workspace.open_project(repo)
    if limited:
        backend.failure = 'limit'
    with create_server(0, workspace) as server:
        result = post(server, 'ask/continue', message_id='batch')
    second = result['answer']
    assert backend.data['question'] == ASK['question']
    assert backend.data['carried'] == [dict(commit=first['commit'], **SOURCE)]
    assert backend.data['unread'] == first['unread']
    assert backend.data['answer']['summary'] == first['summary']
    assert second['summary'] == '完整回答' and second['unread'] == []
    assert second['claims'][0]['evidence'] == [SOURCE, VIEW]
    assert second['sent'] == dict(items=[dict(kind='read', **SOURCE), dict(kind='read', **VIEW)],
                                  chars=first['sent']['chars'] + VIEW_CHARS,
                                  rounds=2, limit_reached=limited, tokens=None)
    message, = workspace.worker.conversation()['messages']
    assert message['id'] == result['message_id'] == 'batch' and message['answer'] == second
    with Storage(database) as store:
        rows = store.connection.execute('SELECT reference, path FROM disclosures ORDER BY id')
        assert list(map(tuple, rows)) == [('batch', 'service.py'), ('batch', FRONT)]


def post(server, path, **fields):
    with ThreadPoolExecutor() as pool:
        pool.submit(server.handle_request)
        req = Request(f'http://127.0.0.1:{server.server_port}/api/{path}', json.dumps(fields).encode(),
                      {'Content-Type': 'application/json', 'X-RepoLore-Request': '1'})
        with urlopen(req, timeout=10) as response:
            return json.load(response)


@pytest.mark.parametrize('reason', ['old', 'incomplete', 'limit', 'commit', 'excluded', 'consent',
                                    'map_commit', 'map_excluded', 'empty', 'rebuild'])
def test_rejection_does_not_write(repository, workspace, reason):
    repo, database, write, commit, _ = repository
    is_map = reason.startswith('map_') or reason in ('empty', 'rebuild')
    workspace.execute(dict(action='map') if is_map else ASK.copy())
    project = workspace.worker
    if reason in ('commit', 'map_commit'):
        write('next.py', 'x = 2\n')
        commit()
    if reason in ('excluded', 'map_excluded'):
        workspace.execute(dict(action='exclusions', patterns=['service.py']))
    if reason == 'empty':
        project.overview['unread'] = []
        project.overview['features'][0]['evidence'].append(VIEW)
    with Storage(database) as store:
        cid = project.saved_conversation['id']
        if reason == 'old':
            store.begin_message(cid, 'next', '另一題', None, project.repository.head(), None)
        if reason == 'incomplete':
            store.begin_continuation(store.messages(cid)[0])
        if reason == 'limit':
            answer = store.messages(cid)[0]['answer']
            answer['sent']['limit_reached'] = False
            store.finish_message(cid, 'batch', answer=answer)
        if reason == 'consent':
            with store.connection:
                store.connection.execute('DELETE FROM project_settings')
    before = database.read_bytes()
    original = project.overview_path.read_bytes() if is_map else None
    with create_server(0, workspace) as server, pytest.raises(HTTPError) as error:
        if is_map:
            post(server, 'map', **{'continue': True, 'rebuild': reason == 'rebuild'})
        else:
            post(server, 'ask/continue', message_id='batch')
    assert error.value.code == 400
    message = json.load(error.value)['error']
    assert any('\u4e00' <= char <= '\u9fff' for char in message)
    if reason == 'empty':
        assert message == '沒有可補讀的來源'
    if reason == 'map_commit':
        assert message == '專案版本已變更，請更新功能地圖'
    assert database.read_bytes() == before
    if is_map:
        assert project.overview_path.read_bytes() == original


@pytest.mark.parametrize('failure', ['stop', 'error'])
@pytest.mark.parametrize('is_map', [False, True])
def test_failure_preserves_result_and_partial_disclosures(workspace, failure, is_map):
    project = workspace.worker
    backend = project.session.backend
    first = workspace.execute(dict(action='map') if is_map else ASK.copy())
    original = project.overview_path.read_bytes() if is_map else first['answer']
    backend.failure = failure
    with ThreadPoolExecutor() as pool:
        work = pool.submit(workspace.execute, MAP if is_map else MORE)
        assert backend.started.wait(5)
        if failure == 'stop':
            if not is_map:
                state = workspace.execute(dict(action='conversation'))
                message, = state['conversation']['messages']
                assert state['work']['message_id'] == 'batch'
                assert message['status'] == 'pending' and message['answer'] == original
                assert message['progress']['files_read'] == 1
            with pytest.raises(ValueError, match='尚未完成'):
                workspace.execute(MORE)
            assert workspace.execute(dict(action='stop'))['stopped']
        with pytest.raises(ModelStopped if failure == 'stop' else RuntimeError):
            work.result()
    assert project.read_disclosures({})['disclosures']['total'] == (4 if is_map else 2)
    if is_map:
        assert project.overview_path.read_bytes() == original
        assert project.overview == first['project']['overview']
    else:
        message, = project.conversation()['messages']
        assert message['answer'] == original and message['status'] == 'complete'
        assert message['continue_error'] == ('已停止，可重試' if failure == 'stop' else '模型失敗')
        backend.failure = None
        assert workspace.execute(MORE)['answer']['summary'] == '完整回答'
        assert not project.conversation()['messages'][0]['continue_error']


def test_continue_map_only_merges_new_evidence(workspace):
    first = workspace.execute(dict(action='map'))['project']['overview']
    result = workspace.execute(MAP)['project']
    second = result['overview']
    assert workspace.worker.session.backend.data['targets'] == [FRONT]
    assert workspace.worker.session.backend.data['reading_outline']['前端'][0]['path'] == FRONT
    assert [item['name'] for item in second['features']] == ['批次新增', '查詢', '匯出']
    feature, other, added = second['features']
    assert other == first['features'][1]
    assert feature['evidence'] == [SOURCE, VIEW] and added['evidence'] == [VIEW]
    assert feature['description'] == '前後端說明'
    assert set(feature['sources']) == {'service.py', FRONT}
    assert feature['verified_commit'] == result['commit']
    assert second['layers'][FRONT]['side'] == '前端'
    assert second['symbol_labels'][FRONT + '#submitBatch']['layer'] == '流程'
    symbol = next(node for node in result['nodes'] if node['name'] == 'submitBatch')
    assert result['symbol_layers'][symbol['id']] == '流程'
    batch = next(node for node in result['nodes'] if node['name'] == '批次新增')
    assert any(edge['type'] == 'IMPLEMENTS' and edge['source'] == symbol['id'] and edge['target'] == batch['id']
               for edge in result['edges'])
    assert second['risks'] == ['需要確認權限']
    for key in ('summary', 'claims'):
        assert second[key] == first[key]
    assert second['sent']['rounds'] == 2 and not second['sent']['limit_reached']
    assert second['unread'] == []
    assert json.loads(workspace.worker.overview_path.read_bytes()) == second


def test_sdk_only_allows_carried_ranges_for_continuations(tmp_path):
    prompts = []

    def run(prompt, **options):
        prompts.append(json.loads(prompt)['instruction'])
        return sdk_turn()

    with closing(CodexBackend(tmp_path)) as backend:
        backend.model = 'synthetic'
        backend.catalog = [{'id': 'synthetic', 'supported_reasoning_efforts': ['medium']}]
        backend.client = SimpleNamespace(close=lambda: None)
        backend.thread = SimpleNamespace(id='same', turn=run)
        backend.revision = 'commit'
        tools = SimpleNamespace(revision='commit', send_limit=1000)
        backend.run('chat', 'carried', tools, reuse_thread=True)
        tools.carried = [dict(commit='commit', **SOURCE)]
        backend.run('chat', '補讀', tools, reuse_thread=True)
        assert 'Read every cited range' in prompts[0]
        assert 'without reading them again' in prompts[1]
        assert 'Read every cited range' not in prompts[1]


def test_interrupted_continuation_restores_the_saved_answer(repository, workspace):
    first = workspace.execute(ASK.copy())['answer']
    with Storage(repository[1]) as store:
        message, = store.messages(workspace.worker.saved_conversation['id'])
        store.begin_continuation(message)
    workspace.worker.close()
    workspace.open_project(repository[0])
    restored, = workspace.worker.conversation()['messages']
    assert restored['answer'] == first and restored['status'] == 'complete'
    assert '中斷' in restored['continue_error']


def test_continue_map_rolls_back_failed_publication(workspace, monkeypatch):
    original = workspace.execute(dict(action='map'))['project']
    catalog = workspace.worker.catalog
    before = catalog.overview_path.read_bytes()
    reconcile = catalog.reconcile

    def fail():
        reconcile()
        raise OSError('發布失敗')

    monkeypatch.setattr(catalog, 'reconcile', fail)
    with pytest.raises(OSError, match='發布失敗'):
        workspace.execute(MAP)
    assert catalog.overview_path.read_bytes() == before
    assert catalog.state()['nodes'] == original['nodes']
    assert catalog.state()['edges'] == original['edges']


def test_manual_map_prioritizes_missing_side_even_after_reading_it_below_limit(workspace, monkeypatch):
    backend = workspace.worker.session.backend
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: 10000)

    def run(mode, question, tools):
        answer = Backend.run(backend, mode, question, tools)
        tools.read_source(FRONT)
        if len(backend.calls) == 1:
            tools.read_source('service.py')
            answer['layers'] = [dict(path=FRONT, symbol='', layer='入口', side='前端', reason='頁面')]
        else:
            assert json.loads(question.splitlines()[-1])['targets'] == [FRONT, 'service.py']
            answer.update(summary='', claims=[])
            answer['features'][0]['evidence'] = [VIEW]
        return answer

    backend.run = run
    first = workspace.execute(dict(action='map'))['project']['overview']
    assert not first['sent']['limit_reached'] and FRONT in first['layers']
    workspace.worker.overview['unread'] = [dict(path='service.py', reason='其他範圍')]
    with create_server(0, workspace) as server:
        second = post(server, 'map', **{'continue': True})['project']['overview']
    assert second['features'][0]['evidence'] == [SOURCE, VIEW]
    with pytest.raises(ValueError, match='功能地圖未達送出上限'):
        workspace.execute(MAP)
    assert len(backend.calls) == 2


def test_targets_skip_covered_hints_and_keep_unread_first(workspace, monkeypatch):
    workspace.execute(dict(action='map'))
    catalog = workspace.worker.catalog
    catalog.overview['features'][0]['evidence'].append(VIEW)
    catalog.overview['layers'] = {FRONT: {}}
    paths = [f'page{i}.vue' for i in range(25)]
    monkeypatch.setattr('app.workspace.catalog.reading_hints',
                        lambda snapshot: {'後端': ['service.py'], '前端': [FRONT, *paths]})
    workspace.execute(MAP)
    assert workspace.worker.session.backend.data['targets'] == [FRONT, *paths[:19]]


def test_sdk_repair_and_automatic_round_share_thread_but_manual_retry_starts_new(auto_workspace, sdk_backend, monkeypatch):
    from app.agent import codex_backend
    from app.agent.disclosure import read_receipts
    from openai_codex.generated.v2_all import ThreadTokenUsage
    run = codex_backend._run_turn
    counts = dict(input_tokens=20, cached_input_tokens=7, output_tokens=8, reasoning_output_tokens=2, total_tokens=28)

    def with_usage(thread, prompt, **options):
        result = run(thread, prompt, **options)
        turns = sum(t == thread.id for t, _ in sdk_backend.turns)
        result.usage = ThreadTokenUsage(last=counts, total={k: v * turns for k, v in counts.items()})
        return result

    monkeypatch.setattr(codex_backend, '_run_turn', with_usage)
    project = auto_workspace.worker
    limited = project.session.backend
    project.session.backend = sdk_backend

    def respond(mode, question, tools):
        if len(sdk_backend.turns) == 1:
            answer = Backend().run(mode, question, tools)
            answer['candidates'] = [dict(classification='可能修改', path='missing.py', symbol='')]
            return answer
        return limited.run(mode, question, tools)

    sdk_backend.respond = respond
    limited.failure = 'limit'
    answer = auto_workspace.execute(ASK.copy())['answer']
    assert answer['sent']['rounds'] == 2
    assert 'missing.py' in sdk_backend.turns[1][1]
    assert [thread for thread, _ in sdk_backend.turns] == ['thread-1'] * 3
    assert answer['sent']['tokens'] == dict(input=60, cached_input=21, output=24, reasoning=6, total=84)
    records = read_receipts(project.session.timings.path)
    assert [r['tokens']['total'] for r in records if r['stage'] == 'model'] == [28, 28, 28]
    limited.failure = None
    manual = auto_workspace.execute(MORE)['answer']['sent']
    assert manual['rounds'] == 3 and manual['tokens']['total'] == 112
    assert sdk_backend.turns[-1][0] == 'thread-2'


def test_auto_chat_then_one_manual_round(auto_workspace):
    workspace = auto_workspace
    backend = workspace.worker.session.backend
    backend.failure = 'limit'
    result = workspace.execute(ASK.copy())
    message, = workspace.worker.conversation()['messages']
    answer = result['answer']
    assert message['status'] == 'complete' and message['answer'] == answer
    assert answer['summary'] == '完整回答' and answer['unread'] == []
    assert answer['sent']['rounds'] == 2 and answer['sent']['limit_reached']
    assert answer['sent']['chars'] == len("1: x = 1\n2: y = 2") + VIEW_CHARS
    assert backend.data['question'] == ASK['question']
    assert backend.data['carried'] == [dict(commit=answer['commit'], **SOURCE)]
    backend.failure = None
    assert workspace.execute(MORE)['answer']['sent']['rounds'] == 3
    assert len(backend.calls) == 3


@pytest.mark.parametrize('is_map', [True, False])
@pytest.mark.parametrize('failure', ['stop', 'error'])
def test_incomplete_auto_round_preserves_first_and_can_retry(auto_workspace, is_map, failure):
    workspace = auto_workspace
    project = workspace.worker
    backend = project.session.backend
    backend.failure = failure
    with ThreadPoolExecutor() as pool:
        work = pool.submit(workspace.execute, dict(action='map') if is_map else ASK.copy())
        assert backend.started.wait(5)
        if failure == 'stop':
            conversation = workspace.execute(dict(action='conversation'))['conversation']
            if is_map:
                assert not project.overview_path.exists()
                progress = conversation['map_progress']
                assert progress['sides'] == {'後端': dict(read=1, total=1), '前端': dict(read=1, total=1)}
            else:
                pending, = conversation['messages']
                progress = pending['progress']
            assert progress['round'] == 2 and progress['stage'] == 'model'
            assert progress['files_read'] == 2 and progress['latest']['path'] == FRONT
            assert workspace.execute(dict(action='stop'))['stopped']
        result = work.result()
    if is_map:
        first = result['project']['overview']
        assert result['project']['entry_paths'] == {'前端': [FRONT]}
        assert all(f['evidence'] == [SOURCE] for f in first['features'])
    else:
        message, = project.conversation()['messages']
        first = message['answer']
        assert message['status'] == 'complete' and first == result['answer']
    assert first['summary'] == 'Batch status returns ready.'
    assert first['sent']['incomplete_round'] == 2
    assert project.read_disclosures({})['disclosures']['total'] == (4 if is_map else 2)
    backend.failure = None
    retry = workspace.execute(MAP if is_map else MORE)
    answer = retry['project']['overview'] if is_map else retry['answer']
    assert answer['sent']['rounds'] == 2 and 'incomplete_round' not in answer['sent']


@pytest.mark.parametrize('both', [False, True])
def test_map_missing_side_without_limit_and_incremental(auto_workspace, repository, both):
    workspace = auto_workspace
    backend = workspace.worker.session.backend

    def run(mode, question, tools):
        answer = Backend.run(backend, mode, question, tools)
        if len(backend.calls) == 2 and not both:
            assert json.loads(question.splitlines()[-1])['targets'] == [FRONT]
            tools.read_source(FRONT)
            answer['features'][0]['evidence'] = [VIEW]
            answer['claims'] = []
        else:
            tools.read_source('service.py')
            if both and len(backend.calls) == 1:
                tools.read_source(FRONT)
                answer['features'][0]['evidence'].append(VIEW)
        return answer

    backend.run = run
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr('app.agent.session.resolve_send_limit', lambda mode: 1000)
        result = workspace.execute(dict(action='map'))['project']
        assert result['auto_rounds'] == 2
        assert len(backend.calls) == (1 if both else 2)
        assert result['overview']['features'][0]['evidence'] == [SOURCE, VIEW]
        assert not result['overview']['sent']['limit_reached']
        symbol = next(n for n in result['nodes'] if n['name'] == 'submitBatch')
        assert any(e['type'] == 'IMPLEMENTS' and e['source'] == symbol['id'] for e in result['edges'])
        repository[2]('service.py', 'x = 2\ny = 2\n')
        repository[3]()
        workspace.execute(dict(action='map'))
        assert len(backend.calls) == (2 if both else 3)


def test_entry_and_followups_are_checked_without_repair(repository):
    repo, database, write, commit, _ = repository
    write('service.py', 'method = "POST"\npath = "/api/batch"\ncmd = "do   work /other"\n' + '#' * 82 + '\n')
    commit()

    class Routes(Backend):
        def run(self, mode, question, tools):
            result = super().run(mode, question, tools)
            tools.read_source('service.py', 3, 4)
            result['features'] = [dict(result['features'][0], entry=entry) for entry in
                                  ('POST  /api/batch', 'do work', 'GET /api/batch', 'POST /other', '#' * 81, None)]
            result['followups'] = [' ', None, '字' * 31, ' 批次怎麼回滾？ ', '重試會重複嗎？', '哪裡記錄結果？', '還能匯出嗎？']
            return result

    backend = Routes()
    with closing(WebProject(repo, database, backend)) as project:
        project.dispatch(dict(action='consent', accepted=True))
        project.dispatch(dict(action='index'))
        answer = project.ask(ASK.copy())['answer']
        assert [item['entry'] for item in answer['features']] == ['POST /api/batch', 'do work', '', '', '', '']
        assert answer['followups'] == ['批次怎麼回滾？', '重試會重複嗎？', '哪裡記錄結果？']
        assert len(backend.calls) == 1


def test_auto_rounds_requires_positive_integer(tmp_path):
    from app.settings import resolve_auto_rounds
    config = tmp_path / 'agent.toml'
    for value in ('0', '-1', '1.5', 'true', '"2"'):
        config.write_text(f'[agent]\nauto_rounds = {value}', encoding='utf-8')
        with pytest.raises(ValueError, match='agent.auto_rounds 必須是正整數'):
            resolve_auto_rounds(config)


def test_map_retry_without_limit_and_unique_progress(auto_workspace):
    workspace = auto_workspace
    backend = workspace.worker.session.backend

    def run(mode, question, tools):
        answer = Backend.run(backend, mode, question, tools)
        if len(backend.calls) == 1:
            tools.read_source('service.py')
            tools.read_source('service.py')
            progress = workspace.execute(dict(action='conversation'))['conversation']['map_progress']
            assert progress['sides'] == {'後端': dict(read=1, total=1), '前端': dict(read=0, total=1)}
            assert progress['ranges_read'] == 2
        else:
            tools.read_source(FRONT)
            if len(backend.calls) == 2:
                raise RuntimeError('模型失敗')
            answer.update(claims=[], features=[dict(name='Batch status', description='前後端',
                                                   evidence=[VIEW], entry='submitBatch')])
        return answer

    backend.run = run
    first = workspace.execute(dict(action='map'))['project']['overview']
    assert not first['sent']['limit_reached'] and first['sent']['incomplete_round'] == 2
    project = workspace.execute(MAP)['project']
    assert project['overview']['sent']['rounds'] == 2
    feature, = [node for node in project['nodes'] if node['type'] == 'Feature']
    assert feature['entry'] == 'submitBatch' and feature['evidence'] == [SOURCE, VIEW]
    assert 'map_progress' not in workspace.worker.conversation()
