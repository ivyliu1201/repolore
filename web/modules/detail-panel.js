import { $, actionButton, textElement as el, nodeTypeLabel } from './dom.js';
import { modelSelection } from './models.js';
import { featureFlow, focusFlow, neighborhood, renderFlow } from './flow-graph.js';

export function createDetails({ state, api, runModelWork, notify, titleOf, select, ask, loadNodeSource, loadSource, renderAnswer, evidenceButton }) {
  const body = $('.detail-body');
  enableResizing();

  function version(commit, prefix = '', suffix = '') {
    const label = el('span', prefix + commit.slice(0, 7) + suffix);
    label.title = commit;
    return label;
  }

  function explanation(node) {
    const item = state.explanations.get(node.id);
    const section = el('section', '', 'explain');
    const header = el('div', '', 'label');

    const content = el('div', '');
    content.id = 'nodeExplanation';
    if (item) {
      const origin = item.generated_commit || item.answer.commit;
      const model = item.model || ({ rules: '本機規則', derived: '本機衍生' }[item.provenance] || '模型未記錄');
      header.append(el('strong', '白話說明'), version(origin, '生成於 ', ' · ' + model));
      if (item.source_changed || item.answer.commit !== state.project.commit || node.implementation_changed ||
          state.layers.paths.has(node.path) && origin !== state.project.commit) header.append(el('span', '來源已變動', 'flag'));
      renderAnswer(item.answer, content);
    }
    const button = actionButton(item ? '重新產生' : '產生說明', () => explain(node, button, Boolean(item)), 'btn send flow-refresh');
    button.id = 'retryExplanation';
    button.disabled = state.busy;
    header.append(button);
    section.append(header, content);
    return section;
  }

  function refreshExplanation() {
    const node = state.nodes.get(state.selected);
    if (node) body.querySelector('.explain')?.replaceWith(explanation(node));
  }

  async function loadExplanations() {
    const commit = state.project?.commit;
    if (!commit) return;
    const { answers } = await api('/api/explanations', { commit });
    if (commit !== state.project?.commit) return;
    state.explanations.clear();
    for (const item of answers) {
      if (state.nodes.has(item.node) && state.nodes.get(item.node).type !== 'Feature' && item.answer.commit === commit) state.explanations.set(item.node, item);
    }
    refreshExplanation();
  }

  function explain(node, button, refresh) {
    const commit = state.project.commit;
    return runModelWork('explain', refresh ? '更新節點說明中' : '正在產生說明', async () => {
      const result = await api('/api/explain', { node: node.id, commit, ...modelSelection(state), ...(refresh ? { refresh: true } : {}) });
      if (result.answer.commit !== state.project?.commit) throw new Error('說明版本已改變，未套用更新');
      state.explanations.set(node.id, result);
      refreshExplanation();
      notify(refresh ? '節點說明已更新' : '說明已完成');
    }, button);
  }

  function graph(flow) {
    const box = el('div', '', 'graph'), list = el('div', '', 'more-peers');
    box.append(renderFlow(flow, state.layers.paths, peer => {
      if (peer.more) {
        list.replaceChildren(...peer.more.map(node => link(node)));
        list.firstChild.focus();
      } else if (!peer.self) select(peer.id, state.feature);
    }), list);
    return box;
  }
  function link(node) {
    const button = actionButton(titleOf(node), () => select(node.id, state.feature), 'sym');
    button.title = node.path;
    return button;
  }

  let clearSelection;
  function featurePanel(node) {
    const row = state.layers.rows.get(node.id);
    const flow = featureFlow(row, state.project, state.files);
    let symbolFlow;
    const section = el('section', '');
    section.id = 'featureFlow';
    if (row.changed) section.append(el('p', '實作有變動，請更新功能地圖以重新查證。', 'flag'));
    const heading = el('div', '', 'flow-heading'), title = el('h4', '');
    clearSelection = () => choose(node.id, state.selected);
    const reset = actionButton('顯示完整流程', clearSelection, 'link');
    heading.append(title, reset);
    section.append(el('p', node.description), heading);
    const box = el('div', '', 'graph'), card = el('section', '', 'selection-card');
    if (flow.sections.length) {
      box.addEventListener('keydown', event => {
        const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
        if (!step || !event.target.matches('.nd')) return;
        event.preventDefault();
        const blocks = [...box.querySelectorAll('.nd')];
        blocks[blocks.indexOf(event.target) + step]?.focus();
      });
      section.append(box);
    } else section.append(el('p', '目前版本沒有可確認的實作關係。'));
    section.append(card);
    function choose(id, focusId) {
      state.selected = id;
      const active = id !== node.id;
      const selected = state.nodes.get(id);
      const peers = active && neighborhood(selected, state.project, state.nodes);
      // The table can select a symbol even when the overview merges files.
      let view = flow;
      if (active) {
        if (flow.grouped && selected.type !== 'File') {
          symbolFlow ??= featureFlow(row, state.project, state.files, false);
          view = symbolFlow;
        }
        view = focusFlow(view, id, peers, state.project);
      }
      title.textContent = view.grouped ? '功能流程 · 依檔案合併' : '功能流程';
      reset.hidden = !active;
      if (view.sections.length) {
        box.replaceChildren(renderFlow(view, state.layers.paths, peer => {
          if (peer.id === state.selected) clearSelection();
          else choose(peer.id, peer.id);
        }));
        for (const block of box.querySelectorAll('.nd')) {
          block.setAttribute('aria-pressed', block.dataset.node === id);
        }
      }
      card.replaceChildren();
      card.hidden = !active;
      if (active) card.dataset.node = id;
      else delete card.dataset.node;
      if (active) nodePanel(selected, { card, peers, choose, row });
      if (focusId) {
        const fileId = state.files.get(state.nodes.get(focusId)?.path)?.id;
        const block = target => box.querySelector('[data-node="' + CSS.escape(target) + '"]');
        (block(focusId) || (view.grouped && fileId && block(fileId)) || box.querySelector('.nd'))?.focus();
      }
    }
    if (node.evidence?.length) {
      const citations = el('details', '', 'feature-sources');
      const commit = node.evidence_commit || state.project.commit;
      const heading = el('summary', '功能依據');
      if (commit !== state.project.commit) heading.append(version(commit, ' · 舊版 '));
      citations.append(heading);
      for (const item of node.evidence) citations.append(evidenceButton(item, commit));
      section.append(citations);
    }
    section.append(actionButton('詢問此功能', () => ask(node.id), 'btn brand flow-ask'));
    body.append(section);
    choose(state.selected);
  }

  async function readSnippet(node, code, history) {
    const ref = state.reference;
    const commit = ref?.commit || state.project.commit;
    const lines = state.project.files.find(file => file.path === node.path)?.line_count;
    if (!ref && !lines) { code.textContent = '沒有內容'; history.textContent = '—'; return; }
    const start = ref?.start || (node.type === 'File' ? 1 : node.line);
    const end = ref ? Math.min(ref.end, start + 39) : Math.min(lines, node.type === 'File' ? 16 : node.end_line, start + 39);
    const params = new URLSearchParams({ path: node.path, commit, start, end });
    try {
      const source = await api('/api/source?' + params);
      if (source.commit !== commit || source.path !== node.path || source.start !== start) throw new Error('來源位置不符');
      code.replaceChildren();
      source.text.split('\n').forEach((text, index) => {
        const line = el('span', '');
        line.append(el('i', start + index), text);
        code.append(line);
      });
    } catch (error) { code.textContent = error.message; }
    if (!code.isConnected || !node.id) return;
    try {
      const { segments } = await api('/api/source?' + params + '&history=1');
      history.replaceChildren();
      const commits = new Map(segments.map(item => [item.commit, item]));
      for (const item of [...commits.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 5)) {
        const row = el('li', '');
        row.append(version(item.commit), el('span', item.summary + ' · ' + item.date.slice(0, 10)));
        history.append(row);
      }
    } catch (error) { history.textContent = error.message; }
  }

  function nodePanel(node, selection) {
    const ref = state.reference;
    const source = el('details', '', 'src'), code = el('pre', '讀取中…'), history = el('ul', '讀取中…', 'hist');
    source.open = true;
    source.append(el('summary', node.path), code);
    const open = actionButton('開啟完整檔案', () => ref ? loadSource(ref.path, 1, ref.end, ref.commit, ref.start) : loadNodeSource(node), 'link');
    open.id = 'viewSource';
    if (!node.id) {
      body.append(version(ref.commit, ref.commit !== state.project.commit ? '歷史版本 · commit ' : 'commit '), source, open);
      readSnippet(node, code, history);
      return;
    }
    const flow = selection?.peers || neighborhood(node, state.project, state.nodes);
    const question = actionButton('詢問此節點', () => ask(node.id), 'btn brand');
    question.id = 'askNode';
    if (selection) {
      const { card, choose, row } = selection;
      const peerButton = peer => {
        const button = actionButton(titleOf(peer), () => {
          choose(peer.id);
          card.querySelector('h4').focus({ preventScroll: true });
        }, 'sym');
        button.classList.toggle('external', !row.implementations.has(peer.id));
        button.title = peer.path;
        return button;
      };
      const title = el('h4', titleOf(node));
      title.tabIndex = -1;
      card.append(title, el('div', node.path + (node.line ? ':' + node.line : ''), 'label'));
      for (const [label, peers] of [['被誰呼叫', flow.incoming], ['呼叫了誰', flow.outgoing]]) {
        const line = el('div', '', 'peers');
        line.append(el('span', label), ...(peers.length ? peers.map(peerButton) : ['—']));
        card.append(line);
      }
      const more = el('details', '', 'node-more');
      const tests = state.layers.testsFor(node.path, node.name);
      more.append(el('summary', '最近修改 · 測試 · 白話說明'), history, el('h4', '相關測試'),
        ...(tests?.size ? [...tests].map(peerButton) : [el('p', '未找到已連結的測試')]), explanation(node));
      source.querySelector('summary').textContent = '原始碼片段';
      card.append(source, open, more, question);
      readSnippet(node, code, history);
      return;
    }
    body.append(el('p', nodeTypeLabel(node) + ' · ' + node.path + (node.line ? ':' + node.line : ''), 'label'),
      ...(node.signature ? [el('code', node.signature)] : []),
      question, el('h4', '上下游'), graph(flow), el('h4', '相關測試'),
      ...(flow.tests.length ? flow.tests.map(link) : [el('p', '未找到已連結的測試')]),
      el('h4', '原始碼'), source, open, el('h4', '最近修改 · 此片段'), history);
    readSnippet(node, code, history);
  }

  function renderDetails() {
    const previous = body.querySelector('.selection-card[data-node]');
    const sameSelection = previous && previous.dataset.node === state.selected && state.feature;
    const expanded = sameSelection && previous.querySelector('.node-more').open;
    const scroll = sameSelection ? body.scrollTop : 0;
    clearSelection = null;
    body.replaceChildren();
    const node = state.nodes.get(state.selected) || (state.reference && { type: 'File', path: state.reference.path });
    if (!node) return;
    const feature = state.nodes.get(state.feature);
    const title = el('h3', titleOf(feature || node));
    title.id = 'detailTitle';
    body.append(title);
    if (feature) {
      featurePanel(feature);
      if (expanded) body.querySelector('.node-more').open = true;
    } else {
      nodePanel(node);
      if (node.id) body.append(explanation(node));
    }
    body.scrollTop = scroll;
  }
  return { renderDetails, loadExplanations, clearSelection: () => clearSelection?.() };
}

function enableResizing() {
  const handle = $('#detailResize'), shell = $('#appShell');
  const key = 'repolore.detailWidth';
  let width = 520;
  function resize(value) {
    width = Math.min(900, Math.max(420, Math.round(value)));
    shell.style.setProperty('--detail-width', width + 'px');
    handle.setAttribute('aria-valuenow', width);
  }
  function save() {
    try { localStorage.setItem(key, width); } catch { /* Storage may be disabled. */ }
  }
  try { resize(Number(localStorage.getItem(key)) || width); } catch { resize(width); }
  handle.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    resize(width + (event.key === 'ArrowLeft' ? 20 : -20));
    save();
  });
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    handle.setPointerCapture(event.pointerId);
    shell.classList.add('resizing');
  });
  handle.addEventListener('pointermove', event => {
    if (handle.hasPointerCapture(event.pointerId)) resize(shell.getBoundingClientRect().right - event.clientX);
  });
  handle.addEventListener('lostpointercapture', () => {
    shell.classList.remove('resizing');
    save();
  });
}
