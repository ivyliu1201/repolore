"""Validate source evidence before publishing answers."""
from collections import Counter, defaultdict
import json
from pathlib import PureWindowsPath
import re
from app.layers import FUNCTION_DECLARATIONS, LAYERS, SIDES, is_implementation
from app.source_policy import sensitive
from .disclosure import read_receipts, split_turn
from .schema import ADDITION, ANSWER_SCHEMA, LAYER
from .telemetry import Timings


class CandidateValidationError(ValueError):
    """Repairable candidate errors; source and sensitive-output gates still apply."""


def reading_context(answer, snapshot):
    """Presentation metadata for validated claims; never infer missing functionality."""
    claims = []
    for claim in answer['claims']:
        languages = {snapshot['files'].get(e['path'], {}).get('language') for e in claim['evidence']}
        code = bool(languages & {'Python', 'Java', 'JavaScript', 'TypeScript', 'Vue 3'})
        other = bool(languages - {'Python', 'Java', 'JavaScript', 'TypeScript', 'Vue 3'})
        if claim['status'] == 'Unresolved' or not languages:
            kind, label = 'unresolved', '待確認'
        elif claim['status'] == 'Inferred':
            kind, label = 'inferred', '推論 · 尚未直接確認'
        elif code:
            kind, label = ('mixed', '程式與文件來源 · 靜態查證') if other else ('code', '程式來源已查證 · 靜態閱讀')
        else:
            kind, label = 'document', '文件／設定記載 · 實作仍需查證'
        claims.append({**claim, 'kind': kind, 'label': label,
                       'flow': claim['text'].startswith('流程／') and bool(claim['evidence'])
                               and claim['status'] != 'Unresolved'})
    return {'version': 1, 'claims': claims, 'gaps': [], 'next_step': ''}


def _check_addition(item, tools, mode):
    if mode != "chat":
        raise ValueError("功能地圖與節點說明的 additions 必須為空陣列")
    if (item.keys() != ADDITION["properties"].keys()
            or not all(isinstance(item[key], str) for key in ("path", "symbol", "reason"))):
        raise ValueError("建議新增欄位格式錯誤，須提供 path、symbol、reason 與 anchors")
    path, symbol = item["path"], item["symbol"]
    location = PureWindowsPath(path)
    if (not path.strip() or location.anchor or not location.name or ".." in path or "\0" in path
            or any(PureWindowsPath(part).drive for part in location.parts)):
        raise ValueError("建議新增須使用不含 .. 或磁碟代號的相對路徑")
    path = location.as_posix()
    if tools.policy.path_category(path) or any(e["path"] == path for e in tools.snapshot.get("excluded", [])):
        raise ValueError("路徑已被排除，不可作為建議新增")
    if path in tools.snapshot["files"]:
        if not symbol:
            raise ValueError("建議新增的檔案已存在，應列為既有候選")
        if any(n["path"] == path and symbol in {n["name"], n["qualified"]} for n in tools.snapshot["nodes"]):
            raise ValueError("建議新增的符號已存在")
    return path


def _turn_evidence(tools, mode):
    # The session log spans questions. The initial attempt and repair share one turn.
    if not tools.evidence_log:
        return tools.session_evidence()
    log = read_receipts(tools.evidence_log)
    turn, receipts = split_turn(log)
    reads = turn.get("carried", []) + [r for r in receipts if r.get("kind", "read") == "read"]
    if mode != "chat":
        _, commits = tools.session_evidence()
        return reads, commits
    # History references may survive a continuation of this question only.
    commits = set()
    for item in reversed(log):
        if item.get("kind") == "turn" and "carried" not in item:
            break
        if item.get("kind") == "history":
            commits.add(item.get("target", item["commit"]))
    return reads, commits


def _unread_sources(items, tools, read_paths):
    if not isinstance(items, list):
        return []
    unread = {}
    for item in items:
        if not isinstance(item, dict) or item.keys() != {"path", "reason"}:
            continue
        path, reason = item["path"], item["reason"]
        if (not isinstance(path, str) or path in read_paths or path in unread
                or path not in tools.snapshot["files"] or tools.policy.path_category(path)
                or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 30
                or len(reason.strip().splitlines()) != 1 or sensitive(reason)):
            continue
        unread[path] = {"path": path, "reason": reason.strip()}
        if len(unread) == 10:
            break
    return list(unread.values())


