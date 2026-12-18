# 專案維護規則

- 依使用者的全域規則與當次授權工作。產品 Agent 只分析 commit，禁止修改或執行被分析專案。
- 行為與驗收以 [spec.md](spec.md) 為準，模組責任見[架構文件](docs/architecture.md)。任務檔記執行進度，Prompt 定義模型指令；其餘文件引用權威來源。
- 規劃先界定責任、輸入輸出、依賴、修改範圍及驗證。依已確認責任拆分可獨立理解和測試的模組；新增抽象須能解決當前維護問題。
- 文件與 Prompt 優先使用清單、步驟、表格或範例。合併同義規則時保留適用條件、優先序、限制與例外，並保留程式強制檢查。保存的回答須依當前 commit 重新查證。
- 未完成工作沿用既有任務紀錄。涉及委派依當次明確授權辦理。
- 程序建立前若回報 `blocked by policy`，依[命令政策診斷](docs/verification.md#codex-命令政策診斷與恢復2026-11-16)核對有效權限及拒絕層。

## 文件地圖

同一事實只寫在負責的文件，其他處放連結。

| 文件 | 負責內容 |
| --- | --- |
| [README.md](README.md) | 使用者安裝、第一次使用、資料與隱私 |
| [spec.md](spec.md) | 產品行為、隱私邊界、介面需求與驗收情境（權威來源） |
| [docs/architecture.md](docs/architecture.md) | 模組責任、資料流、需求對應的程式與測試 |
| [docs/development.md](docs/development.md) | 從原始碼建置、執行入口、測試命令、本機維護注意事項（worktree、PATH、暫存目錄） |
| [docs/verification.md](docs/verification.md) | 已執行驗收的環境、日期與結果；重跑成品驗收的命令 |
| `HANDOFF.md`（不進版控） | 目前階段、未完成的下一步與接手要知道的決策 |
