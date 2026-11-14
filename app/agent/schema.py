"""Existing structured answer contract."""
def object_schema(properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


STRING = {"type": "string"}
EVIDENCE = object_schema({"path": STRING, "start": {"type": "integer"}, "end": {"type": "integer"}})
EVIDENCES = {"type": "array", "items": EVIDENCE}
ANSWER_SCHEMA = object_schema({
    "commit": STRING, "summary": STRING,
    "claims": {"type": "array", "items": object_schema({"text": STRING,
        "status": {"type": "string", "enum": ["Verified", "Inferred", "Unresolved"]}, "evidence": EVIDENCES})},
    "candidates": {"type": "array", "items": object_schema({"path": STRING, "symbol": STRING,
        "classification": {"type": "string", "enum": ["必須修改", "可能修改", "需要確認"]},
        "reason": STRING, "evidence": EVIDENCES})},
    "impact": {"type": "array", "items": STRING}, "recommendations": {"type": "array", "items": STRING},
    "risks": {"type": "array", "items": STRING}, "verification": {"type": "array", "items": STRING},
    "features": {"type": "array", "items": object_schema({"name": STRING, "description": STRING, "evidence": EVIDENCES})},
})

BATCH_ANSWER_SCHEMA = object_schema({
    'answers': {'type': 'array', 'items': object_schema({'node': STRING, 'answer': ANSWER_SCHEMA})},
})

