import json
from pathlib import Path

import pytest

from app.indexer import index_repository
from app.storage import Storage
from app.layers import (SIGNAL_BYTES, framework_signal, local_layers, manifest_signal, reading_hints,
                        reading_outline, resolve_layers, symbol_layers)


def test_outline_interleaves_whole_files_and_preserves_source_ranges():
    front = [f'web/Page{i:02}.vue' for i in range(20)]
    back = [f'backend/routes/route{i}.ts' for i in range(5)]
    snapshot = dict(files=list(reversed(front + back)) + ['tests/Page.vue', 'backend/config.ts', 'README.md'],
                    nodes=[dict(type='Symbol', declaration='component', name='Page', path=front[0], line=1, end_line=41),
                           dict(type='Symbol', declaration='method_definition', name='save', path=front[0], line=5, end_line=8),
                           dict(type='Symbol', declaration='class_declaration', name='Class', path=front[0], line=1, end_line=8),
                           dict(type='API', name='POST /save', path=back[0], line=9, end_line=10)])
    outline = reading_outline(snapshot)
    assert [f['path'] for f in outline['前端']] == front
    assert [f['path'] for f in outline['後端']] == back
    assert outline['前端'][0]['symbols'] == [['Page', 1, 41], ['save', 5, 8]]
    assert outline['後端'][0]['symbols'] == [['POST /save', 9, 10]]
    first = {side: files[:1] for side, files in outline.items()}
    budget = len(json.dumps(first, ensure_ascii=False))
    assert reading_outline(snapshot, budget) == first
    assert reading_outline(snapshot, budget - 1) == {'前端': first['前端']}
    assert reading_outline(snapshot, 2) == {}
    assert list(reading_outline(dict(files=back))) == ['後端']


def test_hints_sort_before_limiting_each_side_and_skip_missing_side():
    front = [f'web/pages/Page{i:02}.vue' for i in reversed(range(18))]
    back = [f'backend/routes/route{i:02}.ts' for i in reversed(range(18))]
    expected = {'前端': sorted(front)[:15]}
    assert reading_hints({'files': front}) == expected
    assert reading_hints({'files': front + back}) == {**expected, '後端': sorted(back)[:15]}


def test_symbol_layers_respect_saved_labels_and_test_files():
    nodes = [dict(id=path, type='Symbol', path=path, name='VALIDATEType', declaration='method_declaration')
             for path in ('Order.java', 'OrdersTest.java', 'tests/helpers.py', 'Flow.java')]
    nodes.append(dict(type='Test', path='Flow.java'))
    snapshot = {'files': {n['path']: {'blob': '1'} for n in nodes}, 'nodes': nodes}
    saved = dict.fromkeys(snapshot['files'], dict(layer='資料', side='後端', reason='查詢', blob='1'))
    layers = resolve_layers(snapshot, saved)
    assert layers['Order.java']['layer'] == '資料'
    assert all(layers[path]['layer'] == '測試' for path in ('OrdersTest.java', 'tests/helpers.py', 'Flow.java'))
    # A file label summarizes the file; a symbol's own name still refines it.
    assert symbol_layers(snapshot, layers) == {'Order.java': '規則'}


def test_path_precedes_symbol_prefixes():
    nodes = [dict(id=f'web/pages/List.vue:{name}', type='Symbol', path='web/pages/List.vue', name=name,
                  declaration='variable_declarator') for name in ('updateFilter', 'deleteItem', 'formatAmount')]
    snapshot = {'files': {'web/pages/List.vue': {'blob': '1'}}, 'nodes': nodes}
    assert symbol_layers(snapshot, resolve_layers(snapshot, {})) == {}


