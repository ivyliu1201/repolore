import assert from 'node:assert/strict';
import test from 'node:test';
import { canContinueAnswer } from '../../web/modules/chat.js';
import { sentSummary } from '../../web/modules/formatting.js';

test('only the latest completed answer at the current commit offers continuation', () => {
  const answer = { commit: 'same', sent: { limit_reached: true } };
  const old = { status: 'complete', answer };
  const latest = { ...old };
  const state = { chats: [old, latest], project: { commit: 'same', head: 'same' } };
  assert.equal(canContinueAnswer(latest, state), false);
  answer.sent.incomplete_round = 2;
  assert.equal(canContinueAnswer(latest, state), true);
  delete answer.sent.incomplete_round;
  answer.sent.rounds = 2;
  assert.equal(canContinueAnswer(old, state), false);
  assert.equal(canContinueAnswer(latest, state), true);
  latest.status = 'pending';
  assert.equal(canContinueAnswer(latest, state), false);
  latest.status = 'complete';
  answer.sent.limit_reached = false;
  assert.equal(canContinueAnswer(latest, state), false);
  answer.sent.limit_reached = true;
  state.project.head = 'new';
  assert.equal(canContinueAnswer(latest, state), false);
});

test('disclosure reports totals and omits the round count for a single round', () => {
  const sent = { items: [{}, {}], chars: 12345 };
  assert.equal(sentSummary(sent), '讀取 2 項 · 12,345 字元');
  assert.equal(sentSummary({ ...sent, rounds: 3 }), '讀取 2 項 · 12,345 字元 · 共 3 輪');
});
