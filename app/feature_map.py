"""Compare a published feature map with an indexed commit."""

# Reading copy can evolve without invalidating individual node explanations.
OVERVIEW_READING_VERSION = 4


def needs_reading_update(overview):
    version = (overview or {}).get('product_reading_version')
    return overview is not None and (type(version) is not int or version < OVERVIEW_READING_VERSION)


def evidence_sources(overview, snapshot):
    files = snapshot['files']
    return {item['path']: files[item['path']]['blob']
            for feature in overview['features'] for item in feature['evidence'] if item['path'] in files}


def changed_features(overview, snapshot):
    if not overview:
        return set()
    sources = overview.get('sources', {})
    files = snapshot['files'] if snapshot else {}
    return {feature['name'] for feature in overview['features']
            if any(item['path'] not in files or files[item['path']]['blob'] != sources.get(item['path'])
                   for item in feature['evidence'])}


def map_status(overview, snapshot):
    if not overview:
        return 'missing'
    if not snapshot or overview['commit'] != snapshot['commit'] or needs_reading_update(overview):
        return 'outdated'
    return 'current'
