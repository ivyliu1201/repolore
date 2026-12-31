# 專案維護規則

## 專案約束

- 依使用者的全域規則與當次授權工作。產品 Agent 只分析 commit，禁止修改或執行被分析專案。
- 行為與驗收以 [docs/spec.md](docs/spec.md) 為準，模組責任見[架構文件](docs/architecture.md)。任務檔記執行進度，Prompt 定義模型指令；其餘文件引用權威來源。
- 規劃先界定責任、輸入輸出、依賴、修改範圍及驗證。依已確認責任拆分可獨立理解和測試的模組；新增抽象須能解決當前維護問題。
- 文件與 Prompt 優先使用清單、步驟、表格或範例。合併同義規則時保留適用條件、優先序、限制與例外，並保留程式強制檢查。保存的回答須依當前 commit 重新查證。
- 未完成工作沿用既有任務紀錄。涉及委派依當次明確授權辦理。
- 程序建立前若回報 `blocked by policy`，依[命令政策診斷](docs/verification.md#codex-命令政策診斷與恢復2026-11-16)核對有效權限及拒絕層。

## 目錄地圖

- `app/` 負責啟動設定、模型指令（Prompt）與設定、專案索引、圖譜、模型工作與持久化，畫面投影不回寫圖譜。
- `app/agent/` 負責問答摘要、模型回合、Codex 工作階段、來源驗證與送出紀錄。
- `packaging/windows/` 負責 RepoLore 可攜版建置、驗證與安裝。
- `app/workspace/` 負責 HTTP、工作階段、快照及本機讀取，來源與歷史共用固定版本和排除規則。
- `web/` 負責網頁框架、面板、畫面切換與全域鍵盤操作。
- `web/modules/` 負責分層與圖形、功能地圖、詳情、結構、隱私、送出同意、問答及來源閱讀。
- `tests/fixtures/layers/` 存放跨生態系的合成專案與預期分層，僅供索引測試。
- `tests/ui/` 負責瀏覽器回歸入口與共用操作，合成專案及模型替身由 `tests/support/` 提供。
- `tests/ui/cases/` 依使用情境驗證操作及顯示結果。

### 文件地圖

同一事實只寫在負責的文件，其他處放連結。

| 文件 | 負責內容 |
| --- | --- |
| [README.md](README.md) | 使用者安裝、第一次使用、預設資料目錄與隱私 |
| [docs/spec.md](docs/spec.md) | 產品行為、隱私邊界、介面需求與驗收情境（權威來源） |
| [docs/architecture.md](docs/architecture.md) | 模組責任、資料流、需求對應的程式與測試 |
| [docs/development.md](docs/development.md) | 從原始碼建置、執行入口、測試命令、本機維護注意事項（worktree、暫存目錄） |
| [docs/verification.md](docs/verification.md) | 最近一次驗收的環境、日期與結果；重跑成品驗收的命令；封鎖問題的診斷 |
| [CHANGELOG.md](CHANGELOG.md) | 各版本的行為變更 |
| `HANDOFF.md`（不進版控） | 目前階段、未完成的下一步與接手要知道的決策 |

## 核心資料流

- 啟動桌面版或命令列 → `app/`、`app/workspace/` → 選用[專案資料庫](docs/spec.md#71-入口)。
- 執行 Windows 安裝指令 → `.github/workflows/`、`packaging/windows/`、`app/` → [安裝並啟動桌面版](docs/spec.md#11-windows-x64-可攜版)。
- 開啟專案 → `app/workspace/`、`app/`、`web/modules/` → 建立索引，提供[分層](docs/spec.md#41-檔案與符號分層)與來源閱讀。
- 建圖、補讀或產生說明 → `web/`、`app/workspace/`、`app/agent/`、`app/` → 發布結果與[送出紀錄](docs/spec.md#34-送出紀錄)。
- 網頁或命令列提問 → `web/` 或 `app/main.py`、`app/workspace/`、`app/agent/`、`app/storage.py` → 驗證來源並[保存對話](docs/spec.md#82-工作階段)。
- 查看隱私與調整排除 → `web/modules/`、`app/workspace/` → 查看專案紀錄與管理[排除規則](docs/spec.md#33-排除規則)。
