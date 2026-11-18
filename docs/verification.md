# 驗證紀錄

## 產品經理實測與漸進探索改善（2026-11-17）

本輪依使用者要求先以 Playwright 操作真實產品，再由主 agent 派工、整合及驗收；未變更被分析專案，未提交或發布。

### 實測發現與實作

| 實際觀察 | 採用的改善 | 可觀察結果 |
| --- | --- | --- |
| 功能卡一律顯示「查看流程」，舊快取進入後只有缺少流程提示與技術群組 | 依實際資料區分探索／流程，功能區直接提供閱讀入口，區分準備、舊快取與證據不足 | 不需先更新或猜哪個群組才可繼續閱讀；原內容與來源保留 |
| 節點讀完沒有具體下一步，問答完成仍重複節點入門問題 | 依節點類型提供三個探索草稿，最新答案改提供方法來源、失敗處理、驗證或三步摘要 | 明確點選才填草稿，不自動送問；保留原節點脈絡及未送出草稿 |
| 完整問答流程排成多段文字；多個技術展開項同名 | 來源支持的流程依原順序編號，技術展開標題取原文主題 | 逐步引用仍可開啟；三步短答維持恰三步，技術原文未刪除 |
| 節點問答只傳名稱／類型，未使用已有說明 | 同 commit 知識作定位資料，保留原文讀取與回答驗證 | 過期知識排除；舊 Verified 不構成本題已讀證據 |
| 第一版知識重用只讀舊說明位置，將可讀但未讀的解析細節留成缺口 | Prompt 要求補讀完整流程必要實作，快取不決定查證終點 | 最終真實回答補齊日期解析、帳目存檔及確認回饋 |
| 更新完成重建流程按鈕，從說明／來源返回可能失去焦點 | 同功能按鈕焦點恢復，彈窗／來源期間不搶焦點 | PM-G04 覆蓋留圖與來源往返兩條路徑 |

### 真實模型與人工查核

- 入口：`http://127.0.0.1:8766`，既有 personal-accounting-app、commit `85550ae8b7fb1c620f8e05d71d9da62886030474`、533 個節點；GPT-6.1-Sol／預設推理。沿用既有產品資料，為暖快取旅程，並非冷啟動測試。
- Playwright 實際操作功能卡、說明、更新、來源往返、問題草稿、送問、連續追問及返回專案選擇。重開服務以維護啟動器恢復原路徑，再保留原生 picker；本輪沒有操作原生選檔視窗。
- 相同「昨天午餐120元是否直接記帳、輸入到存檔」問題：原版 123 秒；中間版 41 秒但遺漏可查證細節，未視為品質通過；最終版 49 秒，補齊解析、日期條件、預覽確認、保存及回饋，並區分文件、程式與未確認前端／外部服務。其間單項說明已更新，知識內容與來源數不同，因此不是受控效能比較或速度保證。
- 最終三步追問 17 秒，UI 斷言恰三個步驟；錯誤前提題 18 秒，沒有認定已支援銀行同步，也沒有將文件未列出當作證明整個系統不存在該能力。
- 最終變更分析 61 秒，列出一項必要文件、三項條件式實作，保留被排除前端的定位缺口；能從手機答案開啟影響範圍並返回原回答，沒有假造前端候選。瀏覽器 `pageerror` 為 0。
- AI 功能說明已實際單項更新。主流程由八個偏內部處理步驟調整為六個用途階段，另保留四項可展開技術說明；其餘同版本快取保留，不強制全量重算。
- 已逐項核對關鍵來源：解析入口、Asia/Taipei 日期、昨天規則、建議輸出、文件「代入」、批次寫入及 accepted／corrected／missed_by_ai 回饋。證據保存於 `artifacts/pm-20261117/source-audit*.json`。
- 實際資料的 1920×1080、1440×960、1280×720、1024×768、390×844 皆無頁面橫向溢出，說明均有三個草稿入口。既有回歸另覆蓋規格指定五尺寸及真實視窗縮放；不得將瀏覽器 viewport 操作稱為原生視窗或輸入法實測。
- 原始答案、更新說明、畫面及尺寸檢查保存於 `artifacts/pm-20261117/`。模型輸出仍具非決定性；本輪未重測全量冷索引、外部 AI 實際執行或被排除前端程式。

### 自動化驗證

- Python 完整離線回歸：**170 passed，274.40 秒**；`artifacts/pm-20261117/pytest.xml`。使用全新系統暫存目錄，未修改安全政策或依賴。
- Playwright 完整回歸：**78 passed／1 failed，13.4 分鐘**；`artifacts/frontend/pm-final/playwright.json`。唯一失敗是執行中已載入的 PM03 舊斷言仍期待兩個建議，產品與測試已依深化追問規格改為三個；最後定向驗收另記，不將該輪宣稱全過。
- 最終定向回歸：**13 passed，2.2 分鐘**；`artifacts/frontend/pm-final-targeted/playwright.json`。涵蓋更新後 PM03、全部新情境、兩項新增焦點競態、說明更新失敗重試、完整／三步回答、技術展開、原文與來源往返。合併未受後續修改影響的完整回歸，現有 **81 個情境均有通過證據**，沒有宣稱重新全跑 81 項。
- 最後 `node --check` 與 `git diff --check` 通過。前端靜態檔直接由主機服務提供；Python／Prompt 已重建映像並重開 worker。原產品資料與對話保留；沒有新增依賴、修改認證或安全設定。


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

## 產品閱讀改善驗收（2026-11-15）

本節是 spec.md §17 的產品化驗收，與上節 Batch-Console 歷史結果分開。開始前依使用者授權建立 checkpoint commit `f9128db`；其後實作差異尚未另行提交。沒有新增依賴、推送或發布。

### 回歸與驗收中發現的問題

- 完整 Python：`pytest -q -p no:cacheprovider --basetemp C:/Users/fanny/AppData/Local/Temp/pua-product-full-20261115`，146 passed，214.06 秒。後續新增內部 claims 錯誤行號分支，兩個參數化案例通過；不是重跑全部 147 項。初次遇到既有 pytest 暫存目錄權限問題，改用本輪獨立暫存區，未更動權限。
- 已通過選取節點優先、完整集合、兩 session 上限、排隊問答、取消、敏感來源、未提交／新 commit 去敏文件、舊格式及逐項證據錯誤拒收測試。閱讀標記、逐步 claims、首屏、流程、就近引用各有先失敗後通過的實作紀錄。
- 第一輪完整可見 UI：42 passed、2 failed；`artifacts/frontend/product-full`。修正舊格式 fixture 仍繼承新 reading 的矛盾，以及引用增加後 selector 過廣；重試測試改等實際 HTTP 回覆，避免以五秒預設當服務時限。
- 技術版本測試先觀察到 Vue 2／3 和 PostgreSQL 15／16 被合併，修正為同義名稱去重但版本分開。準備狀態移出收合區時曾誤刪 nodeStatus，已還原；失敗產物保留於 product-final-targeted。
- 真實第二題畫面顯示一般回答因 verification 被誤判變更計畫、流程被收合；修正判斷只看 candidates／impact。對應受控測試 P21 與最終真實快取畫面補驗。

### 真實環境與查證邊界

- 目標 `C:/ivy/code/personal-accounting-app`，固定 commit `85550ae8b7fb1c620f8e05d71d9da62886030474`；108 份已索引文字、8 份排除。新版本輪模型概述產生 6 個功能，共 530 節點；歷史 533 不是本輪分母。
- 正式 HTTP／Docker／gpt-6.1-sol，推理程度為環境預設（null）；可見 Playwright、單一瀏覽器旅程，僅以受控 picker 取代原生 OS 選檔。沒有呼叫記帳應用、交易、銀行或外部 AI 服務，也未執行目標程式。
- 來源掛載 `/repository` 的 RW=false，容器根目錄唯讀。目標原有 `.gitignore` 修改及 `.context-compactor/`、`.context-memory/` 未追蹤目錄保留；驗收前後另核對 HEAD 與 status。
- 初次 cold1 旅程因測試控制等待而中止，接續控制時遇原排隊問題未結束而被拒絕；保存 interrupted-cold／resumed，不當通過樣本。正式冷資料另用 `pua-product-20261115-cold2`。
- Token 遙測未知；只有節點數、模型回合、各階段時間及快取計數可量測。未重測 Batch-Console 三輪 ≤600 秒，不將其門檻套給記帳專案。

### 六題閱讀與當前來源核對

| 題號 | 人工核對的結果與來源 |
| --- | --- |
| Q1 | 回答個人記帳用途、收支／AI／查詢維護及閱讀順序。經 `/api/source` 重讀產品規格 3–7、README 32–35，與文件定位一致，未宣稱畫面已執行。 |
| Q2 | 明確區分文字解析、可編輯預覽及代入存檔。重讀產品規格 135–146、aiQuickAdd.ts 271–303／350–395、transactions.ts 490–550；解析回傳建議，存檔逐筆寫入且後處理回饋。前端排除與可能部分寫入均有保留。 |
| Q3 | 不接受銀行同步前提；用文件已知記帳方式支持回答，明示搜尋不到不能證明不存在，沒有將未知能力宣稱不存在。 |
| Q4 | 重讀 index.ts 133–138、transactions.ts 490–550／553–620／721–744，核對驗證、分類、寫入及 AI 回饋方法，名稱、固定 commit 與行號相符。 |
| Q5 | 重讀 aiQuickAdd.ts 366–415、aiFeedback.ts 72–127、main.ts 1–5，核對 needsReview 可被規則覆蓋、accepted／corrected／missed_by_ai 回饋，以及入口只載入 App.vue。建議區分確認政策、存檔條件及相容性，未捏造被排除前端的精確修改方法。 |
| Q6 | 恰三個 recommendations：定義規則、對齊前後端、驗證取消及重試，延續 Q5 且保留前端位置未知及部分成功風險。引用範圍與前面已重讀來源一致。最終介面將精簡追問的補充查證收合，重要風險仍直接顯示。 |

所有來源核對皆走受控固定 commit API，未打開被排除的 App.vue 或機密；來源摘錄不另保存整包 repository。

### 全量與快取量測

- cold2 全量成功 **530／530**，失敗與待處理均為 0；含六題問答的選取至全量完成為 **1,593.841 秒**。概述可用 124.276 秒，第一批主要功能／本次選取的 AI 功能可讀 264.943 秒；選取發生於 124.580 秒。
- 來源文字總量 607,651 bytes；模型回合共 **26**：概述 1、準備 19、問答 6。全部使用 gpt-6.1-sol／環境預設程度，token 未提供。準備過程 12、3、2 個節點曾未通過逐項驗證，均在下一回合補齊；成功結果保留，未放寬引用驗證。
- 真實功能選取發生在第一輪準備中，而該功能本來即屬主要功能集合；這輪可證明等待／可讀時間，不能獨立證明相對其他排序加速。選取排序的因果驗證由受控派送測試負責。瀏覽器記錄 prepare 請求時刻，未提供逐節點模型開始事件，不將排隊文案當單節點實際開始時間。
- 初次完整旅程通過全量、來源、五尺寸操作後，在快取時限斷言失敗：含 trace 錄製負載重開 **11.269 秒**。後續含 trace 的 11.799／11.073 秒也保留，沒有算通過。
- 最終啟動避免無變更圖譜重寫；說明 JSON 保留同一 UTF-8 格式，以 bytes 解碼避免大型文字的換行轉換掃描。曾試驗模型清單與快取載入重疊，無實測收益而移除；不引入新背景工作或快取格式。
- 最終完整重開計時在 trace 錄製開始前完成，兩次為 **7.221 秒、8.215 秒**，均含 Docker worker 啟動、目前模型清單、對話及全部說明載入；模型回合均從 26 到 26，新增 **0**。證據為 `artifacts/productization/layout-measured/warm-verification.json` 與 `layout-verified/warm-verification.json`。這兩個腳本其後分別遇相對 URL、根目錄無麵包屑按鈕的驗收腳本錯誤；暖快取量測獨立有效，不宣稱整份腳本已通過。
- `layout-position/findings.json` 完成五尺寸流程、方法、摘錄、完整來源往返及重整後六則對話還原。看圖另發現 390px 深圖切問答的頁面捲動問題，現已修正並完成下方「最終交付核對」的實測及視覺補驗；保留原始結果，不只憑腳本 passed 判定視覺品質。

