"""Question-scoped reuse of saved knowledge, without granting source evidence."""
import json

import pytest

from app.workspace.project import WebProject
from app.workspace.knowledge import MAX_KNOWLEDGE_CHARS, MAX_RELATED_NODES, question_knowledge
from tests.support.fake_backend import Backend


def prepare(repository, backend=None):
    repo, database, write, commit, _ = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    commit()
    project = WebProject(repo, database, backend or Backend())
    project.dispatch({'action': 'consent', 'accepted': True})
    project.dispatch({'action': 'index'})
    current = project.dispatch({'action': 'map'})['project']
    node = next(node for node in current['nodes'] if node['type'] == 'Symbol')
    project.dispatch({'action': 'explain', 'node': node['id'], 'commit': current['commit']})
    return project, current, node


def knowledge_from_prompt(prompt):
    start = prompt.index('{')
    return json.JSONDecoder().raw_decode(prompt[start:])[0]


def test_unselected_question_uses_saved_relevant_knowledge(repository):
    backend = Backend()
    project, current, node = prepare(repository, backend)
    try:
        cached = project.explanations[(current['commit'], node['id'])]
        cached['summary'] = '批次狀態查詢會回傳 ready，並不變更工作狀態。'
        cached['risks'] = ['外部排程器的行為尚未確認。']
        result = project.dispatch({'action': 'ask', 'question': 'batch_status 如何查詢批次狀態？'})
        knowledge = knowledge_from_prompt(backend.calls[-1][1])
        related = knowledge['related_knowledge']
        assert any(item['summary'] == cached['summary'] and item['name'] == node['name'] for item in related)
        assert cached['risks'][0] in json.dumps(related, ensure_ascii=False)
        assert all(item['commit'] == current['commit'] for item in related)
        assert 'service.py' in json.dumps(related)
        assert result['answer']['request'] == 'batch_status 如何查詢批次狀態？'

        project.dispatch({'action': 'ask', 'question': '批次狀態查詢會改變工作嗎？'})
        assert cached['summary'] in backend.calls[-1][1]
        project.dispatch({'action': 'ask', 'question': '飛機票如何退款？'})
        assert cached['summary'] not in backend.calls[-1][1]
        assert current['overview']['summary'] in backend.calls[-1][1]
    finally:
        project.close()


def test_retrieved_knowledge_never_authorizes_unread_citations(repository):
    backend = Backend()
    project, current, node = prepare(repository, backend)
    try:
        backend.read = False
        project.session.reset()  # This question has no inherited source reads.
        with pytest.raises(ValueError, match='尚未讀取'):
            project.dispatch({'action': 'ask', 'question': 'batch_status 回傳什麼？'})
        assert 'related_knowledge' in backend.calls[-1][1]
    finally:
        project.close()


def test_selected_node_has_priority_and_other_versions_are_not_supplied(repository):
    backend = Backend()
    project, current, node = prepare(repository, backend)
    try:
        cached = project.explanations[(current['commit'], node['id'])]
        cached['summary'] = 'Selected batch_status knowledge.'
        project.explanations[('old-commit', node['id'])] = {**cached, 'commit': 'old-commit', 'summary': 'OLD_SENTINEL'}
        project.dispatch({'action': 'ask', 'question': '請說明這個方法', 'node': node['id']})
        knowledge = knowledge_from_prompt(backend.calls[-1][1])
        assert knowledge['summary'] == cached['summary']
        assert not any(item['node'] == node['id'] for item in knowledge.get('related_knowledge', []))
        assert 'OLD_SENTINEL' not in backend.calls[-1][1]

        repository[2]('service.py', "def batch_status():\n    return 'changed'\n")
        second = repository[3]()
        result = project.dispatch({'action': 'ask', 'question': 'batch_status 回傳什麼？'})
        assert result['answer']['commit'] == second
        assert cached['summary'] not in backend.calls[-1][1]
    finally:
        project.close()


