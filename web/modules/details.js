import { $, types, edgeNames, textElement, actionButton } from './dom.js';
import { markdown, uniqueEvidence } from './formatting.js';
import { modelSelection, effortLabel } from './models.js';
import { suggestedQuestions } from './chat.js';

export function createDetails({ state, preparation, api, runBusy, notify, setBusy, titleOf, featureFiles, fileNode, allNodes, evidenceButton, renderClaim, refreshFlow, loadNodeSource, chooseNode, askQuestion }) {
  const { prepareExplanations, hasMissingExplanations } = preparation;
  const nextQuestions = textElement('section', '', 'detail-next-questions');
  nextQuestions.id = 'detailNextQuestions';
  $('#implementationSources').before(nextQuestions);
  function renderDetails() {
    const node = state.nodes.get(state.selected), project = state.project; if (!project) return;
    $('#detailTitle').textContent = node ? titleOf(node) : project.name; $('#detailKind').textContent = node ? (types[node.type] || '節點') + '說明' : '專案說明';
    const feature = node?.type === 'Feature' ? node : state.nodes.get(state.feature);
    $('#detailContext').textContent = [project.name, feature && feature.id !== node?.id ? titleOf(feature) : null].filter(Boolean).join(' / ');
    $('#detailSummary').textContent = node?.description || '';
    const nodePreparation = node && preparation.states?.get(project.commit + ':' + node.id);
    const cached = node && state.explanations.get(project.commit + ':' + node.id);
    $('#nodeStatus').textContent = nodePreparation?.status === 'refreshing' ? '更新中 · 舊說明仍可閱讀' : nodePreparation?.status === 'refresh_failed' ? '更新失敗 · 已保留舊說明，可重試' : cached ? cached.reading?.version !== 1 ? '既有說明可讀 · 可更新查證細節' : '說明已就緒 · ' + (node?.type === 'Feature' && !cached.reading.claims?.some(c => c.flow) ? '目前資料不足以列出逐步流程' : '可展開各項依據查證') : nodePreparation?.status === 'failed' ? '說明失敗 · 可重試' : nodePreparation?.status === 'processing' ? '正在準備說明，可先閱讀既有來源' : nodePreparation?.status === 'queued' ? '已排隊 · 目前分析完成後優先準備' : node ? '說明尚未準備' : '專案';
    $('#nodeStatus').title = cached ? cached.reading?.version === 1 ? '目前閱讀格式已驗證；來源支持範圍見各項結論，不代表已執行程式。' : '舊格式說明仍保留，來源類型及逐步配對尚待更新。' : '';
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
      const supporting = document.createElement('details'); supporting.className = 'supporting-claims';
      supporting.append(textElement('summary', '補充說明與逐項依據'));
      // Existing structured summaries already contain the full flow. Preserve
      // their additional claims without presenting the same flow a second time.
      const completeSummary = /(?:\*\*|#{1,6}\s*)[^\n]*流程|^\s*\d+[.、]\s+/m.test(answer.summary);
      let flowList;
      for (const claim of answer.reading?.claims || answer.claims || []) {
        const same = answer.summary.includes(claim.text.trim());
        if (claim.flow && !completeSummary && !same) {
          if (!flowList) {
            flowList = document.createElement('ol'); flowList.className = 'explanation-flow';
            $('#nodeExplanation').append(textElement('h3', '如何運作'), flowList);
          }
          const step = document.createElement('li'); step.append(renderClaim(claim, answer.commit, true, citations));
          flowList.append(step); continue;
        }
        const target = completeSummary && !same && claim.status !== 'Unresolved' ? supporting : $('#nodeExplanation');
        target.append(renderClaim(claim, answer.commit, !same, citations));
      }
      if (supporting.children.length > 1) $('#nodeExplanation').append(supporting);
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
      const cited = new Set([...$('#nodeExplanation').querySelectorAll('[data-evidence]')].map(item => item.dataset.evidence));
      $('#flowList').replaceChildren(...uniqueEvidence([...(answer.evidence || []), ...evidence])
        .filter(item => !cited.has([answer.commit, item.path, item.start, item.end].join(':'))).map(item => evidenceButton(item, answer.commit)));
    }
    else if (node?.type === 'Feature') { if (!node.description) markdown($('#nodeExplanation'), '尚未取得此版本的功能說明。'); $('#retryExplanation').hidden = false; }
    else if (node && node.type !== 'Feature') { $('#nodeExplanation').append(textElement('p', nodePreparation?.error || (state.busy ? '等待目前分析完成後，可載入此節點說明。' : '尚未取得此版本的用途與流程說明。'))); $('#retryExplanation').hidden = false; }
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
    nextQuestions.replaceChildren(); nextQuestions.hidden = !askQuestion;
    if (askQuestion) {
      nextQuestions.append(textElement('h3', '接著想了解什麼？'), textElement('p', '帶著目前脈絡繼續問；點選只填入草稿，不會立即送出。', 'exploration-hint'));
      for (const question of suggestedQuestions(node, node ? titleOf(node) : project.name)) {
        nextQuestions.append(actionButton(question, () => askQuestion(question), 'detail-question'));
      }
    }
    setBusy(state.busy);
  }
  function updateExplanationStatus() {
    if (!state.project) return;
    const answers = [...state.nodes.keys()].map(id => state.explanations.get(state.project.commit + ':' + id)).filter(Boolean);
    const verified = answers.filter(answer => answer.reading?.version === 1).length;
    const features = [...state.nodes.values()].filter(node => node.type === 'Feature');
    const missingFlows = features.filter(node => !state.explanations.get(state.project.commit + ':' + node.id)?.reading?.claims?.some(c => c.flow)).length;
    $('#readingState').textContent = (!features.length ? '尚無可辨識功能。' : missingFlows ? missingFlows + ' 項功能尚無逐步流程。' : '功能流程已可閱讀。') + ' 目前格式已驗證 ' + verified + ' / ' + state.nodes.size + ' · 舊格式待更新 ' + (answers.length - verified) + '；格式驗證不代表已執行。';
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
  async function refreshExplanation(node) {
    if (state.busy || !state.project.explanation_refresh) return;
    const commit = state.project.commit, key = commit + ':' + node.id, epoch = state.navigationEpoch;
    const selection = modelSelection(state);
    preparation.setNodeStatus(key, {status:'refreshing'}); renderDetails(); refreshFlow();
    const work = runBusy('更新節點說明中', async () => {
      try {
        if (preparation.currentTurn) await preparation.currentTurn;
        if (epoch !== state.navigationEpoch || commit !== state.project?.commit) return;
        await loadExplanation(node, commit, selection, true);
        preparation.setNodeStatus(key, {status:'complete'}); notify('節點說明已更新'); refreshFlow();
      } catch (error) {
        if (epoch === state.navigationEpoch) preparation.setNodeStatus(key, {status:'refresh_failed',error:error.message});
        throw error;
      } finally { if (epoch === state.navigationEpoch) { updateExplanationStatus(); refreshFlow(); if (state.panelOpen) renderDetails(); } }
    });
    state.foregroundWork = work;
    try { await work; } finally { if (state.foregroundWork === work) state.foregroundWork = null; }
  }
  async function explainNode(node) {
    const commit = state.project.commit, key = commit + ':' + node.id; if (state.explanations.has(key)) return;
    if (state.preparing) { if (preparation.states) preparation.setNodeStatus(key, { status: 'queued' }); renderDetails(); $('#nodeExplanation').append(textElement('p', '已要求優先準備；本回合若尚未完成此節點，會在前景問答之後優先處理。可先閱讀來源，完成後自動顯示說明。')); return; }
    await runBusy('分析用途與流程中', async () => {
      $('#nodeExplanation').replaceChildren(textElement('p', '分析用途與流程中…'));
      try { await loadExplanation(node, commit); updateExplanationStatus(); notify('說明已完成'); }
      catch (error) { if (error.name === 'AbortError') throw error; if (state.selected === node.id && state.project?.commit === commit) { $('#nodeExplanation').replaceChildren(textElement('p', '說明尚未完成，可重試或查看來源。')); $('#retryExplanation').hidden = false; } throw error; }
    });
    if (state.selected !== node.id && state.panelOpen) renderDetails();
  }
  return { renderDetails, loadExplanation, explainNode, refreshExplanation, prepareExplanations, hasMissingExplanations, updateExplanationStatus };
}
