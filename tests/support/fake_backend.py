import threading


class Backend:
    def stop(self):
        self.stopped.set()

    def reset(self):
        self.thread_id = None
        self.model = None

    def __init__(self, invalid=False, read=True, fail=False):
        self.stopped = threading.Event()
        self.calls = []
        self.invalid = invalid
        self.read = read
        self.fail = fail

    def run(self, mode, question, tools):
        self.calls.append((mode, question, tools.revision))
        if self.fail:
            raise RuntimeError("Synthetic model failure")
        if self.read:
            tools.read_source("service.py", 1, 2)
        evidence = [{"path": "absent.py" if self.invalid else "service.py", "start": 1, "end": 2}]
        return {"commit": tools.revision, "summary": "Batch status returns ready.",
                "claims": [{"text": "Returns ready.", "status": "Verified", "evidence": evidence}],
                "candidates": [], "additions": [], "layers": [], "unread": [], "followups": [], "impact": [], "recommendations": [], "risks": [], "verification": [],
                "features": [{"name": "Batch status", "description": "Get batch status", "entry": "", "evidence": evidence}]}

