"""Question validation and message identity shared by the queue and saved history."""
import uuid

from app.source_policy import sensitive


def validate_question(request, *, enqueue=False):
    raw = request.get('question')
    question = raw.strip() if isinstance(raw, str) else ''
    if not question or sensitive(raw if enqueue else question):
        if enqueue:
            raise ValueError('問題無效或包含疑似敏感內容，未保存或傳送')
        if not question:
            raise ValueError('請輸入問題')
        raise ValueError('問題包含疑似敏感內容，未保存或傳送')

    # The queue rejects explicit empty IDs. Direct worker requests replace them.
    if enqueue:
        message_id = request.setdefault('message_id', uuid.uuid4().hex)
    else:
        message_id = request.get('message_id') or uuid.uuid4().hex
    if not isinstance(message_id, str) or not message_id or len(message_id) > 128:
        raise ValueError('無效的訊息 ID')
    return question, message_id


def matches_message(message, message_id, question):
    if message['id'] != message_id:
        return False
    if message['question'] != question:
        raise ValueError('同一訊息 ID 不能用於不同問題')
    return True
