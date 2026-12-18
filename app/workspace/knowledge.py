"""Select bounded, commit-scoped saved prose as navigation hints for a question."""
from collections import Counter
import json
import math
import re

from app.source_policy import ExclusionPolicy


MAX_KNOWLEDGE_CHARS = 14000
MAX_RELATED_NODES = 3
_FIELDS = ('source_hints', 'summary', 'risks', 'claims', 'features')
_STOP = set('the a an is are to of in on for with and or how what does do this that it '
            'please explain return returns method function file py js java ts'.split())
_CJK_STOP = {'如何', '什麼', '為何', '是否', '哪些', '這個', '這些', '那個', '一下',
             '請問', '請說', '說明', '方法', '功能', '程式', '可以', '需要', '以及', '進行'}


def _terms(text):
    text = text.casefold()
    words = {word for word in re.findall(r'[a-z0-9_]+', text) if len(word) > 1 and word not in _STOP}
    for run in re.findall(r'[\u3400-\u9fff]+', text):
        words.update(run[i:i + size] for size in (2, 3) for i in range(len(run) - size + 1)
                     if run[i:i + size] not in _CJK_STOP)
    return words


def _size(value):
    return len(json.dumps(value, ensure_ascii=False))


def _bounded(reference, budget):
    """Keep whole fields/claims, with explicit incompleteness instead of cut prose."""
    result = {key: reference[key] for key in ('commit', 'node', 'name', 'type') if key in reference}
    partial = False
    for key in _FIELDS:
        value = reference.get(key)
        if value is None:
            continue
        if _size({**result, key: value, 'partial': True}) <= budget:
            result[key] = value
        elif isinstance(value, list):
            kept = []
            for item in value:
                if _size({**result, key: [*kept, item], 'partial': True}) <= budget:
                    kept.append(item)
                else:
                    partial = True
            if kept:
                result[key] = kept
        else:
            partial = True
    if partial:
        result['partial'] = True
    return result


def _source_hint(node):
    if node.get('implementation_changed'):
        return {'name': node['name'], 'type': node['type'], 'evidence': []}
    evidence = node.get('evidence') or ([{'path': node['path'], 'start': node['line'], 'end': node['end_line']}]
                                      if node.get('path') and node.get('line') else [])
    return {'name': node['name'], 'type': node['type'], 'evidence': evidence}


def question_knowledge(question, current, explanations, overview, context=None):
    """No model call, source read, inferred relation, or cache mutation occurs here."""
    revision = current['commit']
    if not revision or current.get('head', revision) != revision:
        return None
    policy = ExclusionPolicy(current.get('exclusions', []))
    catalog = {node['id']: node for node in current['nodes']}
    selected = catalog.get(context['id']) if context and context.get('commit') == revision else None
    base = explanations.get((revision, selected['id'])) if selected else overview
    if base and policy.evidence_excluded(base):
        base = {'commit': revision}
    elif not base or base.get('commit') != revision:
        base = {'commit': revision}
        if selected:
            base.update(summary=selected.get('description', ''), source_hints=[_source_hint(selected)])
    elif selected:
        base = {**base, 'source_hints': [_source_hint(selected)]}

    query = _terms(question)
    documents = []
    frequency = Counter()
    for node in current['nodes']:
        answer = explanations.get((revision, node['id']))
        if not answer or answer.get('commit') != revision or node == selected or policy.evidence_excluded(answer):
            continue
        title = _terms(' '.join(str(node.get(key, '')) for key in ('name', 'qualified', 'path')))
        prose = '\n'.join([node.get('description', ''), answer.get('summary', ''),
                           *(claim.get('text', '') for claim in answer.get('claims', []))])
        terms = title | _terms(prose)
        documents.append((node, answer, title, terms))
        frequency.update(terms)

    ranked = []
    for node, answer, title, terms in documents:
        matched = query & terms
        named = query & title
        # A single generic prose fragment is too weak to attach unrelated content.
        if not matched or len(matched) < 2 and not named:
            continue
        score = sum(math.log1p(len(documents) / frequency[term]) * (2 if term in title else 1)
                    for term in matched)
        exact_name = len(node['name']) >= 3 and node['name'].casefold() in question.casefold()
        if exact_name:
            score += 8
        # Long derived file explanations mention many unrelated functions. They
        # must not outrank a focused explanation merely by matching more words.
        score /= math.sqrt(1 + len(terms) / 300)
        if node['type'] in {'File', 'Module', 'Test'} and not exact_name:
            score *= 0.6
        if node['type'] == 'Feature':
            score *= 1.15
        ranked.append((score, node, answer))
    ranked.sort(key=lambda item: (-item[0], item[1]['id']))

    # Reserve space for targeted snippets rather than the full project overview.
    result = _bounded(base, (6000 if selected else 2000) if ranked else MAX_KNOWLEDGE_CHARS)
    related = []
    for score, node, answer in ranked[:MAX_RELATED_NODES]:
        if score < ranked[0][0] * 0.8:
            break
        reference = {'commit': revision, 'node': node['id'], 'name': node['name'], 'type': node['type'],
                     'source_hints': [_source_hint(node)], **{key: answer[key] for key in ('summary', 'claims', 'risks') if key in answer}}
        # A known location survives even when an unusually long summary cannot fit.
        snippet = _bounded(reference, 3500)
        if _size({**result, 'related_knowledge': [*related, snippet]}) <= MAX_KNOWLEDGE_CHARS:
            related.append(snippet)
    if related:
        result['related_knowledge'] = related
    return result
