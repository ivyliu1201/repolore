# 架構與維護入口

Windows 與 Docker 的網頁入口都把分析交給獨立程序（worker）。命令列（CLI）直接呼叫同一組專案服務。產品行為見[規格](spec.md)，執行方式見[開發指南](development.md)。

## 從操作到專案服務

```text
Windows 安裝指令／桌面捷徑             Docker 開發入口
內附 Python → app.desktop             app.web
                    └───────┬─────────┘
瀏覽器 → workspace.http → workspace.coordinator
                            ├─ NativeProject → Windows worker 程序
                            └─ DockerProject → 容器 worker 程序
                                      ↕ stdin/stdout JSON（請求 ID）
                               app.web_worker ── 讀取執行緒 → workspace.readers
                                      ↓ 長操作依序執行
                               workspace.project
                     ┌────────────────┼─────────────────┐
             catalog／feature_map  cache／knowledge     agent.session
                     ↓                                   ↓
                  indexer                        Codex SDK／MCP
                     ↓                                   ↓
           repository／parsers／graph              tools → source_tools
                     └───────────── storage ─────────────┘
```

- **網頁**　HTTP 層驗證本機回送位址（loopback）的請求。協調器用工作階段 ID 隔離切換專案前後的請求與回應。
- **CLI**　`app.main` 跳過 HTTP 和 worker。問答呼叫 `WebProject.ask`，索引與地圖交給 `ProjectCatalog`。同一資料庫共用索引、地圖、對話、送出同意與排除設定。CLI 不會將執行中的網頁訊息標為中斷。
- **模型**　`AgentSession` 管理模型回合。Codex SDK 負責與模型通訊，模型透過 MCP 協定呼叫[本機唯讀工具](spec.md#5-模型可用工具)。

### 一輪讀取如何留下證據

工具每次回傳資料都留下收據，記錄讀取位置與字元數。問答由 `AgentSession.ask`、地圖由 `ProjectCatalog._read_map` 依[續讀條件](spec.md#自動續讀與手動補讀)決定是否再讀。

```mermaid
sequenceDiagram
    participant S as AgentSession
    participant C as Codex SDK
    participant T as SourceTools
    participant DB as SQLite
    S->>T: begin_turn 設定額度與可沿用的已讀範圍
    S->>C: run 送出問題或建圖指令
    loop 查詢專案
        C->>T: 呼叫工具
        T-->>C: 查詢結果與剩餘額度
    end
    C-->>S: 結構化結果
    S->>S: validate_answer 核對來源
    S->>DB: 結算本輪送出紀錄
```

## 從需求找到修改位置

同一列的省略路徑沿用前一個目錄。測試欄以 `tests/` 為起點，成品檢查從儲存庫根目錄執行。

### 入口與程序

| 需求 | 模組責任 | 測試與驗收 |
| --- | --- | --- |
| Windows 安裝與發版 | `packaging/windows/` 下的 `build.py` 建置 ZIP，`install_command.py` 產生[安裝腳本](spec.md#11-windows-x64-可攜版)。`.github/workflows/windows-release.yml` 發布成品。 | `test_windows_installer.py`、`packaging/windows/check.py`、`live/windows_release.py` |
| Windows 啟動、捷徑、選檔 | `app/desktop.py` 管理啟動選項與開瀏覽器。`app/workspace/shortcut.py` 透過 Windows Shell 建立或更新使用者桌面捷徑，並移除捷徑目標的網路來源標記。`app/folder_picker.py` 在獨立程序顯示原生選擇器。 | `test_windows_desktop.py`、最終 ZIP |
| 啟動與資料目錄 | `app/settings.py` 的 `data_dir` 解析[資料目錄](spec.md#71-入口)，`desktop.py` 在啟動時選定。`repository.py` 的 `database_path` 依目錄與正規化專案路徑定位資料庫。 | `test_settings.py`、`test_windows_desktop.py` |
| CLI | `app/main.py` 解析[指令與參數](development.md#選擇執行入口)，檢查專案送出同意。 | `test_cli.py` |
| HTTP 端點與工作排程 | `app/workspace/http.py` 管同源、安全標頭、明列靜態資產與錯誤映射。`coordinator.py` 管專案切換、工作身分、取消與單題排隊。 | `test_web.py`、`test_workspace_cancel.py`、`test_conversations.py` |
| 本機／Docker 程序傳輸 | `app/web_bridge.py` 依請求 ID 分派回應、管理 Docker 容器，依輪數預留回應時間。原生 worker 與同專案鎖由 `app/workspace/native.py` 管理，`windows_job.py` 回收子程序。 | `test_worker_pipe.py`、`test_windows_desktop.py` |
| Worker 協定與專案操作 | `app/web_worker.py` 解析 JSON 與 CLI 旗標、分派工作。`app/workspace/project.py` 組裝專案操作與工作階段，由 `load_explanations` 組合本機說明與快取。 | `test_lifecycle.py`、`test_performance.py`、`test_web.py` |
| 停止模型工作 | `web/app.js` 送出 `POST /api/stop`。[停止流程](#停止與手動續查)跨越主機、worker 與模型連線。 | `test_web.py`、`test_worker_pipe.py`、`test_models.py`、`ui/cases/chat.mjs`、`ui/cases/explanations.mjs` |

### 索引、地圖與說明

| 需求 | 模組責任 | 測試與驗收 |
| --- | --- | --- |
| 已提交來源、語言與圖譜 | `app/repository.py` 讀提交樹與檔案內容物件（blob）。`source_policy.py` 過濾路徑及敏感內容。`app/parsers/` 解析語言。`app/graph.py` 建立節點及可查證關係。 | `test_indexer.py`、`test_languages.py` |
| 排除規則 | `app/source_policy.py` 的 `ExclusionPolicy` 合併[排除規則](spec.md#33-排除規則)，以規則指紋比對快照，標記 `evidence_excluded`。`ProjectCatalog.update_exclusions` 保存規則並重建專案所有已存版本的快照。 | `test_exclusions.py` |
| 檔案與符號分層 | `app/indexer.py` 保存框架與套件訊號。`layers.py` 的 `local_layers` 依當前快照解析最近清單與匯入關係，讓清單變更也能更新未變檔案的[分層](spec.md#41-檔案與符號分層)。`feature_map.py` 按檔案內容識別碼（blob ID）合併已驗證的標記。 | `test_layers.py`、`test_agent.py`、`test_feature_map.py`、`test_cli.py`、`test_web.py`、`ui/layers.test.mjs`、`ui/cases/shell.mjs` |
| 功能地圖建立與更新 | `app/workspace/catalog.py` 的 `build_map` 選擇[建圖與補讀流程](#地圖如何發布)。`app/feature_map.py` 比對證據檔案與新入口，合併增量結果，回報缺少、過期或最新狀態。 | `test_continuation.py`、`test_feature_map.py`、`test_cli.py`、`test_web.py` |
| 索引與概述的發布、恢復 | `app/indexer.py` 管增量解析、快照與覆蓋摘要。`app/workspace/catalog.py` 對齊快照與概述。概述閱讀版本獨立於節點說明，同版更新介紹保留功能身分與來源。 | `test_index_reuse.py`、`test_updates.py`、`test_web.py` |
| 節點說明與知識重用 | `app/agent/explanations.py` 產生節點提示、規則與衍生說明，並驗證來源。`app/workspace/cache.py` 驗證依賴指紋與原子保存，`knowledge.py` 依本題選取同版摘要。 | `test_explanations.py`、`test_knowledge.py` |
| 地圖送出清單 | `web/modules/map-view.js` 讀取 `overview.sent`，用 `formatting.js` 的 `mapCoverage` 彙整功能與入口。`disclosure` 和 `selectReference` 與問答共用，補讀後由 `applyProject` 重算分層表。 | `ui/continuation.test.mjs`、`test_feature_map.py`、`ui/cases/shell.mjs`、`ui/cases/chat.mjs` |

### 模型、證據與儲存

| 需求 | 模組責任 | 測試與驗收 |
| --- | --- | --- |
| 讀檔、符號搜尋、歷史與引用 | `app/tools.py` 透過標準輸入輸出提供 [MCP 查詢](spec.md#5-模型可用工具)。`source_tools.py` 管固定版本、行號與收據，透過 `repository.py` 讀取 Git 歷史。 | `test_tools.py`、`test_history.py`、`test_runtime_policy.py` |
| 送出同意、送出紀錄與上限 | `app/settings.py` 載入 `config/agent.toml`。`app/source_tools.py` 執行[額度檢查](spec.md#35-送出量限制)，`app/agent/disclosure.py` 整理 `sent` 與資料庫列，`app/workspace/readers.py` 按檔案及動作彙總。 | `test_continuation.py`、`test_send_limit.py`、`test_storage.py`、`test_agent.py`、`test_web.py` |
| 問答脈絡 | `app/agent/history.py` 產生[問答摘要](spec.md#82-工作階段)。`session.py` 套用排除規則，透過 `chat-history.md` 傳入 JSON。`validation.py` 憑本題收據驗證引用。 | `test_chat_history.py`、`test_conversations.py`、`test_cli.py` |
| 問答、模型與登入 | `app/agent/codex_backend.py` 管 SDK 連線、錯誤提示與用量差額。`session.py` 管索引版本、修正與保存順序。`models.py` 解析[模型設定](spec.md#81-模型選擇)，`cli_runtime.py` 定位 CLI 與登入環境。 | `test_agent.py`、`test_models.py`、`test_reasoning.py`、`test_chat_history.py` |
| 模型限制與輸出品質 | `app/agent/runtime_policy.py` 強制[唯讀與工具限制](spec.md#9-唯讀與執行防線)。`schema.py` 定義格式，`validation.py` 核對版本、入口、分層、追問與[修改規劃](spec.md#62-修改規劃)。`prompt_loader.py` 只載入允許的 `app/prompts/system.md` 與 `app/prompts/tasks/` 指令。 | `test_runtime_policy.py`、`test_agent.py` |
| 儲存、進度與效能 | `app/questions.py` 共用問題驗證與訊息 ID 比對，`app/storage.py` 管 SQLite 快照／全文索引／會話／訊息，`app/agent/progress.py` 從本次動作起點累計各輪收據，`/api/conversation` 回傳訊息進度或地圖的 `map_progress` 與各端檔數，`app/agent/telemetry.py` 記錄階段耗時與實際數量。 | `test_storage.py`、`test_conversations.py`、`test_performance.py` |

### 瀏覽器操作

| 需求 | 模組責任 | 測試與驗收 |
| --- | --- | --- |
| 畫面與操作 | `web/app.js` 管跨頁狀態、焦點、Esc 與計時。[各面板](#畫面資料如何分工)依同一份快照呈現。 | `ui/frontend.spec.mjs` 與 `ui/cases/` |
| 送出與隱私畫面 | `web/app.js` 的 `runModelWork` 統一處理送出。`web/modules/consent.js` 管首次確認，`privacy-view.js` 顯示同意時間、目錄比例、紀錄與排除清單。 | `ui/cases/shell.mjs`、`ui/cases/chat.mjs` |

## 跨模組資料流

### 主機與分析程序

- 主機與每個 worker 共用一條管道，雙方用鎖保護逐行 JSON 寫入。主機以字串 `id` 配對請求與回應，忽略未知或逾時的 ID。斷線時通知所有等待者。
- worker 最多用 2 條執行緒處理 `source`、`conversation`、`disclosures`、`version`。讀取迴圈直接處理停止請求，其餘操作依序執行。對話查詢以 `queued` 回報[排隊狀態](spec.md#82-工作階段)。
- 唯讀查詢不建立專案物件，也不改寫待處理（`pending`）的訊息。Docker 主機與 worker 透過 `app/build_info.py` 比對程式指紋。
- 保留 `python -m` 的模組入口 `app.main`、`app.web`、`app.tools` 與 `app.web_worker`。

### 地圖如何發布

1. 網頁與 CLI 共用 `build_map`。`overview-web.md` 負責完整建圖，`map-update.md` 負責增量查證，`map-continue.md` 負責補讀。同版更新介紹由 `_reading_request` 組合指令。
2. `app/layers.py` 產生[定位用的檔案清單](spec.md#5-模型可用工具)與完整的執行端對照（`reading_sides`）。`_read_map` 從收據辨識漏讀端，手動補讀由 `_missing_entries` 比對入口與證據，兩者共用 `_supplement`。
3. 各輪暫緩寫入圖譜。`merge_continuation` 合併結果，`_publish` 以原子操作替換概述，失敗時還原檔案與快照。
4. 專案外的 JSON 保存概述與說明。`POST /api/explanations` 透過 `load_explanations` 重新驗證快取，補齊規則與衍生說明，再回傳待處理節點。只有 `POST /api/explain` 可請模型產生節點說明，兩個端點均不改寫圖譜。

### 送出與結算

1. 網頁的 `POST /api/consent` 與 CLI 的 `--accept-sending` 將同意寫入 `project_settings`。`AgentSession.ask` 與 `build_map` 在模型呼叫前檢查，未同意即拋出 `SendingNotConfirmed`。
2. `turn` 收據設定本輪上限。`--reserve-sides` 讓獨立工具程序依快照重建執行端對照。`_evidence_lock` 將各端額度檢查、餘額計算與逐行 JSON 收據寫入鎖在同一段操作內。
3. `_ask_round` 在 `finally` 將收據寫入 `disclosures`。`merge_sent` 合併成功輪次的[送出紀錄](spec.md#34-送出紀錄)。清除紀錄使用獨立端點 `POST /api/disclosures/clear`。
4. `CodexBackend` 用 `TurnResult.usage.total` 的差額計算單次用量，錯誤只記類別。`AgentSession` 將實際推理程度與用量寫入 `timings`，修正用量併入該輪。

### 停止與手動續查

- 停止請求通過來源與工作階段檢查後，`Workspace` 與 `WorkerProcess` 略過操作鎖，經管道呼叫 `WebProject.stop_model()`。`AgentSession.stop()` 通知 `CodexBackend` 關閉 SDK 連線，保留 worker。`ModelStopped` 阻止當輪發布。
- `POST /api/ask/continue` 經 `ask_continue` 進入 `WebProject.continue_answer`。`continuation_prompt` 用 `chat-continue.md` 組合已讀範圍。`begin_continuation`、`finish_continuation`、`fail_continuation` 管理[原訊息狀態](spec.md#82-工作階段)。

### 畫面資料如何分工

以下模組位於 `web/modules/`。[畫面規格](spec.md#72-網頁功能需求)定義呈現與操作。

- `project.js` 套用快照、處理搜尋與診斷。`layers.js` 決定欄位及測試連結，`map-view.js` 與 `structure-panel.js` 共用變動路徑。
- `graph-data.js` 定位符號與計算影響範圍。`flow-graph.js` 篩選直接關係並計算呼叫深度，`detail-panel.js` 重繪選取卡與流程圖。
- `api.js` 在同一工作階段與版本內合併相同來源請求。失敗不快取，切換專案時清除。`source.js` 顯示來源，`GET /api/source` 加 `history=1` 取得最近修改。
- 說明以 `generated_commit` 保留生成版本，引用指向重新查證的版本。
- `chat.js` 管理提問脈絡、草稿與進度。`formatting.js` 組合重點、引用、規劃卡與依據。`models.js` 從 `/api/models` 讀取 `effective_reasoning_effort`。
