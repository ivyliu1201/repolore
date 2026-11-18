# Project Understanding Agent

以官方 Python Codex SDK 分析本機 Git 專案，回答專案用途、程式流程與需求變更影響。第一版只分析已提交的內容，每次回答附上 commit 與來源位置。

介面採 mac 風格工作區；總覽先列出功能，選取後在唯一功能頁閱讀用途、流程與限制，再深入關係圖、方法及來源。正式行為見 [spec.md §17.13](spec.md#1713-單一閱讀入口與相關知識重用2026-11-17)。端點、實際視窗／捲動修正、對話恢復及使用者真實中文輸入法驗收記於 [前端串接紀錄](docs/frontend-integration.md)。

原 MVP 後端的 43 項離線測試與 Python／Java／Vue 真實 SDK 情境保留於 [歷史驗證紀錄](docs/verification.md)。先前 Windows 原生 Tree-sitter 曾遭封鎖；2026-11-13 本次原生測試已可執行，未變更安全政策。歷史診斷見 [Windows 解析器診斷](docs/windows-parser-approval.md)。

## 開發導覽

| 要調整的內容 | 程式入口 |
| --- | --- |
| CLI／網頁啟動 | `app/main.py`、`app/web.py`；原命令保持 |
| HTTP／切換專案與排程 | `app/workspace/http.py`、`coordinator.py` |
| worker／Docker 傳輸 | `app/web_worker.py`、`app/web_bridge.py` |
| 說明快取／問題知識選取／獨立唯讀查詢 | `app/workspace/cache.py`、`knowledge.py`、`readers.py` |
| 模型、Prompt、回答驗證 | `app/agent/`、`prompts/` |
| Git、索引與語言解析 | `app/repository.py`、`app/indexer.py`、`app/parsers/` |
| 畫面、說明準備與圖資料 | `web/app.js`、`web/modules/`；樣式在 `web/style.css` |
| 回歸與真實驗收 | `tests/test_*.py`、`tests/ui/cases/`、`tests/live/` |

責任、資料流與修改邊界見 [架構文件](docs/architecture.md)。設定留在 `config/`，測試產物留在忽略版控的 `artifacts/`；舊設計原型已移除，正式畫面以 `web/` 為準。

本機離線回歸沿用既有環境，不需新增依賴：

```powershell
./.venv/Scripts/python.exe -m pytest -q -p no:cacheprovider
node C:/Users/fanny/node_modules/@playwright/test/cli.js test --config tests/ui/playwright.config.mjs
```

Playwright 沿用本機既有安裝；其他環境可用 `PUA_PLAYWRIGHT_RUNTIME` 指定已安裝的 `@playwright/test`，並使用該安裝的 CLI。UI 驗證使用可見 Chromium、單 worker，透過合成專案與模型替身操作真實 HTTP／SQLite；真實 SDK 驗收另外執行，不混同結果。

## 本機網頁

使用既有 Docker 映像與登入 volume。更新 Python 或 Prompt 後需重新建置映像並重新選取專案以建立新 worker；主機 HTTP 程式有改動時再重啟服務。前端靜態檔重新整理即載入，只刷新瀏覽器不會更新執行中的 worker。

```powershell
docker build -t pua-mvp:local .
./.venv/Scripts/python.exe -m app.web --port 8766
```

開啟 `http://127.0.0.1:8766`，點「選擇本機資料夾」直接開啟原生選擇器。有效專案會自動索引並建立概述，接著依序完成所有節點說明，狀態列顯示完成數；完成後點功能卡片或節點的說明圖示直接閱讀。同路徑與同 commit 的有效快取直接載入，新 commit 自動更新；說明快取保存在專案外，重選專案或重啟 worker 仍可重用。部分說明失敗時保留已完成結果，從分析狀態的「重試未完成說明」補齊。主頁只有「功能地圖」與「問答」，預設進入地圖，上方整合產品概述、限制及可展開的技術資訊。

總覽先說明用途、可確認的使用者、流程與重要限制；技術徽章預設收合，展開後保留不同版本。點功能本體直接延伸，先呈現有逐項來源支持的流程，再從步驟深入方法與來源；沒有配對資料時明示缺口。實作圖聚焦目前功能，其他功能可返回總覽；其餘來源實作及共用關係按具名群組展開。工具列可依名稱或路徑快速定位已載入的功能／方法，不呼叫模型。流程閱讀順序不代表呼叫；核心箭頭仍只表示已查證的直接呼叫、處理或讀寫，完整補充關係仍可查閱及供變更分析使用。

變更回答可按「在圖中查看影響範圍」，依該回答的分類、理由與證據定位既有節點，並返回原答案。歷史版本不疊到目前圖譜；新增建議及無可靠定位者明示缺口，不新增推測關係。

功能說明直接在功能頁閱讀，不再開啟內容相同的彈窗；方法與檔案的資訊按鈕仍開啟詳情，方法保留輸入、輸出與流程。來源按鈕定位固定 commit 的原始行號；返回會恢復閱讀位置，關閉詳情或 Esc 回到原圖與按鈕。舊說明未逐步對應來源時保留原文與缺口；更新圖示只重新生成該項，名稱與提示區分更新說明及重新整理。更新失敗保留舊內容，成功後顯示目前格式與生成模型。

分析狀態分開顯示說明快取數、目前閱讀格式驗證數與舊格式待更新數。「快取齊全」不代表每項都有流程；缺少流程或格式過時時，可直接在「如何運作」旁更新此功能。流程先呈現使用者動作與結果，對應實作與來源按需展開；舊快取不會因此全部重新生成。

桌面左側導覽預設展開，窄螢幕收合。上方用途與限制直接可讀，技術及分析細節按需展開；功能目錄每張卡片只有一個入口，選取後在同頁閱讀用途、流程與必要限制，並可直接詢問此功能。功能目錄與關係圖可切換；600px以下的功能實作關係圖預設收合，搜尋方法及回答影響範圍仍直接定位。選功能先定位流程開頭，明確定位方法才捲到節點。圖譜依內容向下延伸，可橫向探索及拖曳；預設與重設均為 100%，比例尺可調 50%～200%。窄螢幕的說明彈窗及問答依單欄閱讀。

快速定位可搜尋名稱、路徑及用途；精確名稱優先，先顯示30筆並可載入更多，不呼叫模型。一般頁面按 Ctrl／⌘ K 聚焦搜尋，方向鍵選取、Esc關閉；未送出的問答草稿保留。

從側欄、功能頁或節點說明進入同一聊天室會保留選取上下文，可移除脈絡或返回關係圖；尚未提問時有三個相關建議，點擊只填入草稿，輸入區固定於底部。問答按 Enter 送出、Shift＋Enter 換行，輸入框隨文字增減高度。問題立即顯示，失敗可原位重試；新增／修改／刪除需求的檔案與文件清單、實作順序及驗證直接展開；實作順序使用單一連續編號，保留步驟內的子項目。同一分頁切回地圖時回答繼續處理，完成通知約 5 秒後消失，左側問答入口保留未讀提示；同服務／worker 仍存活時重新整理會載入歷史並接回進行中的問題，完成後自動更新。等待期間可編輯下一題草稿但不能重複送出；同專案、同版本恢復必要閱讀位置。服務或 worker 停止後，重新選取同專案載入已保存訊息，真正中斷項目由使用者手動重試。

「重新分析概述」重用現有結構並重新呼叫模型，可更新舊概述的功能與技術棧。右上「切換專案」集中提供更換與返回專案選擇，分析期間也可停止並切換；保留索引及對話紀錄，重選同專案可恢復。取消或無效選取會恢復原專案。問答頁「開始新對話」保留索引與歷史紀錄。初次 Docker／登入設定見下一節。

問答等待顯示本題實際來源讀取數與查證／驗證／修正階段，不用計時推測進度。有同版本且已驗證的節點摘要時，可先閱讀明確標示的參考與引用；新題答案仍須完成驗證才發布。新答案完成後從開頭閱讀；若正在看歷史則保持位置，可按「閱讀新答案開頭」。

模型選單取自實際 worker 的 Codex 環境。點模型後，旁側直接展開支援的推理程度，選程度才套用；點外部或 Esc 取消。窄螢幕在同一浮層切換並提供返回按鈕。改選只影響下一次模型請求，同批節點說明固定設定；舊答案保留原模型與程度標示。模型預設優先序：本次選擇 → `PUA_MODEL` → `config/agent.toml` → Codex 預設；推理程度「預設」沿用 Codex 環境設定。模型失敗不自動降級，詳細行為以 [spec.md §15.2](spec.md#152-動態模型選擇) 為準。

各輪 UI、真實模型、來源唯讀及原生輸入法的實際結果與限制見 [驗證紀錄](docs/verification.md)。

## Docker 執行方式

在本專案根目錄執行。映像包含 Python、Git、ripgrep、原生解析器及與 SDK 配套的 Codex CLI，以一般使用者執行。

首次使用裝置代碼登入前，請先到 ChatGPT「設定 → 安全性」，啟用「Codex、Excel、PowerPoint 和 Word 的裝置代碼登入」。若使用受管理的工作區，可能需要工作區管理員開啟相關權限；這是 [OpenAI 官方登入文件](https://learn.chatgpt.com/docs/auth?surface=cli) 列出的前置條件。

```powershell
docker desktop start
docker build -t pua-mvp:local .
docker create --name pua-codex-login -it --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint codex pua-mvp:local login --device-auth
docker start -ai pua-codex-login
docker run --rm --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint codex pua-mvp:local login status
```

`docker create` 只需執行一次；此工作區已建立 `pua-codex-login`，直接執行 `docker start -ai pua-codex-login` 即可。登入子指令已保存在容器設定中。依終端機顯示的官方登入網址完成驗證，等終端機回報成功。容器的登入資料由 Codex 保存在 `pua-codex` volume，重新建立映像或結束容器後仍可沿用；不要把驗證碼或金鑰寫進專案。

若瀏覽器要求到安全性設定啟用裝置代碼登入，先完成該設定。已逾時的登入程序需重新執行 `docker start -ai pua-codex-login`，使用這次產生的新代碼，在期限內完成瀏覽器授權，直到終端機顯示 `Successfully logged in`。主機上的 Codex 已登入，不代表容器的獨立登入資料也已設定。

完成登入與驗收後，可自行關閉 ChatGPT 的裝置代碼登入設定。官方文件未明確說明關閉是否影響既有登入，不保證關閉後 SDK 能持續使用；若之後需要重新以裝置代碼登入，再啟用設定。關閉設定不應視為已清除容器登入資料。

分析本機專案時，將路徑與資料卷名稱替換成自己的值。**每個目標專案使用不同的索引資料卷名稱**；容器內的來源路徑固定為 `/repository`。

```powershell
$puaRepo = (Resolve-Path -LiteralPath 'C:\code\my-project').Path
$puaDataVolume = 'pua-data-my-project'
$puaArgs = @(
  '--rm', '--read-only', '--tmpfs', '/tmp',
  '--mount', "type=bind,source=$puaRepo,target=/repository,readonly",
  '--mount', "type=volume,source=$puaDataVolume,target=/data",
  '--mount', 'type=volume,source=pua-codex,target=/home/agent/.codex'
)
docker run @puaArgs pua-mvp:local index /repository
docker run @puaArgs pua-mvp:local status /repository
docker run @puaArgs pua-mvp:local overview /repository
docker run @puaArgs pua-mvp:local explain /repository '批次查詢如何運作？'
docker run @puaArgs pua-mvp:local analyze /repository '批次查詢增加失敗原因欄位'
docker run -i @puaArgs pua-mvp:local chat /repository
```

目標專案以唯讀掛載，索引與對話資料保存在外部 volume。容器內 Git 的信任目錄固定為 `/repository`，以支援 Windows 掛載造成的擁有者差異。上述入口已驗證一般 Git Repository；使用 Git worktree 時，外部 Git 物件目錄也必須能由容器存取，該掛載方式尚未驗證。

容器離線回歸與真實模型驗收：

```powershell
docker run --rm --network none --read-only --tmpfs /tmp --entrypoint python pua-mvp:local -m pytest -q -p no:cacheprovider
docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint python pua-mvp:local -m tests.live.acceptance
docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint python pua-mvp:local -m tests.live.languages
docker run --rm --read-only --tmpfs /tmp --mount type=volume,source=pua-codex,target=/home/agent/.codex --entrypoint python pua-mvp:local -m tests.live.conversation
```

真實 SDK 驗收命令會產生模型用量，只分析臨時合成專案。

完成映像更新後，從主機驗證獨立來源唯讀掛載及外部資料寫入：

```powershell
.\.venv\Scripts\python.exe -m tests.live.readonly
```

## 原生 Python 環境

需要 Python 3.13、Git、ripgrep，以及可使用模型的 Codex 登入環境。SDK 使用現有 Codex 認證，不把金鑰寫進專案。請先在終端機完成 Codex 的登入設定；Windows 若 PowerShell 封鎖 `codex.ps1`，可使用已安裝的 `codex.cmd` 入口。

在本專案根目錄執行。依賴版本統一列在 `pyproject.toml`，以下命令只安裝該檔列出的執行與測試套件：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -c "import subprocess,sys,tomllib; p=tomllib.load(open('pyproject.toml','rb'))['project']; subprocess.check_call([sys.executable,'-m','pip','install',*p['dependencies'],*p['optional-dependencies']['test']])"
```

不需要啟用 PowerShell 虛擬環境腳本。可選環境變數：

- `PUA_MODEL`：覆寫 `config/agent.toml` 的模型預設；前端本次選擇仍優先。兩者留空時沿用 Codex 預設。
- `PUA_DATA_DIR`：索引儲存目錄；預設為使用者家目錄下的 `.project-understanding-agent`。

程式不自動載入 `.env`。範例名稱見 `.env.example`。

## 操作

目標必須是本機 Git Repository，且至少有一個 commit。請將下列路徑替換成自己的專案；命令均從本工具根目錄執行。

```powershell
.\.venv\Scripts\python.exe -m app.main index C:\code\my-project
.\.venv\Scripts\python.exe -m app.main status C:\code\my-project
.\.venv\Scripts\python.exe -m app.main overview C:\code\my-project
.\.venv\Scripts\python.exe -m app.main explain C:\code\my-project "批次查詢如何運作？"
.\.venv\Scripts\python.exe -m app.main analyze C:\code\my-project "批次查詢增加失敗原因欄位"
.\.venv\Scripts\python.exe -m app.main chat C:\code\my-project
```

`index` 建立結構索引，再透過 Codex 辨識有來源支持的功能並輸出摘要。`status` 只查索引，不呼叫模型。其他命令在提問前檢查 HEAD，自動更新新 commit。`chat` 每行輸入一個問題，以 `/exit` 或輸入結束訊號離開；同一工作階段沿用 SDK thread。

所有命令可加上 `--database C:\data\project.sqlite3`。資料庫必須在被分析的 Repository 外，以免工具在目標專案產生檔案。

一般命令輸出 JSON；`chat` 每次回答輸出一行 JSON。錯誤與互動提示寫入 stderr。正常完成回傳 0，執行失敗為 1，參數錯誤為 2，中止為 130。

## 回答與索引狀態

回答包含 `summary`、`claims`、`evidence`、`candidates`、`impact`、`recommendations`、`risks`、`verification` 與 `coverage`。

- `Verified`：來源直接支持的程式事實；引用必須位於實際讀取的行號範圍。
- `Inferred`：有來源支持的推論。模型提出的功能與修改建議以此狀態保存，不會因進入索引就變成確定事實。
- `Unresolved`：資料不足，仍需確認。

`state` 表示結構解析為 `complete` 或 `partial`；`semantic_state` 表示專案概述為 `pending`、`complete` 或 `failed`，單題問答與節點說明不改寫它。概述完成不表示已理解全部程式；各題及節點另有完成／失敗狀態。請同時看 `errors`、`excluded` 與 `limitations`；正式行為見 [spec.md §17.6](spec.md#176-第二輪評估改善2026-11-16)。

模型失敗時仍保留有效結構索引，可先執行 `status` 查看，排除登入或連線問題後重試。解析器無法載入時停止該次更新，不把舊索引冒充成新版本。

## commit 範圍與限制

- 暫存區、工作目錄變更與未追蹤檔案均不參與分析。要讓修改生效，請自行建立 commit；本工具不替目標專案執行 commit、fetch、pull 或 push。
- 問題開始時固定 commit，讀取與引用皆使用該版本的 Git blob。回答期間 HEAD 改變也不混用內容，下次問題才更新。
- 相同 commit 重用結構索引；版本不同時只重新解析變更內容，再重新建立關係以移除過期呼叫。切換回舊 commit 也可使用對應快照。
- SQLite 保存結構快照、節點、關係與搜尋索引；節點說明另存相容 JSON 快取。一般問答會依問題選取當前版本的相關說明，明確選取節點優先；未命中時沿用索引及來源查詢。快取只協助定位，新回答仍讀取必要來源並驗證引用。
- 只分析不超過 1 MB 的 UTF-8 文字。排除常見建置產物、二進位、符號連結、子模組內容、敏感檔名與可辨識的敏感內容。內容辨識使用規則，不能保證識別任意形式的秘密。
- Python 使用 AST；Java、JS／TS 與 Vue SFC 使用 Tree-sitter。靜態圖譜只確認能解析的關係；反射、動態呼叫、Spring 執行期注入與動態 API 路徑可能無法確認。未出現在圖譜不代表不存在。
- 提供六個受控的專案 MCP 查詢工具，執行前核對 MCP 工具清單。每次 SDK 執行停用 shell、網路搜尋與額外 MCP，不改使用者的全域 Codex 設定。目標專案程式不被執行。
- 提供 CLI 與本機網頁，HTTP 僅綁定 127.0.0.1；目前不提供遠端部署或多人共用。

## 驗證

一般回歸不呼叫真實模型，使用臨時 Git 專案與受控後端；MCP 測試會啟動實際 STDIO 服務。

```powershell
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m compileall -q app
```

本次 Windows 原生完整 85 項測試已通過，Tree-sitter 可載入；完整容器回歸另有 85 項通過。若其他 Windows 環境遇到歷史 DLL 封鎖，可先執行不依賴該 DLL 的測試：

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_indexer.py tests/test_tools.py tests/test_agent.py tests/test_updates.py tests/test_cli.py -q
```

真實模型驗收另外執行，會產生模型用量，只操作自行建立並於結束時清除的合成 Git 專案：

```powershell
.\.venv\Scripts\python.exe -u -m tests.live.acceptance
```

此入口驗證 Python 的 index、status、overview、explain、analyze、chat、來源引用、未提交內容隔離，以及持續對話中新 commit 的自動更新。Java／Vue 另由 Docker 的 `tests.live.languages` 驗證，兩組均已通過，結果見 [驗證紀錄](docs/verification.md)。

原生 SDK 若載入全域或專案的外來指令檔，產品會在模型回合前停止。本機目前存在全域 `AGENTS.md`，應使用上方已驗證的 Docker 執行方式；工具不修改使用者的全域指令或登入資料。

架構、模組責任與會話保存方式見 [架構文件](docs/architecture.md)；正式新增行為見 [spec.md §15](spec.md#15-架構整理模型與對話延續)。

## 全量準備改善

- 索引及概述就緒後即可問答；新版 worker 會中止尚未完成的背景模型並優先處理問題，保存已完成說明，回答及追問空檔後再補缺漏；舊 worker 沿用目前回合結束後優先問答。來源閱讀不需等待模型。
- 準備採來源群組共讀、逐節點驗證及原子快取；目錄／限定設定與已驗證方法的檔案責任可直接產生，生成方式與模型歸屬分開保存。
- 目前選取且尚未完成的節點，於已開始回合及前景問題完成後優先準備，之後繼續補齊所有節點。狀態分開已完成、失敗與待處理，不把尚未開始說成失敗。
- 關鍵結論旁可展開固定 commit 的引用摘錄，分開原文與支持對象，再開完整來源並返回原焦點。程式靜態查證、文件／設定記載、推論與待確認各自標示；靜態讀碼不表示已執行。
- 有來源排除時，可由使用者自行建立去敏說明文件並提交，再檢查更新；文件支持不會解除原排除限制或證明畫面已實作。產品不修改或執行目標專案。
- 同版本集中載入快取，新 commit 先驗證來源與依賴再重用；部分解析保留錯誤及可用資料，避免相同 parser 反覆全量重算。
- 固定 commit 的來源閱讀使用工作階段內有界快取，相同請求合併，切換專案清除；不把畫面快取當作模型已查證。對話使用常駐唯讀通道，每次讀取最新狀態；同服務的模型清單可重用五分鐘，避免重開專案反覆查詢。
- Batch-Console 三次獨立冷測全量完成為 495.80／469.43／521.23 秒，完整快取重開 3.46 秒且零新增模型回合；適用條件與原始證據見 [效能紀錄](docs/frontend-integration.md#最終同版本三輪結果)，真實 E2E 與回歸見 [驗證紀錄](docs/verification.md#準備改善驗收對照)。行為以 [spec.md §16](spec.md) 為準。
