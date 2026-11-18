# RepoLore

剛接手一個專案，可以先用 RepoLore 看懂它能做什麼。選一張功能卡，讀用途和使用限制，再依需要展開流程，或用自己的話追問。想核對某個判斷時，點回答裡的來源就能讀到對應版本的原始碼。

## Windows 快速開始

需要 Windows x64、可使用模型的 Codex CLI，以及至少有一個 commit 的本機 Git 專案。發行包已內含 Python、Git 和語言解析器。

1. 開啟本儲存庫的 **Releases**，展開最新 Windows 版的「顯示 PowerShell 安裝指令」，按程式碼右上角的複製按鈕。
2. 從開始功能表開啟 **Windows PowerShell**，貼上並按 Enter。會自動下載、核對版本、安裝並建立桌面捷徑。如果出現 Codex 官方登入頁，完成授權後就會開啟 Agent。
3. 在首頁按 **選擇本機資料夾**。看到功能清單後，點一張卡片，再按 **詢問此功能**。可以先問「什麼時候會用到這個功能？請舉一個例子」，再追問「哪段程式決定這個結果？」

**下次使用，雙擊桌面的「Project Understanding Agent」。** 使用期間請保留啟動視窗，結束時按 Ctrl+C。若瀏覽器沒有開啟，將視窗中的本機網址貼到瀏覽器即可。

目前支援 Python、Java／Spring 與 Vue／JavaScript／TypeScript。查程式流程或變更影響時，回答可附上 commit、檔案與行號。

<details><summary>手動安裝 ZIP，或在捷徑受限的裝置上啟動</summary>

下載 Release 的 `ProjectAgent-<版本>-windows-x64.zip`，選「解壓縮全部」。將 `ProjectAgent` 放在要保留的位置，在該資料夾的檔案總管網址列輸入 `powershell` 並按 Enter，接著執行：

```powershell
.\runtime\python.exe -B -X utf8 -m app.desktop
```

若已用貼上指令安裝，重貼同一版本即可直接啟動。受管理裝置若封鎖應用程式，請洽管理員。

</details>

## 更新與資料

- **更新**：結束舊版，貼上新版 Release 的指令。各版本安裝於 `%LOCALAPPDATA%\ProjectUnderstandingAgent`，新版就緒後會更新桌面捷徑並保留舊版。手動解壓或搬移時，在新位置執行一次上方的 Python 命令。
- **索引與對話**：重選相同路徑的專案即可恢復；預設儲存於 `%USERPROFILE%\.project-understanding-agent`。
- **分析範圍**：只讀取 Git 已提交的內容。模型會收到回答需要的程式片段，並使用你的 Codex 帳號額度。
- **登入**：一般情況沿用 Codex CLI 登入。個人環境有全域 `AGENTS.md` 或 `AGENTS.override.md` 時，依官方提示完成一次產品專用登入。

## 開發與打包

在 Windows x64 上使用 64 位元 Python 3.13，於儲存庫根目錄執行：

```powershell
python packaging/windows/build.py
```

成品在 `artifacts/release/`，含 ZIP、SHA-256 校驗檔與 `.install.txt`。本機建置後，複製文字檔的全部內容貼進 PowerShell 即可試用。若從 GitHub Actions 下載手動建置的測試包，請解開外層封存檔，在 ZIP 所在資料夾開啟 PowerShell 再貼上。發布版本標籤時，流程會將含下載網址的指令放入對應 Release。[發行工作流程](.github/workflows/windows-release.yml)

[開發與測試](docs/development.md) · [架構與修改入口](docs/architecture.md) · [產品規格](spec.md) · [驗證紀錄](docs/verification.md)
