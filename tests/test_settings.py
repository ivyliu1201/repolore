import json

import pytest

from app.main import main
from app.repository import database_path
from app.settings import resolve_model


@pytest.mark.parametrize('custom', [False, True])
def test_cli_indexes_and_reopens_in_selected_directory(tmp_path, monkeypatch, repository, capsys, custom):
    for key in ('HOME', 'USERPROFILE'):
        monkeypatch.setenv(key, str(tmp_path))
    default = tmp_path / '.repolore'
    directory = tmp_path / 'custom' if custom else default
    if custom:
        monkeypatch.setenv('REPOLORE_DATA_DIR', str(directory))
    else:
        monkeypatch.delenv('REPOLORE_DATA_DIR', raising=False)

    repo, _, write, commit, _ = repository
    write('hello.py', 'x = 1\n')
    revision = commit()
    database = database_path(repo)
    assert database.parent == directory.resolve()
    assert not directory.exists()
    for command in ('index', 'status'):
        assert main([command, str(repo)]) == 0
        result = capsys.readouterr()
        assert not result.err and json.loads(result.out)['commit'] == revision
        assert database.is_file()
    if custom:
        assert not default.exists()


def test_model_precedence_without_loading_dotenv(tmp_path, monkeypatch):
    config = tmp_path / 'agent.toml'
    config.write_text('[agent]\nmodel = "configured"\n', encoding='utf-8')
    monkeypatch.delenv('REPOLORE_MODEL', raising=False)
    monkeypatch.chdir(tmp_path)
    (tmp_path / '.env').write_text('REPOLORE_MODEL=dotenv-model\n', encoding='utf-8')
    assert resolve_model(config_path=config) == 'configured'
    monkeypatch.setenv('REPOLORE_MODEL', 'environment')
    assert resolve_model(config_path=config) == 'environment'
    assert resolve_model('selected', config_path=config) == 'selected'
    monkeypatch.setenv('REPOLORE_MODEL', '')
    assert resolve_model(config_path=config) == 'configured'
    monkeypatch.delenv('REPOLORE_MODEL')
    config.write_text('[agent]\nmodel = ""\n', encoding='utf-8')
    assert resolve_model(config_path=config) is None
    with pytest.raises(ValueError, match='模型'):
        resolve_model({'sandbox': 'workspace-write'}, config_path=config)
