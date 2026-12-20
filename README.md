<div align="center">

# 📖 RepoLore

**從一個功能，讀懂它背後的程式碼。**

選取本機 Git 專案，用自己的話提問，再從回答點回同一次 Git 提交（commit）的檔案與行號。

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

## 安裝 Windows x64 版

準備瀏覽器與可使用 Codex 的帳號。可先檢視[安裝腳本原始碼](packaging/windows/install.ps1)與[安裝條件、檔案校驗及失敗處理](docs/spec.md#11-windows-x64-可攜版)。

1. 在 PowerShell 執行 `codex --version` 或 `codex.cmd --version`。若找不到指令，可先安裝 [Node.js](https://nodejs.org/en/download) 與 [Codex CLI](https://developers.openai.com/codex/cli/)，或依安裝腳本提示操作。
2. 在 Windows PowerShell 5.1 或 PowerShell 7 貼上以下指令，按 Enter 執行最新版安裝腳本。

   ```powershell
   irm https://github.com/ivyliu1201/repolore/releases/latest/download/install.ps1 | iex
   ```

3. 若出現 Codex 官方登入頁，依提示授權。若瀏覽器未自動開啟，貼上啟動視窗中的本機網址。

下次雙擊桌面的「RepoLore」。使用期間保留啟動視窗，按 Ctrl+C 結束。更新版本或 Windows App Control 封鎖捷徑時，先結束 RepoLore，再執行同一行指令。

**手動安裝**　備妥 Codex CLI，從[最新發行頁](https://github.com/ivyliu1201/repolore/releases/latest)的 Assets 下載 `RepoLore-<版本>-windows-x64.zip`。依包內 [Quickstart.txt](packaging/windows/Quickstart.txt) 解壓縮並啟動。若裝置政策封鎖程式本身，請洽管理員。

## 第一次閱讀專案

1. 按 **選擇本機資料夾**，選取至少有一個 commit 的 Git 專案。索引完成後可直接瀏覽檔案、搜尋方法或提問。
2. 按 **建立功能地圖**。閱讀專案用途與限制後，點分層表中的功能名稱，在右側查看流程。點圖中方塊可核對原始碼、最近修改與相關測試。
3. 按 **詢問此功能** 或 **詢問此節點**，例如先問「輸入不完整時會發生什麼事？」，再追問「哪個函式決定這個結果？」。點回答中的引用即可核對原始碼，返回後可以接著問。

## 資料與隱私

- **本機操作**　RepoLore 只分析已提交的內容，不修改或執行專案。索引、瀏覽與閱讀來源都在本機。
- **送給 Codex 的資料**　提問、建立或更新地圖與產生或更新說明時，可能送出程式碼片段、搜尋結果與 Git 歷史。每個專案首次送出前須確認。[資料流](docs/spec.md#31-資料流) · [送出上限與續讀](docs/spec.md#35-送出量限制)
- **排除與紀錄**　機密檔和過大檔案預設不進索引，詳見[排除規則](docs/spec.md#33-排除規則)。從左下角「隱私」調整排除或查看[送出紀錄](docs/spec.md#34-送出紀錄)。紀錄不含原始碼，清除後仍保留對話。
- **帳號與額度**　模型使用你的 Codex 帳號與額度。若個人 Codex 設有全域指令，首次啟動會提示登入專用環境。
- **索引與對話**　Windows 桌面版與命令列（CLI）預設共用家目錄下的 `.repolore`（Windows 為 `%USERPROFILE%\.repolore`）。選取同一路徑即可接續閱讀。[指定資料目錄或資料庫](docs/spec.md#71-入口)

## 驗證與開發

[驗證紀錄與未驗收項目](docs/verification.md) · [建置與測試](docs/development.md) · [架構與模組責任](docs/architecture.md) · [產品規格](docs/spec.md)

## 開源授權

RepoLore 原始碼採用 [MIT 授權](LICENSE)。Windows 發行包內的第三方元件依各自的授權散布，詳見 [第三方元件聲明](packaging/windows/THIRD-PARTY.txt)。
