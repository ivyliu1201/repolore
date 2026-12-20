# 架構與維護入口

RepoLore 有兩個網頁入口。Windows 發行版使用內附 Python 與原生 worker；Docker 開發版由主機提供網頁、容器負責分析。兩者與 CLI 共用固定 commit 的索引及受控來源查詢。產品行為與驗收條件見[產品規格](spec.md)，實測環境與結果見[驗證紀錄](verification.md)。

## 一個問題如何得到答案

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

HTTP 層驗證 loopback 來源並轉換請求。協調器依專案工作階段安排順序，專案物件決定使用主對話或隔離說明工作階段。Agent 鎖定 commit，選取索引與必要原文，驗證來源後才保存答案與引用。

CLI 的 `app.main` 不經 HTTP 與 worker，問答直接呼叫 `WebProject.ask`，索引與地圖使用 `ProjectCatalog`。未指定 `--database` 時與 Windows 原生網頁版用同一個 `database_path`，共用索引、地圖、對話、送出同意與排除規則。CLI 不會把執行中的網頁訊息標為中斷。

### 一次模型工作的讀取回合

建立功能地圖與問答共用下列讀取流程，額度分別由 `map_source_chars` 與 `request_source_chars` 決定。

```mermaid
sequenceDiagram
    participant UI as 瀏覽器
    participant P as WebProject／ProjectCatalog
    participant S as AgentSession
    participant C as Codex（SDK）
    participant T as MCP tools → SourceTools
    participant DB as storage（訊息與送出紀錄）

    UI->>P: 建立地圖／提問
    opt 新題或原位重試
        P->>DB: 保存問題為 pending
        S->>DB: 讀取本題之前已完成的訊息
        S->>S: 組合節點脈絡、先前問答摘要、地圖知識與問題
    end
    Note over P,S: 問答由 AgentSession.ask、地圖由 ProjectCatalog._read_map 決定是否續讀
    loop 每輪，最多 auto_rounds 輪
        P->>S: ask(mode, prompt)
        S->>T: begin_turn(limit, carried)
        S->>C: run(prompt)
        C->>T: search_symbols／read_source…
        T-->>C: 帶行號片段＋remaining_chars
        Note over T: 超過額度 → SendLimitReached，記一筆 limit
        C-->>S: 結構化回答（含 unread）
        S->>S: validate_answer（引用須為本輪或 carried 讀過）
        S->>DB: 保存本輪收據
        S-->>P: 本輪回答
        opt 到上限且仍有 unread，或地圖漏讀一側
            P->>P: 組續讀 prompt（問答帶 carried 已讀範圍）
        end
    end
    P->>P: 合併各輪（merge_sent／merge_continuation）
    P-->>UI: 原位更新地圖或同一則回答
```

## 從需求找到修改位置