def test_coordination_uses_direct_callees_and_preserves_name_and_file_precedence():
    transactions = 'worker/src/transactions.ts'
    paths = {
        'createBatchTransactions': transactions, 'checkOnlyRules': transactions,
        'prepare': transactions, 'listX': transactions, 'validateX': transactions,
        'insertY': transactions, 'fetch': 'worker/src/index.ts', 'submit': 'frontend/Form.vue',
        'runTest': 'worker/test/a.test.ts', 'run': 'services/run.py', 'outer': 'domain/order.py',
    }
    nodes = [dict(id=name, type='Symbol', name=name, path=path, declaration='function_declaration')
             for name, path in paths.items()]
    calls = {name: ['validateX', 'insertY'] for name in
             ('createBatchTransactions', 'checkOnlyRules', 'listX', 'fetch', 'submit', 'runTest', 'run')}
    calls['prepare'] = ['validateX']
    # A lower-priority coordinator cannot replace a domain path.
    calls['outer'] = ['validateX', 'createBatchTransactions']
    edges = [dict(type='CALLS', source=name, target=target)
             for name, targets in calls.items() for target in targets]
    edges.append(dict(type='READS', source='prepare', target='insertY'))
    snapshot = {'files': dict.fromkeys(paths.values(), {'blob': '1'}), 'nodes': nodes, 'edges': edges}
    snapshot['files']['worker/src/index.ts'] = {'blob': '1', 'signal': framework_signal(
        'worker/src/index.ts', 'export default { fetch(request) {} }')}
    assert symbol_layers(snapshot, local_layers(snapshot)) == {
        'validateX': '規則', 'checkOnlyRules': '規則', 'createBatchTransactions': '流程',
        'listX': '資料', 'insertY': '資料'}
    saved = {transactions: dict(layer='資料', side='後端', reason='寫入交易', blob='1')}
    assert symbol_layers(snapshot, resolve_layers(snapshot, saved)) == {
        'validateX': '規則', 'checkOnlyRules': '規則', 'createBatchTransactions': '流程'}


def test_method_coordinates_file_layers_but_not_two_rule_calls_or_a_class():
    nodes = [dict(id=name, type='Symbol', name=name, path='Order.java', declaration=kind)
             for name, kind in [('apply', 'method_declaration'), ('Order', 'class_declaration'),
                                ('preview', 'method_declaration')]]
    nodes.extend(dict(id=name, type='Symbol', name=name, path=path, declaration='method_declaration')
                 for name, path in [('price', 'domain/Price.java'), ('write', 'db/Store.java'),
                                    ('validateOrder', 'Price.java')])
    edges = [dict(type='CALLS', source=source, target=target)
             for source in ('apply', 'Order', 'preview')
             for target in ('price', 'validateOrder' if source == 'preview' else 'write')]
    snapshot = {'files': {n['path']: {} for n in nodes}, 'nodes': nodes, 'edges': edges}
    assert symbol_layers(snapshot, local_layers(snapshot)) == {'apply': '流程', 'validateOrder': '規則'}


def test_local_layers_by_responsibility_and_side():
    expected = {
        'api/routes.py': ('入口', '後端'),
        'services/order_service.py': ('流程', '後端'),
        'domain/pricing.py': ('規則', '後端'),
        'repositories/order_repo.py': ('資料', '後端'),
        'tests/test_pricing.py': ('測試', '後端'),
        'README.md': (None, None),
        'misc/util.py': (None, '後端'),
        'web/components/Map.vue': ('入口', '前端'),
        'web/stores/map.js': ('流程', '前端'),
        'web/api/client.js': ('資料', '前端'),
        'web/utils/format.js': ('規則', '前端'),
        'scripts/build.js': (None, None),
        'app/storage.py': ('資料', '後端'),
        'web/modules/api.js': ('資料', '前端'),
        'app/feature_map.py': (None, '後端'),
        'tests/db/test_x.py': ('測試', '後端'),
        'frontend/STORE.ts': ('流程', '前端'),
        'ui/services/checkout.ts': ('資料', '前端'),
        'ui/http.ts': ('資料', '前端'),
        'frontend/test_api.js': ('測試', '前端'),
        'web/app.js': ('入口', '前端'),
        'app.py': (None, '後端'),
        'src/components/Map.ts': ('入口', '前端'),
        'server.ts': ('入口', '後端'),
        'backend/domain/order-manager.js': ('規則', '後端'),
        'api/user-controller.ts': ('入口', '後端'),
        'public/layout.scss': (None, '前端'),
        'static/tests/store.json': (None, None),
        'web/pages/test_db.yaml': (None, None),
        'db/schema.toml': (None, None),
        'index.html': ('入口', '前端'),
        'lib/OrderTests.java': ('測試', '後端'),
        'price.spec.ts': ('測試', None),
        'misc/conftest.py': ('測試', '後端'),
        'pkg/__main__.py': ('入口', '後端'),
        'app/main.go': ('入口', '後端'),
        'db/controllers/customer.cs': ('資料', '後端'),
        'user-VALIDATOR.rb': ('規則', '後端'),
        'job_coordinator.php': ('流程', '後端'),
    }
    snapshot = {'files': dict.fromkeys(expected, {}), 'nodes': [{'type': 'API', 'path': 'api/routes.py'}]}
    assert local_layers(snapshot) == {path: dict(layer=layer, side=side)
                                      for path, (layer, side) in expected.items()}


