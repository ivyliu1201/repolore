"""Non-sensitive product settings; .env is never loaded automatically."""
import os
from pathlib import Path
import tomllib


CONFIG_PATH = Path(__file__).resolve().parent.parent / 'config/agent.toml'


def resolve_model(selected=None, *, config_path=CONFIG_PATH):
    if selected is not None and not isinstance(selected, str):
        raise ValueError('模型名稱必須是文字')
    if selected and selected.strip():
        return selected.strip()
    environment = os.environ.get('PUA_MODEL', '').strip()
    if environment:
        return environment
    with Path(config_path).open('rb') as stream:
        configured = tomllib.load(stream).get('agent', {}).get('model', '')
    if not isinstance(configured, str):
        raise ValueError('agent.model 必須是文字')
    return configured.strip() or None
