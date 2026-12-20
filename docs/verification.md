# RepoLore 驗證紀錄

## 0.3.0 整合（2026-12-20）

Windows x64、Python 3.13.13、Node.js 24.15.0、Playwright 與 Chromium，對應 main `8a6044f`。使用合成 Git 專案、受控選檔器與模型替身，執行方式見[開發指南](development.md#重跑測試)。

- pytest 全部 510 項通過。
- 前端單元測試全部 16 項通過。
- Playwright 全部 108 項通過，無跳過。「延遲回傳的說明仍對應原節點」首次失敗，自動重試通過。
- 本機建置 `RepoLore-0.3.0-windows-x64.zip`，SHA-256 `a84bb325346a7ee7027af9a56002150a4f5b5eb767f2a1fcfdab117869704bb9`，同時產出 `install.ps1`。`packaging/windows/check.py` 驗證解壓後的內附 Python、Git、ripgrep、Codex SDK 載入與三種語言索引。
- Windows PowerShell 5.1 透過本機 HTTP 執行 `irm | iex` 安裝成功。
- 未執行真實模型、token 用量實測、原生選檔對話框與中文輸入法的實機驗收。

## Windows 發行與安裝（2026-12-20）

- GitHub Actions 已發布 [v0.3.0](https://github.com/ivyliu1201/repolore/releases/tag/v0.3.0)。`install.ps1` 內嵌的網址指向該版 ZIP，SHA-256 與發行頁的 `.zip.sha256` 一致，為 `62826a41dd116c197952ca661ddce4789d20105d443f4ab5cba6870612b12f68`。
- 使用者在 PowerShell 執行 [README 的一行安裝指令](../README.md#安裝-windows-x64-版)，成功安裝並啟動 RepoLore。

封存時間會影響 ZIP 雜湊。下載成品請以[同版發行頁](https://github.com/ivyliu1201/repolore/releases/latest)的 `.zip.sha256` 核對。

### 重跑成品驗收

從儲存庫根目錄執行。指定待驗 ZIP 和本機原生 `codex.exe` 的實際路徑。依序可檢查離線解析、本機模型替身與已登入帳號的託管模型。最後一項使用帳號額度。

```powershell
$repoloreZip = 'artifacts/release/RepoLore-<版本>-windows-x64.zip'
$repoloreCodex = 'C:\path\to\codex.exe'
py -3.13 packaging/windows/check.py $repoloreZip
py -3.13 -m tests.support.windows_responses_fixture $repoloreZip --codex $repoloreCodex
py -3.13 tests/live/windows_release.py $repoloreZip --codex $repoloreCodex
```

## Windows 原生解析器診斷

若 Code Integrity 事件 3077／3033 指向 Tree-sitter 的 `.pyd`，核對事件時間、受阻檔案與政策識別碼，再執行 `.\.venv\Scripts\python.exe -m pytest tests/test_languages.py -q` 檢查實際解析結果。

## Codex 命令政策診斷與恢復（2026-11-16）

1. 記下動作、時間、呼叫 ID、原始錯誤及有效核准模式，先確認是否建立程序。`blocked by policy` 單一訊息不足以識別拒絕來源。
2. 程序建立前被拒絕，查 Codex 執行政策。PowerShell 腳本無法載入，查執行原則。Windows 阻止指定檔案載入，查 Code Integrity。已有程序退出碼，先看該程序的輸出。
3. 本機服務可用受工具管理的前景程序驗證啟動、健康檢查與停止。仍受政策限制的動作，依具體拒絕原因使用正式核准管道。[Codex 執行政策原始碼](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/exec_policy.rs#L824)
