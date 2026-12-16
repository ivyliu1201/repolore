"""Bound related explanation work and retain individually validated answers."""
import json

from .prompt_loader import load_prompt
from .validation import validate_answer


MAX_BATCH_NODES = 5
MAX_BATCH_LINES = 400
MAX_BATCH_BYTES = 24000
PREPARATION_VERSION = 'source-groups-6-reading'
# Bump only when previously generated introductions need a new presentation.
PRODUCT_READING_VERSION = 2
MAX_PREPARATION_NODES = 16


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


def within_budget(nodes, snapshot, max_lines=MAX_BATCH_LINES, max_bytes=MAX_BATCH_BYTES):
    ranges = {}
    for node in nodes:
        for item in source_ranges(node, snapshot):
            ranges.setdefault(item['path'], []).append((item['start'], item['end']))
    lines, size = 0, 0
    for path, spans in ranges.items():
        covered, count = 0, 0
        for start, end in sorted(spans):
            count += max(0, end - max(covered, start - 1))
            covered = max(covered, end)
        lines += count
        file = snapshot['files'][path]
        size += file['size'] * count / max(1, file['line_count'])
    return lines <= max_lines and size <= max_bytes


def preparation_batch(nodes, snapshot, priority_node=None):
    # Related symbols share a source read; small unrelated support files can
    # share a bounded turn without forcing one call per file.
    selected = next((n for n in snapshot['nodes'] if n['id'] == priority_node), None)
    prerequisites = {n['id'] for n in derived_file_members(selected, snapshot)} if selected else set()
    def priority(node):
        support = any(part in node['path'].lower() for part in ('test', 'lock.', 'docs/', '.md'))
        return (node['id'] != priority_node and node['id'] not in prerequisites,
                node['type'] != 'Feature', node['type'] == 'Module', support, node['path'], node['line'])
    batch = []
    for node in sorted(nodes, key=priority):
        if derived_file_members(node, snapshot):
            continue
        if batch and (len(batch) >= MAX_PREPARATION_NODES or not within_budget([*batch, node], snapshot, 1200, 64000)):
            continue
        batch.append(node)
    return batch


def preparation_groups(nodes, snapshot, priority_node=None):
    groups, selected = [], set()
    target = next((n for n in nodes if n['id'] == priority_node), None)
    if target and target['type'] != 'Feature':
        required = {n['id'] for n in derived_file_members(target, snapshot)} or {target['id']}
        group = preparation_batch([n for n in nodes if n['id'] in required], snapshot, priority_node)
        if group:
            groups.append(group)
            selected.update(n['id'] for n in group)
    features = [n for n in nodes if n['type'] == 'Feature']
    if features:
        # Publish core reading before starting long low-priority method output.
        # A foreground question can take the worker after this bounded request.
        for _ in range(2 - len(groups)):
            group = preparation_batch([n for n in features if n['id'] not in selected], snapshot, priority_node)[:4]
            if not group:
                break
            groups.append(group)
            selected.update(n['id'] for n in group)
        return groups
    for _ in range(2 - len(groups)):
        group = preparation_batch([node for node in nodes if node['id'] not in selected], snapshot, priority_node)
        if not group:
            break
        groups.append(group)
        selected.update(node['id'] for node in group)
    return groups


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
              'risks': list(dict.fromkeys(risks)), 'candidates': [], 'impact': [], 'recommendations': [], 'verification': [], 'features': []}
    return validate_explanations({'answers': [{'node': node['id'], 'answer': answer}]}, [node], tools)


def preparation_prompt(nodes, tools):
    ranges = {}
    for node in nodes:
        for span in source_ranges(node, tools.snapshot):
            ranges.setdefault(span['path'], []).append((span['start'], span['end']))
    paths = sorted(tools.snapshot['files'])
    sources, budget = [], 64000
    for path, spans in ranges.items():
        covered = 0
        for start, end in sorted(spans):
            start = max(start, covered + 1)
            while start <= end and budget > 0:
                part = tools.read_source(path, start, min(end, start + 199))
                size = len(part['text'].encode('utf-8'))
                if size > budget:
                    break
                sources.append({**part, 'source': paths.index(path)})
                budget -= size
                covered = part['end']
                start = covered + 1
    return json.dumps({'instructions': load_prompt('prepare'),
                       'nodes': [{'node': index, 'method': is_method(n), **{key: n[key] for key in ('type', 'name', 'path', 'line', 'end_line', 'declaration') if key in n}}
                                 for index, n in enumerate(nodes)], 'source_paths': paths, 'sources': sources}, ensure_ascii=False)


