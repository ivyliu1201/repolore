"""Validate source evidence before publishing answers."""
import json
import re
from app.source_policy import sensitive
from .schema import ANSWER_SCHEMA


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
    gaps = []
    if snapshot.get('excluded') or snapshot.get('errors'):
        gaps.append('專案有未納入或未解析的來源；無法僅憑排除清單判定特定功能或畫面是否完整。')
    return {'version': 1, 'claims': claims, 'gaps': gaps,
            'next_step': '可自行新增不含機密的說明文件並提交到專案，再檢查更新；文件支持不代表程式或畫面已確認。'
                         if gaps else ''}


def validate_answer(answer, tools):
    if not isinstance(answer, dict) or set(answer) != set(ANSWER_SCHEMA["properties"]):
        raise ValueError("模型回覆缺少必要欄位或包含未定義欄位")
    if answer["commit"] != tools.revision:
        raise ValueError("模型引用了不同的 commit")
    if not isinstance(answer["summary"], str) or sensitive(json.dumps(answer, ensure_ascii=False)):
        raise ValueError("模型輸出無效或包含疑似敏感內容")
    reads, commits = tools.session_evidence()
    for key in ("summary", "claims", "candidates", "recommendations", "risks", "impact", "verification"):
        for prefix in re.findall(r"commit:([0-9a-f]{7,64})(?![0-9a-f])", json.dumps(answer[key]).lower()):
            if not any(commit.startswith(prefix) for commit in commits):
                raise ValueError("模型引用了未查證的 commit")

    def check_evidence(evidence, required=True):
        if not isinstance(evidence, list) or (required and not evidence):
            raise ValueError("具體結論缺少來源證據")
        for item in evidence:
            if (not isinstance(item, dict) or set(item) != {"path", "start", "end"}
                    or not isinstance(item["start"], int) or not isinstance(item["end"], int)
                    or item["path"] not in tools.snapshot["files"] or item["start"] < 1 or item["end"] < item["start"]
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
    for feature in answer["features"]:
        if not isinstance(feature.get("name"), str) or not isinstance(feature.get("description"), str):
            raise ValueError("無效的功能描述")
        check_evidence(feature.get("evidence"))
    if candidate_errors:
        raise CandidateValidationError('修改候選驗證失敗：' + json.dumps(candidate_errors, ensure_ascii=False))
    return answer

