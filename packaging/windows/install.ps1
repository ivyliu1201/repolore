param(
    [Parameter(Mandatory)][uri]$PackageUrl,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$Sha256
)

# BEGIN INSTALLER
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$architecture = $env:PROCESSOR_ARCHITECTURE
if ($env:PROCESSOR_ARCHITEW6432) { $architecture = $env:PROCESSOR_ARCHITEW6432 }
if ($architecture -ne 'AMD64') { throw '此版本適用於 Windows x64。' }
$localPackage = $PackageUrl.IsAbsoluteUri -and $PackageUrl.IsFile -and -not $PackageUrl.Host -and
    $PackageUrl.LocalPath -match '^[A-Za-z]:\\' -and
    ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($PackageUrl.LocalPath)).DriveType -in 'Fixed', 'Removable', 'CDRom', 'Ram')
if (-not $PackageUrl.IsAbsoluteUri -or (-not $localPackage -and $PackageUrl.Scheme -ne 'https' -and
        -not ($PackageUrl.Scheme -eq 'http' -and $PackageUrl.IsLoopback))) {
    throw '下載網址無效，請重新複製發行頁的安裝指令。'
}

function Test-CodexCli {
    foreach ($cli in Get-Command codex.cmd, codex -CommandType Application -ErrorAction SilentlyContinue) {
        try {
            & $cli.Source --version *> $null
            if ($LASTEXITCODE -eq 0) { return $true }
        } catch {
            continue
        }
    }
    return $false
}

function Confirm-CodexCli {
    if (Test-CodexCli) { return }

    Write-Host 'RepoLore 需要可執行的 Codex CLI。'
    $help = @'
請先安裝 Node.js 與 Codex CLI，再開啟新的 PowerShell 重試。
Node.js：https://nodejs.org/en/download
Codex CLI：https://developers.openai.com/codex/cli/
'@
    $npm = Get-Command npm.cmd, npm -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($npm) {
        try {
            $answer = Read-Host '要現在執行 npm install -g @openai/codex 嗎？(Y/N)'
        } catch {
            $answer = 'N'
        }
        if ($answer -eq 'Y') {
            & $npm.Source install -g '@openai/codex'
            if ($LASTEXITCODE -eq 0 -and (Test-CodexCli)) { return }
        }
    }
    throw $help
}

Confirm-CodexCli
$digest = $Sha256.ToLowerInvariant()
$root = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'RepoLore'))
$install = Join-Path $root $digest.Substring(0, 16)
$marker = Join-Path $install '.installed-sha256'
$python = Join-Path $install 'runtime\python.exe'

function Test-InstalledPackage {
    (Test-Path -LiteralPath $python -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $install 'app\desktop.py') -PathType Leaf) -and
        (Test-Path -LiteralPath $marker -PathType Leaf) -and
        ([IO.File]::ReadAllText($marker) -ceq $digest)
}

