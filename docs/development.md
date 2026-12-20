# 從原始碼開發與測試

[安裝發行版](../README.md#安裝-windows-x64-版)不需建置。以下命令在含 `pyproject.toml` 的儲存庫根目錄以 PowerShell 執行。

## 從原始碼建置 Windows 發行包

從 GitHub 的 **Code → Download ZIP** 取得原始碼並解壓縮，或使用本機 checkout。準備 Windows x64、64 位元 Python 3.13（含 pip）與網路連線，執行下列命令。使用 Windows Python Launcher 可明確選到 3.13。

```powershell
py -3.13 packaging/windows/build.py
```

成品在 `artifacts/release/`，包括 ZIP、`.zip.sha256`、`install.ps1` 和同內容的 `.install.txt`。兩份腳本皆用 UTF-8 BOM。[Windows 發行流程](../.github/workflows/windows-release.yml)會核對雜湊、驗證解壓成品並測試[安裝流程](spec.md#11-windows-x64-可攜版)。

| 來源 | 如何使用成品 |
| --- | --- |
| 本機建置 | 腳本使用 ZIP 的絕對檔案 URI。保留原位置，將 `.install.txt` 全文貼到 PowerShell。跨機只需帶 ZIP，依包內 [Quickstart.txt](../packaging/windows/Quickstart.txt) 啟動。 |
| 手動執行 GitHub Actions | 下載 `windows-x64` 產物，解開外層封存檔。在內層 ZIP 所在目錄開啟 PowerShell，貼上 `.install.txt` 全文。 |
| 標籤發行 | Git 標籤須為 `v<pyproject.toml 版號>`。腳本的 ZIP 網址固定指向該標籤。 |

## 建立開發環境

準備 64 位元 Python 3.13、Git 與 ripgrep。執行模型情境時另需可用的 Codex 登入環境與網路。建立專案內的虛擬環境，依 `pyproject.toml` 安裝執行與測試套件。

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -c "import subprocess,sys,tomllib; p=tomllib.load(open('pyproject.toml','rb'))['project']; subprocess.check_call([sys.executable,'-m','pip','install',*p['dependencies'],*p['optional-dependencies']['test']])"
```

## 選擇執行入口

| 工作 | 命令與條件 |
| --- | --- |
| 開發 Windows 桌面流程 | `.\.venv\Scripts\python.exe -m app.desktop`。使用本機 Codex CLI、Git 與 ripgrep。打包後的桌面捷徑需用成品驗收。 |
| 命令列（CLI） | `.\.venv\Scripts\python.exe -m app.main <指令> C:\code\my-project`。[各指令與資料庫選項](spec.md#71-入口) |
| 開發 Docker 網頁流程 | 完成下方的容器登入後，執行 `.\.venv\Scripts\python.exe -m app.web --port 8766`，開啟終端機顯示的本機位址。 |

第一次執行 `map`、`ask` 或 `chat` 時，若同意送出，請加 `--accept-sending`。`ask` 在路徑後接引號包住的問題。`chat` 用 `/exit` 結束。`map --rebuild` 完整重建地圖。

### 設定對照表

| 位置 | 設定鍵與規格 |
| --- | --- |
| [環境變數範例](../.env.example) | [`REPOLORE_DATA_DIR`](spec.md#71-入口) · [`REPOLORE_MODEL`、`REPOLORE_REASONING_EFFORT`](spec.md#81-模型選擇) |
| [agent.toml](../app/config/agent.toml) 的 `[agent]` | [`model`、`reasoning_effort`](spec.md#81-模型選擇) · [`request_source_chars`、`map_source_chars`、`auto_rounds`](spec.md#35-送出量限制) |

## Docker 建置與登入

Docker 資料卷（volume）`repolore-web-<路徑雜湊>` 隔離各專案資料。`repolore-codex` 保存模型登入，可重跑登入指令授權。

```powershell
docker build -t repolore:local .
docker run --rm -it --mount type=volume,source=repolore-codex,target=/home/agent/.codex --entrypoint codex repolore:local login --device-auth
docker run --rm --mount type=volume,source=repolore-codex,target=/home/agent/.codex --entrypoint codex repolore:local login status
```

依 Codex 顯示的網址與裝置代碼完成授權。若裝置登入受限，確認帳號或工作區的裝置代碼登入設定。[官方登入說明](https://learn.chatgpt.com/docs/auth?surface=cli)

[`app/` 指紋不符](spec.md#9-唯讀與執行防線)時會顯示「Docker 映像與目前程式不一致，請在專案根目錄執行 `docker build -t repolore:local .` 後重新選擇專案」。主機 HTTP 程式改動需要重啟服務。前端靜態檔更新後重新整理網頁即可。

直接在容器測試 CLI 時，將來源以唯讀模式掛載，並為每個目標專案選擇獨立的資料卷。若目標是 Git worktree，外部 Git 物件目錄也必須能由容器存取。

```powershell
$repoloreRepo = (Resolve-Path -LiteralPath 'C:\code\my-project').Path
$repoloreArgs = @(
  '--rm', '--read-only', '--tmpfs', '/tmp',
  '--mount', "type=bind,source=$repoloreRepo,target=/repository,readonly",
  '--mount', 'type=volume,source=repolore-data-my-project,target=/data',
  '--mount', 'type=volume,source=repolore-codex,target=/home/agent/.codex'
)
docker run @repoloreArgs repolore:local index /repository
docker run @repoloreArgs repolore:local status /repository
```

## 重跑測試

- 每個任務須通過完整 pytest 與審查。行為變更時同步更新斷言，不可只刪除、略過或放寬。
- 所有任務合併後才跑一次完整 Playwright（僅桌面網頁版），再建置 ZIP，最後執行成品驗收。瀏覽器回歸與建置在背景依序執行，不可並行。

| 範圍 | 執行方式 |
| --- | --- |
| 完整 Python 回歸 | `.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider` |
| 前端單元測試 | `node --test tests/ui/*.test.mjs` |
| Playwright 瀏覽器回歸 | 見下方 [Playwright 安裝與執行](#playwright-安裝與執行)。 |
| Docker 來源唯讀與外部資料寫入 | 建置映像後執行 `.\.venv\Scripts\python.exe -m tests.live.readonly` |
| Docker 真實模型 | 執行 `docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=repolore-codex,target=/home/agent/.codex --entrypoint python repolore:local -m tests.live.acceptance`。以 `tests.live.languages` 驗證 Java／Vue。兩者都會產生模型用量。 |
| Windows 發行包 | 執行方式見[重跑成品驗收](verification.md#重跑成品驗收)。 |

### Playwright 安裝與執行

儲存庫沒有 `package.json`。請準備 Node.js 與 npm，在儲存庫外的獨立目錄安裝 `@playwright/test`。若已安裝，略過安裝步驟，直接將 `REPOLORE_PLAYWRIGHT_RUNTIME` 指向現有套件目錄。

```powershell
$uiTools = "$HOME\repolore-ui-tools"
New-Item -ItemType Directory -Force -Path $uiTools | Out-Null
npm.cmd install --prefix $uiTools --no-save --package-lock=false @playwright/test
$env:REPOLORE_PLAYWRIGHT_RUNTIME = "$uiTools\node_modules\@playwright\test"
node "$env:REPOLORE_PLAYWRIGHT_RUNTIME\cli.js" install chromium
node "$env:REPOLORE_PLAYWRIGHT_RUNTIME\cli.js" test --config tests/ui/playwright.config.mjs
```

回歸會開啟 Chromium 視窗，使用合成 Git 專案與模型替身。可在測試命令後加 `-g "案例名稱"`。報告寫入 `artifacts/frontend/<REPOLORE_UI_RUN>`，未設定時使用 `run`。

Playwright 會自動啟動與關閉測試服務。手動審查可在已啟用虛擬環境的終端機單獨執行 `python -m tests.support.web_fixture_server`，瀏覽 `http://127.0.0.1:8767`，按「選擇本機資料夾」載入合成專案。另開 PowerShell 操作下列端點，跑回歸前須先結束手動服務。

```powershell
# 切到尚未建立地圖的專案，重新整理網頁查看
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8767/__fixture/unmapped
# 結束服務
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8767/__fixture/stop
```

### 獨立瀏覽器驗收

以下腳本不隨回歸執行。沿用上述 Playwright 安裝，在 PowerShell 設定 `$env:REPOLORE_WEB_URL` 指向待驗的本機服務。原生與產品旅程會操作專案及對話，連接真實模型前須另取得授權。首次建立地圖時在網頁確認送出。

| 命令 | 前置條件與用途 |
| --- | --- |
| `node tests/ui/workspace.acceptance.mjs` | 已選定專案、地圖為最新且有對應方法的功能。檢查實作最多的功能、來源行號與提問脈絡，不送出問題。 |
| `node tests/ui/native.acceptance.mjs` | 另開終端機執行 `python -m tests.support.native_fixture` 並保持執行，兩邊使用相同的 `REPOLORE_UI_RUN`。依提示選取合成專案。預設驗證跨模型對話，`--restore-conversation` 在重啟後接續驗證。另可用 `--layout` 驗視窗尺寸、`--usage` 驗說明與重開快取、`--reading` 驗閱讀及修改規劃、`--ime` 驗中文輸入法。 |
| `node tests/ui/product-journey.acceptance.mjs` | 選檔器固定回傳同一驗收專案，從空白對話開始。預設驗含 `parseQuickAddRequest` 的記帳專案，`REPOLORE_SCENARIO=batch` 驗證含 `confirmUpload` 的上傳專案。`REPOLORE_QUESTION_INDEXES` 可用逗號指定從 0 起算的題號。 |

## 本機維護注意事項

- **資料分開處理**　發行成品在 `artifacts/release/`，測試輸出在 `artifacts/` 其他目錄（整個 `artifacts/` 不進版控），[使用者資料](../README.md#資料與隱私)另存。清理測試輸出時不要動到使用者資料。
- **ripgrep**　主機 PATH 沒有 `rg` 時，可把本機的 `artifacts\tools`（內含 `rg.exe`）加進 PATH 再跑測試。
- **pytest 暫存目錄**　系統共用的 pytest 暫存目錄可能拒絕存取。加 `--basetemp` 指向新建的獨立目錄，跑完刪除。
- **git worktree**　任務工作目錄放在 `..\repolore-worktrees\<編號-名稱>`，`.venv` 以目錄連接（junction）指向主資料夾的虛擬環境。移除 worktree 前先讓 PowerShell 離開該目錄，並只刪 junction，不要刪到主資料夾的 `.venv`。
