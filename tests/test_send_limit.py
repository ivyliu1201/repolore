import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from threading import Barrier

import pytest

from app.agent.disclosure import current_turn, disclosure_rows, read_receipts, sent_items
from app.agent.progress import QuestionProgress, question_progress
from app.agent.runtime_policy import runtime_config
from app.agent.session import AgentSession
from app.indexer import index_repository
from app.main import main
from app.settings import resolve_send_limit
from app.source_tools import SendLimitReached, SideReserved, SourceTools
from app.storage import Storage
from app.workspace.project import WebProject
from tests.support.fake_backend import Backend


@pytest.fixture
def source(repository, tmp_path):
    repo, database, write, commit, _ = repository
    write('service.py', '#' + '甲' * 399 + '\n#舊版\n#\n')
    write('other.py', '#另一個檔案\n')
    commit()
    write('service.py', '#' + '甲' * 399 + '\n#' + '乙' * 599 + '\n#\n')
    revision = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    return SourceTools(repo, database, revision, tmp_path / 'log.jsonl', send_limit=1000)


@pytest.fixture
def balanced(repository, tmp_path):
    repo, database, write, commit, _ = repository
    write('service.py', '#' * 637 + '\n' + '#needle' + 'x' * 40 + '\n' + '#' * 597 + '\n')
    write('web/App.vue', 'x' * 147 + '\nx\n')
    write('web/B.vue', 'x\n')
    write('README.md', 'x' * 157 + '\n')
    revision = commit()
    index_repository(repo, database)
    sides = {'web/App.vue': '前端', 'web/B.vue': '前端', 'service.py': '後端'}
    source = SourceTools(repo, database, revision, tmp_path / 'balanced.jsonl', send_limit=1000, sides=sides)
    source.begin_turn()
    return source


def test_side_reservation_rejects_read_and_search_without_exhausting_budget(balanced):
    assert balanced.read_source('service.py', 1, 1)['remaining_chars'] == 360
    with pytest.raises(SideReserved, match='後端 已用本輪 65% 額度，請先讀 前端 的入口：web/App.vue'):
        balanced.read_source('service.py', 2, 2)
    with pytest.raises(SideReserved):
        balanced.search_source('needle')
    receipts = read_receipts(balanced.evidence_log)
    assert [r['kind'] for r in receipts] == ['turn', 'read']
    assert not sent_items(receipts)['limit_reached']
    assert balanced.read_source('web/App.vue', 1, 1)['remaining_chars'] == 210
    assert balanced.read_source('service.py', 2, 2)['remaining_chars'] == 160
    assert balanced.read_source('README.md')['remaining_chars'] == 0
    with pytest.raises(SendLimitReached):
        balanced.read_source('service.py', 2, 2)
    balanced.begin_turn()
    balanced.read_source('service.py', 1, 1)
    balanced.read_source('web/App.vue', 2, 2)
    with pytest.raises(SideReserved, match='入口：web/B.vue'):
        balanced.search_source('needle')
    balanced.read_source('web/B.vue')
    assert balanced.search_source('needle')['remaining_chars'] == 305


def test_side_reservation_serializes_parallel_reads(balanced):
    balanced.read_source('service.py', 3, 3)
    barrier = Barrier(2)

    def read():
        barrier.wait(timeout=10)
        return balanced.read_source('service.py', 2, 2)

    with ThreadPoolExecutor(max_workers=2) as pool:
        calls = [pool.submit(read) for _ in range(2)]
    assert sum(call.exception() is None for call in calls) == 1
    assert sum(isinstance(call.exception(), SideReserved) for call in calls) == 1
    receipts = read_receipts(balanced.evidence_log)
    assert [r['kind'] for r in receipts] == ['turn', 'read', 'read']
    assert sent_items(receipts)['chars'] == 650


