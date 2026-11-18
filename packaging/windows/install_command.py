"""Render the PowerShell block copied from a Windows release or local build."""
import re
from pathlib import Path
from urllib.parse import quote


def powershell_block(package_url: str, checksum: str, *, from_current_directory=False) -> str:
    if not re.fullmatch(r"[0-9a-fA-F]{64}", checksum):
        raise ValueError("Expected the package SHA-256")
    # The asset URL is a literal argument, including any apostrophe in a local path.
    if any(ord(char) < 32 for char in package_url):
        raise ValueError("Invalid package URL")
    script = Path(__file__).with_name("install.ps1").read_text(encoding="utf-8-sig").rstrip()
    location = "'" + package_url.replace("'", "''") + "'"
    if from_current_directory:
        location = f"([uri](Join-Path $PWD.Path {location}))"
    # A console paste should leave the window open and show only the actionable error.
    # Keep the PowerShell failure status for non-interactive callers, too.
    return (
        "try {\n"
        f"    & {{\n{script}\n    }} -PackageUrl {location} -Sha256 '{checksum}'\n"
        "} catch {\n"
        "    $Host.UI.WriteErrorLine($_.Exception.Message)\n"
        "    Write-Error -ErrorRecord $_ -ErrorAction SilentlyContinue\n"
        "}\n"
    )


def write_install_command(artifact: Path, checksum: str, version: str, repository: str | None,
                          *, from_current_directory=False):
    if from_current_directory:
        url = artifact.name
    elif repository:
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", repository, re.ASCII):
            raise ValueError("Expected a GitHub owner/repository")
        url = f"https://github.com/{repository}/releases/download/v{quote(version, safe='')}/{quote(artifact.name)}"
    else:
        url = artifact.resolve().as_uri()
    command = artifact.with_suffix(".install.txt")
    command.write_text(powershell_block(url, checksum, from_current_directory=from_current_directory),
                       encoding="utf-8-sig")
    return command
