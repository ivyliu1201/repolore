"""Decode tool receipts without copying source content into answers or storage."""
import json


def read_receipts(log, offset=0):
    receipts = []
    if not log.exists():
        return receipts
    with log.open('rb') as stream:
        stream.seek(offset)
        for line in stream:
            if not line.strip():
                continue
            try:
                receipts.append(json.loads(line))
            except (json.JSONDecodeError, UnicodeDecodeError):
                if stream.peek(1):
                    raise
                # The MCP process may still be appending the last record.
    return receipts


def split_turn(receipts):
    """Only a host-written turn starts a budget, even for a long-lived MCP server."""
    for index in range(len(receipts) - 1, -1, -1):
        if receipts[index].get('kind') == 'turn':
            return receipts[index], receipts[index + 1:]
    return {}, receipts


def current_turn(receipts):
    turn, items = split_turn(receipts)
    return turn.get('limit'), items


def sent_chars(receipts):
    return sum(r.get('chars', 0) for r in receipts if r.get('kind') in ('read', 'search', 'history'))


def sent_usage(receipts):
    return {'chars': sent_chars(receipts), 'limit_reached': any(r['kind'] == 'limit' for r in receipts)}


def sent_items(receipts):
    _, receipts = current_turn(receipts)
    items, metadata = [], {}
    for receipt in receipts:
        if receipt['kind'] == 'limit':
            continue
        kind, tool = receipt['kind'], receipt['tool']
        if kind == 'metadata':
            if tool not in metadata:
                metadata[tool] = dict(kind=kind, tool=tool, calls=0, results=0)
                items.append(metadata[tool])
            metadata[tool]['calls'] += 1
            metadata[tool]['results'] += receipt['results']
            continue
        item = {'kind': kind, 'path': receipt['path']}
        if kind == 'history':
            item.update(tool=tool, target=receipt['target'])
        if kind == 'search':
            item['line'] = receipt['start']
        elif 'start' in receipt:
            item.update(start=receipt['start'], end=receipt['end'])
        items.append(item)
    return {'items': items, **sent_usage(receipts)}


def sum_tokens(previous, current):
    if not previous or not current:
        return current or previous
    return {key: previous[key] + current[key] for key in current}


def merge_sent(previous, current):
    return {**current, 'items': previous['items'] + current['items'],
            'tokens': sum_tokens(previous.get('tokens'), current.get('tokens')),
            'chars': previous['chars'] + current['chars'], 'rounds': previous.get('rounds', 1) + 1}


def disclosure_rows(receipts, root, mode, reference):
    action = {'chat': 'ask', 'overview': 'map', 'explain': 'explain'}[mode]
    return [dict(root=root, revision=r['commit'], action=action, reference=reference,
                 kind=r['kind'], tool=r['tool'], path=r.get('path'), start=r.get('start'),
                 end=r.get('end'), target=r.get('target'), results=r.get('results'),
                 chars=0 if r['kind'] == 'metadata' else r.get('chars'))
            for r in receipts if r['kind'] not in ('turn', 'limit')]
