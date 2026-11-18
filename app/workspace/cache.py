"""Commit-scoped explanation cache: validation, fingerprints and atomic publication."""
import hashlib
import json
from copy import deepcopy
from pathlib import Path

from app.agent.explanations import PREPARATION_VERSION, PRODUCT_READING_VERSION, source_ranges, validate_explanations, node_prompt
from app.agent.prompt_loader import load_prompt
from app.agent.schema import ANSWER_SCHEMA
from app.agent.session import answer_result
from app.indexer import PARSER_VERSION


class ExplanationCache:
    def __init__(self, path, timings):
        self.timings = timings
        self.explanations_path = Path(path)
        # JSON escapes embedded newlines; avoid scanning the large cache for
        # universal-newline conversion while keeping strict UTF-8 decoding.
        saved_explanations = json.loads(self.explanations_path.read_bytes().decode('utf-8')) if self.explanations_path.exists() else []
        self.explanations = {(item['commit'], item['node']): item['answer'] for item in saved_explanations}
        self.explanation_models = {(item['commit'], item['node']): item['model'] for item in saved_explanations}
        self.explanation_efforts = {(item['commit'], item['node']): item.get('reasoning_effort') for item in saved_explanations}
        self.explanation_metadata = {(item['commit'], item['node']): item.get('metadata') for item in saved_explanations}

    def needs_style_refresh(self, revision, node):
        key = (revision, node['id'])
        metadata = self.explanation_metadata.get(key) or {}
        return (node['type'] == 'Feature' and key in self.explanations
                and metadata.get('product_reading_version', 0) < PRODUCT_READING_VERSION)

    def pending_nodes(self, revision, nodes):
        return [node for node in nodes if (revision, node['id']) not in self.explanations
                or self.needs_style_refresh(revision, node)]

    def cache_metadata(self, source, node, answer, context_paths=()):
        paths = {item['path'] for claim in answer['claims'] for item in claim['evidence']}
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
        return {**reading, 'analysis': PREPARATION_VERSION, 'parser': PARSER_VERSION,
                'prompt': hashlib.sha256((load_prompt('system') + '\n' + load_prompt('prepare')).encode()).hexdigest(),
                'node': {key: value for key, value in node.items() if key != 'commit'},
                'sources': {path: source.snapshot['files'][path]['blob'] for path in sorted(paths)},
                'relations': [{key: value for key, value in edge.items() if key != 'commit'} for edge in related]}

    def save(self, revision, answers, source=None, *, model=None, reasoning_effort=None, provenance='model', analysis_paths=()):
        saved = [{'commit': commit, 'node': node, 'answer': value, 'model': self.explanation_models[(commit, node)],
                  'reasoning_effort': self.explanation_efforts[(commit, node)], 'metadata': self.explanation_metadata.get((commit, node))}
                 for (commit, node), value in self.explanations.items()]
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
        with self.timings.measure('save', commit=revision, nodes=len(additions)):
            pending.write_text(json.dumps([item for item in saved if (item['commit'], item['node']) not in replaced] + additions, ensure_ascii=False), encoding='utf-8')
            pending.replace(self.explanations_path)
        for item in additions:
            key = (revision, item['node'])
            self.explanations[key] = item['answer']
            self.explanation_models[key] = item['model']
            self.explanation_efforts[key] = item['reasoning_effort']
            self.explanation_metadata[key] = item.get('metadata')

    def cached_answers(self, revision):
        return [{'node': node, 'answer': answer, 'model': self.explanation_models[(commit, node)],
                 'reasoning_effort': self.explanation_efforts[(commit, node)],
                 'provenance': (self.explanation_metadata.get((commit, node)) or {}).get('provenance', 'model')}
                for (commit, node), answer in self.explanations.items() if commit == revision]

    def revalidated_answers(self, source):
        reused = []
        for node in source.snapshot['nodes']:
            if (source.revision, node['id']) in self.explanations:
                continue
            # Feature grouping is an overview decision. Never infer unchanged
            # semantics from an unchanged display name alone.
            if node['type'] in {'Feature', 'Module'}:
                continue
            for (commit, node_id), previous in list(self.explanations.items()):
                metadata = self.explanation_metadata.get((commit, node_id))
                if node_id != node['id'] or not metadata or commit == source.revision:
                    continue
                try:
                    expected = self.cache_metadata(source, node, previous, metadata['sources'])
                    if any(metadata.get(key) != value for key, value in expected.items()):
                        continue
                    answer = {key: deepcopy(previous[key]) for key in ANSWER_SCHEMA['properties']}
                    answer['commit'] = source.revision
                    for claim in answer['claims']:
                        for span in claim['evidence']:
                            start = span['start']
                            while start <= span['end']:
                                part = source.read_source(span['path'], start, span['end'])
                                start = part['end'] + 1
                    checked = validate_explanations({'answers': [{'node': node_id, 'answer': answer}]}, [node], source)
                    if checked['errors']:
                        continue
                    result = answer_result(checked['answers'][0]['answer'], node_prompt(node), source.snapshot)
                    reused.append({'node': node_id, 'answer': result, 'model': self.explanation_models[(commit, node_id)],
                                   'reasoning_effort': self.explanation_efforts[(commit, node_id)], 'metadata': expected})
                    break
                except (ValueError, KeyError):
                    continue
        return reused

