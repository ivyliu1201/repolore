"""Build and validate node explanations against the indexed snapshot."""
import json

from .prompt_loader import load_prompt
from .validation import validate_answer


EXPLANATION_VERSION = 'single-node-7-reading'
# Bump only when previously generated introductions need a new presentation.
PRODUCT_READING_VERSION = 2


def is_method(node):
    return node['type'] in {'Symbol', 'Test'} and node.get('declaration') not in {
        'component', 'class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration'}


def node_prompt(node):
    sections = ('「**這個方法是什麼**」「**資料輸入**」「**資料輸出**」「**處理流程**」四段'
                if is_method(node) else
                '檔案責任與主要流程' if node['type'] == 'File' else
                'API 的請求、處理與回應' if node['type'] == 'API' else '用途與主要流程')
    return load_prompt('explain-node', sections=sections, **node)


def source_ranges(node, snapshot):
    if node['type'] == 'Module':
        children = {edge['target'] for edge in snapshot['edges']
                    if edge['source'] == node['id'] and edge['type'] == 'CONTAINS'}
        paths = [item['path'] for item in snapshot['nodes'] if item['type'] == 'File' and item['id'] in children]
    elif node['type'] == 'File':
        paths = [node['path']]
    else:
        return node.get('evidence') or [{'path': node['path'], 'start': node['line'], 'end': node['end_line']}]
    return [{'path': path, 'start': 1, 'end': snapshot['files'][path]['line_count']} for path in paths]


def derived_file_members(node, snapshot):
    if node['type'] != 'File' or snapshot['files'][node['path']]['errors']:
        return []
    return [n for n in snapshot['nodes'] if n['path'] == node['path'] and n['type'] in {'Symbol', 'Test', 'API', 'DataModel'}]


def reread_evidence(tools, spans):
    for span in spans:
        start = span['start']
        while start <= span['end']:
            part = tools.read_source(span['path'], start, span['end'])
            start = part['end'] + 1


def file_explanation(node, tools, saved):
    members = derived_file_members(node, tools.snapshot)
    if not members or any((tools.revision, item['id']) not in saved for item in members):
        return None
    component = next((item for item in members if item.get('declaration') == 'component'), None)
    summaries, evidence, risks = [], [], []
    for item in members:
        answer = saved[(tools.revision, item['id'])]
        if tools.policy.evidence_excluded(answer):
            return None
        if component is None or item == component:
            purpose = answer['summary'].split('**資料輸入**')[0].replace('**這個方法是什麼**', '').strip()
            flow = answer['summary'].split('**處理流程**', 1)[-1].strip() if '**處理流程**' in answer['summary'] else ''
            summaries.append(('- ' + item['name'] + '：' if component is None else '') + purpose
                             + ('\n  主流程：' + flow if component is None and flow else ''))
        evidence.extend(span for claim in answer['claims'] for span in claim['evidence'])
        risks.extend(answer['risks'])
    unique = list({(e['path'], e['start'], e['end']): e for e in evidence}.values())
    # Re-read the evidence even though the member answers were already saved.
    reread_evidence(tools, unique)
    summary = '\n'.join(summaries)
    answer = {'commit': tools.revision, 'summary': summary,
              'claims': [{'text': summary, 'status': 'Inferred', 'evidence': unique}],
              'risks': list(dict.fromkeys(risks)), 'candidates': [], 'additions': [], 'layers': [], 'unread': [], 'impact': [], 'recommendations': [], 'verification': [], 'features': []}
    return validate_explanations({'answers': [{'node': node['id'], 'answer': answer}]}, [node], tools)


def structural_explanation(node, tools):
    """Only literal configuration and directory membership, never guessed code behavior."""
    paths = source_ranges(node, tools.snapshot)
    evidence, summary = [], None
    if node['type'] == 'Module':
        members = [span['path'] for span in paths]
        summary = '此目錄集中 ' + str(len(members)) + ' 份已提交檔案：\n' + '\n'.join('- ' + path for path in members)
        for span in paths:
            if span['end']:
                part = tools.read_source(span['path'], 1, 1)
                evidence.append({key: part[key] for key in ('path', 'start', 'end')})
    elif node['type'] == 'File' and tools.snapshot['files'][node['path']]['line_count'] == 0:
        summary = '此檔案沒有內容，沒有可確認的實作流程。'
    elif node['type'] == 'File' and node['path'].split('/')[-1] in {'.nvmrc', '.node-version', 'package-lock.json'}:
        entry = tools.snapshot['files'][node['path']]
        text = tools.repository.read_entry(node['path'], entry)
        if node['path'].endswith('package-lock.json'):
            try:
                data = json.loads(text)
            except ValueError:
                return None
            if not isinstance(data, dict) or not isinstance(data.get('lockfileVersion'), int):
                return None
            summary = f"npm 依賴鎖定檔，格式版本 {data['lockfileVersion']}；記錄套件的解析版本與完整性資訊，供安裝時重現依賴，不包含應用程式的業務處理流程。"
        else:
            import re
            if not re.fullmatch(r'v?\d+(?:\.\d+){0,2}\s*', text):
                return None
            summary = '指定此專案使用的 Node.js 版本：' + text.strip() + '。此設定只選擇執行環境版本，不執行業務流程。'
        part = tools.read_source(node['path'], 1, min(30, entry['line_count']))
        evidence.append({key: part[key] for key in ('path', 'start', 'end')})
    if summary is None:
        return None
    answer = {'commit': tools.revision, 'summary': summary,
              'claims': [{'text': summary, 'status': 'Verified' if evidence else 'Unresolved', 'evidence': evidence}],
              'risks': [], 'candidates': [], 'additions': [], 'layers': [], 'unread': [], 'impact': [], 'recommendations': [], 'verification': [], 'features': []}
    return validate_explanations({'answers': [{'node': node['id'], 'answer': answer}]}, [node], tools)


def validate_explanations(response, nodes, tools):
    if not isinstance(response, dict) or set(response) != {'answers'} or not isinstance(response['answers'], list):
        raise ValueError('節點說明回覆格式錯誤')
    answers, errors = [], []
    for node in nodes:
        matches = [item for item in response['answers'] if isinstance(item, dict) and item.get('node') == node['id']]
        try:
            if len(matches) != 1 or set(matches[0]) != {'node', 'answer'}:
                raise ValueError('節點說明缺漏、重複或格式錯誤')
            answer = validate_answer(matches[0]['answer'], tools, mode='explain')
            if not answer['summary'].strip():
                raise ValueError('節點說明不得空白')
            expected = source_ranges(node, tools.snapshot)
            evidence = [item for claim in answer['claims'] for item in claim['evidence']]
            empty_unresolved = (not any(source['end'] >= source['start'] for source in expected)
                                and answer['claims'] and all(claim['status'] == 'Unresolved' for claim in answer['claims'])
                                and not evidence and not answer['candidates'] and not answer['features'])
            if not empty_unresolved and not any(
                    item['path'] == source['path'] and item['start'] <= source['end'] and item['end'] >= source['start']
                    for item in evidence for source in expected):
                raise ValueError('節點說明缺少此節點的來源證據')
            answers.append({'node': node['id'], 'answer': answer})
        except (ValueError, KeyError, TypeError, AttributeError):
            # Never echo model-controlled invalid data through the error channel.
            errors.append({'node': node['id'], 'error': '此節點的說明缺漏或未通過來源驗證，可重試。'})
    return {'answers': answers, 'errors': errors}