def test_stdio_reconstructs_sides_and_keeps_round_open(balanced):
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    config = runtime_config(balanced)['mcp_servers']['repolore']

    async def exercise():
        params = StdioServerParameters(command=config['command'], args=config['args'])
        async with stdio_client(params) as streams, ClientSession(*streams) as client:
            await client.initialize()
            query = dict(path='service.py', start=1, end=1)
            assert not (await client.call_tool('read_source', query)).is_error
            reply = await client.call_tool('search_source', dict(query='needle'))
            assert reply.is_error and 'web/App.vue' in reply.content[0].text
            assert not (await client.call_tool('read_source', dict(path='web/App.vue'))).is_error
            assert not (await client.call_tool('search_source', dict(query='needle'))).is_error

    asyncio.run(exercise())
    assert not sent_items(read_receipts(balanced.evidence_log))['limit_reached']


def test_mode_limits_and_unread_reset_in_one_log(source):
    class Recording(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            self.log = tools.evidence_log
            assert tools.sides is None
            answer['unread'] = [dict(path='other.py', reason='確認入口')]
            return answer

    backend = Recording()
    with closing(AgentSession(source.repository.root, source.database, backend)) as session:
        for mode in ('overview', 'chat', 'explain'):
            assert session.ask(mode, 'Question')['unread'] == []
        assert [r['limit'] for r in read_receipts(backend.log) if r['kind'] == 'turn'] == [120000, 60000, 60000]


def test_unread_uses_only_this_turn_and_keeps_first_ten_valid_paths(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write('service.py', 'x = 1\ny = 2\n')
    paths = [f'item{i}.py' for i in range(12)]
    for path in paths + ['excluded.py']:
        write(path, 'pass\n')
    commit()
    with Storage(database) as store:
        store.save_exclusions(str(repo.resolve()), ['excluded.py'])
        store.confirm_sending(str(repo.resolve()))
    index_repository(repo, database)
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: 25 if mode == 'overview' else 20)
    valid = [dict(path=path, reason='確認資料來源') for path in paths]

    class Limited(Backend):
        def run(self, mode, question, tools):
            if not self.calls:
                tools.read_source(paths[0])
                return super().run(mode, question, tools)
            answer = super().run(mode, question, tools)
            with pytest.raises(SendLimitReached):
                tools.read_source(paths[0])
            answer['unread'] = [
                None, {}, dict(path=[], reason='格式錯誤'), dict(path='missing.py', reason='不存在'),
                dict(path='excluded.py', reason='已排除'), dict(path='service.py', reason='已讀'),
                dict(path=paths[0], reason=' '), dict(path=paths[0], reason='字' * 31),
                valid[0], dict(path=paths[0], reason='重複'), *valid[1:]]
            return answer

    backend = Limited()
    with closing(AgentSession(repo, database, backend)) as session:
        session.ask('overview', 'First')
        assert session.ask('chat', 'Second')['unread'] == valid[:10]
    assert len(backend.calls) == 3
    assert json.loads(backend.calls[-1][1].splitlines()[-1])['unread'] == valid[:10]


def test_repair_shares_limit_and_the_next_question_starts_fresh(source, monkeypatch):
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: 1000)

    class Repair(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            answer['claims'][0]['evidence'][0]['end'] = 1
            if len(self.calls) == 2:
                with pytest.raises(ValueError) as error:
                    tools.read_source('service.py', 1, 1)
                assert str(error.value) == '已達本輪送出上限（1000 字元），不能再讀取來源。請依已讀證據完成回答；仍需查證的來源列入 unread，不要在 summary、claims 或 risks 提到送出上限。'
            else:
                tools.read_source('service.py', 1, 1)
                tools.read_source('service.py', 1, 1)
            if len(self.calls) == 1:
                answer['candidates'] = [dict(classification='可能修改', path='missing.py', symbol='')]
            self.log = tools.evidence_log
            return answer

    backend = Repair(read=False)
    with closing(AgentSession(source.repository.root, source.database, backend)) as session:
        first = session.ask('chat', 'First', reference='first')
        assert first['sent']['chars'] == 806 and first['sent']['limit_reached'] is True
        assert len(first['sent']['items']) == 2
        with Storage(source.database) as store:
            rows = store.connection.execute('SELECT kind FROM disclosures ORDER BY id')
            assert [row['kind'] for row in rows] == ['read', 'read']
        second = session.ask('chat', 'Second', reference='second')
        assert second['sent']['chars'] == 806 and second['sent']['limit_reached'] is False
        receipts = read_receipts(backend.log)
        assert [r['kind'] for r in receipts] == ['turn', 'read', 'read', 'limit', 'turn', 'read', 'read']
        assert receipts[0] == receipts[4] == {'kind': 'turn', 'limit': 1000}
        assert receipts[3] == dict(kind='limit', tool='read_source', commit=source.revision)
        timings = read_receipts(session.timings.path)
        assert [(r['chars'], r['limit_reached']) for r in timings if r['stage'] == 'model'] == [
            (806, False), (806, True), (806, False)]


def test_progress_handles_missing_log_and_filters_receipts_by_commit(tmp_path):
    database, log = tmp_path / 'project.sqlite3', tmp_path / 'receipts.jsonl'
    message = dict(id='q', updated_at='attempt', commit='abc', status='pending')
    QuestionProgress(database, 'q', 'attempt').begin('abc', log)
    empty = dict(stage='model', files_read=0, ranges_read=0, chars=0, limit=None, latest=None)
    assert question_progress(database, message) == empty

    receipts = [dict(kind='search', commit='abc', path='a.py', start=4, chars=30),
                dict(kind='read', commit='def', path='b.py', start=5, end=6, chars=80)]
    log.write_text(''.join(json.dumps(r) + '\n' for r in receipts) + '{"kind":', encoding='utf-8')
    assert question_progress(database, message) == dict(
        empty, chars=30, latest=dict(kind='search', path='a.py', start=4, end=4))


def test_exact_limit_and_control_records_are_not_evidence(source):
    log = source.evidence_log
    message = dict(id='q', updated_at='attempt', commit=source.revision, status='pending')
    QuestionProgress(source.database, 'q', 'attempt').begin(source.revision, log)
    source.send_limit = 1006
    source.begin_turn()
    assert source.read_source('service.py', 2, 2)['remaining_chars'] == 403
    assert source.read_source('service.py', 1, 1)['remaining_chars'] == 0
    assert sent_items(read_receipts(log))['limit_reached'] is False
    with pytest.raises(SendLimitReached, match='上限'):
        source.read_source('service.py', 3, 3)
    assert source.files()['total'] == 2
    receipts = read_receipts(log)
    assert sent_items(receipts)['chars'] == 1006
    assert [r['kind'] for r in sent_items(receipts)['items']] == ['read', 'read', 'metadata']
    assert [r['kind'] for r in disclosure_rows(receipts, 'root', 'chat', 'q')] == ['read', 'read', 'metadata']
    assert question_progress(source.database, message) == dict(
        stage='model', files_read=1, ranges_read=2, chars=1006, limit=1006,
        latest=dict(kind='read', path='service.py', start=1, end=1))
    reader = SourceTools(source.repository.root, source.database, source.revision, log)
    reads, commits = reader.session_evidence()
    assert [r['start'] for r in reads] == [2, 1] and not commits
    assert len(source.read_ranges) == 2


def test_model_failure_keeps_usage_and_only_accepted_disclosures(source, monkeypatch):
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: 603)

    class FailingBackend(Backend):
        def run(self, mode, question, tools):
            tools.read_source('service.py', 2, 2)
            with pytest.raises(ValueError, match='603 字元'):
                tools.read_source('service.py', 3, 3)
            raise RuntimeError('model failed')

    with closing(AgentSession(source.repository.root, source.database, FailingBackend())) as session:
        with pytest.raises(RuntimeError, match='model failed'):
            session.ask('chat', 'Question')
        timing, = (r for r in read_receipts(session.timings.path) if r['stage'] == 'model')
        assert timing['success'] is False
        assert timing['chars'] == 603 and timing['limit_reached'] is True
    with Storage(source.database) as store:
        rows = store.connection.execute('SELECT kind, start, end FROM disclosures')
        assert [tuple(row) for row in rows] == [('read', 2, 2)]


