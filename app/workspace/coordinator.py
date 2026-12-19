"""Coordinate project lifetime and serialized work, without HTTP."""
import threading
import uuid
from time import monotonic
from datetime import datetime, timezone

from app.questions import matches_message, validate_question
from app.repository import Repository
from app.web_bridge import DockerProject, select_folder


class CancelledOperation(RuntimeError):
    """The request belongs to a project session that has ended."""


class Workspace:
    def __init__(self, picker=select_folder, factory=DockerProject):
        self.picker, self.factory = picker, factory
        self.worker = None
        self.current = None
        self.lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.switching = False
        self.session_id = None
        self.condition = threading.Condition(self.state_lock)
        self.active_action = None
        self.waiting_question = False
        self.question = None
        self.continuing_id = None

    def update(self, response):
        if response.get('project') is not None:
            metadata = {key: self.current[key] for key in ('path', 'name', 'session_id')}
            self.current = {**response['project'], **metadata}
            response = {**response, 'project': self.current}
        return response

    def open_project(self, path):
        repo = Repository(path)
        repo.head()
        if not (repo.root / '.git').is_dir():
            raise ValueError('目前支援獨立 Git 專案目錄，尚不支援外部 gitdir 或 worktree')
        next_worker = self.factory(repo.root)
        try:
            response = next_worker.dispatch({'action': 'project'})
            if response.get('ok') is False:
                raise RuntimeError(response['error'])
        except Exception:
            next_worker.close()
            raise
        with self.state_lock:
            self.worker = next_worker
            self.session_id = uuid.uuid4().hex
            self.current = {'path': str(repo.root), 'name': repo.root.name, 'session_id': self.session_id}
            return self.update(response)

    def check_session(self, request):
        expected = request.get('expected_session')
        if expected is not None and expected != self.session_id:
            raise CancelledOperation('專案已切換，舊操作已取消')

    def navigate(self, request):
        with self.state_lock:
            self.check_session(request)
            if self.switching:
                raise RuntimeError('專案切換尚未完成')
            self.switching = True
            previous, current = self.worker, self.current
            self.session_id = None
            self.condition.notify_all()
        try:
            try:
                if previous:
                    previous.close()
            except Exception:
                # Keep the original handle available for another stop attempt.
                with self.state_lock:
                    self.session_id = uuid.uuid4().hex
                    if self.current:
                        self.current = {**self.current, 'session_id': self.session_id}
                raise
            with self.state_lock:
                self.worker = self.current = None
                self.lock = threading.Lock()
                self.active_action = None
                self.continuing_id = None
                self.waiting_question = False
                self.question = None
            if request['action'] == 'leave':
                return {'project': None}
            try:
                path = self.picker()
                if path:
                    return self.open_project(path)
            except Exception:
                if current:
                    self.open_project(current['path'])
                raise
            if current:
                self.open_project(current['path'])
            return {'cancelled': True, 'project': self.current}
        finally:
            with self.state_lock:
                self.switching = False

    def execute(self, request):
        if request['action'] in ('select', 'leave'):
            return self.navigate(request)
        with self.state_lock:
            self.check_session(request)
            if request['action'] == 'stop' and (
                    self.switching or not self.worker or self.active_action not in {'ask', 'ask_continue', 'map', 'explain'}):
                return {'stopped': False}
            if self.switching:
                raise RuntimeError('專案切換尚未完成')
            if not self.worker:
                raise ValueError('請先選擇本機資料夾')
            worker, session, operation_lock = self.worker, self.session_id, self.lock
            immediate = request['action'] in ('source', 'conversation', 'disclosures', 'stop')
            queued_at = monotonic()
            if not immediate:
                if request['action'] == 'ask':
                    question, message_id = validate_question(request, enqueue=True)
                    if self.question and matches_message(self.question, message_id, question):
                        return {'message_id': message_id, 'status': 'pending'}
                    if self.waiting_question:
                        raise RuntimeError('已有問題等待目前分析完成')
                if request['action'] == 'ask' and self.active_action in {'explain', 'index', 'map'}:
                    self.remember_question(request)
                    self.waiting_question = True
                    while operation_lock.locked():
                        self.condition.wait(timeout=1)
                        if session != self.session_id:
                            raise CancelledOperation('專案已切換，舊操作已取消')
                        if monotonic() - queued_at > 240:
                            self.waiting_question = False
                            self.question = None
                            raise RuntimeError('等待目前模型回合逾時，可重試')
                    self.waiting_question = False
                if self.waiting_question or not operation_lock.acquire(blocking=False):
                    if request['action'] == 'ask_continue' or (request['action'] == 'map' and request.get('continue')):
                        raise ValueError('目前操作尚未完成')
                    raise RuntimeError('目前操作尚未完成')
                self.active_action = request['action']
                if request['action'] == 'ask_continue':
                    self.continuing_id = request.get('message_id')
                if request['action'] == 'ask':
                    self.remember_question(request)
            waiting_seconds = monotonic() - queued_at
        try:
            try:
                service_started = monotonic()
                if request['action'] == 'stop':
                    response = {'stopped': worker.stop_model()}
                elif request['action'] == 'source':
                    response = worker.read_source(request)
                elif request['action'] == 'conversation':
                    response = worker.read_conversation(request)
                elif request['action'] == 'disclosures':
                    response = worker.read_disclosures(request)
                else:
                    response = worker.dispatch(request)
                if request['action'] in ('ask', 'ask_continue'):
                    response['waiting_seconds'] = waiting_seconds
                    response['service_seconds'] = monotonic() - service_started
            except Exception:
                with self.state_lock:
                    if session != self.session_id:
                        raise CancelledOperation('專案已切換，舊操作已取消') from None
                raise
            with self.state_lock:
                if session != self.session_id:
                    raise CancelledOperation('專案已切換，舊操作已取消')
                if request['action'] == 'conversation':
                    alive = worker.is_alive()
                    response['work'] = {'action': self.active_action if alive else None,
                                        'message_id': self.question['id'] if self.question else self.continuing_id,
                                        'queued': self.waiting_question, 'alive': alive}
                    conversation = response.get('conversation')
                    if conversation:
                        messages = conversation['messages']
                        if self.question and not any(m['id'] == self.question['id'] for m in messages):
                            messages.append(dict(self.question))
                        if alive and not response['work']['action'] and any(m['status'] == 'pending' for m in messages):
                            # The read may precede completion by a few milliseconds.
                            # Poll once more instead of stranding that snapshot.
                            response['work']['action'] = 'ask'
                        if not alive:
                            for message in messages:
                                if message['status'] == 'pending':
                                    if message.get('answer'):
                                        message.update(status='complete', continue_error='上次續查已中斷')
                                    else:
                                        message.update(status='interrupted', error='後端已停止；請重新選取專案後手動重試')
                                    message.pop('progress', None)
                return self.update(response)
        finally:
            if not immediate:
                with self.state_lock:
                    operation_lock.release()
                    if session == self.session_id:
                        self.active_action = None
                        self.continuing_id = None
                        if request['action'] == 'ask':
                            self.question = None
                    self.condition.notify_all()

    def remember_question(self, request):
        selected = next((n for n in self.current.get('nodes', []) if n['id'] == request.get('node')), None)
        now = datetime.now(timezone.utc).isoformat()
        self.question = {'id': request['message_id'], 'question': request['question'].strip(),
                         'context': selected, 'commit': self.current.get('commit'), 'status': 'pending',
                         'answer': None, 'error': None, 'model': request.get('model'),
                         'reasoning_effort': request.get('reasoning_effort'), 'created_at': now, 'updated_at': now}

    def close(self):
        if self.worker:
            self.worker.close()


