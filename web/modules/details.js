import { $, types, edgeNames, textElement, actionButton } from './dom.js';
import { markdown, uniqueEvidence } from './formatting.js';
import { modelSelection, effortLabel } from './models.js';

export function createDetails({ state, api, runBusy, notify, setBusy, titleOf, featureFiles, fileNode, allNodes, evidenceButton, renderClaim, refreshFlow, loadNodeSource, chooseNode }) {
  function renderDetails() {
    const node = state.nodes.get(state.selected), project = state.project; if (!project) return;
    $('#detailTitle').textContent = node ? titleOf(node) : project.name; $('#detailKind').textContent = node ? (types[node.type] || '節點') + '說明' : '專案說明';
    const feature = node?.type === 'Feature' ? node : state.nodes.get(state.feature);
    $('#detailContext').textContent = [project.name, feature && feature.id !== node?.id ? titleOf(feature) : null].filter(Boolean).join(' / ');
    $('#detailSummary').textContent = node?.description || '';
    const preparation = node && state.explanationStates?.get(project.commit + ':' + node.id);
    const cached = node && state.explanations.get(project.commit + ':' + node.id);
    $('#nodeStatus').textContent = preparation?.status === 'refreshing' ? '更新中 · 舊說明仍可閱讀' : preparation?.status === 'refresh_failed' ? '更新失敗 · 已保留舊說明，可重試' : cached ? !cached.reading ? '舊說明可讀 · 尚未驗證目前閱讀格式' : '目前格式已驗證 · ' + (cached.reading.claims?.some(c => c.flow) ? '查證範圍見各項結論' : '尚無可支持的逐步流程') : preparation?.status === 'failed' ? '說明失敗 · 可重試' : preparation?.status === 'processing' ? '說明分析中' : preparation?.status === 'queued' ? '已排隊 · 等待本回合結果或後續優先準備' : node ? '說明尚未準備' : '專案';
    $('#detailDescription').textContent = node?.path || '';
    $('#detailCommit').textContent = project.commit?.slice(0, 12) || ''; $('#detailCommit').title = project.commit || '';
    const evidence = node?.evidence || (node ? [{ path: node.path, start: node.line, end: node.end_line }] : project.overview?.evidence || []);
    $('#flowList').replaceChildren(...uniqueEvidence(evidence).map(item => evidenceButton(item, project.commit)));
    const files = node?.type === 'Feature' ? featureFiles(node) : node ? [fileNode(node.path)].filter(Boolean) : allNodes().filter(item => item.type === 'File');
    $('#sourceCount').textContent = files.length + ' 份檔案'; $('#sourceList').replaceChildren();
    for (const file of files) { const button = actionButton(file.path, () => loadNodeSource(file), 'source-row'); button.setAttribute('aria-label', '查看 ' + file.path); $('#sourceList').append(button); }
    $('#viewSource').hidden = !node || node.type === 'Feature'; $('#retryExplanation').hidden = true; $('#nodeExplanation').replaceChildren();
    const answer = node ? state.explanations.get(project.commit + ':' + node.id) : project.overview;
    if (answer && node && project.explanation_refresh) { $('#retryExplanation').hidden = false; $('#retryExplanation').textContent = '更新此節點說明'; }
    else $('#retryExplanation').textContent = '重試說明';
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
      const citations = new Map();
      for (const claim of answer.reading?.claims || answer.claims || []) $('#nodeExplanation').append(renderClaim(claim, answer.commit, claim.text.trim() !== answer.summary.trim(), citations));
      if (answer.generation) $('#nodeExplanation').append(textElement('p', '模型：' + (answer.generation.model || '預設') + ' · 推理：' + effortLabel(answer.generation.reasoning_effort), 'answer-model'));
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
    else if (node && node.type !== 'Feature') { $('#nodeExplanation').append(textElement('p', preparation?.error || (state.busy ? '等待目前分析完成後，可載入此節點說明。' : '尚未取得此版本的用途與流程說明。'))); $('#retryExplanation').hidden = false; }
    // Suppress only an exact introduction already present in the rendered prose.
    const introduction = (node?.description || '').trim();
    $('#detailSummary').hidden = Boolean(answer || introduction && $('#nodeExplanation').textContent.includes(introduction));
    $('#sourcePairingNotice').hidden = !answer || !$('#flowList').children.length || Boolean($('#nodeExplanation .inline-evidence')) || Boolean(answer.reading?.claims?.some(c => c.flow));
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
    $('#indexButton').textContent = state.project.needs_index ? '重試索引與概述' : hasMissingExplanations() ? '重試未完成說明' : state.project.coverage?.state === 'partial' ? '重試部分解析' : '重新分析概述';
  }
  async function loadExplanation(node, commit, selection = modelSelection(state), refresh = false) {
    const key = commit + ':' + node.id;
    if (state.explanations.has(key) && !refresh) return;
    const result = await api('/api/explain', { node: node.id, commit, ...selection, ...(refresh ? { refresh: true } : {}) });
    if (result.answer.commit !== commit || state.project?.commit !== commit) throw new Error('說明版本已改變，未套用更新');
    state.explanations.set(key, { ...result.answer, generation: { model: result.model, reasoning_effort: result.reasoning_effort } });
    if (state.panelOpen && state.selected === node.id && state.project.commit === commit) renderDetails();
  }
  async function prepareExplanations() {
    const project = state.project;
    if (!project?.overview || project.commit !== project.head) return;
    if (project.preparation_version === 1) return prepareSourceGroups(project);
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
  async function prepareSourceGroups(project) {
    const epoch = state.navigationEpoch, commit = project.commit, started = performance.now();
    const selection = modelSelection(state);
    const failures = new Map(), failedAttempts = new Map();
    state.explanationStates = new Map(project.nodes.map(node => [commit + ':' + node.id, { status: 'pending' }]));
    let next = [];
    const valid = () => epoch === state.navigationEpoch && state.project?.commit === commit;
    const receive = result => {
      if (!valid()) { const error = new Error('專案已切換'); error.name = 'AbortError'; throw error; }
      const selectedKey = commit + ':' + state.selected;
      const previousAnswer = state.explanations.get(selectedKey), previousStatus = state.explanationStates.get(selectedKey)?.status;
      for (const item of result.answers || []) if (item.answer?.commit === commit) { state.explanations.set(commit + ':' + item.node, { ...item.answer, generation: { model: item.model, reasoning_effort: item.reasoning_effort } }); failures.delete(item.node); state.explanationStates.set(commit + ':' + item.node, { status: 'complete' }); }
      for (const item of result.errors || []) { failures.set(item.node, item.error); failedAttempts.set(item.node, (failedAttempts.get(item.node) || 0) + 1); state.explanationStates.set(commit + ':' + item.node, { status: 'failed', error: item.error }); }
      next = result.next || [];
      const complete = project.nodes.filter(node => state.explanations.has(commit + ':' + node.id)).length;
      const status = '節點說明 ' + complete + ' / ' + project.nodes.length + ' · ' + failures.size + ' 個失敗 · ' + (project.nodes.length - complete - failures.size) + ' 個待處理 · 已用 ' + Math.floor((performance.now() - started) / 1000) + ' 秒';
      $('#cacheState').textContent = status;
      if (!state.busy) notify(status);
      if (state.panelOpen && (previousAnswer !== state.explanations.get(selectedKey) || previousStatus !== state.explanationStates.get(selectedKey)?.status)) renderDetails();
      updateExplanationStatus();
      refreshFlow();
    };
    receive(await api('/api/prepare', { commit, cached_only: true }));
    while (valid() && project.nodes.some(node => !state.explanations.has(commit + ':' + node.id) && (failedAttempts.get(node.id) || 0) < 2)) {
      if (state.foregroundWork) await state.foregroundWork;
      if (!valid()) return;
      for (const id of next) if ((failedAttempts.get(id) || 0) < 2) state.explanationStates.set(commit + ':' + id, { status: 'queued' });
      if (state.panelOpen && !state.explanations.has(commit + ':' + state.selected)) renderDetails();
      const priority = project.preparation_priority && state.selected ? { priority_node: state.selected } : {};
      const turn = api('/api/prepare', { commit, exclude: [...failures.keys()].filter(id => failedAttempts.get(id) >= 2), ...priority, ...selection });
      state.preparationTurn = turn;
      if (!state.busy) notify('說明準備中 · 已完成內容可閱讀，也可先提問；選取節點若仍未完成，於本回合後優先處理。');
      let result;
      try { result = await turn; receive(result); }
      finally { if (state.preparationTurn === turn) state.preparationTurn = null; }
      const pending = state.chats.find(entry => entry.status === 'pending');
      if (pending?.element) pending.element.querySelector('.pending-answer').lastChild.textContent = '正在分析…';
      if (!(result.attempted || []).length) break;
      // Allow queued user input to claim the next model turn.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!valid()) return;
    const complete = project.nodes.filter(node => state.explanations.has(commit + ':' + node.id)).length;
    const status = '節點說明 ' + complete + ' / ' + project.nodes.length + (complete === project.nodes.length ? ' · 已完成' : ' · 未完成，可重試');
    $('#cacheState').textContent = status;
    if (!state.busy) notify(status, complete !== project.nodes.length);
    state.preparationResult = { complete, total: project.nodes.length, failed: failures.size, seconds: (performance.now() - started) / 1000 };
    updateExplanationStatus();
  }
  async function refreshExplanation(node) {
    if (state.busy || !state.project.explanation_refresh) return;
    const commit = state.project.commit, key = commit + ':' + node.id, epoch = state.navigationEpoch;
    const selection = modelSelection(state);
    state.explanationStates ||= new Map();
    state.explanationStates.set(key, {status:'refreshing'}); renderDetails();
    const work = runBusy('更新節點說明中', async () => {
      try {
        if (state.preparationTurn) await state.preparationTurn;
        if (epoch !== state.navigationEpoch || commit !== state.project?.commit) return;
        await loadExplanation(node, commit, selection, true);
        state.explanationStates.set(key, {status:'complete'}); notify('節點說明已更新'); refreshFlow();
      } catch (error) {
        if (epoch === state.navigationEpoch) state.explanationStates.set(key, {status:'refresh_failed',error:error.message});
        throw error;
      } finally { if (epoch === state.navigationEpoch && state.panelOpen) renderDetails(); }
    });
    state.foregroundWork = work;
    try { await work; } finally { if (state.foregroundWork === work) state.foregroundWork = null; }
  }
  async function explainNode(node) {
    const commit = state.project.commit, key = commit + ':' + node.id; if (state.explanations.has(key)) return;
    if (state.preparing) { state.explanationStates?.set(key, { status: 'queued' }); renderDetails(); $('#nodeExplanation').append(textElement('p', '已要求優先準備；本回合若尚未完成此節點，會在前景問答之後優先處理。可先閱讀來源，完成後自動顯示說明。')); return; }
    await runBusy('分析用途與流程中', async () => {
      $('#nodeExplanation').replaceChildren(textElement('p', '分析用途與流程中…'));
      try { await loadExplanation(node, commit); updateExplanationStatus(); notify('說明已完成'); }
      catch (error) { if (error.name === 'AbortError') throw error; if (state.selected === node.id && state.project?.commit === commit) { $('#nodeExplanation').replaceChildren(textElement('p', '說明尚未完成，可重試或查看來源。')); $('#retryExplanation').hidden = false; } throw error; }
    });
    if (state.selected !== node.id && state.panelOpen) renderDetails();
  }
  return { renderDetails, explainNode, refreshExplanation, prepareExplanations, hasMissingExplanations, updateExplanationStatus };
}