| 題號 | 送出至完成秒數（HTTP 回覆） | 排隊秒數 | 模型服務秒數 |
| --- | ---: | ---: | ---: |
| Q1 | 156.350 | 139.810 | 16.415 |
| Q2 | 159.874 | 134.647 | 25.009 |
| Q3 | 172.823 | 140.648 | 32.018 |
| Q4 | 178.515 | 128.057 | 50.192 |
| Q5 | 196.028 | 160.923 | 34.763 |
| Q6 | 172.493 | 152.854 | 19.379 |

時間以原始 answers.json 為準；一般提問可排在當前兩個說明回合後，並不保證送出後 30 秒內完成。本輪冷資料量測早於暖啟動讀取優化；沒有把它稱為最終版冷啟動 SLA 或新一輪冷測。

### 同來源基線比較

基線取 checkpoint `f9128db` 的原始碼，以同一依賴映像建立獨立 runtime；兩版依序執行，使用相同來源 commit、108 份文字／607,651 bytes、gpt-6.1-sol／環境預設、全新隔離 volume 及相同六題。524 個靜態節點與 842 條靜態關係完全相同；各自重新生成的 6 個功能對照略有差異，總節點皆 530，總邊數分別 915／916。每版只有一次完整冷樣本，不能推算穩定加速倍率。

| 量測（秒） | 基線 f9128db | 新版 cold2／最終暖啟動 |
| --- | ---: | ---: |
| 概述就緒 | 88.623 | 124.276 |
| 指定 AI 功能選取時刻 | 88.982 | 124.580 |
| 指定 AI 功能可讀時刻 | 827.913 | 264.943 |
| 選取至可讀 | 738.932 | 140.363 |
| 530 節點全量完成（含六題） | 1,111.126 | 1,593.841 |
| 模型回合（概述／準備／問答） | 1／18／6 | 1／19／6 |
| 完整暖重開，計時期間不錄 trace | 3.987 | 7.221／8.215／最終 3.505 |
| 暖重開新增模型回合 | 0 | 0／0／0 |

本次觀察到指定功能更早可讀，但冷全量及概述較基線慢；新增逐項證據增加產出，單次模型執行亦有變動，不能據此隔離各項成本。這是閱讀品質與等待時間的實際取捨，沒有減少節點、放寬驗證或宣稱整體加速。新版暖重開三次均符合 ≤10 秒門檻，但數值變動明顯，不由單次 3.505 秒宣稱穩定快於基線。

基線原旅程 `baseline/findings.json` 通過；其中含 trace 暖重開為 4.478 秒，另以與新版相同的無 trace 計時取得上表 3.987 秒。基線六題 HTTP 完成耗時依序為 106.531／124.534／133.801／121.076／147.283／119.420 秒。原始紀錄與比較摘要位於 `artifacts/productization/baseline/`、`baseline-warm/warm-verification.json`、`comparison.json`；新版 cold2 原腳本的暖時限失敗仍保留，未改寫成整體 passed。

### §17 情境對照

| 規格情境 | 證據入口（受控與真實證據分開） |
| --- | --- |
| P01 | `test_reading_separates_document_support_from_static_code_and_project_gaps`；真實六個功能、Q1／Q2 的程式／文件／未確認標記。 |
| P02 | `test_committed_safe_document_does_not_release_excluded_source` 與 updates 回歸；只使用合成去敏文件，沒有放行 App.vue。 |
| P03／P04 | 六題原始 answers.json、逐題人工來源核對；UI P21／P22 檢查一般流程與三步追問。 |
| P05 | explanation_batches 選取優先與前置成員、完整集合及錯誤節點測試；真實第一輪選取及六次排隊／服務時間。 |
| P06 | cancel／批次部分失敗與原子保存回歸；真實全量補試後 530／530。 |
| P07 | UI P17／P20 與五尺寸總覽；技術預設收合、同義大小寫去重、版本保留。 |
| P08／P09 | UI P18、既有核心邊／密集群組測試；真實文件流程無強加方法，程式流程可達 createBatchTransactions，來源返回位置與焦點。 |
| P10／P11 | UI P19／P20、D03 長舊格式及無效 claims 來源測試；真實引用、commit／行號與完整來源返回。 |
| P12 | 通知／未讀、鍵盤、長來源、地圖返回回歸；真實 Q1 通知與五尺寸閱讀，P23 補窄版深圖切問答。 |
| P13 | model／reasoning、舊 worker／批次、保存對話回歸；真實快取零新模型回合與六則對話重整還原。 |
| P14 | 既有來源安全／固定 commit／越界及敏感內容測試、Docker 唯讀掛載；成功 ID 集合與 530 個必要節點完全相等。 |

原生 OS 選檔、實體手機、所有實體螢幕尺寸及真實 IME 輸入不在本輪完成宣稱中；既有受控 composition 事件測試仍保留。這些限制不以截圖或替身模型通過替代。

### 最終交付核對

- 最終可見 UI 完整回歸 **48 passed，6.6 分鐘**；`PUA_UI_RUN=product-final`，產物 `artifacts/frontend/product-final/playwright.json`。包含舊 fixture 修正後回歸及 P17～P23；測試期間切換頁面曾產生伺服器寫入已中斷連線的日誌，未造成斷言失敗，沒有為此修改無關 HTTP 實作。
- 最後快取讀取修改另跑 `test_reopen_same_commit_reuses_overview_without_indexing`、`test_batch_http_entry_and_reopen_reuse`，**2 passed，3.55 秒**。13 份 JavaScript 通過 `node --check`，Python compileall 與 `git diff --check` 通過；較早完整 Python 與增補測試結果如前述，不重複加總。
- 最終真實旅程 `artifacts/productization/layout-scroll-final/findings.json` **passed**、頁面錯誤 0；使用最終映像新建 worker，完整暖重開 **3.505 秒**，26→26 模型回合，全部 530 個快取可用，重新整理還原六題。計時先於 trace，證據為同目錄 `warm-verification.json`；五尺寸操作其後才開始錄製。
- 五尺寸的總覽、文件／程式流程、密集圖、方法說明、引用、來源、問答／變更／三步追問已完成操作並保存 60 張畫面。實際檢視先前有效的五尺寸總覽與寬版閱讀，再檢視最終五尺寸 AI 密集圖及窄版問答、變更、追問、總覽、流程、引用與來源。完整展開圖可捲動、拖曳與縮放，節點、線及標籤分離，沒有以隱藏必要實作解決密度。深圖切問答的根頁捲動修正已由 P23、真實 scrollY／輸入區位置斷言與 390px 截圖共同確認。
- 最終映像 `sha256:f242406df85e4dced1902e2c689008987379615960f320c43093320900d3752a`；app／web／prompts 共 50 個產品檔案與 host SHA-256 完全一致，見 `artifacts/productization/final-product-image.json`。
- 目標 HEAD 與原有 status 維持不變，來源與容器根目錄唯讀，見 `artifacts/productization/source-final-verification.json`。未修改或執行目標專案，未讀取被排除來源，未增加依賴。
- 本輪 8772／8773 worker 已經正式 leave API 停止，測試 server 與 Playwright fixture 均已結束；8767／8772／8773 無監聽。原使用者 worker `pua-web-session-477048bd1f5c`、所有原有與測試資料 volume、登入資料及驗收產物均保留。
- T00～T07 完成；規格情境已保存於 spec.md §17，實作與驗收紀錄已移入正式文件，依使用者指示移除 task.md。實作差異保留於工作樹，前置 checkpoint `f9128db` 之後未另行 commit／push。


## 2026-11-16 產品體驗調整

本節記錄本輪 T00～T09；前面的產品化及準備改善紀錄是歷史證據。行為與驗收權威為 spec.md §17.5；原始失敗產物保留，最終結果與限制以下列紀錄為準。

### 本輪已執行的驗證

| 驗證 | 實際結果與證據 |
| --- | --- |
| Python 完整回歸 | **150 passed，172.20 秒**；`artifacts/experience-20261116/pytest.xml`。 |
| 最後後端增補 | `test_conversations.py test_web.py test_runtime_policy.py` **34 passed，43.82 秒**；`pytest-last.xml`。之後排隊快照／同 ID 防重測試 **1 passed，0.46 秒**；涵蓋唯讀對話、死亡中斷、單項更新原子保存與能力相容，不與全套數量相加。 |
| 答案／來源定向 Playwright | `artifacts/frontend/experience-t02-final/playwright.json`：**3 passed，39 秒**；五步完整、三步先行與共用引用。 |
| 圖譜／更新定向 Playwright | `artifacts/frontend/experience-t03-t06/playwright.json`：**5 passed，59.3 秒**；功能聚焦、來源定位、A11 舊文更新失敗／重試、指定回答影響圖與前景優先。 |
| 完整受控 UI 回歸 | 可見 Chromium、單 worker、slowMo 700，實際 HTTP／SQLite／固定 commit 來源與受控模型；`artifacts/frontend/experience-full/playwright.json`：**49 passed、5 failed，8.3 分鐘**。3 項為可編輯草稿的新規格，1 項為聚焦後導航線數改變，均更新舊斷言；另 1 項找到未保存的失敗請求被恢復歷史覆蓋的產品缺陷，已修正為先確認 message ID 是否保存，再接回，保留原問題供重試。原失敗產物保留。 |
| 最後受影響情境 | `artifacts/frontend/experience-final/playwright.json`：**9 passed、1 failed，2.5 分鐘**；忙碌重整、草稿、定位、指定／歷史回答影響圖、重名降檔案與限定符號、五尺寸恢復、三種分析中切換、原位重試均通過。密集圖重整失敗的 trace 顯示 `modules/models.js` 載入發生 Chromium `net::ERR_NO_BUFFER_SPACE`，當次產品未啟動，另以新瀏覽器重驗同一情境，不把失敗改寫成成功。 |
| 密集圖最終重驗 | `artifacts/frontend/experience-geometry-final/playwright.json`：**1 passed，59.5 秒**；同一情境新瀏覽器完成 0／1／9／25 功能、三尺寸、縮放、不重疊、原始 CALLS、聚焦導航與兩尺寸對話框。 |
| 靜態檢查 | app.js、chat／details／formatting／graph／project、frontend.spec、兩份 product acceptance 及 preparation acceptance 共 10 份 JS 語法檢查與 `git diff --check` 通過；只有既有換行提示。 |

