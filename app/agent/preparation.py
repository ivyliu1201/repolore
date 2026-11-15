"""Two bounded, isolated explanation sessions; caller alone publishes results."""
from concurrent.futures import ThreadPoolExecutor, as_completed

from .session import AgentSession


class Preparation:
    def __init__(self, repository, database, backend_factory):
        self.repository, self.database = repository, database
        self.backend_factory = backend_factory
        self.sessions = []

    def run(self, groups, revision, model, effort):
        if not 1 <= len(groups) <= 2:
            raise ValueError('說明準備每次限一或兩組')
        while len(self.sessions) < len(groups):
            self.sessions.append(AgentSession(self.repository, self.database, self.backend_factory()))

        def analyze(session, nodes):
            # Never inherit chat or accumulate earlier preparation prompts.
            session.reset()
            try:
                result = session.ask('prepare', '', revision=revision, model=model,
                                     reasoning_effort=effort, explanation_nodes=nodes)
            except (ValueError, RuntimeError, OSError):
                result = {'answers': [], 'errors': [
                    {'node': node['id'], 'error': '此節點分析或來源驗證失敗，可重試。'} for node in nodes]}
            for item in result['answers']:
                item.update(model=session.model, reasoning_effort=session.reasoning_effort)
            return result, getattr(session, 'analysis_paths', ())

        # A queued question goes next after these two groups; never start a third.
        with ThreadPoolExecutor(max_workers=2, thread_name_prefix='preparation') as pool:
            futures = [pool.submit(analyze, session, nodes)
                       for session, nodes in zip(self.sessions, groups)]
            for future in as_completed(futures):
                yield future.result()

    def close(self):
        for session in self.sessions:
            session.close()
