# RepoLore 驗證紀錄

main 0.3.0 尚未以真實模型驗收。「全量準備」數據對應 v0.1.0，該版開啟專案後會自動在背景準備概述與節點說明。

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
$repoloreZip = 'artifacts/release/RepoLore-<版本>-windows-x64.zip'
$repoloreCodex = 'C:\path\to\codex.exe'
py -3.13 packaging/windows/check.py $repoloreZip
py -3.13 -m tests.support.windows_responses_fixture $repoloreZip --codex $repoloreCodex
py -3.13 tests/live/windows_release.py $repoloreZip --codex $repoloreCodex
```

## 閱讀、來源與問答

### 0.3.0 整合（2026-12-20）

Windows x64、Python 3.13.13、Node.js 24.15.0、Playwright 與 Chromium，對應 main `8a6044f`（含 T29～T34）。使用合成 Git 專案、受控選檔器與模型替身，執行方式見[開發指南](development.md#重跑測試)。

- 完整 pytest 通過 510／510。
- 前端單元測試 `node --test tests/ui/*.test.mjs` 通過 16／16。
- 完整 Playwright 通過 108／108，未跳過；`S03` 首次失敗後由設定的重試通過。
- 本機建置 `RepoLore-0.3.0-windows-x64.zip`，SHA-256 `a84bb325346a7ee7027af9a56002150a4f5b5eb767f2a1fcfdab117869704bb9`，同時產出 `install.ps1`。`packaging/windows/check.py` 驗證解壓後的內附 Python、Git、ripgrep、SDK 載入與三種語言索引。
- 一行安裝指令以本機 HTTP 在 Windows PowerShell 5.1 執行 `irm | iex` 安裝成功。`v0.3.0` 由 GitHub Actions 發行成功，`latest/download/install.ps1` 可下載，內嵌網址指向 `v0.3.0` 的 ZIP，SHA-256 與發行頁的 `.zip.sha256`（`62826a41…`）一致；尚未從 GitHub 實際執行安裝。
- 未執行真實模型、token 用量實測、原生選檔對話框與中文輸入法的實機驗收。

### 0.2.0 整合（2026-12-20）

Windows x64、Python 3.13.13、pytest 9.2.0、Node.js 24.15.0、Playwright 1.61.0 與 Chromium，對應 main `d745a96`。使用合成 Git 專案、受控選檔器與模型替身，執行方式見[開發指南](development.md#重跑測試)。

- 完整 pytest 通過 472／472，含 15 組跨生態系分層 fixture。
- 前端單元測試 `node --test tests/ui/*.test.mjs` 通過 7／7。
- 完整 Playwright 通過 100／100，未跳過或重試，只驗桌面網頁版。
- 本機建置 `RepoLore-0.2.0-windows-x64.zip`，SHA-256 `12c2d090b2e7eaa103781852b2c63873dedef3c9f5d56cbde675daf9c4f74beb`。`packaging/windows/check.py` 驗證解壓後的內附 Python、Git、ripgrep、SDK 載入與三種語言索引。
- 另以使用者授權的真實專案資料副本（不呼叫模型）檢視地圖、詳情與問答版面，並在 7 個本機專案比對本機分層的前後端歸屬。
- 未執行真實模型、原生選檔對話框、中文輸入法與 0.1.0 升級搬移的實機驗收。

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
