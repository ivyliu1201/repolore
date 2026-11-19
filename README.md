# RepoLore

RepoLore 幫你讀懂本機 Git 專案。選一個功能，可以看它解決什麼問題、有哪些限制，再追到負責的函式。問「如果改掉這個條件，哪些地方會受影響？」時，可以從回答點回同一個 commit 的檔案與行號，核對判斷的依據。

## 安裝 Windows x64 版

需要 Windows x64、瀏覽器，以及可使用模型的 Windows 版 Codex CLI。若已裝好 CLI，在新開的 PowerShell 執行 `codex --version`（若 PowerShell 封鎖 npm 指令碼，可用 `codex.cmd --version`）即可確認。發行包已內含 Python、Git、ripgrep 與語言解析器。[Codex CLI 安裝說明](https://developers.openai.com/codex/cli/)

1. 開啟 **[RepoLore 最新 Windows 發行版](https://github.com/ivyliu1201/repolore/releases/latest)**，展開「顯示 PowerShell 安裝指令」，按程式碼區塊右上角的複製按鈕。
2. 從開始功能表開啟 **Windows PowerShell**，貼上整段指令並按 Enter。視窗會顯示下載、SHA-256 核對與解壓進度，接著建立桌面捷徑。
3. 如果出現 Codex 官方登入頁，依提示完成授權。瀏覽器開啟 **RepoLore** 後，看到 **選擇本機資料夾** 即可開始。若瀏覽器沒有自動開啟，把啟動視窗裡的 `http://127.0.0.1:…` 網址貼進瀏覽器。

**下次使用**，可雙擊桌面的「Project Understanding Agent」。如果 Windows 顯示 App Control 已封鎖捷徑，請重貼同一版發行頁的安裝指令。看到「此版本已安裝」後就會直接開啟首頁。使用期間保留啟動視窗，結束時按 Ctrl+C。

<details>
<summary>手動下載 ZIP 或在桌面捷徑受限時啟動</summary>

在同一個發行頁的 **Assets** 下載 `ProjectAgent-<版本>-windows-x64.zip`。選「解壓縮全部」，將整個 `ProjectAgent` 資料夾放在要保留的位置。開啟該資料夾，確認看得到 `runtime` 和 `Quickstart.txt`，在檔案總管網址列輸入 `powershell` 並按 Enter，再執行這一行。

```powershell
.\runtime\python.exe -B -X utf8 -m app.desktop
```

手動解壓的版本下次也能從同一資料夾執行上方命令。如果裝置政策同時封鎖程式本身，請洽管理員。

</details>

## 第一次閱讀專案

1. 按 **選擇本機資料夾**，選取至少有一個 commit 的 Git 專案。首次開啟會建立索引與概述。
2. 從功能目錄選一張卡，先讀用途與限制，再展開流程或實作關係。點選函式後，可沿「誰呼叫它」與「它呼叫誰」逐一追蹤有來源的關係。
3. 按 **詢問此功能**，例如問「請舉一個使用例子」或「輸入不完整時會發生什麼事？」。從回答的引用查看原始碼，再返回繼續追問。

RepoLore 讀取已提交的內容，保留工作中的變更。結構解析涵蓋 Python、Java／Spring 與 JavaScript／TypeScript／Vue。模型會收到回答所需的來源片段，並使用你的 Codex 帳號額度。

## 更新與資料保存

- **更新版本**　先結束舊版，再貼上新版發行頁的安裝指令。安裝程式會把新版放到 `%LOCALAPPDATA%\ProjectUnderstandingAgent` 下的獨立目錄，啟動時更新捷徑。手動安裝者請在新資料夾執行上方命令。
- **接續閱讀**　重選同一路徑的專案即可讀取已有的索引與對話。預設分析資料位於 `%USERPROFILE%\.project-understanding-agent`。
- **登入提示**　通常沿用 Codex CLI 登入。如果個人 Codex 設有全域指令，首次啟動會提示為 RepoLore 的專用環境完成一次官方登入。

## 開發與驗證

從原始碼執行、建置 Windows ZIP 或重跑測試，請從開發指南開始。[開發指南](docs/development.md) · [架構與模組責任](docs/architecture.md) · [產品規格](spec.md) · [驗證紀錄](docs/verification.md)
