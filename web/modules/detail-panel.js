import { $, actionButton, textElement as el, nodeTypeLabel } from './dom.js';
import { modelSelection } from './models.js';
import { featureFlow, neighborhood, renderFlow } from './flow-graph.js';
import { impactItems } from './graph-data.js';

export function createDetails({ state, api, runModelWork, notify, titleOf, select, ask, loadNodeSource, renderAnswer, evidenceButton }) {
  const body = $('.detail-body');

  function explanation(node) {
    const item = state.explanations.get(node.id);
    const section = el('section', '', 'explain');
    const header = el('div', '', 'label');
    header.append(el('strong', '白話說明'));
    const content = el('div', '');
    content.id = node.type === 'Feature' ? 'featureDescription' : 'nodeExplanation';
    if (item) {
      const origin = item.generated_commit || item.answer.commit;
      const model = item.model || ({ rules: '本機規則', derived: '本機衍生' }[item.provenance] || '模型未記錄');
      header.append(el('span', '生成於 ' + origin.slice(0, 12) + ' · ' + model));
      if (item.source_changed || item.answer.commit !== state.project.commit || node.implementation_changed ||
          state.layers.paths.has(node.path) && origin !== state.project.commit) header.append(el('span', '來源已變動', 'flag'));
      renderAnswer(item.answer, content);
    } else {
      header.append(el('span', '尚未產生'));
      content.append(el('p', 'Codex 會讀取相關片段，說明用途、輸入、輸出與流程。'));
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
    if (node && !state.impact) body.querySelector('.explain')?.replaceWith(explanation(node));
  }

  async function loadExplanations() {
    const commit = state.project?.commit;
    if (!commit) return;
    const { answers } = await api('/api/explanations', { commit });
    if (commit !== state.project?.commit) return;
    state.explanations.clear();
    for (const item of answers) {
      if (state.nodes.has(item.node) && item.answer.commit === commit) state.explanations.set(item.node, item);
    }
    refreshExplanation();
  }

  function explain(node, button, refresh) {
    const commit = state.project.commit;
    return runModelWork(refresh ? '更新節點說明中' : '正在產生說明', async () => {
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

  function featurePanel(node) {
    const row = state.layers.rows.get(node.id);
    const flow = featureFlow(row, state.project, state.files);
    const section = el('section', '');
    section.id = 'featureFlow';
    if (row.changed) section.append(el('p', '實作有變動，請更新功能地圖以重新查證。', 'flag'));
    section.append(el('p', node.description), el('h4', flow.grouped ? '功能流程 · 依檔案合併' : '功能流程'));
    if (flow.sections.length) section.append(graph(flow));
    else section.append(el('p', '目前版本沒有可確認的實作關係。'));
    if (node.evidence?.length) {
      const citations = el('details', '', 'feature-sources');
      const commit = node.evidence_commit || state.project.commit;
      citations.append(el('summary', '功能依據 · ' + commit.slice(0, 12)));
      for (const item of node.evidence) citations.append(evidenceButton(item, commit));
      section.append(citations);
    }
    section.append(actionButton('就這個功能提問', ask, 'btn brand flow-ask'));
    body.append(section);
  }

  async function readSnippet(node, code, history) {
    const { commit, files } = state.project;
    const lines = files.find(file => file.path === node.path)?.line_count;
    if (!lines) { code.textContent = '沒有內容'; history.textContent = '—'; return; }
    const start = node.type === 'File' ? 1 : node.line;
    const end = Math.min(lines, node.type === 'File' ? 16 : node.end_line, start + 39);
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
    if (!code.isConnected) return;
    try {
      const { segments } = await api('/api/source?' + params + '&history=1');
      history.replaceChildren();
      const commits = new Map(segments.map(item => [item.commit, item]));
      for (const item of [...commits.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 5)) {
        const row = el('li', '');
        row.append(el('code', item.commit.slice(0, 7)), el('span', item.summary + ' · ' + item.date.slice(0, 10)));
        history.append(row);
      }
    } catch (error) { history.textContent = error.message; }
  }

  function nodePanel(node) {
    const flow = neighborhood(node, state.project, state.nodes);
    const source = el('details', '', 'src'), code = el('pre', '讀取中…'), history = el('ul', '讀取中…', 'hist');
    source.open = true;
    source.append(el('summary', node.path), code);
    const open = actionButton('開啟完整檔案', () => loadNodeSource(node), 'link');
    open.id = 'viewSource';
    const question = actionButton('詢問此節點', ask, 'btn brand');
    question.id = 'askNode';
    body.append(el('p', nodeTypeLabel(node) + ' · ' + node.path + (node.line ? ':' + node.line : ''), 'label'),
      ...(node.signature ? [el('code', node.signature)] : []),
      question, el('h4', '上下游'), graph(flow), el('h4', '相關測試'),
      ...(flow.tests.length ? flow.tests.map(link) : [el('p', '未找到已連結的測試')]),
      el('h4', '原始碼'), source, open, el('h4', '最近修改 · 此片段'), history);
    readSnippet(node, code, history);
  }

  function renderDetails() {
    body.replaceChildren();
    body.scrollTop = 0;
    if (state.impact) {
      const answer = state.impact.answer;
      body.append(el('h3', '回答影響範圍'));
      for (const item of impactItems(answer, state.project, state.nodes)) {
        body.append(el('h4', item.classification), item.node ? link(state.nodes.get(item.node)) : el('code', item.path),
          el('p', item.reason), el('p', item.location));
        for (const ref of item.evidence || []) body.append(evidenceButton(ref, answer.commit));
      }
      for (const item of answer.additions || []) body.append(el('h4', '建議新增'), el('code', item.path), el('p', item.reason));
      return;
    }
    const node = state.nodes.get(state.selected);
    if (!node) return;
    const feature = state.nodes.get(state.feature);
    if (feature && feature !== node) body.append(actionButton('‹ ' + feature.name, () => select(feature.id), 'link'));
    const title = el('h3', titleOf(node));
    title.id = 'detailTitle';
    body.append(title);
    if (node.type === 'Feature') featurePanel(node);
    else nodePanel(node);
    body.append(explanation(node));
  }
  return { renderDetails, loadExplanations };
}
