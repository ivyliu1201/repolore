"""Publish the project's commit-scoped index and overview, including rollback on failure."""
from functools import partial
import json

from app.agent.prompt_loader import load_prompt
from app.agent.session import SendingNotConfirmed
from app.feature_map import OVERVIEW_READING_VERSION, changed_features, evidence_sources, map_status, needs_reading_update
from app.graph import add_features
from app.indexer import index_repository, snapshot_current, status_summary
from app.source_policy import ExclusionPolicy
from app.storage import Storage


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
        if self.overview and 'sources' not in self.overview:
            with Storage(self.database) as store:
                original = store.snapshot(str(self.repository.root), self.overview['commit'])
            self.overview['sources'] = evidence_sources(self.overview, original) if original else {}

    def reconcile(self):
        """Project the published map onto the selected snapshot without running the model."""
        if not self.overview:
            return
        with Storage(self.database) as store:
            root = str(self.repository.root)
            saved = store.snapshot(root)
            policy = ExclusionPolicy(store.exclusions(root))
            if not policy.matches_snapshot(saved):
                return
            previous_catalog = (saved['nodes'], saved['edges'])
            same_commit = self.overview['commit'] == saved['commit']
            features = [feature for feature in self.overview['features'] if not policy.evidence_excluded(feature)]
            add_features(saved, features, changed=() if same_commit else changed_features(self.overview, saved),
                         evidence_commit=self.overview['commit'])
            repair = same_commit and saved['semantic_state'] != 'complete'
            if repair:
                # Older versions let a failed question overwrite a successful overview.
                saved['semantic_state'] = 'complete'
            if repair or previous_catalog != (saved['nodes'], saved['edges']):
                store.save(saved, select=False)

    def update_exclusions(self, patterns):
        ExclusionPolicy(patterns)  # Validate before committing any change.
        root = str(self.repository.root)
        with Storage(self.database) as store:
            store.save_exclusions(root, patterns)
            latest = store.latest_revision(root)
            revisions = store.snapshot_revisions(root)
        failure = None
        for revision in revisions:
            try:
                index_repository(self.repository.root, self.database, revision, select=revision == latest)
            except Exception as error:
                # The old fingerprint blocks reads. Still filter the other commits.
                if failure is None:
                    failure = error
        self.reconcile()
        if failure is not None:
            raise failure
        return self.state()

    def state(self):
        head = self.repository.head()
        root = str(self.repository.root)
        with Storage(self.database) as store:
            snapshot = store.snapshot(root)
            confirmed = store.sending_confirmed(root)
            patterns = store.exclusions(root)
        policy = ExclusionPolicy(patterns)
        revision = snapshot['commit'] if snapshot else None
        overview = policy.mark_evidence(self.overview) if self.overview else None
        feature_map = {'status': map_status(overview, snapshot), 'commit': overview and overview['commit'],
                       'changed_features': sorted(changed_features(overview, snapshot))}
        state = {'commit': revision, 'head': head, 'sending_confirmed': confirmed, 'exclusions': patterns,
                 'overview': overview, 'map': feature_map,
                 'needs_index': revision != head or not snapshot_current(snapshot, policy)}
        if not policy.matches_snapshot(snapshot):
            return {**state, 'coverage': None, 'nodes': [], 'edges': [], 'files': []}
        return {**state, 'coverage': status_summary(snapshot),
                'nodes': snapshot['nodes'], 'edges': snapshot['edges'],
                'files': [{'path': path, 'language': data['language'], 'line_count': data['line_count']}
                          for path, data in snapshot['files'].items()]}

    def refresh(self, current, timings, *, retry_parser=False):
        if not current['needs_index'] and not retry_parser:
            return current
        revision = current['head']
        with Storage(self.database) as store:
            previous = store.snapshot(str(self.repository.root))
        try:
            with timings.measure('index', commit=revision):
                # The indexer selects a cached snapshot when its parser and exclusions match.
                index_repository(self.repository.root, self.database, revision, retry=retry_parser is True)
            self.reconcile()
        except Exception:
            if previous:
                with Storage(self.database) as store:
                    store.save(previous)
            raise
        return self.state()

    def build_map(self, current, general_session, *, rebuild=False, model=None, reasoning_effort=None):
        if not current['sending_confirmed']:
            raise SendingNotConfirmed()
        if not rebuild and current['map']['status'] == 'current':
            return current
        revision = current['commit']
        prompt, check = self._map_request(revision, rebuild, ExclusionPolicy(current['exclusions']))
        with Storage(self.database) as store:
            snapshot = store.snapshot(str(self.repository.root), revision)
        try:
            with general_session() as session:
                answer = session.ask('overview', prompt, revision=revision, check_overview=check,
                                     model=model, reasoning_effort=reasoning_effort)
                answer.update(model=session.model, reasoning_effort=session.reasoning_effort,
                              product_reading_version=OVERVIEW_READING_VERSION,
                              sources=evidence_sources(answer, snapshot))
            pending = self.overview_path.with_suffix('.pending.json')
            pending.write_text(json.dumps(answer, ensure_ascii=False), encoding='utf-8')
            pending.replace(self.overview_path)
            self.overview = answer
        except Exception:
            # AgentSession writes the graph before the overview file is published.
            if not self.overview:
                snapshot['semantic_state'] = 'failed'
            with Storage(self.database) as store:
                store.save(snapshot, select=False)
            raise
        return self.state()

    def _map_request(self, revision, rebuild, policy):
        prompt = load_prompt('overview-web')
        if (rebuild or not self.overview or self.overview['commit'] != revision
                or not needs_reading_update(self.overview) or policy.evidence_excluded(self.overview)):
            return prompt, None
        original = self.overview['features']
        reference = {key: self.overview[key] for key in ('commit', 'summary', 'claims', 'risks') if key in self.overview}
        prompt += '\n' + json.dumps({'existing_features': original, 'existing_overview': reference}, ensure_ascii=False)
        return prompt, partial(preserve_feature_catalog, original=original)
