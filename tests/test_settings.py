import pytest

from app.settings import resolve_model


def test_model_precedence_without_loading_dotenv(tmp_path, monkeypatch):
    config = tmp_path / 'agent.toml'
    config.write_text('[agent]\nmodel = "configured"\n', encoding='utf-8')
    monkeypatch.delenv('PUA_MODEL', raising=False)
    monkeypatch.chdir(tmp_path)
    (tmp_path / '.env').write_text('PUA_MODEL=dotenv-model\n', encoding='utf-8')
    assert resolve_model(config_path=config) == 'configured'
    monkeypatch.setenv('PUA_MODEL', 'environment')
    assert resolve_model(config_path=config) == 'environment'
    assert resolve_model('selected', config_path=config) == 'selected'
    monkeypatch.delenv('PUA_MODEL')
    config.write_text('[agent]\nmodel = ""\n', encoding='utf-8')
    assert resolve_model(config_path=config) is None
    with pytest.raises(ValueError, match='模型'):
        resolve_model({'sandbox': 'workspace-write'}, config_path=config)
