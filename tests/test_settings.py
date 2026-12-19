import json
from pathlib import Path
from unittest.mock import patch

import pytest

from app.main import main
from app.repository import database_path
from app.settings import prepare_data_dir, resolve_model


@pytest.fixture
def legacy_home(tmp_path, monkeypatch):
    for key in ('HOME', 'USERPROFILE'):
        monkeypatch.setenv(key, str(tmp_path))
    for key in ('REPOLORE_DATA_DIR', 'PUA_DATA_DIR'):
        monkeypatch.delenv(key, raising=False)
    old = tmp_path / '.project-understanding-agent'
    old.mkdir()
    (old / 'saved').write_bytes(b'unchanged')
    return old, tmp_path / '.repolore'


def test_only_startup_renames_existing_storage(legacy_home):
    old, new = legacy_home
    original = old.stat()
    assert database_path(old.parent / 'repo').parent == new
    assert not new.exists()
    assert prepare_data_dir() == (new, None)
    assert not old.exists() and new.stat().st_ino == original.st_ino
    assert (new / 'saved').read_bytes() == b'unchanged'


def test_existing_destination_keeps_both_directories(legacy_home):
    old, new = legacy_home
    new.mkdir()
    (new / 'saved').write_bytes(b'current')
    assert prepare_data_dir() == (new, None)
    assert (old / 'saved').read_bytes() == b'unchanged'
    assert (new / 'saved').read_bytes() == b'current'


@pytest.mark.parametrize('key', ['REPOLORE_DATA_DIR', 'PUA_DATA_DIR'])
def test_configured_directory_skips_migration(legacy_home, monkeypatch, key):
    old, new = legacy_home
    custom = old.parent / 'custom'
    monkeypatch.setenv(key, str(custom))
    assert prepare_data_dir() == (custom, None)
    assert old.is_dir() and not new.exists()


def test_cli_uses_locked_storage_then_retries_at_next_start(legacy_home, repository, capsys):
    old, new = legacy_home
    repo, _, write, commit, _ = repository
    write('hello.py', 'x = 1\n')
    revision = commit()
    with patch.object(Path, 'rename', side_effect=PermissionError) as rename:
        assert main(['index', str(repo)]) == 0
        rename.assert_called_once_with(new)
    result = capsys.readouterr()
    assert '舊版仍在使用資料，關閉後重新啟動即可完成搬移' in result.err
    assert json.loads(result.out)['commit'] == revision
    assert database_path(repo, old).is_file() and not new.exists()
    assert main(['status', str(repo)]) == 0
    result = capsys.readouterr()
    assert not result.err and json.loads(result.out)['commit'] == revision
    assert database_path(repo).is_file() and not old.exists()


def test_model_precedence_without_loading_dotenv(tmp_path, monkeypatch):
    config = tmp_path / 'agent.toml'
    config.write_text('[agent]\nmodel = "configured"\n', encoding='utf-8')
    monkeypatch.delenv('REPOLORE_MODEL', raising=False)
    monkeypatch.delenv('PUA_MODEL', raising=False)
    monkeypatch.chdir(tmp_path)
    (tmp_path / '.env').write_text('REPOLORE_MODEL=dotenv-model\n', encoding='utf-8')
    assert resolve_model(config_path=config) == 'configured'
    monkeypatch.setenv('PUA_MODEL', 'legacy')
    assert resolve_model(config_path=config) == 'legacy'
    monkeypatch.setenv('REPOLORE_MODEL', 'environment')
    assert resolve_model(config_path=config) == 'environment'
    assert resolve_model('selected', config_path=config) == 'selected'
    monkeypatch.setenv('REPOLORE_MODEL', '')
    assert resolve_model(config_path=config) == 'configured'
    monkeypatch.delenv('PUA_MODEL')
    monkeypatch.delenv('REPOLORE_MODEL')
    config.write_text('[agent]\nmodel = ""\n', encoding='utf-8')
    assert resolve_model(config_path=config) is None
    with pytest.raises(ValueError, match='模型'):
        resolve_model({'sandbox': 'workspace-write'}, config_path=config)
