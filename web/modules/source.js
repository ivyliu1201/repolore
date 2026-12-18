import { $, $$, textElement } from './dom.js';
import { markdown } from './formatting.js';

export function createSource({ state, api, runBusy, notify, showScreen }) {
  function loadNodeSource(node) { return loadSource(node.path, 1, node.end_line, state.project.commit, node.type === 'File' ? 1 : node.line); }
  function revealSourceLine(anchor) {
    requestAnimationFrame(() => {
      const lines = $$('#readerPage [data-source-line],#readerPage [data-line]').filter(el => !el.closest('[hidden]'));
      lines.filter(el => Number(el.dataset.sourceLine || el.dataset.line) <= anchor).at(-1)?.scrollIntoView({ block: 'start' });
    });
  }
  async function loadSource(path, start, end, commit, anchor = start) {
    if (state.screen !== 'reader') {
      state.sourceReturnFocus = document.activeElement;
    }
    if (state.source?.path === path && state.source.commit === commit && state.source.start <= start && state.source.end >= Math.min(end, state.source.total_lines)) {
      const changed = state.source.anchor !== anchor;
      if (state.screen !== 'reader') state.source.returnScreen = state.screen;
      state.source.anchor = anchor; showScreen('reader');
      if (changed) { renderSource(); revealSourceLine(anchor); }
      return;
    }
    return runBusy('讀取來源中', async () => {
      const documentMode = /\.(md|markdown|txt|rst)$/i.test(path);
      const result = await api('/api/source?' + new URLSearchParams({ commit, path, start: documentMode ? 1 : start, end: documentMode ? 200 : start + 199 }));
      if (result.commit !== commit || result.path !== path || result.start !== (documentMode ? 1 : start)) throw new Error('來源版本或位置不符');
      const returnScreen = state.screen === 'reader' ? state.source.returnScreen : state.screen;
      state.source = { ...result, documentMode, raw: !documentMode, wrapped: true, anchor, returnScreen };
      while (state.source.end < anchor && state.source.end < state.source.total_lines) await appendSource();
      showScreen('reader'); renderSource();
      revealSourceLine(anchor);
      notify('來源已載入');
    });
  }
  async function appendSource() {
    const source = state.source;
    const result = await api('/api/source?' + new URLSearchParams({ commit: source.commit, path: source.path, start: source.end + 1, end: source.end + 200 }));
    if (result.commit !== source.commit || result.path !== source.path || result.start !== source.end + 1) throw new Error('來源版本或位置不符');
    source.text += '\n' + result.text; source.end = result.end; source.total_lines = result.total_lines;
  }
  function renderSource() {
    const source = state.source; if (!source) return;
    $('#sourcePath').textContent = source.path; $('#sourceCommit').textContent = 'commit ' + source.commit.slice(0, 12); $('#sourceCommit').title = source.commit;
    $('#sourceExplanation').textContent = '第 ' + source.start + '–' + source.end + ' 行 / 共 ' + source.total_lines + ' 行';
    $('#readerMode').hidden = !source.documentMode; $('#readerMode').textContent = source.raw ? '閱讀文件' : '顯示原文與行號';
    $('#wrapSource').hidden = !source.raw; $('#wrapSource').setAttribute('aria-pressed', String(source.wrapped));
    $('#sourceCode').hidden = !source.raw; $('#documentContent').hidden = source.raw; markdown($('#documentContent'), source.text, source.start);
    $('#sourceCode').classList.toggle('nowrap', !source.wrapped);
    $('#sourceCode').replaceChildren(...source.text.split('\n').map((text, index) => {
      const line = document.createElement('code'); line.className = 'code-line'; line.dataset.line = source.start + index;
      if (source.start + index === source.anchor) line.classList.add('highlight');
      line.append(textElement('span', String(source.start + index), 'line-number'), textElement('span', text || ' ', 'line-text')); return line;
    }));
    $('#nextSource').hidden = source.end >= source.total_lines;
  }
  return { loadNodeSource, loadSource, appendSource, renderSource };
}
