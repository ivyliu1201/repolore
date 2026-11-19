# 專案理解體驗改善（2026-11-18）

目標：依本次五點需求，在一小時內完成實作與 Playwright 操作驗收。保留 commit 查證、來源與返回脈絡，不新增依賴或更動資料格式。

| 任務 | 預期結果／修改範圍 | 驗證 | 狀態 |
| --- | --- | --- | --- |
| T1 | 圖譜分類與點前用途：graph、graph-data、dom 與對應測試 | §17.14 UX18-01／02，瀏覽器圖譜、搜尋與來源往返 | 完成 |
| T2 | 等待僅呈現本題狀態：chat 與問答測試 | UX18-03，送出、重整、完成、重試 | 完成 |
| T3 | 介紹限制集中與字級：project、index、style 與對應測試 | UX18-04／05，桌面及窄版實際畫面 | 完成 |
| T4 | 整合規格與真實模型旅程 | 107 項 Playwright 通過；真實問答、來源往返與正常服務入口通過，摘要見 docs/verification.md | 完成 |
| T5 | 清理可重建產物與快取 | 本輪移除 454 份可重建檔案，合計 105.5 MiB；舊建置副本及測試目錄清理受命令政策限制 | 部分完成 |
| T6 | 依最新回饋恢復初始畫面、完整產品介紹及專有分類；舊版概述獨立更新並保留節點快取 | 13 項 Playwright、58 項 Python 回歸及 12 項概述定向驗證；真實概述更新、533 節點及 9 功能身分與全部邊不變、快取全數沿用，見 docs/verification.md | 完成 |
| T7 | 分類依實際宣告顯示方法／函式／類別；相鄰程式明示呼叫、處理、讀寫及方向，補 Python 宣告種類 | 45 項 Python、22 項 Playwright 與真實圖譜驗證；節點身分、語意關係、來源及快取保留 | 完成 |
| T8 | 精煉完整介紹、限制只留整體缺口；完整恢復原選檔首頁並修復原生視窗擁有者 | 正常入口 183 字兩段介紹、2 項整體缺口；原生選檔由使用者確認正常；9 項選檔及 10 項概述測試通過，取消由單元／HTTP／瀏覽器回歸覆蓋 | 完成 |
| T9 | 節點先讀用途，依需要展開方法說明、呼叫對象與問答依據 | 真實記帳專案的密集呼叫、兩題新回答、來源往返與手機閱讀已驗證。109 種 Playwright 情境均有通過紀錄，另有 62 項 Python 通過；詳見 docs/verification.md 的 11/19 紀錄 | 完成 |
| T10 | 函式按種類集中，選取後可從卡片追蹤呼叫的兩個方向 | 9 項圖譜定向測試通過；真實記帳專案驗證呼叫端、8 個呼叫對象及手機追蹤 | 完成 |
| T11 | 修正 T10 遺留的呼叫線與同類函式分組，統一卡片與詳情的方向名稱 | [驗證紀錄](docs/verification.md)：真實記帳專案 9 個功能逐一展開，16 個不同的 Playwright 定向案例通過 | 完成 |

主 agent 整合規格、服務與真實 Playwright 驗收；三個 agent 分別處理 T1～T3。測試服務均已停止，8766 為正常 app.web 入口。清理僅限確認可重建的測試產物／快取，保留發行成品、專案知識及對話。

## 清理限制

2026-11-19 桌面版更新後，已刪除並逐一確認 454 份檔案消失，合計 110,646,785 bytes。範圍含下載封存檔、wheel、專案 Python 位元組碼、Playwright 報告與追蹤檔、測試日誌。兩份舊建置副本與 `artifacts/portable-inputs/runtime-probe` 仍在。遞迴清理及空目錄清理均於建立程序前被拒絕。保留發行 ZIP、已交付的卡片截圖、知識與對話。

2026-11-18 的遞迴清理在建立程序前回報 `CreateProcess ... Rejected ... blocked by policy`；有效環境為 unrestricted filesystem、approval=never，沒有可用升權核准入口。工具未提供可保存的呼叫 ID。依 `docs/verification.md` 的命令政策診斷，不重試原命令或以其他語言間接刪除。

- 未刪除：`artifacts/clean-build-7383e33d`、`artifacts/clean-release-2407a2e6`（可重建的舊建置副本，共約 274 MiB）。
- 另以已核對的單一路徑清理 `app/__pycache__`，同樣在程序建立前遭拒；其餘 Python 快取與測試產物暫留。
- 已以檔案編輯工具移除本輪四份臨時 Playwright 腳本；真實驗證摘要已寫入 `docs/verification.md`。發行包、知識快取及對話完整保留。
- 續作條件：正式執行政策允許上述已授權清理；不需要使用者重複授權產品修改。
- 使用者後續明確表示「我允許，請繼續完成」後，已重新核對三個絕對路徑均為專案內一般目錄，再執行單一 PowerShell `Remove-Item -LiteralPath ... -Recurse -Force`。工具仍於 CreateProcess 前回報 `blocked by policy`，未建立程序、未刪除目錄；使用者授權已充分，剩餘阻塞為執行政策。
- 使用者再表示已開 YOLO 後，同樣核對路徑並執行已授權清理，仍在 CreateProcess 前遭政策拒絕。沒有要求使用者重複授權或以其他工具繞過。T6 的測試產物與暫存亦暫留，主要為 `artifacts/ux-refinement*`、`artifacts/frontend/ux-refinement*`、`artifacts/overview-copy-pytest` 及 `C:\ivy\tmp\pua-overview-copy-pytest`。
- 2026-11-19 續作時，針對已核對位於專案內、可重建的舊建置目錄、驗收輸出與 Python 快取，清理操作仍在建立程序前收到 `blocked by policy`。本次驗收輸出位於 `artifacts/frontend/reading*-20261119`。
