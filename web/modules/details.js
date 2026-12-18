import { $, nodeTypeLabel, textElement, actionButton } from './dom.js';
import { nodeRelations } from './graph-data.js';
import { markdown, readingClaims, renderRisks, renderWarnings, uniqueEvidence, summaryHasFlow, summaryStatements } from './formatting.js';
import { modelSelection, effortLabel } from './models.js';
import { suggestedQuestions } from './chat.js';

export function createDetails({ state, api, runModelWork, notify, setBusy, titleOf, featureFiles, fileNode, allNodes, evidenceButton, renderClaim, hasDetailSelection, refreshFlow, loadNodeSource, chooseNode, askQuestion }) {
  const nextQuestions = textElement('details', '', 'detail-next-questions');
  nextQuestions.id = 'detailNextQuestions';
  $('#implementationSources').before(nextQuestions);
  function renderDetails() {
    const node = state.nodes.get(state.selected), project = state.project; if (!project) return;
    $('#detailTitle').textContent = node ? titleOf(node) : project.name; $('#detailKind').textContent = node ? nodeTypeLabel(node) + '說明' : '專案說明';
    const feature = node?.type === 'Feature' ? node : state.nodes.get(state.feature);
    $('#detailContext').textContent = [project.name, feature && feature.id !== node?.id ? titleOf(feature) : null].filter(Boolean).join(' / ');
    $('#detailSummary').textContent = node?.description || '';
    const status = node && state.explanationStates.get(project.commit + ':' + node.id);
    const cached = node && state.explanations.get(project.commit + ':' + node.id);
    $('#nodeStatus').textContent = status === 'refreshing' ? '更新中 · 舊說明仍可閱讀' : status === 'refresh_failed' ? '更新失敗 · 已保留舊說明，可重試' : cached ? cached.reading?.version !== 1 ? '既有說明可讀 · 查證細節待更新' : '說明已就緒' + (node?.type === 'Feature' && !cached.reading.claims?.some(c => c.flow) ? ' · 目前資料不足以列出逐步流程' : '') : status === 'failed' ? '說明失敗 · 可重試' : status === 'processing' ? '正在產生說明' : node ? '尚未產生說明' : '專案';
    $('#nodeStatus').title = cached ? cached.reading?.version === 1 ? '目前閱讀格式已驗證；來源支持範圍見各項結論，不代表已執行程式。' : '舊格式說明仍保留，來源類型及逐步配對尚待更新。' : '';
    $('#detailDescription').textContent = node?.path || '';
    $('#detailCommit').textContent = project.commit?.slice(0, 12) || ''; $('#detailCommit').title = project.commit || '';
    const evidence = node?.evidence || (node ? [{ path: node.path, start: node.line, end: node.end_line }] : project.overview?.evidence || []);
    const evidenceCommit = node ? node.evidence_commit || project.commit : project.overview?.commit || project.commit;
    $('#flowList').replaceChildren(...uniqueEvidence(evidence).map(item => evidenceButton(item, evidenceCommit)));
    if (node?.implementation_changed) $('#nodeStatus').prepend('實作有變動 · ');
    const files = node?.type === 'Feature' ? featureFiles(node) : node ? [fileNode(node.path)].filter(Boolean) : allNodes().filter(item => item.type === 'File');
    $('#sourceCount').textContent = files.length + ' 份檔案'; $('#sourceList').replaceChildren();
    for (const file of files) { const button = actionButton(file.path, () => loadNodeSource(file), 'source-row'); button.setAttribute('aria-label', '查看 ' + file.path); $('#sourceList').append(button); }
    $('#viewSource').hidden = !node || node.type === 'Feature'; $('#retryExplanation').hidden = !node; $('#nodeExplanation').replaceChildren();
    const answer = node ? state.explanations.get(project.commit + ':' + node.id) : project.overview;
    const generation = answer?.generation;
    $('#nodeGeneration').textContent = !generation ? ''
      : generation.provenance === 'rules' ? '依本機規則產生'
      : generation.provenance === 'derived' ? '由成員說明彙整'
      : generation.provenance === 'revalidated' && !generation.model ? '已重新驗證來源'
      : '模型：' + (generation.model || '預設') + ' · 推理：' + effortLabel(generation.reasoning_effort);
    $('#nodeStatus').hidden = $('#nodeStatus').textContent === '說明已就緒';
    $('#retryExplanation').textContent = answer ? '更新此節點說明' : '產生說明';
    if (answer) {
      const summary = answer.summary || '';
      markdown($('#nodeExplanation'), summary);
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
      const fields = [...explanation.querySelectorAll('.explanation-section')].filter(part =>
        ['資料輸入', '資料輸出', '處理流程'].includes(part.firstElementChild.textContent));
      if (fields.length && node?.type === 'Symbol') {
        const contract = textElement('details', '', 'method-contract');
        contract.append(textElement('summary', '輸入、輸出與處理流程'));
        fields[0].before(contract); contract.append(...fields);
      }
      const claims = readingClaims(answer);
      renderRisks(explanation, answer, claims);
      const citations = new Map();
      const supporting = document.createElement('details'); supporting.className = 'supporting-claims';
      supporting.append(textElement('summary', '補充說明與逐項依據'));
      // Existing structured summaries already contain the full flow. Preserve
      // their additional claims without presenting the same flow a second time.
      const completeSummary = summaryHasFlow(summary);
      const summaryLines = summaryStatements(summary);
      let flowList;
      for (const claim of claims) {
        const same = summaryLines.has(claim.text.trim());
        if (claim.flow && !completeSummary && !same) {
          if (!flowList) {
            flowList = document.createElement('ol'); flowList.className = 'explanation-flow';
            $('#nodeExplanation').append(textElement('h3', '如何運作'), flowList);
          }
          const step = document.createElement('li'); step.append(renderClaim(claim, answer.commit, true, citations));
          flowList.append(step); continue;
        }
        if (claim.status === 'Unresolved' && !claim.evidence?.length) continue;
        const target = same || completeSummary || claim.status === 'Unresolved' ? supporting : explanation;
        target.append(renderClaim(claim, answer.commit, !same && claim.status !== 'Unresolved', citations));
      }
      if (supporting.children.length > 1) $('#nodeExplanation').append(supporting);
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
      renderWarnings(explanation, answer);
      $('#flowList').replaceChildren(...uniqueEvidence([...(answer.evidence || []), ...(answer.commit === evidenceCommit ? evidence : [])])
        .filter(item => !cited.has([answer.commit, item.path, item.start, item.end].join(':'))).map(item => evidenceButton(item, answer.commit)));
      if (answer.commit !== evidenceCommit) {
        $('#flowList').append(...uniqueEvidence(evidence).map(item => evidenceButton(item, evidenceCommit)));
      }
    }
    else if (status === 'failed') $('#nodeExplanation').textContent = '說明尚未完成，可重試或查看來源。';
    // Suppress only an exact introduction already present in the rendered prose.
    const introduction = (node?.description || '').trim();
    $('#detailSummary').hidden = Boolean(answer?.summary || introduction && $('#nodeExplanation').textContent.includes(introduction));
    $('#sourcePairingNotice').hidden = !answer || !$('#flowList').children.length || Boolean($('#nodeExplanation .inline-evidence')) || Boolean(answer.reading?.claims?.some(c => c.flow));
    const related = $('#relatedCalls');
    const sameNode = related.dataset.node === node?.id;
    const opened = new Set(sameNode ? [...related.querySelectorAll('details[open]')].map(item => item.dataset.callGroup) : []);
    const focusedGroup = sameNode && document.activeElement?.matches('#relatedCalls summary') ? document.activeElement.parentElement.dataset.callGroup : null;
    related.dataset.node = node?.id || '';
    related.replaceChildren();
    for (const [label, targets] of nodeRelations(node?.id, project.edges || [], state.nodes)) {
      const group = document.createElement('details');
      group.dataset.callGroup = label;
      group.open = opened.has(label);
      group.append(textElement('summary', label + ' · ' + targets.size));
      for (const target of targets.values()) group.append(actionButton(target.qualified || titleOf(target), () => chooseNode(target.id), 'source-row'));
      related.append(group);
      if (focusedGroup === label) group.querySelector('summary').focus({preventScroll:true});
    }
    if (nextQuestions.dataset.node !== node?.id) nextQuestions.open = false;
    nextQuestions.dataset.node = node?.id || '';
    nextQuestions.replaceChildren(); nextQuestions.hidden = !askQuestion;
    if (askQuestion) {
      nextQuestions.append(textElement('summary', '相關問題'));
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
    if (state.project.commit && !state.project.needs_index && state.project.head === state.project.commit) {
      $('#cacheState').textContent = '說明快取 ' + answers.length + ' / ' + state.nodes.size + (answers.length === state.nodes.size ? ' · 快取齊全' : '');
    }
  }
  function storeExplanation(key, { answer, model, reasoning_effort, provenance, needs_style_refresh }) {
    state.explanations.set(key, { ...answer, generation: { model, reasoning_effort, provenance, needs_style_refresh } });
    state.explanationStates.delete(key);
  }
  function renderExplanations() {
    updateExplanationStatus();
    refreshFlow();
    if (hasDetailSelection()) renderDetails();
  }
  async function loadExplanations() {
    const commit = state.project?.commit, epoch = state.navigationEpoch;
    if (!commit) return;
    const { answers } = await api('/api/explanations', { commit });
    if (epoch !== state.navigationEpoch || commit !== state.project?.commit) return;
    for (const item of answers) {
      if (item.answer.commit === commit && state.nodes.has(item.node)) storeExplanation(commit + ':' + item.node, item);
    }
    renderExplanations();
  }
  async function explainNode(node) {
    if (state.busy) return;
    const commit = state.project.commit, key = commit + ':' + node.id, epoch = state.navigationEpoch;
    const refresh = state.explanations.has(key);
    await runModelWork(refresh ? '更新節點說明中' : '正在產生說明', async () => {
      try {
        const result = await api('/api/explain', { node: node.id, commit, ...modelSelection(state), ...(refresh ? { refresh: true } : {}) });
        if (epoch !== state.navigationEpoch || commit !== state.project?.commit) return;
        if (result.answer.commit !== commit) throw new Error('說明版本已改變，未套用更新');
        storeExplanation(key, result);
        notify(refresh ? '節點說明已更新' : '說明已完成');
      } catch (error) {
        if (epoch === state.navigationEpoch && commit === state.project?.commit) {
          state.explanationStates.set(key, refresh ? 'refresh_failed' : 'failed');
        }
        throw error;
      } finally {
        if (epoch === state.navigationEpoch && commit === state.project?.commit) renderExplanations();
      }
    }, '', () => {
      state.explanationStates.set(key, refresh ? 'refreshing' : 'processing');
      renderExplanations();
    });
  }
  return { renderDetails, explainNode, loadExplanations, updateExplanationStatus };
}
