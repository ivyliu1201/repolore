"""Publish the project's commit-scoped index and overview, including rollback on failure."""
from functools import partial
import json

from app.agent.disclosure import sent_items
from app.agent.progress import QuestionProgress
from app.agent.prompt_loader import load_prompt
from app.agent.session import ModelStopped, SendingNotConfirmed, answer_result
from app.feature_map import (OVERVIEW_READING_VERSION, changed_features, map_status, merge_continuation, merge_update,
                             new_entries, with_map_metadata)
from app.graph import add_features
from app.indexer import index_repository, snapshot_current, status_summary
from app.layers import entry_paths, local_layers, reading_hints, reading_outline, reading_sides, resolve_layers, symbol_layers
from app.source_policy import ExclusionPolicy
from app.settings import resolve_auto_rounds, resolve_send_limit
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
        self.last_parsed_files = 0
        self.overview_path = self.database.with_suffix('.overview.json')
        self.overview = json.loads(self.overview_path.read_text(encoding='utf-8')) if self.overview_path.exists() else None
        if self.overview:
            original = None
            if ('entries' not in self.overview or 'claim_sources' not in self.overview
                    or any('sources' not in feature for feature in self.overview['features'])):
                with Storage(self.database) as store:
                    original = store.snapshot(str(self.repository.root), self.overview['commit'])
            self.overview = with_map_metadata(self.overview, original)

    @staticmethod
    def _project(overview, snapshot, policy):
        features = [feature for feature in overview['features'] if not policy.evidence_excluded(feature)]
        add_features(snapshot, features, changed=changed_features(overview, snapshot),
                     evidence_commit=overview['commit'])
        if overview['commit'] == snapshot['commit']:
            # Older versions let a failed question overwrite a successful overview.
            snapshot['semantic_state'] = 'complete'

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
            previous = (saved['nodes'], saved['edges'], saved['semantic_state'])
            self._project(self.overview, saved, policy)
            if previous != (saved['nodes'], saved['edges'], saved['semantic_state']):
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
            confirmed_at = store.sending_confirmed_at(root)
            patterns = store.exclusions(root)
        policy = ExclusionPolicy(patterns)
        revision = snapshot['commit'] if snapshot else None
        overview = policy.mark_evidence(self.overview) if self.overview else None
        feature_map = {'status': map_status(overview, snapshot), 'commit': overview and overview['commit'],
                       'changed_features': sorted(changed_features(overview, snapshot))}
        state = {'commit': revision, 'head': head, 'sending_confirmed': confirmed_at is not None,
                 'sending_confirmed_at': confirmed_at, 'request_source_chars': resolve_send_limit(),
                 'map_source_chars': resolve_send_limit(mode='overview'), 'auto_rounds': resolve_auto_rounds(),
                 'exclusions': patterns,
                 'overview': overview, 'map': feature_map,
                 'needs_index': revision != head or not snapshot_current(snapshot, policy)}
        if not policy.matches_snapshot(snapshot):
            return {**state, 'coverage': None, 'nodes': [], 'edges': [], 'files': [], 'layers': {}, 'symbol_layers': {}}
        saved = (overview or {}).get('layers', {})
        symbols = (overview or {}).get('symbol_labels', {})
        layers = resolve_layers(snapshot, saved)
        # Feature evidence decides "implementation changed"; claims and layer labels add the rest.
        sources = dict((overview or {}).get('claim_sources', {}))
        for feature in (overview or {}).get('features', []):
            sources.update(feature.get('sources', {}))
        changed = {path for path, blob in sources.items()
                   if path in snapshot['files'] and snapshot['files'][path]['blob'] != blob}
        for key, item in symbols.items():
            path = key.rsplit('#', 1)[0]
            if path in snapshot['files'] and item.get('blob') != snapshot['files'][path]['blob']:
                changed.add(path)
        changed.update(path for path, item in saved.items()
                       if path in snapshot['files'] and item.get('blob') != snapshot['files'][path]['blob'])
        return {**state, 'coverage': status_summary(snapshot),
                'entry_paths': entry_paths(local_layers(snapshot)),
                'layers': layers, 'symbol_layers': symbol_layers(snapshot, layers, symbols),
                'nodes': snapshot['nodes'], 'edges': snapshot['edges'],
                'files': [{'path': path, 'language': data['language'], 'line_count': data['line_count'],
                           'implementation_changed': path in changed}
                          for path, data in snapshot['files'].items()]}

    def refresh(self, current, timings, *, retry_parser=False):
        # Snapshot coverage records the original parse, even when this refresh reuses it.
        self.last_parsed_files = 0
        if not current['needs_index'] and not retry_parser:
            return current
        revision = current['head']
        with Storage(self.database) as store:
            previous = store.snapshot(str(self.repository.root))
        try:
            with timings.measure('index', commit=revision):
                # The indexer selects a cached snapshot when its parser and exclusions match.
                indexed = index_repository(self.repository.root, self.database, revision, retry=retry_parser is True)
            self.reconcile()
            self.last_parsed_files = indexed['parsed_files']
        except Exception:
            if previous:
                with Storage(self.database) as store:
                    store.save(previous)
            raise
        return self.state()

    @staticmethod
    def check_read_paths(previous, current, carried=()):
        policy = ExclusionPolicy(current['exclusions'])
        files = {item['path'] for item in current['files']}
        paths = {item['path'] for item in previous['sent']['items'] if item['kind'] == 'read'}
        paths.update(item['path'] for item in carried)
        if isinstance(previous.get('layers'), dict):
            paths.update(previous['layers'])
        paths.update(key.rsplit('#', 1)[0] for key in previous.get('symbol_labels', {}))
        if policy.evidence_excluded(previous) or any(path not in files or policy.path_category(path) for path in paths):
            raise ValueError('先前讀取的來源已排除或不在目前版本')

    @staticmethod
    def _missing_entries(overview, current):
        # Match the map's feature counts, including files classified only by symbol.
        layers = current['layers']
        classified = {path for path, label in layers.items() if label['layer']}
        classified.update(node['path'] for node in current['nodes'] if node['id'] in current['symbol_layers'])
        covered = {layers[span['path']]['side'] for feature in overview['features']
                   for span in feature['evidence'] if span['path'] in classified}
        missing = [paths for side, paths in current.get('entry_paths', {}).items() if paths and side not in covered]
        # Give each missing side a slot before filling the 20-target budget.
        return [paths[0] for paths in missing] + [path for paths in missing for path in paths[1:]]

    def _continuation_prompt(self, current, snapshot):
        overview = self.overview
        sent = (overview or {}).get('sent', {})
        if not sent:
            raise ValueError('功能地圖未達送出上限')
        if not snapshot or overview['commit'] != current['commit'] or current['commit'] != current['head']:
            raise ValueError('專案版本已變更，請更新功能地圖')
        priority = self._missing_entries(overview, current)
        if not (priority or sent.get('incomplete_round') or sent.get('limit_reached') is True):
            raise ValueError('功能地圖未達送出上限')
        self.check_read_paths(overview, current)
        prompt = self._supplement(overview, snapshot, priority=priority)
        if not prompt:
            raise ValueError('沒有可補讀的來源')
        return prompt

    @staticmethod
    def _supplement(overview, snapshot, *, local=None, priority=()):
        hints = reading_hints(snapshot)
        covered = set(overview.get('layers', {}))
        covered.update(key.rsplit('#', 1)[0] for key in overview.get('symbol_labels', {}))
        features = []
        for feature in overview['features']:
            paths = list(dict.fromkeys(span['path'] for span in feature['evidence']))
            covered.update(paths)
            features.append(dict(name=feature['name'], description=feature['description'], evidence_paths=paths))
        targets = list(priority)
        targets.extend(item['path'] for item in overview['unread'] if item['path'] in snapshot['files'])
        targets.extend(path for paths in hints.values() for path in paths if path not in covered)
        if local is not None:
            seen = {local[item['path']]['side'] for item in overview['sent']['items']
                    if item['kind'] == 'read' and local[item['path']]['layer']}
            missing = [paths for side, paths in hints.items() if side not in seen and paths]
            if not missing and not overview['sent']['limit_reached']:
                return None
            # Reserve space for a missed side even if the other side fills the target list.
            for paths in missing:
                if not set(paths).intersection(targets[:20]):
                    targets.insert(0, paths[0])
        if not targets:
            return None
        data = dict(features=features, risks=overview['risks'], targets=list(dict.fromkeys(targets))[:20],
                    reading_outline=reading_outline(snapshot))
        return load_prompt('map-continue', data=json.dumps(data, ensure_ascii=False))

    def _read_map(self, session, prompt, current, snapshot, *, existing, incremental, check, model, effort, reserve):
        local = local_layers(snapshot)
        reserve_sides = reading_sides(local) if reserve else None
        sides = {side: [path for path, item in local.items() if item['side'] == side and item['layer']]
                 for side in ('後端', '前端')}
        progress = QuestionProgress(self.database, None, None, sides=sides)

        def read_round(instruction):
            result = session.ask('overview', instruction, revision=snapshot['commit'], check_overview=check,
                                 model=model, reasoning_effort=effort, progress=progress, defer_map=True, sides=reserve_sides)
            return {**result, 'model': session.model, 'reasoning_effort': session.reasoning_effort}

        answer = read_round(prompt)
        if incremental:
            return answer
        if check is not None:
            answer['layers'] = existing.get('layers', {})
            answer['symbol_labels'] = existing.get('symbol_labels', {})
        answer = with_map_metadata(answer, snapshot)
        answer['product_reading_version'] = OVERVIEW_READING_VERSION
        if existing:
            return answer
        for number in range(2, current['auto_rounds'] + 1):
            supplement = self._supplement(answer, snapshot, local=local)
            if not supplement:
                break
            try:
                answer = merge_continuation(answer, read_round(supplement), snapshot)
            except Exception:
                answer['sent']['incomplete_round'] = number
                break
        return answer

    def build_map(self, current, general_session, *, rebuild=False, continue_=False, model=None, reasoning_effort=None):
        if continue_ and rebuild:
            raise ValueError('補讀與重新建立不能同時執行')
        if not current['sending_confirmed']:
            raise SendingNotConfirmed()
        if not continue_ and not rebuild and current['map']['status'] == 'current':
            return current
        revision = current['commit']
        with Storage(self.database) as store:
            snapshot = store.snapshot(str(self.repository.root), revision)
        policy = ExclusionPolicy(current['exclusions'])
        affected = set(current['map']['changed_features'])
        existing = None if rebuild else self.overview
        entries = new_entries(existing, snapshot) if existing and not continue_ else []
        check = None
        incremental = False
        if continue_:
            incremental = True
            prompt = self._continuation_prompt(current, snapshot)
        elif not existing:
            prompt = load_prompt('overview-web')
            prompt += '\n' + json.dumps({'reading_outline': reading_outline(snapshot)}, ensure_ascii=False)
        elif affected or entries:
            incremental = True
            prompt = self._update_prompt(affected, entries, policy)
        elif existing['commit'] != revision:
            incremental = True
            prompt = None
        else:
            prompt, check = self._reading_request(policy)
        try:
            if prompt is None:
                answer = dict(features=[], claims=[], candidates=[], additions=[], layers=[], unread=[],
                              request='', sent=sent_items([]))
            else:
                with general_session() as session:
                    answer = self._read_map(session, prompt, current, snapshot, existing=existing, incremental=incremental,
                                            check=check, model=model, effort=reasoning_effort,
                                            reserve=continue_ or not existing)
            if continue_:
                answer = merge_continuation(self.overview, answer, snapshot)
            elif incremental:
                answer = merge_update(self.overview, answer, affected, snapshot)
            projection = dict(snapshot)
            self._project(answer, projection, policy)
            answer = answer_result(answer, answer['request'], projection)
            if not incremental:
                with Storage(self.database) as store:
                    store.save(projection, select=False)
            self._publish(answer, incremental)
        except ModelStopped:
            raise
        except Exception:
            # Restore the snapshot if publishing the new map failed.
            if not self.overview:
                snapshot['semantic_state'] = 'failed'
            with Storage(self.database) as store:
                store.save(snapshot, select=False)
            raise
        return self.state()

    def _replace_overview(self, content):
        pending = self.overview_path.with_suffix('.pending.json')
        try:
            pending.write_bytes(content)
            pending.replace(self.overview_path)
        finally:
            pending.unlink(missing_ok=True)

    def _publish(self, answer, incremental):
        previous = self.overview
        original = self.overview_path.read_bytes() if incremental else None
        self._replace_overview(json.dumps(answer, ensure_ascii=False).encode('utf-8'))
        self.overview = answer
        if incremental:
            try:
                self.reconcile()
            except Exception:
                self.overview = previous
                self._replace_overview(original)
                raise

    def _update_prompt(self, affected, entries, policy):
        changes = dict(affected_features=[], new_entries=entries, retained_names=[])
        for feature in self.overview['features']:
            if policy.evidence_excluded(feature):
                continue
            if feature['name'] in affected:
                paths = list(dict.fromkeys(span['path'] for span in feature['evidence']))
                changes['affected_features'].append(dict(name=feature['name'], description=feature['description'],
                                                         evidence_paths=paths))
            else:
                changes['retained_names'].append(feature['name'])
        return load_prompt('map-update', changes=json.dumps(changes, ensure_ascii=False))

    def _reading_request(self, policy):
        prompt = load_prompt('overview-web')
        if policy.evidence_excluded(self.overview):
            return prompt, None
        original = self.overview['features']
        reference = {key: self.overview[key] for key in ('commit', 'summary', 'claims', 'risks') if key in self.overview}
        prompt += '\n' + json.dumps({'existing_features': original, 'existing_overview': reference}, ensure_ascii=False)
        return prompt, partial(preserve_feature_catalog, original=original)
