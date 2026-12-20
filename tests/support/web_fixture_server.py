"""Offline UI acceptance: real HTTP/index/source with an explicit model/picker double."""
from contextlib import closing
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading

from app.workspace.coordinator import Workspace
from app.workspace.http import create_server
from app.workspace.project import WebProject
from tests.support.fake_backend import Backend


map_released = threading.Event()
map_released.set()


class UIBackend(Backend):
    def list_models(self):
        return [{'id': 'synthetic-a', 'name': '測試模型 A', 'default': True,
                 'supported_reasoning_efforts': ['low', 'high'], 'default_reasoning_effort': 'low'},
                {'id': 'synthetic-b', 'name': '測試模型 B', 'default': False,
                 'supported_reasoning_efforts': ['medium', 'high'], 'default_reasoning_effort': 'medium'}]

    def run(self, mode, question, tools, model=None, reasoning_effort=None):
        if mode == 'overview':
            map_released.wait(30)
        self.model = model or 'synthetic-a'
        self.reasoning_effort = reasoning_effort
        if mode == 'chat' and '重整等待' in question:
            self.stopped.wait(5)
        if mode == 'chat' and '查證進度' in question:
            tools.read_source('service.py', 1, 2)
            self.stopped.wait(6)
        self.stopped.wait(1.2)
        if self.stopped.is_set():
            raise RuntimeError('Interrupted fixture turn')
        if '測試失敗' in question:
            raise RuntimeError('Synthetic model failure')
        answer = super().run(mode, question, tools)
        if mode == 'explain':
            answer['summary'] = '**這個方法是什麼**\n取得批次狀態。\n\n**資料輸入**\n無輸入參數。\n\n**資料輸出**\n回傳 ready 字串。\n\n**處理流程**\n1. 進入方法。\n2. 回傳固定狀態。'
        if mode == 'chat':
            answer['followups'] = ['批次回傳 ready 的前提是什麼？', '哪個呼叫端會使用 ready？', '如何驗證批次失敗狀態？']
            if '長回答定位' in question:
                answer['summary'] = '這是新答案的開頭結論。\n\n' + '\n\n'.join('第 ' + str(i) + ' 段：' + '完整的流程說明。' * 12 for i in range(30))
            if '候選修正' in question and '唯一一次自動修正' not in question:
                answer['candidates'] = [{'path': 'new-export.py', 'symbol': '', 'classification': '可能修改',
                                         'reason': '建議新增', 'evidence': [{'path': 'service.py', 'start': 1, 'end': 2}]}]
                return answer
            answer['risks'] = ['此測試只涵蓋固定狀態，未確認外部服務。']
            if '新增' in question or '刪除' in question:
                for path in ['README.md', 'test_service.py']:
                    tools.read_source(path, 1, 2)
                answer['summary'] = '**可行性與建議方向**\n有條件可行，先確認呼叫端的相容性。'
                answer['candidates'] = [{'path': path, 'symbol': '', 'classification': '必須修改', 'reason': reason,
                                         'evidence': [{'path': path, 'start': 1, 'end': 2}]} for path, reason in
                                        [('service.py', '調整狀態處理邏輯。'), ('test_service.py', '更新輸出契約測試。'), ('README.md', '同步功能文件與範例。')]]
                answer['impact'] = ['檢查 caller 與共用處理、入口及資料依賴；不刪除歷史資料。']
                answer['additions'] = [
                    dict(path='docs/migration.md', symbol='', reason='從專案說明連到遷移指南。',
                         anchors=[dict(path='README.md', start=1, end=1)]),
                    dict(path='service.py', symbol='format_status', reason='集中處理狀態格式。',
                         anchors=[dict(path='service.py', start=1, end=2)])]
                answer['recommendations'] = ['先調整 service.py 的行為。', '更新 test_service.py 的回歸案例。', '更新 README.md。']
                answer['verification'] = ['執行測試並確認輸出與呼叫端相容。']
        if mode == 'overview':
            tools.read_source('README.md', 1, 5)
            answer['claims'].append({'text': '技術棧／API：Python', 'status': 'Verified', 'evidence': [{'path': 'README.md', 'start': 1, 'end': 5}]})
            answer['features'].append({'name': '分類圖表', 'description': '依文件記載，分類圖表呈現各分類的分布。', 'evidence': [{'path': 'README.md', 'start': 1, 'end': 5}]})
            for i in range(7):
                path = f'pipeline_{i}.py'
                tools.read_source(path, 1, 2)
                evidence = {'path': path, 'start': 1, 'end': 2}
                answer['features'][0]['evidence'].append(evidence)
                answer['features'].append({'name': f'長名稱批次資料處理與結果彙整階段 {i}', 'description': f'處理第 {i} 階段資料。', 'evidence': [evidence]})
        return answer


