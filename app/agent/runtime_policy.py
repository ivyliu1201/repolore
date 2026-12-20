"""Process-local read-only and controlled-tool policy."""
import json
from pathlib import Path
import sys

ENABLED_TOOLS = ("index_status", "list_files", "search_symbols", "read_source", "search_source",
                 "dependencies", "blame", "commit_info")


def validate_thread(started):
    if started.sandbox.root.type != 'readOnly':
        raise RuntimeError('Codex 未套用唯讀限制；已停止分析')
    approval = started.approval_policy.root
    if getattr(approval, 'value', approval) != 'never':
        raise RuntimeError('Codex 未套用拒絕升權政策；已停止分析')
    if started.instruction_sources:
        raise RuntimeError('Codex 載入了產品外的指令來源；已停止分析')


def toml_value(value):
    if isinstance(value, dict):
        return "{" + ", ".join(json.dumps(k) + "=" + toml_value(v) for k, v in value.items()) + "}"
    return json.dumps(value, ensure_ascii=False)


def runtime_config(tools):
    """Per-process restrictions; never edit the user's Codex configuration."""
    return {
        "features.shell_tool": False,
        "features.shell_snapshot": False,
        "features.view_image": False,
        "features.image_generation": False,
        "features.goals": False,
        "features.code_mode": False,
        "features.apps": False,
        "features.plugins": False,
        "features.remote_plugin": False,
        "features.hooks": False,
        "features.memories": False,
        "features.multi_agent": False,
        "features.multi_agent_v2": False,
        "features.request_permissions_tool": False,
        "features.computer_use": False,
        "agents.enabled": False,
        "skills.bundled.enabled": False,
        "skills.include_instructions": False,
        "project_doc_max_bytes": 0,
        "web_search": "disabled",
        "sandbox_mode": "read-only",
        "approval_policy": "never",
        "mcp_servers": {"repolore": {
            "command": sys.executable,
            "args": ["-m", "app.tools", str(tools.repository.root), str(Path(tools.database).resolve()),
                     tools.revision, "--evidence-log", str(tools.evidence_log),
                     "--send-limit", str(tools.send_limit), *(["--reserve-sides"] if tools.sides else [])],
            "cwd": str(Path(__file__).resolve().parents[2]),
            "required": True, "startup_timeout_sec": 30,
            "enabled_tools": list(ENABLED_TOOLS),
        }},
    }

