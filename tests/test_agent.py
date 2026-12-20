from contextlib import closing
import json

import pytest

from app.agent.session import AgentSession, SendingNotConfirmed
from app.agent.prompt_loader import PROMPT_ROOT, load_prompt
from app.agent.validation import CandidateValidationError, validate_answer
from app.indexer import index_repository
from app.source_tools import SourceTools
from app.storage import Storage


from tests.support.fake_backend import Backend, sdk_turn


def test_session_requires_confirmation_before_backend(repository):
    repo, database, write, commit, _ = repository
    write('service.py', 'value = 1\n')
    commit()
    index_repository(repo, database)
    backend = Backend()
    with closing(AgentSession(repo, database, backend)) as session:
        for mode in ('chat', 'overview', 'explain'):
            with pytest.raises(SendingNotConfirmed):
                session.ask(mode, 'Explain')
        with pytest.raises(ValueError, match='Unknown question mode'):
            session.ask('analyze', '增加功能')
    assert backend.calls == []


def test_engineering_prompts_and_change_planning():
    for key in ('index-cli', 'overview-cli'):
        with pytest.raises(KeyError):
            load_prompt(key)
    prompts = '\n'.join(path.read_text(encoding='utf-8') for path in PROMPT_ROOT.rglob('*.md'))
    for removed in ('日常用語', '剛接觸專案', '不用 API、Worker', '避免以 Worker', '白話提醒', 'analyze'):
        assert removed not in prompts
    system = load_prompt('system')
    assert len(system) <= 12000
    for rule in ('唯讀', '不執行', 'read_source', 'reading_outline', 'carried', 'commit:', 'description 不附來源限制句',
                 'risks 不寫', '不接受', '不改檔', '最多 10', '最多 80'):
        assert rule in system
    for required in ('接手專案的工程師', '流程／', '技術細節／', '技術棧／', '生效條件／',
                     'Verified：來源直接支持的程式事實', 'Inferred：', 'Unresolved：證據不足',
                     '**這個方法是什麼**', '**資料輸入**', '**資料輸出**', '**處理流程**',
                     '只命中關鍵字不足以成為候選', '建議新增', 'candidates.symbol'):
        assert required in system
    for field in ('summary', 'candidates', 'additions', 'layers', 'unread', 'recommendations', 'impact', 'risks', 'verification'):
        assert f'| {field} |' in system


