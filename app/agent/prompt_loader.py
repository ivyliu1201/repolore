"""Load only named product prompts, never repository-supplied instructions."""
from pathlib import Path

PROMPT_ROOT = Path(__file__).resolve().parents[1] / 'prompts'
PROMPTS = {
    'system': 'system.md',
    'overview-web': 'tasks/overview-web.md',
    'map-update': 'tasks/map-update.md',
    'map-continue': 'tasks/map-continue.md',
    'chat-continue': 'tasks/chat-continue.md',
    'explain-node': 'tasks/explain-node.md',
    'chat-context': 'tasks/chat-context.md',
    'chat-history': 'tasks/chat-history.md',
    'chat-knowledge': 'tasks/chat-knowledge.md',
    'repair-candidates': 'tasks/repair-candidates.md',
}


def load_prompt(prompt_key, **fields):
    text = (PROMPT_ROOT / PROMPTS[prompt_key]).read_text(encoding='utf-8')
    return text.format_map(fields) if fields else text


INSTRUCTIONS = load_prompt('system')
