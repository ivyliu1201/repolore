import json


class Backend:
    def reset(self):
        self.thread_id = None
        self.model = None

    def __init__(self, invalid=False, read=True, fail=False):
        self.calls = []
        self.invalid = invalid
        self.read = read
        self.fail = fail

    def run(self, mode, question, tools):
        self.calls.append((mode, question, tools.revision))
        if self.fail:
            raise RuntimeError("Synthetic model failure")
        if mode == 'explain_batch':
            answers = []
            for target in json.loads(question)['nodes']:
                node = next(n for n in tools.snapshot['nodes'] if n['id'] == target['node'])
                if self.read:
                    tools.read_source(node['path'], node['line'], node['end_line'])
                evidence = [{'path': 'absent.py' if self.invalid else node['path'], 'start': node['line'], 'end': node['end_line']}]
                answers.append({'node': node['id'], 'answer': {
                    'commit': tools.revision, 'summary': 'Batch status returns ready.',
                    'claims': [{'text': node['name'], 'status': 'Verified', 'evidence': evidence}],
                    'candidates': [], 'impact': [], 'recommendations': [], 'risks': [], 'verification': [], 'features': []}})
            return {'answers': answers}
        if self.read:
            tools.read_source("service.py", 1, 2)
        evidence = [{"path": "absent.py" if self.invalid else "service.py", "start": 1, "end": 2}]
        return {"commit": tools.revision, "summary": "Batch status returns ready.",
                "claims": [{"text": "Returns ready.", "status": "Verified", "evidence": evidence}],
                "candidates": [], "impact": [], "recommendations": [], "risks": [], "verification": [],
                "features": [{"name": "Batch status", "description": "Get batch status", "evidence": evidence}]}

