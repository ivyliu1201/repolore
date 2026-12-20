import assert from 'node:assert/strict';
import test from 'node:test';
import { questionControls } from '../../web/modules/chat.js';

const busy = { busy: true, project: { commit: 'abc' } };

test('only an indexed project can accept one question during analysis', () => {
  for (const [action, label] of [['map', '建立功能地圖'], ['index', '索引'], ['explain', '產生說明']]) {
    assert.deepEqual(questionControls({ ...busy, action }), {
      canSend: true, hint: `正在${label}。現在送出的問題會在完成後自動回答。`,
    });
    assert.deepEqual(questionControls({ ...busy, action, queued: true }), {
      canSend: false, hint: '已有一題等待中，完成後才能再問。',
    });
  }
  for (const change of [{ switching: true }, { project: {} }, { project: null }, { action: 'open' }]) {
    assert.deepEqual(questionControls({ ...busy, action: 'index', ...change }), {
      canSend: false, hint: '專案開啟中，完成後即可提問。',
    });
  }
});

test('answering and exclusive actions block submission without a queue hint', () => {
  for (const action of ['ask', 'ask_continue', 'explanations', undefined]) {
    assert.deepEqual(questionControls({ ...busy, action }), { canSend: false, hint: '' });
  }
  assert.deepEqual(questionControls({ ...busy, busy: false }), { canSend: true, hint: '' });
});
