"""Bound related explanation work and retain individually validated answers."""
import json

from .prompt_loader import load_prompt
from .validation import validate_answer


MAX_BATCH_NODES = 5
MAX_BATCH_LINES = 400
MAX_BATCH_BYTES = 24000


def node_prompt(node):
    sections = ('「**這個方法是什麼**」「**資料輸入**」「**資料輸出**」「**處理流程**」四段'
                if node['type'] in {'Symbol', 'Test'} else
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


def within_budget(nodes, snapshot):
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
    return lines <= MAX_BATCH_LINES and size <= MAX_BATCH_BYTES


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
