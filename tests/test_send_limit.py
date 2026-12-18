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
from app.source_tools import SourceTools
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


def test_repair_shares_limit_and_the_next_question_starts_fresh(source, monkeypatch):
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda: 1000)

    class Repair(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            answer['claims'][0]['evidence'][0]['end'] = 1
            if len(self.calls) == 2:
                with pytest.raises(ValueError) as error:
                    tools.read_source('service.py', 1, 1)
                assert str(error.value) == '已達本次請求的送出上限（1000 字元）；請改用已取得的證據作答，並說明已達送出上限。'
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
        assert first['sent']['chars'] == 800 and first['sent']['limit_reached'] is True
        assert len(first['sent']['items']) == 2
        with Storage(source.database) as store:
            rows = store.connection.execute('SELECT kind FROM disclosures ORDER BY id')
            assert [row['kind'] for row in rows] == ['read', 'read']
        second = session.ask('chat', 'Second', reference='second')
        assert second['sent']['chars'] == 800 and second['sent']['limit_reached'] is False
        receipts = read_receipts(backend.log)
        assert [r['kind'] for r in receipts] == ['turn', 'read', 'read', 'limit', 'turn', 'read', 'read']
        assert receipts[0] == receipts[4] == {'kind': 'turn', 'limit': 1000}
        assert receipts[3] == dict(kind='limit', tool='read_source', commit=source.revision)
        timings = read_receipts(session.timings.path)
        assert [(r['chars'], r['limit_reached']) for r in timings if r['stage'] == 'model'] == [
            (800, False), (800, True), (800, False)]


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
    source.begin_turn()
    source.read_source('service.py', 2, 2)
    source.read_source('service.py', 1, 1)
    assert sent_items(read_receipts(log))['limit_reached'] is False
    with pytest.raises(ValueError, match='上限'):
        source.read_source('service.py', 3, 3)
    assert source.files()['total'] == 2
    receipts = read_receipts(log)
    assert sent_items(receipts)['chars'] == 1000
    assert [r['kind'] for r in sent_items(receipts)['items']] == ['read', 'read', 'metadata']
    assert [r['kind'] for r in disclosure_rows(receipts, 'root', 'chat', 'q')] == ['read', 'read', 'metadata']
    assert question_progress(source.database, message) == dict(
        stage='model', files_read=1, ranges_read=2, chars=1000, limit=1000,
        latest=dict(kind='read', path='service.py', start=1, end=1))
    reader = SourceTools(source.repository.root, source.database, source.revision, log)
    reads, commits = reader.session_evidence()
    assert [r['start'] for r in reads] == [2, 1] and not commits
    assert len(source.read_ranges) == 2


def test_model_failure_keeps_usage_and_only_accepted_disclosures(source, monkeypatch):
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda: 600)

    class FailingBackend(Backend):
        def run(self, mode, question, tools):
            tools.read_source('service.py', 2, 2)
            with pytest.raises(ValueError, match='600 字元'):
                tools.read_source('service.py', 3, 3)
            raise RuntimeError('model failed')

    with closing(AgentSession(source.repository.root, source.database, FailingBackend())) as session:
        with pytest.raises(RuntimeError, match='model failed'):
            session.ask('chat', 'Question')
        timing, = (r for r in read_receipts(session.timings.path) if r['stage'] == 'model')
        assert timing['success'] is False
        assert timing['chars'] == 600 and timing['limit_reached'] is True
    with Storage(source.database) as store:
        rows = store.connection.execute('SELECT kind, start, end FROM disclosures')
        assert [tuple(row) for row in rows] == [('read', 2, 2)]


def test_web_and_cli_return_usage_after_rejection(source, monkeypatch, capsys):
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda: 1001)

    class Limited(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            with pytest.raises(ValueError, match='1001 字元'):
                tools.read_source('service.py', 3, 3)
            return answer

    root, database = source.repository.root, source.database
    with closing(WebProject(root, database, Limited())) as project:
        project.dispatch({'action': 'index'})
        indexed = project.dispatch({'action': 'map'})['project']
        node = next(n['id'] for n in indexed['nodes'] if n['type'] == 'Feature')
        explanation = project.dispatch(dict(action='explain', commit=source.revision, node=node))['answer']
        chat = project.dispatch(dict(action='ask', question='Status?', message_id='limited'))['answer']
        saved = project.conversation()['messages'][0]['answer']
    monkeypatch.setattr('app.agent.session.CodexBackend', lambda _: Limited())
    assert main(['ask', str(root), 'Status?', '--database', str(database)]) == 0
    cli = json.loads(capsys.readouterr().out)
    for answer in (indexed['overview'], explanation, chat, saved, cli):
        assert answer['sent'] == dict(items=[dict(kind='read', path='service.py', start=1, end=2)],
                                      chars=1001, limit_reached=True)


def test_no_turn_or_log_means_unlimited(source):
    local = SourceTools(source.repository.root, source.database, source.revision, send_limit=1)
    for tools in (local, source):
        assert len(tools.read_source('service.py')['text']) > 1000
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
    assert sent_items(receipts)['chars'] == 600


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


def test_numbered_read_uses_real_mcp_response_and_host_turn(source, tmp_path):
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    config = runtime_config(source, tmp_path)['mcp_servers']['pua']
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
            assert result['numbered_text'] == '1: ' + result['text']
            assert read_receipts(source.evidence_log)[-1]['chars'] == len(result['text']) + len(result['numbered_text'])
            rejected = await client.call_tool('read_source', query)
            assert rejected.is_error and '已達本次請求的送出上限' in rejected.content[0].text
            source.send_limit = 400
            source.begin_turn()
            rejected = await client.call_tool('read_source', query)
            assert rejected.is_error and '400 字元' in rejected.content[0].text
            assert not (await client.call_tool('read_source', {**query, 'numbered': False})).is_error

    asyncio.run(exercise())


def test_send_limit_configuration(tmp_path):
    config = tmp_path / 'agent.toml'
    config.write_text('[agent]\n', encoding='utf-8')
    assert resolve_send_limit(config) == resolve_send_limit() == 120000
    config.write_text('[agent]\nrequest_source_chars = 17', encoding='utf-8')
    assert resolve_send_limit(config) == 17
    for invalid in ('0', '-1', '"2"', 'true', '1.5'):
        config.write_text(f'[agent]\nrequest_source_chars = {invalid}', encoding='utf-8')
        with pytest.raises(ValueError, match='request_source_chars'):
            resolve_send_limit(config)


def test_invalid_setting_stops_before_model_start(source, tmp_path, monkeypatch):
    config = tmp_path / 'agent.toml'
    config.write_text('[agent]\nrequest_source_chars = true', encoding='utf-8')
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda: resolve_send_limit(config))
    backend = Backend()
    with closing(AgentSession(source.repository.root, source.database, backend)) as session:
        with pytest.raises(ValueError, match='request_source_chars'):
            session.ask('chat', 'Question')
    assert backend.calls == []
