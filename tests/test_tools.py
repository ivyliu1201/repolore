import json

import pytest

from app.agent.disclosure import read_receipts, sent_items
from app.agent.validation import validate_answer
from app.indexer import index_repository
from app.source_tools import SourceTools
from tests.support.fake_backend import Backend


def test_search_locations_are_not_read_evidence(repository, tmp_path):
    repo, database, write, commit, _ = repository
    write('service.py', 'def unique_query():\n    return "unique_query text"\n')
    write('other.py', 'value = "unique_query"\n')
    sha = commit()
    index_repository(repo, database)
    log = tmp_path / 'receipts.jsonl'
    tools = SourceTools(repo, database, sha, log)
    hits = tools.search_source('unique_query', limit=3)['matches']
    assert sorted((h['path'], h['line']) for h in hits) == [
        ('other.py', 1), ('service.py', 1), ('service.py', 2)]
    tools.search_source('no such word')
    receipts = read_receipts(log)
    assert receipts == [dict(kind='search', tool='search_source', commit=sha,
                             path=h['path'], start=h['line'], end=h['line'], chars=len(h['text'])) for h in hits]
    assert sent_items(receipts)['items'] == [dict(kind='search', path=h['path'], line=h['line']) for h in hits]
    assert tools.session_evidence() == ([], set())
    with pytest.raises(ValueError, match='尚未讀取'):
        validate_answer(Backend(read=False).run('chat', 'question', tools), tools)


def test_metadata_counts_and_turn_order(repository, tmp_path):
    repo, database, write, commit, _ = repository
    write('service.py', 'def service():\n    return 42\n')
    write('other.py', 'value = 1\n')
    sha = commit()
    index_repository(repo, database)
    log = tmp_path / 'receipts.jsonl'
    tools = SourceTools(repo, database, sha, log)
    tools.status()
    tools.files(limit=1)
    tools.read_source('service.py', 2, 100)
    symbols = tools.search('service')['results']
    nodes = tools.dependencies(symbols[0]['id'])['nodes']
    tools.files()
    with pytest.raises(ValueError):
        tools.dependencies('missing', 'invalid')
    receipts = read_receipts(log)
    assert [r for r in receipts if r['kind'] == 'metadata'] == [
        dict(kind='metadata', tool=tool, commit=sha, results=count) for tool, count in [
            ('index_status', 1), ('list_files', 1), ('search_symbols', len(symbols)),
            ('dependencies', len(nodes)), ('list_files', 2)]]
    assert sent_items(receipts)['items'] == [
        dict(kind='metadata', tool='index_status', calls=1, results=1),
        dict(kind='metadata', tool='list_files', calls=2, results=3),
        dict(kind='read', path='service.py', start=2, end=2),
        dict(kind='metadata', tool='search_symbols', calls=1, results=len(symbols)),
        dict(kind='metadata', tool='dependencies', calls=1, results=len(nodes))]


def test_receipts_use_byte_offset_and_ignore_only_incomplete_tail(tmp_path):
    log = tmp_path / 'receipts.jsonl'
    previous = '{"path":"路徑"}\r\n'.encode()
    log.write_bytes(previous + b'{"kind":"read"}\r\n{"kind":')
    assert read_receipts(log, len(previous)) == [{'kind': 'read'}]
    log.write_bytes(b'{\n{}\n')
    with pytest.raises(json.JSONDecodeError):
        read_receipts(log)


def test_tools_only_read_indexed_commit_and_known_relations(repository):
    repo, database, write, commit, _ = repository
    write("service.py", "def batch_status():\n    return 'committed'\n")
    write("entry.py", "from service import batch_status\ndef handle():\n    return batch_status()\n")
    sha = commit()
    index_repository(repo, database)
    write("service.py", "UNCOMMITTED CONTENT")
    tools = SourceTools(repo, database, sha)
    result = tools.search("batch_status")
    symbol = next(n for n in result["results"] if n["name"] == "batch_status")
    source = tools.read_source("service.py", 1, 2)
    assert source["commit"] == sha and "committed" in source["text"]
    assert "UNCOMMITTED" not in source["text"]
    graph = tools.dependencies(symbol["id"], "incoming")
    assert any(e["type"] == "CALLS" for e in graph["edges"])
    assert tools.search("a_function_that_does_not_exist")["results"] == []


