"""Commit-scoped explanation cache: validation, fingerprints and atomic publication."""
import hashlib
import json
from collections.abc import Mapping
from copy import deepcopy
from pathlib import Path

from app.agent.explanations import (EXPLANATION_VERSION, PRODUCT_READING_VERSION, node_prompt,
                                    reread_evidence, source_ranges, validate_explanations)
from app.agent.prompt_loader import load_prompt
from app.agent.schema import ANSWER_SCHEMA
from app.agent.session import answer_result
from app.indexer import PARSER_VERSION


class _CacheField(Mapping):
    """Expose one field by (commit, node) without keeping a second index."""

    def __init__(self, records, field):
        self.records = records
        self.field = field

    def __getitem__(self, key):
        return self.records[key][self.field]

    def __iter__(self):
        return iter(self.records)

    def __len__(self):
        return len(self.records)

    def __setitem__(self, key, value):
        if key not in self.records:
            self.records[key] = _record({'answer': None, 'model': None})
        self.records[key][self.field] = value


def _record(item):
    return {'answer': item['answer'], 'model': item['model'],
            'reasoning_effort': item.get('reasoning_effort'), 'metadata': item.get('metadata')}


class ExplanationCache:
    def __init__(self, path, timings):
        self.timings = timings
        self.explanations_path = Path(path)
        # JSON escapes embedded newlines; avoid scanning the large cache for
        # universal-newline conversion while keeping strict UTF-8 decoding.
        saved_explanations = json.loads(self.explanations_path.read_bytes().decode('utf-8')) if self.explanations_path.exists() else []
        self.records = {(item['commit'], item['node']): _record(item) for item in saved_explanations}
        self.explanations = _CacheField(self.records, 'answer')

    def needs_style_refresh(self, revision, node):
        key = (revision, node['id'])
        metadata = self.records.get(key, {}).get('metadata') or {}
        return (node['type'] == 'Feature' and key in self.records
                and metadata.get('product_reading_version', 0) < PRODUCT_READING_VERSION)

    def pending_nodes(self, revision, nodes):
        return [node for node in nodes if (revision, node['id']) not in self.records
                or self.needs_style_refresh(revision, node)]

    def cache_metadata(self, source, node, answer, context_paths=()):
        paths = {item['path'] for claim in answer['claims'] for item in claim['evidence']}
        if not node.get('implementation_changed'):
            paths.update(item['path'] for item in source_ranges(node, source.snapshot))
        paths.update(context_paths)
        # Include file-level imports/calls and their transitive dependency
        # component. A changed caller/callee must invalidate even if the cited
        # method's own blob is unchanged.
        catalog = {n['id']: n for n in source.snapshot['nodes']}
        while True:
            related = [edge for edge in source.snapshot['edges'] if edge['type'] != 'IMPLEMENTS'
                       and any(catalog.get(edge[key], {}).get('path') in paths for key in ('source', 'target'))]
            before = set(paths)
            paths.update(catalog[edge[key]]['path'] for edge in related for key in ('source', 'target') if edge[key] in catalog)
            if paths == before:
                break
        reading = {'product_reading_version': PRODUCT_READING_VERSION} if node['type'] == 'Feature' else {}
        return {**reading, 'analysis': EXPLANATION_VERSION, 'parser': PARSER_VERSION,
                'prompt': hashlib.sha256((load_prompt('system') + '\n' + load_prompt('explain-node')).encode()).hexdigest(),
                'node': {key: value for key, value in node.items() if key != 'commit'},
                'sources': {path: source.snapshot['files'][path]['blob'] for path in sorted(paths)},
                'relations': [{key: value for key, value in edge.items() if key != 'commit'} for edge in related]}

    def save(self, revision, answers, source=None, *, model=None, reasoning_effort=None, provenance='model', analysis_paths=()):
        additions = [{'commit': revision, **item, 'model': item.get('model', model),
                      'reasoning_effort': item.get('reasoning_effort', reasoning_effort)} for item in answers]
        if source:
            catalog = {node['id']: node for node in source.snapshot['nodes']}
            for item in additions:
                item['metadata'] = item.get('metadata') or self.cache_metadata(source, catalog[item['node']], item['answer'],
                                                       analysis_paths
                                                       if provenance == 'model' else ())
                item['metadata']['provenance'] = provenance
                if provenance in {'rules', 'derived'}:
                    item['model'] = None
                    item['reasoning_effort'] = None
        pending = self.explanations_path.with_suffix('.pending.json')
        replaced = {(item['commit'], item['node']) for item in additions}
        saved = [{'commit': commit, 'node': node, **record}
                 for (commit, node), record in self.records.items() if (commit, node) not in replaced]
        with self.timings.measure('save', commit=revision, nodes=len(additions)):
            pending.write_text(json.dumps(saved + additions, ensure_ascii=False), encoding='utf-8')
            pending.replace(self.explanations_path)
        for item in additions:
            self.records[(revision, item['node'])] = _record(item)

    def cached_answers(self, revision):
        return [{'node': node, 'answer': record['answer'], 'model': record['model'],
                 'reasoning_effort': record['reasoning_effort'],
                 **({'generated_commit': record['metadata']['generated_commit']}
                    if 'generated_commit' in (record['metadata'] or {}) else {}),
                 'provenance': (record['metadata'] or {}).get('provenance', 'model')}
                for (commit, node), record in self.records.items() if commit == revision]

    def revalidated_answers(self, source):
        reused = []
        for node in source.snapshot['nodes']:
            if (source.revision, node['id']) in self.records:
                continue
            # Feature grouping is an overview decision. Never infer unchanged
            # semantics from an unchanged display name alone.
            if node['type'] in {'Feature', 'Module'}:
                continue
            for (commit, node_id), record in self.records.items():
                metadata = record.get('metadata')
                if node_id != node['id'] or not metadata or commit == source.revision:
                    continue
                try:
                    previous = record['answer']
                    if source.policy.evidence_excluded(previous):
                        continue
                    expected = self.cache_metadata(source, node, previous, metadata['sources'])
                    if any(metadata.get(key) != value for key, value in expected.items()):
                        continue
                    # Local revalidation has no model turn or outstanding budget.
                    answer = {key: deepcopy(previous[key]) for key in ANSWER_SCHEMA['properties'] if key != 'unread'}
                    answer['unread'] = []
                    answer['commit'] = source.revision
                    for claim in answer['claims']:
                        reread_evidence(source, claim['evidence'])
                    checked = validate_explanations({'answers': [{'node': node_id, 'answer': answer}]}, [node], source)
                    if checked['errors']:
                        continue
                    result = answer_result(checked['answers'][0]['answer'], node_prompt(node), source.snapshot)
                    expected['generated_commit'] = metadata.get('generated_commit', commit)
                    reused.append({'node': node_id, 'answer': result, 'model': record['model'],
                                   'reasoning_effort': record['reasoning_effort'], 'metadata': expected})
                    break
                except (ValueError, KeyError):
                    continue
        return reused