def test_sent_includes_repair_but_not_previous_question(repository):
    from app.agent.progress import QuestionProgress, question_progress
    repo, database, sha = setup_project(repository)

    class Repair(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if len(self.calls) == 1:
                tools.search_source('ready')
                tools.status()
                message = dict(id='first', updated_at='attempt', commit=sha, status='pending')
                assert question_progress(database, message)['ranges_read'] == 1
                answer['candidates'] = [dict(classification='可能修改', path='missing.py', symbol='')]
            return answer

    read = dict(kind='read', path='service.py', start=1, end=2)
    with closing(AgentSession(repo, database, Repair())) as session:
        first = session.ask('chat', 'First', reference='first', progress=QuestionProgress(database, 'first', 'attempt'))
        second = session.ask('chat', 'Second', reference='second')
    assert first['sent']['items'] == [read, dict(kind='search', path='service.py', line=2),
                                      dict(kind='metadata', tool='index_status', calls=1, results=1), read]
    source = "1: def batch_status():\n2:     return 'ready'"
    assert second['sent'] == {'items': [read], 'chars': len(source), 'limit_reached': False, 'tokens': None}
    with Storage(database) as store:
        rows = store.connection.execute('SELECT reference, kind FROM disclosures ORDER BY id')
        assert [tuple(row) for row in rows] == [
            ('first', 'read'), ('first', 'search'), ('first', 'metadata'), ('first', 'read'), ('second', 'read')]


def test_disclosure_failure_does_not_mask_backend_error(repository, monkeypatch):
    repo, database, _ = setup_project(repository)

    class FailingBackend(Backend):
        def run(self, mode, question, tools):
            tools.files()
            raise RuntimeError('backend failed')

    def fail_write(self, rows):
        raise OSError('receipt write failed')

    with closing(AgentSession(repo, database, FailingBackend())) as session:
        with pytest.raises(RuntimeError, match='backend failed'):
            session.ask('chat', 'Question')
        with Storage(database) as store:
            row = store.connection.execute('SELECT action, tool FROM disclosures').fetchone()
            assert tuple(row) == ('ask', 'list_files')
        monkeypatch.setattr(Storage, 'save_disclosures', fail_write)
        with pytest.raises(RuntimeError, match='backend failed'):
            session.ask('chat', 'Question')
    with closing(AgentSession(repo, database, Backend())) as session:
        with pytest.raises(OSError, match='receipt write failed'):
            session.ask('chat', 'Question')


def test_reading_separates_document_support_from_static_code_and_project_gaps(repository):
    from app.agent.session import answer_result
    repo, database, write, commit, _ = repository
    write('service.py', 'def save():\n    return True\n')
    write('README.md', '畫面提供確認後存檔。\n')
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
    snapshot['excluded'] = [{'path': 'private.vue', 'reason': 'sensitive content'}]
    code = {'path': 'service.py', 'start': 1, 'end': 2}
    doc = {'path': 'README.md', 'start': 1, 'end': 1}
    answer = dict(commit=sha, summary='保存資料', claims=[
        {'text': '流程／確認資料', 'status': 'Verified', 'evidence': [doc]},
        {'text': '保存方法回傳 True', 'status': 'Verified', 'evidence': [code]},
        {'text': '可能用於記帳', 'status': 'Inferred', 'evidence': [code]},
        {'text': '畫面是否呼叫此方法待確認', 'status': 'Unresolved', 'evidence': []},
    ], candidates=[], additions=[], layers=[], unread=[], risks=[], impact=[], recommendations=[], verification=[], features=[])
    reading = answer_result(answer, '', snapshot)['reading']
    assert [c['kind'] for c in reading['claims']] == ['document', 'code', 'inferred', 'unresolved']
    assert reading['claims'][0]['flow'] is True
    assert reading['claims'][1]['flow'] is False
    assert '靜態' in reading['claims'][1]['label']
    assert reading['gaps'] == [] and reading['next_step'] == ''
    assert 'private.vue' not in str(reading)  # no guessed per-feature mapping


def setup_project(repository):
    repo, database, write, commit, _ = repository
    write("service.py", "def batch_status():\n    return 'ready'\n")
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    return repo, database, sha


@pytest.mark.parametrize('path,symbol,reason', [
    ('new_export.py', '', '不存在'),
    ('private.vue', '', '排除'),
    ('service.py', 'missing_symbol', '符號'),
])
def test_candidate_feedback_repairs_once_without_relaxing_sources(repository, path, symbol, reason):
    repo, database, sha = setup_project(repository)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
        snapshot['excluded'].append({'path': 'private.vue', 'reason': 'Sensitive content'})
        store.save(snapshot)

    class Repair(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if len(self.calls) == 1:
                answer['candidates'] = [{'path': path, 'symbol': symbol, 'classification': '可能修改',
                    'reason': '需調整', 'evidence': [{'path': 'service.py', 'start': 1, 'end': 2}]}]
            else:
                assert path in question and reason in question
                assert '建議新增' in question and '排除' in question
                answer['additions'] = [dict(path='new_export.py', symbol='', reason='分離匯出處理',
                                            anchors=answer['claims'][0]['evidence'])]
                answer['risks'] = ['private.vue 的實作仍需確認。']
            return answer

    backend = Repair()
    session = AgentSession(repo, database, backend)
    try:
        answer = session.ask('chat', '新增匯出或移除入口')
        assert len(backend.calls) == 2
        assert answer['candidates'] == [] and answer['additions'][0]['path'] == 'new_export.py'
    finally:
        session.close()


@pytest.mark.parametrize('failed', [False, True])
def test_question_does_not_change_overview_state(repository, failed):
    repo, database, sha = setup_project(repository)
    backend = Backend()
    session = AgentSession(repo, database, backend)
    try:
        session.ask('overview', '概述')
        with Storage(database) as store:
            before = store.snapshot(str(repo.resolve()), sha)
        backend.fail = failed
        if failed:
            with pytest.raises(RuntimeError):
                session.ask('chat', '新增功能')
        else:
            session.ask('chat', '新增功能')
        with Storage(database) as store:
            assert store.snapshot(str(repo.resolve()), sha) == before
    finally:
        session.close()


def test_agent_uses_same_project_context_and_stores_inferred_features(repository):
    repo, database, sha = setup_project(repository)
    backend = Backend()
    session = AgentSession(repo, database, backend)
    try:
        first = session.ask("overview", "Introduce this project")
        second = session.ask("explain", "How does that feature work?")
        assert first["commit"] == second["commit"] == sha
        assert len(backend.calls) == 2
        with Storage(database) as store:
            snapshot = store.snapshot(str(repo.resolve()), sha)
            features = [n for n in snapshot["nodes"] if n["type"] == "Feature"]
            assert features and all(n["status"] == "Inferred" for n in features)
            assert snapshot["semantic_state"] == "complete"
    finally:
        session.close()


@pytest.mark.parametrize("backend", [Backend(invalid=True), Backend(read=False)])
def test_agent_rejects_missing_or_unread_source(repository, backend):
    repo, database, _ = setup_project(repository)
    session = AgentSession(repo, database, backend)
    try:
        with pytest.raises(ValueError):
            session.ask("overview", "Introduce")
    finally:
        session.close()


def test_cached_knowledge_does_not_authorize_unread_citations(repository):
    repo, database, sha = setup_project(repository)
    backend = Backend(read=False)
    session = AgentSession(repo, database, backend)
    cached = {'commit': sha, 'summary': 'The cached result is ready.',
              'claims': [{'text': 'Returns ready.', 'status': 'Verified',
                          'evidence': [{'path': 'service.py', 'start': 1, 'end': 2}]}],
              'risks': []}
    try:
        with pytest.raises(ValueError, match='尚未讀取'):
            session.ask('chat', 'What does this return?', knowledge=cached)
        assert cached['summary'] in backend.calls[-1][1]
    finally:
        session.close()


def test_model_failure_keeps_static_index(repository):
    repo, database, sha = setup_project(repository)
    session = AgentSession(repo, database, Backend(fail=True))
    try:
        with pytest.raises(RuntimeError):
            session.ask("overview", "Introduce")
        with Storage(database) as store:
            snapshot = store.snapshot(str(repo.resolve()), sha)
            assert snapshot["nodes"]
            assert snapshot["semantic_state"] == "failed"
    finally:
        session.close()


@pytest.mark.parametrize('second_start, second_commit, accepted', [
    (199, None, True),
    (201, None, True),
    (202, None, False),
    (199, 'different-commit', False),
])
def test_citations_require_complete_read_coverage(repository, second_start, second_commit, accepted):
    repo, database, write, commit, _ = repository
    write('service.py', '# Source line\n' * 249 + 'value = 1\n')
    commit()
    index_repository(repo, database)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))

    class SplitReads(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            tools.read_source('service.py', 1, 200)
            if second_commit:
                tools.read_ranges.append({'commit': second_commit, 'path': 'service.py',
                                          'start': second_start, 'end': 250})
            else:
                tools.read_source('service.py', second_start, 250)
            evidence = [{'path': 'service.py', 'start': 137, 'end': 215}]
            answer['claims'][0]['evidence'] = evidence
            answer['features'][0]['evidence'] = evidence
            return answer

    session = AgentSession(repo, database, SplitReads(read=False))
    try:
        if accepted:
            assert session.ask('overview', 'Describe the verified source')['evidence']
        else:
            with pytest.raises(ValueError, match='尚未讀取'):
                session.ask('overview', 'Describe the verified source')
    finally:
        session.close()


def test_feature_catalog_replaces_renames_and_chat_does_not_accumulate(repository):
    repo, database, sha = setup_project(repository)
    class RenamingBackend(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            answer['features'][0]['name'] = f'Batch status {len(self.calls)}'
            return answer
    session = AgentSession(repo, database, RenamingBackend())
    try:
        session.ask('overview', 'Full catalog')
        session.ask('chat', 'Follow-up')
        with Storage(database) as store:
            features = [n for n in store.snapshot(str(repo.resolve()))['nodes'] if n['type'] == 'Feature']
        assert [n['name'] for n in features] == ['Batch status 1']
        session.ask('overview', 'Refresh catalog')
        with Storage(database) as store:
            snapshot = store.snapshot(str(repo.resolve()))
        assert [n['name'] for n in snapshot['nodes'] if n['type'] == 'Feature'] == ['Batch status 3']
        ids = {n['id'] for n in snapshot['nodes']}
        assert all(e['source'] in ids and e['target'] in ids for e in snapshot['edges'])
    finally:
        session.close()


def test_same_evidence_can_support_different_feature_responsibilities(repository):
    from app.graph import add_features
    repo, database, sha = setup_project(repository)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()))
    evidence = [{'path': 'service.py', 'start': 1, 'end': 2}]
    add_features(snapshot, [
        {'name': 'Status query', 'description': 'Read batch status', 'evidence': evidence},
        {'name': 'Status lookup', 'description': 'Read batch status', 'evidence': evidence},
        {'name': 'Status export', 'description': 'Export status as a report', 'evidence': evidence},
    ])
    assert len([n for n in snapshot['nodes'] if n['type'] == 'Feature']) == 2


