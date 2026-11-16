"""JSON transport facade for the existing commit-scoped backend."""
import argparse
import json
from pathlib import Path
import sys
import uuid
from copy import deepcopy
import hashlib
import sqlite3

from app.agent import AgentSession
from app.agent.preparation import Preparation
from app.agent.session import answer_result
from app.agent.prompt_loader import load_prompt
from app.agent.explanations import (MAX_BATCH_NODES, PREPARATION_VERSION, batch_prompt,
                                    explanation_batches, node_prompt, preparation_groups, source_ranges,
                                    validate_explanations, structural_explanation, file_explanation)
from app.graph import add_features
from app.indexer import Repository, index_repository, status_summary, validate_database, PARSER_VERSION
from app.storage import Storage
from app.tools import SourceTools
from app.settings import resolve_model
from app.source_policy import sensitive


class WebProject:
    def __init__(self, repository, database, backend=None, preparation_backend_factory=None):
        self.repository = Repository(repository)
        self.database = Path(database)
        validate_database(self.repository.root, self.database)
        self.session = AgentSession(self.repository.root, self.database, backend)
        self.preparation = Preparation(self.repository.root, self.database,
                                       preparation_backend_factory or (lambda: backend))
        self.active_message = None
        with Storage(self.database) as store:
            self.saved_conversation = store.current_conversation(str(self.repository.root))
            store.interrupt_messages(self.saved_conversation['id'])
        self.session.restore(self.saved_conversation['thread_id'], self.save_thread, self.save_model)
        self.overview_path = self.database.with_suffix('.overview.json')
        self.overview = json.loads(self.overview_path.read_text(encoding='utf-8')) if self.overview_path.exists() else None
        self.explanations_path = self.database.with_suffix('.explanations.json')
        # JSON escapes embedded newlines; avoid scanning the large cache for
        # universal-newline conversion while keeping strict UTF-8 decoding.
        saved_explanations = json.loads(self.explanations_path.read_bytes().decode('utf-8')) if self.explanations_path.exists() else []
        self.explanations = {(item['commit'], item['node']): item['answer'] for item in saved_explanations}
        self.explanation_models = {(item['commit'], item['node']): item['model'] for item in saved_explanations}
        self.explanation_efforts = {(item['commit'], item['node']): item.get('reasoning_effort') for item in saved_explanations}
        self.explanation_metadata = {(item['commit'], item['node']): item.get('metadata') for item in saved_explanations}
        # Reconcile catalogs saved by earlier versions without another model call.
        if self.overview:
            with Storage(self.database) as store:
                saved = store.snapshot(str(self.repository.root), self.overview['commit'])
                if saved:
                    previous_catalog = (saved['nodes'], saved['edges'])
                    add_features(saved, self.overview['features'])
                    if previous_catalog != (saved['nodes'], saved['edges']):
                        store.save(saved, select=False)

    def save_thread(self, thread_id):
        with Storage(self.database) as store:
            store.save_thread(self.saved_conversation['id'], thread_id)

    def save_model(self, model):
        with Storage(self.database) as store:
            store.save_model(self.saved_conversation['id'], model, self.active_message, self.session.reasoning_effort)

    def conversation(self):
        result = read_conversation(self.repository.root, self.database)['conversation']
        result['resume_error'] = getattr(self.session.backend, 'resume_error', None)
        return result

    def read_conversation(self, request):
        return {'conversation': self.conversation()}

    def ask(self, request):
        question = request.get('question', '')
        if not isinstance(question, str) or not question.strip():
            raise ValueError('請輸入問題')
        question = question.strip()
        if sensitive(question):
            raise ValueError('問題包含疑似敏感內容，未保存或傳送')
        message_id = request.get('message_id') or uuid.uuid4().hex
        if not isinstance(message_id, str) or len(message_id) > 128:
            raise ValueError('無效的訊息 ID')
        current = self.project()
        selected = next((n for n in current['nodes'] if n['id'] == request.get('node')), None)
        context = {key: selected[key] for key in ('id', 'type', 'name', 'path', 'line', 'end_line') if key in selected} if selected else None
        if context:
            context['commit'] = current['commit']
        with Storage(self.database) as store:
            message = store.begin_message(self.saved_conversation['id'], message_id, question, context,
                                          self.repository.head(), request.get('model'), request.get('reasoning_effort'))
        if message['status'] == 'complete':
            return {'answer': message['answer'], 'model': message['model'], 'reasoning_effort': message['reasoning_effort'], 'message_id': message_id,
                    'status': 'complete', 'project': current}
        context = message['context']
        prefix = load_prompt('chat-context', type=context['type'], name=context['name'], commit=context['commit']) if context else ''
        self.active_message = message_id
        try:
            answer = self.session.ask('chat', prefix + question, model=request.get('model'), reasoning_effort=request.get('reasoning_effort'))
            with Storage(self.database) as store:
                store.finish_message(self.saved_conversation['id'], message_id, answer=answer, model=self.session.model)
            return {'answer': answer, 'model': self.session.model, 'reasoning_effort': self.session.reasoning_effort, 'message_id': message_id,
                    'status': 'complete', 'project': self.project()}
        except Exception as error:
            with Storage(self.database) as store:
                store.finish_message(self.saved_conversation['id'], message_id, model=self.session.model,
                                     error=getattr(self.session.backend, 'resume_error', None) or str(error))
            raise
        finally:
            self.active_message = None

    def project(self):
        head = self.repository.head()
        with Storage(self.database) as store:
            snapshot = store.snapshot(str(self.repository.root))
        if snapshot is None:
            return {'commit': None, 'head': head, 'needs_index': True, 'coverage': None, 'nodes': [], 'edges': [], 'files': [],
                    'overview': None, 'explanation_batch_size': MAX_BATCH_NODES, 'preparation_version': 1, 'preparation_priority': True, 'explanation_refresh': True, 'conversation_readonly': True}
        overview = self.overview if self.overview and self.overview['commit'] == snapshot['commit'] else None
        return {'commit': snapshot['commit'], 'head': head,
                'needs_index': snapshot['commit'] != head or snapshot.get('parser_version') != PARSER_VERSION or overview is None,
                'coverage': status_summary(snapshot),
                'nodes': snapshot['nodes'], 'edges': snapshot['edges'],
                'files': [{'path': path, 'language': data['language'], 'line_count': data['line_count']} for path, data in snapshot['files'].items()],
                'overview': overview, 'explanation_batch_size': MAX_BATCH_NODES, 'preparation_version': 1, 'preparation_priority': True, 'explanation_refresh': True, 'conversation_readonly': True}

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
        return {'analysis': PREPARATION_VERSION, 'parser': PARSER_VERSION,
                'prompt': hashlib.sha256((load_prompt('system') + '\n' + load_prompt('prepare')).encode()).hexdigest(),
                'node': {key: value for key, value in node.items() if key != 'commit'},
                'sources': {path: source.snapshot['files'][path]['blob'] for path in sorted(paths)},
                'relations': [{key: value for key, value in edge.items() if key != 'commit'} for edge in related]}

    def save_explanations(self, revision, answers, source=None, provenance='model', analysis_paths=None):
        saved = [{'commit': commit, 'node': node, 'answer': value, 'model': self.explanation_models[(commit, node)],
                  'reasoning_effort': self.explanation_efforts[(commit, node)], 'metadata': self.explanation_metadata.get((commit, node))}
                 for (commit, node), value in self.explanations.items()]
        additions = [{'commit': revision, **item, 'model': item.get('model', self.session.model),
                      'reasoning_effort': item.get('reasoning_effort', self.session.reasoning_effort)} for item in answers]
        if source:
            catalog = {node['id']: node for node in source.snapshot['nodes']}
            for item in additions:
                item['metadata'] = item.get('metadata') or self.cache_metadata(source, catalog[item['node']], item['answer'],
                                                       (getattr(self.session, 'analysis_paths', ()) if analysis_paths is None else analysis_paths)
                                                       if provenance == 'model' else ())
                item['metadata']['provenance'] = provenance
                if provenance in {'rules', 'derived'}:
                    item['model'] = None
                    item['reasoning_effort'] = None
        pending = self.explanations_path.with_suffix('.pending.json')
        replaced = {(item['commit'], item['node']) for item in additions}
        with self.session.timings.measure('save', commit=revision, nodes=len(additions)):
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

    def reuse_explanations(self, source):
        from app.agent.schema import ANSWER_SCHEMA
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
        if reused:
            self.save_explanations(source.revision, reused, source, provenance='revalidated')
        return reused

    def prepare(self, request):
        source = SourceTools(self.repository.root, self.database, request['commit'])
        catalog = source.snapshot['nodes']
        priority = request.get('priority_node')
        if priority is not None and (not isinstance(priority, str) or not any(n['id'] == priority for n in catalog)):
            raise ValueError('無效的優先節點')
        # Cache-only load avoids a round trip per file on complete reopen.
        if request.get('cached_only'):
            with self.session.timings.measure('cache', commit=source.revision) as timing:
                reused = self.reuse_explanations(source)
                timing.update(reused=len(reused), hits=len(self.cached_answers(source.revision)),
                              total=len(catalog), files=len(source.snapshot['files']),
                              bytes=sum(entry['size'] for entry in source.snapshot['files'].values()))
            return {'answers': self.cached_answers(source.revision), 'errors': [],
                    'total': len(catalog), 'pending': [n['id'] for n in catalog if (source.revision, n['id']) not in self.explanations],
                    'next': [n['id'] for group in preparation_groups([n for n in catalog if (source.revision, n['id']) not in self.explanations], source.snapshot) for n in group]}
        excluded = request.get('exclude', [])
        if not isinstance(excluded, list) or any(not isinstance(n, str) for n in excluded):
            raise ValueError('無效的排除節點清單')
        missing = [n for n in catalog if (source.revision, n['id']) not in self.explanations and n['id'] not in excluded]
        generated = []
        with self.session.timings.measure('validation', commit=source.revision, provenance='rules') as timing:
            for node in missing:
                structural = structural_explanation(node, source)
                if structural and structural['answers']:
                    item = structural['answers'][0]
                    item['answer'] = answer_result(item['answer'], node_prompt(node), source.snapshot)
                    generated.append(item)
            timing.update(completed=len(generated), failed=0)
        if generated:
            self.save_explanations(source.revision, generated, source, provenance='rules')
            missing = [n for n in missing if (source.revision, n['id']) not in self.explanations]
        groups = preparation_groups(missing, source.snapshot, priority)
        nodes = [node for group in groups for node in group]
        result = {'answers': [], 'errors': []}
        if nodes:
            for part, paths in self.preparation.run(groups, source.revision, request.get('model'), request.get('reasoning_effort')):
                if part['answers']:
                    self.save_explanations(source.revision, part['answers'], source, analysis_paths=paths)
                result['answers'].extend(part['answers'])
                result['errors'].extend(part['errors'])
        derived = []
        with self.session.timings.measure('validation', commit=source.revision, provenance='derived') as timing:
            for node in catalog:
                if (source.revision, node['id']) in self.explanations or node['id'] in excluded:
                    continue
                explanation = file_explanation(node, source, self.explanations)
                if explanation and explanation['answers']:
                    item = explanation['answers'][0]
                    item['answer'] = answer_result(item['answer'], node_prompt(node), source.snapshot)
                    derived.append(item)
            timing.update(completed=len(derived), failed=0)
        if derived:
            self.save_explanations(source.revision, derived, source, provenance='derived')
        pending = [n for n in missing if n not in nodes and (source.revision, n['id']) not in self.explanations]
        if not nodes and not generated and not derived:
            result['errors'].extend({'node': n['id'], 'error': '所需的成員說明尚未通過驗證，請重試未完成說明。'} for n in pending)
        return {**result, 'answers': generated + result['answers'] + derived, 'total': len(catalog),
                'attempted': [item['node'] for item in generated + derived] + [n['id'] for n in nodes],
                'pending': [n['id'] for n in pending],
                'next': [n['id'] for group in preparation_groups([n for n in missing if (source.revision, n['id']) not in self.explanations], source.snapshot) for n in group]}

    def explain_batch(self, request, source):
        ids = request['nodes']
        if ('node' in request or not isinstance(ids, list) or not 1 <= len(ids) <= MAX_BATCH_NODES
                or any(not isinstance(node, str) for node in ids) or len(set(ids)) != len(ids)):
            raise ValueError('批次需提供 1～5 個不重複節點，不能同時指定 node')
        catalog = {node['id']: node for node in source.snapshot['nodes']}
        if any(node not in catalog for node in ids):
            raise ValueError('指定節點不在此版本中')
        revision = source.revision
        missing = [catalog[node] for node in ids if (revision, node) not in self.explanations]
        errors = []
        # One HTTP request performs at most one bounded model turn; later groups
        # return to the caller instead of multiplying the bridge's timeout.
        nodes = next(explanation_batches(missing, source.snapshot), [])
        if nodes:
            try:
                result = self.session.ask('explain_batch', batch_prompt(nodes), revision=revision,
                                          model=request.get('model'), reasoning_effort=request.get('reasoning_effort'),
                                          explanation_nodes=nodes)
            except (ValueError, RuntimeError, OSError):
                errors.extend({'node': node['id'], 'error': '此批說明未完成，請檢查模型與連線後重試。'} for node in nodes)
            else:
                if result['answers']:
                    self.save_explanations(revision, result['answers'])
                errors.extend(result['errors'])
        attempted = {node['id'] for node in nodes}
        return {'answers': [{'node': node, 'answer': self.explanations[(revision, node)],
                             'model': self.explanation_models[(revision, node)],
                             'reasoning_effort': self.explanation_efforts[(revision, node)]}
                            for node in ids if (revision, node) in self.explanations], 'errors': errors,
                'pending': [node for node in ids if (revision, node) not in self.explanations and node not in attempted]}

    def dispatch(self, request):
        action = request.get('action')
        effort = request.get('reasoning_effort')
        if effort is not None and (not isinstance(effort, str) or not effort):
            raise ValueError('推理程度必須是支援的文字選項')
        if action == 'project':
            return {'project': self.project()}
        if action == 'prepare':
            return self.prepare(request)
        if action == 'conversation':
            return {'conversation': self.conversation()}
        if action == 'conversation_new':
            with Storage(self.database) as store:
                self.saved_conversation = store.new_conversation(str(self.repository.root))
            self.session.reset()
            self.session.restore(None, self.save_thread, self.save_model)
            return {'conversation': self.conversation()}
        if action == 'models':
            return {'models': self.session.list_models(), 'default': resolve_model()}
        if action == 'index':
            current = self.project()
            refresh = request.get('refresh_overview') is True
            if not current['needs_index'] and not refresh and not request.get('retry_parser'):
                return {'project': current}
            revision = current['head']
            with Storage(self.database) as store:
                previous = store.snapshot(str(self.repository.root))
                cached = store.snapshot(str(self.repository.root), revision)
            try:
                if not cached or cached.get('parser_version') != PARSER_VERSION or request.get('retry_parser'):
                    with self.session.timings.measure('index', commit=revision):
                        index_repository(self.repository.root, self.database, revision, retry=request.get('retry_parser') is True)
                else:
                    with Storage(self.database) as store:
                        store.save(cached)
                if refresh or not self.overview or self.overview['commit'] != revision:
                    answer = self.session.ask('overview', load_prompt('overview-web'), revision=revision,
                                              model=request.get('model'), reasoning_effort=effort)
                    answer.update(model=self.session.model, reasoning_effort=self.session.reasoning_effort)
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
            return {'project': self.project()}
        if action == 'explain':
            revision = request['commit']
            if 'refresh' in request and not isinstance(request['refresh'], bool):
                raise ValueError('更新旗標必須是布林值')
            refresh = request.get('refresh') is True
            if refresh and (revision != self.repository.head() or 'nodes' in request):
                raise ValueError('僅可更新目前版本的單一節點')
            source = SourceTools(self.repository.root, self.database, revision)
            if 'nodes' in request:
                return self.explain_batch(request, source)
            selected = next((n for n in source.snapshot['nodes'] if n['id'] == request.get('node')), None)
            if selected is None:
                raise ValueError('指定節點不在此版本中')
            key = (revision, selected['id'])
            if refresh or key not in self.explanations:
                question = node_prompt(selected)
                answer = self.session.ask('explain', question, revision=revision, model=request.get('model'), reasoning_effort=effort)
                self.save_explanations(revision, [{'node': selected['id'], 'answer': answer}], source)
            return {'answer': self.explanations[key], 'model': self.explanation_models[key], 'reasoning_effort': self.explanation_efforts[key]}
        if action == 'source':
            return self.read_source(request)
        if action == 'ask':
            return self.ask(request)
        raise ValueError('不支援的操作')

    def close(self):
        self.preparation.close()
        self.session.close()

    def read_source(self, request):
        return read_source(self.repository.root, self.database, request)


