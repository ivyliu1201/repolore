"""Coordinate project lifetime and foreground/background work, without HTTP."""
import threading
import uuid
from time import monotonic
from datetime import datetime, timezone

from app.repository import Repository
from app.web_bridge import DockerProject, select_folder
from app.source_policy import sensitive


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
        self.preparation_token = None
        self.waiting_question = False
        self.question = None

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
            if self.switching:
                raise RuntimeError('專案切換尚未完成')
            if not self.worker:
                raise ValueError('請先選擇本機資料夾')
            worker, session, operation_lock = self.worker, self.session_id, self.lock
            reader = getattr(worker, {'source': 'read_source', 'conversation': 'read_conversation'}.get(request['action'], ''), None)
            if request['action'] == 'conversation' and not getattr(worker, 'conversation_readonly', True):
                reader = None
            readonly = reader is not None
            queued = False
            queued_at = monotonic()
            if not readonly:
                if request['action'] == 'ask':
                    question = request.get('question')
                    if not isinstance(question, str) or not question.strip() or sensitive(question):
                        raise ValueError('問題無效或包含疑似敏感內容，未保存或傳送')
                    message_id = request.setdefault('message_id', uuid.uuid4().hex)
                    if not isinstance(message_id, str) or not message_id or len(message_id) > 128:
                        raise ValueError('無效的訊息 ID')
                    if self.question and self.question['id'] == message_id:
                        if self.question['question'] != question.strip():
                            raise ValueError('同一訊息 ID 不能用於不同問題')
                        return {'message_id': message_id, 'status': 'pending'}
                if operation_lock.locked() and request['action'] == 'ask' and self.active_action in {'prepare', 'explain'}:
                    if self.waiting_question:
                        raise RuntimeError('已有問題等待目前分析完成')
                    self.waiting_question = queued = True
                    self.remember_question(request)
                    if self.active_action == 'prepare' and hasattr(worker, 'yield_preparation'):
                        # Signal only; the foreground still acquires the same lock
                        # after validated background results have been published.
                        def yield_turn(target=worker, token=self.preparation_token):
                            try:
                                target.yield_preparation(token)
                            except (OSError, RuntimeError):
                                pass  # Dead read channels retain the bounded wait.
                        threading.Thread(target=yield_turn, daemon=True).start()
                if queued or request['action'] == 'prepare' and self.waiting_question:
                    while operation_lock.locked() or not queued and self.waiting_question:
                        self.condition.wait(timeout=1)
                        if session != self.session_id:
                            raise CancelledOperation('專案已切換，舊操作已取消')
                        if monotonic() - queued_at > 240:
                            if queued:
                                self.waiting_question = False
                                self.question = None
                                self.condition.notify_all()
                            raise RuntimeError('等待目前模型回合逾時，可重試')
                if not operation_lock.acquire(blocking=False):
                    raise RuntimeError('目前操作尚未完成')
                if queued:
                    self.waiting_question = False
                self.active_action = request['action']
                if request['action'] == 'prepare' and not request.get('cached_only'):
                    self.preparation_token = uuid.uuid4().hex
                    request = {**request, '_prepare_token': self.preparation_token}
                if request['action'] == 'ask':
                    self.remember_question(request)
            waiting_seconds = monotonic() - queued_at
        try:
            try:
                service_started = monotonic()
                response = reader(request) if readonly else worker.dispatch(request)
                if request['action'] == 'ask':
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
                    alive = worker.is_alive() if hasattr(worker, 'is_alive') else True
                    response['work'] = {'action': self.active_action if alive and readonly else None,
                                        'message_id': self.question['id'] if self.question else None,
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
                                    message.update(status='interrupted', error='後端已停止；請重新選取專案後手動重試')
                                    message.pop('progress', None)
                return self.update(response)
        finally:
            if not readonly:
                with self.state_lock:
                    operation_lock.release()
                    if session == self.session_id:
                        self.active_action = None
                        self.preparation_token = None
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