def _verified_layers(items, tools, paths):
    names = defaultdict(list)
    for node in tools.snapshot["nodes"]:
        if (node["path"] in paths and node["type"] == "Symbol"
                and node.get("declaration") in FUNCTION_DECLARATIONS):
            for name in {node["name"], node["qualified"]}:
                names[node["path"], name].append(node["qualified"])
    verified = []
    for item in items:
        if not isinstance(item, dict):
            continue
        item = {"symbol": "", **item}  # File labels from older backends.
        if (item.keys() != LAYER["properties"].keys()
                or not all(isinstance(value, str) for value in item.values())):
            continue
        path, symbol = item["path"], item["symbol"]
        if (path not in paths or path not in tools.snapshot["files"]
                or tools.policy.path_category(path) or not is_implementation(path, tools.snapshot["files"][path])
                or item["layer"] not in LAYERS or item["side"] not in SIDES
                or not 1 <= len(item["reason"].strip()) <= 30):
            continue
        if symbol:
            matches = names[path, symbol]
            if len(matches) != 1:
                continue
            symbol = matches[0]
        verified.append({**item, "symbol": symbol, "reason": item["reason"].strip()})
    counts = Counter((item["path"], item["symbol"]) for item in verified)
    return [item for item in verified if counts[item["path"], item["symbol"]] == 1]


def _followups(items):
    if not isinstance(items, list):
        return []
    questions = []
    for item in items:
        if not isinstance(item, str):
            continue
        text = item.strip()
        if (1 <= len(text) <= 30 and len(text.splitlines()) == 1 and not sensitive(text)
                and text not in questions):
            questions.append(text)
        if len(questions) == 3:
            break
    return questions


def _verify_entries(features, tools, reads):
    if not isinstance(features, list):
        return features
    excerpts = None
    result = []
    for feature in features:
        value = feature.get("entry")
        entry = " ".join(value.split()) if isinstance(value, str) else ""
        if not entry or len(entry) > 80 or sensitive(entry):
            entry = ""
        else:
            if excerpts is None:
                excerpts = [" ".join(tools.local_excerpt(path, start, end)["text"].split())
                            for path, start, end in {(r["path"], r["start"], r["end"]) for r in reads
                                                     if r["commit"] == tools.revision}]
            http = re.fullmatch(r"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE) (/\S*)", entry)
            parts = http.groups() if http else [entry]
            if not any(all(part in text for part in parts) for text in excerpts):
                entry = ""
        result.append({**feature, "entry": entry})
    return result


