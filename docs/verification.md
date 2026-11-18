# 驗證紀錄

## 首次閱讀與漸進式功能介紹（2026-11-18）

| 操作 | 實際觀察 |
| --- | --- |
| 初次開啟與準備 | Playwright 在 390px 至 1780px 視窗操作選檔、鍵盤展開資料夾條件、取消、讀取失敗與重試。背景說明依執行模式提示可否提問。此組採本機 HTTP 服務、合成專案與模型替身。 |
| 閱讀既有說明 | 測試專案的「批次狀態」原本展開方法輸入、輸出和處理流程。新版先顯示「取得批次狀態」，鍵盤可展開原文與來源。 |
| 真實模型與來源 | 對同一合成借書專案以 gpt-6.2-sol 比較新舊說明。新版先說明可借冊數如何影響結果。Playwright 從正式網頁送出使用例子題，回答區分「剩一本時回傳已保留」與「是否真的替讀者留書」。從功能步驟開啟 `reserve.py` 第 1–4 行後返回，焦點回到同一引用。另以技術追問驗證可借冊數為 0 的回傳值及行號。 |

## PowerShell 貼上安裝（2026-11-18）

Windows x64 成品 `ProjectAgent-0.1.0-windows-x64.zip`，74,026,854 bytes，SHA-256 為 `b2265e28e1c187c40bb323d6470cf86dd7dc26caed71274ef34275730dc3e201`。

| 驗收 | 實測結果 |
| --- | --- |
| 發行指令與安裝 | 以本機 HTTP 測試站提供 ZIP，Windows PowerShell 5.1 在 Restricted 原則下完成下載、校驗與安裝。長路徑授權檔及其 Windows 下載來源標記可讀。另以 Bash 產生 Release 說明，確認可複製區塊與建置成品一致，網址含指定儲存庫、版本與檔名。 |
| 首次啟動 | 使用最終包的桌面入口與真正的 Windows ShellLink，在隔離桌面讀回捷徑目標、參數與工作目錄。測試接管桌面位置、登入方式、瀏覽器與服務結束，以真正 Codex CLI 及合成登入資料驗證交接。Chromium 149 開啟本機首頁（HTTP 200），「選擇本機資料夾」按鈕可見且可用。 |
| 安裝相容性與恢復 | 3 項 PowerShell 整合測試涵蓋搬移後的手動建置包、離線重貼、成功與失敗更新、併發安裝，以及 404／校驗失敗的簡短提示與非零退出碼。另有 206 項 Python 回歸通過，含 19 項桌面測試。 |
| 分析能力 | 解壓成品通過 Git、ripgrep 與三語言索引檢查。以正式 CLI／SDK／MCP 及本機模型替身完成概述、回答引用、未提交檔案隔離，重開後可恢復對話。 |

此輪驗收使用隔離帳戶。個人帳戶的瀏覽器 OAuth 授權、公開 Release 網址與受管理裝置的 Explorer 雙擊結果須在對應環境確認。桌面捷徑的既有裝置限制見下方紀錄。

## Windows 桌面捷徑

2026-11-18 於 Windows 11 Pro x64 驗證，成品 SHA-256 為 `8cb781d24b819ff0b327a8250d56b462bb6c80d847376ea637e6abc3aedf5936`。

| 項目 | 結果 |
| --- | --- |
| 建立與更新 | 192 項 Python 回歸通過。使用 Windows Shell COM 建立並讀回中文、空白路徑的捷徑；同名外來捷徑保留，重複啟動沿用原連結，更新後指向新位置。 |
| 本機安裝與雙擊 | 在 OneDrive 桌面建立捷徑並核對目標、參數與工作目錄。第一次透過 Shell 開啟回傳 1223（取消）。使用者同意重新開啟後，Windows App Control 明確拒絕網路來源的危險副檔名。此機的捷徑啟動未通過，直接執行隨包簽章 Python 的成品測試通過。 |
| 成品流程 | 解壓後通過三種語言的索引檢查。使用實際 Codex CLI／SDK／MCP 與本機模型替身完成問答、commit 引用、未提交檔案隔離及重新啟動後對話恢復。 |

## Windows x64 發行驗收（2026-11-18）

環境為 Windows 11 Pro x64 build 26200、Codex CLI 0.169.1。2026-11-18 首輪套件為 74,024,263 bytes，SHA-256 為 `9d1d193f582856225b36a6c7fc112cb541bf240683ccd23ef969988ff3f42f66`。下表記錄該輪測試。新版 ZIP 請使用同批發行的校驗檔。

| 驗收項目 | 觀察結果 |
| --- | --- |
| 快取為空的建置機 | 在獨立純來源目錄重新下載 CPython、MinGit、ripgrep 與 36 個 Windows wheel 並核對 SHA-256。兩次建置的執行內容相同。ZIP 時間戳和部分套件安裝清單不同。 |
| 下載後啟動 | 對 ZIP 加上網際網路來源標記，用檔案總管解壓。確認內附 Python 保有 ZoneId=3、Authenticode 簽章有效。使用該 Python 啟動並完成成品模型介面驗收。 |
| 自動化回歸 | 當次 Python 全量 190 項通過。Playwright 全量 96 項通過。瀏覽器測試採用合成專案與模型替身。 |
| 原生選檔 | 更換最外層啟動入口前，實際操作網頁按鈕與 Windows 資料夾選擇器。取消後回到空工作區。選擇含中文與空白的路徑後取得正確 HEAD。 |
| 成品模型介面 | 限制 PATH 僅保留 Codex 與 Windows 系統工具。使用真實 CLI／SDK／MCP、解壓後的執行環境及本機 Responses 測試服務，完成索引、含 commit 與行號的回答、未提交內容隔離、重啟後恢復索引與對話。 |
| 託管模型 | Docker 內以已登入的帳號對合成專案完成概述、方法說明與變更影響分析。Windows 測試帳號含全域指令，需要先完成專用官方登入，該環境的託管模型流程待驗。 |