@pytest.mark.parametrize("bad_path", ["../outside.py", "C:/private.py", ".env", "untracked.py", "./ok.py", "ok.py:other"])
def test_read_tool_rejects_paths_outside_snapshot(repository, bad_path):
    repo, database, write, commit, _ = repository
    write("ok.py", "x = 1\n")
    sha = commit()
    index_repository(repo, database)
    tools = SourceTools(repo, database, sha)
    with pytest.raises(ValueError):
        tools.read_source(bad_path)


def test_content_secret_is_not_indexed_or_read(repository):
    repo, database, write, commit, _ = repository
    write("settings.py", 'API_KEY = "SYNTHETIC_SECRET_VALUE"\n')
    write("ok.py", "x = 1\n")
    sha = commit()
    result = index_repository(repo, database)
    assert any(n["path"] == "settings.py" for n in result["excluded"])
    tools = SourceTools(repo, database, sha)
    with pytest.raises(ValueError):
        tools.read_source("settings.py")


def test_literal_source_search_uses_committed_text(repository):
    repo, database, write, commit, _ = repository
    write("README.md", "This is a batch status service.\n")
    sha = commit()
    index_repository(repo, database)
    write("README.md", "Nothing here\n")
    tools = SourceTools(repo, database, sha)
    result = tools.search_source("batch status")
    assert result["matches"][0]["path"] == "README.md"
    assert result["matches"][0]["line"] == 1


def test_literal_search_matches_case_and_lines_of_read_source(repository):
    repo, database, write, commit, _ = repository
    write('notes.txt', 'a.b(c)\naXb(c)\n\fÉTAT A.B(C): 1\n' + 'x' * 600 + 'a.b(c)\n')
    sha = commit()
    index_repository(repo, database)
    tools = SourceTools(repo, database, sha)
    hits = tools.search_source('A.b(C)')['matches']
    assert [hit['line'] for hit in hits] == [1, 4, 5]
    assert [len(hit['text']) for hit in hits] == [6, 14, 500]
    assert tools.read_source('notes.txt', 4, 4)['text'] == '4: ' + hits[1]['text']
    assert [hit['line'] for hit in tools.search_source('état')['matches']] == [4]
    limited = tools.search_source('a', limit=2)
    assert limited['truncated'] and len(limited['matches']) == 2
    for query in (' ', 'a\nb'):
        with pytest.raises(ValueError):
            tools.search_source(query)


def test_numbered_excerpt_includes_separators_in_size_limit(repository, tmp_path):
    repo, database, write, commit, _ = repository
    write('lines.txt', 'a' * 15992 + '\nb\nc\n')
    write('long.txt', 'a' * 15993 + '\nb\n')
    sha = commit()
    index_repository(repo, database)
    tools = SourceTools(repo, database, sha, tmp_path / 'receipts.jsonl')
    result = tools.read_source('lines.txt', 1, 50, numbered=True)
    assert result == tools.read_source('lines.txt', 1, 50, numbered=False)
    assert result['end'] == 2 and result['text'] == '1: ' + 'a' * 15992 + '\n2: b'
    assert 'numbered_text' not in result and len(result['text']) == 16000
    assert tools.read_source('long.txt')['end'] == 1
    assert [r['chars'] for r in read_receipts(tools.evidence_log)] == [16000, 16000, 15996]


def test_mcp_stdio_reads_source_through_real_transport(repository):
    import asyncio
    import json
    import sys
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    repo, database, write, commit, _ = repository
    write("source.py", "def answer():\n\n    return 42\n")
    sha = commit()
    index_repository(repo, database)

    async def exercise():
        params = StdioServerParameters(command=sys.executable,
                                       args=["-m", "app.tools", str(repo), str(database), sha])
        async with stdio_client(params) as (read, write_stream):
            async with ClientSession(read, write_stream) as session:
                await session.initialize()
                result = await session.call_tool("read_source", {"path": "source.py", "start": 1, "end": 3})
                assert not result.is_error
                assert "42" in str(result)
                assert sha in str(result)
                plain = json.loads(result.content[0].text)
                assert plain['text'] == "1: def answer():\n2: \n3:     return 42"
                assert 'numbered_text' not in plain
                numbered = await session.call_tool("read_source", {
                    "path": "source.py", "start": 2, "end": 200, "numbered": True})
                assert not numbered.is_error
                excerpt = json.loads(numbered.content[0].text)
                assert excerpt['start'] == 2 and excerpt['end'] == 3
                assert "numbered_text" not in excerpt
                assert excerpt['text'] == "2: \n3:     return 42"

    asyncio.run(exercise())
