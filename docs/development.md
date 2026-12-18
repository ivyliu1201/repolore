# 從原始碼開發與測試

日常使用請從 [README 的 Windows 安裝指引](../README.md) 開始。以下命令給需要重建發行包、開發或重跑驗收的人，在含有 `pyproject.toml` 的儲存庫根目錄以 PowerShell 執行。

## 從原始碼建置 Windows 發行包

從 GitHub 的 **Code → Download ZIP** 取得原始碼並解壓縮，或使用本機 checkout。準備 Windows x64、64 位元 Python 3.13（含 pip）與網路連線，執行下列命令。使用 Windows Python Launcher 可明確選到 3.13。

```powershell
py -3.13 packaging/windows/build.py
```

成功後，`artifacts/release/` 內會有發行 ZIP、`.zip.sha256` 與 `.install.txt`。本機建置的指令記錄 ZIP 的絕對路徑，請保留 ZIP 的位置，開啟文字檔，複製全文貼到 Windows PowerShell。若要把成品搬到另一台電腦，可直接帶 ZIP，依包內 `Quickstart.txt` 啟動。

發版前確認 `pyproject.toml` 的版號與要建立的 Git 標籤一致。

手動執行 GitHub Actions 時，下載 `windows-x64` artifact 並解開外層封存檔，在內層 ZIP 所在目錄開啟 PowerShell 再貼上指令。標籤發行則使用 GitHub Release 資產網址。建置、解壓驗證及安裝器測試都在發行流程內。[Windows 發行流程](../.github/workflows/windows-release.yml)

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
| CLI | `.\.venv\Scripts\python.exe -m app.main <指令> C:\code\my-project`。指令為 `index`、`map`、`ask`、`chat`、`status`，行為見[規格 §7.1](../spec.md#71-入口)。目標須至少有一個 commit；`status` 需先有索引。 |
| CLI 送出類指令 | `map`、`ask`、`chat` 會送出程式碼片段，專案須先同意送出：第一次加 `--accept-sending`，確認結果保存在該專案的資料庫。`ask` 在專案路徑後接引號包住的問題；`chat` 輸入 `/exit` 結束；`map --rebuild` 重建完整功能地圖。`--database` 可指定目標專案外的 SQLite 檔。 |
| 開發 Docker 網頁流程 | 完成下方的容器登入後，執行 `.\.venv\Scripts\python.exe -m app.web --port 8766`，開啟終端機顯示的本機位址。 |

`PUA_DATA_DIR` 可指定分析資料目錄，預設為使用者家目錄下的 `.project-understanding-agent`，須位於目標專案外。`PUA_MODEL` 可覆寫設定檔的模型預設。介面中的明確選擇優先。設定範例見 [.env.example](../.env.example)。單一請求的原始碼送出上限由 `config/agent.toml` 的 `request_source_chars` 設定，目前 120,000 字元為暫定值。

## Docker 建置與登入

主機提供網頁與原生選檔器，容器負責分析。模型登入存放在 `pua-codex` volume。下列登入指令可在需要重新授權時再次執行。

```powershell
docker build -t pua-mvp:local .
docker run --rm -it --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint codex pua-mvp:local login --device-auth
docker run --rm --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint codex pua-mvp:local login status
```

依 Codex 顯示的網址與裝置代碼完成授權。若裝置登入受限，確認帳號或工作區的裝置代碼登入設定。[官方登入說明](https://learn.chatgpt.com/docs/auth?surface=cli)

改動 `app/` 程式、`prompts/` 指令或 `config/` 設定後須重建映像，否則開啟專案時會顯示「Docker 映像與目前程式不一致，請在專案根目錄執行 `docker build -t pua-mvp:local .` 後重新選擇專案」。主機 HTTP 程式改動需要重啟服務。前端靜態檔更新後重新整理網頁即可。

直接在容器測試 CLI 時，將來源以唯讀模式掛載，並為每個目標專案選擇獨立的資料卷。若目標是 Git worktree，外部 Git 物件目錄也必須能由容器存取。

```powershell
$puaRepo = (Resolve-Path -LiteralPath 'C:\code\my-project').Path
$puaArgs = @(
  '--rm', '--read-only', '--tmpfs', '/tmp',
  '--mount', "type=bind,source=$puaRepo,target=/repository,readonly",
  '--mount', 'type=volume,source=pua-data-my-project,target=/data',
  '--mount', 'type=volume,source=pua-codex,target=/home/agent/.codex'
)
docker run @puaArgs pua-mvp:local index /repository
docker run @puaArgs pua-mvp:local status /repository
```

## 重跑測試

| 範圍 | 執行方式 |
| --- | --- |
| 完整 Python 回歸 | `.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider` |
| Playwright 瀏覽器回歸 | 安裝開發用 `@playwright/test` 與 Chromium 後，執行 `npx.cmd --no-install playwright test --config tests/ui/playwright.config.mjs`。若沿用外部安裝，將 `PUA_PLAYWRIGHT_RUNTIME` 指向該套件目錄（例如 `C:\Users\<使用者>\node_modules\@playwright\test`），以同一安裝的 `cli.js test --config tests/ui/playwright.config.mjs` 執行。 |
| Docker 來源唯讀與外部資料寫入 | 建置映像後執行 `.\.venv\Scripts\python.exe -m tests.live.readonly` |
| Docker 真實模型 | 執行 `docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint python pua-mvp:local -m tests.live.acceptance`。將模組改為 `tests.live.languages` 可驗 Java／Vue。兩者都會產生模型用量。 |
| Windows 發行包 | 測試命令、各項驗收所用的模型與已知限制見 [驗證紀錄](verification.md)。 |

回歸使用合成 Git 專案。Playwright 啟動本機測試 HTTP 服務、使用模型替身，報告寫入 `artifacts/frontend/<PUA_UI_RUN>`（未設定時為 `run`）。定向測試可在 Playwright 命令後加 `-g "案例名稱"`。

## 本機維護注意事項

- **資料分開處理**　發行成品在 `artifacts/release/`，測試輸出在 `artifacts/` 其他目錄（整個 `artifacts/` 不進版控），使用者的索引與對話在 `PUA_DATA_DIR`。清理測試輸出時不要動到使用者資料。
- **ripgrep**　主機 PATH 沒有 `rg` 時，可把本機的 `artifacts\tools`（內含 `rg.exe`）加進 PATH 再跑測試。
- **pytest 暫存目錄**　系統共用的 pytest 暫存目錄可能拒絕存取；加 `--basetemp` 指向新建的獨立目錄，跑完刪除。
- **成品驗收順序**　先 `packaging/windows/build.py` 再 `packaging/windows/check.py`，不要和 Playwright 同時跑。完整 Playwright、ZIP 建置都耗時，放背景執行。
- **git worktree**　task worktree 放在 `C:\ivy\code\agent-worktrees\<編號-名稱>`，`.venv` 以 junction 指向主資料夾的虛擬環境。移除 worktree 前先讓 PowerShell 離開該目錄，並只刪 junction，不要刪到主資料夾的 `.venv`。

## 待評估的改進

2026-12-16 架構審查（main `8b9de78`）已完成移除舊相容、合併重複邏輯、單一 worker 管道與獨立模型 session。以下尚未做，動手前要先對照現行程式重新評估：

- **CI**　目前只在打 `v*` tag 時跑；建議 push 時也跑完整 pytest（一個 Windows job）。
- **搜尋**　改用 Python 逐行比對，索引與搜尋改用 `git cat-file --batch`，可移除內附 ripgrep；忽略大小寫的語意和 rg 略有差異。
- **快取**　snapshot 依 revision 快取在記憶體，ask 一次少解碼兩次整份 JSON。
- **持久化**　說明類 JSON 檔改存 SQLite，取得交易原子性（需一次性匯入舊檔）。
- **coordinator**　手寫同步改單執行緒優先佇列；取消與切換語意要重驗，風險中～高。
- **前端改版可參考的小功能**　複製引用與答案、斷線時中文說明與重試、背景分頁標題提示回答完成、停止目前回答（需後端取消）、空白頁列出最近專案（需新端點）。
