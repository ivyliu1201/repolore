"""Publish the project's commit-scoped index and overview, including rollback on failure."""
from functools import partial
import json

from app.agent.prompt_loader import load_prompt
from app.graph import add_features
from app.indexer import PARSER_VERSION, index_repository, status_summary
from app.storage import Storage


# Overview copy can evolve without invalidating individual node explanations.
OVERVIEW_READING_VERSION = 4


def needs_reading_update(overview):
    version = (overview or {}).get('product_reading_version')
    return overview is not None and (type(version) is not int or version < OVERVIEW_READING_VERSION)


def preserve_feature_catalog(answer, snapshot, original):
    """Only descriptions may change during a same-commit reading upgrade."""
    rewritten = answer['features']
    if [item['name'] for item in rewritten] != [item['name'] for item in original]:
        raise ValueError('新版說明的功能清單與原專案不同，已保留原版。')
    for new, old in zip(rewritten, original):
        if not new['description'].strip() or any(not any(
                source['path'] == citation['path'] and source['start'] <= citation['start']
                and citation['end'] <= source['end'] for source in old['evidence'])
                for citation in new['evidence']):
            raise ValueError('新版功能說明超出原有來源範圍，已保留原版。')
        new['evidence'] = old['evidence']
    def projected_ids(features):
        projection = dict(snapshot)
        add_features(projection, features)
        return [node['id'] for node in projection['nodes'] if node['type'] == 'Feature']

    # A parser upgrade can replace the structural snapshot before this turn.
    # Compare both sets of descriptions against that same structure.
    if projected_ids(rewritten) != projected_ids(original):
        raise ValueError('新版說明未保留原有功能節點，已保留原版。')


class ProjectCatalog:
    def __init__(self, repository, database):
        self.repository = repository
        self.database = database
        self.overview_path = self.database.with_suffix('.overview.json')
        self.overview = json.loads(self.overview_path.read_text(encoding='utf-8')) if self.overview_path.exists() else None

    def reconcile(self):
        """Repair catalogs saved by earlier versions without running the model."""
        if not self.overview:
            return
        with Storage(self.database) as store:
            saved = store.snapshot(str(self.repository.root), self.overview['commit'])
            if not saved:
                return
            previous_catalog = (saved['nodes'], saved['edges'])
            add_features(saved, self.overview['features'])
            if previous_catalog != (saved['nodes'], saved['edges']) or saved['semantic_state'] != 'complete':
                # Older versions let a failed question overwrite a successful overview.
                saved['semantic_state'] = 'complete'
                store.save(saved, select=False)

    def state(self):
        head = self.repository.head()
        with Storage(self.database) as store:
            snapshot = store.snapshot(str(self.repository.root))
            confirmed = store.sending_confirmed(str(self.repository.root))
        if snapshot is None:
            return {'commit': None, 'head': head, 'needs_index': True, 'coverage': None, 'nodes': [], 'edges': [], 'files': [],
                    'overview': None, 'sending_confirmed': confirmed}
        overview = self.overview if self.overview and self.overview['commit'] == snapshot['commit'] else None
        return {'commit': snapshot['commit'], 'head': head, 'sending_confirmed': confirmed,
                'needs_index': (snapshot['commit'] != head or snapshot.get('parser_version') != PARSER_VERSION
                                or overview is None or needs_reading_update(overview)),
                'coverage': status_summary(snapshot),
                'nodes': snapshot['nodes'], 'edges': snapshot['edges'],
                'files': [{'path': path, 'language': data['language'], 'line_count': data['line_count']} for path, data in snapshot['files'].items()],
                'overview': overview}

    def refresh(self, current, session, *, refresh_overview=False, retry_parser=False, model=None, reasoning_effort=None):
        """Return whether the caller should reread the project after indexing."""
        if not current['needs_index'] and not refresh_overview and not retry_parser:
            return False
        revision = current['head']
        with Storage(self.database) as store:
            previous = store.snapshot(str(self.repository.root))
            cached = store.snapshot(str(self.repository.root), revision)
        try:
            if not cached or cached.get('parser_version') != PARSER_VERSION or retry_parser:
                with session.timings.measure('index', commit=revision):
                    index_repository(self.repository.root, self.database, revision, retry=retry_parser is True)
            elif previous is None or previous['commit'] != revision:
                with Storage(self.database) as store:
                    store.select_snapshot(str(self.repository.root), revision)
            upgrade = self.overview and self.overview['commit'] == revision and needs_reading_update(self.overview)
            if refresh_overview or not self.overview or self.overview['commit'] != revision or upgrade:
                if not current['sending_confirmed']:
                    return True
                prompt = load_prompt('overview-web')
                check = None
                if upgrade:
                    original = self.overview['features']
                    reference = {key: self.overview[key] for key in ('commit', 'summary', 'claims', 'risks') if key in self.overview}
                    prompt += '\n' + json.dumps({'existing_features': original, 'existing_overview': reference}, ensure_ascii=False)
                    check = partial(preserve_feature_catalog, original=original)
                answer = session.ask('overview', prompt, revision=revision, check_overview=check,
                                     model=model, reasoning_effort=reasoning_effort)
                answer.update(model=session.model, reasoning_effort=session.reasoning_effort,
                              product_reading_version=OVERVIEW_READING_VERSION)
                pending = self.overview_path.with_suffix('.pending.json')
                pending.write_text(json.dumps(answer, ensure_ascii=False), encoding='utf-8')
                pending.replace(self.overview_path)
                self.overview = answer
            else:
                with Storage(self.database) as store:
                    snapshot = store.snapshot(str(self.repository.root), revision)
                    add_features(snapshot, self.overview['features'])
                    snapshot['semantic_state'] = 'complete'
                    store.save(snapshot, select=False)
        except Exception:
            if previous and (previous['commit'] != revision or current['overview']):
                with Storage(self.database) as store:
                    store.save(previous)
            raise
        return True
