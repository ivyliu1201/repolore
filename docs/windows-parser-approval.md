# Tree-sitter Windows 封鎖診斷

2026-11-11 已直接檢查本機事件與設定。尚未修改 Windows 安全設定。

後續已依使用者選擇改用 Docker Linux 環境，三種語言完整離線測試共 43 項通過，容器 Codex 登入及真實 SDK／CLI 驗收均完成。操作方式見 [README](../README.md)，結果見 [驗證紀錄](verification.md)。下列 Windows 診斷保留作為環境限制紀錄。

## 原因與範圍

本專案使用 Tree-sitter 靜態解析 Java／Spring 與 Vue 3 的 JS／TS 程式碼，不執行被分析專案。套件已依使用者核准安裝至本專案 `.venv`。

載入 `tree_sitter` 時 Windows 回報「應用程式控制原則已封鎖此檔案」。先前建議請管理員單獨放行，未區分實際控制機制；此建議已由下列直接診斷取代。

已確認的本機證據：

- Windows 11 25H2，版本 26200.9974。
- CodeIntegrity 事件 3077／3033，2026-11-11 16:53，指向本專案 Tree-sitter 主套件。
- 封鎖政策 ID：`{0283ac0f-fff1-49ae-ada1-8a933130cad6}`。依 [Microsoft 政策清單](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/app-control-for-business/operations/inbox-appcontrol-policies)，這是 Smart App Control 的 `VerifiedAndReputableDesktop`。
- `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy` 的 `VerifiedAndReputablePolicyState=1`，智慧型應用程式控制啟用中。
- 主套件的 Authenticode 狀態為 `NotSigned`，且沒有 `Zone.Identifier` 下載標記，因此 `Unblock-File` 不適用。
- 診斷當時 WSL 只有停止中的 `docker-desktop`，沒有一般 Linux 開發發行版；Docker 引擎亦未執行。後續已啟動現有 Docker Desktop。

此機制也可能出現在個人電腦上，不代表一定有另一位組織管理員。[Microsoft FAQ](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions) 明確說明，目前沒有單一應用程式的例外放行功能。

## 當時評估的處理方式

1. 保留 Smart App Control，新增 Linux 執行環境並使用相同 Python 專案與解析器。需要安裝與設定該環境，並驗證 SDK 登入、Git 路徑及全部入口。
2. 在原本 Windows 環境繼續：由使用者在 Windows 安全性中關閉 Smart App Control，再由工具重驗解析器與後端。此變更影響全機的應用程式信任檢查，不能視為單一套件核准；依使用者 AGENTS.md，需先取得具體同意。重新開啟的能力須以本機 Windows 更新與畫面說明為準。

已採用第一項的 Docker Linux 方式。Windows Smart App Control 保持原狀；沒有刪除政策、修改簽章或搬移 DLL。

## 檔案清單

下列路徑均相對於 `C:\ivy\code\agent\.venv\Lib\site-packages`。SHA-256 於安裝後由本機檔案計算，供核對身分，不代表已通過管理員信任審查。

| 套件版本 | 檔案 | SHA-256 |
| --- | --- | --- |
| tree-sitter 0.26.1 | `tree_sitter\_binding.cp313-win_amd64.pyd` | `C406F442B3343F5AEDC660081A29A0BCEA2AFB64B0CBA9EEB7DA54CAE00091AD` |
| tree-sitter-java 0.23.5 | `tree_sitter_java\_binding.pyd` | `1E2701354844067B291D9405BE998D69291892FCFB75CA6B1C314FD3CAA5ACA9` |
| tree-sitter-javascript 0.25.0 | `tree_sitter_javascript\_binding.pyd` | `1280ED0D26D0C2DCF9ACE5425101B76EB9A31EC9F9D56AF6C2DCE33E107EE834` |
| tree-sitter-typescript 0.23.2 | `tree_sitter_typescript\_binding.pyd` | `7C28060C7EBB890C54AEBFF270D4E6341941F9D749788E97613EDE90D2E2C0D9` |
| tree-sitter-html 0.23.2 | `tree_sitter_html\_binding.pyd` | `063BE6383F67D9B7FAAAD8DCA33DC4BD7E22A93E66CD4D25222BB571576E1565` |

已觀察到的是主套件載入遭封鎖；其餘語法套件列為必要相依，尚未逐一確認是否也被封鎖。

## 環境修復後驗證

在 `C:\ivy\code\agent` 執行：

```powershell
.\.venv\Scripts\python.exe -c "import tree_sitter, tree_sitter_java, tree_sitter_javascript, tree_sitter_typescript, tree_sitter_html; print('Parser imports OK')"
.\.venv\Scripts\python.exe -m pytest tests/test_languages.py -q
```

匯入成功僅代表環境可用；仍需通過解析與實際入口驗收才可認定 Java／Vue 支援完成。