自製未簽章 EXE 在此機觸發 Code Integrity 3077／3033。候選 CMD 能從一般解壓目錄啟動，但透過檔案總管解壓的網路下載檔遭 App Control 拒絕。發行包採用 Python Software Foundation 簽署的直譯器與標準模組命令。GitHub hosted runner 與公開 Release 下載網址須待實際發布時驗證。

### 重跑成品驗收

從儲存庫根目錄執行。將 `$puaZip` 改為待驗收的 ZIP，將 `$puaCodex` 設成已安裝的原生 `codex.exe` 完整路徑。前兩項為離線功能與本機模型介面檢查，最後一項使用已登入帳號的託管模型額度。

```powershell
$puaZip = 'artifacts/release/ProjectAgent-0.1.0-windows-x64.zip'
$puaCodex = 'C:\path\to\codex.exe'
python packaging/windows/check.py $puaZip
python -m tests.support.windows_responses_fixture $puaZip --codex $puaCodex
python tests/live/windows_release.py $puaZip --codex $puaCodex
```

Python、瀏覽器與 Docker 的開發回歸入口見 [開發與測試](development.md)。

## 其他已量測的行為

| 測試條件 | 結果與證據 |
| --- | --- |
| 冷啟動全量與暖重開（2026-11-16） | Batch-Console `108c62653a306cf8ca67c6a6031707c44b014c9a`、同一 Docker 映像、gpt-6.1-sol、三個全新 volume。選取專案到所有節點可讀分別為 534.022、517.725、588.702 秒。節點完成數為 244／244、244／244、250／250。暖重開 4.567、4.116、4.182 秒，三次均零新增模型回合。結果對應這個專案、模型及執行環境。本機報告位於 `artifacts/round2-fixes/performance.json`。 |
| 快取與引用（2026-11-17） | 在 101 節點的既有專案重開，畫面 5.790 秒可讀，無新增模型或索引事件。瀏覽器重新整理後接回進行中的問題，從功能進入方法與固定 commit 的原始碼，再返回原焦點。本機報告位於 `artifacts/product-audit-20261117/`。 |
| 舊功能介紹更新（2026-11-18） | Playwright 操作 8766 的 personal-accounting-app `85550ae8b7fb1c620f8e05d71d9da62886030474`，真實模型更新 9 項功能介紹；更新前後功能 ID 與關係完全一致。確認來源返回原焦點、390px 閱讀不溢出；暖重開 5.263 秒可讀，僅請求快取，未要求重新索引或生成。16 項前端定向測試通過（12 個受控模型瀏覽器案例、4 個排程案例）；Python 快取、概觀重用與失敗保留回歸通過。驗收截圖及專屬暫存已清理，重驗入口為 `tests/ui/cases/pm-focus.mjs`、`tests/ui/cases/preparation.mjs`、`tests/test_explanation_batches.py` 與 `tests/test_web.py`。 |
| 跨 commit 的來源變更 | Docker 真實 SDK 在 Python 來源改動、Java／Vue 情境的 TypeScript 檔案重新命名後，回答引用新值及新路徑。未提交的測試標記排除於答案之外。重跑入口為 [Python 情境](../tests/live/acceptance.py) 與[跨語言情境](../tests/live/languages.py)。 |
| 中文輸入法 | 真人組字時按 Enter 選字，請求數維持 0。再次按 Enter 送出後，測試後端只收到一筆「測試」。當時事件記錄器的最後斷言失敗，保存的是實際請求及人工核對結果。重驗入口為 [原生操作腳本](../tests/ui/native.acceptance.mjs) 的 `--ime`。 |

`artifacts/` 為本機驗收輸出，排除於版本控制。重新執行測試可在當前版本產生新證據。

## Windows 原生解析器診斷

2026-11-11 曾觀察到 Code Integrity 3077／3033 指向 Tree-sitter 主套件的 `.pyd`。當時 Smart App Control 啟用、該檔無 Authenticode 簽章且無下載來源標記。之後的原生語言測試與 Windows 成品驗收成功載入解析器，安全設定維持原狀。

若再次發生，先核對例外、事件時間、受阻檔案與政策識別碼，再用下列命令測試實際語言解析。將結果與本次 Windows 環境一起記錄。

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_languages.py -q
```

## Codex 命令政策診斷與恢復（2026-11-16）

1. 先記下動作、時間、呼叫 ID、原始錯誤及工作階段的有效核准模式，確認是否已建立程序。`blocked by policy` 本身不足以判定模型自動審查曾介入。
2. 依錯誤來源查證。程序建立前的拒絕先查 Codex 執行政策。腳本載入失敗查 PowerShell 執行原則。已指定檔案的 Windows 載入失敗查 Code Integrity。Docker 或應用程式有退出碼時查該程序輸出。
3. 若工作只需驗收本機服務，可使用受工具管理的前景程序，分別取得啟動、健康檢查與正常停止的結果。2026-11-16 曾用這種方式完成 HTTP、Docker worker 及 Playwright 的冷／暖驗收。
4. 若原動作仍受限，依具體拒絕原因使用正式核准或支援管道。保留既有授權與安全設定，避免重試相同拒絕命令或改寫成間接執行。

當時的 Codex 0.169.0 在 `approval_mode=never` 下也能依內建命令分類拒絕執行。新版本請重新核對有效政策。[該版執行政策](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/exec_policy.rs#L824) · [Windows 命令分類器](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/shell-command/src/command_safety/windows_dangerous_commands.rs#L97)
