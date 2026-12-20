"""Read the visible model catalog from the same SDK environment as analysis."""
from app.settings import env


def read_models(client):
    from openai_codex.generated.v2_all import ModelListResponse
    models, cursor = [], None
    while True:
        params = {'includeHidden': False}
        if cursor:
            params['cursor'] = cursor
        page = client.request('model/list', params, response_model=ModelListResponse)
        models.extend({'id': model.model, 'name': model.display_name, 'default': model.is_default,
                       'supported_reasoning_efforts': [option.reasoning_effort for option in getattr(model, 'supported_reasoning_efforts', [])],
                       'default_reasoning_effort': getattr(model, 'default_reasoning_effort', None)}
                      for model in page.data if not model.hidden)
        cursor = page.next_cursor
        if not cursor:
            return models


def effective_effort(model, configured, thread_default=None):
    if configured and configured in model.get('supported_reasoning_efforts', []):
        return configured
    return thread_default or model.get('default_reasoning_effort')


def validate_effort(effort, model, catalog):
    if effort is None:
        return
    if not isinstance(effort, str) or not effort:
        raise ValueError('推理程度必須是支援的文字選項')
    selected = next((item for item in catalog if item['id'] == model), None)
    if selected is None or effort not in selected.get('supported_reasoning_efforts', []):
        raise ValueError('所選推理程度不在此模型的支援清單中')


def list_models(cwd):
    from openai_codex.client import CodexClient, CodexConfig
    client = CodexClient(CodexConfig(cwd=str(cwd), client_name='repolore',
                                     codex_bin=env('DESKTOP_CODEX_BIN')))
    try:
        client.start()
        client.initialize()
        return read_models(client)
    except Exception:
        raise RuntimeError('無法取得目前 Codex 環境的模型清單；請檢查登入與連線') from None
    finally:
        client.close()