def test_local_layers_use_graph_and_only_handles_source():
    snapshot = {
        'files': dict.fromkeys(['a.py', 'b.py', 'c.py', 'd.py', 'e.py'], {}),
        'nodes': [
            dict(id='source', type='Symbol', path='a.py'),
            dict(id='target', type='Symbol', path='b.py'),
            dict(type='API', path='c.py'),
            dict(type='API', path='d.py'),
            dict(type='DataModel', path='d.py'),
            dict(type='DataModel', path='e.py'),
            dict(type='Test', path='e.py'),
        ],
        'edges': [dict(type='HANDLES', source='source', target='target')],
    }
    assert {path: item['layer'] for path, item in local_layers(snapshot).items()} == {
        'a.py': '入口', 'b.py': None, 'c.py': '入口', 'd.py': '入口', 'e.py': '測試'}


def test_resolution_requires_same_path_and_blob_and_replaces_both_fields():
    snapshot = {'files': {'store.py': {'blob': '1'}, 'copy.py': {'blob': '2'}}}
    label = dict(layer='流程', side='前端', reason='更新畫面狀態', blob='1', commit='previous')
    saved = {'store.py': label, 'copy.py': label, 'removed.py': dict(label, blob='2')}
    assert resolve_layers(snapshot, saved) == {
        'store.py': dict(layer='流程', side='前端', source='model', reason='更新畫面狀態'),
        'copy.py': dict(layer=None, side='後端', source='local'),
    }
    assert resolve_layers(snapshot, None)['store.py'] == dict(layer='資料', side='後端', source='local')


def test_files_without_side_inherit_the_side_they_import():
    files = ['server/api.ts', 'checks/api.test.ts', 'web/App.vue', 'checks/app.test.ts', 'checks/lone.test.ts']
    nodes = [dict(id=f'{p}:File', type='File', path=p) for p in files]
    edges = [dict(type='IMPORTS', source='checks/api.test.ts:File', target='server/api.ts:File'),
             dict(type='IMPORTS', source='checks/app.test.ts:File', target='web/App.vue:File')]
    layers = local_layers({'files': dict.fromkeys(files, {'blob': '1'}), 'nodes': nodes, 'edges': edges})
    assert layers['server/api.ts']['side'] == '後端' and layers['web/App.vue']['side'] == '前端'
    assert layers['checks/api.test.ts'] == {'layer': '測試', 'side': '後端'}
    assert layers['checks/app.test.ts'] == {'layer': '測試', 'side': '前端'}
    assert layers['checks/lone.test.ts'] == {'layer': '測試', 'side': None}


@pytest.mark.parametrize('deps,dev,side', [
    (['react'], ['express'], None),
    (['react', 'next'], [], None),
    (['vue'], ['nuxt'], None),
    ([], ['vite'], None),
    (['svelte'], ['vite'], '前端'),
    ([], ['@angular/core'], '前端'),
    (['@aws-sdk/client-s3'], [], '後端'),
    ([], ['@cloudflare/workers-types'], '後端'),
])
def test_package_side_combines_runtime_and_dev_dependencies(deps, dev, side):
    text = json.dumps({'dependencies': dict.fromkeys(deps, '*'), 'devDependencies': dict.fromkeys(dev, '*')})
    assert manifest_signal('pkg/package.json', text) == {'manifest_side': side}


@pytest.mark.parametrize('name', [
    'pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'go.mod', 'pom.xml',
    'build.gradle', 'build.gradle.kts', 'Gemfile', 'composer.json', 'Orders.csproj',
])
def test_backend_manifests_apply_only_to_descendants(name):
    files = {'pkg/' + name: manifest_signal(name, ''), 'pkg/bin/run.sh': {}, 'other/bin/run.sh': {}}
    layers = local_layers({'files': files})
    assert layers['pkg/bin/run.sh']['side'] == '後端'
    assert layers['other/bin/run.sh']['side'] is None