### A01～A15 對照

| 情境 | 本輪證據 |
| --- | --- |
| A01～A04 | 受控忙碌重整、composition／草稿／原位重試、位置恢復與跨專案取消；後端同 ID、等待快照與死亡中斷。Batch 與記帳真實第二題重整均保留草稿、原問題及歷史，完成後只出現一次。 |
| A05／A06 | 受控五步／三步、共用引用與舊格式；Batch 上傳至保存八步完整可見、兩次三步追問；記帳解析至存檔五步與三步追問。兩專案逐項摘錄、commit、來源返回與焦點均由 Playwright 操作。 |
| A07／A08 | 受控重名、無歸屬、循環與關係回歸；真實 AI 聚焦／展開與五尺寸密集圖。confirmUpload、parseQuickAddRequest 本地定位均零模型請求。 |
| A09／A10 | 受控優先排程、失敗／取消與完整集合；Batch 真實部分快取、排隊讓行、完成後續備；三個獨立冷資料與暖快取符合門檻。 |
| A11 | 受控單項更新失敗／保留原文／重試；legacy-recheck 真實更新一次、其餘 242 筆快取雜湊不變。 |
| A12／A13 | 受控指定回答、重名、計畫新增及歷史 commit 不猜配對；Batch CSV、假失敗移除及下傳移除三題影響圖，分類與原答案一致且能返回。 |
| A14 | 受控首頁、切換、模型與助理；兩專案五尺寸長內容、真實未讀通知，記帳另完成流程／方法／來源／密集圖／長回答位置驗收。 |
| A15 | 固定 commit、來源政策、模型與版本相關回歸；真實使用 gpt-6.1-sol／預設，產品映像核對、唯讀掛載及來源原有差異核對見下文。 |

### 續作問題與修正

- 最初服務命令在建立程序前被拒，早期一律歸因「自動審查」並不精確；診斷、YOLO 設定恢復與預防方法見下節。之後 managed PTY 已正常完成真實驗收，不再列為待使用者授權的阻塞。
- 舊 worker 同步 conversation 把自身標為 active work，造成無限輪詢；修正同步相容入口排除自身後，conversation／workspace_cancel **22 passed，24.10 秒**（pytest-legacy.xml）。
- 空資料曾被標成「0／0 已完成」。UI 改以有效 commit 且索引完成為前提；效能腳本驗證非空必要集合精確相等。baseline2 的 **2.214 秒／passed=true 無效**，原檔保留。
- 冷狀態與忙碌重整／前景讓行定向 Playwright **3 passed，54.0 秒**（artifacts/frontend/experience-cold-state）。
- 舊基準 baseline3 僅 244／246 完成；getTaipeiDateTimeParts 來源驗證失敗，檔案彙整也未完成。新版修正前 cold1 到 600.234 秒只有 201／243 完成，均不計通過。
- 發現 prepare 在 explicit claims 非空時丟棄摘要的 evidence；先以有效與越界摘要來源兩案重現，再保留摘要來源共同驗證。直接相關 **4 passed**；相關回歸 **55 passed／2 setup errors**，後兩項為既有 pytest 暫存目錄 WinError 5，換用全新 workspace 暫存目錄重驗 **2 passed**。證據 pytest-summary-sources.xml、pytest-source-regression.xml、pytest-source-temp-recheck.xml。對應 Playwright A05／A06、B04／B05 **2 passed，42.6 秒**（experience-summary-sources）。
- legacy 首試讀整份快取超過 Node spawnSync buffer，尚未刷新；改在容器內計算逐筆雜湊後通過 legacy-recheck。Batch 首試未展開 technicalDetails 就點來源，測試超時；修正操作及等待 promise 清理後 batch-journey2 通過。兩次失敗保留，未當成產品缺陷或成功紀錄。
- 重新整理中止原 HTTP 連線時出現既有 ConnectionAbortedError 日誌；保存與重連結果正確，未擴大修改 HTTP 實作。

### Codex 命令政策診斷與恢復（2026-11-16）

本節取代前文對 `blocked by policy` 一律稱為「自動核准審查拒絕」的歸因；原始拒絕及無效量測仍保留。

