"""Bounded conversation context, separate from this question's source receipts."""
from collections import deque
import re

HISTORY_LIMIT = 3
EXCERPT_LIMIT = 400


def _excerpt(text):
    if len(text) <= EXCERPT_LIMIT:
        return text
    prefix = text[:EXCERPT_LIMIT]
    boundaries = re.finditer(r'[。！？!?]|\.(?=\s)|\s', prefix)
    end = max((match.end() for match in boundaries), default=EXCERPT_LIMIT)
    return prefix[:end].rstrip()


def conversation_digest(messages, limit=HISTORY_LIMIT):
    """Select the latest usable messages in conversation order."""
    completed = (m for m in messages if m['status'] == 'complete'
                 and isinstance((m.get('answer') or {}).get('summary'), str))
    digest = []
    for message in deque(completed, maxlen=limit):
        answer = message['answer']
        locations = [f"{span['path']}:{span['start']}-{span['end']}" for span in answer.get('evidence', [])[:5]]
        digest.append(dict(question=_excerpt(message['question']), summary=_excerpt(answer['summary']),
                           evidence=locations, commit=message['commit']))
    return digest
