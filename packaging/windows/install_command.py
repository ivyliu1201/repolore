"""Render the standalone Windows installer and its copyable local equivalent."""
import re
from pathlib import Path
from urllib.parse import quote


def powershell_block(package_url: str, checksum: str, *, from_current_directory=False) -> str:
    if not re.fullmatch(r"[0-9a-fA-F]{64}", checksum):
        raise ValueError("Expected the package SHA-256")
    # The asset URL is a literal argument, including any apostrophe in a local path.
    if any(ord(char) < 32 for char in package_url):
        raise ValueError("Invalid package URL")
    template = Path(__file__).with_name("install.ps1").read_text(encoding="utf-8-sig")
    # Keep the file's parameter binding for direct calls only. Invoke-Expression has no arguments.
    _, script = template.split("# BEGIN INSTALLER\n")
    location = "'" + package_url.replace("'", "''") + "'"
    if from_current_directory:
        location = f"([uri](Join-Path $PWD.Path {location}))"
    # Keep the first line empty so a BOM retained by Invoke-RestMethod stands alone.
    return r"""
# Windows PowerShell 5.1 may pass the BOM to Invoke-Expression as a command.
trap [System.Management.Automation.CommandNotFoundException] {
    if ($_.InvocationInfo.ScriptLineNumber -eq 1 -and
        $_.Exception.CommandName -match '^(\uFEFF|\u00EF\u00BB\u00BF)$') { continue }
    throw
}
try {
    & {
        $installer = {
[uri]$PackageUrl = %s
$Sha256 = '%s'
%s
        }
        # Without an HTTP charset, 5.1 reads each UTF-8 byte as a Latin-1 character.
        if ('安'.Length -gt 1) {
            $bytes = [Text.Encoding]::GetEncoding(28591).GetBytes($installer.ToString())
            $installer = [scriptblock]::Create([Text.Encoding]::UTF8.GetString($bytes))
        }
        & $installer
    }
} catch {
    $Host.UI.WriteErrorLine($_.Exception.Message)
    # Invoke-Expression masks non-terminating errors. Fail command invocations but keep consoles open.
    if ([Environment]::GetCommandLineArgs() -match '^-(Command|c|EncodedCommand|NonInteractive)$' -and
        [Environment]::GetCommandLineArgs() -notcontains '-NoExit') { exit 1 }
    Write-Error -ErrorRecord $_ -ErrorAction SilentlyContinue
}
""" % (location, checksum, script.rstrip())


def write_install_command(artifact: Path, checksum: str, version: str, repository: str | None,
                          *, from_current_directory=False):
    if repository and not re.fullmatch(r"[\w.-]+/[\w.-]+", repository, re.ASCII):
        raise ValueError("Expected a GitHub owner/repository")
    if from_current_directory:
        url = artifact.name
    elif repository:
        url = f"https://github.com/{repository}/releases/download/v{quote(version, safe='')}/{quote(artifact.name)}"
    else:
        url = artifact.resolve().as_uri()
    command = artifact.with_suffix(".install.txt")
    block = powershell_block(url, checksum, from_current_directory=from_current_directory)
    command.write_text(block, encoding="utf-8-sig")
    artifact.with_name("install.ps1").write_text(block, encoding="utf-8-sig")
    return command
