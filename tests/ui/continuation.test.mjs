import assert from 'node:assert/strict';
import test from 'node:test';
import { canContinueAnswer } from '../../web/modules/chat.js';
import { mapCoverage, sentSummary, tokenUsage } from '../../web/modules/formatting.js';
import { selectionLabel } from '../../web/modules/models.js';

test('default effort follows the server and token usage is optional', () => {
  const model = { effective_reasoning_effort: 'medium' };
  assert.equal(selectionLabel(null, model), '預設（中）');
  assert.equal(selectionLabel('high', model), '高');
  assert.equal(selectionLabel(null, {}), '預設');
  assert.equal(tokenUsage(null), '');
  assert.equal(tokenUsage(undefined), '');
  assert.equal(tokenUsage({ input: 12000, cached_input: 0, output: 401 }), '用量：輸入 12,000（快取 0）· 輸出 401 tokens');
});

test('map coverage counts each feature once per side and only offers missing sides with entries', () => {
  const entries = { 前端: ['App.vue'], 後端: ['api.py'] };
  const layers = { sides: ['後端', '前端'], rows: new Map() };
  layers.rows.set('save', { sides: new Set(['後端']) });
  assert.deepEqual(mapCoverage(layers, entries), [
    { side: '後端', count: 1, missing: false }, { side: '前端', count: 0, missing: true },
  ]);
  assert.equal(mapCoverage(layers, { 前端: [] })[1].missing, false);
  layers.rows.get('save').sides = new Set(['前端']);
  assert.equal(mapCoverage(layers, entries)[0].missing, true);
  layers.rows.set('list', { sides: new Set(['前端', '後端']) });
  assert.deepEqual(mapCoverage(layers, entries), [
    { side: '後端', count: 1, missing: false }, { side: '前端', count: 2, missing: false },
  ]);
});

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
