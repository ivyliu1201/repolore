# RepoLore 驗證紀錄

## 整合驗收（2026-12-31）

對應 v0.3.1。環境為 Windows 11 Pro x64、Python 3.13.13、Playwright 1.61.0 與 Chromium。使用合成 Git 專案、受控選檔器與模型替身，執行方式見[開發指南](development.md#重跑測試)。

| 範圍 | 結果 |
| --- | --- |
| pytest | 512 項全部通過，含 Windows PowerShell 5.1 以本機 HTTP 執行 `irm \| iex` 安裝 |
| 前端單元測試 | 16 項全部通過 |
| Playwright | 108 項中 106 項在分組、無視窗模式下通過，其餘 2 項依預設設定單獨重跑後通過 |
| Windows ZIP | 本機建置與 GitHub 發行的成品均通過 `packaging/windows/check.py`，並以真實 Codex CLI 搭配本機模型替身完成建圖、問答與重啟 |
| GitHub 發行 | ZIP 與 `.zip.sha256`、`install.ps1` 內嵌的雜湊一致。以 [README 的一行指令](../README.md#安裝-windows-x64-版)安裝後，雙擊桌面捷徑可開啟首頁 |
| 智慧型應用程式控制 | 設為「開啟」時捷徑與主要功能可用，詳見[封鎖與診斷](#智慧型應用程式控制的封鎖與診斷) |

尚未驗收：真實模型的回答品質與 token 用量、Docker、原生選檔對話框、中文輸入法。

### 重跑成品驗收

從儲存庫根目錄執行，指定待驗 ZIP 和本機原生 `codex.exe` 的實際路徑。封存時間會影響 ZIP 雜湊，下載的成品請以[同版發行頁](https://github.com/ivyliu1201/repolore/releases/latest)的 `.zip.sha256` 核對。

```powershell
$repoloreZip = 'artifacts/release/RepoLore-<版本>-windows-x64.zip'
$repoloreCodex = 'C:\path\to\codex.exe'
$repoloreStart = Get-Date
# 離線解析、搜尋與捷徑
py -3.13 packaging/windows/check.py $repoloreZip
# 列出驗收期間遭 Windows 封鎖的元件，應沒有輸出
Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-CodeIntegrity/Operational'; Id = 3077; StartTime = $repoloreStart } -ErrorAction SilentlyContinue
# 本機模型替身
py -3.13 -m tests.support.windows_responses_fixture $repoloreZip --codex $repoloreCodex
# 已登入帳號的託管模型，會使用額度
py -3.13 tests/live/windows_release.py $repoloreZip --codex $repoloreCodex
```

發版前與更新 `requirements.lock` 的原生元件後，須在智慧型應用程式控制為「開啟」的 Windows 執行前兩個命令。GitHub Actions 的執行環境無法代替這項檢查。

## 智慧型應用程式控制的封鎖與診斷

智慧型應用程式控制沒有個別允許清單。RepoLore 可能遇到兩種封鎖，發生時留下的線索不同。

### 桌面捷徑

捷徑本身或目標 `python.exe` 帶有網路來源標記（`Zone.Identifier`，`ZoneId=3`）時，Windows 拒絕開啟捷徑，訊息為「應用程式控制原則已封鎖此檔案。來自網絡的危險副檔名。」兩者皆無標記時可正常啟動。

- 這類封鎖不會留下 Code Integrity 事件。執行 `Get-Item <檔案> -Stream Zone.Identifier`，分別檢查捷徑與其目標。
- 從 PowerShell 直接執行 `python.exe` 不受此限制，所以安裝指令能啟動不代表捷徑可用。

### 未簽章元件

內附的 Python 有有效簽章，`site-packages` 的原生模組與部分 Git 函式庫沒有，能否載入取決於 Windows 對該檔案雜湊的信譽判斷。

- 這類封鎖會留下 Code Integrity 事件 3077／3033。核對事件時間、受阻檔案與政策識別碼。
- 驗收時載入的原始元件均未遭封鎖。改變 `site-packages` 原生檔案的雜湊後，pywin32 與 Tree-sitter 遭實際封鎖，捷徑、開啟專案與搜尋仍正常，其餘依[例外情境](spec.md#10-例外情境)處理。Git 函式庫遭封鎖的情況尚未驗證。
- 開發環境的 Tree-sitter 受阻時，執行 `.\.venv\Scripts\python.exe -m pytest tests/test_languages.py -q` 檢查實際解析結果。

## Codex 命令政策診斷與恢復（2026-11-16）

1. 記下動作、時間、呼叫 ID、原始錯誤及有效核准模式，先確認是否建立程序。`blocked by policy` 單一訊息不足以識別拒絕來源。
2. 程序建立前被拒絕，查 Codex 執行政策。PowerShell 腳本無法載入，查執行原則。Windows 阻止指定檔案載入，查 Code Integrity。已有程序退出碼，先看該程序的輸出。
3. 本機服務可用受工具管理的前景程序驗證啟動、健康檢查與停止。仍受政策限制的動作，依具體拒絕原因使用正式核准管道。[Codex 執行政策原始碼](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/exec_policy.rs#L824)