| 要修改的行為 | 實作責任 | 對應驗證 |
| --- | --- | --- |
| 啟動與資料相容 | `app/settings.py` 統一讀取新舊環境變數。`app/desktop.py` 和 `app/main.py` 啟動時呼叫 `prepare_data_dir`，將選定目錄交給 `app/repository.py` 的 `database_path`。桌面版切換專案時沿用同一目錄。Node 驗收工具在 `tests/ui/runtime.mjs` 使用相同的變數優先序。 | `tests/test_settings.py`、`tests/test_windows_desktop.py` |
| Windows 啟動、捷徑、選檔 | `app/desktop.py` 管理啟動選項與開瀏覽器；`app/workspace/shortcut.py` 透過 Windows Shell 建立或更新使用者桌面捷徑；`app/folder_picker.py` 在獨立程序顯示原生選擇器。 | `tests/test_windows_desktop.py`、最終 ZIP |
| Windows 安裝與發版 | `packaging/windows/build.py` 建置可攜 ZIP，`install_command.py` 將資產網址與雜湊寫入安裝腳本。`install.ps1` 負責檢查 Codex CLI、下載、校驗、安裝與啟動。`.github/workflows/windows-release.yml` 發布腳本與 ZIP，在 Release 說明提供一行安裝指令。 | `tests/test_windows_installer.py`、`packaging/windows/check.py`、`tests/live/windows_release.py` |
| HTTP 端點與工作排程 | `app/workspace/http.py` 管同源、安全標頭、明列靜態資產與錯誤映射；`coordinator.py` 管專案切換、工作身分、取消與單題排隊。 | `tests/test_web.py`、`tests/test_workspace_cancel.py`、`tests/test_conversations.py` |
| 停止模型工作 | `web/app.js` 顯示停止按鈕，`app/workspace/coordinator.py` 與 `app/web_worker.py` 將請求交給 `app/agent/session.py`、`app/agent/codex_backend.py`。處理順序見下方「停止模型回合」。 | `tests/test_web.py`、`tests/test_worker_pipe.py`、`tests/test_models.py`、`tests/ui/cases/chat.mjs`、`tests/ui/cases/explanations.mjs` |
| 本機／Docker 程序傳輸 | `app/web_bridge.py` 依請求 ID 分派回應、管理 Docker 容器。原生 worker 與同專案鎖由 `app/workspace/native.py` 管理，`windows_job.py` 回收子程序。 | `tests/test_worker_pipe.py`、`tests/test_windows_desktop.py` |
| Worker 協定與專案操作 | `app/web_worker.py` 解析 JSON 與 CLI 旗標、分派工作。`app/workspace/project.py` 組裝專案操作與工作階段，由 `load_explanations` 組合本機說明與快取。 | `tests/test_lifecycle.py`、`tests/test_performance.py`、`tests/test_web.py` |
| CLI | `app/main.py` 解析 `index`、`map`、`ask`、`chat`、`status` 與 `--accept-sending`、`--rebuild`、`--database`，送出類指令先檢查專案已同意送出。 | `tests/test_cli.py` |
| 檔案與符號分層 | `app/indexer.py` 讀取 Git blob 時用 `app/layers.py` 辨識框架訊號與套件清單的執行端，快照按檔案保存結果。增量索引沿用未變的 blob。`local_layers` 依當前快照找最近的清單，再以 `IMPORTS` 補足未知歸屬，因此只改清單也能更新未變檔的執行端與分層。`app/agent/validation.py` 核對本輪讀取及唯一的函式或方法，`app/feature_map.py` 依 blob 合併檔案與符號標記。`app/layers.py` 依 [分層優先序](spec.md#41-檔案與符號分層) 解析責任及執行端。`app/workspace/catalog.py` 提供入口線索、進度、`layers` 與 `symbol_layers`。`web/modules/layers.js` 決定動態欄位與涵蓋範圍，依 `IMPORTS` 的匯入符號把測試連到使用該符號的功能（default 或整檔匯入才以檔案連結）。 | `tests/test_layers.py`、`tests/test_agent.py`、`tests/test_feature_map.py`、`tests/test_cli.py`、`tests/test_web.py`、`tests/ui/layers.test.mjs`、`tests/ui/cases/shell.mjs` |
| 功能地圖建立與更新 | `app/workspace/catalog.py` 的 `build_map` 決定本次是完整建立（`app/prompts/tasks/overview-web.md`）、只查證受影響功能與新入口（`map-update.md`）、同版更新說明文字或補讀（`map-continue.md`）。建立、重建及兩種補讀附加 `app/layers.py` 的 `reading_outline`，並由 `reading_sides` 提供未截斷的執行端對照。`_read_map` 依實際收據判斷漏讀的執行端，完整建立與重建可自動補讀。手動 `POST /api/map` 帶 `continue: true` 時，`_missing_entries` 對照本機 `entry_paths` 與功能證據的檔案及符號分層。兩種補讀共用 `_supplement`，手動補讀將缺端入口排在未讀清單與 `reading_hints` 前。各輪暫緩寫入圖譜，`merge_continuation` 合併功能證據與分層、替換限制，`_publish` 發布失敗時回復原檔及快照。`app/feature_map.py` 依 evidence 檔案 blob 判斷「實作有變動」的功能，找出沒有歸屬的新 API 入口，合併增量結果並回報 `missing`／`outdated`／`current`。 | `tests/test_continuation.py`、`tests/test_feature_map.py`、`tests/test_cli.py`、`tests/test_web.py` |
| 地圖送出清單 | `app/agent/session.py` 整理本輪 `sent`，`app/feature_map.py` 合併更新，`app/workspace/catalog.py` 在只換 commit 時提供空清單並隨概述發布。`web/modules/map-view.js` 以 `formatting.js` 的 `mapCoverage` 彙整功能列與入口檔，將缺端補讀與索引更新集中在分析範圍。讀取 `overview.sent`，依 `map_source_chars` 計算用量，與問答共用 `formatting.js` 的 `disclosure()` 及 `web/app.js` 的 `selectReference`。`disclosure()` 呼叫 `sentList()` 建立清單，並依 `sent.limit_reached` 顯示 `unread` 的路徑與原因，補讀成功後由 `applyProject` 重算分層表。 | `tests/ui/continuation.test.mjs`、`tests/test_feature_map.py`、`tests/ui/cases/shell.mjs`、`tests/ui/cases/chat.mjs` |
| 索引與概述的發布、恢復 | `app/workspace/catalog.py` 對齊快照與概述，發布時原子替換概述；失敗恢復前一有效版本。概述閱讀版本獨立於節點說明，同 commit 更新介紹保留功能身分與來源，不使既有節點說明失效。`app/indexer.py` 負責增量解析、快照與覆蓋摘要。 | `tests/test_index_reuse.py`、`tests/test_updates.py`、`tests/test_web.py` |
| 排除規則 | `app/source_policy.py` 的 `ExclusionPolicy` 合併不可關閉的預設排除與專案自訂規則（[規格 §3.3](spec.md#33-排除規則)），以規則指紋比對快照，並把依據落在被排除檔案的功能、說明與答案標為 `evidence_excluded`。`ProjectCatalog.update_exclusions` 保存規則後重建該專案所有已存 commit 的快照。 | `tests/test_exclusions.py` |
| 送出同意、送出紀錄與上限 | `app/storage.py` 的 `project_settings` 保存同意與排除，`disclosures` 保存位置與字元數。`app/settings.py` 從 `app/config/agent.toml` 讀取 `request_source_chars`、`map_source_chars` 與 `auto_rounds`，由 `/api/project` 回傳。`app/web_bridge.py` 依自動輪數預留 worker 回應時間。`runtime_policy.py` 以 `--reserve-sides` 通知獨立 MCP 程序依固定快照重建執行端對照。`app/source_tools.py` 在同一把 `_evidence_lock` 內依本輪 JSONL 收據檢查各端保留、計算 `remaining_chars` 並寫入收據，僅總額超限記錄 `limit`。`app/agent/disclosure.py` 整理 `sent` 與資料庫列，`app/workspace/readers.py` 彙總檔案及動作紀錄。`app/agent/validation.py` 以本輪來源核對 `entry`，過濾 `followups`，並將本題 `carried` 與本輪新讀範圍一起驗證，剔除已讀路徑。`AgentSession.ask` 依收據與 `unread` 決定是否自動續讀，與手動續查共用 `continuation_prompt`。`_ask_round` 各自結算送出紀錄，`merge_sent` 累計成功各輪的項目、字元數、輪次與 SDK 用量，`web/modules/formatting.js` 顯示 `sent.tokens`。 | `tests/test_continuation.py`、`tests/test_send_limit.py`、`tests/test_storage.py`、`tests/test_agent.py`、`tests/test_web.py` |
| 已提交來源、語言與圖譜 | `app/repository.py` 讀提交樹與 blob；`source_policy.py` 過濾路徑及敏感內容；`app/parsers/` 解析語言；`app/graph.py` 建立節點及可查證關係。 | `tests/test_indexer.py`、`tests/test_languages.py` |
| 讀檔、符號搜尋、歷史與引用 | `app/source_tools.py` 管理固定版本、行號範圍及證據紀錄，透過 `app/repository.py` 讀取 `blame` 與 `commit_info` 所需的 Git 歷史。`app/tools.py` 將八項查詢包成 stdio MCP。`app/workspace/readers.py` 獨立讀取來源與 SQLite 對話。 | `tests/test_tools.py`、`tests/test_history.py`、`tests/test_runtime_policy.py` |
| 問答脈絡 | `app/agent/history.py` 篩選完成訊息，截取問題、摘要與引用位置。`session.py` 依排除設定篩選來源，將摘要作為 JSON 資料交給 `chat-history.md`。`validation.py` 依本題收據驗證引用。 | `tests/test_chat_history.py`、`tests/test_conversations.py`、`tests/test_cli.py` |
| 問答、模型與登入 | `app/agent/session.py` 管索引版本、模型回合、修正與保存順序。`codex_backend.py` 管 SDK 程序與 thread，依例外型別及回合錯誤代碼選擇提示，錯誤僅記類別。依 `TurnResult.usage.total` 在同一 thread 的差額取得單次用量，`session.py` 將實際推理程度及用量寫入 timings，修正回合併入該輪 `sent`。`models.py` 解析模型支援程度與設定，`/api/models` 提供 `effective_reasoning_effort` 給 `web/modules/models.js` 顯示預設值。`cli_runtime.py` 定位本機 CLI 與可用登入環境。 | `tests/test_agent.py`、`tests/test_models.py`、`tests/test_reasoning.py`、`tests/test_chat_history.py` |
| 模型限制與輸出品質 | `app/agent/runtime_policy.py` 強制唯讀與工具範圍；`schema.py` 定義格式；`validation.py` 驗證 commit、來源、既有候選與建議新增項目的接入位置，合併回報修改規劃錯誤。`app/prompts/system.md` 管共用指令，`app/prompts/tasks/` 管各任務；`prompt_loader.py` 只載入產品允許的名稱。 | `tests/test_runtime_policy.py`、`tests/test_agent.py` |
| 節點說明與知識重用 | `app/agent/explanations.py` 產生節點提示、規則與衍生說明，並驗證來源。`app/workspace/cache.py` 驗證依賴指紋與原子保存，`knowledge.py` 依本題選取同版摘要。 | `tests/test_explanations.py`、`tests/test_knowledge.py` |
| 儲存、進度與效能 | `app/questions.py` 共用問題驗證與訊息 ID 比對，`app/storage.py` 管 SQLite 快照／FTS／會話／訊息，`app/agent/progress.py` 從本次動作起點累計各輪收據，`/api/conversation` 回傳訊息進度或地圖的 `map_progress` 與各端檔數，`telemetry.py` 記錄階段耗時與實際數量。 | `tests/test_storage.py`、`tests/test_conversations.py`、`tests/test_performance.py` |
| 畫面與操作 | `web/app.js` 管跨頁狀態、焦點、Esc 與狀態列計時。`web/modules/project.js` 套用快照、列出分析狀態與檔案診斷、處理搜尋，`layers.js` 依符號、檔案分層與 API 依據投影地圖，`map-view.js` 和 `structure-panel.js` 共用變動路徑，結構樹只在篩選變動時自動展開。`flow-graph.js` 篩選直接關係、計算呼叫深度與分段排列，`detail-panel.js` 依選取重繪流程圖並更新選取卡，獨立節點保留上下游圖，功能直接顯示地圖描述，選取的節點與獨立節點共用說明快取與 `source.js`。`chat.js` 處理明確指定的提問脈絡、草稿及等待進度，`graph-data.js` 依版本定位符號與投影影響範圍，`formatting.js` 組合編號重點、引用、規劃卡與本題依據。`app/agent/validation.py` 的 `reading_context` 提供主張分類，專案缺口欄位僅保留相容格式。 | `tests/ui/frontend.spec.mjs` 與 `tests/ui/cases/` |
| 送出與隱私畫面 | `web/app.js` 的 `runModelWork` 統一處理地圖、說明與 `chat.js` 的送出。首次送出由 `consent.js` 顯示專案的兩種上限，確認成功後才執行原操作。`privacy-view.js` 組合 `sending_confirmed_at`、目錄比例、送出紀錄與完整排除清單。 | `tests/ui/cases/shell.mjs`、`tests/ui/cases/chat.mjs` |

## 邊界與資料擁有者

- **程序與權限。** Windows 以內附 Python 執行 worker，產品外部的資料目錄保存快取與對話。Docker 以非 root 使用者執行、唯讀掛載來源，資料與登入分別置於 volume。兩者共用 SDK 限制與八個 MCP 工具。每次建立 thread 都驗證唯讀、拒絕升權、指令來源及工具，不符即停止。技術條件見規格 §5、§9。
- **登入與設定。** 個人 Codex 有全域指令時，由使用者在產品專用環境完成官方登入。SDK 自行管理憑證與 thread；產品設定由 `app/settings.py` 載入 `app/config/agent.toml`。產品外資料不能替代系統 Prompt、提供任意工具或切換來源版本。
- **請求與回應。** 原生與 Docker 主機各以單一管道連接專案 worker，雙方以鎖保護逐行 JSON 寫入。主機為每個請求產生字串 `id`，讀取執行緒依同名欄位將回應交給等待者，忽略未知或已逾時的 ID。管道中斷立即通知所有等待者。
- **排程。** Worker 以最多兩條執行緒處理 `source`、`conversation`、`disclosures` 與 `version`，停止請求由讀取迴圈直接處理，其餘操作依序執行。對話查詢以 `queued` 回報等待狀態。排隊條件、逾時與忙碌行為見[規格 §8.2](spec.md#82-工作階段)。
- **停止模型回合。** `POST /api/stop` 通過來源與專案工作階段檢查後，`Workspace` 與 `WorkerProcess` 略過操作鎖，經原生或 Docker 共用管道呼叫 `WebProject.stop_model()`。`AgentSession.stop()` 通知 `CodexBackend` 關閉 SDK 連線，保留 worker。`ModelStopped` 阻止當輪結果發布，自動續讀失敗或停止則保留上一輪並在 `sent.incomplete_round` 標示輪次。`AgentSession._ask_round` 的 `finally` 保存送出紀錄，首輪問答失敗時沿用 `finish_message` 的失敗狀態與原訊息 ID。手動續查由 `fail_continuation` 還原完成狀態並記錄錯誤。行為見規格 §8.2。
- **對話與說明。** `WebProject` 從 SQLite 讀取目前對話，每次提問由 `CodexBackend` 建立新 thread。同題自動續讀及修正沿用該 thread。概述與節點說明在隔離環境執行，開始新對話重置模型工作階段與證據紀錄，保留索引和歷史。
- **手動續查。** `/api/ask/continue` 經 `ask_continue` 進入 `WebProject.continue_answer`，以最新訊息的同版送出紀錄組成 `chat-continue.md` 的已讀範圍。`begin_continuation` 保留原回答，在新 thread 續查，驗證成功才由 `finish_continuation` 替換同一則回答。
- **唯讀查詢與切換專案。** 唯讀查詢不建立專案物件，也不改寫 pending 訊息。專案切換以 session ID 隔離過期請求與回應。
- **送出關口。** `AgentSession.ask` 與 `build_map` 在呼叫模型前檢查專案已同意送出，未同意即拋出 `SendingNotConfirmed`，本機索引與瀏覽不受影響。網頁經 `POST /api/consent` 保存同意，CLI 用 `--accept-sending`。每次模型請求開始時寫入一筆 `turn` 收據設定上限；結束時不論成功或失敗，都把該次收據寫入 `disclosures`。清除紀錄走獨立的 `POST /api/disclosures/clear`。
- **索引與快取。** 「建立功能地圖」、「N 個功能有變動 · 更新」、「重新建立」與 CLI `map` 共用 `build_map`，載入專案與建立索引都不呼叫模型。載入專案時，`POST /api/explanations` 只讀已索引版本，依序重新驗證可沿用的說明、補規則與衍生說明，再回傳快取與待處理節點。使用者按「產生說明」或更新時，`POST /api/explain` 才可呼叫模型。兩者都不改寫圖譜。SQLite 保存結構與歷史，專案外的 JSON 保存相容概述與說明。已驗證知識可作為新題定位起點，不能充當新題已讀來源。原生版以正規化專案路徑隔離資料庫；同專案同時只允許一個原生 worker 持鎖。
- **呈現與資料。** 前端在目前工作階段與固定 commit 內合併相同來源請求；失敗不進快取、切專案清除。UI 儲存閱讀定位與草稿。節點的最近修改由 `GET /api/source` 加上 `history=1` 取得固定片段的 Git blame，沿用來源排除與遮蔽。跨版本重新查證的說明以 `generated_commit` 保留生成版本，引用仍指向重新查證的版本。圖譜投影、關係分組與影響標示只改變顯示，不回寫節點或邊。
- **模組入口。** 保留 `python -m app.main`、`python -m app.web`、`python -m app.tools` 與 `python -m app.web_worker`。Docker 啟動時由主機與 worker 共用 `app/build_info.py` 計算原始碼指紋，通過比對才建立專案。

公開行為、欄位、時間門檻與驗收集中於[產品規格](spec.md)。本機開發、驗收命令與實測限制見[開發指南](development.md)及[驗證紀錄](verification.md)。
