from app.layers import local_layers, reading_hints, resolve_layers, symbol_layers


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
    assert symbol_layers(snapshot, resolve_layers(snapshot, saved)) == {'Order.java': '規則'}


def test_entry_handlers_keep_entry_layer_but_rules_still_apply():
    nodes = [dict(id=f'web/pages/List.vue:{name}', type='Symbol', path='web/pages/List.vue', name=name,
                  declaration='variable_declarator') for name in ('updateFilter', 'deleteItem', 'formatAmount')]
    snapshot = {'files': {'web/pages/List.vue': {'blob': '1'}}, 'nodes': nodes}
    assert symbol_layers(snapshot, resolve_layers(snapshot, {})) == {'web/pages/List.vue:formatAmount': '規則'}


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
    # The inner coordinator still counts as data when classifying its caller.
    calls['outer'] = ['validateX', 'createBatchTransactions']
    edges = [dict(type='CALLS', source=name, target=target)
             for name, targets in calls.items() for target in targets]
    edges.append(dict(type='READS', source='prepare', target='insertY'))
    snapshot = {'files': dict.fromkeys(paths.values(), {'blob': '1'}), 'nodes': nodes, 'edges': edges}
    saved = {transactions: dict(layer='資料', side='後端', reason='寫入交易', blob='1')}
    assert symbol_layers(snapshot, resolve_layers(snapshot, saved)) == {
        'validateX': '規則', 'checkOnlyRules': '規則', 'createBatchTransactions': '流程', 'outer': '流程',
    }


def test_method_coordinates_file_layers_but_not_two_rule_calls_or_a_class():
    nodes = [dict(id=name, type='Symbol', name=name, path='Order.java', declaration=kind)
             for name, kind in [('apply', 'method_declaration'), ('Order', 'class_declaration'),
                                ('preview', 'method_declaration')]]
    nodes.extend(dict(id=name, type='Symbol', name=name, path=path, declaration='method_declaration')
                 for name, path in [('price', 'domain/Price.java'), ('write', 'db/Store.java'),
                                    ('validateOrder', 'db/Store.java')])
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
        'a.py': '入口', 'b.py': None, 'c.py': '入口', 'd.py': '資料', 'e.py': '測試'}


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