def test_candidate_must_cite_its_actual_symbol(repository):
    repo, database, write, commit, _ = repository
    write("service.py", "def batch_status():\n    return 'ready'\n\ndef other():\n    return 0\n")
    commit()
    index_repository(repo, database)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    class WrongEvidence(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            answer["candidates"] = [{"path": "service.py", "symbol": "other", "classification": "可能修改",
                                     "reason": "Synthetic candidate with unrelated evidence",
                                     "evidence": [{"path": "service.py", "start": 1, "end": 2}]}]
            return answer
    session = AgentSession(repo, database, WrongEvidence())
    try:
        with pytest.raises(ValueError, match="候選.*證據"):
            session.ask("chat", "Change behavior")
    finally:
        session.close()


@pytest.mark.parametrize('as_candidate', [False, True])
def test_proposed_new_path_is_only_an_addition(repository, as_candidate):
    repo, database, _ = setup_project(repository)
    class Proposal(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            answer['additions'] = [dict(path='docs/migration.md', symbol='', reason='記錄確認後的相容性策略。',
                                        anchors=answer['claims'][0]['evidence'])]
            if as_candidate:
                answer['candidates'] = [{'path': 'docs/migration.md', 'symbol': '', 'classification': '可能修改',
                                         'reason': '尚不存在的建議路徑', 'evidence': [{'path': 'service.py', 'start': 1, 'end': 2}]}]
            return answer
    session = AgentSession(repo, database, Proposal())
    try:
        if as_candidate:
            with pytest.raises(ValueError, match='候選檔案不存在'):
                session.ask('chat', '增加功能')
            assert len(session.backend.calls) == 2
        else:
            assert session.ask('chat', '增加功能')['additions'][0]['path'] == 'docs/migration.md'
    finally:
        session.close()


def test_addition_paths_symbols_and_anchors(repository):
    repo, database, write, commit, _ = repository
    write('service.py', 'class Service:\n    def status(self): pass\n    def run(self): pass\n')
    revision = commit()
    with Storage(database) as store:
        store.save_exclusions(str(repo.resolve()), ['private/'])
    index_repository(repo, database)
    tools = SourceTools(repo, database, revision)
    answer = Backend().run('chat', '新增匯出', tools)
    anchor = dict(path='service.py', start=1, end=2)
    proposal = dict(path='export.py', symbol='', reason='匯出狀態', anchors=[anchor])
    answer['additions'] = [proposal, dict(proposal, path='service.py', symbol='export'),
                           dict(proposal, path='other.py', symbol='status')]
    assert validate_answer(answer, tools) == answer
    windows_style = validate_answer({**answer, 'additions': [dict(proposal, path=r'web\export.js')]}, tools)
    assert windows_style['additions'][0]['path'] == 'web/export.js'

    tools.snapshot['excluded'].append({'path': 'filtered.py', 'reason': 'File exceeds 1 MB analysis limit'})
    for change, reason in [
        (dict(path='service.py'), '建議新增的檔案已存在，應列為既有候選'),
        (dict(path='service.py', symbol='status'), '建議新增的符號已存在'),
        (dict(path='service.py', symbol='Service.status'), '建議新增的符號已存在'),
        (dict(path='private/new.py'), '排除'),
        (dict(path='filtered.py', symbol='export'), '排除'),
        (dict(path='node_modules/new.js'), '排除'),
        (dict(path='../x.py'), '相對路徑'),
        (dict(path=r'src\..\x.py'), '相對路徑'),
        (dict(path='C:x.py'), '相對路徑'),
        (dict(path='/x.py'), '相對路徑'),
        (dict(anchors=[]), '缺少來源證據'),
        (dict(anchors=[anchor, dict(anchor, end=3)]), '尚未讀取'),
        (dict(anchors=[dict(anchor, end=4)]), '行號'),
        (dict(anchors=[dict(anchor, path='missing.py')]), '不存在'),
        (dict(extra=True), '欄位格式'),
    ]:
        item = {**proposal, **change}
        with pytest.raises(CandidateValidationError, match=reason) as error:
            validate_answer({**answer, 'additions': [item]}, tools)
        errors = json.loads(str(error.value).split('：', 1)[1])
        assert errors[0]['path'] == item['path']


@pytest.mark.parametrize('mode', ['overview', 'explain'])
def test_only_chat_accepts_additions(repository, mode):
    repo, database, _ = setup_project(repository)

    class Proposal(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            answer['additions'] = [dict(path='new.py', symbol='', reason='測試', anchors=answer['claims'][0]['evidence'])]
            return answer

    with closing(AgentSession(repo, database, Proposal())) as session:
        with pytest.raises(CandidateValidationError, match='additions 必須為空陣列'):
            session.ask(mode, '說明專案')
        assert len(session.backend.calls) == 2


@pytest.mark.parametrize('mode', ['chat', 'explain'])
def test_layers_outside_overview_trigger_one_repair(repository, mode):
    repo, database, _ = setup_project(repository)

    class MisplacedLayer(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if len(self.calls) == 1:
                answer['layers'] = [dict(path='service.py', layer='流程', side='後端', reason='協調步驟')]
            else:
                assert 'layers 必須為空陣列' in question
            return answer

    with closing(AgentSession(repo, database, MisplacedLayer())) as session:
        assert session.ask(mode, '說明狀態')['layers'] == []
        assert len(session.backend.calls) == 2


def test_overview_discards_invalid_layers_and_previous_turn_reads(repository, tmp_path):
    repo, database, write, commit, _ = repository
    for path in ('old.py', 'duplicate.py', 'side.py', 'long.py', 'empty.py', 'private.py', 'README.md', 'ok.py'):
        write(path, 'value = 1\n')
    revision = commit()
    with Storage(database) as store:
        store.save_exclusions(str(repo.resolve()), ['private.py'])
    index_repository(repo, database)
    tools = SourceTools(repo, database, revision, tmp_path / 'reads.jsonl')
    tools.begin_turn()
    tools.read_source('old.py')
    tools.begin_turn()
    for path in ('duplicate.py', 'side.py', 'long.py', 'empty.py', 'README.md', 'ok.py'):
        tools.read_source(path)
    valid = dict(path='ok.py', symbol='', layer='規則', side='後端', reason='判斷金額')
    answer = Backend(read=False).run('overview', '', tools)
    answer.update(claims=[], features=[], layers=[
        None, {}, dict(valid, path=[]), dict(valid, path='old.py'), dict(valid, path='missing.py'),
        dict(valid, path='duplicate.py'), dict(valid, path='duplicate.py', layer='入口'),
        dict(valid, path='private.py'), dict(valid, path='side.py', side='共用'),
        dict(valid, path='README.md'), dict(valid, path='long.py', reason='字' * 31),
        dict(valid, path='empty.py', reason='  '), valid,
    ])
    assert validate_answer(answer, tools, mode='overview')['layers'] == [valid]


def test_addition_cannot_reuse_previous_question_reads(repository):
    repo, database, _ = setup_project(repository)

    class Proposal(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            self.read = False
            return {**answer, 'claims': [], 'features': [], 'additions': [
                dict(path='new.py', symbol='', reason='測試', anchors=answer['claims'][0]['evidence'])]}

    with closing(AgentSession(repo, database, Proposal())) as session:
        assert session.ask('chat', '新增功能')['additions']
        with pytest.raises(CandidateValidationError, match='尚未讀取'):
            session.ask('chat', '還能新增什麼？')


def test_sdk_disables_inherited_mcp_servers_before_model_turn(repository, monkeypatch, tmp_path):
    from types import SimpleNamespace
    import tomllib
    from app.agent.codex_backend import CodexBackend
    import openai_codex
    import openai_codex.client

    repo, database, sha = setup_project(repository)
    configurations = []
    turns = []
    names = {"index_status", "list_files", "search_symbols", "read_source", "search_source",
             "dependencies", "blame", "commit_info"}
    class Client:
        def __init__(self, config):
            self.config = tomllib.loads("\n".join(config.config_overrides))
            assert config.client_name == 'repolore'
            configurations.append(self.config)
        def start(self): pass
        def initialize(self): pass
        def close(self): pass
        def request(self, method, params, **kwargs):
            assert method in {"thread/start", "mcpServerStatus/list"}
            if method == "thread/start":
                assert "threadId" not in params
                return SimpleNamespace(sandbox=SimpleNamespace(root=SimpleNamespace(type="readOnly")),
                                       approval_policy=SimpleNamespace(root='never'), instruction_sources=[],
                                       model='synthetic-a',
                                       thread=SimpleNamespace(id="synthetic-thread"))
            servers = [SimpleNamespace(name="repolore", tools=dict.fromkeys(names))]
            if self.config["mcp_servers"].get("foreign", {}).get("enabled", True):
                servers.append(SimpleNamespace(name="foreign", tools={"unrestricted_read": {}}))
            return SimpleNamespace(data=servers, next_cursor=None)
    class Thread:
        def __init__(self, client, id): self.id = id
        def turn(self, *args, **kwargs):
            turns.append(1)
            return sdk_turn()
    monkeypatch.setattr(openai_codex.client, "CodexClient", Client)
    monkeypatch.setattr(openai_codex, "Thread", Thread)
    backend = CodexBackend(tmp_path)
    backend.catalog = [{'id': 'synthetic-a', 'supported_reasoning_efforts': ['medium']}]
    source = SourceTools(repo, database, sha, tmp_path / "evidence.jsonl")
    try:
        backend.run("overview", "Introduce", source)
        assert len(configurations) == 2
        assert set(configurations[0]["mcp_servers"]) == {"repolore"}
        assert configurations[-1]["mcp_servers"]["foreign"]["enabled"] is False
        assert set(configurations[-1]["mcp_servers"]["repolore"]["enabled_tools"]) == names
        assert configurations[-1]["features"]["shell_tool"] is False
        assert turns == [1]
    finally:
        backend.close()