function Get-ExtendedPath([string]$Path) {
    # Only pass absolute, normalized paths to the Windows extended-length API.
    if ($Path.StartsWith('\\')) { return '\\?\UNC\' + $Path.Substring(2) }
    return '\\?\' + $Path
}

if (Test-Path -LiteralPath $install) {
    if (-not (Test-InstalledPackage)) {
        throw "安裝資料夾已有其他內容。請先將它移至別處，再貼上安裝指令：$install"
    }
    Write-Host '此版本已安裝，正在啟動 RepoLore。'
} else {
    [void][IO.Directory]::CreateDirectory($root)
    $temporary = Join-Path $root ([IO.Path]::GetRandomFileName())
    [void](New-Item -Path $temporary -ItemType Directory)
    try {
        $archive = Join-Path $temporary 'package.zip'
        if ($localPackage) {
            Write-Host '正在讀取 Windows 發行包…'
            try {
                Copy-Item -LiteralPath $PackageUrl.LocalPath -Destination $archive
            } catch {
                throw '無法讀取本機發行包。請確認 ZIP 仍在原處，且磁碟有足夠空間。'
            }
        } else {
            Write-Host '正在下載 Windows 版 RepoLore…'
            try {
                Invoke-WebRequest -Uri $PackageUrl -UseBasicParsing -OutFile $archive -TimeoutSec 300
            } catch {
                throw '下載中斷。請確認網路連線，再貼上同一段指令。'
            }
        }
        Write-Host '正在核對下載檔案…'
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $digest) {
            throw '下載檔案與發行版本的 SHA-256 不符。請從發行頁重新複製安裝指令。'
        }
        Write-Host '正在解壓縮並安裝…'
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $package = Join-Path $temporary 'RepoLore'
        try {
            $zone = [IO.File]::ReadAllBytes((Get-ExtendedPath $archive) + ':Zone.Identifier')
        } catch [IO.FileNotFoundException] {
            $zone = $null
        }
        if (-not $localPackage -and -not $zone) {
            $zone = [Text.Encoding]::ASCII.GetBytes("[ZoneTransfer]`r`nZoneId=3`r`n")
        }
        $zip = $null
        try {
            $zip = [IO.Compression.ZipFile]::OpenRead((Get-ExtendedPath $archive))
            foreach ($entry in $zip.Entries) {
                $name = $entry.FullName
                if (-not $name.StartsWith('RepoLore/') -or $name -match '[:\\]|(?:^|/)\.\.(?:/|$)') {
                    throw '發行包包含無效路徑。'
                }
                if (-not $entry.Name) { continue }
                $file = [IO.Path]::GetFullPath([IO.Path]::Combine($temporary, $name))
                if (-not $file.StartsWith($package + '\', [StringComparison]::OrdinalIgnoreCase)) {
                    throw '發行包包含無效路徑。'
                }
                [void][IO.Directory]::CreateDirectory((Get-ExtendedPath ([IO.Path]::GetDirectoryName($file))))
                $longFile = Get-ExtendedPath $file
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $longFile)
                if ($zone) { [IO.File]::WriteAllBytes($longFile + ':Zone.Identifier', $zone) }
            }
        } catch {
            throw '無法展開發行包。請確認磁碟空間，並從發行頁取得完整的 ZIP。'
        } finally {
            if ($zip) { $zip.Dispose() }
        }
        foreach ($required in 'runtime\python.exe', 'app\desktop.py') {
            if (-not (Test-Path -LiteralPath (Join-Path $package $required) -PathType Leaf)) {
                throw '發行包缺少啟動檔案。請重新取得完整的 Windows x64 發行版。'
            }
        }
        [IO.File]::WriteAllText((Join-Path $package '.installed-sha256'), $digest)
        try {
            [IO.Directory]::Move($package, $install)
        } catch [IO.IOException] {
            # A concurrent install may have published the same complete package.
            if (-not (Test-InstalledPackage)) { throw }
        }
    } finally {
        $staged = Get-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
        if ($staged -and $staged.Parent.FullName -eq $root -and $staged.FullName -eq $temporary -and
                -not ($staged.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            [IO.Directory]::Delete((Get-ExtendedPath $staged.FullName), $true)
        }
    }
}

$oldRoot = Join-Path $env:LOCALAPPDATA 'ProjectUnderstandingAgent'
if (Test-Path -LiteralPath $oldRoot -PathType Container) {
    Write-Host "請改用 RepoLore 捷徑。關閉舊版並確認資料已沿用後，可在檔案總管刪除舊安裝資料夾：$oldRoot"
}
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
if ($desktop) {
    $links = Get-ChildItem -LiteralPath $desktop -File -Filter 'Project Understanding Agent*.lnk' -ErrorAction SilentlyContinue
    foreach ($link in $links) {
        if ($link.Name -match '^Project Understanding Agent( \(\d+\))?\.lnk$') {
            Write-Host "舊捷徑仍指向舊版，請改用 RepoLore 捷徑。確認目標後可在桌面刪除舊捷徑：$($link.FullName)"
        }
    }
}

Push-Location -LiteralPath $install
try {
    & $python -B -X utf8 -m app.desktop
    if ($LASTEXITCODE -ne 0) { throw 'RepoLore 啟動失敗。請依上方提示處理，再貼上同一段安裝指令。' }
} finally {
    Pop-Location
}
