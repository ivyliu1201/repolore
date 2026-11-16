# 架構與維護入口

- 正式行為：[spec.md §15](../spec.md#15-架構整理模型與對話延續)。既有圖譜及問答規格沿用 §14；全量準備、兩個說明工作階段與驗收以 §16 為準。
- 產品保持單一協調 worker、原生前端與 SQLite；說明準備依規格 §16 最多兩個獨立模型工作階段；沒有新增依賴、背景佇列或長期記憶框架。

## 責任

| 位置 | 責任 |
| --- | --- |
| `app/main.py`、`app/web.py`、`app/tools.py` | CLI、loopback HTTP、六個 MCP 查詢入口。HTTP 保留同源檢查；問答序列執行，允許一個前景問題在已開始的最多兩個說明回合結束後優先執行；來源獨立唯讀。返回／更換獨立停止工作，短狀態鎖與 session_id 隔離過期請求及回應。 |
| `app/web_bridge.py` | 原生選檔、每個正規化路徑的獨立資料 volume、Docker 傳輸及停止；停止不等待模型回合、不刪除 volume；來源為獨立唯讀掛載。 |
| `app/web_worker.py` | 概述／說明快取、prepare 能力協商、來源與依賴指紋重驗、模型及對話協調；來源與索引保持 commit 一致。 |
| `app/agent/preparation.py` | 最多兩個隔離說明 session，無對話回呼；每組重新建立脈絡，逐組交回協調層保存。 |
| `app/agent/session.py` | 索引版本、模型呼叫、來源驗證與結果保存的順序。 |
| `app/agent/explanations.py` | 有界來源群組、單節點／舊批次／精簡準備 Prompt、來源索引還原、受控結構說明及已驗證成員的檔案責任彙整；逐節點驗證，不負責 HTTP 或快取寫入。 |
| `app/agent/telemetry.py` | 本機 JSONL monotonic 階段耗時、數量及模型資訊；不保存 secret、完整原始碼或臆測 token。 |
| `app/agent/codex_backend.py` | SDK start／resume、模型切換、180 秒逾時與關閉；模型回合前通知會話 ID／實際模型。 |
| `app/agent/runtime_policy.py` | 唯讀、拒絕升權、外部指令停用、六工具範圍及啟動回應檢查。 |
| `app/agent/schema.py`、`validation.py` | 原回答與批次外層契約、commit、引用範圍、候選符號及敏感內容驗證；批次內每個 answer 沿用原驗證。驗證後依索引 metadata 產生 reading，分開程式靜態來源、文件、推論與待確認；不推定排除檔案的功能影響。 |
| `app/agent/models.py`、`app/settings.py` | SDK 可見模型分頁清單；產品設定讀取。 |
| `app/indexer.py` | 首次／增量索引協調、快照與覆蓋摘要。 |
| `app/repository.py`、`source_policy.py` | Git 已提交物件、資料路徑；檔案排除與敏感內容。 |
| `app/parsers/` | Python、Java／Spring、JavaScript／TypeScript、Vue；共用 Tree-sitter 載入延遲至解析時。 |
| `app/graph.py`、`storage.py` | 節點／靜態關係；SQLite 快照、搜尋及對話持久化。 |
| `prompts/` | 模型文字指令，僅由已知產品名稱載入，目標專案不能提供替代 Prompt。 |
| `web/app.js` | 唯一整合狀態、區域組裝、跨區操作與事件；沒有循環模組引用。 |
| `web/modules/` | api、dom、formatting、project、graph、details、source、chat、models，經明確參數／回呼協作。 |
| `tests/support/`、`tests/live/`、`tests/ui/` | 受控替身、明確產生模型用量的驗收、可見單 worker UI 旅程。 |

## 設定及會話

- 模型位置為 [config/agent.toml](../config/agent.toml)。優先序與動態選擇規則集中於規格 §15.2；不自動讀取 `.env`。
- Docker bridge 僅傳入已解析的 `PUA_MODEL`，不傳 SDK 原始設定、憑證或任意環境欄位。
- SQLite 保留 `snapshots`、`latest`、`search`；新增 `conversations` 與 `messages`。每個 root 以唯一索引限制一個目前會話，舊會話保留。
- 問題先落庫，再呼叫模型；thread ID 在安全檢查通過後、模型執行前落庫；答案經來源驗證後才標記完成。
- 新 worker 將遺留 pending 訊息標為 interrupted。首次追問才以保存的 thread ID 恢復，並重建當前 cwd、MCP 路徑及證據紀錄；失敗不改成新 thread。
- 開始新對話會重設 SDK thread、暫存 cwd 及來源讀取紀錄；舊對話的讀取紀錄不能驗證新對話的回答，索引與歷史訊息仍保留。
- 前端恢復產品訊息，不自行讀 SDK 歷史檔或認證資料；SDK 自行維護其既有會話環境。
- `Workspace` 保存當前操作與唯一等待問題的暫態身分；`GET /api/conversation` 以 `read_conversation` 獨立唯讀 SQLite transaction 取得一致歷史，不經模型鎖／stdin，也不建立 Agent。Docker 存活時走 exec，死亡時只掛產品資料 volume 唯讀，回報中斷；不掛登入或目標來源。訊息 ID 防重及最終答案仍以 SQLite 為準。
- `project.conversation_readonly=true` 協商獨立對話讀取；舊映像未宣告時沿用原同步 conversation 入口，不向它傳送不支援的 CLI 旗標。舊 worker 忙碌時不宣稱可接回。
- `chat.js` 以有限頻率接回存活工作，終態停止同步；`app.js` 只在 sessionStorage 保存同路徑／commit 的必要閱讀定位與草稿，答案與原始碼不進瀏覽器儲存。
- R13 導覽先終止原 worker，再開選檔；取消或無效選取以新 worker 恢復原專案。前端 api 中止待回請求，批次遇取消立即退出；整合層只允許目前工作更新忙碌狀態，chat 不渲染過期結果。
- project 提供暫存 `session_id`；新前端在請求附 `X-PUA-Session`，不匹配回 409／cancelled，不派送舊批次或套用舊 project。未帶標頭的既有呼叫者維持相容；session_id 只管理工作生命週期，不作認證。

## Prompt 決策

- 規則只在 `prompts/system.md` 維護；tasks 檔只保留當次目的及動態欄位。先逐字外移驗證，再按用途整理成表格與列點。
- 保留查證順序、證據分類、不同模式格式、候選符號、建議新增、刪除影響、短答例外、完整功能目錄、敏感內容與新 commit 重驗規則。
- 模型 MCP 的 `read_source` 可選 `numbered=true`，在原始 `text` 外附 `numbered_text` 供精確引用；沿用同一受控讀取與實際截斷範圍，保留空行。預設回傳、準備資料及 UI 原文不變；不擴大允許檔案、行數或證據紀錄。
- 本機 SDK `ThreadStartParams`／`ThreadResumeParams` 提供 base 與 developer 欄位；官方區分替換內建基礎指令與追加指令：[官方設定範例](https://learn.chatgpt.com/docs/config-file/config-sample)。
- 本產品以 `baseInstructions` 單次注入系統規則，明確傳空 `developerInstructions`，避免同一全文再次注入。這是依上述欄位與文件作出的實作選擇；受控測試檢查實際傳參，真實模型效果仍須獨立驗收。
- 唯讀及工具限制由程式與 Docker 實施，不能以 Prompt 或事後拒收事件代替；原生 CLI 不宣稱具備 Docker 掛載隔離。
- `instructionSources` 是 SDK 回報的指令檔來源，並非目標來源引用；只要有產品外指令就停止。此次原生 Windows 報出全域 `AGENTS.md`，保留拒絕；Docker 登入環境沒有該來源並已通過真實驗收。欄位依據見 [官方 App Server](https://learn.chatgpt.com/docs/app-server)，全域載入流程見 [官方 Codex 原始碼](https://github.com/openai/codex/blob/553c764e8b99fa519e9c6eb9b657875ef0f5e1c1/codex-rs/codex-home/src/instructions/mod.rs)。

## 驗證與限制

- 完成結果及環境限制見 [驗證紀錄](verification.md) 與 [前端串接紀錄](frontend-integration.md)；本輪體驗調整已完成，任務檔依使用者要求移除。
- 本次未初始化 Git、commit、push、發布、變更依賴或 Windows 安全政策；登入與產品資料 volume 保留。

## 全量準備與操作協調

- 行為與門檻以 [spec.md §16](../spec.md#16-全量準備效能與操作可用性2026-11-15) 為準；測量結果不等於效能保證。
- `project.preparation_version=1` 協商 `POST /api/prepare`：先集中取有效快取，後續每次有界回合最多兩個隔離說明 session。`preparation_priority=true` 時接受可選 `priority_node`，驗證同 commit 節點後先安排目前選取／彙整前置成員；前景問題仍由 Workspace 優先。舊 worker 按 `explanation_batch_size` 走原單節點或 1～5 節點 API。
- 準備工作依有界來源共讀與輸出預算選擇節點；內部以整數映射節點／來源，方法欄位還原固定標題，再經既有驗證。對外回答 schema 不變，沒有擴大六工具權限。
- 可直接確認的目錄成員、空檔及限定設定以 rules 標示；檔案只在必要成員均驗證後由其責任與流程彙整（derived），不以未完成成員湊完整答案，兩者 model 為空。其餘仍由所選模型生成。
- 快取原子替換，保存原生成模型／推理選擇、prompt／parser／分析版本及來源 blob、節點位置與依賴。新 commit 對相容結果重新讀證據及驗證後才保存；無法證明有效者重算。舊格式同 commit 保持可讀。
- 核心 Feature 每組最多四項，與低優先方法分回合；目前選取及所需成員仍優先，無核心功能待處理時維持原有界來源群組。各次 HTTP 回合返回後讓前景問題優先；不將分批完成誤算全量完成。
- `project.explanation_refresh=true` 才提供單項 `explain.refresh`。worker 僅接受目前 HEAD 的單節點，重新生成與來源驗證後原子替換；更新失敗不移除原快取。前端將更新視為前景工作，等已開始準備回合完成，不與說明並行。
- UI 分開準備、前景問題與來源狀態，前景最多一個等待問題；Workspace 條件鎖保證當前準備回合後先問答。來源由同容器內不載入 SDK 的受控 SourceTools 入口讀固定 commit；不啟動另一個 Agent。
- 部分解析依 parser 版本保留有效索引與錯誤，明確 retry_parser 可重解析。prepared、failed、pending 狀態不混為完成；關頁不承諾繼續發送下一批。

## 產品閱讀與來源配對

- 行為以 [spec.md §17](../spec.md#17-產品閱讀理解缺口與就近查證) 為準，既有 ANSWER_SCHEMA／SQLite schema 不變。
- `graph.js` 對完整圖資料建立目前功能的顯示集合；快速定位只讀同版本名稱／路徑並展開命中群組。`formatting.js` 將影響操作綁至指定答案，`app.js` 保存原答案／圖定位，`graph.js` 只對可靠候選標示既有節點；不回寫關係。來源依原答案 commit 讀取，歷史版本不疊到目前圖。
- `session.answer_result` 對已驗證回答附加 `reading`；隨既有說明／對話保存。舊資料沒有標記時保持可讀、明示來源類型待重新驗證，不自動提升證據。
- `explanations.expand_preparation` 將內部逐主張來源索引還原，沿用原來源驗證；舊精簡格式仍接受。分析版本為 `source-groups-6-reading`，不能把舊回答假裝成新配對格式。
- `graph.js` 以明確流程主張建立閱讀層與實作定位，不新增圖譜節點／邊。`formatting.js` 顯示結論旁引用，由既有 `api/source` 取固定 commit 的短摘錄；`source.js` 負責完整來源與返回焦點。