def expand_preparation(response, revision, nodes, paths):
    if not isinstance(response, dict) or set(response) != {'answers'} or not isinstance(response['answers'], list):
        raise ValueError('批次說明回覆格式錯誤')
    answers = []
    for item in response['answers']:
        if not isinstance(item, dict) or set(item) not in ({'node', 'summary', 'details', 'status', 'evidence', 'risks'}, {'node', 'summary', 'details', 'status', 'evidence', 'risks', 'claims'}):
            continue
        index = item['node']
        if (type(index) is not int or not 0 <= index < len(nodes) or not isinstance(item['evidence'], list)
                or not isinstance(item['summary'], str) or not item['summary'].strip()
                or not isinstance(item['risks'], list) or not all(isinstance(risk, str) for risk in item['risks'])):
            continue
        details = item['details']
        if not isinstance(details, list) or not all(isinstance(text, str) and text.strip() for text in details):
            continue
        if is_method(nodes[index]):
            if len(details) != 3:
                continue
            summary = '\n\n'.join('**' + title + '**\n' + text for title, text in zip(
                ('這個方法是什麼', '資料輸入', '資料輸出', '處理流程'), [item['summary'], *details]))
        else:
            if details:
                continue
            summary = item['summary']
        evidence = []
        for span in item['evidence']:
            if (not isinstance(span, dict) or set(span) != {'source', 'start', 'end'}
                    or type(span['source']) is not int or not 0 <= span['source'] < len(paths)):
                break
            evidence.append({'path': paths[span['source']], 'start': span['start'], 'end': span['end']})
        else:
            claims = []
            try:
                for claim in item.get('claims', []):
                    paired = []
                    for span in claim['evidence']:
                        if type(span['source']) is not int or not 0 <= span['source'] < len(paths):
                            raise ValueError('無效來源索引')
                        paired.append({'path': paths[span['source']], 'start': span['start'], 'end': span['end']})
                    claims.append({'text': claim['text'], 'status': claim['status'], 'evidence': paired})
            except (KeyError, TypeError, ValueError):
                continue
            # Both compact fields carry evidence. Explicit step claims must
            # not discard the summary's own source or skip its validation.
            summary_claim = {'text': summary, 'status': item['status'], 'evidence': evidence}
            if summary_claim not in claims:
                claims.append(summary_claim)
            answers.append({'node': nodes[index]['id'], 'answer': {
            'commit': revision, 'summary': summary,
            'claims': claims,
            'risks': item['risks'], 'candidates': [], 'impact': [], 'recommendations': [], 'verification': [], 'features': []}})
    return {'answers': answers}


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
              'risks': [], 'candidates': [], 'impact': [], 'recommendations': [], 'verification': [], 'features': []}
    return validate_explanations({'answers': [{'node': node['id'], 'answer': answer}]}, [node], tools)


def explanation_batches(nodes, snapshot):
    groups = {}
    for node in nodes:
        groups.setdefault(node['path'], []).append(node)
    for group in groups.values():
        batch = []
        for node in group:
            if batch and (len(batch) == MAX_BATCH_NODES or not within_budget([*batch, node], snapshot)):
                yield batch
                batch = []
            batch.append(node)
        if batch:
            yield batch


def batch_prompt(nodes):
    return json.dumps({'instructions': load_prompt('explain-batch'),
                       'nodes': [{'node': node['id'], 'prompt': node_prompt(node),
                                  'evidence': node.get('evidence', [])} for node in nodes]}, ensure_ascii=False)


def validate_explanations(response, nodes, tools):
    if not isinstance(response, dict) or set(response) != {'answers'} or not isinstance(response['answers'], list):
        raise ValueError('批次說明回覆格式錯誤')
    answers, errors = [], []
    for node in nodes:
        matches = [item for item in response['answers'] if isinstance(item, dict) and item.get('node') == node['id']]
        try:
            if len(matches) != 1 or set(matches[0]) != {'node', 'answer'}:
                raise ValueError('節點說明缺漏、重複或格式錯誤')
            answer = validate_answer(matches[0]['answer'], tools)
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
