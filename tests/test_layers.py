from app.layers import local_layers, resolve_layers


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
