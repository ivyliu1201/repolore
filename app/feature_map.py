"""Compare a published feature map with an indexed commit."""
from app.agent.disclosure import merge_sent
from app.graph import overlaps_evidence
from app.layers import matching_layers

# Reading copy can evolve without invalidating individual node explanations.
OVERVIEW_READING_VERSION = 4


def needs_reading_update(overview):
    version = (overview or {}).get('product_reading_version')
    return overview is not None and (type(version) is not int or version < OVERVIEW_READING_VERSION)


def evidence_sources(overview, snapshot):
    return _sources(overview['features'], snapshot)


def _sources(items, snapshot):
    files = snapshot['files'] if snapshot else {}
    return {span['path']: files[span['path']]['blob']
            for item in items for span in item['evidence'] if span['path'] in files}


def _entry_id(node):
    return node['type'], node['path'], node['qualified']


def _entry_ids(snapshot):
    return [list(_entry_id(node)) for node in snapshot.get('nodes', []) if node['type'] == 'API']


def _saved_layers(items, snapshot, previous=None):
    previous = previous or {}
    layers = matching_layers(snapshot, previous.get('layers'))
    symbols = matching_layers(snapshot, previous.get('symbol_labels'), symbols=True)
    for item in items:
        path = item['path']
        if path not in snapshot['files']:
            continue
        side = None if item['side'] == '無' else item['side']
        label = dict(layer=item['layer'], side=side, reason=item['reason'], blob=snapshot['files'][path]['blob'])
        if symbol := item.get('symbol'):
            symbols[f'{path}#{symbol}'] = label
        else:
            layers[path] = dict(label, commit=snapshot['commit'])
    return {'layers': layers, 'symbol_labels': symbols}


def with_map_metadata(overview, snapshot):
    """Use the map's original snapshot for a fresh answer or a legacy map, never the latest index."""
    result = dict(overview)
    result.setdefault('unread', [])
    if isinstance(result.get('layers'), list):
        result.update(_saved_layers(result['layers'], snapshot))
    sources = result.pop('sources', None)
    if sources is None:
        sources = evidence_sources(overview, snapshot)
    features = []
    for feature in overview['features']:
        item = dict(feature)
        item.setdefault('verified_commit', overview['commit'])
        if 'sources' not in item:
            paths = [span['path'] for span in item['evidence']]
            item['sources'] = {path: sources[path] for path in paths if path in sources}
        features.append(item)
    result['features'] = features
    result.setdefault('summary_commit', overview['commit'])
    result.setdefault('entries', _entry_ids(snapshot) if snapshot else [])
    if 'claim_sources' not in result:
        # Claims can cite files outside all features, e.g. a package manifest.
        result['claim_sources'] = (_sources(overview.get('claims', []), snapshot) if snapshot else sources)
    return result


def _unchanged(item, sources, files):
    return all(span['path'] in files and files[span['path']]['blob'] == sources.get(span['path'])
               for span in item['evidence'])


def changed_features(overview, snapshot):
    if not overview:
        return set()
    sources = overview.get('sources', {})
    files = snapshot['files'] if snapshot else {}
    return {feature['name'] for feature in overview['features']
            if not _unchanged(feature, feature.get('sources', sources), files)}


def new_entries(overview, snapshot):
    known = {tuple(entry) for entry in overview.get('entries', [])}
    changed = changed_features(overview, snapshot)
    retained = [feature for feature in overview['features'] if feature['name'] not in changed]
    entries = []
    for node in snapshot.get('nodes', []):
        if node['type'] != 'API':
            continue
        identity = _entry_id(node)
        if identity in known or any(overlaps_evidence(node, feature['evidence']) for feature in retained):
            continue
        known.add(identity)
        entries.append({key: node[key] for key in ('type', 'name', 'path', 'line')})
    return entries


def merge_update(overview, answer, affected, snapshot):
    """An omitted feature keeps the blobs from its last successful verification, even on retry."""
    revision = snapshot['commit']
    replacements = {item['name']: {**item, 'verified_commit': revision, 'sources': _sources([item], snapshot)}
                    for item in answer['features']}
    features = []
    for old in overview['features']:
        name = old['name']
        replacement = replacements.pop(name, None)
        if name not in affected:
            features.append({**old, 'sources': _sources([old], snapshot)})
        else:
            features.append(replacement if replacement is not None else old)
    features.extend(replacements.values())

    sources = overview.get('claim_sources', overview.get('sources', {}))
    claims = [claim for claim in overview['claims'] if _unchanged(claim, sources, snapshot['files'])]
    claims.extend(answer['claims'])
    labels = _saved_layers(answer.get('layers', []), snapshot, overview)
    return {**overview, **answer, 'commit': revision, 'features': features, 'entries': _entry_ids(snapshot),
            **labels, 'unread': overview.get('unread', []),
            'summary': overview['summary'], 'summary_commit': overview.get('summary_commit', overview['commit']),
            'risks': overview['risks'], 'claims': claims, 'claim_sources': _sources(claims, snapshot)}


def merge_continuation(overview, answer, snapshot):
    features = {item['name']: item for item in overview['features']}
    for item in answer['features']:
        name = item['name']
        previous = features.get(name, {})
        spans = previous.get('evidence', []) + item['evidence']
        evidence = {(span['path'], span['start'], span['end']): span for span in spans}
        merged = {**previous, **item, 'evidence': list(evidence.values()), 'verified_commit': snapshot['commit']}
        if previous.get('entry') and not item.get('entry'):
            merged['entry'] = previous['entry']
        merged['sources'] = _sources([merged], snapshot)
        features[name] = merged
    labels = _saved_layers(answer.get('layers', []), snapshot, overview)
    return {**overview, 'features': list(features.values()), **labels,
            'risks': answer['risks'], 'unread': answer['unread'],
            'sent': merge_sent(overview['sent'], answer['sent']),
            'model': answer.get('model'), 'reasoning_effort': answer.get('reasoning_effort')}


def map_status(overview, snapshot):
    if not overview:
        return 'missing'
    if not snapshot or overview['commit'] != snapshot['commit'] or needs_reading_update(overview):
        return 'outdated'
    if changed_features(overview, snapshot) or new_entries(overview, snapshot):
        return 'outdated'
    return 'current'
