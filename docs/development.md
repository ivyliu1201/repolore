# 從原始碼開發與測試

日常使用請從 [README 的 Windows 安裝指引](../README.md) 開始。以下命令給需要重建發行包、開發或重跑驗收的人，在含有 `pyproject.toml` 的儲存庫根目錄以 PowerShell 執行。

## 從原始碼建置 Windows 發行包

從 GitHub 的 **Code → Download ZIP** 取得原始碼並解壓縮，或使用本機 checkout。準備 Windows x64、64 位元 Python 3.13（含 pip）與網路連線，執行下列命令。使用 Windows Python Launcher 可明確選到 3.13。

```powershell
py -3.13 packaging/windows/build.py
```

建置會在 `artifacts/release/` 產生 ZIP、`.zip.sha256`、`install.ps1` 與同內容的 `.install.txt`。兩份安裝腳本均使用 UTF-8 BOM，內嵌 ZIP 的 SHA-256。本機建置使用 ZIP 的絕對檔案 URI，請保留 ZIP 的位置，將 `.install.txt` 全文貼到 PowerShell。若要搬到另一台電腦，可只帶 ZIP，依包內 `Quickstart.txt` 啟動。

[Windows 發行流程](../.github/workflows/windows-release.yml)會核對安裝腳本與 ZIP 的雜湊、驗證解壓後的成品並執行安裝器測試。

- 手動執行 GitHub Actions 時，下載 `windows-x64` artifact 並解開外層封存檔，在內層 ZIP 所在目錄開啟 PowerShell，再貼上 `.install.txt` 全文。腳本從目前目錄讀取 ZIP。
- 標籤發行時，Git 標籤須為 `v<pyproject.toml 版號>`。發行頁的一行指令從 `releases/latest/download/install.ps1` 取得腳本，腳本內的 ZIP 網址固定指向該次發行的標籤。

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
| CLI | `.\.venv\Scripts\python.exe -m app.main <指令> C:\code\my-project`。指令為 `index`、`map`、`ask`、`chat`、`status`，行為見[規格 §7.1](spec.md#71-入口)。目標須至少有一個 commit；`status` 需先有索引。 |
| CLI 送出類指令 | `map`、`ask`、`chat` 會送出程式碼片段，專案須先同意送出：第一次加 `--accept-sending`，確認結果保存在該專案的資料庫。`ask` 在專案路徑後接引號包住的問題；`chat` 輸入 `/exit` 結束；`map --rebuild` 重建完整功能地圖。`--database` 可指定目標專案外的 SQLite 檔。 |
| 開發 Docker 網頁流程 | 完成下方的容器登入後，執行 `.\.venv\Scripts\python.exe -m app.web --port 8766`，開啟終端機顯示的本機位址。 |

- `REPOLORE_DATA_DIR` 可指定目標專案外的分析資料目錄，預設位置見 [README 的資料與隱私](../README.md#資料與隱私)。
- `REPOLORE_MODEL` 指定模型，`REPOLORE_REASONING_EFFORT` 覆寫 `app/config/agent.toml` 的 `[agent].reasoning_effort`。推理程度預設 `medium`，在 TOML 設為 `""` 可沿用 Codex 預設。選擇優先序見[規格 §8.1](spec.md#81-模型選擇)。環境變數範例見 [.env.example](../.env.example)。
- `app/config/agent.toml` 的 `[agent]` 下，`request_source_chars` 設定問答與說明上限，`map_source_chars` 設定地圖與介紹更新上限。`auto_rounds` 設定含首輪的自動輪數上限，預設 2，設為 1 時只跑首輪。三者均須為正整數，額度與計算方式見[規格 §3.5](spec.md#35-送出量限制)。

## Docker 建置與登入

主機提供網頁與原生選檔器，容器負責分析。每個專案的資料存放在獨立的 `repolore-web-<路徑雜湊>` volume，模型登入存放在 `repolore-codex` volume。下列登入指令可在需要重新授權時再次執行。

```powershell
docker build -t repolore:local .
docker run --rm -it --mount type=volume,source=repolore-codex,target=/home/agent/.codex --entrypoint codex repolore:local login --device-auth
docker run --rm --mount type=volume,source=repolore-codex,target=/home/agent/.codex --entrypoint codex repolore:local login status
```

依 Codex 顯示的網址與裝置代碼完成授權。若裝置登入受限，確認帳號或工作區的裝置代碼登入設定。[官方登入說明](https://learn.chatgpt.com/docs/auth?surface=cli)

改動 `app/` 程式、`app/prompts/` 指令或 `app/config/` 設定後須重建映像，否則開啟專案時會顯示「Docker 映像與目前程式不一致，請在專案根目錄執行 `docker build -t repolore:local .` 後重新選擇專案」。主機 HTTP 程式改動需要重啟服務。前端靜態檔更新後重新整理網頁即可。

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

每個任務都須通過完整 pytest 與審查。個別任務不跑 Playwright，所有任務合併後在階段整合時跑一次完整 Playwright，再做 ZIP 建置與 `packaging/windows/check.py`。目前只驗證桌面網頁版，不驗證手機版面。規格取代舊行為時，將原有斷言改寫為新行為的有效斷言，不可單純刪除、略過或放寬。

| 範圍 | 執行方式 |
| --- | --- |
| 完整 Python 回歸 | `.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider` |
| 前端單元測試 | `node --test tests/ui/*.test.mjs` |
| Playwright 瀏覽器回歸 | 見下方 [Playwright 安裝與執行](#playwright-安裝與執行)。 |
| Docker 來源唯讀與外部資料寫入 | 建置映像後執行 `.\.venv\Scripts\python.exe -m tests.live.readonly` |
| Docker 真實模型 | 執行 `docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=repolore-codex,target=/home/agent/.codex --entrypoint python repolore:local -m tests.live.acceptance`。將模組改為 `tests.live.languages` 可驗 Java／Vue。兩者都會產生模型用量。 |
| Windows 發行包 | 測試命令、各項驗收所用的模型與已知限制見 [驗證紀錄](verification.md)。 |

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
| `node tests/ui/product-journey.acceptance.mjs` | 選檔器固定回傳同一驗收專案，從空白對話開始。預設驗含 `parseQuickAddRequest` 的記帳專案，`REPOLORE_SCENARIO=batch` 改驗含 `confirmUpload` 的上傳專案。`REPOLORE_QUESTION_INDEXES` 可用逗號指定從 0 起算的題號。 |

## 本機維護注意事項

- **資料分開處理**　發行成品在 `artifacts/release/`，測試輸出在 `artifacts/` 其他目錄（整個 `artifacts/` 不進版控），使用者的索引與對話在 `REPOLORE_DATA_DIR`。清理測試輸出時不要動到使用者資料。
- **ripgrep**　主機 PATH 沒有 `rg` 時，可把本機的 `artifacts\tools`（內含 `rg.exe`）加進 PATH 再跑測試。
- **pytest 暫存目錄**　系統共用的 pytest 暫存目錄可能拒絕存取；加 `--basetemp` 指向新建的獨立目錄，跑完刪除。
- **成品驗收順序**　先 `packaging/windows/build.py` 再 `packaging/windows/check.py`，不要和 Playwright 同時跑。完整 Playwright、ZIP 建置都耗時，放背景執行。
- **git worktree**　task worktree 放在 `..\repolore-worktrees\<編號-名稱>`，`.venv` 以 junction 指向主資料夾的虛擬環境。移除 worktree 前先讓 PowerShell 離開該目錄，並只刪 junction，不要刪到主資料夾的 `.venv`。
