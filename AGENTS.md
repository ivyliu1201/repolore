# 專案維護規則

- 依使用者的全域規則與當次授權工作。產品 Agent 只分析 commit，禁止修改或執行被分析專案。
- 行為與驗收以 [spec.md](spec.md) 為準，模組責任見[架構文件](docs/architecture.md)。任務檔記執行進度，Prompt 定義模型指令；其餘文件引用權威來源。
- 規劃先界定責任、輸入輸出、依賴、修改範圍及驗證。依已確認責任拆分可獨立理解和測試的模組；新增抽象須能解決當前維護問題。
- 文件與 Prompt 優先使用清單、步驟、表格或範例。合併同義規則時保留適用條件、優先序、限制與例外，並保留程式強制檢查。保存的回答須依當前 commit 重新查證。
- 未完成工作沿用既有任務紀錄。涉及委派依當次明確授權辦理。
- 程序建立前若回報 `blocked by policy`，依[命令政策診斷](docs/verification.md#codex-命令政策診斷與恢復2026-11-16)核對有效權限及拒絕層。

## 目錄地圖

- `app/` 管理產品入口、主機與容器共用的版本指紋及 worker 傳輸。
- `app/workspace/` 協調專案生命週期、準備排程、唯讀查詢與快取。
- `app/agent/` 管理模型工作階段、來源分組與逐項驗證。
- `web/modules/` 管理畫面操作與準備進度，節點分組由後端決定。

## 核心資料流

- 選擇 Docker 專案 → `app/workspace/coordinator.py` → `app/web_bridge.py` 與 `app/web_worker.py` 比對版本 → 一致才開啟專案，否則提示重建。
- 開啟已索引專案 → `web/modules/preparation.js` → `/api/prepare` → `app/workspace/project.py` → 載入快取並分組補齊缺漏。
- 更新單一節點 → `web/modules/details.js` → `/api/explain` → `app/workspace/project.py` → 驗證成功後替換該節點說明。
