"""Per-turn cancellation markers, owned by the worker's temporary directory."""
from contextlib import contextmanager
from pathlib import Path
import re
import tempfile
import threading


def marker(token):
    if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{32}', token):
        raise ValueError('Invalid preparation token')
    return Path(tempfile.gettempdir()) / ('pua-yield-' + token)


@contextmanager
def preparation_control(token, preparation):
    cancelled, done = threading.Event(), threading.Event()
    path = marker(token) if token else None
    if path and path.exists():
        cancelled.set()
    def watch():
        while not done.wait(.05):
            if path.exists():
                cancelled.set()
                # Retry while draining: a session may still be starting its SDK.
                for session in list(preparation.sessions):
                    backend = session.backend
                    if backend and hasattr(backend, 'close'):
                        try:
                            backend.close()
                        except (OSError, RuntimeError, AttributeError):
                            pass  # A concurrently starting/closing SDK is retried.
    thread = threading.Thread(target=watch, daemon=True) if path else None
    if thread:
        thread.start()
    try:
        yield cancelled
    finally:
        done.set()
        if thread:
            thread.join()
            path.unlink(missing_ok=True)
