# RepoLore 驗證紀錄

目前 main 尚未以真實模型驗收。「全量準備」數據對應 v0.1.0，該版開啟專案後會自動在背景準備概述與節點說明。

## Windows 安裝與使用

| 驗收範圍 | 實際觀察 |
| --- | --- |
| 公開發行（2026-11-19） | 由公開 README 開啟最新發行頁，抵達 v0.1.0。匿名下載 ZIP 與校驗檔，核對 74,039,369 bytes 與 SHA-256 `ca5876553525d75a2907c00ac8277109f341611687d6eabbfbf6206597358caa`。發行頁展開的指令與產生器輸出逐字相符。 |
| 依 README 安裝 | 在 Windows PowerShell 5.1 執行發行頁指令，實際從 GitHub 下載、校驗、解壓至新目錄並開啟首頁。71 份安裝資源逐一對應 ZIP。另將相同 ZIP 解壓至獨立目錄，執行 README 的手動命令。兩個入口均用 Chromium 確認頁名與可操作的「選擇本機資料夾」。 |
| 重開與裝置政策 | 真實捷徑目標與參數正確；本機 Windows App Control 攔下來自網路成品的捷徑啟動。重貼原版指令顯示「此版本已安裝」並開啟首頁，直譯器時間戳相同。 |
| GitHub 建置 | 標籤原次建置成功，安裝測試因 Windows PowerShell 子程序找不到 `Get-FileHash` 中止。改由 Windows PowerShell 5.1 執行並優先載入其內建模組後，原三項測試及解壓檢查均通過。發布採用該次產物，核對其產品資源及快速開始文件對應既有標籤。[通過的工作流程](https://github.com/ivyliu1201/repolore/actions/runs/44472329357) |
| 本機建置（2026-11-19） | 以 Windows x64、Python 3.13.13、乾淨的原始碼副本重建 0.1.0。解壓驗證涵蓋內附 Python、Git、ripgrep、SDK 載入，以及 Python、Java、Vue 三種來源的索引。71 份產品程式、設定、Prompt 與網頁資源對應目前版本，文字換行格式已正規化比對。 |
| 安裝與桌面行為（2026-11-19） | 22 項安裝器與桌面測試通過，涵蓋在 Windows PowerShell 下載及核對 ZIP、搬移 Actions 測試包、離線重貼、併發安裝、更新失敗保留舊版、登入交接與捷徑。安裝器整合案例用本機 HTTP 與測試入口。首次執行時系統共用 pytest 暫存目錄拒絕存取，改用新建的獨立測試目錄後全數通過。 |
| 已登入帳號使用成品（2026-11-19） | 本機與 GitHub 各自建置的 ZIP 都通過同一套真實模型驗收。限制 PATH 後，以成品的 `--project` 選定合成專案，從實際 HTTP 服務取得模型清單與概述。回答包含已提交的回傳值、同版檔案與行號，排除未提交值。重開後可讀回相同索引與回答，目標工作變更仍在。此次沿用既有 Codex 登入，未重走新帳號 OAuth。 |
| 原生選檔與捷徑（2026-11-18 至 19） | 在真實 Windows 桌面從網頁開啟原生選檔視窗，選取專案後進入工作區。另曾從對應產品提交 `072db48` 的本機捷徑開啟首頁並核對前端檔案。早期帶網際網路來源標記的捷徑曾被該機 App Control 攔下，直接啟動隨包 Python 成功。 |

本機建置與 GitHub Actions 各自產生 ZIP，封存時間會影響雜湊。核對使用者下載的 ZIP 時，以同一個 Release 所附的 `.zip.sha256` 為準。[正式發行頁](https://github.com/ivyliu1201/repolore/releases/latest)

### 重跑成品驗收

從儲存庫根目錄執行。指定待驗 ZIP 和本機原生 `codex.exe` 的實際路徑。依序可檢查離線解析、本機模型替身與已登入帳號的託管模型。最後一項使用帳號額度。

```powershell
$repoloreZip = 'artifacts/release/RepoLore-0.2.0-windows-x64.zip'
$repoloreCodex = 'C:\path\to\codex.exe'
py -3.13 packaging/windows/check.py $repoloreZip
py -3.13 -m tests.support.windows_responses_fixture $repoloreZip --codex $repoloreCodex
py -3.13 tests/live/windows_release.py $repoloreZip --codex $repoloreCodex
```

## 閱讀、來源與問答

### T21 地圖送出清單與驗收腳本（2026-12-18）

Windows、Python 3.13.13、pytest 9.2.0、Node.js 24.15.0、Playwright 1.61.0 與 Chromium。使用合成 Git 專案、受控選檔器與模型替身，執行方式見[開發指南](development.md#重跑測試)。

- 完整 pytest 通過 343／343，涵蓋重新開啟、增量更新與只換 commit 時保存的送出紀錄。
- 完整 Playwright 通過 90／90，未跳過或重試。重新整理時測試服務曾記錄 `WinError 10053`，接回問題與長回答定位均通過。
- 在 1440 與 390 像素寬度檢視地圖狀態卡。展開後可查看上限標示、用量長條與來源，地圖落後目前版本時仍開啟地圖版本的片段。
- [獨立腳本](development.md#獨立瀏覽器驗收)在本機 8768 埠重跑通過。工作區驗證兩種桌面尺寸，原生腳本執行 `--layout`、`--usage`。產品旅程在合成專案加入 `confirmUpload`，執行 `batch` 第 0、5 題，涵蓋等待時閱讀來源、重整接回、修改位置與重開專案。
- 未執行 ZIP、真實專案與模型、原生選檔對話框或中文輸入法驗收。

### T20 停止模型工作（2026-12-18）

在 Windows 用 Python 3.13.13、Playwright 1.61.0、Chromium、合成 Git 專案與模型替身重驗合併版本 `623bfdf`。完整 pytest 通過 342／342。

Playwright 在獨立副本以無頭模式、`slowMo: 0` 執行 88 項，通過 85 項。停止說明、重開說明快取與實際視窗縮放 3 項改用原設定（有視窗、`slowMo: 700`）重跑，通過 3／3。

### T19 問答與修改規劃（2026-12-18）

使用 Windows、Chromium、合成 Git 專案與模型替身。執行方式見[開發指南](development.md)。本輪不含 ZIP 與真實模型。

- 完整 pytest 通過 333／333。
- 完整 Playwright 通過 85／85，未跳過或重試。重新整理頁面時測試伺服器曾記錄 `WinError 10053`，接回問題與長回答定位案例均通過。
- 1440×900 與 1280×800 下，問答頁開關詳情面板均無水平捲軸。從完整檔案返回後保留對話捲動位置，關閉詳情後鍵盤焦點可回到圖上節點。另檢視 390px 的修改位置卡，以及桌面版等待進度與隱私頁長條圖。

Playwright 由 77 項增至 85 項，新增 8 項、修改 8 項，未刪除案例。

<details>
<summary>新增 8 項</summary>

1. `T19 candidates use the cited declaration range and its indexed node type`
2. `T19 impact limits direct callers and routes only supported relations across layers`
3. `T19 plan groups positions, opens anchors and returns to the same conversation position`
4. `T19 optional-only plan omits empty cards and columns`
5. `T19 model markup in reasons and proposed paths stays inert`
6. `T19 ordinary answer preserves evidence and links the collapsed disclosure list`
7. `T19 progress shows only observed stages, locations and actual counts`
8. `T19 privacy scales file counts and distinguishes empty exclusions`

</details>

<details>
<summary>修改 8 項</summary>

| 案例 | 驗證重點 |
| --- | --- |
| A12 A13 | 從個別回答的修改位置卡開啟詳情，歷史版本不套用目前圖譜。 |
| U04 | 「做法與順序」保留連續編號與子項目。 |
| D08 D12 D13 | 送出後仍可在問題上方看到節點脈絡。 |
| T05 R16 | 修改位置卡列出程式、測試、文件與新增項目，保留共用引用及窄螢幕排列。 |
| T07 R14 R15 R19 | 一般回答的證據預覽提供「在詳情查看來源」入口。 |
| R01 R02 | 修正後的候選以修改位置卡呈現。 |
| R04 R06 | 桌面與窄螢幕可查閱 12 個修改位置，從詳情開啟完整檔案後可返回原卡片。 |
| T18 隱私彙總 | 分開檢查目錄長條與送出次數前十名的檔案長條。 |

</details>

### T18 功能地圖與專案框架（2026-12-18）

使用 Windows、Chromium、合成 Git 專案與模型替身。執行方式見[開發指南](development.md)。本輪不含 ZIP 與真實模型。

- 完整 pytest 通過 332／332。跨 commit 重新查證的說明保留生成版本，一般快取維持既有回傳欄位。
- 完整 Playwright 通過 77／77，未跳過或重試。前一輪在第 76 項因 Chromium 載入 `map-view.js` 回報 `ERR_NO_BUFFER_SPACE` 而中止該案例，重跑全套通過。
- 1440×900 與 1280×800 展開兩側面板時頁面沒有水平捲軸，收合後主畫面回復原寬。另檢視 390px 的選擇資料夾、模型選單與問答畫面。

Playwright 由 110 項調整為 77 項。保留或改寫 67 項，包含全數問答案例。舊版 P20 移除技術徽章斷言，由 `P20 mismatched excerpt stays unreadable and technology versions remain distinct` 改名為 `P20 mismatched excerpt stays unreadable`，不重複計入增刪。

<details>
<summary>新增 10 項</summary>

1. `T18 backend layers and verified count`
2. `T18 frontend columns and unclassified implementations`
3. `T18 mixed flow, typed edges, compact selection and node context`
4. `T18 fourteen symbols stay separate and fifteen merge by file`
5. `T18 changed files, filtered structure and incremental map update`
6. `T18 panels release space and Escape closes details at desktop sizes`
7. `T18 pinned full source restores node position and expands additional callers`
8. `T18 consent gates explanation and preserves cached generation metadata`
9. `T18 privacy aggregates disclosures, saves all patterns and confirms clearing`
10. `T18 filenames and model markup remain inert text`

</details>

<details>
<summary>刪除 43 項舊版面案例</summary>

舊版功能卡、摺疊介紹、分組與縮放畫布、說明對話框已移除。仍適用的操作由分層表、雙面板、快取、問答及來源閱讀案例驗證。參數化案例依實際執行次數計算。

1. `U02 repeated feature introduction appears once before and after explanation loading`
2. `U01 U02 mixed cache readiness and inline flow refresh recover after failure`
3. `Graph projection preserves hidden implementations and separates unverified edges without DOM`
4. `Graph groups identify actual declarations and explain verified relation direction without duplicating nodes`
5. `A supported flow reveals secondary functions inside the same declaration group`
6. `UX19 a busy method stays compact and its distinct call targets remain reachable`
7. `A08 A13 orphan lookup stays reachable and ambiguous symbols fall back to file`
8. `P18 explicit supported flow leads to implementation without inventing graph edges`
9. `D06 D07 D10 direct feature expansion keeps evidence-backed edges and supplementary relations`
10. `UX02 UX03 dense relationships collapse and preserve readable nodes`
11. `S01 S02 S03 S04 progressive graph and explanation dialog`
12. `U02 S08 grouped core relations preserve all supplementary evidence`
13. `P23 deep narrow map switches to a bounded chat without carrying page scroll`
14. `U03 dialog close and ask controls remain aligned for long titles at supported sizes`
15. `S04 narrow dialog stays reachable and graph can be dragged`
16. `T07 R01 R02 dense maps, relations and responsive geometry`
17. `M01 selecting a feature starts at its purpose and flow instead of skipping to the graph`
18. `M02 catalog and graph remain accessible on desktop and phone with readable source roundtrip`
19. `a feature awaiting plain-language copy leads with its catalog purpose and retains the full original`
20. `PM10 feature reading has one catalog entry, visible limits and contextual question`
21. `PM15 legacy structured summary keeps one flow in the feature reader`
22. `feature reading separates legacy technical sections from purpose and visible limits`
23. `a missing purpose falls back to the catalog while preserving a cached limit and its source`
24. `PM16 narrow feature reading expands implementation graph only when requested`
25. `PM11 initial indexing does not present an empty graph or failure warning`
26. `PM-G06 method purpose is readable before opening from graph and search`
27. `PM-G01 legacy feature offers a readable next step without promising a flow`
28. `PM-G02 explicitly requested feature gains flow guidance and truthful card labels when evidence arrives`
29. `PM-G03 cached explanation without flow evidence states its limit without inventing steps`
30. `PM-G04 flow refresh retains reading focus on the map`
31. `PM-G04 flow refresh retains reading focus through explanation and source`
32. `Q03 legacy flow appears once while supporting evidence and full source remain reachable`
33. `Q04 Q05 mobile feature-first reading keeps graph and current analysis state accessible`
34. `R01 feature has one reading surface with sources and refresh`
35. `R06 common toolbar actions have named icons`
36. `P17 product overview keeps purpose visible while detail and technology start collapsed`
37. `UX01 compact first viewport and meaningful overview edges`
38. `T02 R03 two pages, integrated overview and evidence-backed badges`
39. `U01 S06 S07 S09 collapsible overview, left navigation and zoom scale`
40. `R05 relation grouping retains every symbol and distinct evidence`
41. `R05 duplicate import rows expand symbol differences without changing the graph`
42. `D01 D02 D05 D10 plus opens a wide dialog without losing the extended map or source position`
43. `D03 D04 D11 long explanations keep flow, limits and exact source references readable`

</details>

### 舊版閱讀與問答（2026-11）

以下是 2026-11-18 至 19 的驗收紀錄。真實記帳專案的來源 commit 為 `85550ae8b7fb`。測試操作入口與環境見[開發指南](development.md)。

| 情境 | 已觀察行為與限制 |
| --- | --- |
| 函式關係 | 逐一展開 9 個功能，每一宣告種類只出現一組、同一節點只出現一次。實作圖省略 CALLS 線，選取卡片能沿已查證的方向追蹤。`validateTransactionPayload` 呼叫 `validateAiSuggestionMetadata`，後者可展開 8 個相異對象，包括 `isRecord`。1440px 與 390px 都可讀取完整名稱，手機可點回呼叫端。對應的兩組定向驗收各有 9 與 16 項通過，案例有重疊。 |
| 介紹、節點與來源 | 專案介紹集中用途與整體缺口，功能限制留在相關功能。索引重解析後，533 個節點 ID、9 個功能名稱與引用、915 條關係的端點與依據保留。讀取 533 份同版說明，300 個程式宣告可顯示用途或有據行為。51 個只有推論的檔案保留用途待確認。 |
| 問答與返回 | 真實模型分別說明驗證失敗時是否已寫入、第二筆寫入失敗後第一筆是否保留。從回答可打開同版 `worker/src/transactions.ts` 並回到原引用。Playwright 驗證桌面與窄螢幕操作、重新整理接回問題及焦點恢復。 |
| 全量回歸 | 同輪瀏覽器案例 108/109 通過。一項輸入法與重試情境逾時，之後獨立連跑兩次通過。問答、說明批次及知識快取的 62 項 Python 測試通過。另一次人工中文輸入法驗收觀察到選字時零請求、再次 Enter 只送出一次；該次事件記錄器最後的斷言失敗。 |

## 索引與快取效能

- **冷啟動與暖重開**　2026-11-16 以 Batch-Console `108c6265`、相同 Docker 映像及 gpt-6.1-sol 在三個新資料卷執行全量準備，分別耗時 534.022、517.725、588.702 秒。暖重開為 4.567、4.116、4.182 秒，三次均零新增模型回合。
- **同版重用**　2026-11-18 記帳專案更新 9 項功能介紹後，既有功能 ID、引用與節點說明可沿用；一次暖重開 5.263 秒可讀，只請求快取。
- **跨版本**　Docker 真實 SDK 驗證過 Python 來源改動，以及 Java／Vue 專案內 TypeScript 檔案重新命名。回答改引新版本的值與路徑，排除未提交標記。[Python 驗收](../tests/live/acceptance.py) · [跨語言驗收](../tests/live/languages.py)

## Windows 原生解析器診斷

2026-11-11 曾觀察到 Code Integrity 3077／3033 指向 Tree-sitter 的 `.pyd`。後續原生與成品測試均成功載入。若遇到相同錯誤，核對事件時間、受阻檔案與政策識別碼，再執行 `.\.venv\Scripts\python.exe -m pytest tests/test_languages.py -q` 檢查實際解析結果。

## Codex 命令政策診斷與恢復（2026-11-16）

1. 記下動作、時間、呼叫 ID、原始錯誤及有效核准模式，先確認是否建立程序。`blocked by policy` 單一訊息不足以識別拒絕來源。
2. 程序建立前被拒絕，查 Codex 執行政策。PowerShell 腳本無法載入，查執行原則。Windows 阻止指定檔案載入，查 Code Integrity。已有程序退出碼，先看該程序的輸出。
3. 本機服務可用受工具管理的前景程序驗證啟動、健康檢查與停止。仍受政策限制的動作，依具體拒絕原因使用正式核准管道。[該版 Codex 執行政策](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/exec_policy.rs#L824)