def test_web_and_cli_return_usage_after_rejection(source, monkeypatch, capsys):
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: 1007)

    class Limited(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            with pytest.raises(ValueError, match='1007 字元'):
                tools.read_source('service.py', 3, 3)
            answer['unread'] = [dict(path='other.py', reason='確認其他入口')]
            return answer

    root, database = source.repository.root, source.database
    with closing(WebProject(root, database, Limited())) as project:
        project.dispatch({'action': 'index'})
        indexed = project.dispatch({'action': 'map'})['project']
        persisted = json.loads(project.overview_path.read_text(encoding='utf-8'))
        node = next(n['id'] for n in indexed['nodes'] if n['type'] == 'Feature')
        explanation = project.dispatch(dict(action='explain', commit=source.revision, node=node))['answer']
        chat = project.dispatch(dict(action='ask', question='Status?', message_id='limited'))['answer']
        saved = project.conversation()['messages'][0]['answer']
    monkeypatch.setattr('app.agent.session.CodexBackend', lambda _: Limited())
    assert main(['ask', str(root), 'Status?', '--database', str(database)]) == 0
    cli = json.loads(capsys.readouterr().out)
    for answer in (indexed['overview'], persisted, explanation, chat, saved, cli):
        assert answer['unread'] == [dict(path='other.py', reason='確認其他入口')]
        read = dict(kind='read', path='service.py', start=1, end=2)
        if answer is explanation:
            assert answer['sent'] == dict(items=[read], chars=1007, limit_reached=True, tokens=None)
        else:
            assert answer['sent'] == dict(items=[read, read], chars=2014, rounds=2, limit_reached=True, tokens=None)


def test_no_turn_or_log_means_unlimited(source):
    local = SourceTools(source.repository.root, source.database, source.revision, send_limit=1)
    for tools in (local, source):
        result = tools.read_source('service.py')
        assert len(result['text']) > 1000 and 'remaining_chars' not in result
    assert current_turn(read_receipts(source.evidence_log))[0] is None


def test_concurrent_reads_share_one_budget(source):
    source.begin_turn()
    barrier = Barrier(2)

    def read():
        barrier.wait(timeout=10)
        return source.read_source('service.py', 2, 2)

    with ThreadPoolExecutor(max_workers=2) as pool:
        calls = [pool.submit(read) for _ in range(2)]
    assert sum(call.exception() is None for call in calls) == 1
    assert sum(isinstance(call.exception(), ValueError) for call in calls) == 1
    receipts = read_receipts(source.evidence_log)
    assert [r['kind'] for r in receipts] == ['turn', 'read', 'limit']
    assert sent_items(receipts)['chars'] == 603


def test_remaining_counts_search_history_and_empty_matches(source):
    source.send_limit = 10000
    source.begin_turn()
    assert source.search_source('absent')['remaining_chars'] == 10000
    search = source.search_source('#')
    remaining = 10000 - sum(len(hit['text']) for hit in search['matches'])
    assert search['remaining_chars'] == remaining
    blame = source.blame('service.py', 1, 3)
    remaining -= sum(len(segment['summary']) for segment in blame['segments'])
    assert blame['remaining_chars'] == remaining
    info = source.commit_info(source.revision)
    assert info['remaining_chars'] == remaining - len(info['message']) - len(info['diff'])


def test_content_tools_count_each_returned_field_and_reject_whole_calls(source):
    log = source.evidence_log
    search = source.search_source('#')
    blame = source.blame('service.py', 1, 3)
    info = source.commit_info(blame['segments'][0]['commit'])
    expected = ([len(hit['text']) for hit in search['matches']]
                + [len(s['summary']) for s in blame['segments']]
                + [len(info['message']) + len(info['diff']), 0])
    assert [r['chars'] for r in read_receipts(log)] == expected

    host = SourceTools(source.repository.root, source.database, source.revision, log, send_limit=1)
    offset = host.begin_turn()
    with pytest.raises(ValueError, match='1 字元'):
        source.search_source('#')
    with pytest.raises(ValueError, match='1 字元'):
        source.blame('service.py', 1, 3)
    with pytest.raises(ValueError, match='1 字元'):
        source.commit_info(info['target'])
    receipts = read_receipts(log, offset)
    assert receipts == [dict(kind='limit', tool=tool, commit=source.revision)
                        for tool in ('search_source', 'blame', 'commit_info')]
    assert sent_items(receipts) == dict(items=[], chars=0, limit_reached=True)


def test_numbered_read_uses_real_mcp_response_and_host_turn(source):
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    config = runtime_config(source)['mcp_servers']['repolore']
    args = config['args']
    assert args[args.index('--send-limit') + 1] == '1000'
    source.begin_turn()

    async def exercise():
        params = StdioServerParameters(command=config['command'], args=args)
        async with stdio_client(params) as streams, ClientSession(*streams) as client:
            await client.initialize()
            query = dict(path='service.py', start=1, end=1, numbered=True)
            response = await client.call_tool('read_source', query)
            assert not response.is_error
            result = json.loads(response.content[0].text)
            assert result['text'] == '1: #' + '甲' * 399
            assert 'numbered_text' not in result and result['remaining_chars'] == 597
            assert read_receipts(source.evidence_log)[-1]['chars'] == len(result['text'])
            second = await client.call_tool('read_source', {**query, 'numbered': False})
            assert json.loads(second.content[0].text) == {**result, 'remaining_chars': 194}
            rejected = await client.call_tool('read_source', query)
            assert rejected.is_error and '已達本輪送出上限' in rejected.content[0].text
            source.send_limit = 400
            source.begin_turn()
            rejected = await client.call_tool('read_source', query)
            assert rejected.is_error and '400 字元' in rejected.content[0].text
            source.send_limit = 403
            source.begin_turn()
            response = await client.call_tool('read_source', {**query, 'numbered': False})
            assert json.loads(response.content[0].text) == {**result, 'remaining_chars': 0}

    asyncio.run(exercise())


def test_send_limit_configuration(tmp_path):
    config = tmp_path / 'agent.toml'
    config.write_text('[agent]\n', encoding='utf-8')
    assert resolve_send_limit(config) == resolve_send_limit() == 60000
    config.write_text('[agent]\nrequest_source_chars = 17', encoding='utf-8')
    assert resolve_send_limit(config) == 17
    assert resolve_send_limit(config, mode='overview') == resolve_send_limit(mode='overview') == 120000
    config.write_text('[agent]\nmap_source_chars = 31', encoding='utf-8')
    assert resolve_send_limit(config, mode='overview') == 31
    for invalid in ('0', '-1', '"2"', 'true', '1.5'):
        config.write_text(f'[agent]\nrequest_source_chars = {invalid}', encoding='utf-8')
        with pytest.raises(ValueError, match='request_source_chars'):
            resolve_send_limit(config)
        config.write_text(f'[agent]\nmap_source_chars = {invalid}', encoding='utf-8')
        with pytest.raises(ValueError, match='agent.map_source_chars 必須是正整數'):
            resolve_send_limit(config, mode='overview')


def test_invalid_setting_stops_before_model_start(source, tmp_path, monkeypatch):
    config = tmp_path / 'agent.toml'
    config.write_text('[agent]\nrequest_source_chars = true', encoding='utf-8')
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: resolve_send_limit(config))
    backend = Backend()
    with closing(AgentSession(source.repository.root, source.database, backend)) as session:
        with pytest.raises(ValueError, match='request_source_chars'):
            session.ask('chat', 'Question')
    assert backend.calls == []


def test_carried_ranges_do_not_spend_the_next_turn_budget(source):
    carried = [dict(commit=source.revision, path='service.py', start=1, end=1)]
    for limit in (603, 602):
        source.send_limit = limit
        source.begin_turn(carried=carried)
        assert read_receipts(source.evidence_log)[-1]['carried'] == carried
        if limit == 603:
            assert source.read_source('service.py', 2, 2)['remaining_chars'] == 0
        else:
            with pytest.raises(SendLimitReached):
                source.read_source('service.py', 2, 2)
            assert sent_items(read_receipts(source.evidence_log)) == dict(items=[], chars=0, limit_reached=True)
