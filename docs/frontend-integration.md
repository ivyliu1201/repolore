# 正式前端與本機串接

2026-11-15 更新。目前介面以首節說明為準，行為沿用 [spec.md §14](../spec.md#14-本機網頁體驗與索引生命週期)，模型選擇與對話保存依 §15。真實中文輸入法已由使用者操作並核對實際請求完成；前輪任務紀錄已移交本文件；本輪執行結果見驗證紀錄。以下區分本次與歷史證據。

## 2026-11-15 全量準備改善（驗收通過）

- 正式行為與 B01～B16：[spec.md §16](../spec.md)。實作、必要回歸、真實旅程與硬性效能門檻已通過，紀錄保存後移除 task.md。
- 來源：Batch-Console `108c62653a306cf8ca67c6a6031707c44b014c9a`，61 檔／402,371 bytes，序列診斷三次概述各 8 功能、合計 245 節點。模型 `gpt-6.1-sol`，推理選擇為環境預設，token 遙測未知。
- 真實條件：Windows Python 3.13、Node 24.15、既有 Playwright 可見瀏覽器，真實 loopback HTTP／Docker／SDK／SQLite；選檔器固定回傳來源，沒有攔截模型或分析進度。每輪新資料 volume，認證沿用 pua-codex；目標唯讀掛載，不執行目標程式。

### 最終同版本三輪結果

三輪均使用最終映像 `sha256:2984dcb55f3b537ff697d666caa5d79a47ef218849c3273fb6977f88a212590e`，產品 digest `0f12bb3177138e577380c4c427e57366e93a54794f218e08c59d301cb0f34717`；模型／推理選擇不變。每輪獨立新 volume `pua-perf-20261115-finalcold1`～`3`，初始快取命中 0；未宣稱清除供應商模型快取。從點擊選取專案開始，包含 worker 啟動、索引、概述、說明、重試、來源驗證與保存。

| 輪次 | 全量秒數 | 完成／總節點 | UI 可輸入秒數 | 首份說明秒數 | 初次拒收／最終缺漏 | 模型回合／最大同時數 |
| --- | ---: | --- | ---: | ---: | --- | --- |
| 1 | 495.799 | 245／245 | 110.190 | 204.517 | 0／0 | 9／2 |
| 2 | 469.426 | 245／245 | 108.445 | 209.442 | 1／0 | 9／2 |
| 3 | 521.228 | 244／244 | 109.251 | 233.289 | 1／0 | 9／2 |

- 三輪均通過 ≤600 秒，來源解析錯誤 0、瀏覽器錯誤 0。第二輪 readTextPreview、第三輪 showNotification 各有一次初次拒收，有限重試後通過；原始 node_errors 保留。第三輪概述 7 個功能，前兩輪各 8 個；全量包含各輪實際所有節點，未以固定分母或略過節點計算。
- 各輪為 `artifacts/preparation/final-cold-1`～`3`：`result.json`、`project.json`、`answers.json`、`http-timings.jsonl`、`worker-timings.jsonl`、`audit.json`、`overview.png`；彙總為 `final-cold-summary.json`。模型 tokens 及環境預設的實際 reasoning effort 未取得，不以字數推估。
- 完整有效快取重開 **3.462 秒、0 新模型回合**；五題真實旅程、部分快取、跨語言與來源保全結果見 [驗證紀錄](verification.md#準備改善驗收對照)。這是三個冷測樣本，不宣稱 p95 或所有專案均十分鐘。

各階段工作秒數如下；模型及來源／驗證可能並行，加總不是使用者等待時間。概述與準備模型均包含於模型欄，完整 HTTP 階段另存原始 timings。

| 輪次 | 靜態索引 | 來源 | 模型 | 驗證 | 保存 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 4.010 | 6.723 | 679.120 | 10.016 | 1.786 |
| 2 | 4.212 | 5.615 | 676.882 | 10.000 | 1.811 |
| 3 | 4.052 | 6.105 | 734.522 | 9.683 | 1.626 |

### 診斷與調整歷程

| 診斷版本 | 全量門檻時結果 | 可輸入問題 | 結論／產物 |
| --- | --- | --- | --- |
| 初版來源群組（24 節點／800 行／48 KB） | 600.17 秒，157／245，沒有節點驗證失敗 | 119.97 秒 | 未達標；`artifacts/preparation/cold-1`，volume `pua-perf-20261115-cold1` |
| 成員彙整檔案＋32 節點／1200 行／64 KB | 600.50 秒，179／245，沒有節點驗證失敗 | 110.95 秒 | 未達標；`artifacts/preparation/v2-cold-1`，volume `pua-perf-20261115-v2cold1` |
| 精簡數字映射與必要方法欄位 | 600.35 秒，199／245，沒有節點驗證失敗 | 112.83 秒 | 未達標；`artifacts/preparation/v3-cold-1` |

- 2026-11-15 使用者核准最多兩個說明工作階段並行；正式規則見 §16。兩組隔離 thread／cwd／來源讀取，協調層逐組驗證並序列保存，前景問題在已開始兩組結束後優先；未放寬完整性、模型或來源限制。
- 並行版固定映像 `sha256:93d09459ce36d8c26af8b562784f3129dbde7ed7da8c4d37cbed0dad6a048b12`，host／image 產品檔案 digest 一致：`6142aba05626ed1c8836ae35353df20fd52dd7b359888b82ce19281c2667936c`；清單見 `artifacts/preparation/p2-product.json` 與 `p2-image-product.json`。
- 第 4 版第一輪冷測：**563.25 秒，245／245，失敗 0**；UI 可用 153.69 秒，首次說明 258.28 秒；共 1 個概述與 8 個說明模型回合，最大重疊 2。模型工作秒數加總 734.41 為並行工作量，不是使用者等待時間。產物 `artifacts/preparation/p2-cold-1`；第二輪缺漏失敗，第三輪未啟動，詳見最終版驗收補充。
- 硬體：i7-10510U、4 核／8 執行緒、約 15.8 GiB RAM。另有非本測試的產品 worker 存在，未停止它；不將本次結果外推為未測環境保證。

- 第一輪取消時說明 dialog 遮住返回鈕，驗收腳本點擊逾時；保存結果後以正式 leave API 停止該 worker。後續腳本先 Esc 再返回，第二輪成功取消。此為測試操作問題，不將它列為產品無法取消。
- 第三版改用內部數字映射及程式還原固定方法標題，保持節點 ID、來源行號與四段必要內容。該版冷測結果為上表第三列，不能沿用前兩輪作新版通過證據。
- 第三版產品檔 digest：`28bdaa5b25de25acbb4e734e06a497dfe0c7bba5f546842c7d1a2eba4f5d67ef`；host／Docker app、prompts、config、web 檔案 SHA-256 完全一致，清單保存在該輪 product-host.json／product-image.json。映像 `sha256:38e9ec61c833cb3e615dcb19ef468fe150b5d3ef264a50a8deb2216ae4b920eb`。
- 既有可見 UI 相容回歸 38 通過（7.2 分鐘），產物 `artifacts/frontend/preparation-20261115`；後續針對前景優先、來源讀取、三步編號與回答寬度補驗 3 通過（46.4 秒），產物 `artifacts/frontend/preparation-targeted`。舊 suite 的 fixture 明確宣告舊能力，額外情境協商新 prepare；與真實模型冷測分開。
- 已打開窄螢幕對話與變更回答截圖，確認來源／輸入可達；發現長回答仍過窄後增加可用寬度並補驗。後續五個指定 viewport 與真實五題完整旅程已完成，詳見驗證紀錄。
- 已核對第一輪真實概述：工作台功能引用 WorkbenchView.vue／review.js，上傳引用 UploadView.vue／batches.js／persistence.js／file-preview.js；不再只有 README。Vue 基準專案解析沒有原來的插值誤報。

## 2026-11-14 分析中返回與更換

- R13 的返回／更換不再受分析 busy 鎖定；點擊後停止原 worker、取消待回請求與未發送批次，保存結果留在原 volume。只有停止／原生選檔／建立新 worker 期間暫停重複導覽。
- 取消選檔或目錄無效時重開原專案，未完成分析可重試；原問答按持久化狀態呈現中斷。切換後的舊回應不更新畫面，也不解除新工作的忙碌狀態。
- 新前端傳送 `X-PUA-Session`；HTTP 拒絕過期工作階段。來源唯讀、既有模型設定、快取格式及同專案切頁持續回答不變。
- 驗證及本機服務套用結果集中於 [驗證紀錄](verification.md#2026-11-14-分析中返回與更換)。舊分頁需重新整理，才能載入新的事件處理。

## 2026-11-13 節點批次分析

- 當時批次規則見 [spec.md P01～P04](../spec.md#p01p04-節點批次分析)：自動說明改為同檔分組，後端按來源範圍拆批，每次 HTTP 最多一個模型回合；進度仍計算完成節點數。
- 批次請求回傳各節點成功、失敗及待續項目，部分成功立即保存，重試只補缺漏；原 `node` 請求、舊說明快取、模型歸屬及 SQLite schema 維持相容。
- 前端依 project 的 `explanation_batch_size` 判斷能力；未宣告能力的舊 Docker worker 繼續使用單節點請求，待後端更新後才啟用批次。
- 本輪回歸及權限調整後的真實 SDK 結果見 [驗證紀錄](verification.md#2026-11-13-節點批次分析)；4 節點單一回合、重開不增加呼叫均通過。下列紀錄為各先前版本的歷史證據。

## 2026-11-13 自動說明與使用問題修正

- 行為與驗收：[spec.md §14.4.1 U01～U04](../spec.md#1441-使用問題修正)；完整 Red／Green、整組回歸與實際模型結果集中於 [驗證紀錄](verification.md#2026-11-13-使用問題修正)。
- 當時選取或重新載入專案，索引／概述完成後自動依序準備全部節點說明；狀態列顯示完成數，成功後點「＋」直接閱讀。部分失敗保留成功結果，分析狀態提供「重試未完成說明」。後續批次調整見上節。
- 說明保存於既有外部資料區，依 commit／節點重用，包含原模型標示；沒有新增背景工作程序或修改 HTTP／SQLite schema。
- 簡介不與正文重複呈現；X 固定右上角，窄視窗詢問鈕置於標題下方。實作順序只呈現一組連續編號，保留子項目與格式。
- 本機 Docker 映像已更新。使用新版本時，於閒置狀態返回專案選擇，重新整理頁面後再選專案，讓新 worker 載入快取修正。原 8766 服務保留。
- 真實模型驗收採獨立 8768、受控選檔路徑與合成來源；HTTP／Docker／SDK／UI 為實際執行，**原生選檔視窗本輪未驗證**。9／9 自動說明、來源往返、真實問答與 worker 重啟快取比對通過，來源未修改。

重現本輪真實模型驗收（會產生模型用量；使用可被 Docker 讀取的一般帳號）：

1. 設定 `PUA_UI_RUN=usage-native`，執行既有 `python -m tests.support.native_fixture`，保留合成來源至驗收結束。
2. 執行 `python -m tests.support.usage_server artifacts/frontend/usage-native/fixture.json`，在 8768 使用受控選檔與真實 Docker worker。
3. 設定 `PUA_UI_RUN=usage-native`、`PUA_WEB_URL=http://127.0.0.1:8768`，執行 `node tests/ui/native.acceptance.mjs --usage`。沒有攔截 HTTP 回應；驗證回答、來源與重開後的快取一致性。
4. 結束測試服務與 fixture；保留證據及產品資料 volume。原生選檔可用時，仍可對一般 `app.web` 入口執行同一腳本，人工選取 fixture 路徑。

## 2026-11-13 直接延伸、寬版說明與聊天室

- 最終確認與驗收：以 [spec.md §14.2.1 D01～D13](../spec.md#1421-本次整合驗收情境) 為準，取代先開功能閱讀頁再探索的原型流程。下方舊輪面板、取消小助理與固定圖高描述只代表歷史版本。
- 地圖保留專案／其他功能概覽，功能本體直接延伸；所有內容節點的「＋」開寬版 dialog。核心內容直接可讀，來源／說明／地圖返回保留閱讀位置、群組與比例，Esc 回到原觸發按鈕。
- graph 模組仍只負責呈現：依功能來源範圍與 IMPLEMENTS 找實作種子，已查證直接呼叫／處理／讀寫才畫箭頭；測試、匯入、未查證或缺來源放補充清單。完整分析資料未改；不把群組替代為呼叫端，不沿選取任意擴展鄰居。
- 地圖向頁面下方延伸，圖內只做橫向探索。核心關係使用分離端點與側邊走線；循環、反向及不同語意保留獨立方向，標籤避開卡片與其他文字。
- 方法用途、輸入、輸出與流程直接呈現，精確且通過驗證的來源標記可點選。舊回答保留原文；沒有步驟配對時明示來源清單的限制，不補造對應。
- 問答使用同一連續聊天室，標題／脈絡列縮小；小助理帶入目前節點，與導覽共用進行中／未讀狀態。模型、專案、新對話、已存對話、重試、輸入法防誤送及來源定位沿用原行為。
- 完整 UI 22 passed、最後說明排版補驗 3 passed、Python Web／Agent 26 passed，正式入口三類變更與兩模型旅程通過。根目錄 task.md 已依完成條件移交並刪除；完整證據及環境處理集中於 [驗證紀錄](verification.md)。

## 模組、模型與對話保存

- `web/app.js` 保留唯一整合狀態，各區域透過參數／回呼組裝；ES modules 由 HTTP 明確允許清單提供。沒有增加前端框架或依賴。
- 共用模型選單從實際 worker 取得可用清單；送出時固定該請求模型，進行中改選只影響下一題。舊回答／快取仍標示原模型，不自動降級。
- 同專案從後端載入保存訊息、模型、版本與失敗／中斷狀態；原位重試使用同一訊息 ID。開始新對話保留索引及舊紀錄，並重設 SDK thread 與來源讀取紀錄。
- 新增 GET `/api/models`、GET `/api/conversation`、POST `/api/conversation/new`；既有模型請求可帶 `model`，問答可帶 `message_id`。完整契約集中於規格 §15。

| 驗證 | 結果 |
| --- | --- |
| 修改前 UI 基線 | [14 passed、1 failed](../artifacts/frontend/clean-baseline/playwright.json)。UX02／UX03 開面板後節點右界 1176 超過畫布約 982.18，修改前已存在。 |
| 純模組搬移 | [14 passed、同一項 failed](../artifacts/frontend/clean-modules/playwright.json)，未放寬原斷言。 |
| 模型及對話新情境 | [2 passed](../artifacts/frontend/clean-conversation-green/playwright.json)，各有有效 Red→Green；驗證當次／下次模型及重整還原。 |
| 整組 17 項 | [15 passed、2 failed](../artifacts/frontend/clean-integrated/playwright.json)。一項為既有節點問題；另一項 C-B07 在載入 dom.js 時遇 Chromium `net::ERR_NO_BUFFER_SPACE`，trace 已確認。 |
| C-B07 個別補驗 | [1 passed，17.7 秒](../artifacts/frontend/clean-conversation-final/playwright.json)；恢復訊息、模型及新對話通過，已檢視 1366／1780／390 寬度畫面。 |
| 新對話讀取隔離修正後 | [1 passed，21.4 秒](../artifacts/frontend/clean-reset-final/playwright.json)，再次從實際畫面操作還原及新對話。 |
| 權限調整與 UX 修正後 | [完整 17 passed，3.7 分鐘](../artifacts/frontend/clean-ui-verified/playwright.json)；UX02／UX03 超界已修正，關閉面板保留位置與縮放，沒有改原斷言。 |

- 全部 UI 測試沿用可見視窗、單 worker、slowMo 700。新增前置步驟以 API 開始新對話，維持既有獨立旅程的空對話前提，沒有刪除或放寬斷言。
- 修正選取時的可視範圍，以及面板開關後所需的可捲動範圍；保留節點布局、大小、模型資料及關係演算法。已檢視新版桌面及窄螢幕截圖；調整視窗後仍可拖曳探索與定位選取節點。
- Docker 真實模型、跨程序 SDK 恢復與兩模型切換已另行通過，見 [驗證紀錄](verification.md)。正式 8766 頁面也通過來源行號、`gpt-6.1-sol`／`gpt-6-astra` 切換、重整還原；關閉 worker 並重啟主機服務後，重新原生選取同專案，訊息 ID、模型及合成代號記憶均恢復。新對話與重整後空白狀態通過，瀏覽器錯誤 0。
- 正式證據：[第一輪](../artifacts/frontend/clean-native/evidence.json)、[服務重啟](../artifacts/frontend/clean-native/restored-evidence.json)、[方法畫面](../artifacts/frontend/clean-native/method.png)、[窄螢幕](../artifacts/frontend/clean-native/question-390.png)。已檢視桌面方法及窄螢幕問答；真實中文輸入法結果如下。
- 原生腳本改用 `tests.support.native_fixture` 自建的合成 Git 專案，更新舊版方法／小助理選取器以對應現行規格。原生選檔由使用者完成，其他流程由可見 Playwright 執行。

### 實際視窗裁切與問答間距修正

- 使用者於真實輸入法驗收中回報右側裁切、無法往下捲動及問答離導覽過遠；先暫停輸入法驗收，新增 §14 R20。
- [修正前量測](../artifacts/frontend/layout-before.json)：瀏覽器外框 1298×738，但驗收腳本強制頁面 1366×768，輸入區位於 y=679.67～753.33，超出實際內容可見範圍。過去固定視口的截圖不能證明人工視窗完整可用。
- 人工驗收腳本改為 `viewport: null`，跟隨實際視窗；保留既有不同尺寸的自動截圖測試。問答卡片移除固定最大寬度及置中，歡迎內容靠左，元件及捲動責任不變。
- 新增實際瀏覽器外框縮放與滾輪測試：[Red](../artifacts/frontend/clean-layout-red/playwright.json) 揭露問答卡片與導覽間距 35px；[Green，1 passed](../artifacts/frontend/clean-layout-green/playwright.json) 驗證 1280×720、940×540 外框下輸入區可見，長對話能上下捲動。
- 正式入口可執行 `node tests/ui/native.acceptance.mjs --layout`，核對真實視窗幾何與畫面，無須再次呼叫模型。
- 修正後受影響的對話恢復、上下文建議、輸入／重試／閱讀位置 [3 passed，53.8 秒](../artifacts/frontend/clean-layout-regression/playwright.json)。正式 8766 的 [視窗尺寸與邊界](../artifacts/frontend/clean-native/layout.json) 通過，瀏覽器錯誤 0；已檢視 [940×540 外框畫面](../artifacts/frontend/clean-native/actual-window-940.png)。本機 Docker 映像已更新。

### 真實中文輸入法

- 使用者以原生中文輸入法輸入「測試」，完成選字 Enter 及送出 Enter，回覆「已測試」。腳本實際等待到可信 compositionstart、組字 Enter 與一般 Enter，且唯一 `/api/ask` 請求檢查通過。組字 Enter 後訊息數 0，一般 Enter 後 1；合成專案後端只保存一筆完成的「測試」。
- 原驗收腳本錯把冒泡階段記錄的送出後訊息數當成送出前，最後比較 1 與 0 而退出 1；這不是產品誤送。記錄器已改為 capture 階段，證據改在斷言前保存；產品組字邏輯未修改。
- [人工操作與執行結果核對](../artifacts/frontend/clean-native/ime-reviewed.json) 記錄上述觀察及限制。第一輪原始事件陣列未在斷言前保存，因此不宣稱擁有完整事件 trace 或整支原生腳本成功退出。第二輪因桌面工具視窗綁定異常而在未輸入前停止；驗收採已完成的使用者真實操作及實際請求結果，沒有以合成事件替代。

重現目前原生驗收（8766 服務已啟動）：

1. 第一個終端執行 `.\.venv\Scripts\python.exe -u -m tests.support.native_fixture`，保持開啟；它會輸出合成專案路徑，結束驗收後才按 Enter 清理來源。
2. 第二個終端設定 `$env:PUA_UI_RUN='clean-native'`，執行 `node tests/ui/native.acceptance.mjs`，在原生視窗選取該合成路徑。
3. 確認服務閒置，關閉 worker／重啟本次服務，再執行 `node tests/ui/native.acceptance.mjs --restore-conversation` 並選相同路徑。
4. 執行 `node tests/ui/native.acceptance.mjs --ime`，由使用者以真實輸入法確認組字再送出；腳本檢查可信事件與唯一請求。

此流程使用真實模型，會產生模型用量；不得選私人專案來代替合成來源。其他桌面／密集圖回歸沿用 Playwright fixture，無須重跑已通過的模型情境。

## 2026-11-12 Spectrum（歷史紀錄）

以下記錄代表當時版本，不作為本次新程式的正式入口驗收證據。

### Spectrum 與追加修正

- 保留原生 HTML／CSS／JS 與 Python 同源 API；採參考 HTML 的淺色藍紫卡片、雙色技術分類徽章，內容來自既有真實分析。
- 概述使用 V 形箭頭收合，沒有內部捲軸；覆蓋限制保持可見。移除圖譜上方「功能地圖」標題與功能／檔案數量行；左側功能地圖、問答導覽可收合，窄螢幕自動縮成圖示。
- 三層為專案與主要功能、選取功能的實作來源與方法分組、選取技術節點的資訊面板。檔案分組表達「包含」，預設只顯示來源關係；選取後才展開該節點已有的呼叫、匯入等關係，保留方向與推論標記。匯入表示引用，並非執行順序。
- 總覽與細部圖依內容尺寸、節點數與可用區域自動完整適配。底部有縮放比例尺及百分比，可放大拖曳閱讀；麵包屑、返回、來源往返與選取脈絡保留。右側面板只在選取技術節點時顯示，窄螢幕移到圖下方。
- 保留問答、小助理、非同步通知與固定版本來源閱讀；修正同檔切換方法未更新行號、舊說明失敗覆寫新選取內容。沒有新增依賴、API 或索引資料格式。

本次驗證：

- 相關 Python `tests/test_web.py` **11 passed，10.75 秒**；之後未修改後端。前端與驗收腳本 `node --check` 通過。
- 可見 Playwright 單 worker、slowMo 700，完整 **12 passed，171.11 秒**：[整組報告](../artifacts/frontend/spectrum-focused-check/playwright.json)。涵蓋三層探索、來源行號、競態、問答、收合、分組與 0／1／9／25 功能、1440／1100／390 寬度。
- 最後調整關係外側路徑與窄螢幕導覽收合，相關 **4 passed，77.34 秒**：[版面回歸](../artifacts/frontend/spectrum-focused-layout-final/playwright.json)。兩輪均無 skipped／flaky。
- 正式 `http://127.0.0.1:8766` 使用既有 `personal-accounting-app` 分析；真實模型、固定 commit 來源、問答與完成通知通過，瀏覽器錯誤 **0**：[實際證據](../artifacts/frontend/spectrum-focused-native/evidence.json)。本輪重用已選專案與分析，未重跑原生選檔或索引，結束後保留原專案。
- 已實際操作並檢視 [概述收合](../artifacts/frontend/spectrum-focused-native/overview-collapsed.png)、[功能分組](../artifacts/frontend/spectrum-focused-native/relations.png)、[方法與長內容面板](../artifacts/frontend/spectrum-focused-native/method.png) 及手機／密集圖畫面。全圖模式會隨節點增多縮小，比例尺可放大細讀。

重現本次入口驗收（正式服務已啟動並已選擇上述專案）：

```powershell
$env:PUA_UI_RUN='spectrum-focused-native'
node tests/ui/native.acceptance.mjs --resume-selected --cached-overview
```

## 前次兩頁改版與驗證（歷史紀錄）

- 兩頁導覽，預設功能地圖；概述、短技術徽章與分析狀態整合於上方。徽章只從有來源的技術敘述擷取，完整說明與引用仍可展開；排除程式或分析不完整的提醒常駐可見。
- 移除搜尋、四節點分頁與側欄；全量目前層級節點按尺寸排列，所有連線有語意標籤，實作關係保持 source → target 與推論區別。方法改為大型原生 dialog，四段說明預設可讀、技術來源收合，Esc 與焦點返回保留地圖位置。
- Messenger 方向的雙方訊息配色、立即問題與等待訊息、Enter／Shift+Enter／組字保護、單行至高度上限的自動輸入框、原位重試與舊訊息閱讀位置。需求計畫直接展開檔案表格、影響、實作順序、驗證與必要限制。
- 小助理共用同專案對話，支援可移除節點脈絡。同分頁切頁時請求持續，完成通知約 5 秒後消失但未讀保留，查看後清除；後端單一 worker 與鎖、API／schema／CLI、索引契約維持原狀。
- 修改前基線：Python 51 passed（70.93 秒）、可見 UI 2 passed（58.1 秒）。T02 Red 為三頁導覽，T03 Red 為 9 節點只渲染 4 個，T04 Red 為初始輸入框 76px，T05 Red 為計畫表格被收合／缺少，T06 Red 為缺少小助理入口。另以正式內容取得技術徽章整句過長的 Red；均已完成對應修改。
- 本機相關 Python **53 passed，58.42 秒**；Docker 完整回歸 **62 passed，18.99 秒**，含 Java／Vue，離線執行。`compileall -q app`、`node --check web/app.js` 與原生驗收／清理腳本語法通過。
- UI 使用既有 Playwright，可見、單 worker、slowMo 700。最終整組 **8 passed，140.79 秒，0 skipped／flaky**：[map-chat-final/playwright.json](../artifacts/frontend/map-chat-final/playwright.json)。涵蓋 0／1／9／25 節點、1440×960／1100×760／390×844、節點與標籤不重疊、同層完整 ID 集合、方向、彈窗、長文件、HTML 不執行、快取、取消／無效選取、重試、長對話與不強制捲動。
- 真實模型通過概述、四段方法說明、固定 commit／未提交內容隔離，以及新增與刪除計畫。兩份計畫均含 `service.py`、`test_service.py`、`README.md`；刪除分析查到入口與依賴，明示不刪歷史資料。這是合成專案的實際模型輸出，並非只驗證提示字串：[模型紀錄](../artifacts/frontend/map-chat-live-model.log)。
- 正式 `8766` 原生入口旅程通過：重新選取既定記帳專案、重新分析 9 個功能、逐層選方法、四段說明、固定版本來源、Enter 立即送出、地圖切頁持續回答、完成通知、查看回答及離開。瀏覽器錯誤 **0**；[實際回答與來源](../artifacts/frontend/map-chat-native/evidence.json)、[方法畫面](../artifacts/frontend/map-chat-native/method.png)、[問答畫面](../artifacts/frontend/map-chat-native/question.png)。Docker 映像已重建，重新選取後的新 worker 載入新 Python 程式。其概述截圖早於最後徽章精簡修正，徽章的最終行為由本輪 UI 回歸驗證。
- 已實際檢視地圖、窄螢幕、方法彈窗與需求計畫；密集全貌需再放大閱讀，所有同層節點均在同一畫布，無分頁或截去節點。
- 測試工具修正：較大 fixture 的首次索引等待改 30 秒；服務由 `tests/ui/teardown.mjs` 在整組結束後關閉，避免 worker 失敗時提早停止或占用 8767。模擬 composition 與 Shift+Enter 分開設值，匯入斷言納入測試檔反向引用；未放寬產品行為。

### 當時未完成的必要驗收（已於 2026-11-13 補驗）

**R14 真實中文輸入法尚未驗證。** 原生入口已完成，但 Computer Use 最初核准逾時；使用者回覆「已允許，繼續驗收」後，工具仍因無法可靠辨識目前 Windows 瀏覽器網址而停止。未繼續操作該視窗。模擬 composition 事件通過，只證明防誤送分支，不能當成真實選字 Enter 的證據。

2026-11-13 已由使用者完成真實輸入法操作，並核對唯一請求及後端訊息；結果見本文件上方「真實中文輸入法」。舊任務檔已完成其刪除條件。

### 本輪清理

已驗證每個刪除目標的絕對路徑都在專案內，清除本輪 16 份中間測試目錄及 3 份 Python／pytest 暫存目錄，共 **147 個檔案、26,449,638 bytes**。中間輪次統計保存於 [map-chat-history.json](../artifacts/frontend/map-chat-history.json)，保留最終 UI／正式入口／真實模型證據與前一版歷史證據。

`docs` 三份文件仍分別承載目前串接驗收、歷史後端證據與 Windows 解析器限制，不建議整體刪除；本輪未刪。`.venv`、工具狀態、正式服務紀錄與 Docker 索引／登入資料均保留。當時的 `task.md` 因真實輸入法驗收未完成而保留；其後已補驗結案，本輪任務狀態見首節及驗證紀錄。

## 入口與責任

- 主機執行 `python -m app.web --port 8766`，僅綁定 127.0.0.1，提供 web/ 的靜態頁面及同源 HTTP。
- 資料夾按鈕直接由既有 tkinter 原生視窗選取，主機驗證 Git 及 commit。取消或無效目錄保留原專案。
- `app.web_bridge` 啟動 `pua-mvp:local` worker，來源唯讀掛載，以完整路徑雜湊區分 volume；關閉 worker 不刪 volume。
- `app.web_worker` 協調索引器、AgentSession、Storage、SourceTools；同 commit 重用概述，新 commit 增量更新，失敗保留可用舊版。明確重新分析才重跑概述模型。
- 功能地圖與問答兩頁；概述整合於地圖上方，方法以彈窗說明，來源在主區閱讀，文件 HTML 只當文字。
- 分析中停用離開，後端以原有操作鎖拒絕競爭；閒置離開清除脈絡、關閉 worker、保留快取。

## HTTP

| 方法與路徑 | 用途 |
| --- | --- |
| GET `/api/project` | 目前專案，增加 head、needs_index |
| POST `/api/select-folder` | 原生選擇、驗證、載入；前端自動接續必要 index |
| POST `/api/index` | 補必要工作；明確 refresh_overview: true 重跑概述 |
| POST `/api/ask` | question 與可選 node，延續對話並檢查 HEAD |
| POST `/api/explain` | `node` 與 `commit` 保留單節點回應；`nodes` 批次擴充依 spec.md P01～P04，兩種輸入互斥。 |
| GET `/api/source?commit=&path=&start=&end=` | 原有保護與批次限制，增加同版本 total_lines |
| POST `/api/leave` | 閒置離開，project 回傳 null |

模型回答 schema、CLI、六個 MCP 工具不變，保留同源 JSON／Host 檢查，無新增依賴。

## 前一版驗證（歷史）與重跑入口

- 修改前相關基線為 16 passed。原調整的 Red 測試揭露快取重建、功能累加、缺少離開／說明、部分重試遺失功能、快取 HEAD 不一致及明確重新分析未呼叫模型，均已修正。
- Docker 完整 pytest **60 passed，5.76 秒**，包含 Java／Vue，關閉網路執行，沒有略過或放寬斷言。原生 Windows 可執行部分曾為 **47 passed**；另外 9 項的 Tree-sitter 載入封鎖以既有 Docker 環境完成驗證，後續另增加 4 項引用覆蓋情境。
- [UI 測試](../tests/ui/frontend.spec.mjs) **2 passed**；[原始報告](../artifacts/frontend/revision-verified/playwright.json)。HTTP／SQLite／Python 索引與來源為實作，原生選擇與模型為測試替身。
- 已檢視總覽、問答、長文件、1440×960 及 1100×760 地圖畫面。已驗證長對話輸入可達、HTML 不執行、來源行號、取消保留、快取及失敗計時。
- [真實 SDK 補驗](../tests/live/web.py) 已通過概述、文件支持但實作未確認的圖表候選、方法用途／輸入輸出／流程，以及未提交內容隔離。初次回覆未把三段說明全部放入 summary；已修正說明提示，保留原斷言後重驗通過。
- 已重新建置 `pua-mvp:local` 並重啟正式 8766 服務。未修改 Windows 安全設定、依賴或使用者認證設定。
- 正式入口旅程通過原生選取、手動更新概述、方法說明、固定版本來源、問答及返回專案選擇，瀏覽器錯誤為 0；已檢視實際總覽、方法及問答畫面。[回答與引用證據](../artifacts/frontend/native-live/evidence.json)、[概述](../artifacts/frontend/native-live/overview.json)、[總覽畫面](../artifacts/frontend/native-live/overview.png)、[方法畫面](../artifacts/frontend/native-live/method.png)、[問答畫面](../artifacts/frontend/native-live/question.png)。
- 先前 Python／Java／Vue 的真實 CLI 驗收保留於 [歷史驗證紀錄](verification.md)，與本次結果分開記錄。

沿用已安裝環境：

```powershell
./.venv/Scripts/python.exe -m pytest tests/test_web.py tests/test_agent.py tests/test_updates.py tests/test_tools.py tests/test_indexer.py tests/test_cli.py -q
$env:PUA_UI_RUN='revision-verified'
node C:/Users/fanny/node_modules/@playwright/test/cli.js test --config tests/ui/playwright.config.mjs
./.venv/Scripts/python.exe -m compileall -q app
node --check web/app.js
```

Playwright 使用 8767，逐一可見執行並關閉自己的 fixture server；可用 PUA_PLAYWRIGHT_RUNTIME 指定既有共享工具位置。正式入口的 [native.acceptance.mjs](../tests/ui/native.acceptance.mjs) 使用 8766、可見的專用瀏覽器、原生選擇、Docker 與真實模型，不攔截 HTTP。目前使用 `tests.support.native_fixture` 自建來源；`--reading` 執行本輪說明及增刪改旅程，會產生模型用量。原 `--resume-selected` 屬歷史腳本選項。

```powershell
docker run --rm --network none --read-only --tmpfs /tmp --entrypoint python pua-mvp:local -m pytest -q -p no:cacheprovider
docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint python pua-mvp:local -u -m tests.live.web
```

## 正式專案與清理

- 原生視窗由正式頁面開啟，使用者選取 `C:\ivy\code\personal-accounting-app`；已確認載入 commit `85550ae8b7fb1c620f8e05d71d9da62886030474`。瀏覽器控制核准逾時的那次原生選擇由使用者完成，不計為全自動操作。
- 舊概述重開時先清除追問累積的功能；明確重新分析後產生 9 個不同責任的功能，包含類別分布與現金流趨勢。圖表介面明示「文件支持，實作未確認」，沒有將被排除的來源當成已讀。
- UI 離開後 `/api/project` 為 null；重開 Docker worker，概述與保存結果完全相同，`needs_index` 為 false。快取 index 回應約 0.078 秒，結構索引時間仍為 `2026-11-12T02:54:30.506250+00:00`；[快取驗證](../artifacts/frontend/native-live/cache.json)。同 commit 不重新解析／呼叫概述的分支另有單元與受控 UI 測試驗證。
- 手動重新分析兩次因「模型尚未讀取並驗證引用來源」被拒絕，原概述保留。獨立的新 SDK 診斷確認：引用 `worker/src/index.ts:137–215`，實際讀取為 `1–200` 和 `199–309`，原驗證器誤要求單一讀取範圍涵蓋整段。已修正為同 commit、同檔案的連續完整覆蓋；任何缺行或其他 commit 仍拒絕。新增回歸先得到 2 failed／2 passed，修正後 Agent 12 項全過。未讀取歷史 Codex 工作階段紀錄。
- `frontend/src/App.vue` 仍被既有敏感內容防護排除；未讀取其內容或宣稱已確認圖表實作，畫面保留覆蓋限制。
- 已刪除舊 `prototypes/project-overview`、兩份被現行規格取代的設計／導覽提案、`debug.log`、過期 UI 產物、一次性診斷／舊驗收準備程式與測試暫存。全部完成後刪除 `task.md`，需求與情境保留在 spec.md。保留最新 UI 證據、正式服務紀錄、虛擬環境、工具狀態及 Docker 索引／登入 volume。
- **不建議整個刪除 docs**：本檔是目前串接與驗收紀錄；`verification.md` 保存歷史真實 SDK 證據；`windows-parser-approval.md` 說明仍存在的 Windows 限制。三份文件各有用途，已刪除兩份過期提案。

## 2026-11-13 模型與推理程度連動選單

- 行為依據：[spec.md §15.2](../spec.md#152-動態模型選擇)。沿用原模型模組、HTTP 入口與 SDK；沒有新增依賴或變更唯讀政策。
- 後端：模型清單保留支援程度，三個模型入口傳遞選擇；會話與訊息以可空欄位相容升級，概述與節點說明保留生成時設定。
- SDK 實測發現 `thread/resume` 仍沿用前次 turn 的程度，傳入 null config 也不會清除。實作保存乾淨環境基準；恢復的模型缺少基準時，以不執行 turn、不保存磁碟的 ephemeral thread 讀取 SDK 解析結果後卸載。環境未指定時解析模型預設，明確送給原 thread。

| 驗證 | 實際結果與範圍 |
| --- | --- |
| 新增測試 Red | 最初 8 項失敗，指出清單、參數傳遞、保存、非法值及預設恢復尚未實作。 |
| Python 全套回歸 | 第一輪 95 passed；後續針對實際 SDK 預設修正與概述中繼資料完成下列重驗，未重跑無關測試。 |
| 最終 SDK／保存／政策檢查 | `test_reasoning.py test_models.py test_runtime_policy.py test_conversations.py`：31 passed，包含恢復舊 thread 時排除 persisted effort、環境自訂預設及模型預設。 |
| 最終 Web／概述／程度檢查 | `test_web.py test_reasoning.py`：24 passed，包含概述生成設定、說明快取與重啟保存。 |
| Playwright 第一組 | E01、E02、C-B05、C-B07／C-B12：4 passed；實際 HTTP／索引／保存，受控模型。涵蓋兩層選單、取消、鍵盤、601／600／390px、批次固定設定、執行中改選與恢復。 |
| Playwright 第二組 | E03、D08／D12／D13：2 passed；缺少能力資訊時僅提供預設，未送出選擇不保存，既有小助理、脈絡與通知不受影響。 |
| 真實 SDK 協定 | 同一 thread 由 high 明確恢復到當時模型預設 low；環境基準為 null。以 `thread/read` 確認設定，turn 已中斷，不宣稱完成真實模型答案驗收。 |
| 靜態檢查 | 受影響前端模組及 native acceptance 腳本通過 Node 語法檢查；檢查桌面與窄畫面截圖。 |

- 證據：[第一組瀏覽器結果](../artifacts/frontend/reasoning-integration/playwright.json)、[第二組瀏覽器結果](../artifacts/frontend/reasoning-fallback/playwright.json)、[SDK 設定驗證](../artifacts/reasoning-baseline/sdk-default-verification.json)。
- 工作目錄沒有 Git 儲存庫，未初始化；修改前快照與差異置於 `artifacts/reasoning-baseline`。任務完成後移除 `clean_task.md`。
- 限制：完整真實模型回覆探測長時間未返回後中止，本輪只完成真實 SDK 設定協定檢查；未重建映像、重啟正式服務或執行 Docker 全旅程。Docker 使用者須依 README 重建映像並重選專案建立新 worker，才會套用後端變更。


### 最終版驗收補充

- 最終產品映像 `sha256:2984dcb55f3b537ff697d666caa5d79a47ef218849c3273fb6977f88a212590e`；host／image 產品 digest 一致：`0f12bb3177138e577380c4c427e57366e93a54794f218e08c59d301cb0f34717`。清單為 `artifacts/preparation/final-product.json`、`final-image-product.json`。
- 來源群組第 5 版在下一準備回合對驗證失敗節點最多自動重試一次；前景優先、兩組上限、逐項驗證與序列保存不變。持續失敗仍顯示未完成，成功資料不重算。
- 先前雙工作階段第 4 版第二輪 577.08 秒完成 242／244，cancelUpload 與依賴它的 core.js 檔案說明缺漏；保留 `p2-cold-2`，未當成通過樣本。第 5 版初次冷測因截圖發現窄版表格不易讀而停止，完成視覺修正後另開三個全新資料區重新驗收。
- 真實完整旅程通過後發現 390px 三欄表格壓縮長路徑，最終改成逐項直排，桌面維持表格且分類不斷行。已用真實回答及保存回答重開，在五種 viewport 再次檢查；窄版地圖也可拖曳並開啟功能，產物 `layout-final`。
- 真實問答、對話還原、通知、快取、跨語言及 B01～B16 對照集中於 [驗證紀錄](verification.md#準備改善驗收對照)，本段不重複維護測試清單。

- 任務繼承的舊版基準（本回合未重跑）：600.264 秒只完成 12／250；完整完成時間未知。舊快取 238／244 補齊 6 個約 138 秒，全部快取重開／重整約 5.137／3.434 秒。原始產物位置為 `C:/Users/fanny/AppData/Local/Temp/pua-pm-eval-20261115`，不是本次新版通過樣本，也不據此計算全量加速倍率。

## 2026-11-15 產品閱讀改善

- 行為權威為 spec.md §17，P01～P14 與六題正式驗收已移入規格；實作驗證與量測集中於 docs/verification.md。
- 首屏保留完整產品摘要、重要限制及專案級來源缺口；技術資訊預設收合，同義名稱合併但保留不同版本。三個建議問題只填入草稿，不自動送出。
- 功能展開先顯示有逐項證據的「流程／」主張，再連至既有實作符號與完整圖譜；閱讀順序不改寫 CALLS。流程資料未改變時保留 DOM，避免準備回應或來源返回重設焦點。
- 每項主張顯示來源類型；引用按需讀固定 commit 摘錄，原文與支持對象分開，可再開完整來源。錯版本或位置不符拒絕顯示；來源返回及關閉說明恢復有效觸發點焦點。
- 準備優先序透過 preparation_priority 能力與 priority_node 協商；前端預測下一批只能標排隊，不冒稱已開始。已完成內容不因其他批次完成而重建閱讀區，失敗和待處理分開計數。
- 真實回答檢視發現 verification 陣列曾使一般問答誤判為變更計畫、收起流程；改以 candidates／impact 判斷，保留一般流程及就近引用，入門建議標為閱讀順序。
- 三點追問保留三個行動與重要風險，補充查證可展開；從深處地圖切換問答／來源時重設頁面捲動，回地圖恢復原位置，避免窄版頂欄與輸入區離開視窗。
- 完整快取重開跳過無變更圖譜寫入，說明 JSON 以相同 UTF-8 格式解碼，避免大型文字的換行掃描；不改快取格式或增加背景模型呼叫。
- 重現入口：受控回歸 `tests/ui/frontend.spec.mjs`；真實六題 `tests/ui/product-journey.acceptance.mjs`；已保存真實內容的最終五尺寸閱讀驗收 `tests/ui/product-layout.acceptance.mjs`。後兩者不攔截模型或來源；固定 picker 只取代 OS 選檔。


## 2026-11-16 產品體驗調整

- 行為以 spec.md §17.5 A01～A15 為準；本輪實作及必要驗收已完成，結果與限制集中於 [驗證紀錄](verification.md#2026-11-16-產品體驗調整)，任務檔依使用者要求移除。
- 重新整理先讀取保存對話及目前工作；同工作階段以有限頻率接回結果。草稿在忙碌時仍可編輯，送出與重試分開停用；同路徑／commit 恢復頁面、圖譜、來源與閱讀位置。瀏覽器只保存定位與草稿，不保存答案或原始碼。
- 完整必要主張直接顯示，精簡追問優先顯示步驟；相同 commit／檔案／行號的引用共用摘錄且列出支持的主張。整體來源索引與專案級缺口按需展開，舊格式仍保留全部內容。
- 功能頁聚焦當前功能與有依據的流程，其他來源實作及直接關係可展開。工具列快速定位只搜尋已載入功能／方法的名稱與路徑，不呼叫模型；沒有功能歸屬的方法仍可抵達。
- 影響操作綁定指定回答，保留分類、理由與引用；重名符號降為檔案，新增計畫與歷史版本不建立目前圖節點。返回保留原答案及圖譜定位，不改寫圖譜關係。
- 新 worker 透過 conversation_readonly 與 explanation_refresh 協商獨立對話讀取及單項更新；舊 worker 缺能力時沿用原入口。舊說明在更新中與失敗時維持可讀，成功後才替換。
- 首頁提供用途、Git commit 與唯讀範圍；專案內只有一個切換入口。小助理、未讀、模型／推理、來源與既有取消行為沿用。
- 可見 Playwright 已完成受控失敗／恢復、Batch 九題與記帳六題真實旅程、五尺寸閱讀、三個獨立冷資料及暖快取驗收；舊格式單項更新使用真實快取的受控缺欄位副本，與自然舊資料分開記錄。
- 真實閱讀揭露宿主能力結論過度肯定及引用段內行號偏移；以 chat 查證界線及 MCP 可選逐行標號修正，再用相同問題與真實模型定向驗收。來源工具仍保留原文、固定 commit 與原有讀取限制。
- YOLO／never 維持不變，本機服務改採工具管理的前景 PTY，真實測試已正常啟停；拒絕層診斷與預防方法見驗證紀錄中的「Codex 命令政策診斷與恢復」。