def read_source(repository, database, request):
    source = SourceTools(repository, database, request['commit'])
    result = source.read_source(request['path'], int(request.get('start', 1)), int(request.get('end', 100)))
    return {**result, 'total_lines': source.snapshot['files'][request['path']]['line_count']}


def read_conversation(repository, database):
    # A separate read-only connection never instantiates an Agent or interrupts
    # pending messages. Do not expose the SDK thread or authentication state.
    connection = sqlite3.connect(Path(database).resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute('BEGIN')
        row = connection.execute('SELECT id,model,reasoning_effort FROM conversations WHERE root=? AND current=1',
                                 (str(Path(repository).resolve()),)).fetchone()
        if row is None:
            raise ValueError('目前會話尚未建立，請重試')
        conversation = dict(row)
        messages = []
        for row in connection.execute('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at,rowid', (row['id'],)):
            message = dict(row)
            message['commit'] = message.pop('revision')
            for field in ('context', 'answer'):
                message[field] = json.loads(message[field]) if message[field] else None
            messages.append(message)
        return {'conversation': {**conversation, 'messages': messages, 'resume_error': None}}
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('repository')
    parser.add_argument('--database', default='/data/project.sqlite3')
    parser.add_argument('--source', action='store_true')
    parser.add_argument('--conversation', action='store_true')
    args = parser.parse_args()
    if args.source or args.conversation:
        try:
            result = {'ok': True, **(read_conversation(args.repository, args.database) if args.conversation
                                     else read_source(args.repository, args.database, json.loads(sys.stdin.readline())))}
        except (ValueError, KeyError, OSError, RuntimeError):
            result = {'ok': False, 'error': '無法讀取已保存對話' if args.conversation else '無法讀取指定 commit 來源'}
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return
    project = WebProject(args.repository, args.database)
    try:
        for line in sys.stdin:
            try:
                result = {'ok': True, **project.dispatch(json.loads(line))}
            except (ValueError, OSError, RuntimeError, KeyError) as error:
                result = {'ok': False, 'error': str(error), 'project': project.project()}
            except Exception:
                result = {'ok': False, 'error': '後端處理失敗，請檢查執行環境', 'project': project.project()}
            print(json.dumps(result, ensure_ascii=False), flush=True)
    finally:
        project.close()


if __name__ == '__main__':
    main()
