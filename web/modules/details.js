import { $, types, edgeNames, textElement, actionButton } from './dom.js';
import { markdown, uniqueEvidence } from './formatting.js';
import { modelSelection } from './models.js';

export function createDetails({ state, api, runBusy, notify, setBusy, titleOf, featureFiles, fileNode, allNodes, evidenceButton, loadNodeSource, chooseNode }) {
  function renderDetails() {
    const node = state.nodes.get(state.selected), project = state.project; if (!project) return;
    $('#detailTitle').textContent = node ? titleOf(node) : project.name; $('#detailKind').textContent = node ? (types[node.type] || '節點') + '說明' : '專案說明';
    const feature = node?.type === 'Feature' ? node : state.nodes.get(state.feature);
    $('#detailContext').textContent = [project.name, feature && feature.id !== node?.id ? titleOf(feature) : null].filter(Boolean).join(' / ');
    $('#detailSummary').textContent = node?.description || '';
    $('#nodeStatus').textContent = node?.type === 'Feature' ? '功能候選 · 推論' : node ? '來源可確認 · 說明須查證' : '專案';
    $('#detailDescription').textContent = node?.path || '';
    $('#detailCommit').textContent = project.commit?.slice(0, 12) || ''; $('#detailCommit').title = project.commit || '';
    const evidence = node?.evidence || (node ? [{ path: node.path, start: node.line, end: node.end_line }] : project.overview?.evidence || []);
    $('#flowList').replaceChildren(...uniqueEvidence(evidence).map(item => evidenceButton(item, project.commit)));
    const files = node?.type === 'Feature' ? featureFiles(node) : node ? [fileNode(node.path)].filter(Boolean) : allNodes().filter(item => item.type === 'File');
    $('#sourceCount').textContent = files.length + ' 份檔案'; $('#sourceList').replaceChildren();
    for (const file of files) { const button = actionButton(file.path, () => loadNodeSource(file), 'source-row'); button.setAttribute('aria-label', '查看 ' + file.path); $('#sourceList').append(button); }
    $('#viewSource').hidden = !node || node.type === 'Feature'; $('#retryExplanation').hidden = true; $('#nodeExplanation').replaceChildren();
    const answer = node ? state.explanations.get(project.commit + ':' + node.id) : project.overview;
    if (answer) {
      markdown($('#nodeExplanation'), answer.summary);
      // Keep the original source-backed prose; section controls only change presentation.
      const explanation = $('#nodeExplanation'); let section = null;
      for (const element of [...explanation.children]) {
        const heading = /^H[1-6]$/.test(element.tagName) || element.tagName === 'P' && element.firstElementChild?.tagName === 'STRONG';
        if (heading) {
          const title = /^H[1-6]$/.test(element.tagName) ? element.textContent : element.firstElementChild.textContent;
          section = document.createElement('section'); section.className = 'explanation-section';
          section.append(textElement('h3', title)); explanation.insertBefore(section, element);
          if (/^H[1-6]$/.test(element.tagName)) { element.remove(); continue; }
          element.firstElementChild.remove();
          while (element.firstChild && (element.firstChild.nodeName === 'BR' || element.firstChild.nodeType === Node.TEXT_NODE && !element.firstChild.textContent.trim())) element.firstChild.remove();
          if (!element.textContent.trim()) { element.remove(); continue; }
        }
        if (section) section.append(element);
      }
      if (answer.risks?.length) { $('#nodeExplanation').append(textElement('h3', '限制與待確認')); answer.risks.forEach(risk => $('#nodeExplanation').append(textElement('p', risk))); }
      // Link only exact ranges already present in the validated answer, including
      // plain-text citations from models and earlier cached prose.
      const references = new Map(uniqueEvidence(answer.evidence || []).flatMap(item =>
        [item.path + ':' + item.start + '–' + item.end, item.path + ':' + item.start + '-' + item.end].map(key => [key, item])));
      const citationButton = item => { const button = evidenceButton(item, answer.commit); button.classList.add('inline-evidence'); return button; };
      for (const code of $('#nodeExplanation').querySelectorAll('code')) {
        if (code.closest('pre')) continue;
        const item = references.get(code.textContent);
        if (item) code.replaceWith(citationButton(item));
      }
      if (references.size) {
        const keys = [...references.keys()].sort((a, b) => b.length - a.length).map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const pattern = new RegExp('(?<![\\p{L}\\p{N}_./\\\\-])(?:' + keys.join('|') + ')(?![\\p{L}\\p{N}_./\\\\–-])', 'gu');
        const walker = document.createTreeWalker($('#nodeExplanation'), NodeFilter.SHOW_TEXT), texts = [];
        while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('pre,code,button')) texts.push(walker.currentNode);
        for (const text of texts) {
          const matches = [...text.textContent.matchAll(pattern)]; if (!matches.length) continue;
          const fragment = document.createDocumentFragment(); let start = 0;
          for (const match of matches) {
            fragment.append(document.createTextNode(text.textContent.slice(start, match.index)), citationButton(references.get(match[0])));
            start = match.index + match[0].length;
          }
          fragment.append(document.createTextNode(text.textContent.slice(start))); text.replaceWith(fragment);
        }
      }
      $('#flowList').replaceChildren(...uniqueEvidence([...(answer.evidence || []), ...evidence]).map(item => evidenceButton(item, answer.commit)));
    }
    else if (node?.type === 'Feature') { if (!node.description) markdown($('#nodeExplanation'), '尚未取得此版本的功能說明。'); $('#retryExplanation').hidden = false; }
    else if (node && node.type !== 'Feature') { $('#nodeExplanation').append(textElement('p', state.busy ? '等待目前分析完成後，可載入此節點說明。' : '尚未取得此版本的用途與流程說明。')); $('#retryExplanation').hidden = false; }
    // Suppress only an exact introduction already present in the rendered prose.
    const introduction = (node?.description || '').trim();
    $('#detailSummary').hidden = Boolean(introduction && $('#nodeExplanation').textContent.includes(introduction));
    $('#sourcePairingNotice').hidden = !answer || !$('#flowList').children.length || Boolean($('#nodeExplanation .inline-evidence'));
    $('#relatedCalls').replaceChildren();
    const related = (project.edges || []).filter(edge => ['CALLS', 'IMPORTS', 'HANDLES', 'READS', 'WRITES', 'TESTS'].includes(edge.type) && (edge.source === node?.id || edge.target === node?.id));
    if (related.length) {
      $('#relatedCalls').append(textElement('h3', '相關關係'));
      for (const edge of related) { const target = state.nodes.get(edge.source === node.id ? edge.target : edge.source); if (target) $('#relatedCalls').append(actionButton((edge.source === node.id ? '' : '被') + edgeNames[edge.type] + ' · ' + titleOf(target), () => chooseNode(target.id), 'source-row')); }
    }
    setBusy(state.busy);
  }
  function hasMissingExplanations() {
    return allNodes().some(node => !state.explanations.has(state.project.commit + ':' + node.id));
  }
  function updateExplanationStatus() {
    if (!state.project) return;
    $('#indexButton').textContent = state.project.needs_index ? '重試索引與概述' : hasMissingExplanations() ? '重試未完成說明' : '重新分析概述';
  }
  async function loadExplanation(node, commit, selection = modelSelection(state)) {
    const key = commit + ':' + node.id;
    if (state.explanations.has(key)) return;
    const result = await api('/api/explain', { node: node.id, commit, ...selection });
    state.explanations.set(key, result.answer);
    if (state.panelOpen && state.selected === node.id && state.project.commit === commit) renderDetails();
  }
  async function prepareExplanations() {
    const project = state.project;
    if (!project?.overview || project.commit !== project.head) return;
    const nodes = allNodes(), commit = project.commit, failures = [], selection = modelSelection(state);
    const batchSize = Number.isInteger(project.explanation_batch_size) ? Math.max(1, Math.min(5, project.explanation_batch_size)) : 1;
    let complete = nodes.filter(node => state.explanations.has(commit + ':' + node.id)).length;
    const groups = new Map();
    for (const node of nodes) {
      if (state.explanations.has(commit + ':' + node.id)) continue;
      if (!groups.has(node.path)) groups.set(node.path, []);
      groups.get(node.path).push(node);
    }
    for (const group of groups.values()) {
      let remaining = group.map(node => node.id);
      while (remaining.length) {
        const batch = remaining.slice(0, batchSize);
        notify('準備節點說明 ' + complete + ' / ' + nodes.length + ' · ' + titleOf(state.nodes.get(batch[0])));
        try {
          if (batchSize === 1) {
            await loadExplanation(state.nodes.get(batch[0]), commit, selection);
            complete++; remaining.shift(); continue;
          }
          const result = await api('/api/explain', { nodes: batch, commit, ...selection });
          const pending = new Set(result.pending || []);
          if (batch.every(id => pending.has(id))) throw new Error('批次說明未回傳處理結果，可重試。');
          for (const id of batch) {
            const item = result.answers?.find(answer => answer.node === id);
            if (item?.answer?.commit === commit) {
              state.explanations.set(commit + ':' + id, item.answer); complete++;
            } else if (pending.has(id)) continue;
            else failures.push(result.errors?.find(error => error.node === id)?.error || '節點說明未完成，可重試。');
          }
          remaining = remaining.filter(id => !batch.includes(id) || pending.has(id));
          if (state.panelOpen) renderDetails();
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          failures.push(...batch.map(() => error.message));
          remaining = remaining.filter(id => !batch.includes(id));
        }
      }
    }
    const progress = '節點說明 ' + complete + ' / ' + nodes.length;
    notify(failures.length ? progress + ' · ' + failures.length + ' 個未完成，可重試。' + failures[0] : progress + ' · 已完成', Boolean(failures.length));
    $('#cacheState').textContent = (project.needs_index ? '部分索引待完成 · ' : '目前版本 · ') + progress;
    updateExplanationStatus();
    if (state.panelOpen) renderDetails();
  }
  async function explainNode(node) {
    const commit = state.project.commit, key = commit + ':' + node.id; if (state.explanations.has(key)) return;
    await runBusy('分析用途與流程中', async () => {
      $('#nodeExplanation').replaceChildren(textElement('p', '分析用途與流程中…'));
      try { await loadExplanation(node, commit); updateExplanationStatus(); notify('說明已完成'); }
      catch (error) { if (error.name === 'AbortError') throw error; if (state.selected === node.id && state.project?.commit === commit) { $('#nodeExplanation').replaceChildren(textElement('p', '說明尚未完成，可重試或查看來源。')); $('#retryExplanation').hidden = false; } throw error; }
    });
    if (state.selected !== node.id && state.panelOpen) renderDetails();
  }
  return { renderDetails, explainNode, prepareExplanations, hasMissingExplanations, updateExplanationStatus };
}
