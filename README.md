<div align="center">

# 📖 RepoLore

**從一個功能，讀懂它背後的程式碼。**

選取本機 Git 專案，用自己的話提問，再從回答點回同一個 commit 的檔案與行號。

[Windows 安裝](#安裝-windows-x64-版) · [第一次使用](#第一次閱讀專案) · [資料與隱私](#資料與隱私) · [驗證紀錄](#驗證與開發)

[![最新發行版](https://img.shields.io/github/v/release/ivyliu1201/repolore?style=for-the-badge&color=4f46e5)](https://github.com/ivyliu1201/repolore/releases/latest)
[![Windows 建置狀態](https://img.shields.io/github/actions/workflow/status/ivyliu1201/repolore/windows-release.yml?branch=main&style=for-the-badge&label=Windows%20build&logo=githubactions&logoColor=white)](https://github.com/ivyliu1201/repolore/actions/workflows/windows-release.yml)
![Windows x64](https://img.shields.io/badge/Windows-x64-2563eb?style=for-the-badge)
![內建 Python 3.13](https://img.shields.io/badge/Python-3.13%20bundled-3776ab?style=for-the-badge&logo=python&logoColor=white)
![Windows PowerShell 5.1](https://img.shields.io/badge/PowerShell-5.1-5391fe?style=for-the-badge&logo=powershell&logoColor=white)

</div>

<p align="center">
  <img src="docs/images/repolore-feature-map.png" alt="RepoLore 功能地圖：左側為專案用途與功能清單，右側為「AI 快速新增」的前後端分層功能流程" width="100%">
</p>

## RepoLore 能幫你做什麼？

- **接手專案**　從功能地圖了解專案有哪些功能、各自解決什麼問題，以及使用上有哪些限制。
- **追蹤實作**　從分層表找到負責的函式，沿著上下游圖追查呼叫關係。可解析 Python、Java／Spring 與 JavaScript／TypeScript／Vue。
- **評估修改**　問「如果改掉這個條件，哪些地方會受影響？」從回答的引用打開原始碼，核對影響範圍與仍待確認的地方。

## 運作方式

```mermaid
flowchart LR
    repo[("你的 Git 專案<br/>已提交的 commit")]
    subgraph local["你的電腦（不送出）"]
        index["本機索引<br/>解析符號、呼叫關係、分層"]
        ui["瀏覽器畫面<br/>功能地圖・詳情・問答"]
        tools["唯讀查詢工具<br/>固定 commit・排除清單・送出上限"]
        check["驗證引用<br/>行號必須實際讀過"]
        log[("送出紀錄<br/>只記位置與字元數")]
    end
    model["Codex<br/>你的帳號與額度"]

    repo --> index --> ui
    ui -- "建立地圖／提問" --> model
    model -- "要讀哪一段" --> tools
    tools -- "只回傳需要的片段" --> model
    tools --> log
    model -- "結構化回答" --> check --> ui
```

- 建立索引、瀏覽與閱讀來源都在本機完成。只有建立地圖、提問、產生說明時，模型才會透過唯讀工具讀取需要的片段。
- 每段引用都要能對回同一個 commit 實際讀過的行號，否則不會顯示成已確認的結論。

## 安裝 Windows x64 版

請準備瀏覽器與可使用 Codex 的帳號。發行包已內含 Python、Git、ripgrep 與語言解析器。

1. **確認 Codex CLI**。在 PowerShell 執行 `codex --version` 或 `codex.cmd --version`。若尚未安裝且已有 npm，第 2 步會詢問是否執行 `npm install -g @openai/codex`，輸入 Y 才會安裝。也可先自行安裝 [Node.js](https://nodejs.org/en/download) 與 [Codex CLI](https://developers.openai.com/codex/cli/)。
2. **開啟 Windows PowerShell 5.1 或 PowerShell 7**，貼上下方指令並按 Enter。指令會下載並執行最新發行版的 [install.ps1](https://github.com/ivyliu1201/repolore/releases/latest/download/install.ps1)，可先下載檢視[腳本原始碼](packaging/windows/install.ps1)。腳本會下載同版 ZIP，依內嵌的 SHA-256 核對檔案，解壓至 `%LOCALAPPDATA%\RepoLore`，建立桌面捷徑並啟動，全程不需系統管理員權限。

   ```powershell
   irm https://github.com/ivyliu1201/repolore/releases/latest/download/install.ps1 | iex
   ```

3. **登入 Codex**。若出現官方登入頁，依提示完成授權。瀏覽器顯示 **選擇本機資料夾** 就可以開始。若瀏覽器未自動開啟，請將啟動視窗中的本機網址貼到瀏覽器。

**下次使用**可雙擊桌面的「RepoLore」。使用期間保留啟動視窗，結束時按 Ctrl+C。

**更新版本**或 Windows App Control 封鎖捷徑時，先結束舊版，再貼上同一行指令。若已安裝最新版，會直接啟動。新版會安裝到獨立目錄，啟動時更新捷徑。

<details>
<summary>手動下載 ZIP 與啟動方式</summary>

先備妥 Codex CLI。從[最新發行頁](https://github.com/ivyliu1201/repolore/releases/latest)的 **Assets** 下載 `RepoLore-<版本>-windows-x64.zip`，選「解壓縮全部」，將整個 `RepoLore` 資料夾放到要保留的位置。

開啟該資料夾，確認看得到 `runtime` 與 `Quickstart.txt`。在檔案總管網址列輸入 `powershell` 並按 Enter，執行下列命令。

```powershell
.\runtime\python.exe -B -X utf8 -m app.desktop
```

下次可從同一資料夾執行這行命令。更新或搬移後，請從新位置執行一次。如果裝置政策封鎖程式本身，請洽管理員。

</details>

### 從舊版（Project Understanding Agent）升級

1. 關閉舊版後啟動 RepoLore。未指定資料目錄且新目錄不存在時，程式會將 `%USERPROFILE%\.project-understanding-agent` 自動改名為 `.repolore`。兩個目錄都存在時只使用新目錄。若舊目錄被鎖定，這次仍使用舊資料，關閉舊版後重新啟動即可重試。
2. 舊捷徑仍會開啟舊版，請改用桌面的「RepoLore」。確認索引與對話已沿用後，可在桌面刪除「Project Understanding Agent」捷徑，再用檔案總管刪除舊安裝資料夾 `%LOCALAPPDATA%\ProjectUnderstandingAgent`。安裝器會提示路徑，保留舊檔。
3. 舊的 `PUA_*` 環境變數仍有效，建議改用 `REPOLORE_*`。兩者都有設定時以新名稱為準，例如 `REPOLORE_DATA_DIR` 和 `REPOLORE_MODEL`。

## 第一次閱讀專案

1. 按 **選擇本機資料夾**，選取至少有一個 commit 的 Git 專案。首次開啟會在本機建立索引，不送出程式碼；此時已可瀏覽檔案、搜尋方法或提問。
2. 按 **建立功能地圖**。閱讀專案用途與限制後，點分層表中的功能名稱，在右側查看流程。點圖中方塊可核對原始碼、最近修改與相關測試。
3. 按 **詢問此功能** 或 **詢問此節點**，例如先問「輸入不完整時會發生什麼事？」，再追問「哪個函式決定這個結果？」。點回答中的引用即可核對原始碼，返回後可以接著問。

## 資料與隱私

- **分析範圍**　RepoLore 只讀取已提交的內容。分析期間不會修改或執行目標專案。
- **送出時機**　提問、產生或更新說明、建立或更新功能地圖時，RepoLore 會把模型選取的程式碼片段、搜尋命中與 Git 歷史送到 Codex。建立索引、瀏覽與閱讀來源都在本機。每個專案第一次送出前需要你確認。每輪有原始碼送出量上限（[各項額度](docs/spec.md#35-送出量限制)），讀不完時會自動續讀（[輪數設定](docs/spec.md#自動續讀與手動補讀)）。
- **排除與紀錄**　機密檔與過大檔案預設排除，不進索引（[排除規則](docs/spec.md#33-排除規則)）。每次送出的紀錄保存在本機，不含原始碼。從左下角 **隱私** 查看送出紀錄、清除紀錄或管理自訂排除。修改排除清單會重建索引，清除送出紀錄會保留對話。
- **模型與帳號**　送出內容由你的 Codex 帳號處理並使用其額度。通常沿用 Codex CLI 登入；個人 Codex 設有全域指令時，首次啟動會提示登入 RepoLore 的專用環境。
- **索引與對話**　預設保存在 `%USERPROFILE%\.repolore`。下次選取同一路徑的專案，即可接續閱讀。

## 驗證與開發

[驗證紀錄](docs/verification.md)列出各版本的整合測試、Windows 安裝、模型問答與資料保存驗收結果。

要從原始碼執行、打包或重跑測試，請從開發指南開始。[開發指南](docs/development.md) · [架構與模組責任](docs/architecture.md) · [產品規格](docs/spec.md)

## 開源授權

RepoLore 原始碼採用 [MIT 授權](LICENSE)。Windows 發行包內的第三方元件依各自的授權散布，詳見 [第三方元件聲明](packaging/windows/THIRD-PARTY.txt)。