- **本機事實**：目前工作階段資料記錄 Codex `0.169.0`、`approval_mode=never`、沙箱 `disabled`。使用者 config 的審查者為 `auto_review`，但使用者規則檔只有 allow，未找到可解釋本次拒絕的具體 forbidden 規則；本機日誌未提供這次審查理由。
- **版本原始碼**：[exec_policy.rs](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/exec_policy.rs#L824) 的內建危險命令分類會在 `never` 下回 Forbidden，`on-request` 下回 Prompt；Other 分類使用泛稱 `blocked by policy`。所以此訊息本身不證明經過模型自動審查，也不表示 Docker／目標專案權限失敗。
- **觸發條件**：[Windows 分類器](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/shell-command/src/command_safety/windows_dangerous_commands.rs#L97) 對不能獨立拆解的 PowerShell 文字，會檢查 URL 與程序／ShellExecute 啟動字樣。被拒的複合重啟命令同時含本機 HTTP URL、變數與 Start-Process；一條僅讀官方原始碼、搜尋該字樣的診斷命令也在建立程序前被拒，與該保守分類機制吻合。沒有為定位問題而實際執行危險操作，亦未改寫拒絕命令繞過檢查。
- **設定已還原**：先前曾改成 on-request／user，使用者明確要求保留 YOLO 後，已撤回本輪新增的 approval_policy，並還原 approvals_reviewer 為 auto_review。TOML 解析及其他設定雜湊核對通過；目前會話維持 never／disabled。未修改命令規則、會話資料庫或 Windows 安全設定。
- **已通過啟動驗證**：改用工具管理的前景 PTY 啟動既有 `tests.live.preparation_server`，保留可觀察的程序生命週期與 Ctrl+C 正常清理；不再使用分離的背景程序及複合停止／重啟腳本。8772 服務、真實 Docker worker 與 Playwright 已完成基準、三輪冷／暖測試及單項更新；各服務可由工具 session 正常停止，未再要求核准。這是減少背景程序操作的替代方案，未修改拒絕規則或安全設定。

防止同類問題延誤的處理順序：

1. 長時間驗收前先核對有效工作階段權限，再啟動一次最小必要入口；正常讀寫成功不代表背景服務命令一定會放行。
2. 依使用者偏好保留 YOLO；本機測試服務優先採工具管理的前景 session，啟動、健康檢查、測試及正常停止各自保有清楚的結果。`never` 不能保證所有命令執行；不因一次拒絕直接修改全域權限。
3. 拒絕發生後保存動作、時間、呼叫 ID 與原始錯誤，先區分建立程序前的 Codex 拒絕、PowerShell 執行原則、Docker 或應用程式錯誤；不重複要求同一份文字授權，不把被拒命令改寫成間接執行。
4. 先評估能減少風險且仍完成任務的替代方式。若沒有可行方式，再依具體拒絕原因使用正式核准入口或交由客戶端支援；不反覆重試同一命令，也不以編碼或間接執行規避拒絕。

### 本輪正式效能結果

同一修正後映像（source-fix-image.json）、固定 Batch commit、模型 gpt-6.1-sol／環境預設；每輪使用全新資料 volume，依序執行，沒有同時進行其他模型測試。每輪以 Playwright 從選取專案開始，完成集合須與該輪全部必要節點精確一致。

| 輪次 | 全部節點 | 冷啟動（秒） | 概述可讀（秒） | 指定功能可讀（秒） | 暖重開（秒） | 暖模型增加 |
| --- | --- | --- | --- | --- | --- | --- |
| finalcold1 | 243／243 | 554.244 | 125.080 | 164.816 | 3.522 | 0 |
| finalcold2 | 244／244 | 531.835 | 117.378 | 156.580 | 3.516 | 0 |
| finalcold3 | 244／244 | 532.999 | 117.397 | 156.125 | 3.521 | 0 |

- 三輪均符合全量 ≤600 秒、暖重開 ≤10 秒且零模型呼叫；237 個靜態節點集合一致，模型功能分組為 6／7／7。第二輪一項來源驗證失敗後由既有流程重試成功，其事件保留，不將首次失敗抹除。
- 證據：artifacts/experience-20261116/performance-final.json，各輪 result.json、project.json、answers.json、timings-cold.json、timings-warm.json、overview.png。三個樣本不計算 p95。
- 舊後端基準搭配本輪相同前端入口：632.111 秒僅 244／246 完成；不能把它當有效全量時間計算加速比例。指定功能可讀時間為 240.062 秒。
- 舊基準概述 100.986 秒，比本輪 117～125 秒早；本輪指定功能則提早約 75～84 秒可讀。模型回合與功能分組有變動，單次基準不足以隔離概述成本；沒有宣稱概述加速。核心功能優先已改善首次深入閱讀等待，未減少必要節點或放寬來源驗證。
- 舊格式單項更新：legacy-recheck 通過，1 次模型呼叫，只替換指定功能；其他 242 筆快取完整雜湊一致。舊格式由隔離複製的真實回答移除 reading 形成，與自然產生的歷史格式區分記錄。

### 真實產品旅程與人工閱讀

所有路徑相對 artifacts/experience-20261116；Playwright 使用可見 Chromium、真實 HTTP／Docker／模型，固定 picker 只替代原生 OS 選檔。

| 旅程 | 結果與條件 |
| --- | --- |
| batch-journey2 | 九題完成、頁面錯誤 0。由完整真實快取隔離副本移除 46 筆形成部分資料：197→243；Q1 排隊 43.142 秒，在本回合後先回答，再準備其餘 40 筆。Q1 送出 5.534／完成 75.428 秒，Q2 75.475／234.855 秒；重整保留草稿、只完成一次。三種變更影響圖、兩次三步追問、五尺寸及暖重開 4.600 秒通過。 |
| batch-boundary | 人工發現九題中的 Q5 對宿主外部行為說得太絕對；補強 chat 條件規則後，以新 worker／新對話重問。回答明示「本版未內建」與「宿主是否處理尚未查證」，限制只說一次，引用 review.js:1–6。單題及五尺寸旅程 passed，暖重開 4.535 秒。 |
| accounting-journey | 最終 chat 邊界修正映像執行六題新問答，全部完成、頁面錯誤 0；第二題忙碌重整恢復，銀行同步問題沒有把搜尋無結果當不存在證明。五尺寸與暖重開 5.242 秒通過。使用同 commit 的 530 筆舊真實快取隔離副本，不是新冷測；來源見 accounting-cache-origin.json。 |
| accounting-layout | 保存上述六題後重開，暖啟動 4.017 秒；五尺寸共 60 張畫面，實際操作文件／程式流程、createBatchTransactions、縮放、摘錄、完整來源、焦點／圖位置返回及長問答。所有斷言通過、頁面錯誤 0。 |

- Batch Q2 預設完整顯示確認、預覽、流水號、completeUpload、保存佇列、IndexedDB 完成後發布資料、結果及完成回饋。抽查固定 commit 的 UploadView.vue:176–222、persistence.js:29–64 支持關鍵順序。
- CSV 分析使用 SearchView 的 result.items 與 Workbench 的 filtered，沒有以原始全部 batches 當角色可見資料，未假造既有匯出檔案。移除 fail 分支保留 catch／finally、儲存失敗重試及轉送既有行為；移除下傳只移除操作入口，保留歷史 download 資料與共用流程。已核對實際來源及三題影響圖文字。
- 記帳 Q2／Q4 完整解釋解析與存檔分離、使用者確認、類別與逐筆保存及回饋；明示 App.vue 被排除。Q3 僅說未取得銀行同步支持證據，保留外部或排除來源未知。Q5 區分必改規格、可能改後端及未查證前端；Q6 保留三步與前端缺口。
- AI 圖譜第一次在 1366×768 聚焦為 6 個卡片、高 666px，展開後 9 個卡片、高 1265px；其餘尺寸保留使用者展開狀態。1600×900 展開高度也是 1265px；先前評估為 13790px，但功能分組／快取版本不同（當時 533、此輪 530 節點），不作等集合效能倍率。完整索引仍保留，補充關係與本地定位可達其他節點。
- 模型 timings 與暖重開區間核對，Batch 與記帳旅程暖重開新增模型回合均為 0；冷／暖正式門檻另見上表。
- 原生 OS 選檔、實體手機與真實 IME 不在本輪完成宣稱；受控 composition、五 viewport 及固定 picker 後的完整流程已驗證。失敗重試／死亡中斷使用受控故障，不冒稱真實模型服務發生同樣故障。

### 最後引用修正與交付核對

- 人工來源抽查發現 accounting-journey Q2 的 API 範圍落在相鄰錯誤處理；只補 Prompt 後 accounting-citations 的 UI 雖通過，引用仍偏移，故不計語意通過。原始回答保留。
- MCP read_source 新增可選 numbered=true，僅在模型要求時附逐行標號；原始 text、預設輸出、來源白名單、200 行／16000 字限制及證據紀錄不變。實際 stdio 測試先失敗，再驗證非首行起點、空行與截斷終點；tools／runtime_policy **18 passed，9.56 秒**（pytest-numbered.xml；Red 見 pytest-numbered-red.xml）。
- accounting-numbered 使用最終映像、新 worker／新對話重問原題，問答與五尺寸旅程 passed、頁面錯誤 0。解析引用 index.ts:87–98、存檔引用 :133–138 已逐行核對，涵蓋路由、登入驗證與實際呼叫；完整流程及外部／排除來源界線仍保留。暖重開 5.598 秒，新增模型回合 0；accounting-warm-verification.json 亦核對六題旅程與 layout 的暖啟動皆零新增回合。
- 最終映像為 sha256:0d59eb13ee03cbc67ec3148381a9f0da07312e859ef6842b82cbb1d7c96b0eb8，51 份 app／prompts／config／web 與主機雜湊一致（final-image.json）。三輪冷測使用較早的 source-fix-image；之後差異只有 system.md 的 chat 規則與 tools.py 可選標號，準備排程、來源群組、預設原文、驗證及前端均未再改，沿用未受影響的冷測結果，未冒稱最終映像重跑三輪。
- 已實際閱讀 Batch 上傳完整答案、三種影響圖與各題文字；檢視 Batch 390px 總覽／流程、1100px 說明、1366px 問答、1600px 影響圖。記帳已閱讀六題及修正後答案，檢視 1366px 聚焦流程、1600／1780px 展開圖、1100px 完整來源、390px 變更與三步追問；沒有以腳本 passed 代替人工閱讀。
- 兩個被分析專案的 HEAD、status 與 tracked diff 雜湊均保持原樣，來源及容器根目錄唯讀（source-final-verification.json）；未修改或執行目標專案、未讀排除來源、未新增依賴、未 commit／push／部署。
- E01～E07 分別由 T01 恢復、T02 完整答案、T03 聚焦圖、T04 優先準備、T05 單項更新、T06 回答影響圖、T07 入口精簡處理；A01～A15、必要效能及真實旅程完成。T08／T09 結果已移入正式文件，task.md 依使用者指示刪除。
- 最後 JS 語法、Python compileall 與 git diff --check 通過（final-checks.json）；兩個測試 port 8767／8772 無 listener。本輪瀏覽器、前景測試服務與 worker 已正常關閉，只保留原使用者 worker pua-web-session-52751b53c3b4；原有與測試資料 volume、登入及證據均保留。

## 架構整理與原型清理（2026-11-16）

使用者確認收斂後目錄方案及清理範圍後實作。責任及前後對照見 [架構文件](architecture.md#本次目錄調整對照2026-11-16)，行為仍以 spec.md 為準。

### 範圍與相容性

- 拆出 workspace/http、coordinator、cache、readers；保留 `app.main`、`app.web`、`app.web_worker`、`app.tools` 命令及已使用的 Python 入口。web_bridge／folder_picker 保留原位。
- 快取接收明確版本、來源、答案與生成資訊，不依賴 WebProject。既有 JSON 路徑、SQLite schema、prompt／parser／analysis 版本及模型優先序不變。
- 前端 preparation 管回合與重試，UI 透過回呼更新；graph-data 接收資料並回傳投影，不修改圖。閱讀恢復留在 app.js。
- 原有 56 項 UI 情境移至七個 cases 檔，共用初始化留在 helpers；50 段原始測試宣告（含參數化案例）完整搬移，紀錄於 `artifacts/refactor-20261116/ui-split.json`。另外補四項無 DOM 的資料／準備邊界驗證。
- HTML、Dockerfile、pyproject、config、spec、Docker bridge 與選檔程式未變。Workspace／CancelledOperation AST 與原版一致；HTTP 除明列兩個新靜態模組外一致。CSS 僅加責任區段註解，所有規則、值及順序一致。

### 實際驗證

以下路徑以 `artifacts/refactor-20261116/` 為基準，UI 報告另列。

| 驗證 | 結果／證據 |
| --- | --- |
| 原 Python 基線 | 原有 154 項分批通過：132 passed；22 項 setup error 修正執行目錄後 20 passed，再隔離兩項非 Git 目錄案例 2 passed。`baseline-pytest.xml`、`baseline-recheck.xml`、`baseline-isolated.xml` |
| 新增 worker 唯讀入口基線 | 1 passed：真實子程序 `--conversation` 不改 pending／資料庫，`--source` 固定 commit 且不混入未提交內容；`readonly-before-fixed.xml` |
| 原 UI 基線 | 可見 Chromium、單 worker，56 passed，8.3 分鐘；`artifacts/frontend/refactor-baseline/playwright.json` |
| 後端定向 | Python 57 passed，100.73 秒；`backend-pytest.xml`。重整／批次／前景優先 UI 3 passed；`artifacts/frontend/refactor-backend/playwright.json` |
| 前端定向 | 首輪 4 passed／2 failed；本次抽取的變數遮蔽造成說明未更新，修正後受影響 2 passed；`artifacts/frontend/refactor-frontend*/playwright.json`。未放寬斷言 |
| 主機完整 Python | 155 passed，213.48 秒；`final-pytest.xml` |
| 最終完整 UI／資料測試 | 60 passed，8.8 分鐘：原有 56 項 UI＋4 項無 DOM 測試，無 skipped；`artifacts/frontend/refactor-final/playwright.json`。涵蓋五種規格尺寸，並人工檢視窄圖、窄問答及桌面說明截圖 |
| Docker 完整 Python | 155 passed，50.32 秒；網路關閉、容器根目錄唯讀；`docker-pytest.xml` |
| Docker 建置與入口 | `pua-mvp:refactor-check` 建置成功，依賴安裝層均為 cached；CLI／web `--help` 正常，worker 子程序由上述測試覆蓋 |
| Docker 來源隔離 | 新驗證映像實際掛載合成來源唯讀，寫入遭拒，外部索引保存成功，來源 HEAD／狀態／內容不變；`docker-readonly.json` |
| 靜態核對 | Python AST、所有正式 JS／UI 腳本語法、Workspace AST 等價及受保護檔案核對通過；`static-checks.json`、`extraction-checks.json` |

- Docker 驗證映像 ID：`sha256:7a7ad2e44ce3dc56cb0868f9b15896d6d6a45f735045eea5c5159d2ed3ae3614`。既有 `pua-mvp:local` 與使用者服務未被替換或重啟；要使用新程式仍依 README 重建正式本機映像並重啟服務。
- 此輪為結構相容性驗證，模型使用既有替身；未重新執行真實 SDK 問答或冷／暖效能量測，不將歷史模型結果冒稱本輪結果。
- Python 基線首次錯誤是執行命令未先建立 basetemp 的父目錄；補驗兩項失敗是把無效 Git 路徑 fixture 放在本專案 Git 範圍內，改用專案外暫存區後通過。新增子程序測試首次遇 Windows 預設輸出編碼，測試環境明確指定 UTF-8 後通過。均未修改產品行為來遷就測試。
- 重整／取消時的 HTTP ConnectionAbortedError 在基線及重構後均可觀察；它來自已中斷的瀏覽器連線，未因此修改無關錯誤處理。
- 全套通過後僅修正 CSS 區段註解的標點與位置，去除註解後再次核對原有規則和值完全一致，未重跑無受影響的 UI。

### 清理與限制

- 已移除 `prototypes/project-reading/` 五個版控歷史檔案及空目錄；正式程式／測試／Docker 均無依賴，歷史可從 Git 查回。
- 已清除 app／tests 範圍內 59 個 `.pyc` 及六個空 `__pycache__` 目錄；未清理虛擬環境、artifacts、docs、工具資料或 Docker volume。
- 清理複合命令曾在建立程序前收到 `blocked by policy`，未執行；依既有診斷規則改用明列檔案的刪除與空目錄刪除完成，未修改政策或使用其他 shell 隱藏刪除範圍。
- `.pytest_cache/` 起初遭 Windows 拒絕存取；後續依使用者授權，透過 Windows UAC 管理員程序修復該目錄後完成清理。原擁有者為 `CodexSandboxOffline`，DACL 停用繼承，僅允許擁有者、SYSTEM 與管理員存取，因此目前帳號 `fanny` 無法讀取或刪除。
- 已確認快取不是連結，逐項清除五個快取檔案與三個空目錄；驗證 `.pytest_cache/` 不存在、專案根目錄 ACL 與處理前一致。未修改系統政策或 PowerShell 執行原則。證據見 `artifacts/refactor-20261116/pytest-cache-acl-before.json`、`pytest-cache-cleanup.json`。
- 清理完成後移除已結案的 `task.md`。本次僅處理快取與紀錄，沿用上列仍有效的測試結果；pytest 可在日後執行時重建快取。

## 第二輪評估建議實作（2026-11-16）

- 依使用者指定 session `01a1e36a-359a-7fe1-8b51-d58c7cfcdff5` 最後六項建議實作；行為及驗收以 spec.md §17.6 R01～R06 為準。保留開始前的架構整理差異，本輪不委派、不安裝依賴、不 commit 或部署。
- 候選來源／符號錯誤回饋同一模型對話，最多一次修正並完整再驗證；原回合最多180秒、修正最多90秒。新檔案與方法留在建議，排除來源留在限制，不放寬來源驗證。
- 一般問答不再修改概述狀態；重開時可由既有成功概述修復舊失敗狀態。背景準備縮小群組，回答後保留10秒追問空檔。
- 功能／影響圖收合全域概述，先呈現分類與圖，候選詳情可選取或展開。匯入關係合併呈現並保留符號／別名；舊索引無該欄位時明示缺口，不強制重建。精確相同來源不重列；一般答案以同版本、具名且唯一的來源配對提供方法定位及返回回答。

### 自動化與真實問答

| 驗證 | 實際結果／證據 |
| --- | --- |
| Docker 完整 Python | 161 passed，42.92秒；`artifacts/round2-fixes/docker-python.xml`。之後候選回饋安全原因等定向7項通過；批次上限改16後34項通過。 |
| 主機 Python | 全套159 passed／2個CLI舊狀態斷言失敗，依R02更新後定向7項通過；首次預設暫存目錄遭WinError5，改用專案外新暫存目錄，未改ACL。 |
| 完整 Playwright | 65項首輪63 passed／2 failed；一項舊斷言仍期待重複來源，另一項匯入展開仍重列commit。修正後相關情境均重跑通過；不是一次65 passed的全套結果。證據：`artifacts/frontend/round2-full`、`round2-final-targeted`、`round2-final-display`。 |
| 新情境 | 修正候選後只保存一次回答、失敗題不污染概述、16筆匯入保持底層完整、來源去重、一般答案唯一方法配對與來源／回答往返、10秒立即追問空檔均通過。 |
| 視覺檢查 | 已實際檢視桌面真實影響圖與方法定位，以及最後390px影響圖；分類與首張候選卡片在可視區，詳情可達。 |
| 真實 SDK 新增／刪除／方法 | personal-accounting-app 固定 commit `85550ae8b7fb1c620f8e05d71d9da62886030474`，gpt-6.1-sol／預設：CSV新增155.010秒／6候選，移除AI150.053秒／13候選，createBatchTransactions說明36.781秒。三題皆完成、概述保持完成、頁面錯誤0，影響圖／方法定位及返回通過。 |

- 真實問答使用舊評估真實快取的獨立volume複本，不當作冷啟動；本次模型直接生成合法候選，未觸發修正。修正與失敗情境由後端及真實HTTP的受控模型覆蓋，不冒稱真實服務曾回傳同樣故障。
- 已閱讀三題回答及候選：新檔案留在建議，App.vue排除限制保留，移除AI沒有要求刪歷史資料。證據：`artifacts/round2-fixes/live-answers.json`、`live-errors.json`、`live-impact-0.png`、`live-impact-1.png`、`live-method.png`。
- 首次每組8個的冷測未達門檻：600.167秒完成194／245，51待處理、0失敗。16個搭配600行／32000bytes亦未達門檻：600.291秒完成239／245，6待處理，一項驗證錯誤已重試成功。兩者不計通過；縮小來源額度增加了回合，最終保留每組最多16個、恢復原有1200行／64000bytes，核心功能仍最多4個，兩個獨立背景session。

### 最終冷／暖效能

固定 Batch-Console commit `108c62653a306cf8ca67c6a6031707c44b014c9a`、gpt-6.1-sol／預設，三個新volume依序執行，期間沒有其他真實模型測試；使用同一最終產品映像。時間以選取專案到完整集合保存並可讀計算，沒有以問答提早可用替代完成。

| 輪次 | 完成集合 | 冷啟動秒 | 概述可讀秒 | 指定功能可讀秒 | 暖重開秒 | 暖模型增加 |
| --- | --- | --- | --- | --- | --- | --- |
| balanced16-1 | 244／244 | 534.022 | 127.294 | 167.111 | 4.567 | 0 |
| balanced16-2 | 244／244 | 517.725 | 127.704 | 166.585 | 4.116 | 0 |
| balanced16-3 | 250／250 | 588.702 | 126.473 | 204.488 | 4.182 | 0 |

- 三輪均符合≤600秒、暖重開≤10秒且零新增模型回合；頁面錯誤及節點驗證失敗均為0。237個靜態節點相同，模型功能為7／7／13，因此逐輪核對實際集合，不以固定分母略過功能。
- 第一輪冷啟動已完成後，暖測因測試未先關閉說明dialog而被遮罩擋住。測試補上Escape，使用同volume補驗，冷資料不重跑、不覆寫。第一次result.json保留原始腳本失敗，彙整明確區分冷啟動成功與暖測操作失敗；補驗前後模型總回合均15。
- 證據：`artifacts/round2-fixes/performance.json`、`balanced16-1`～`balanced16-3`及`balanced16-1-warm`內的result／project／answers／timings與截圖。最終映像config ID `sha256:8f4c2c547f1619e6bd6be6bf0600188fa4e959c086249a91edebfb7205689855`；後續只有驗收腳本關閉dialog及文件修改，產品程式未變。
- 三個樣本不是p95，也不保證其他專案或未來模型延遲。背景回合仍可能等待約一分鐘；本輪不宣稱即時中斷已開始的模型回合。

### 真實背景追問與交付

- 從記帳專案真實快取的隔離複本移除64筆說明，466／530開始。第一題在非快取背景回合開始後送出，等待57.286秒、回答33.421秒；立即追問等待0.000451秒、回答10.802秒，兩題皆完成。
- 事件時間核對：首個背景請求6.553秒、首題7.738秒、追問100.232秒、下一背景請求121.110秒。兩題之間沒有啟動新背景回合，追問完成後約10秒恢復；最後530／530完成、頁面錯誤0。證據：`artifacts/round2-fixes/followup.json`、`followup.png`。這是本輪實測，沒有把不同專案／問題的舊130秒等待當作可直接比較的基準。
- 已檢視最後追問畫面與答案，保留三個閱讀步驟；來源與完整分析仍可展開。方法原題四段與來源已由前述真實問答／方法往返驗證。
- 最後JS語法、git diff --check及批次34項回歸通過。完整Python與UI結果沿用上表有效證據，沒有將定向補驗宣稱新的一次全套通過。
- 六項R01～R06及必要效能驗收完成；紀錄移入本文件後移除`task.md`。測試服務及測試worker正常關閉，保留證據與測試volume；既有使用者worker、正式`pua-mvp:local`映像未替換。使用更新程式仍須依README重建正式本機映像並重啟服務。

## 首次閱讀回饋改善（2026-11-16）

- 依使用者要求先將原工作區保存為 `fe95783`，再實作 session `01a1e454-4934-7052-a85f-88e60fcf8c30` 最後三項回饋。行為與驗收見 spec.md §17.7 U01～U05；本輪修改尚未另行 commit，未 push 或部署。
- 快取齊全與目前閱讀格式驗證分開；功能缺口可就地更新，失敗保留舊內容。問答提供實際來源讀取數、驗證及修正階段，舊題／不同版本／不同重試進度不能混入。完成答案定位開頭，歷史閱讀位置保留並有跳轉入口。
- 流程使用白話，對應實作與來源預設收合；技術主張可展開。等待時只有已驗證、同版本且逐項配對的節點摘要才提供參考，不發布未完成模型片段。

| 驗證 | 結果與證據 |
| --- | --- |
| Python 全套分批 | 首輪 140 passed／22 setup errors；錯誤均因指定暫存父目錄不存在。建立專案外目錄後同 22 項全部通過，合計 162 項；`artifacts/first-use-fixes/python.xml`、`python-recheck.xml`。 |
| 最後後端定向 | 加入重試時間配對及停止進度清除後，對話／取消／Agent 44 passed，41.95 秒；`python-final.xml`。併發模型停等期間讀取真實紀錄，確認只計本題一份／一段、不同 commit／重試不回傳進度，完成後消失。 |
| Playwright 回歸 | 10 passed，2.1 分鐘；含冷專案、更新失敗重試、背景前景排程、逐步來源、模型設定、重整草稿、長答案與新情境；`artifacts/frontend/first-use-regression/playwright.json`。 |
| 最後 UI 情境 | 3 passed，1 分鐘；U01/U02 混合快取與就地更新、U03/U04 真實 HTTP 進度／重整／歷史定位、U05 等待摘要引用與技術展開；`artifacts/frontend/first-use-final/playwright.json`。再以 390×844 從送問開始跑 U03/U04：1 passed，45.7 秒，`first-use-mobile/playwright.json`。模型為受控替身。 |
| 真實模型旅程 | Batch-Console 固定 commit `108c62653a306cf8ca67c6a6031707c44b014c9a`，GPT-6.1-Sol／預設。更新一項功能 64.398 秒、問答 31.398 秒，頁面錯誤 0；`artifacts/first-use-fixes/live-results.json` 及 `live-*.png`。 |
| 靜態與建置 | Python AST、正式 JS 與新增測試語法、git diff --check 通過。隔離測試映像 `pua-mvp:first-use-check` 建置成功，依賴層全部 cached，沒有安裝或更動依賴。 |

- 真實旅程從 `pua-round2-fixes-balanced16-1` 複製既有資料到獨立測試 volume；原 244 項都可讀，格式驗證數明示 0／244，單項更新後為 1／244、舊格式 243。沒有全量重建、不是冷啟動測試。
- 實際觀察到「模型查證中 · 本題已讀取 5 份來源、6 段內容」。新回答開頭明示「選檔 → 確認 → 本機預覽 → 保存待審核批次」及正式審核尚未接入。來源抽查 UploadView.vue:176–220、batches.js:7–27、persistence.js:52–64、review.js:1–6、README.md:180–185，保存順序、模擬失敗及外部審核界線相符。
- 人工檢視桌面答案、390px 流程及窄問答；實作預設收合、來源可達、答案開頭在視窗內。真實節點摘要未與單一 Verified claim 完全相同，因此沒有提早顯示參考；合格摘要的引用可讀性由 U05 受控情境證明，沒有把舊摘要冒充新答案。
- 真實模型使用本輪測試映像；之後只增加進度重試識別、停止清除、跳轉按鈕樣式、引用祖先展開及流程重複編號修正。受影響後端／UI已補驗，最終真實快取重繪見 `live-flow-final.png`；沒有宣稱最後程式重新跑過真實模型或完整冷測。單次 31 秒不代表平均延遲改善。
- 首輪 UI 兩項失敗分別為尚未套用快取文案修改、測試在重整恢復尚忙碌時送第二題；修正產品文案、等待既有送出按鈕啟用後補驗通過，原始證據保留於 `first-use-targeted`。重整造成的 ConnectionAbortedError 為既有已關閉連線現象，未改無關 HTTP 行為。
- Batch-Console 的 HEAD 及原有三項工作區差異保持；沒有修改或執行該專案。固定 picker、受控 viewport 不代表原生選檔或實體手機驗收。
- U01～U05 完成後移除本次 task.md。已正常停止隔離測試 worker／服務，保留測試 volume 與證據；使用者既有 worker `pua-web-session-92567c004444` 與 `pua-mvp:local` 未替換。要讓既有服務使用新後端與 Prompt，仍須依 README 重建本機映像並重啟服務。

### 「如何運作」全形編號修正

- 實際使用中 Batch-Console 的舊快取為 `流程／1．…`；原前端只移除半形句點，因此與 `<ol>` 編號重複。修正僅移除步驟開頭的半形／全形編號，保留小數數值與未編號內容，不改快取或呼叫模型。
- spec.md §17.7 U06 先以 Playwright 重現全形編號殘留及 `3.5 MB` 被誤刪；修正後 U06 與既有 P18 流程／實作導覽共 **2 passed，12.7 秒**。證據：`artifacts/frontend/flow-numbering-red`、`flow-numbering-green`；已檢視 390px 畫面，測試亦保存 1440px 截圖。
- JS 語法與 git diff --check 通過；確認目前 8766 服務已提供更新的 graph.js。這項修正重新整理網頁即可，不需重建後端映像。

## 閱讀精簡與精確回答（2026-11-16）

- 依本輪使用者採納的畫面建議、回答品質改善與「所有 Prompt 精確表達、優先使用專有名詞」要求完成；行為與驗收見 spec.md §17.8 Q01～Q05。由主 agent 依序實作，未委派、commit 或 push。
- 共用 system Prompt 管理所有模式（含 prepare、批次、CLI 與修正回合）的精確術語、條件／結果、證據不足與內容去重；各任務 Prompt 移除衝突要求。一般問題精簡，小修改只保留必要／條件式候選與驗證，複雜流程及必要限制仍完整。
- 概述、單項與批次說明使用獨立模型脈絡；完成或失敗均還原聊天 thread、模型選擇與來源紀錄。既有 prepare 本身已隔離。未改資料契約、來源驗證與唯讀界線。
- 畫面呈現一次用途與流程；舊版完整摘要保留、補充依據收合，逐字已包含於摘要的 claim 只補引用。多來源可展開精確路徑／行號並開啟完整來源；不以相似度刪除事實。窄畫面先顯示功能清單，可切回關係圖；入口改為「查看流程／查看說明」，常駐狀態與詳細計數分開。舊概述解析警語標為歷史備註，目前狀態依 coverage。

### 實際模型與 Playwright 操作

- 目標為 Batch-Console commit `108c62653a306cf8ca67c6a6031707c44b014c9a`，使用 GPT-6.1-Sol／預設推理。8774 測試服務使用獨立 volume `pua-reading-precision-20261116`，從既有快取複本開始；作業系統選檔為受控 picker，其餘是真實 HTTP、Docker、SDK 與模型。**這是暖快取驗收，沒有重新驗收全量冷啟動。**
- 先提出「刪除審核、保留主管角色」，再更新「檔案作業／建立上傳批次」說明：新說明有 7 個具名且附證據的步驟，未混入先前修改需求。回到聊天追問，模型精確回答「刪除：審核功能。保留：主管角色。」證明通用說明隔離後仍能延續原對話。
- 同題入門回答可見字元由基準 1,011 降為 334；小範圍修改建議由 1,309 降為 718。數值是單次畫面文字比較，不代表固定輸出長度或模型品質統計。保留 `completeUpload`、`reviewing`、`persistOperation`、`IndexedDB` 等實際識別字與語意，沒有只用「相關處理」取代條件與行為。
- 實際操作 1440×960 與 390×844：手機第一屏可見功能入口、開啟功能流程／說明、展開分組引用、進完整來源再返回均完成；檢視桌面與手機截圖，pageerror 為 0。
- 真實呼叫共 5 題聊天及 1 次功能說明更新；最終入門 32.286 秒、小修改 40.159 秒、說明更新 73.778 秒、脈絡追問 9.429 秒。第一題初稿仍重述閱讀順序，補強 Prompt 與逐字引用去重後另開新對話驗收最終版本。
- 證據：`artifacts/reading-precision/live/results.json`、`http-timings.jsonl`、`q1-final.txt`、`q4-small-change.txt`、`final-explanation.txt`、`q3-followup.txt`；截圖 `final-answer-desktop.png`、`final-answer-mobile.png`、`mobile-catalog.png`、`final-explanation-desktop.png`、`final-explanation-mobile.png`、`source.png`。

### 自動驗證與交付狀態

| 驗證 | 實際結果與證據 |
| --- | --- |
| Python 相關回歸 | 104 項合計通過。`artifacts/reading-precision/backend-final.xml` 記錄 103 passed／1 failed，該項以外部獨立暫存目錄補驗通過（`backend-http.xml`）。 |
| 隔離回歸 | 新增 6 項通用說明隔離的成功／失敗情境，先重現承接聊天 thread 的失敗，再驗證修正後原 thread、回呼、來源紀錄與模型設定還原。單項更新不再改寫聊天推理設定，對應測試依新行為調整。 |
| Playwright 完整回歸首輪 | 發現的 72 項為 66 passed／6 failed，見 `artifacts/frontend/reading-precision-regression/playwright.json`。4 項仍把詳細快取計數斷言放在主狀態，1 項等待文案未區分尚未收到模型進度，1 項發現手機關閉說明未還原焦點。前 5 項更新為新規格的精確斷言；焦點問題修正產品並補手機回歸。 |
| Playwright 最終定向回歸 | **17 passed，2.3 分鐘**，見 `artifacts/frontend/reading-precision-final/playwright.json`。涵蓋首輪所有失敗、密集關係圖／窄畫面導覽、來源錯版拒絕、等待摘要、流程編號、新增 Q01／Q03／Q04／Q05；先前另有 6 項通過（`reading-precision-targeted2`）。未受後續修改影響的完整回歸結果沿用，沒有宣稱重跑全套 73 項。 |
| 靜態檢查與建置 | Python 編譯、修改的 JavaScript 語法及 `git diff --check` 通過。Docker 映像 `pua-mvp:local`／`pua-mvp:reading-precision` 已重建，沿用快取依賴，未新增或升級第三方依賴。 |

- Python 初始預設 Temp 的既有 ACL 錯誤不屬產品失敗；改用專案內 basetemp 後，「無效資料夾」測試因位於 Git 子目錄而失去測試前提，最終使用外部目錄驗證，未修改產品資料夾檢查。UI 取消連線時仍有既有 ConnectionAbortedError 診斷，未擴張修改無關 HTTP 行為。
- 真實測試瀏覽器、8774 服務與隔離 worker 已正常停止；保留測試 volume 及證據，使用者原有 8766 服務與 worker 未停止。Batch-Console HEAD 與既有 README／索引檔／截圖差異保持不變。
- Q01～Q05 完成後移除本輪 task.md。既有執行中的 worker 需離開再重新選取專案才能載入新後端及 Prompt；前端重新整理即可。舊快取保持可讀，對目標功能按「更新流程說明」才重新生成，沒有自動全量重建。

## mac 工作區與檢索效能（2026-11-17）

- 本輪依使用者授權直接改版、派工並實作；基準為 `e2f6ee0059125b1d920047cf21c3a0cc0c8be4d6`，起始工作區乾淨。主 agent 負責操作、需求、前端行為及整合；visual 負責 CSS，retrieval 負責索引／搜尋效能及相容性。產品行為以 spec §17.10 為準。
- 實際操作發現：選功能後自動捲到圖表，使流程開頭位於視窗上方約 638px；桌面總覽以大圖呈現大量重複摘要。已改成完整功能卡片，關係圖明確切換；選功能定位用途及流程，來源按需展開。卡片提供來源數與可讀狀態，精確名稱搜尋優先、每頁 30 筆，鍵盤操作保留草稿。
- 介面採柔灰工作區、半透明側欄、白色閱讀表面、系統字型及克制藍色。依最新要求移除宣傳標題、英文眉題及操作教學，僅保留必要狀態與來源限制。桌面／390px 手機、說明彈窗、問答與來源閱讀器均實看；未新增套件、變更 API、schema、權限或認證。

### 驗證與效能

| 項目 | 實際結果及證據 |
| --- | --- |
| Docker 完整 Python | **174 passed，72.966 秒**；`artifacts/mac-workspace/docker-python.xml`。包含同版索引不重寫、已存版本切換、搜尋排序及同名／遮蔽呼叫相容性；後端在此之後未再修改。 |
| Playwright 全量及修正回歸 | 全量 84 項首輪 **74 passed／10 failed**；修正後針對所有失敗及受影響旅程 **18 passed，3.7 分鐘**。兩輪覆蓋的 84 個案例均有通過結果，並非宣稱同一輪全量通過。證據：`artifacts/frontend/mac-full/playwright.json`、`mac-final/playwright.json`。 |
| 首輪失敗處理 | 修正切換選單層級及聊天標頭高度；更新已授權的置中聊天／開啟專案文案斷言；三處 HTTP 前置等待改用既有 90 秒上限，不放寬功能斷言。U01 為 worker 0ms 意外退出（code 3221226505），重新執行通過。取消連線的既有 ConnectionAbortedError 診斷未擴張修改。 |
| 最終文案與狀態 | 精簡說明文案後，更新失敗／重試、舊格式、準備中、證據不足及來源往返焦點共 **6 passed，33.1 秒**；`artifacts/frontend/mac-copy-final/playwright.json`。 |
| 新需求先失敗再實作 | M01／M03 的 Red 與後續 Green 記於 `artifacts/frontend/mac-red`、`mac-green2`；同版索引重寫的 Red／Green 記於 `artifacts/mac-workspace/retrieval-red.xml`、`retrieval-green.xml`。 |
| 靜態關係建圖 | 合成 1,000 檔、10,000 符號／呼叫，3 次中位數 **18,275.9 → 60.2ms**；完整節點／關係輸出相同。 |
| 同版本索引重用 | 同一合成規模，5 次中位數 **687.2 → 170.4ms**；不重寫快照與 FTS，狀態及搜尋資料相同。 |
| SQLite 搜尋 | 同一合成規模，各 5 次；名稱查詢 **262.3 → 109.9ms**，片段查詢 **223.1 → 133.3ms**；結果及順序一致。 |

- 基準腳本與逐次量測：`artifacts/mac-workspace/retrieval_benchmark.py`、`retrieval-benchmark.json`、`search_benchmark.py`、`search-benchmark.json`。數字僅代表本機 CPU／SQLite 的合成對照，不包含模型推理，也不等同所有專案或冷啟動全量準備效能。

### 正式專案實際操作

- Playwright 操作既有 `http://127.0.0.1:8766`，分析 personal-accounting-app commit `85550ae8b7fb1c620f8e05d71d9da62886030474`，533 節點及既有快取；未執行或修改被分析專案。
- 完成「功能 → 流程 → 說明 → 提問 → 影響範圍 → 方法 → 原始碼 → 返回答案」。實問「單筆記帳最多 10,000 元應修改哪個方法」，答案定位 `worker/src/transactions.ts` 的 `validateAmount`，辨識前端來源排除的限制，保留單筆／批次邊界測試；閱讀器實看 783–789 行。
- 新 worker 的這題首次約 194 秒顯示逾時；原位重試 **151.221 秒**完成。另一題「自然語句記帳是否直接存檔」約 20 秒完成。這些是單次模型觀察，不能以本機索引加速掩蓋模型等待與逾時；本輪未重新驗收冷啟動全量模型準備。
- 桌面 1440×960、手機 390×844；手機聊天內容寬與捲動寬均 315px，頁面無水平溢位，觀察到的 `pageerror` 為 0。證據：`artifacts/mac-workspace/live-journey.json`、`live-retry-answer.json`、`live-answer.json`、`live-timeout.png`、`live-trace.zip`；畫面為同目錄 `final-overview.png`、`final-overview-mobile.png`、`final-flow.png`、`final-detail.png`、`final-answer.png`、`final-answer-mobile.png`、`final-impact.png`、`final-source.png`。
- 原生資料夾選擇完成未觀察到，不宣稱原生選檔驗收通過；取消後正確恢復既有專案並啟動新後端 worker `pua-web-session-d8324a024005`。保留正式服務、資料 volume 及既有對話。
- 最終 `pua-mvp:local` 已重建（config `sha256:ef229e4bf48b05ecf5496d764e4bf60521d7578d1bc3bfa9774c5111dd40d518`）；依賴層全部 cached。現行 worker 已載入本輪後端，正式前端重新整理即可取得最終畫面。未 commit、push 或發布。
- 修改的 JavaScript 語法與 `git diff --check` 通過。M01～M05 完成後移除本輪 task.md；保留上述量測、受控測試及真實操作證據。

## 功能集中閱讀與問題診斷（2026-11-17）

- 依使用者要求，在一小時內完成實際操作、具體改善與實作驗收；行為依 spec.md §17.11 PM10～PM16。保留起始工作區未提交修改，由主 agent 依序完成，未委派、commit、push 或部署。
- 實際觀察：功能卡片有重複閱讀入口，主閱讀與彈窗分散必要內容；浮動問答與側欄重複；手機關係圖拉長閱讀；回答流程被穿插的技術主張切斷編號；關鍵生效條件容易被收進技術補充。
- 修正：每張功能卡片保留單一入口，同頁呈現用途、流程、必要條件與未確認事項，提供帶入功能脈絡的提問；補充依據與完整節點資料按需開啟。問答狀態集中側欄。手機預設收合實作關係圖，展開後校正大小並對準功能，搜尋方法則自動展開。初次建立概述時不顯示空圖與假失敗警告。
- 回答規則要求核對寫入／讀取端的條件、正規化與優先序；影響本題結論的條件留在主內容。修改建議定位真正判斷點、最小修改及可觀察預期結果。尚無完整節點說明時提供同 commit 的來源提示，仍須重新讀取來源才能引用，沒有放寬查證限制。

### 真實 API 專案操作

- Playwright 實際操作 `http://127.0.0.1:8775`，目標 `C:/ivy/code/ai-accounting-category-api`，commit `af310d1a67a8bb309b84af0391c6c19c37ab6e29`；GPT-6.1-Sol／預設推理。使用獨立 volume `pua-pm-category-20261117`，真實 HTTP、Docker worker 與模型，資料夾 picker 固定目標。未修改或執行被分析專案，HEAD 與既有未追蹤 `.context-compactor/` 保持不變。

| 問題 | 實際回答與查證 | 單次時間 |
| --- | --- | --- |
| 分類回饋是否讓所有使用者的模型學習（修改前基線） | 個人偏好覆寫依賴 user_id 與正規化文字；寫入回饋不等於全域模型訓練。抽查 main.py、train.py、README。 | UI 約 211 秒，含背景準備排隊；worker 51.997 秒。 |
| 回饋與預測都傳入兩端有空白的 user_id，為何偏好未命中（修改後） | 明確指出寫入會 strip、查找未 strip；最小必改位置為 `find_user_preference`。列出空白／非空白 ID、不同使用者及空值預期，明示為靜態推導。 | UI 約 93 秒；worker 49.474 秒。 |
| `/parse` 成功是否已入帳，串接端還需做什麼（修改後） | 分辨解析分類與交易保存，指出 needsReview、unparsedItems 與原始模型結果；正式 Worker／Supabase 的責任僅文件支持，未冒充已確認實作。抽查 main.py 與 docs/API_CONTRACT.md，含舊／正式回饋契約差異。 | UI 約 61 秒；worker 36.745 秒。 |

- 1440×960 桌面與 390×844 手機完成：概述 → 功能 → 提問 → 影響範圍 → 方法 → 來源 → 原回答。實看 `find_user_preference` 原始碼，關閉來源還原焦點；頁面無水平溢位，pageerror 為 0。5 張功能卡片各一個入口；101 個節點說明與目前閱讀格式驗證均完成。
- 證據：`artifacts/pm-category/acceptance-summary.json`、`browser-checks.json`、`final-project.json`、`http-timings.jsonl`、`baseline-feedback.json`、`after-diagnosis.json`、`after-integration.json` 及各 source-checks.json。桌面／手機畫面為同目錄 `final-overview.png`、`final-feature.png`、`final-feature-mobile.png`、`final-answer-mobile.png`、`final-source.png`、`final-mobile-graph-expanded.png`。

### 自動驗證與交付

| 驗證 | 實際結果 |
| --- | --- |
| Docker 完整 Python | **175 passed，48.27 秒**；`docker run --rm --network none --read-only --tmpfs /tmp --entrypoint python pua-mvp:local -m pytest -q -p no:cacheprovider`。包含新增同版本來源提示與既有未讀來源拒絕、版本隔離測試。 |
| 新閱讀行為 Red → Green | PM10／PM11 先失敗，實作後 **2 passed，18.2 秒**；`artifacts/frontend/pm-focus-red`、`pm-focus-green`。 |
| Playwright 全量首輪 | **82 passed／5 failed，15.8 分鐘**；`artifacts/frontend/pm-focus-final/playwright.json`。 |
| Playwright 最終定向 | **25 passed，4.1 分鐘**；`artifacts/frontend/pm-focus-verified/playwright.json`。涵蓋所有首輪失敗、受影響流程與新增 PM16。兩輪的 88 個不同案例均有通過結果，沒有宣稱同一輪全量通過。D08 名稱由 assistant 改為 question navigation，行為改驗唯一問答入口。 |
| 首輪失敗處理 | D08 更新已移除浮動按鈕的通知斷言；T07 修正替換主摘要時遺失「文件支持，實作未確認」限制的產品問題；P23 等待準備完成才量測穩定捲動；S04／Q04 依手機收合圖表的新行為先展開再驗證圖表。受影響流程補驗均通過。 |
| 靜態與映像 | 修改的 JavaScript 語法、Python 編譯及 `git diff --check` 通過；最終 `pua-mvp:local` 與工作區 60 個產品檔案逐一比對，差異 0，見 `artifacts/pm-category/product-image-check.json`。依賴層沿用快取，未新增或升級依賴。 |

- Windows 原生 Python 定向測試為 56 passed／3 setup errors，均為既有 pytest 暫存目錄 ACL；未修改權限，同版 Docker 全套通過。UI 取消請求時的既有 ConnectionAbortedError 診斷未擴張修復。
- 模型背景準備仍可能讓第一題排隊；上述三題是代表情境，不是跨模型準確率或速度比較。期間重啟過隔離 worker，沒有宣稱驗收全程不中斷的冷啟動準備。未驗收原生作業系統選檔器或實體手機。
- 保留 8775 驗收服務供直接試用，原 8766 服務未停止。前端重新整理可載入；既有 worker 要重新選取專案才載入更新的後端與 Prompt。未變更對外 API、資料格式、認證或權限。PM10～PM16 完成後移除本輪 task.md。

## 前景等待與快取效能（2026-11-17，半小時交付）

- 使用者要求效能與快取一併改善；本輪從 11:36 UTC 開始，依 spec.md §17.12 F01～F04 實作。保留既有工作區變更，主 agent 依序完成，未更改依賴、模型預設、認證或目標專案。
- 背景準備改為可讓出：Workspace 在派送前建立回合 token，提問時經獨立控制通道中止該回合 SDK；仍等背景退出及成功結果保存後才開始問答，沒有模型並行。中止項保留為待準備、不扣重試次數，完成回答及追問空檔後自動補齊。訊號異常不持有導覽鎖，不阻擋返回／換專案。
- Docker 對話／來源改用常駐讀取程序，每次重新讀取最新對話；程序死亡可重建。來源畫面新增64筆工作階段快取與相同請求合併，核對 commit／路徑／起始行才保存，返回副本，失敗及錯版不快取，切換即清除。模型每題重新查證的要求不變。
- 模型清單於同服務記憶體重用最多五分鐘，預設模型設定改變即失效；背景 sessions 重用已取得清單。保留原模型選擇與實際 SDK 不可用錯誤，不自動降級。

### 實際量測

目標為 AI 分類 API commit `af310d1a67a8bb309b84af0391c6c19c37ab6e29`，GPT-6.1-Sol／預設推理。使用 Playwright 可見瀏覽器、真實 HTTP／Docker／模型及固定 picker；未修改或執行被分析專案。

| 情境 | 實際結果 | 證據 |
| --- | --- | --- |
| 100筆快取、1項說明準備中送問 | 背景讓出後排隊 **0.198秒**，問答服務 **27.566秒**；回答後補回1項，101／101，失敗0。 | `artifacts/performance/live-events.json`、`http-timings.jsonl` |
| 最終後端、獨立對話、97筆快取送問 | 排隊 **2.303秒**，問答服務 **21.873秒**；答案精確區分 feedback 保存與模型訓練。回答後64.750秒補齊其餘4項，101／101，失敗0。 | `final-yield-events.json`、`two-groups/http-timings.jsonl`、`final-answer-desktop.png`、`final-answer-mobile.png` |
| 101筆完整快取首次載入／再次開啟 | **4.602秒／3.343秒**，只取既有說明，沒有新增概述或說明模型回合。交付服務另一次4.0秒就緒。 | `warm-reopen.json`、`final/http-timings.jsonl`、`delivery.json` |
| 同內容對話讀取5次對照 | 原單次 docker exec 中位數 **929.222ms**；常駐通道連同HTTP中位數 **15.139ms**。每次完整 messages 相同；不是快取舊對話。 | `read_benchmark.py`、`read-benchmark.json` |
| 模型清單重用 | 同服務首次 **2.054秒**，重開後命中 **0.491ms**。 | `final/http-timings.jsonl` |
| 跨檔案返回已讀來源 | `find_user_preference → normalize_text → find_user_preference`；最終版返回 **104ms**、新增來源請求 **0**，實看方法原始碼。 | `delivery.json`；先前同情境95ms見 `source-ui-cache.json` |

- 以既有快取複本建立獨立測試 volume，只移除複本的1項或5項功能說明以驗證背景讓出與恢復；原101筆快取保留。這不是完整冷啟動重測，不能用上述時間替代全新專案模型索引／全量準備門檻，也不是所有問題延遲保證。
- 5項缺漏形成兩組背景準備時，觀察到讓出成功、未完成不計失敗，但前景 SDK 回 `InvalidRequestError`（code -32600，訊息包含 thread／already）。當時多個測試副本共用歷史 SDK thread；推論為測試會話衝突。關閉舊測試 worker、透過既有「新對話」能力建立獨立對話後，完成上述問答與補齊驗收；未修改產品為失敗時自動丟棄歷史，原錯誤證據保留。中止期間已有一項成功內容保存，重新載入為97項，沒有清空已完成結果。
- 桌面1440×960、手機390×844實看；手機無水平溢位，pageerror 0。固定 picker 與瀏覽器尺寸不代表原生選檔器或實體手機驗收。

### 回歸與交付狀態

| 項目 | 結果 |
| --- | --- |
| Docker完整Python | **181 passed，23.10秒**。包含前景讓出、派送前中止、保存後續補齊、慢控制通道仍可離開、常駐讀取取得最新對話／程序死亡恢復、模型清單期限及設定失效。最後一次以唯讀掛載目前 tests 執行；產品程式來自正式映像。 |
| Playwright定向回歸 | 四輪共18個不同案例都有通過結果；首輪9 passed／1 failed，後三輪7／4／3 passed。最後來源快取4項及排程3項全過。見 `artifacts/frontend/performance-{final,verified,source-final,scheduling-final}/playwright.json` 與 `artifacts/performance/ui-summary.json`。沒有宣稱本輪重新跑過所有UI案例。 |
| 首輪失敗 | 新來源快取測試攔截了頁面的其他背景HTTP，污染請求計數；改為只攔截該來源測試路徑，未放寬斷言。後續另加入錯版回應不得快取、容量上限及中止不耗重試的回歸。 |
| 靜態與映像 | Python編譯、修改JS語法及 `git diff --check` 通過。`pua-mvp:local` 最終 config `sha256:458c0d498c1534ccf76c6b8548e59b3f60a4dffba4753c9f5aadbe6bb2924d6e`；依賴層全部cached。 |

- 交付服務：`http://127.0.0.1:8779`，101／101已完成且可讀，載入最終後端及前端；測試用8776／8777／8778 worker已透過leave關閉。其他既有服務要重啟本機服務並重新選取專案，才能取得新的host排程與Docker後端；僅重新整理不會更新host Python。
- 仍需區分本機快取與新答案：既有說明／來源可快速開啟，新問題仍需模型推理與來源查證，本輪兩個成功樣本約22～28秒；未保證即時回答。沒有用降低模型或跳過查證換取速度。F01～F04完成後移除本輪task.md。

## 產品操作評估與閱讀改版（2026-11-17，90分鐘範圍）

### 範圍與優化判斷

- 開始前依使用者要求提交原進度：`2439edd`（`chore: checkpoint current agent UX and performance progress`）。使用者追加「列完優化建議後，請直接派工完成」，因此由閱讀、視覺、知識三個 agent 分工，主 agent 負責規格、Prompt、實際操作與整合驗收；未 push 或發布。
- 以 Playwright 可見 Chromium 實際操作 `http://127.0.0.1:8781`，讀取 `C:/ivy/code/ai-accounting-category-api`，commit `af310d1a67a8bb309b84af0391c6c19c37ab6e29`；GPT-6.1-Sol／預設推理。既有快取複製到獨立 volume `pua-audit-20261117-1346`，保留原資料。固定 picker、真實 HTTP／Docker／模型；未執行或修改被分析專案。
- 設計採用有限欄寬、系統字型、字重與留白建立層級，參考 [Apple Typography](https://developer.apple.com/design/human-interface-guidelines/typography) 與 [Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons) 的可讀性、清楚動作和可辨識性原則；不是照搬原生平台尺寸或宣稱原生 App。

| 使用者關注 | 操作觀察／判斷 | 本輪具體處理 |
| --- | --- | --- |
| 1. 如何運作重複 | 功能頁已顯示四段流程，再進完整節點資料又出現相同內容。 | 功能頁成為唯一完整閱讀入口；節點說明動作回到該頁，來源、更新、詢問直接提供。 |
| 2. 說明與問答難讀 | 行寬過長、重點與正文辨識不足，回答露出「生效條件／」標記。 | 功能閱讀欄800px、詳情正文約745～760px；正文中性色、標題分層；已知語意前綴轉標題，相鄰同類共用標題，各項引用保留。 |
| 3. 流程與資訊干擾 | 功能與方法建議問題重問剛讀過的流程；功能圖保留重複專案卡、向右延伸過遠。 | 建議問題改為條件、修改影響與缺口；功能圖移除重複根卡片，實作欄向左360px；維持功能→方法→來源→返回的脈絡。 |
| 4. 說明／問答品質 | 基線能找出真正原因，但一般問答需要依決策類型組織，不能都套成流程。 | Prompt 區分是非、條件、診斷與變更；保留例外、靜態推導及未確認整合邊界，修改位置與驗證直接可讀。 |
| 5. codemap與模型重工 | 已有SQLite結構快照及JSON語意快取；但一般問答原先主要拿概述或選中節點，沒有按題目挑相關已保存說明。 | 加入當前commit的有界知識選取，最多3節點／14000 JSON字元；選中節點優先、明示部分內容、無可靠命中回原工具；仍重新查證必要來源。 |
| 6. 節點精緻度 | 長名稱出現孤字換行，類別也被標為「方法」，階層不清。 | 調整名稱、種類、路徑與圖示層級，實際長名稱完整一行；無可靠kind的Symbol標為「程式符號」，不猜類別。 |
| 7. 按鈕文字過多 | 通用操作佔據閱讀區，節點說明按鈕重複長文字。 | 更新、定位、重設、新對話與節點說明圖示化，保留可存取名稱、title與可見鍵盤焦點；關鍵提問動作仍保留文字。 |
| 8. 乾淨精緻感 | 字色、卡片與邊界競爭注意力，手機問答標頭有多餘空列。 | 統一低干擾邊框、陰影、間距與閱讀欄；功能卡圖示與標題同行，手機新對話按鈕與標題同行、脈絡另列。 |

### codemap與快取事實

- 此目標已有12個檔案、101個節點、271個關係（File12／Module2／Symbol60／Test22／Feature5）；SQLite約3.35MB，含結構快照、搜尋及對話。語意說明在相容JSON快取，不能說「所有codemap與說明已統一存資料庫」。
- 同commit／parser版本命中既有索引；新commit按blob變更解析，說明跨版本另核對來源指紋及關聯。此次新增的是「問答挑選相關既有知識」，不是重新製作索引快取。
- 101份說明JSON約6.2MB，其中答案內容約1.24MB、metadata約4.94MB。多數metadata跨11～12檔，顯示失效範圍可能偏廣。這是後續可優化項；本輪未做不相容schema遷移，也未宣稱已消除所有重算。
- 本地選取測試：早餐回饋、空白user_id、`/parse`及完整方法名均命中對應功能／方法；無關的機票退款問題不加入相關節點。同一快取重測5次，選取中位約79ms，封包3886字元；這不是模型回答速度。
- 建議下一階段以固定題庫做多次配對量測，記錄P50／P95、來源查證覆蓋與token用量，再評估受控來源預讀與metadata去重。現有timings的tokens仍為null，不能宣稱本輪已證明token或成本下降。預讀必須讀真正固定commit來源、只登記實際交給模型的範圍；不能拿快取Verified代替本題證據。目前尚無足夠量測支持直接增加這層複雜度。

### 真實問答與操作證據

| 情境 | 修改前單次worker時間 | 修改後單次worker時間 | 品質觀察 |
| --- | --- | --- | --- |
| 修正一次早餐是否必定記住、是否影響別人 | 48.647秒 | 62.970秒 | 兩版均指出成功保存、非空白user_id、ID與正規化文字匹配、不同ID隔離及不自動重訓；新版進一步指出正式UI是否接入仍未確認、`/parse`使用解析後文字。新版查證3檔7段。 |
| 回饋／預測均傳帶空白user_id，為何不命中、最小修改與驗證 | 26.729秒 | 49.030秒 | 定位保存strip、查找未strip；最小改`find_user_preference`，驗證空白ID／不同ID／空值與回傳來源，標明未實際執行建議測試。新版模型階段31.246秒，其餘為worker等開銷。 |
| `/parse`成功是否代表入帳、前端還要處理什麼 | 本輪未測同題基線 | 84.458秒 | 區分解析分類與交易保存，指出needs_review／needsReview、unparsedItems及確認責任；辨識文件舊`/feedback`敘述與正式Worker約定的差別，明示外部前端／Worker尚未查證。 |

- 上述同題樣本不足以歸因快慢，本輪還有UI與Python回歸共用主機資源；不可宣稱全面加速，也不能憑資源共用斷言就是變慢原因。第一題知識選取0.825秒，隔離重測未重現；第二題0.284秒。模型推理仍是主要等待之一。
- 最終映像重新開啟專案，UI **5.790秒**可閱讀，101／101說明快取命中；timings新增1筆cache、0筆model、0筆index。見`warm-reopen.json`與`worker-timings-{before,after}-reopen.jsonl`。這證明既有準備可重用，不代表新問題立即完成。
- 第一題執行中重新整理，UI成功接回進行中的答案；功能→方法→`main.py:192–202`→返回，恢復詳情與原引用焦點。點來源範圍直接進讀取頁，保留固定版本；手機390px與桌面1440px完成實看。
- 新對話實際操作另發現兩個交界問題：等待完成前輸入會被清空，歡迎區仍沿用舊節點。修正為成功後先清節點脈絡再建立歡迎區，僅清除未變動的原草稿；等待中新輸入保留，忙碌時Enter不送出，也不延後自動送出。
- 截圖與資料：`artifacts/product-audit-20261117/01-start.png`～`16-updated-q2.png`、`events.json`、`server/http-timings.jsonl`、`after-q1-ui.txt`、`after-q2-ui.txt`；最終桌面／手機畫面與布局量測見同目錄`visual/final-*`及`visual/final-layout.json`。
- 驗收未涵蓋原生OS選檔器、實體手機、冷啟動全量準備或跨模型準確率；不以暖快取數字替代冷啟動門檻。

### 本輪回歸與交付

- Docker完整Python：**187 passed，55.44秒**，`artifacts/product-audit-20261117/python-final.xml`。相關知識、來源驗證與會話回歸另有50項通過，見`knowledge-tests.xml`。
- 單一閱讀入口先做3項有效Red；首輪定向18項中15項通過，修正3個問題後補跑14項全過，見`artifacts/frontend/product-reading-green-final/playwright.json`。包含來源返回焦點與舊sessionStorage功能彈窗恢復為同頁。
- Playwright全量首輪：**93 passed／1 failed，16.1分鐘**，見`artifacts/frontend/product-reading-full/playwright.json`。唯一失敗PM03使用啟動時已載入的舊斷言，仍要求剛移除的「輸入、輸出」重複建議問題；最新測試改驗修改影響建議及原脈絡、不自動送出契約。
- 最後7項定向回歸：**6 passed／1 failed，1.1分鐘**，見`artifacts/frontend/product-reading-verified/playwright.json`。新增兩項延遲回應的新對話草稿驗證通過；PM03後段還假設第一個建議問題是流程題，改為核對模型替身實際回傳的一般事實之後續提問，不改脈絡、請求次數或自動送出斷言。PM03最後單項補驗 **1 passed，36.0秒**，見`product-reading-context-final/playwright.json`；96個不同案例均有通過結果，不宣稱同一輪全量通過。
- JavaScript語法與`git diff --check`通過；最終映像config為`sha256:d54de8323522dbe4f1bfa56eda4a1515665794b9cce4caafbf88b53d7ce092c8`，工作區app／prompts／web共62個檔案逐一比對，差異0，見`product-image-check.json`。依賴層沿用快取，未新增或升級依賴。
- 被分析專案HEAD及原有未追蹤`.context-compactor/`不變。真實操作pageerror為0；測試取消HTTP請求時仍有既有ConnectionAbortedError診斷，本輪未擴張修復。
- 保留`http://127.0.0.1:8781`供試用，最終worker已重建並載入101份快取；固定picker指向本次驗收專案。未使用的8780測試服務已停止。其他既有服務須重新選取專案，才會載入最新映像後端；前端重新整理即可取得。
- 實際瀏覽器追蹤與驗收彙整為`artifacts/product-audit-20261117/live-trace.zip`、`browser-acceptance.json`、`ui-summary.json`；最終新對話歡迎區已回專案，沒有舊節點脈絡。R01～R06完成後刪除本輪task.md；本輪修改保留工作區，未另行commit。
