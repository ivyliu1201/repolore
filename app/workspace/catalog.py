"""Publish the project's commit-scoped index and overview, including rollback on failure."""
import json

from app.agent.prompt_loader import load_prompt
from app.graph import add_features
from app.indexer import PARSER_VERSION, index_repository, status_summary
from app.storage import Storage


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
        if snapshot is None:
            return {'commit': None, 'head': head, 'needs_index': True, 'coverage': None, 'nodes': [], 'edges': [], 'files': [],
                    'overview': None}
        overview = self.overview if self.overview and self.overview['commit'] == snapshot['commit'] else None
        return {'commit': snapshot['commit'], 'head': head,
                'needs_index': snapshot['commit'] != head or snapshot.get('parser_version') != PARSER_VERSION or overview is None,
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
            else:
                with Storage(self.database) as store:
                    store.save(cached)
            if refresh_overview or not self.overview or self.overview['commit'] != revision:
                answer = session.ask('overview', load_prompt('overview-web'), revision=revision,
                                     model=model, reasoning_effort=reasoning_effort)
                answer.update(model=session.model, reasoning_effort=session.reasoning_effort)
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
