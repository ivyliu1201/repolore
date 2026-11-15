# 驗證紀錄

## 2026-11-14 分析中返回與更換

- 使用者要求修正「再跑時不能返回／更換」，並明確要求繼續；沿用既有本機套用授權，由主 Agent 完成。行為以 [spec.md R13／R17](../spec.md#144-驗收情境) 為準。
- 原因：前端把導覽按鈕列入 busy 禁用清單，後端以分析鎖拒絕 leave／select。修正為獨立導覽、停止舊 worker、取消待回請求與剩餘批次；工作階段檢查及前端操作序號隔離遲到回應。取消或無效選取恢復原專案，停止失敗可重試。

| 驗證 | 實際結果 |
| --- | --- |
| 有效 Red | `test_leave_stops_active_worker_without_waiting_for_the_model` 在舊程式因「目前操作尚未完成」失敗。修正後並行返回、同／不同專案切換、取消／無效選取、選檔期間互斥及 HTTP 409 均通過。 |
| Python 完整回歸 | **123 passed，135.76 秒**；之後停止失敗恢復及 HTTP 錯誤處理補驗 **21 passed**，[JUnit](../artifacts/cancellation-pytest.xml)。新增不同專案情境後取消測試 **8 passed**，[最後 JUnit](../artifacts/cancellation-final-pytest.xml)。未把最後新增案例宣稱已重跑整組。 |
| UI 完整及補驗 | [整組](../artifacts/frontend/cancel-full/playwright.json) **36 passed／2 failed，6.6 分鐘**：一項測試 worker 未開始案例即異常退出（3221226505），另一項舊測試仍要求停用返回。依新 R13 改為導覽啟用、重新分析停用，保留切頁／通知斷言；[最後 9 項](../artifacts/frontend/cancel-final/playwright.json)全部通過，包含兩項失敗及索引／說明／問答期間返回與更換。全部 38 個情境均有通過證據。 |
| 遲到回應 | UI 刻意延遲舊請求，驗證不顯示舊 project、不續送舊批次、不解除新請求 busy；後端真實並行 HTTP 舊請求回 409／cancelled，沒有舊 project 欄位。 |
| 真實 Docker 停止 | [tests/live/cancellation.py](../tests/live/cancellation.py) 使用隔離來源與受控快取，暫停該容器主程序模擬不返回的工作，再走正式 Workspace／bridge 返回：**3.517 秒**停止，原請求取消；重開概述與說明完全一致、來源不變、模型呼叫 **0**。[最後輸出](../artifacts/cancellation-docker-final.log)。這是容器取消驗證，不冒稱真實模型耗時。 |
| 語法 | 修改 JS 的 `node --check`、Python compileall／py_compile 通過。 |
| 本機套用 | 8766 HTTP 與 Docker worker 已重啟，恢復 `Batch-Console` 原路徑及 commit。**122／122** 保存說明逐筆 SHA-256 一致；project 宣告批次上限 5 及新 session_id，過期 session 實際回 409；新版前端資產可取得。[套用證據](../artifacts/cancellation-service.json)。 |

- UI 使用可見瀏覽器、單 worker、既有 slowMo；模型與選檔為受控替身。原生選檔視窗未在本輪重新操作；先前電腦工具因無法可靠辨識網址而停止，沒有繞過該限制。部署後以實際 HTTP／Docker 入口查核。
- 完整 UI 的中止／關頁仍出現 Windows ConnectionAbortedError／ConnectionResetError 日誌，未造成上述內容斷言失敗；未擴大修改無關傳輸日誌。
- PowerShell 拒絕載入 `.ps1` 更新檔，該檔未執行；之後以逐項正式核准的原生命令核對並停止指定 worker／程序、啟動修正版，沒有修改執行政策。原 volume、登入設定及來源掛載保留。
- 本機映像為 `sha256:7d53d72109e78018dc55b80208bdd3d61c64d89c429cc4935a196f77c8b4d3e9`；恢復啟動器 [artifacts/cancellation_server.py](../artifacts/cancellation_server.py) 僅恢復原選取，之後使用原生 picker。舊分頁須重新整理才能載入新事件處理。
- 批次真實 SDK 結果見下節；本次沒有重跑未受影響的模型驗收，沒有新增依賴、Git commit／push 或修改被分析專案。工作移交完成，臨時任務檔已刪除。

## 2026-11-13 節點批次分析

- 依據：[spec.md P01～P04](../spec.md#p01p04-節點批次分析)。使用者在相關節點合併、逐節點驗證與快取、只補失敗的方案後回覆「好 這樣」；沿用該授權完成必要實作，沒有新增依賴或修改正式部署。
- 變更：自動準備改用既有 `/api/explain` 的可選 `nodes` 輸入；單節點 `node` 格式不變。前端按檔案組成最多 5 個節點的請求，後端依來源範圍估算拆批，單一 HTTP 最多一個模型回合。SDK 使用批次外層 Schema，每個 answer 沿用原來源驗證，另核對節點 ID 與對應來源。
- 保存：逐節點保留驗證成功結果、原模型與推理程度；缺漏、重複、錯誤 commit、無效來源不能成為成功快取，重試只補缺漏。批次說明不重寫圖譜／FTS；原子保存失敗不發布未保存答案、不破壞舊快取。
- 相容：project 新增 `explanation_batch_size` 能力宣告；未提供能力的舊 worker，前端維持單節點流程。SQLite、既有單節點 HTTP 回應、快取檔格式與單一會話不變。未加入背景佇列、取消或並行 Agent。

| 驗證 | 結果與證據 |
| --- | --- |
| 修改前基線 | Web／Agent **28 passed，42.96 秒**。 |
| 有效 Red | 新批次請求被原單節點入口拒絕；空檔案因無來源行號不能完成；舊 worker 能力缺漏及新前端向舊 worker 傳 nodes 失敗。分別完成必要修正，沒有放寬既有斷言。 |
| 回合數比較 | 同一 4 節點合成專案，舊單節點流程 **4 次**、新批次 **1 次**、快取重讀 **0 次**；每份結果均通過驗證。[受控計數](../artifacts/batch-call-counts.json)。此計數使用測試模型，不代表真實 Token 或耗時比例。 |
| 完整 Python | **114 passed，239.05 秒，0 skipped／errors**，[JUnit](../artifacts/batch-pytest.xml)。 |
| 最後後端補驗 | **34 passed，85.36 秒**，[JUnit](../artifacts/batch-final-pytest.xml)。包含後加的空檔案、模型程度與能力宣告；涵蓋批次及 Web 相容性、HTTP 入口與重開快取。 |
| 完整 UI | **31 passed，7.5 分鐘**，[報告](../artifacts/frontend/batch-full/playwright.json)。真實 HTTP／SQLite／解析／前端，模型與選檔為受控替身；涵蓋批次、問答、來源、模型選單、通知、圖譜與響應版面。 |
| 能力相容補驗 | 舊 worker 情境有效 [Red](../artifacts/frontend/batch-legacy-red/playwright.json) → **4 passed，56.5 秒**；涵蓋新舊 worker、批次固定模型與部分失敗，[報告](../artifacts/frontend/batch-final/playwright.json)。 |
| 語法 | 改動 JS 的 `node --check` 與 Python `compileall` 通過。 |

- UI 的既有逐節點內容替身經測試輔助函式包成批次回應；原逐節點覆蓋、內容、錯誤與模型斷言保留。P01 直接走實作 HTTP，不攔截說明，獨立檢查請求數減少及全節點完成。
- 完整 UI 執行期間曾有關頁／重載中止請求的 `ConnectionAbortedError`，與歷史紀錄相同，沒有造成測試失敗；未擴大修改 HTTP 錯誤處理。
- 真實 SDK [tests/live/batches.py](../tests/live/batches.py) 已於權限調整後通過：gpt-6.1-sol 以 **1 回合、64.756 秒**完成 4 節點，逐節點來源與方法四段內容有效；重開新增 **0 回合**，來源不變。[執行輸出](../artifacts/batch-live.log)。沒有相同條件的單節點真實耗時比較，不宣稱特定加速比例或 Token 降幅。
- 歷史上曾因 Docker 沙盒與 granular 政策拒絕而停下；使用者明確要求續作並調整權限後，透過正式提升權限完成驗證及映像建置。本輪未讀取登入內容。返回／更換與本機套用的後續結果見本文件最新紀錄。

## 2026-11-13 使用問題修正

- 依據：[spec.md §14.4.1 U01～U04](../spec.md#1441-使用問題修正)。使用者分別確認四項驗收，以及 T01～T03、外部說明快取與整組驗證計畫。
- T01：前端沿既有 API 依序準備全部節點，狀態顯示完成數；失敗保留成功結果、重試僅補缺漏。worker 將已驗證回答與原模型保存於專案外，以 commit／節點隔離並原子替換快取檔。
- T02：相同簡介只呈現一次，不改不同的流程／限制；沿既有 CSS 調整 dialog 控制排列，X 固定右上角，窄視窗詢問按鈕置於標題下方。
- T03：recommendations 中已存在的頂層有序清單併入外層序列，保留子項目、粗體與程式碼；不修改共用 Markdown 或模型回答 schema。
- 改動限於 `app/web_worker.py`、`web/app.js`、details／formatting、既有 CSS、相關測試與文件。沒有新增依賴、背景 worker、HTTP／SQLite schema 變更或正式 Git 操作。

| 驗證 | 結果與證據 |
| --- | --- |
| 修改前基線 | Web／Agent **26 passed**；[說明與窄視窗 UI 2 passed](../artifacts/frontend/usage-baseline/playwright.json)。 |
| T01 Red → Green | 後端重開後重新呼叫與錯誤模型歸屬 **2 failed → 2 passed**；[前端沒有自動說明的有效 Red](../artifacts/frontend/usage-t01-red/playwright.json) → 自動準備與只重試缺漏通過。 |
| T02 Red → Green | [簡介出現兩次、X 位置錯誤的 2 failed](../artifacts/frontend/usage-t02-red/playwright.json) → [2 passed](../artifacts/frontend/usage-t02-green/playwright.json)。 |
| T03 Red → Green | [巢狀編號產生 4 個 ol 的 1 failed](../artifacts/frontend/usage-t03-red/playwright.json) → [1 passed](../artifacts/frontend/usage-t03-green/playwright.json)。 |
| 完整 Python | **87 passed，142.13 秒**；[JUnit](../artifacts/usage-baseline/final-pytest.xml)。包含既有 CLI／HTTP／解析器／來源／模型／對話回歸。 |
| UI 整組及補驗 | [26 passed／1 failed，7.4 分鐘](../artifacts/frontend/usage-integration/playwright.json)；唯一失敗是第一個新測試在索引尚未完成時已耗盡 5 秒等待。先等待 commit 後保留原斷言，[5 項補驗全部通過，38.8 秒](../artifacts/frontend/usage-final/playwright.json)。共覆蓋 27 個情境，沒有 skipped 或放寬內容斷言。 |
| 語法與畫面 | 改動 JS／UI 腳本 `node --check`、Python `compileall` 通過；1366×768、1600×900、1780×900、1100×760、390×844 控制位置、Esc／焦點與脈絡均通過，已檢視桌面／窄視窗與步驟畫面。 |

- 既有說明與競態測試改為在自動準備前提供其受控回應；等待索引／自動分析的時間預算調整為 90 秒，未放寬版本、內容、關係或操作斷言。T01 重試測試曾因同時選到兩個 summary 而失敗，改用直接子元素定位後通過。
- 整合輪中瀏覽器重載／結束時的未完成請求會產生 ConnectionAbortedError 日誌；未把此傳輸中止冒稱模型失敗或修改無關 HTTP 錯誤處理。
- 真實入口：獨立 `127.0.0.1:8768` 使用正式 HTTP／Docker worker／`gpt-6.1-sol`，合成來源共 **9 個節點**。未點節點即全部完成說明；方法直接閱讀不增加說明請求，固定 commit／行號來源往返通過，真實變更問答直接呈現單一編號。返回專案選擇會關閉 worker，再選同專案後 **9 份回答與原模型逐一完全相同**；瀏覽器錯誤 **0**。腳本退出碼 0；[實際回答與比對證據](../artifacts/frontend/usage-native/usage-evidence.json)、[方法畫面](../artifacts/frontend/usage-native/method.png)、[真實步驟編號](../artifacts/frontend/usage-native/plan-numbering.png)、[重開後 9／9 狀態](../artifacts/frontend/usage-native/restored.png) 已檢視。
- 限制：原生選檔視窗不在桌面工具可見範圍，實際模型驗收以 `tests.support.usage_server` 受控選檔來源執行；**原生選檔視窗本輪未驗證**。初次合成來源由沙盒帳號建立，一般帳號無權讀取，已由原 fixture 正常清理並改以一般使用者建立，沒有修改 ACL 或登入設定。
- Docker 首次診斷為沙盒無權讀取 Docker config／連接 pipe；正式提升權限後版本及映像建置成功。主機／worker API 與安全設定未修改；原 8766 服務與使用者專案保留，測試用 8768 與合成來源已結束。合成專案驗收後 `git status --porcelain --untracked-files=all` 為空，產品快取 volume 保留。
- 已將成果、驗證與環境限制移交本文件及前端串接紀錄；臨時 `task.md` 依約刪除。

## 2026-11-13 專案閱讀介面整合

- 確認依據：[spec.md §14.2.1 D01～D13](../spec.md#1421-本次整合驗收情境)。使用者確認原型整體與核心判準，追加直接延伸、右下角＋說明彈窗、緊湊聊天室、離頁通知及小助理；沒有重問已授權的實作。
- T01／T02：規格及獨立原型完成，模型、專案與新對話操作已補回原型並獲確認；原型是設計證據，不是正式結果。正式內容依專案來源，四張參考圖只採資訊層級及白底藍色視覺。
- T03～T05：完成 dialog／位置／焦點、核心流程直接閱讀、精確來源連結與舊回答缺口、R16 分區、同一聊天室與小助理，以及核心／補充關係和走線；沿用既有原生前端模組、Python、序列 worker、API、schema 及索引責任。新增的來源提示不重新請求模型、不清除快取。
- 程式差異：`web/app.js`、`index.html`、`style.css`，既有 graph／details／project／chat／formatting 模組，以及節點說明 Prompt。測試沿用既有 Playwright 與 Python；沒有新增依賴、框架、公開契約或正式 Git 操作。

| 驗證 | 證據與結果 |
| --- | --- |
| 修改前基線 | [受影響 UI 4 passed](../artifacts/frontend/reading-baseline/playwright.json)；Python Web／Agent 26 passed。 |
| T03 Red → Green | 缺少＋及小助理的 [2 failed](../artifacts/frontend/reading-t03-red/playwright.json) → [2 passed，27.4 秒](../artifacts/frontend/reading-t03-green/playwright.json)。 |
| T04 Red → Green | 流程原本收合的 [1 failed](../artifacts/frontend/reading-t04-red/playwright.json) → [3 passed，35.1 秒](../artifacts/frontend/reading-t04-green/playwright.json)，含長說明、來源及 R16。 |
| T05 Red → Green | 功能展開後專案概覽消失的 [1 failed](../artifacts/frontend/reading-t05-red/playwright.json) → [3 passed，33.9 秒](../artifacts/frontend/reading-t05-green/playwright.json)，含循環、反向、共用節點、補充關係及路線避讓。 |
| 整組 UI | [21 passed／1 failed，4.8 分鐘](../artifacts/frontend/reading-integration/playwright.json)。trace 指出工具列擋住分析按鈕，已修正層級；未放寬點擊或斷言。 |
| 舊內容缺口及整合修正 | 缺少來源配對提示的 [1 failed](../artifacts/frontend/reading-source-fallback-red/playwright.json) → [5 passed，53.4 秒](../artifacts/frontend/reading-final-regression/playwright.json)，包含原失敗的分析按鈕、來源、安全、取消、快取與徽章。 |
| 最終完整 UI | [22 passed，4.3 分鐘](../artifacts/frontend/reading-final/playwright.json)；一般使用者桌面、單 worker、slowMo 700。純文字／行內 code 引用、補充清單開說明的焦點返回，以及原有 0／1／9／25 功能、競態、模型、保存與通知均通過。 |
| 最後排版補驗 | 移除標題轉換殘留的空白換行後，[3 passed，44.7 秒](../artifacts/frontend/reading-detail-final/playwright.json)。長內容、來源往返與原說明旅程通過，已檢視實際方法彈窗。 |
| Python／語法 | `python -m pytest tests/test_web.py tests/test_agent.py -q`：26 passed，31.55 秒。改動 JS／UI 腳本的 `node --check`、原生 fixture 的 `py_compile` 通過；未另設 lint／型別工具。 |

### 正式入口與環境紀錄

- 保留既有 `127.0.0.1:8766` 服務；重建 `pua-mvp:local` 後重新選合成來源，以新 worker 載入本次 Prompt。Docker 初次失敗為沙盒無權連接 pipe，正式工具提升權限後版本及建置成功，沒有修改登入或安全設定。
- 第一次合成來源由 `CodexSandboxOffline` 建立，ACL 只有 owner／SYSTEM／Administrators；一般帳號無權存取，原生選檔取消。改由一般使用者執行原生 fixture，不改舊目錄 ACL；舊 fixture 已正常結束並自行清理。這是環境問題，不算產品 Red。
- 桌面工具無法綁定驗收視窗，刷新一次後仍回報「window no longer belongs」且新舊 owner 字串相同。使用者選取可存取的新合成資料夾後，由既有可見 Playwright 繼續正式旅程。沒有繞過原生選檔或改寫 HTTP 結果。
- `tests/ui/native.acceptance.mjs --reading` 正式旅程通過、退出碼 0、瀏覽器錯誤 0：[實際回答與來源](../artifacts/frontend/reading-native/reading-evidence.json)。功能／方法說明、固定 commit 來源、三類變更、`gpt-6.1-sol`／`gpt-6-astra` 切換、離頁通知、小助理、重整還原與 390px 聊天室均已操作。
- 逐段內容核對見 [content-review.json](../artifacts/frontend/reading-native/content-review.json)：新增、修改與移除均覆蓋實作、API、測試及 README，未把前次提案當既有程式。說明正確指出固定 ready、job_id 原樣回傳及沒有持久化；未推造 HTTP 路由、真實工作查詢或不存在的分支。
- 所有引用範圍均落在本次固定 commit 的四個來源內。驗收後 [來源核對](../artifacts/frontend/reading-native/readonly.json) 顯示 commit 相同、Git 工作目錄乾淨。使用者已恢復原本的 personal-accounting-app，HTTP 狀態也確認相同；合成來源已由自己的 fixture 結束清理，不刪產品資料 volume。
- 已實際檢視 [地圖](../artifacts/frontend/reading-native/map.png)、[功能](../artifacts/frontend/reading-native/feature.png)、[方法](../artifacts/frontend/reading-native/method.png)、[新增回答](../artifacts/frontend/reading-native/plan-0.png)、[刪除回答](../artifacts/frontend/reading-native/plan-2.png) 與 [手機聊天室](../artifacts/frontend/reading-native/chat-390.png)。A 的層級、B 的流程與來源、C 的方法重點及 D 的同一聊天室分區均保留；長內容以捲動閱讀，未截斷。
- 真實回答包含純文字 `path:start-end` 引用，前端原先只連結行內 code。以 [有效 Red](../artifacts/frontend/reading-plain-citation-red/playwright.json) 補上範圍精確比對；同檔名的其他路徑不會誤連結。這是呈現修正，模型／來源回應不變。

### 結案

- T01～T06 完成，現行行為在 spec.md，操作在 README，模組及介面整合在 frontend-integration；本節保存實際驗證及環境限制。
- 本機 Docker 映像已同步最終內容，既有 8766 服務保留、原專案已恢復。未新增依賴、未修改 API／schema／認證，未初始化本工作區 Git、commit、push 或部署。
- 根目錄 `task.md` 於上述完成後依使用者要求刪除。歷史任務備份、原型、正式證據與 docs 保留。

## 2026-11-13 架構整理、模型與對話保存

- 確認行為：[spec.md §15](../spec.md#15-架構整理模型與對話延續)；責任與 Prompt 決策：[architecture.md](architecture.md)。
- 修改前六組 Python 基線：53 passed，44.12 秒。原生三語言另有 9 passed；本次 Tree-sitter 可載入，未改 Windows 安全政策。
- 最終完整 Python 回歸：**85 passed，91.06 秒**（`python -m pytest -q -p no:cacheprovider --tb=short`）；[JUnit 紀錄](../artifacts/clean-baseline/final-pytest.xml)。涵蓋實際 CLI 子程序、STDIO MCP、HTTP、SQLite 及受控模型；不代表真實模型通過。前一輪相關回歸 43 passed，49.22 秒。
- `compileall -q app tests` 與前端／UI 腳本逐檔 `node --check` 通過；沒有另外定義 lint／型別檢查指令，未新增工具。
- 驗證涵蓋舊資料庫、專案隔離、HTTP／worker 重建、失敗原位重試、訊息去重、中斷標記、thread／模型先保存、新 commit 與原有來源驗證。無效 thread 不會自動另開對話；已存答案仍可讀。
- 有效 Red→Green：未限制升權／外部指令、模組 404、缺少模型清單／忽略模型選擇、重啟遺失會話，以及新對話誤用舊讀取紀錄。測試匯入、模板欄位撞名及測試連線未關閉等錯誤不列為行為 Red。
- 最終整理中，既有 Web 測試揭露節點說明 Prompt 遺漏四段標題，已恢復原類型對應的用途／輸入／輸出／流程要求，沒有修改既有斷言。
- 新對話會換用新的暫存工作目錄及來源讀取紀錄；保持索引與歷史資料，避免舊對話的讀取紀錄通過新回答的引用驗證。
- 權限調整後，Docker 完整離線回歸 **85 passed，10.94 秒**；第一次容器回歸揭露映像漏包 `web/`，補上 Dockerfile 與允許清單後通過。可見 UI **17 passed**，已修正既有節點超界及關閉面板位置跳動；詳見 [前端串接紀錄](frontend-integration.md)。

### 真實環境證據與未完成項目

| 項目 | 實際結果與限制 |
| --- | --- |
| 原生 SDK 初始化／模型清單 | 成功取得 9 個可見模型；不能代替 Docker 執行環境的清單。 |
| 原生 SDK thread／MCP | 無模型回合的診斷完成 thread/start、唯讀／拒絕升權回應檢查及六工具清單；不是模型回答驗收。 |
| 真實模型及跨程序 resume | 權限調整後，Docker `tests.live.conversation` 通過：8 個可見模型、跨程序追問記得合成代號、3 筆歷史、新 commit、兩個實際模型及來源未變。原生 Windows 另查到全域 AGENTS.md，模型呼叫前即拒絕；不移除安全檢查或修改使用者全域設定。 |
| Docker 新映像 | 已完成重建，包含 app、tests、prompts、config、web；最新映像及上述結果保存於 [後端紀錄](../artifacts/frontend/clean-backend-results.json)。 |
| 真實 CLI／Prompt | `tests.live.acceptance` 的六個 Python CLI、`tests.live.languages` 的 Spring／Vue 引用與增量改名、`tests.live.web` 的概述／四段說明／新增及刪除計畫均通過。只操作自有合成來源。 |
| 來源唯讀掛載 | `tests.live.readonly` 通過：來源寫入遭 OS 拒絕、外部資料區可保存索引、來源雜湊及 Git 狀態不變。 |
| 正式 8766 | 使用者以原生選檔選取自有合成來源；頁面來源定位、兩個實際模型、重整、主機／worker 重啟後對話與模型記憶、新對話均通過。證據見 [前端紀錄](frontend-integration.md)。 |
| 限定清理 | 原清理 10 目錄、89 檔案、19,389,130 bytes；[精確清單](../artifacts/frontend/clean-cleanup.json)。其後使用者另行授權修復 `.pytest_cache` 權限並刪除，已確認目錄不存在；[刪除結果](../artifacts/frontend/pytest-cache-removal.json)。所有正式驗收證據與資料 volume 保留。 |

真實模型原始紀錄：[Spring／Vue](../artifacts/frontend/clean-live-languages.log)、[Web Prompt](../artifacts/frontend/clean-live-web.log)。追加版面修正有實際視窗／滾輪 1 passed 及問答回歸 3 passed；正式頁面尺寸與使用者真實中文輸入法已完成，證據與驗收記錄器限制見 [前端紀錄](frontend-integration.md)。後端未改動，未重跑已通過情境。

### 結案與清理

- C01～C08 已完成：拆分責任、外部 Prompt／設定、動態模型、SQLite 對話保存、唯讀防護、實際 SDK／入口驗收及限定清理。完成內容移交本文件、architecture、frontend-integration；`clean_task.md` 與舊 `task.md` 依原條件刪除。
- `docs` 保存現行架構、操作與驗收證據，不建議整體刪除；沒有刪除 docs、登入或產品資料 volume，也沒有新增依賴、正式 Git commit／push／發布。
- `.pytest_cache` 原因 OS 存取限制保留；使用者追加「幫我刪」並明確允許權限修復後，僅修復該快取目錄的擁有者與 ACL，已刪除並核對不存在。未修改父目錄權限、系統執行原則或 UAC。合成測試來源已交由 fixture 自行清理；本機服務保留於 `http://127.0.0.1:8766`。

## 2026-11-11 MVP 後端（歷史紀錄）

驗證日期：2026-11-11。正式需求與 Given／When／Then 見 [spec.md](../spec.md) §11。測試使用自行建立的臨時合成 Git Repository；沒有對本工作區執行 Git 初始化、commit 或 push。

該輪後端驗收完成。以下完整離線回歸與 Python、Java／Spring、Vue 3 的真實 SDK／CLI 結果只代表當時版本。

## 執行環境

- Python 3.13，官方 Python Codex SDK `openai-codex==0.167.1`；其他固定版本見 [pyproject.toml](../pyproject.toml)。
- Docker 映像 `pua-mvp:local` 使用固定 digest 的 Python 3.13 Linux 基底、一般使用者、唯讀根檔案系統與可寫入的臨時目錄。
- 容器已透過官方 ChatGPT 裝置代碼流程登入，`codex login status` 回報 `Logged in using ChatGPT`。未讀出、複製或輸出登入憑證。
- Windows Smart App Control 仍封鎖 Tree-sitter 原生套件，因此完整三語言驗證在 Docker 執行；未修改 Windows 安全設定。診斷見 [Windows 解析器診斷](windows-parser-approval.md)。

## 離線回歸

完整套件 **43 項通過，5.52 秒**，執行時停用容器網路：

```powershell
docker run --rm --network none --read-only --tmpfs /tmp --entrypoint python pua-mvp:local -m pytest -q -p no:cacheprovider --tb=short
```

| 測試檔案 | 數量 | 已驗證範圍 |
| --- | ---: | --- |
| `tests/test_indexer.py` | 6 | Python 解析、commit 來源、持久化、部分失敗、作用域及名稱重新綁定 |
| `tests/test_languages.py` | 9 | Spring 固定與動態路徑、Java 方法及 record、Vue JS／TS 原始行號、匯入與參數遮蔽、TS interface |
| `tests/test_tools.py` | 10 | 同 commit 搜尋與讀取、路徑邊界、敏感內容排除、依賴關係、真實 STDIO MCP 傳輸 |
| `tests/test_agent.py` | 6 | 來源存在且已讀取、候選符號引用、推論保存、模型失敗保留結構索引、額外 MCP 停用 |
| `tests/test_updates.py` | 6 | 相同版本不重解析、變更檔案重解析、刪除／重新命名、失敗保留、切回舊版本、問題期間 HEAD 改變 |
| `tests/test_cli.py` | 6 | 六種 CLI 行為、延續工作階段、錯誤輸出及實際 status 子程序 |

模型協調與部分 CLI 回歸使用受控後端；下列真實模型驗收另行確認 SDK 接線與實際回答，兩者不混計。

既有 Windows Python 路徑另有 34 項測試通過；固定依賴版本核對、`pip check`、`compileall` 及 CLI help 已通過。專案沒有另外設定 lint 或型別檢查工具。

最後以 SHA-256 核對 Docker 映像與工作區的 16 個產品／測試 Python 檔案，全部一致；本輪登入與驗收未修改產品程式，因此沒有重跑已通過且輸入未變的離線套件。

## 真實 CLI 與 Codex SDK

### Java／Spring 與 Vue 3：通過

```powershell
docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint python pua-mvp:local -m tests.live.languages
```

- `index` 完成結構與語意索引，辨識 Java、Vue 3 與 TypeScript，並保存有來源支持的功能候選。
- `explain` 正確追蹤 Vue 按鈕 → `load` → `fetchStatus`，以及 Spring 路由 → `status` → `currentStatus`。模型將跨 HTTP 的實際連通性標為推論或未確認，不假稱已啟動目標應用。
- `analyze` 正確指出新增 `failureReason` 需要檢查 Java record、回應建立方法、TypeScript interface、Vue 元件及測試；沒有強制要求修改原樣回傳 JSON 的 API 包裝層。
- 原 commit `29328e416c26` 中的值為 `ready`。新 commit `9d6259b49a88` 將值改為 `finished`，並將 `api.ts` 重新命名為 `http.ts`；下一次提問自動更新，僅重新解析 3 個檔案，回答引用新值與新路徑。
- 未提交 sentinel 未進入回答；更新後沒有過期 `src/api.ts` 引用；最終 status 與 HEAD 一致，來源 Repository 維持乾淨。

### Python：Docker 驗收通過

```powershell
docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint python pua-mvp:local -m tests.live.acceptance
```

- `index`、`status`、`overview`、`explain`、`analyze`、`chat` 六種真實 CLI 指令全部通過。
- 正確說明 `api.get_batch` → `service.batch_status`，並指出新增 `failure_reason` 應修改服務回傳及測試，API 原樣轉傳不一定需要修改。
- 同一 chat 工作階段能理解「剛剛那個入口」並延續追問。
- 原 commit `c876cdcfd1ff` 的狀態為 `ready`；對話中建立新 commit `2bfcc2068e4f` 後，下次問題回覆 `finished` 並引用 `service.py:2`，只重新解析 1 個變更檔案。
- 查詢不存在的付款／退款功能時，回答已搜尋的 5 個可索引檔案範圍，沒有捏造候選實作。
- 暫存區、工作目錄與未追蹤 sentinel 未進入回答，`.env` 不在可讀來源內，目標腳本未被執行；最終 Repository 只保留測試預期的未追蹤檔案，沒有模型造成的變更。
- Windows 的同等流程亦已分階段通過；Docker 本輪完整流程輸出 `PASS: all Python CLI commands with SDK evidence, continuity, dirty-file isolation and automatic commit update`。

### 部分解析失敗的實際入口：通過

另外在 Docker 中建立含 `Working.java`、語法損壞的 `Broken.java` 及說明文件的臨時 Repository，透過實際 `python -m app.main index` 呼叫 SDK。

- CLI 成功回傳，結構狀態為 `partial`，語意狀態為 `complete`。
- `errors` 明列 `Broken.java:1` 的語法錯誤，回答的 coverage 也保留該缺漏。
- 模型仍能引用有效的 `Working.status`，正確指出回傳 `ready`，並說明壞檔的解析限制。
- 沒有把部分索引冒充完整解析；來源 Repository 維持乾淨。

### Windows 來源的唯讀掛載：通過結構入口

Windows 合成 Repository 掛載至容器 `/repository` 後，結構索引與實際 status 入口均對應指定 commit，來源 Repository 保持乾淨。Git 的 `safe.directory` 僅在映像內限定 `/repository`，沒有變更主機 Git 設定。真實模型案例使用容器內的臨時合成 Repository。

## BDD 覆蓋對應

| 情境 | 證據 |
| --- | --- |
| AC-01～AC-06 首次索引、概述、流程、模組責任、定位、依賴 | 索引／語言／來源工具回歸、真實 Python 與 Spring／Vue 問答 |
| AC-07 需求影響分析 | 候選符號驗證、真實新增欄位分析 |
| AC-08～AC-09 新 commit、刪除與重新命名 | 增量回歸、真實 Python 狀態更新與 Spring／Vue 檔案重新命名 |
| AC-10～AC-11 不存在功能與對話延續 | Windows 與 Docker 真實 chat 均通過 |
| AC-12 部分失敗 | Python／Java 解析回歸、模型失敗回歸、真實 Java 部分解析入口 |
| AC-13～AC-14 敏感資料、唯讀、只分析 commit | 路徑與敏感資料回歸、真實 CLI sentinel、唯讀掛載 |
| AC-15 相同 commit 重用 | 追蹤解析呼叫次數的回歸測試、持續問答 |
| AC-16 單次問題版本一致 | 受控後端在問題期間改變 HEAD，確認舊回答不覆寫新索引，下次問題使用新版本 |

## TDD 與修正紀錄

有效 Red 曾揭露：未實作索引與來源工具、缺少 CLI 協調行為、相同 commit 仍重解析、變更時全量解析、舊問題覆寫新版本指標、Python 匯入作用域與名稱遮蔽誤判，以及 Spring 動態路徑與 JS／TS 參數遮蔽誤判。最小修正後，對應測試與受影響回歸通過。

環境載入錯誤、測試程式轉碼錯誤及匯入錯誤未列為有效 Red。真實 SDK 另外揭露尚未完成的 thread 無法 resume、繼承額外 MCP，以及模型候選符號格式不匹配；修正工作階段使用方式、程序內工具設定及精確符號提示後通過驗證，沒有放寬來源與候選位置斷言。

## 已知範圍

- 驗收針對合成專案，不代表所有大型專案、動態框架行為或語法均已覆蓋；靜態關係與模型推論須依輸出狀態區分。
- 敏感內容排除採檔名與內容規則，不能保證辨識任意形式的秘密。
- 原生 Windows 三語言執行仍受 Smart App Control 限制；目前使用 Docker。Git worktree 外部物件目錄的掛載方式尚未驗證。
- 每個目標專案須使用不同的索引資料 volume；目前提供 CLI，尚未提供 HTTP API 或前端介面。
- 驗收後可由使用者關閉裝置代碼登入設定。官方未明確說明此操作是否影響既有登入，不將關閉設定當作登出；本次不自行清除認證 volume。


## 2026-11-15 準備改善（驗收通過）

- 本次 HEAD 基準為 `1a5c4bf210fc132acca7962113d1a341594b96e7`，尚未 commit／push。模型及來源資料使用具名隔離 volume，沒有清除既有登入或產品資料。
- 最新完整離線回歸 **142 passed，46.92 秒**：`docker run --rm --network none --read-only --tmpfs /tmp --mount type=bind,source=C:/ivy/code/agent,target=/app,readonly --entrypoint python pua-mvp:local -m pytest -q -p no:cacheprovider --tb=short`。另 compileall 與新增 JS 入口語法檢查通過。
- 覆蓋：Vue 插值、真實壞語法及行號；同 parser 的 partial 重用／明確重試；精簡映射越界及方法缺欄拒收；每節點來源驗證、局部成功／補缺、原子保存中斷恢復；新 commit blob／位置／依賴重驗；前景單問題優先、來源獨立讀取及取消隔離；既有工具／敏感資料／對話／模型契約。
- 失敗歷程：新增量測斷言最初漏計 rules 來源，補齊來源分類計數；cache log 讀取曾漏 import json，修正後受影響回歸通過；新增檔案彙整後測試改驗「成員失敗則檔案仍待處理」，不將未完成標成成功。
- 真實冷測與 UI 結果見 [前端串接紀錄](frontend-integration.md#最終同版本三輪結果)。必要條件已通過；保存紀錄後移除 task.md，沒有 commit／push。

- 並行版完整回歸：**142 passed，33.71 秒**；新增測試觀察兩個獨立來源紀錄、無聊天回呼、主協調執行緒序列保存、另一組失敗時已保存成功組不丟失，單次最多 64 個節點／兩回合。


### 準備改善驗收對照

| 情境 | 實際證據與結果 |
| --- | --- |
| B01 | 最終同版本三輪 495.799／469.426／521.228 秒，245／245、245／245、244／244，全部通過；初次拒收 0／1／1 均已補齊，最終缺漏 0。 |
| B02 | 真實 worker 重開 3.462 秒，遙測新增模型回合 0；`p2-journey-recheck/warm-verification.json`。 |
| B03 | 真實部分快取 150／245 接續至全部完成；暫時／持續驗證失敗 UI 測試通過，最多自動重試一次。 |
| B04 | 真實問題等待 88.021 秒、服務 19.943 秒，位於兩次準備請求之間；受控測試確認排隊問題優先。 |
| B05 | 準備期間固定 commit 來源讀取 0.965 秒、已完成說明可閱讀；兩工作階段上限與獨立來源紀錄測試通過。 |
| B06 | 真實準備中返回 3.482 秒，重開保留 150 份快取；取消／過期回應隔離及舊介面回歸通過。 |
| B07 | 合法 Vue 插值、真實損壞語法、partial 重用／明確重試通過；Batch-Console 解析錯誤 0。 |
| B08 | 跨 commit blob／節點／依賴重驗測試通過；Python 與 Spring／Vue 真實新 commit 全部完成，原始來源乾淨。 |
| B09 | 真實批次監控功能引用 WorkbenchView.vue 與 review.js；核心關係及不改圖譜回歸通過。 |
| B10 | 五題真實問答逐題閱讀：用途與閱讀順序、confirmUpload → completeUpload → IndexedDB、10 MB 邊界與副作用、恰三個步驟、審核／傳輸未接入均符合固定來源。 |
| B11 | 真實來源 commit、返回說明、脈絡帶入／移除通過；既有 UI 回歸涵蓋 Esc／焦點／群組／捲動。 |
| B12 | 真實五則對話重啟與重整還原、通知未讀、新對話保留索引通過；曾出現意外停在問答頁而未完成通知斷言，原失敗保存，加入明確切頁觀測與 trace 後完整重跑通過。 |
| B13 | 模型／推理／舊批次與舊快取契約回歸通過；真實回合記錄 gpt-6.1-sol／環境預設，無自動降級；規則及彙整結果不假稱由模型生成。 |
| B14 | 五 viewport 真實畫面與長回答已檢查；390px 修改清單直排、地圖可探索，桌面表格保留。原生視窗受桌面尺寸限制，未宣稱實體手機或原生 1780px 螢幕驗證。 |
| B15 | 唯讀 Docker 來源、固定 commit、排除敏感內容、工具越界與工作樹隔離回歸通過；最終 HEAD、既有 README／audit 檔案 SHA-256 及原有截圖刪除狀態均未變，見 `source-final-verification.json`。 |
| B16 | 模型／引用錯誤、缺項、錯誤映射、局部成功、原子保存中斷及恢復通過；持續失敗仍顯示未完成。 |

產物根目錄：`artifacts/preparation/`。完整旅程為 `p2-journey-recheck/`（含 trace.zip、五題答案、畫面與 warm-verification.json）；部分快取及原失敗為 `p2-journey/`；最終窄版及桌面真實回答為 `layout-final/`。必要 UI 回歸為 `artifacts/frontend/preparation-p2-final/`（5 passed）與 `preparation-layout-final/`（T05 1 passed）；未受影響的既有 38 項結果沿用 `preparation-20261115/`，不重複加總成新的測試項目數。

| 語言／階段 | 檔案／bytes／節點 | 秒數 | 模型回合／重用節點 | 結果 |
| --- | --- | ---: | --- | --- |
| Python 冷資料 | 4／351／9 | 65.516 | 2／0 | 9 全部完成 |
| Python 完整快取 | 4／351／9 | 0.066 | 0／9 | 全部重用 |
| Python 新 commit | 4／354／9 | 63.582 | 2／0 | 9 全部完成 |
| Spring／Vue 冷資料 | 6／877／20 | 80.106 | 2／0 | 20 全部完成 |
| Spring／Vue 完整快取 | 6／877／20 | 0.095 | 0／20 | 全部重用 |
| Spring／Vue 新 commit | 6／880／19 | 76.773 | 2／0 | 19 全部完成 |

跨語言產物為 `languages-v5/`，包含原始回答及逐階段 timings；兩種合成專案各階段工作樹均乾淨。新 commit 節點數包含實際概述功能數，沒有硬編碼固定功能目錄；小樣本的共用分析脈絡使跨 commit 重用為 0，不能據此宣稱所有專案皆有高重用率。

### 五題真實問答耗時

問題及人工核對條件以 spec.md §16.2 為準；下列為完整旅程重跑，單位秒。

| 題號 | UI 總耗時 | 排隊 | 服務 |
| --- | ---: | ---: | ---: |
| Q1 | 31.858 | 0.000002 | 31.790 |
| Q2 | 33.279 | 0.000002 | 33.200 |
| Q3 | 44.885 | 0.000003 | 44.769 |
| Q4 | 14.036 | 0.000004 | 13.959 |
| Q5 | 14.086 | 0.000003 | 14.019 |

一般問答 30 秒、變更分析 60 秒是調校目標；Q1／Q2 略超過 30 秒。後續窄版視覺檢查另產生一份較長的變更回答，服務耗時 68.662 秒，高於 60 秒目標；此回答用於版面驗證，不冒稱所有問答穩定達標。

### 重現入口與交付核對

- 冷資料：每輪選用新的具名 volume，啟動 `python -m tests.live.preparation_server C:/ivy/code/Batch-Console --volume <new-volume> --output artifacts/preparation/<run> --port <port>`；另一終端設定 `PUA_WEB_URL`、`PUA_OUTPUT` 後執行 `node tests/ui/preparation.acceptance.mjs`。三輪依序執行，不同時啟動本次其他模型測試。
- 真實旅程使用同 server 與隔離資料區，執行 `node tests/ui/preparation-journey.acceptance.mjs`；窄版修正後執行 `node tests/ui/preparation-layout.acceptance.mjs`，`PUA_LAYOUT_REUSE=1` 可用已保存的真實回答驗版面。
- 跨語言：`docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --mount type=volume,source=pua-perf-20261115-languages-v5,target=/data --entrypoint python pua-mvp:local -u -m tests.live.preparation_languages`。資料為既有測試 fixture 建立的合成來源，不執行 Batch-Console 程式。
- 最終 host 產品檔案逐一 SHA-256 與映像清單相同；`git diff --check` 通過。來源固定 HEAD 與既有兩份修改檔案 hash、原有截圖刪除狀態一致；紀錄 `artifacts/preparation/source-final-verification.json`。
- 本次 8769～8772 的測試 worker 經正式 leave API 停止，對應測試 server 已停止；保留所有具名測試資料、原始產品 worker、原有 volume 與登入資料。沒有新增依賴、修改認證或執行 Git 提交／發布。
