"""Non-sensitive product settings; .env is never loaded automatically."""
import os
from pathlib import Path
import tomllib


CONFIG_PATH = Path(__file__).resolve().parent / 'config/agent.toml'
DEFAULT_SEND_LIMIT = 60000
DEFAULT_MAP_LIMIT = 120000


def env(name, default=None):
    key = 'REPOLORE_' + name
    if key in os.environ:
        return os.environ[key]
    return os.environ.get('PUA_' + name, default)


def data_dir():
    return Path(env('DATA_DIR') or Path.home() / '.repolore')


def prepare_data_dir():
    """Choose storage once per local startup. Never migrate during project selection."""
    target = data_dir()
    if env('DATA_DIR') or target.exists():
        return target, None
    legacy = target.with_name('.project-understanding-agent')
    if legacy.is_dir():
        try:
            legacy.rename(target)
        except OSError:
            # Another startup may already have moved the directory.
            if not target.exists():
                return legacy, '舊版仍在使用資料，關閉後重新啟動即可完成搬移'
    return target, None


def resolve_send_limit(config_path=CONFIG_PATH, *, mode='chat'):
    key, default = (('map_source_chars', DEFAULT_MAP_LIMIT) if mode == 'overview'
                    else ('request_source_chars', DEFAULT_SEND_LIMIT))
    return _positive_integer(config_path, key, default)


def resolve_auto_rounds(config_path=CONFIG_PATH):
    return _positive_integer(config_path, 'auto_rounds', 2)


def _setting(config_path, key, default):
    if not Path(config_path).exists():
        return default
    with Path(config_path).open('rb') as stream:
        return tomllib.load(stream).get('agent', {}).get(key, default)


def _positive_integer(config_path, key, default):
    value = _setting(config_path, key, default)
    if type(value) is not int or value <= 0:
        raise ValueError(f'agent.{key} 必須是正整數')
    return value


def resolve_model(selected=None, *, config_path=CONFIG_PATH):
    if selected is not None and not isinstance(selected, str):
        raise ValueError('模型名稱必須是文字')
    if selected and selected.strip():
        return selected.strip()
    environment = env('MODEL', '').strip()
    if environment:
        return environment
    configured = _setting(config_path, 'model', '')
    if not isinstance(configured, str):
        raise ValueError('agent.model 必須是文字')
    return configured.strip() or None


def resolve_reasoning_effort(config_path=CONFIG_PATH):
    configured = env('REASONING_EFFORT', '').strip() or _setting(config_path, 'reasoning_effort', 'medium')
    if not isinstance(configured, str):
        raise ValueError('agent.reasoning_effort 必須是文字')
    return configured.strip() or None