def test_related_context_is_bounded_and_keeps_source_locations():
    revision = 'current-commit'
    nodes = [{'id': f'n{i}', 'type': 'Symbol', 'name': f'parse_transaction_{i}',
              'path': 'service.py', 'line': i + 1, 'end_line': i + 2} for i in range(30)]
    current = {'commit': revision, 'head': revision, 'nodes': nodes}
    explanations = {(revision, n['id']): {'commit': revision, 'summary': '交易解析' * 5000,
                    'claims': [{'text': '交易解析回傳金額，不保存交易。', 'status': 'Verified',
                                'evidence': [{'path': n['path'], 'start': n['line'], 'end': n['end_line']}]}],
                    'risks': ['外部保存流程尚未確認。']} for n in nodes}
    overview = {'commit': revision, 'summary': '概述' * 15000, 'claims': []}
    before = json.dumps(explanations[(revision, 'n0')], ensure_ascii=False)
    result = question_knowledge('交易解析是否保存交易？', current, explanations, overview)
    assert len(json.dumps(result, ensure_ascii=False)) <= MAX_KNOWLEDGE_CHARS
    assert 0 < len(result['related_knowledge']) <= MAX_RELATED_NODES
    assert result['partial']
    for item in result['related_knowledge']:
        assert item['partial']
        assert item['claims'][0]['text'] == '交易解析回傳金額，不保存交易。'
        assert item['risks'] == ['外部保存流程尚未確認。']
        assert item['source_hints'][0]['evidence'][0]['path'] == 'service.py'
    assert json.dumps(explanations[(revision, 'n0')], ensure_ascii=False) == before
    selected = question_knowledge('請說明這個方法', current, explanations, overview,
                                  {'id': 'n0', 'commit': revision})
    assert selected['source_hints'][0]['evidence'][0] == {'path': 'service.py', 'start': 1, 'end': 2}
    assert selected['partial']


def test_broad_file_summary_does_not_crowd_out_a_focused_feature():
    nodes = [{'id': 'feature', 'name': '使用者分類偏好', 'type': 'Feature'},
             {'id': 'file', 'name': 'main.py', 'type': 'File'}]
    current = {'commit': 'current', 'nodes': nodes}
    focused = {'commit': 'current', 'summary': '分類修正按使用者保存，預測時套用個人偏好。'}
    broad = {'commit': 'current', 'summary': focused['summary'] + ' '.join(f'unrelated_{i}' for i in range(500))}
    result = question_knowledge('使用者分類偏好如何生效？', current,
                                {('current', 'feature'): focused, ('current', 'file'): broad}, None)
    assert [item['node'] for item in result['related_knowledge']] == ['feature']


def test_retrieval_excludes_unrelated_and_wrong_version_answers():
    nodes = [dict(id='preference', type='Feature', name='使用者分類偏好', description='保存使用者的分類修正'),
             dict(id='billing', type='Feature', name='訂閱帳單', description='訂閱扣款與發票')]
    current = {'commit': 'current', 'head': 'current', 'nodes': nodes}
    answers = {('current', 'preference'): {'commit': 'current', 'summary': '分類修正以使用者和正規化文字匹配。'},
               ('current', 'billing'): {'commit': 'old', 'summary': 'OLD 分類修正'},
               ('old', 'preference'): {'commit': 'old', 'summary': 'OLD 使用者分類偏好'}}
    overview = {'commit': 'current', 'summary': '專案概述'}
    result = question_knowledge('使用者分類修正如何生效？', current, answers, overview)
    assert [item['node'] for item in result['related_knowledge']] == ['preference']
    assert 'OLD' not in json.dumps(result)
    assert question_knowledge('飛機票如何退款？', current, answers, overview) == overview
    assert question_knowledge('如何說明這個功能？', current, answers, overview) == overview
    assert question_knowledge('分類修正', {**current, 'head': 'new'}, answers, overview) is None