def test_nearest_package_tracks_commits_even_for_reused_sources(repository):
    repo, db, write, commit, _ = repository
    write('package.json', '{"dependencies":{"vue":"*"}}')
    write('pkg/package.json', '{"devDependencies":{"wrangler":"*"}}')
    write('pkg/services/orders.ts', "import { item } from '../web/item';")
    write('pkg/web/item.ts', 'export const item = 1;')
    write('pkg/web/http.ts', 'export default { fetch: handle };')
    write('pkg/shared/package.json', '{"dependencies":{"react":"*", "express":"*"}}')
    write('pkg/shared/data.ts', 'export const data = [];')
    write('pkg/empty/package.json', '{invalid')
    write('pkg/empty/data.ts', 'export const data = [];')
    write('services/orders.ts', 'export const orders = [];')
    commit()
    write('pkg/package.json', '{"dependencies":{"preact":"*"}}')
    index_repository(repo, db)
    with Storage(db) as store:
        layers = local_layers(store.snapshot(str(repo.resolve())))
    assert layers['pkg/services/orders.ts'] == dict(side='後端', layer='流程')
    assert layers['pkg/web/item.ts']['side'] == '前端'
    assert layers['pkg/web/http.ts'] == dict(side='後端', layer='入口')
    assert layers['pkg/shared/data.ts']['side'] is None
    assert layers['pkg/empty/data.ts']['side'] is None
    assert layers['services/orders.ts'] == dict(side='前端', layer='資料')
    commit()
    assert index_repository(repo, db)['parsed_files'] == 1
    with Storage(db) as store:
        layers = local_layers(store.snapshot(str(repo.resolve())))
    assert layers['pkg/services/orders.ts'] == dict(side='前端', layer='資料')


def test_without_manifest_only_connected_scripts_inherit_a_side():
    files = ['Cart.vue', 'services/orders.ts', 'unrelated.js']
    nodes = [dict(type='File', id=p, path=p) for p in files]
    edges = [dict(type='IMPORTS', source='Cart.vue', target='services/orders.ts')]
    layers = local_layers(dict(files=files, nodes=nodes, edges=edges))
    assert layers['services/orders.ts'] == dict(side='前端', layer='資料')
    assert layers['unrelated.js'] == dict(side=None, layer=None)


def test_worker_fetch_property_search_is_bounded():
    assert framework_signal('x.ts', 'export default {' + ' ' * 800 + 'fetch: serve }') == dict(
        side='後端', layer='入口')
    assert framework_signal('x.ts', 'export default {\n//' + 'x' * 797 + '\nfetch: serve }') is None


def test_outbound_fetch_is_not_a_worker_method():
    code = "export default { async load() { return fetch('/orders') } }"
    assert framework_signal('x.vue', code) == dict(side=None, layer='資料')


def test_sql_is_always_backend_data():
    path = 'web/scripts/init.SQL'
    saved = {path: dict(blob='1', side='前端', layer='入口', reason='舊標記')}
    assert resolve_layers({'files': {path: {'blob': '1'}}}, saved)[path] == dict(
        layer='資料', side='後端', source='local')


FIXTURES = Path(__file__).parent / 'fixtures' / 'layers'


@pytest.mark.parametrize('project', sorted(p.name for p in FIXTURES.iterdir() if p.is_dir()))
def test_ecosystem_layers(repository, project):
    repo, db, write, commit, _ = repository
    root = FIXTURES / project
    expected = json.loads((root / 'expected.json').read_text(encoding='utf-8'))
    assert 3 <= len(expected) <= 8
    for path in expected:
        write(path, (root / path).read_text(encoding='utf-8'))
    commit()
    index_repository(repo, db)
    with Storage(db) as store:
        snapshot = store.snapshot(str(repo.resolve()))
    layers = local_layers(snapshot)
    assert {path: [label['layer'], label['side']] for path, label in layers.items()} == expected
    if project == 'django':
        method = next(n for n in snapshot['nodes'] if n['name'] == 'calculate_total')
        assert symbol_layers(snapshot, layers) == {method['id']: '規則'}


@pytest.mark.parametrize('path,code,layer', [
    ('any.py', 'class Order(models.Model): pass', '資料'),
    ('any.py', 'import sqlite3\n@router.post("/")', '入口'),
    ('any.py', '@bp.route("/")', '入口'),
    ('any.py', '@app.task', '入口'),
    ('any.py', 'def lambda_handler(event, context): pass', '入口'),
    ('Any.java', '@Service class Any {}', '流程'),
    ('Any.java', '// @Controller\n@Service class Any {}', '流程'),
    ('Any.java', '@Service @Repository class Any {}', '資料'),
    ('any.ts', 'export default { fetch(request) {} }', '入口'),
    ('any.js', "addEventListener('fetch', respond)", '入口'),
    ('any.ts', 'export const handler = () => {}', '入口'),
    ('any.js', 'exports.handler = handler', '入口'),
    ('any.cs', 'app.MapGet("/", Run)', '入口'),
    ('any.go', 'http.HandleFunc("/", serve)', '入口'),
    ('any.ts', 'const x = createSlice({})', '流程'),
    ('any.ts', "import { z } from 'zod'", '規則'),
    ('any.ts', "import axios from 'axios'; defineStore('x', {})", '資料'),
])
def test_framework_signals(path, code, layer):
    assert framework_signal(path, code)['layer'] == layer


