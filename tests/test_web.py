from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from app.agent.session import SendingNotConfirmed
from app.agent.validation import CandidateValidationError
from app.storage import Storage
from app.settings import resolve_send_limit
from app.workspace.project import WebProject
from tests.support.fake_backend import Backend
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server


def test_only_product_modules_are_served():
    server = create_server(0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f'http://127.0.0.1:{server.server_port}'
    try:
        request = Request(base + '/api/prepare', data=b'{}', headers={
            'Content-Type': 'application/json', 'X-RepoLore-Request': '1'})
        with pytest.raises(HTTPError) as error:
            urlopen(request)
        assert error.value.code == 404
        for module in ('api', 'dom', 'formatting', 'project', 'source', 'chat', 'models', 'graph-data',
                       'layers', 'flow-graph', 'map-view', 'detail-panel', 'structure-panel', 'privacy-view', 'consent'):
            with urlopen(base + '/modules/' + module + '.js') as response:
                assert response.headers['Content-Type'].startswith('text/javascript')
                assert 'export ' in response.read().decode('utf-8')
        for path in ('/modules/', '/modules/../app.js', '/modules/%2e%2e/spec.md', '/modules/unknown.js',
                     '/modules/graph.js', '/modules/details.js', '/modules/preparation.js', '/spec.md', '/app/workspace/http.py'):
            with pytest.raises(HTTPError) as error:
                urlopen(base + path)
            assert error.value.code == 404
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def prepare(repository, backend=None, *, backend_factory=None):
    repo, database, write, commit, git = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    sha = commit()
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    return WebProject(repo, database, backend or Backend(), backend_factory=backend_factory), sha


def test_project_symbol_layers_only_override_functions_outside_tests(repository):
    _, _, write, _, _ = repository
    write('db/transactions.ts', '''
        function validateType() {}
        function listRecentTransactions() {}
        function fetch() {}
        function issue() {}
        class CheckInput { verify_cost() {} }
        const CAN_save = () => true;
    ''')
    write('tests/helpers.ts', 'function validateX() {}')
    write('service/flow.py', 'def save_record(): pass\ndef listener(): pass\n')
    write('misc.py', 'def validate_order(): pass\ndef save_order(): pass\n')
    project, _ = prepare(repository)
    with closing(project):
        assert project.project()['symbol_layers'] == {}
        state = project.dispatch(dict(action='index'))['project']
        assert state['layers']['db/transactions.ts']['layer'] == '資料'
        ids = {node['name']: node['id'] for node in state['nodes'] if node['type'] == 'Symbol'}
        assert {'validateX', 'listRecentTransactions', 'fetch', 'CheckInput', 'issue', 'listener'} <= ids.keys()
        qualified = {node['qualified']: node['id'] for node in state['nodes'] if node['type'] == 'Symbol'}
        # Names refine file labels outside tests; entries, too-generic names and same-layer names add nothing.
        assert state['symbol_layers'] == {
            ids['validateType']: '規則', qualified['CheckInput.verify_cost']: '規則', ids['CAN_save']: '規則',
            ids['save_record']: '資料', ids['validate_order']: '規則', ids['save_order']: '資料'}


def test_unconfirmed_project_keeps_local_work_and_restores_consent(repository):
    repo, database, write, commit, _ = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    write('.nvmrc', '20\n')
    sha = commit()
    backend = Backend()
    with closing(WebProject(repo, database, backend)) as project:
        assert project.project()['sending_confirmed'] is False
        for payload in ({}, {'accepted': False}, {'accepted': 1}, {'accepted': 'true'}):
            with pytest.raises(ValueError):
                project.dispatch({'action': 'consent', **payload})
        local = project.dispatch({'action': 'index'})['project']
        assert local['commit'] == sha and local['overview'] is None
        assert local['sending_confirmed_at'] is None
        assert local['request_source_chars'] == resolve_send_limit()
        assert local['map_source_chars'] == resolve_send_limit(mode='overview')
        history = project.dispatch(dict(action='source', path='service.py', commit=sha, start=1, end=2, history='1'))
        assert history['segments'][0]['commit'] == sha
        assert local['map'] == {'status': 'missing', 'commit': None, 'changed_features': []}
        assert not local['needs_index']
        with pytest.raises(SendingNotConfirmed):
            project.dispatch({'action': 'map'})
        assert local['coverage']['semantic_state'] == 'pending'
        symbol = next(n['id'] for n in local['nodes'] if n['type'] == 'Symbol')
        explain = dict(action='explain', node=symbol, commit=sha)
        with pytest.raises(SendingNotConfirmed):
            project.dispatch(dict(action='ask', question='Status?', message_id='blocked'))
        with pytest.raises(SendingNotConfirmed):
            project.dispatch(explain)
        assert project.dispatch({'action': 'conversation'})['conversation']['messages'] == []
        assert project.dispatch(dict(action='source', path='service.py', commit=sha))['text'] == (
            "def batch_status():\n    return 'ready'")
        cached = project.dispatch(dict(action='explanations', commit=sha))['answers']
        assert cached and all('sent' not in item['answer'] for item in cached)
        assert project.dispatch({**explain, 'node': cached[0]['node']})['answer'] == cached[0]['answer']
        assert project.dispatch({'action': 'disclosures'})['disclosures']['total'] == 0
        assert backend.calls == []
        confirmed = project.dispatch(dict(action='consent', accepted=True))['project']
        assert confirmed['sending_confirmed'] is True and confirmed['sending_confirmed_at']
        overview = project.dispatch({'action': 'map'})['project']['overview']
        assert overview['sent']['items'] == [dict(kind='read', path='service.py', start=1, end=2)]
        answer = project.dispatch(explain)['answer']
        assert overview['additions'] == answer['additions'] == []
        assert answer['sent'] == overview['sent']
    with closing(WebProject(repo, database, backend)) as reopened:
        assert reopened.project()['sending_confirmed'] is True
        assert reopened.overview['sent'] == overview['sent']
        assert reopened.dispatch(explain)['answer'] == answer
        assert len(backend.calls) == 2
    with Storage(database) as store:
        rows = store.connection.execute('SELECT action, reference FROM disclosures ORDER BY id')
        assert [tuple(row) for row in rows] == [('map', None), ('explain', symbol)]


@pytest.mark.parametrize('repair', [True, False])
def test_addition_repair_publishes_only_a_valid_plan(repository, repair):
    class Proposal(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            path = 'service.py'
            if len(self.calls) == 1:
                answer['candidates'] = [dict(path='missing.py', symbol='', classification='可能修改')]
                self.read = False
            else:
                assert 'missing.py' in question and '修改候選檔案不存在' in question
                assert 'service.py' in question and '建議新增的檔案已存在' in question
                if repair:
                    path = 'export.py'
            answer['additions'] = [dict(path=path, symbol='', reason='匯出狀態', anchors=answer['claims'][0]['evidence'])]
            return answer

    backend = Proposal()
    project, _ = prepare(repository, backend)
    with closing(project):
        project.dispatch({'action': 'index'})
        request = dict(action='ask', question='新增匯出', message_id='export')
        if repair:
            result = project.dispatch(request)
            assert result['answer']['additions'][0]['path'] == 'export.py'
            assert project.conversation()['messages'][0]['answer'] == result['answer']
        else:
            with pytest.raises(CandidateValidationError, match='建議新增的檔案已存在'):
                project.dispatch(request)
            message = project.conversation()['messages'][0]
            assert message['status'] == 'failed' and message['answer'] is None
        assert len(backend.calls) == 2


def test_legacy_complete_answer_round_trips_without_additions(repository):
    backend = Backend()
    project, revision = prepare(repository, backend)
    with closing(Workspace(factory=lambda _: project)) as workspace:
        workspace.open_project(repository[0])
        workspace.execute({'action': 'index'})
        conversation = project.conversation()['id']
        legacy = dict(commit=revision, summary='舊回答', claims=[], candidates=[], recommendations=['先檢查服務。'],
                      impact=[], risks=[], verification=[], features=[])
        with Storage(repository[1]) as store:
            store.begin_message(conversation, 'old', '舊問題', None, revision, None)
            store.finish_message(conversation, 'old', answer=legacy)
        with create_server(0, workspace) as server, ThreadPoolExecutor() as pool:
            pool.submit(server.handle_request)
            with urlopen(f'http://127.0.0.1:{server.server_port}/api/conversation', timeout=5) as response:
                message = json.load(response)['conversation']['messages'][0]
        assert message['status'] == 'complete' and message['answer'] == legacy
        assert workspace.execute(dict(action='ask', message_id='old', question='舊問題'))['answer'] == legacy
        assert not backend.calls


def test_failed_repair_records_both_attempts_and_keeps_messages_independent(repository):
    class Invalid(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if mode == 'chat':
                answer['candidates'] = [dict(path='missing.py', symbol='', classification='可能修改')]
            return answer

    project, _ = prepare(repository, Invalid())
    with closing(project):
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        with pytest.raises(ValueError, match='修改候選驗證失敗'):
            project.dispatch(dict(action='ask', question='Status?', message_id='failed'))
        with Storage(repository[1]) as store:
            rows = store.connection.execute("SELECT reference, path FROM disclosures WHERE action='ask'")
            assert [tuple(row) for row in rows] == [('failed', 'service.py')] * 2
        messages = project.conversation()['messages']
        assert messages[0]['status'] == 'failed'
        assert project.dispatch({'action': 'disclosures_clear'})['disclosures']['total'] == 0
        assert project.conversation()['messages'] == messages
        project.dispatch({'action': 'map', 'rebuild': True})
        project.dispatch({'action': 'conversation_new'})
        assert project.dispatch({'action': 'disclosures'})['disclosures']['total'] == 1


@pytest.mark.parametrize('action', ['ask', 'map', 'rebuild', 'explain'])
def test_stop_model_preserves_sent_items_and_discards_result(repository, action):
    entered, release = threading.Event(), threading.Event()

    class Blocking(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if not release.is_set():
                entered.set()
                assert release.wait(10)
            return answer  # A late success must not override an accepted stop.

    backend = Blocking()
    project, revision = prepare(repository, backend)
    with closing(Workspace(factory=lambda _: project)) as workspace, ThreadPoolExecutor() as pool:
        stop = {'action': 'stop'}
        assert workspace.execute(stop) == {'stopped': False}
        workspace.open_project(repository[0])
        workspace.execute({'action': 'index'})
        if action == 'rebuild':
            release.set()
            workspace.execute({'action': 'map'})
            release.clear()
        before = project.project()
        request = {
            'ask': dict(action='ask', message_id='same', question='Status?'),
            'map': dict(action='map'), 'rebuild': dict(action='map', rebuild=True),
            'explain': dict(action='explain', commit=revision, node=before['nodes'][0]['id']),
        }[action]
        running = pool.submit(workspace.execute, request)
        try:
            assert entered.wait(5)
            assert pool.submit(workspace.execute, stop).result(timeout=1) == {'stopped': True}
            assert backend.stopped.is_set() and not running.done()
            assert workspace.execute(stop) == {'stopped': False}
        finally:
            release.set()
        with pytest.raises(RuntimeError, match='已停止，可重試'):
            running.result(timeout=5)
        sent = workspace.execute({'action': 'disclosures'})['disclosures']
        assert sent['total'] == (2 if action == 'rebuild' else 1)
        assert sent['files'][0]['path'] == 'service.py'
        after = project.project()
        assert after['map'] == before['map'] and after['overview'] == before['overview']
        assert not project.cache.records and not project.explanations_path.exists()
        if action == 'ask':
            message, = project.conversation()['messages']
            assert message['status'] == 'failed' and message['answer'] is None
            assert message['error'] == '已停止，可重試'
            assert workspace.execute(request)['status'] == 'complete'
            message, = project.conversation()['messages']
            assert message['id'] == 'same' and message['status'] == 'complete'
        assert workspace.execute(stop) == {'stopped': False}
        assert not backend.stopped.is_set()


def test_stop_before_backend_run_skips_turn_and_late_stop_keeps_answer(repository, monkeypatch):
    class Preparing(Backend):
        def list_models(self):
            assert project.stop_model()
            return [dict(id='test', supported_reasoning_efforts=['low'])]

    backend = Preparing()
    project, _ = prepare(repository, backend)
    with closing(project):
        project.dispatch({'action': 'index'})
        request = dict(question='Status?', message_id='same')
        with pytest.raises(RuntimeError, match='已停止，可重試'):
            project.ask(dict(request, model='test', reasoning_effort='low'))
        assert backend.calls == []
        finish = Storage.finish_message

        def finish_after_stop(store, *args, **kwargs):
            assert not project.stop_model()
            return finish(store, *args, **kwargs)

        monkeypatch.setattr(Storage, 'finish_message', finish_after_stop)
        assert project.ask(request)['status'] == 'complete'
        assert len(backend.calls) == 1


def test_worker_stops_blocked_turn_from_input_loop(repository, monkeypatch):
    from types import SimpleNamespace
    from app import web_worker

    started = threading.Event()
    replies = {}

    class Blocking(Backend):
        def run(self, mode, question, tools):
            started.set()
            assert self.stopped.wait(5)
            raise RuntimeError('SDK disconnected')

    project, _ = prepare(repository, Blocking())

    def requests():
        yield json.dumps(dict(action='stop', id='idle'))
        yield json.dumps(dict(action='map', id='busy'))
        assert started.wait(5)
        yield json.dumps(dict(action='stop', id='stop'))

    def respond(line, flush):
        result = json.loads(line)
        replies[result['id']] = result

    monkeypatch.setattr(web_worker, 'WebProject', lambda *_: project)
    monkeypatch.setattr(web_worker, 'sys', SimpleNamespace(stdin=requests()))
    monkeypatch.setattr(web_worker, 'print', respond, raising=False)
    web_worker.serve(SimpleNamespace(repository=repository[0], database=repository[1]))
    assert not replies['idle']['stopped'] and replies['stop']['stopped']
    assert not replies['busy']['ok'] and replies['busy']['error'] == '已停止，可重試'


def test_read_disclosures_while_asking(repository):
    entered, release = threading.Event(), threading.Event()

    class Blocking(Backend):
        def run(self, mode, question, tools):
            if mode == 'chat':
                entered.set()
                assert release.wait(10)
                tools.search_source('ready')
                tools.status()
            return super().run(mode, question, tools)

    project, _ = prepare(repository, Blocking())
    with closing(Workspace(factory=lambda _: project)) as workspace, ThreadPoolExecutor() as pool:
        workspace.open_project(repository[0])
        workspace.execute({'action': 'index'})
        workspace.execute({'action': 'map'})
        running = pool.submit(workspace.execute, dict(action='ask', question='Status?', message_id='pending'))
        try:
            assert entered.wait(5)
            result = pool.submit(workspace.execute, {'action': 'disclosures'}).result(timeout=3)
            assert result['disclosures']['total'] == 1 and not running.done()
        finally:
            release.set()
        answer = running.result(timeout=5)['answer']
        assert project.conversation()['messages'][0]['answer']['sent'] == answer['sent']
        totals = workspace.execute({'action': 'disclosures'})['disclosures']
        assert totals['total'] == 4 and totals['files'][0]['kinds'] == ['read', 'search']
        assert totals['metadata'] == [dict(tool='index_status', calls=1)]
        ask, overview = totals['actions']
        assert ask['action'] == 'ask' and ask['reference'] == 'pending'
        assert ask['items'] == 3 and ask['chars'] == answer['sent']['chars']
        assert overview['action'] == 'map' and totals['files'][0]['chars'] == ask['chars'] + overview['chars']


def test_worker_serves_disclosures_outside_serial_queue(repository, monkeypatch):
    from types import SimpleNamespace
    from app import web_worker

    started, finished = threading.Event(), threading.Event()
    replies = []

    class Blocking(Backend):
        def run(self, mode, question, tools):
            started.set()
            assert finished.wait(5)
            return super().run(mode, question, tools)

    project, _ = prepare(repository, Blocking())

    def requests():
        yield json.dumps(dict(action='map', id='busy'))
        assert started.wait(5)
        yield json.dumps(dict(action='disclosures', id='read'))

    def respond(line, flush):
        replies.append(json.loads(line))
        finished.set()

    monkeypatch.setattr(web_worker, 'WebProject', lambda *_: project)
    monkeypatch.setattr(web_worker, 'sys', SimpleNamespace(stdin=requests()))
    monkeypatch.setattr(web_worker, 'print', respond, raising=False)
    web_worker.serve(SimpleNamespace(repository=repository[0], database=repository[1]))
    assert [r['id'] for r in replies] == ['read', 'busy']
    assert replies[0]['disclosures']['total'] == 0 and replies[1]['ok']


def test_disclosure_http_routes_check_origin_and_headers(repository):
    repo, database, write, commit, _ = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    commit()
    with closing(Workspace(factory=lambda path: WebProject(path, database, Backend()))) as workspace:
        workspace.open_project(repo)
        with create_server(0, workspace) as server, ThreadPoolExecutor() as pool:
            base = f'http://127.0.0.1:{server.server_port}'

            def request(path, data=None, **headers):
                pool.submit(server.handle_request)
                req = Request(base + '/api/' + path, data=data, headers={
                    'Content-Type': 'application/json', 'X-RepoLore-Request': '1', 'Origin': base, **headers})
                with urlopen(req, timeout=5) as response:
                    return json.load(response)

            accept = b'{"accepted":true}'
            for path, data in [('consent', accept), ('map', b'{}'), ('stop', b'{}'), ('disclosures', None), ('disclosures/clear', b'{}')]:
                with pytest.raises(HTTPError) as rejected:
                    request(path, data, Origin='http://other.example')
                assert rejected.value.code == 403
            with pytest.raises(HTTPError) as rejected:
                request('consent', accept, **{'X-RepoLore-Request': '0'})
            assert rejected.value.code == 403
            assert request('consent', accept)['project']['sending_confirmed']
            assert request('stop', b'{}') == {'stopped': False}
            request('index', b'{}')
            assert request('disclosures')['disclosures']['total'] == 0
            assert request('map', b'{}')['project']['map']['status'] == 'current'
            saved = request('disclosures')['disclosures']
            assert saved['total'] == 1 and saved['actions'][0]['chars'] == saved['files'][0]['chars']
            cleared = request('disclosures/clear', b'{}')['disclosures']
            assert cleared['total'] == 0 and cleared['actions'] == []


def test_web_index_is_real_and_source_is_pinned(repository):
    project, sha = prepare(repository)
    try:
        project.dispatch({'action': 'index'})
        result = project.dispatch({'action': 'map'})
        assert result['project']['commit'] == sha
        assert any(n['type'] == 'Feature' for n in result['project']['nodes'])
        assert result['project']['overview']['summary'] == 'Batch status returns ready.'
        repository[2]('service.py', "def batch_status():\n    return 'not committed'\n")
        source = project.dispatch({'action': 'source', 'commit': sha, 'path': 'service.py', 'start': 1, 'end': 2})
        assert "'ready'" in source['text'] and 'not committed' not in source['text']
        with pytest.raises(ValueError):
            project.dispatch({'action': 'source', 'commit': sha, 'path': '../secret', 'start': 1, 'end': 2})
    finally:
        project.close()


def test_web_question_keeps_session_and_updates_commit(repository):
    backend = Backend()
    project, first = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        indexed = project.dispatch({'action': 'map'})['project']
        feature = next(n['id'] for n in indexed['nodes'] if n['type'] == 'Feature')
        project.dispatch({'action': 'ask', 'question': 'How does it work?', 'node': feature})
        repository[2]('service.py', "def batch_status():\n    return 'finished'\n")
        second = repository[3]()
        reply = project.dispatch({'action': 'ask', 'question': 'What changed?', 'node': feature})
        assert reply['answer']['commit'] == reply['project']['commit'] == second != first
        assert len(backend.calls) == 3
        assert backend.calls[-1][2] == second
        assert 'Batch status' in backend.calls[-1][1]
    finally:
        project.close()


def test_web_question_reuses_selected_explanation_and_project_overview(repository):
    class DistinctKnowledge(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if mode == 'explain':
                answer['summary'] = 'Selected node knowledge: returns the batch status.'
                answer['risks'] = ['The external caller is not confirmed.']
            return answer

    backend = DistinctKnowledge()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        indexed = project.dispatch({'action': 'map'})['project']
        selected = next(n['id'] for n in indexed['nodes'] if n['type'] == 'Symbol')
        cached = project.dispatch({'action': 'explain', 'node': selected, 'commit': sha})['answer']
        reply = project.dispatch({'action': 'ask', 'question': 'What does this return?', 'node': selected})
        prompt = backend.calls[-1][1]
        assert cached['summary'] in prompt and cached['risks'][0] in prompt
        assert 'service.py' in prompt and 'read_source' in prompt
        assert reply['answer']['commit'] == sha
        assert cached['summary'] not in reply['answer']['request']
        assert project.conversation()['messages'][-1]['question'] == 'What does this return?'

        project.dispatch({'action': 'ask', 'question': 'Introduce the project.'})
        assert indexed['overview']['summary'] in backend.calls[-1][1]
        assert cached['summary'] not in backend.calls[-1][1]

        repository[2]('service.py', "def batch_status():\n    return 'finished'\n")
        second = repository[3]()
        reply = project.dispatch({'action': 'ask', 'question': 'What changed?', 'node': selected})
        assert reply['answer']['commit'] == second
        assert cached['summary'] not in backend.calls[-1][1]
    finally:
        project.close()


def test_unprepared_node_supplies_source_hints_without_claiming_verification(repository):
    backend = Backend()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        indexed = project.dispatch({'action': 'map'})['project']
        feature = next(n for n in indexed['nodes'] if n['type'] == 'Feature')
        project.dispatch({'action': 'ask', 'question': 'What makes this work?', 'node': feature['id']})
        prompt = backend.calls[-1][1]
        assert 'source_hints' in prompt
        assert feature['name'] in prompt and 'service.py' in prompt
        assert '不是本題已查證' in prompt
        assert not project.explanations
        project.dispatch({'action': 'ask', 'question': 'Where should I start?'})
        assert 'features' in backend.calls[-1][1]
        assert 'source_hints' not in backend.calls[-1][1].split('先依既有說明')[0]
    finally:
        project.close()


def test_web_model_failure_keeps_structural_project(repository):
    project, sha = prepare(repository, Backend(fail=True))
    try:
        with pytest.raises(RuntimeError):
            project.dispatch({'action': 'map'})
        result = project.dispatch({'action': 'project'})['project']
        assert result['commit'] == sha and result['nodes']
        assert result['coverage']['semantic_state'] == 'failed'
    finally:
        project.close()


def test_explanations_survive_reopen_and_stay_commit_and_model_scoped(repository):
    backend = Backend()
    backend.model = 'original-model'
    project, first = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    current = project.dispatch({'action': 'map'})['project']
    selected = next(n['id'] for n in current['nodes'] if n['type'] == 'Symbol')
    request = {'action': 'explain', 'node': selected, 'commit': first}
    saved = project.dispatch(request)
    project.close()
    backend.model = 'different-model'
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        count = len(backend.calls)
        assert reopened.dispatch(request) == saved
        assert len(backend.calls) == count
        assert saved['model'] == 'original-model'
        repository[2]('service.py', "def batch_status():\n    return 'updated'\n")
        second = repository[3]()
        reopened.dispatch({'action': 'index'})
        reopened.dispatch({'action': 'map'})
        updated = reopened.dispatch({**request, 'commit': second})
        assert updated['answer']['commit'] == second != first
        assert updated['model'] == 'different-model'
        assert len(backend.calls) == count + 2
        assert reopened.dispatch(request) == saved
        assert reopened.project()['commit'] == second
    finally:
        reopened.close()


def test_failed_explanation_preserves_saved_success_for_retry(repository):
    backend = Backend()
    project, sha = prepare(repository, backend)
    current = project.dispatch({'action': 'index'})['project']
    requests = [{'action': 'explain', 'node': n['id'], 'commit': sha} for n in current['nodes'][:2]]
    saved = project.dispatch(requests[0])
    backend.fail = True
    with pytest.raises(RuntimeError):
        project.dispatch(requests[1])
    project.close()
    backend.fail = False
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        count = len(backend.calls)
        assert reopened.dispatch(requests[0]) == saved
        assert len(backend.calls) == count
        assert reopened.dispatch(requests[1])['answer']['commit'] == sha
        assert len(backend.calls) == count + 1
    finally:
        reopened.close()


def test_reopen_same_commit_reuses_overview_without_indexing(repository, monkeypatch):
    backend = Backend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    project.dispatch({'action': 'map'})
    project.close()
    with monkeypatch.context() as patch:
        def unexpected_save(*args, **kwargs):
            pytest.fail('An unchanged catalog must not rewrite the snapshot and search index on reopen')
        patch.setattr('app.storage.Storage.save', unexpected_save)
        reopened = WebProject(repository[0], repository[1], backend)
    try:
        def unexpected_index(*args, **kwargs):
            pytest.fail('A complete current cache must not invoke the indexer')
        monkeypatch.setattr('app.workspace.catalog.index_repository', unexpected_index)
        assert reopened.dispatch({'action': 'project'})['project']['needs_index'] is False
        result = reopened.dispatch({'action': 'index'})['project']
        assert result['commit'] == sha and len(backend.calls) == 1
    finally:
        reopened.close()


def test_reopen_repairs_legacy_question_failure_state_from_saved_overview(repository):
    from app.storage import Storage
    project, sha = prepare(repository)
    project.dispatch({'action': 'index'})
    project.dispatch({'action': 'map'})
    overview = project.overview
    project.close()
    with Storage(repository[1]) as store:
        snapshot = store.snapshot(str(repository[0].resolve()), sha)
        snapshot['semantic_state'] = 'failed'
        store.save(snapshot)
    backend = Backend()
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        result = reopened.project()
        assert result['coverage']['semantic_state'] == 'complete'
        assert result['overview'] == overview
        assert backend.calls == []
    finally:
        reopened.close()


@pytest.mark.parametrize(('invalid', 'old_parser'), [(False, False), (True, False), (False, True)])
@pytest.mark.parametrize('old_version', [None, 2, 3])
def test_old_overview_reading_upgrade_preserves_feature_identity_and_warm_cache(repository, monkeypatch, invalid, old_parser, old_version):
    from app.workspace.catalog import OVERVIEW_READING_VERSION
    from app.storage import Storage
    project, sha = prepare(repository)
    project.dispatch({'action': 'index'})
    original = project.dispatch({'action': 'map'})['project']
    explanation_requests = [{'action': 'explain', 'node': node['id'], 'commit': sha}
                            for node in original['nodes'] if node['type'] in {'Feature', 'Symbol'}]
    explanations = [project.dispatch(request) for request in explanation_requests]
    old = dict(original['overview'])
    if old_version is None:
        del old['product_reading_version']
    else:
        old['product_reading_version'] = old_version
    project.overview_path.write_text(json.dumps(old), encoding='utf-8')
    project.close()
    def unexpected_index(*args, **kwargs):
        pytest.fail('Updating the reading copy must reuse the existing structure')
    if old_parser:
        with Storage(repository[1]) as store:
            before = store.snapshot(str(repository[0].resolve()), sha)
            before['parser_version'] = 'previous-parser'
            store.save(before)
    else:
        monkeypatch.setattr('app.workspace.catalog.index_repository', unexpected_index)

    class Rewrite(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            provided = json.loads(question.splitlines()[-1])
            assert provided['existing_features'] == old['features']
            assert provided['existing_overview'] == {key: old[key] for key in ('commit', 'summary', 'claims', 'risks')}
            answer['summary'] = '提供批次狀態查詢。\n\n需要知道目前狀態時，呼叫端可發出查詢並取得 ready 結果。'
            feature = answer['features'][0]
            feature['description'] = '查看這次批次作業是否已就緒。'
            feature['evidence'][0] = {'path': 'service.py', 'start': 2, 'end': 2}
            if invalid:
                feature['name'] = '不同分組'
            return answer

    backend = Rewrite()
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        current = reopened.project()
        assert current['needs_index'] is old_parser and current['overview'] == old
        assert current['map']['status'] == 'outdated'
        if invalid:
            with pytest.raises(ValueError, match='功能清單'):
                reopened.dispatch({'action': 'map'})
            assert json.loads(reopened.overview_path.read_text(encoding='utf-8')) == old
            with Storage(repository[1]) as store:
                persisted = store.snapshot(str(repository[0].resolve()), sha)
            assert persisted['semantic_state'] == 'complete'
            assert persisted['nodes'] == original['nodes'] and persisted['edges'] == original['edges']
            return
        upgraded = reopened.dispatch({'action': 'map'})['project']
        assert not upgraded['needs_index'] and upgraded['commit'] == sha
        assert upgraded['overview']['product_reading_version'] == OVERVIEW_READING_VERSION
        assert '\n\n需要知道目前狀態時' in upgraded['overview']['summary']
        assert upgraded['overview']['features'][0]['description'] == '查看這次批次作業是否已就緒。'
        assert upgraded['overview']['features'][0]['evidence'] == old['features'][0]['evidence']
        assert [n['id'] for n in upgraded['nodes']] == [n['id'] for n in original['nodes']]
        assert upgraded['edges'] == original['edges']
        assert [reopened.dispatch(request) for request in explanation_requests] == explanations
        cached = reopened.dispatch({'action': 'explanations', 'commit': sha})
        assert all(not item.get('needs_style_refresh') for item in cached['answers'])
        assert reopened.dispatch({'action': 'index'})['project']['overview'] == upgraded['overview']
        assert len(backend.calls) == 1
    finally:
        reopened.close()


def test_overview_upgrade_knowledge_does_not_replace_current_source_reads(repository):
    project, sha = prepare(repository)
    project.dispatch({'action': 'index'})
    original = project.dispatch({'action': 'map'})['project']
    old = {**original['overview'], 'product_reading_version': 3}
    project.overview_path.write_text(json.dumps(old), encoding='utf-8')
    project.close()
    backend = Backend(read=False)
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        with pytest.raises(ValueError, match='尚未讀取並驗證引用來源'):
            reopened.dispatch({'action': 'map'})
        provided = json.loads(backend.calls[-1][1].splitlines()[-1])
        assert provided['existing_overview']['commit'] == sha
        assert provided['existing_overview']['claims'] == old['claims']
        assert json.loads(reopened.overview_path.read_text(encoding='utf-8')) == old
        assert reopened.project()['nodes'] == original['nodes']
        assert reopened.project()['edges'] == original['edges']
    finally:
        reopened.close()


def test_explicit_overview_refresh_reuses_structure(repository, monkeypatch):
    backend = Backend()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        def unexpected_index(*args, **kwargs):
            pytest.fail('An explicit overview refresh must reuse the current structure')
        monkeypatch.setattr('app.workspace.catalog.index_repository', unexpected_index)
        project.dispatch({'action': 'map', 'rebuild': True})
        assert len(backend.calls) == 2
        assert len([n for n in project.project()['nodes'] if n['type'] == 'Feature']) == 1
    finally:
        project.close()


def test_new_commit_failure_keeps_old_version_and_retry_updates(repository):
    backend = Backend()
    project, first = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        repository[2]('service.py', "def batch_status():\n    return 'updated'\n")
        second = repository[3]()
        before = project.dispatch({'action': 'project'})['project']
        assert before['head'] == second and before['commit'] == first and before['needs_index']
        backend.fail = True
        with pytest.raises(RuntimeError):
            project.dispatch({'action': 'map'})
        failed = project.project()
        assert failed['commit'] == second and failed['overview']['commit'] == first
        assert all(n['commit'] == second for n in failed['nodes'])
        assert failed['map']['changed_features'] == ['Batch status']
        backend.fail = False
        updated = project.dispatch({'action': 'map'})['project']
        assert updated['commit'] == updated['overview']['commit'] == second
        assert not updated['needs_index']
    finally:
        project.close()


def test_missing_overview_retries_only_model_and_explanation_stays_pinned(repository, monkeypatch):
    backend = Backend(fail=True)
    project, first = prepare(repository, backend)
    try:
        with pytest.raises(RuntimeError):
            project.dispatch({'action': 'map'})
        def unexpected_index(*args, **kwargs):
            pytest.fail('A complete structure must not be rebuilt for missing overview')
        monkeypatch.setattr('app.workspace.catalog.index_repository', unexpected_index)
        backend.fail = False
        current = project.dispatch({'action': 'map'})['project']
        selected = next(n for n in current['nodes'] if n['type'] == 'Symbol')
        repository[2]('service.py', "def batch_status():\n    return 'changed'\n")
        repository[3]()
        reply = project.dispatch({'action': 'explain', 'node': selected['id'], 'commit': first})
        assert reply['answer']['commit'] == first
        assert all(word in backend.calls[-1][1] for word in ['這個方法是什麼', '資料輸入', '資料輸出', '處理流程', 'service.py'])
        calls = len(backend.calls)
        project.dispatch({'action': 'explain', 'node': selected['id'], 'commit': first})
        assert len(backend.calls) == calls
        with pytest.raises(ValueError):
            project.dispatch({'action': 'explain', 'node': 'absent', 'commit': first})
    finally:
        project.close()


def test_leave_bypasses_analysis_lock_and_preserves_cache(repository):
    project, sha = prepare(repository)
    workspace = Workspace(lambda: str(repository[0]), lambda path: project)
    workspace.execute({'action': 'select'})
    workspace.execute({'action': 'index'})
    workspace.execute({'action': 'map'})
    analysis_lock = workspace.lock
    analysis_lock.acquire()
    try:
        assert workspace.execute({'action': 'leave'}) == {'project': None}
    finally:
        analysis_lock.release()
    assert workspace.execute({'action': 'leave'}) == {'project': None}
    assert workspace.worker is None and workspace.current is None
    reopened = WebProject(repository[0], repository[1], Backend(fail=True))
    try:
        assert reopened.project()['overview']['commit'] == sha
    finally:
        reopened.close()


def test_partial_retry_keeps_usable_feature_catalog(repository):
    backend = Backend()
    project, _ = prepare(repository, backend)
    repository[2]('broken.py', 'def broken(:\n')
    repository[3]()
    try:
        project.dispatch({'action': 'index'})
        first = project.dispatch({'action': 'map'})['project']
        assert first['coverage']['state'] == 'partial'
        second = project.dispatch({'action': 'index', 'retry_parser': True})['project']
        assert second['overview'] == first['overview']
        assert [n for n in second['nodes'] if n['type'] == 'Feature']
        assert len(backend.calls) == 1
    finally:
        project.close()


def test_question_selects_cached_head_without_explanation_rewinding_project(repository):
    from app.indexer import index_repository
    from app.storage import Storage
    backend = Backend()
    project, first = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        selected = next(n for n in project.project()['nodes'] if n['type'] == 'Symbol')
        repository[2]('service.py', "def batch_status():\n    return 'updated'\n")
        second = repository[3]()
        index_repository(repository[0], repository[1])
        project.dispatch({'action': 'explain', 'node': selected['id'], 'commit': first})
        assert project.project()['commit'] == second
        with Storage(repository[1]) as store:
            store.save(store.snapshot(str(repository[0].resolve()), first))
        result = project.dispatch({'action': 'ask', 'question': 'Current status?'})
        assert result['answer']['commit'] == result['project']['commit'] == second
    finally:
        project.close()


def test_http_picker_cancel_invalid_folder_index_and_committed_source(repository, tmp_path):
    repo, database, write, commit, git = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    sha = commit()
    selections = iter([str(repo), None, str(tmp_path)])
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    picked = []
    def picker():
        picked.append(True)
        return next(selections)
    workspace = Workspace(picker, lambda path: WebProject(path, database, Backend()))
    server = create_server(0, workspace)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}'
    def request(path, body=None, **headers):
        data = json.dumps(body).encode() if body is not None else None
        request = Request(base + path, data=data, headers={'Content-Type': 'application/json', 'X-RepoLore-Request': '1', **headers})
        with urlopen(request) as response:
            return json.load(response)
    try:
        assert request('/api/project')['project'] is None
        selected = request('/api/select-folder', {})['project']
        assert len(picked) == 1 and selected['path'] == str(repo.resolve())
        assert selected['commit'] is None
        assert request('/api/select-folder', {})['cancelled']
        assert request('/api/project')['project']['path'] == selected['path']
        with pytest.raises(HTTPError):
            request('/api/select-folder', {})
        assert request('/api/project')['project']['path'] == selected['path']
        with pytest.raises(HTTPError) as rejected:
            request('/api/index', {}, Origin='http://another.example')
        assert rejected.value.code == 403
        indexed = request('/api/index', {})['project']
        assert indexed['commit'] == sha and indexed['nodes']
        with pytest.raises(HTTPError) as stale:
            request('/api/explanations', {'commit': sha}, **{'X-RepoLore-Session': selected['session_id']})
        assert stale.value.code == 409
        cached = request('/api/explanations', {'commit': sha}, **{'X-RepoLore-Session': indexed['session_id']})
        assert cached['total'] == len(indexed['nodes']) and cached['pending']
        write('service.py', "def batch_status():\n    return 'uncommitted'\n")
        source = request(f'/api/source?commit={sha}&path=service.py&start=1&end=2')
        assert "'ready'" in source['text']
        with pytest.raises(HTTPError):
            request('/api/source?action=index')
        reply = request('/api/ask', {'question': 'Which method?', 'node': ''})
        assert reply['answer']['commit'] == sha
        symbol = next(n for n in indexed['nodes'] if n['type'] == 'Symbol')
        explanation = request('/api/explain', {'node': symbol['id'], 'commit': sha})
        assert explanation['answer']['commit'] == sha
        loaded = request('/api/explanations', {'commit': sha})
        assert symbol['id'] in cached['pending'] and symbol['id'] not in loaded['pending']
        assert next(item['answer'] for item in loaded['answers'] if item['node'] == symbol['id']) == explanation['answer']
        with pytest.raises(HTTPError) as rejected:
            request('/api/leave', {}, Origin='http://another.example')
        assert rejected.value.code == 403
        assert request('/api/leave', {})['project'] is None
        assert request('/api/project')['project'] is None
    finally:
        server.shutdown(); server.server_close(); workspace.close()
