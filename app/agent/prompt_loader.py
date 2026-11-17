"""Load only named product prompts, never repository-supplied instructions."""
from pathlib import Path

PROMPT_ROOT = Path(__file__).resolve().parents[2] / 'prompts'
PROMPTS = {
    'system': 'system.md',
    'index-cli': 'tasks/index-cli.md',
    'overview-cli': 'tasks/overview-cli.md',
    'overview-web': 'tasks/overview-web.md',
    'explain-node': 'tasks/explain-node.md',
    'explain-batch': 'tasks/explain-batch.md',
    'prepare': 'tasks/prepare.md',
    'chat-context': 'tasks/chat-context.md',
    'chat-knowledge': 'tasks/chat-knowledge.md',
    'repair-candidates': 'tasks/repair-candidates.md',
}


def load_prompt(prompt_key, **fields):
    text = (PROMPT_ROOT / PROMPTS[prompt_key]).read_text(encoding='utf-8')
    return text.format_map(fields) if fields else text


INSTRUCTIONS = load_prompt('system')