def main():
    with tempfile.TemporaryDirectory(prefix='repolore-ui-') as directory:
        root = Path(directory)
        repo = root / '批次查詢專案'
        repo.mkdir()
        (repo / 'service.py').write_text("def batch_status():\n    return 'ready'\n" + ''.join(f'\ndef very_long_method_name_for_batch_processing_step_{i}():\n    return {i}\n' for i in range(7)), encoding='utf-8')
        for i in range(7):
            (repo / f'pipeline_{i}.py').write_text(f'def process_{i}():\n    return {i}\n', encoding='utf-8')
        (repo / 'test_service.py').write_text('from service import batch_status\ndef test_status():\n    assert batch_status() == "ready"\n', encoding='utf-8')
        with (repo / 'service.py').open('a', encoding='utf-8') as source:
            source.write('\nfrom pipeline_0 import process_0\ndef caller():\n    return batch_status(), process_0()\n')
        (repo / 'README.md').write_text('# 批次查詢說明\n\n使用 Python 提供狀態查詢與分類圖表。\n\n文件支持圖表，實作仍需確認。\n\n' + '\n\n'.join(f'第 {i} 段：' + '長文件閱讀與來源驗證。' * 12 for i in range(215)) + '\n\n<script>window.unsafeDocument = true</script>\n\n最後一段文件。\n', encoding='utf-8')
        env = {**os.environ, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull,
               'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
               'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid'}
        for args in [('init', '-q'), ('add', '--all'), ('commit', '-qm', 'Synthetic UI fixture')]:
            subprocess.run(['git', '-c', 'core.hooksPath=' + os.devnull, '-C', str(repo), *args], env=env, check=True)
        database = root / 'index.sqlite3'
        with closing(WebProject(repo, database, UIBackend())) as project:
            project.dispatch(dict(action='consent', accepted=True))
            project.dispatch(dict(action='map'))
        unmapped = shutil.copytree(repo, root / '無地圖專案')
        workspace = Workspace(lambda: str(repo), lambda path: WebProject(
            path, root / 'unmapped.sqlite3' if path == unmapped else database, UIBackend()))
        server = create_server(8767, workspace)
        original_handler = server.RequestHandlerClass
        class FixtureHandler(original_handler):
            def do_POST(self):
                if self.path == '/__fixture/unmapped':
                    workspace.execute({'action': 'leave'})
                    self.send_json(200, workspace.open_project(unmapped))
                elif self.path == '/__fixture/pause-map':
                    map_released.clear()
                    self.send_json(200, {})
                elif self.path == '/__fixture/resume-map':
                    map_released.set()
                    self.send_json(200, {})
                elif self.path == '/__fixture/stop':
                    self.send_json(200, {'stopping': True})
                    threading.Thread(target=server.shutdown, daemon=True).start()
                else:
                    super().do_POST()
        server.RequestHandlerClass = FixtureHandler
        try:
            server.serve_forever()
        finally:
            server.server_close(); workspace.close()


if __name__ == '__main__':
    main()
