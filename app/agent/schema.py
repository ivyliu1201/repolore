"""Existing structured answer contract."""
from app.layers import LAYERS, SIDES


def object_schema(properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


STRING = {"type": "string"}
EVIDENCE = object_schema({"path": STRING, "start": {"type": "integer"}, "end": {"type": "integer"}})
EVIDENCES = {"type": "array", "items": EVIDENCE}
ADDITION = object_schema({"path": STRING, "symbol": STRING, "reason": STRING, "anchors": EVIDENCES})
LAYER = object_schema({"path": STRING, "symbol": STRING, "layer": {"type": "string", "enum": list(LAYERS)},
                       "side": {"type": "string", "enum": list(SIDES)}, "reason": STRING})
ANSWER_SCHEMA = object_schema({
    "commit": STRING, "summary": STRING,
    "claims": {"type": "array", "items": object_schema({"text": STRING,
        "status": {"type": "string", "enum": ["Verified", "Inferred", "Unresolved"]}, "evidence": EVIDENCES})},
    "candidates": {"type": "array", "items": object_schema({"path": STRING, "symbol": STRING,
        "classification": {"type": "string", "enum": ["必須修改", "可能修改", "需要確認"]},
        "reason": STRING, "evidence": EVIDENCES})},
    "additions": {"type": "array", "items": ADDITION},
    "layers": {"type": "array", "items": LAYER},
    "unread": {"type": "array", "items": object_schema({"path": STRING, "reason": STRING})},
    "impact": {"type": "array", "items": STRING}, "recommendations": {"type": "array", "items": STRING},
    "risks": {"type": "array", "items": STRING}, "verification": {"type": "array", "items": STRING},
    "followups": {"type": "array", "items": STRING},
    "features": {"type": "array", "items": object_schema({"name": STRING, "description": STRING, "entry": STRING, "evidence": EVIDENCES})},
})
