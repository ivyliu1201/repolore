"""JSON transport facade for the existing commit-scoped backend."""
import argparse
import json
from pathlib import Path
import sys
import uuid

from app.agent import AgentSession
from app.agent.prompt_loader import load_prompt
from app.agent.explanations import MAX_BATCH_NODES, batch_prompt, explanation_batches, node_prompt
from app.graph import add_features
from app.indexer import Repository, index_repository, status_summary, validate_database
from app.storage import Storage
from app.tools import SourceTools
from app.settings import resolve_model
from app.source_policy import sensitive


class WebProject:
    def __init__(self, repository, database, backend=None):
        self.repository = Repository(repository)
        self.database = Path(database)
        validate_database(self.repository.root, self.database)
        self.session = AgentSession(self.repository.root, self.database, backend)
        self.active_message = None
        with Storage(self.database) as store:
            self.saved_conversation = store.current_conversation(str(self.repository.root))
            store.interrupt_messages(self.saved_conversation['id'])
        self.session.restore(self.saved_conversation['thread_id'], self.save_thread, self.save_model)
        self.overview_path = self.database.with_suffix('.overview.json')
        self.overview = json.loads(self.overview_path.read_text(encoding='utf-8')) if self.overview_path.exists() else None
        self.explanations_path = self.database.with_suffix('.explanations.json')
        saved_explanations = json.loads(self.explanations_path.read_text(encoding='utf-8')) if self.explanations_path.exists() else []
        self.explanations = {(item['commit'], item['node']): item['answer'] for item in saved_explanations}
        self.explanation_models = {(item['commit'], item['node']): item['model'] for item in saved_explanations}
        self.explanation_efforts = {(item['commit'], item['node']): item.get('reasoning_effort') for item in saved_explanations}
        # Reconcile catalogs saved by earlier versions without another model call.
        if self.overview:
            with Storage(self.database) as store:
                saved = store.snapshot(str(self.repository.root), self.overview['commit'])
                if saved:
                    add_features(saved, self.overview['features'])
                    store.save(saved, select=False)

    def save_thread(self, thread_id):
        with Storage(self.database) as store:
            store.save_thread(self.saved_conversation['id'], thread_id)

    def save_model(self, model):
        with Storage(self.database) as store:
            store.save_model(self.saved_conversation['id'], model, self.active_message, self.session.reasoning_effort)

    def conversation(self):
        with Storage(self.database) as store:
            saved = store.current_conversation(str(self.repository.root))
            return {'id': saved['id'], 'model': saved['model'], 'reasoning_effort': saved['reasoning_effort'], 'messages': store.messages(saved['id']),
                    'resume_error': getattr(self.session.backend, 'resume_error', None)}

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
                    'overview': None, 'explanation_batch_size': MAX_BATCH_NODES}
        overview = self.overview if self.overview and self.overview['commit'] == snapshot['commit'] else None
        return {'commit': snapshot['commit'], 'head': head,
                'needs_index': snapshot['commit'] != head or snapshot['state'] != 'complete' or overview is None,
                'coverage': status_summary(snapshot),
                'nodes': snapshot['nodes'], 'edges': snapshot['edges'],
                'files': [{'path': path, 'language': data['language'], 'line_count': data['line_count']} for path, data in snapshot['files'].items()],
                'overview': overview, 'explanation_batch_size': MAX_BATCH_NODES}

    def save_explanations(self, revision, answers):
        saved = [{'commit': commit, 'node': node, 'answer': value, 'model': self.explanation_models[(commit, node)],
                  'reasoning_effort': self.explanation_efforts[(commit, node)]}
                 for (commit, node), value in self.explanations.items()]
        additions = [{'commit': revision, **item, 'model': self.session.model,
                      'reasoning_effort': self.session.reasoning_effort} for item in answers]
        pending = self.explanations_path.with_suffix('.pending.json')
        pending.write_text(json.dumps(saved + additions, ensure_ascii=False), encoding='utf-8')
        pending.replace(self.explanations_path)
        for item in additions:
            key = (revision, item['node'])
            self.explanations[key] = item['answer']
            self.explanation_models[key] = item['model']
            self.explanation_efforts[key] = item['reasoning_effort']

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
            if not current['needs_index'] and not refresh:
                return {'project': current}
            revision = current['head']
            with Storage(self.database) as store:
                previous = store.snapshot(str(self.repository.root))
                cached = store.snapshot(str(self.repository.root), revision)
            try:
                if not cached or cached['state'] != 'complete':
                    index_repository(self.repository.root, self.database, revision)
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
            source = SourceTools(self.repository.root, self.database, revision)
            if 'nodes' in request:
                return self.explain_batch(request, source)
            selected = next((n for n in source.snapshot['nodes'] if n['id'] == request.get('node')), None)
            if selected is None:
                raise ValueError('指定節點不在此版本中')
            key = (revision, selected['id'])
            if key not in self.explanations:
                question = node_prompt(selected)
                answer = self.session.ask('explain', question, revision=revision, model=request.get('model'), reasoning_effort=effort)
                self.save_explanations(revision, [{'node': selected['id'], 'answer': answer}])
            return {'answer': self.explanations[key], 'model': self.explanation_models[key], 'reasoning_effort': self.explanation_efforts[key]}
        if action == 'source':
            source = SourceTools(self.repository.root, self.database, request['commit'])
            result = source.read_source(request['path'], int(request.get('start', 1)), int(request.get('end', 100)))
            return {**result, 'total_lines': source.snapshot['files'][request['path']]['line_count']}
        if action == 'ask':
            return self.ask(request)
        raise ValueError('不支援的操作')

    def close(self):
        self.session.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('repository')
    parser.add_argument('--database', default='/data/project.sqlite3')
    args = parser.parse_args()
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