def validate_answer(answer, tools, *, mode="chat"):
    # Report missing additions with the other repairable planning errors below.
    if not isinstance(answer, dict) or (answer.keys() | {"additions", "followups"}) != ANSWER_SCHEMA["properties"].keys():
        raise ValueError("模型回覆缺少必要欄位或包含未定義欄位")
    if answer["commit"] != tools.revision:
        raise ValueError("模型引用了不同的 commit")
    reads, commits = _turn_evidence(tools, mode)
    read_paths = {r["path"] for r in reads if r["commit"] == tools.revision}
    fresh_reads = reads[len(tools.carried or []):]
    answer = {**answer, "unread": _unread_sources(answer["unread"], tools, read_paths),
              "features": _verify_entries(answer["features"], tools, fresh_reads),
              "followups": _followups(answer.get("followups")) if mode == "chat" else []}
    if not isinstance(answer["summary"], str) or sensitive(json.dumps(answer, ensure_ascii=False)):
        raise ValueError("模型輸出無效或包含疑似敏感內容")

    def check_commits(value):
        for prefix in re.findall(r"commit:([0-9a-f]{7,64})(?![0-9a-f])", json.dumps(value).lower()):
            if not any(commit.startswith(prefix) for commit in commits):
                raise ValueError("模型引用了未查證的 commit")

    for key in ("summary", "claims", "candidates", "recommendations", "risks", "impact", "verification"):
        check_commits(answer[key])

    def check_evidence(evidence, required=True):
        if not isinstance(evidence, list) or (required and not evidence):
            raise ValueError("具體結論缺少來源證據")
        for item in evidence:
            if (not isinstance(item, dict) or set(item) != {"path", "start", "end"}
                    or not isinstance(item["start"], int) or not isinstance(item["end"], int)
                    or not isinstance(item["path"], str) or item["path"] not in tools.snapshot["files"]
                    or item["start"] < 1 or item["end"] < item["start"]
                    or item["end"] > tools.snapshot["files"][item["path"]]["line_count"]):
                raise ValueError("模型引用了不存在的來源或行號")
            covered = item["start"] - 1
            ranges = sorted((r["start"], r["end"]) for r in reads
                            if r["commit"] == tools.revision and r["path"] == item["path"])
            for start, end in ranges:
                if start > covered + 1:
                    break
                covered = max(covered, end)
                if covered >= item["end"]:
                    break
            if covered < item["end"]:
                raise ValueError("模型尚未讀取並驗證引用來源")

    for key in ("claims", "candidates", "impact", "recommendations", "risks", "verification", "features"):
        if not isinstance(answer[key], list):
            raise ValueError("模型輸出欄位格式錯誤")
    for claim in answer["claims"]:
        if not isinstance(claim.get("text"), str) or claim.get("status") not in {"Verified", "Inferred", "Unresolved"}:
            raise ValueError("無效的證據狀態")
        check_evidence(claim.get("evidence"), claim["status"] != "Unresolved")
    candidate_errors = []
    for candidate in answer["candidates"]:
        if candidate.get("classification") not in {"必須修改", "可能修改", "需要確認"}:
            raise ValueError("無效的修改分類")
        if candidate.get("path") not in tools.snapshot["files"]:
            excluded = next((item for item in tools.snapshot.get('excluded', [])
                             if item['path'] == candidate.get('path')), None)
            reason = '來源已排除，不能作為已查證修改候選' if excluded else '修改候選檔案不存在於可分析來源'
            if excluded and isinstance(excluded.get('reason'), str) and not sensitive(excluded['reason']):
                reason += '（' + excluded['reason'] + '）'
            candidate_errors.append({'path': candidate.get('path'), 'symbol': candidate.get('symbol'), 'reason': reason})
            continue
        symbols = [n for n in tools.snapshot["nodes"] if n["path"] == candidate["path"]
                   and candidate.get("symbol") in {n["name"], n["qualified"]}]
        if candidate.get("symbol") and not symbols:
            candidate_errors.append({'path': candidate['path'], 'symbol': candidate['symbol'], 'reason': '修改候選符號不存在'})
            continue
        try:
            check_evidence(candidate.get("evidence"))
        except ValueError as error:
            candidate_errors.append({'path': candidate['path'], 'symbol': candidate.get('symbol'), 'reason': str(error)})
            continue
        if not any(e["path"] == candidate["path"] and (not candidate.get("symbol") or
                   any(n["line"] <= e["end"] and n["end_line"] >= e["start"] for n in symbols))
                   for e in candidate["evidence"]):
            candidate_errors.append({'path': candidate['path'], 'symbol': candidate.get('symbol'),
                                     'reason': '修改候選缺少對應符號的來源證據'})
    additions = answer.get("additions")
    if not isinstance(additions, list):
        candidate_errors.append({"reason": "建議新增欄位 additions 必須為陣列"})
    elif additions:
        for item in additions:
            if not isinstance(item, dict):
                candidate_errors.append({"reason": "建議新增項目必須為物件"})
                continue
            try:
                # Store the normalized path so the published plan matches indexed paths.
                item["path"] = _check_addition(item, tools, mode)
                check_commits(item)
                check_evidence(item["anchors"])
            except ValueError as error:
                candidate_errors.append({"path": item.get("path"), "symbol": item.get("symbol"), "reason": str(error)})
    layers = answer["layers"]
    if not isinstance(layers, list):
        candidate_errors.append({"reason": "分層欄位 layers 必須為陣列"})
    elif layers and mode != "overview":
        candidate_errors.append({"reason": "問答與節點說明的 layers 必須為空陣列"})
    elif layers:
        with Timings(tools.database).measure("validation", mode=mode, commit=tools.revision) as timing:
            paths = {r["path"] for r in fresh_reads if r["commit"] == tools.revision}
            verified = _verified_layers(layers, tools, paths)
            timing["layers_dropped"] = len(layers) - len(verified)
            answer = {**answer, "layers": verified}
    for feature in answer["features"]:
        if not isinstance(feature.get("name"), str) or not isinstance(feature.get("description"), str):
            raise ValueError("無效的功能描述")
        check_evidence(feature.get("evidence"))
    if candidate_errors:
        raise CandidateValidationError('修改候選驗證失敗：' + json.dumps(candidate_errors, ensure_ascii=False))
    return answer