def test_signals_use_committed_bytes_once_per_blob(repository, monkeypatch):
    repo, db, write, commit, _ = repository
    path = 'services/orders.py'
    write(path, 'import httpx\n')
    commit()
    write(path, '@app.get("/")\ndef orders(): pass')
    index_repository(repo, db)
    write(path, 'import httpx\n')
    write('other.py', 'x = 1')
    commit()
    scanned = []
    monkeypatch.setattr('app.indexer.framework_signal', lambda name, _: scanned.append(name))
    index_repository(repo, db)
    assert scanned == ['other.py']
    with Storage(db) as store:
        snapshot = store.snapshot(str(repo.resolve()))
    saved = {path: dict(layer='入口', side='前端', reason='訂單', blob=snapshot['files'][path]['blob'])}
    assert resolve_layers(snapshot, saved)[path] == dict(layer='資料', side='後端', source='local')
    assert framework_signal(path, '字' * (SIGNAL_BYTES // 3) + '\nimport httpx') is None
    assert local_layers({'files': ['worker/src/index.ts', 'worker/index.ts']}) == {
        path: dict(layer=None, side=None) for path in ['worker/src/index.ts', 'worker/index.ts']}


def test_other_files_do_not_supply_sides_or_entries():
    files = ['domain/__init__.py', 'config/main.py', 'settings.py', 'types/index.ts', 'web/app.d.ts']
    assert local_layers({'files': files}) == {p: dict(layer=None, side=None) for p in files}
    assert reading_hints({'files': files}) == {}


def test_model_symbols_override_framework_name_and_coordination():
    path = 'operations.ts'
    nodes = [dict(path=path, type='Symbol', id=name, name=name, qualified=name, declaration='function_declaration')
             for name in ('validateInput', 'saveItem', 'submit')]
    edges = [dict(type='CALLS', source='submit', target=name) for name in ('validateInput', 'saveItem')]
    snapshot = dict(files={path: dict(blob='A')}, nodes=nodes, edges=edges)
    saved = {path + '#submit': dict(layer='入口', blob='A'), path + '#validateInput': dict(layer='流程', blob='A')}
    local = local_layers(snapshot)
    assert symbol_layers(snapshot, local)['submit'] == '流程'
    assert symbol_layers(snapshot, local, saved) == {'validateInput': '流程', 'saveItem': '資料', 'submit': '入口'}
    snapshot['files'][path]['signal'] = framework_signal(path, "import axios from 'axios'")
    assert symbol_layers(snapshot, local_layers(snapshot), saved) == {'validateInput': '流程', 'submit': '入口'}


@pytest.mark.parametrize('path,side,layer', [
    ('services/order_service.py', '後端', '流程'),
    ('internal/handlers/user.go', '後端', '入口'), ('redux/handlers/cart.ts', '前端', '流程'),
    ('backend/use_cases/place.py', '後端', '流程'), ('interactors/locate.py', '後端', '流程'),
    ('gateways/orders.rb', '後端', '資料'), ('adapters/logs.py', '後端', '資料'),
    ('clients/stock.py', '後端', '資料'), ('managers/orders.py', '後端', '資料'),
    ('OrderDTO.java', '後端', '資料'), ('serializers/order.py', '後端', '資料'),
    ('screens/Start.tsx', '前端', '入口'), ('e2e/start.tsx', '前端', '測試'),
    ('web/playwright/signin.ts', '前端', '測試'), ('web/cypress/cart.js', '前端', '測試'),
])
def test_path_conventions(path, side, layer):
    assert local_layers({'files': [path]})[path] == dict(side=side, layer=layer)


def test_ambiguous_script_side_comes_from_its_importers():
    files = ['services/api.ts', 'components/Cart.vue', 'server/main.ts', 'lib/db.ts']
    nodes = [dict(id=f'{p}:File', type='File', path=p) for p in files]
    edges = [dict(type='IMPORTS', source='components/Cart.vue:File', target='services/api.ts:File'),
             dict(type='IMPORTS', source='server/main.ts:File', target='lib/db.ts:File')]
    layers = local_layers({'files': dict.fromkeys(files, {'blob': '1'}), 'nodes': nodes, 'edges': edges})
    assert layers['services/api.ts'] == {'side': '前端', 'layer': '資料'}
    assert layers['lib/db.ts']['side'] == '後端'
    assert local_layers({'files': ['services/api.ts']})['services/api.ts']['side'] is None
