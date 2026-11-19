# RepoLore 開發交接 · 2026-11-19

專案根目錄為 `C:\ivy\code\agent`，桌面版對應本機產品提交 `072db48`。雙擊「Project Understanding Agent」會使用 `%LOCALAPPDATA%\Programs\ProjectUnderstandingAgent\ProjectAgent-072db48`，由桌面版分配本機連接埠。另有 [Docker 開發入口](http://127.0.0.1:8766/)，可在專案根目錄執行 `.\.venv\Scripts\python.exe -B -m app.web --port 8766` 啟動。

## 已確認的閱讀方式

- 使用者偏好從「當下選取的函式」往兩邊追蹤。圖中的函式按宣告種類分組，卡片先讀用途。點選後，有已查證的呼叫關係才出現「誰呼叫它」或「它呼叫誰」。每個方向先顯示一個名字，其餘可展開；點名字即可切換觀察對象。
- 真實記帳專案例子為 `validateTransactionPayload → validateAiSuggestionMetadata → isRecord`。選中間的函式，可看到左側函式呼叫它，它則呼叫右側函式及另外 7 個對象。這套規則已套用於實作關係圖；資料讀寫與 API 處理沿用各自的關係名稱。
- 方法說明先呈現用途與重要限制，輸入、輸出、處理流程及來源可展開。問答先給結論，重複主張合併，保留個別引用。產品 Agent 僅讀取已提交版本，分析期間禁止修改或執行被分析專案。

## 驗收與程式入口

| 項目 | 已驗證結果 |
| --- | --- |
| 函式關係（T10） | 9 項圖譜定向測試通過。Playwright 在真實專案展開上述 8 個呼叫對象，並在手機寬度點回呼叫端。 |
| 函式分組與呼叫線（T11） | 真實記帳專案 9 個功能全部展開並核對方向，16 個定向案例通過。每種宣告只設一組，呼叫方向從節點閱讀。 |
| 桌面捷徑 | 已核對安裝的 71 份程式與資源對應產品提交。由捷徑啟動後，以 Playwright 確認選檔入口可用，4 份修改的前端檔案與開發版一致。 |
| 閱讀與問答（T9） | 109 種瀏覽器情境均有通過紀錄。全量執行時 108 項通過，1 項輸入法與重試案例逾時，之後獨立連跑兩次通過。另有 62 項 Python 測試通過。 |
| 既有說明 | 唯讀核對同一版本 533 份說明，300 個程式宣告均能顯示用途或有據行為。51 個僅有推論的檔案保留「用途待確認」。 |

行為規格見 [spec.md §17.14](../spec.md#1714-點前理解與集中資訊)，驗收細節見 [11/19 驗證紀錄](verification.md)。分組與方向對應在 [graph-data.js](../web/modules/graph-data.js)，卡片顯示與點選追蹤在 [graph.js](../web/modules/graph.js)，完整清單在 [details.js](../web/modules/details.js)。

## 新 session 接續位置

本輪只剩 T5 目錄清理。已移除 454 份建置快取及測試產物，合計 105.5 MiB。三個待清理的建置與測試副本合計約 434.2 MiB。

- 舊建置副本 `C:\ivy\code\agent\artifacts\clean-build-7383e33d`
- 舊發行建置副本 `C:\ivy\code\agent\artifacts\clean-release-2407a2e6`
- 可攜版執行環境測試副本 `C:\ivy\code\agent\artifacts\portable-inputs\runtime-probe`

<details><summary>其餘已記錄的測試與快取目錄</summary>

以下路徑相對於 `C:\ivy\code\agent`，最後一項位於專案外。

- `app/__pycache__`
- `artifacts/overview-copy-pytest`
- `artifacts/ux-refinement-20261118`
- `artifacts/ux-refinement-scoped-20261118`
- `artifacts/frontend/ux-refinement-20261118`
- `artifacts/frontend/ux-refinement-final-20261118`
- `artifacts/frontend/ux-refinement-label-20261118`
- `artifacts/frontend/ux-refinement-pm18-20261118`
- `artifacts/frontend/reading-20261119`
- `artifacts/frontend/reading-final-20261119`
- `artifacts/frontend/reading-recheck-20261119`
- `artifacts/frontend/reading-release-20261119`
- `C:\ivy\tmp\pua-overview-copy-pytest`

</details>

上次刪除目錄時，命令政策在建立程序前拒絕執行。續作先核對執行條件，並保留發行 ZIP、已交付的卡片截圖、專案知識及對話。[命令政策診斷](verification.md#codex-命令政策診斷與恢復2026-11-16)
