import { $, $$, icon, types, nodeTypeLabel, iconButton, edgeNames, textElement, actionButton } from './dom.js';
import { featureGraph as projectFeatureGraph, featurePreview, impactItems, groupRelations, nodePreview, nodeRelations } from './graph-data.js';
import { claimLabel, flowText, markdown, readingClaims, renderRisks, renderWarnings, summaryHasFlow, summaryStatements, uniqueEvidence } from './formatting.js';
import { effortLabel } from './models.js';

function readingDisclosure(title, section) {
  const details = textElement('details', '', 'feature-disclosure');
  details.dataset.readingSection = section;
  details.append(textElement('summary', title));
  return details;
}

// Earlier explanations sometimes stored method inputs, outputs and the entire
// flow in the feature summary. Only move explicitly titled sections.
function renderFeatureIntroduction(container, summary, description) {
  container.replaceChildren();
  if (!summary) {
    markdown(container, description || '尚無功能用途說明。');
    return;
  }
  const flow = readingDisclosure('查看完整流程', 'summary-flow');
  const technical = readingDisclosure('查看技術細節', 'summary-technical');
  let target = container, lines = [], fenced = false, inPurpose = true, hasPurpose = false;
  function flush() {
    const content = document.createDocumentFragment();
    markdown(content, lines.join('\n'));
    if (inPurpose && content.textContent.trim()) hasPurpose = true;
    target.append(content);
    lines = [];
  }
  for (const line of summary.split('\n')) {
    if (/^\s*`{3}/.test(line)) fenced = !fenced;
    const heading = !fenced && line.trim().match(/^(?:#{1,6}\s+(.+)|\*\*([^*]+)\*\*)$/);
    if (!heading) { lines.push(line); continue; }
    flush();
    const title = (heading[1] || heading[2]).replace(/[：:]$/, '').trim();
    inPurpose = /^(?:這個方法是什麼|這個功能是什麼|功能用途|用途)$/.test(title);
    if (/^(?:處理流程|使用流程|運作流程|操作流程|主要流程|業務流程|如何運作|流程)$/.test(title)) target = flow;
    else if (/^(?:資料輸入|資料輸出|輸入參數|輸出結果|程式實作|實作細節|技術細節)$/.test(title)) target = technical;
    else target = container;
    if (!inPurpose) target.append(textElement('h3', title));
  }
  flush();
  if (!hasPurpose && description?.trim() && !container.textContent.includes(description.trim())) {
    const intro = document.createDocumentFragment();
    markdown(intro, description); container.prepend(intro);
  } else if (!container.textContent.trim()) markdown(container, '尚無功能用途說明。');
  if (flow.children.length > 1) container.append(flow);
  if (technical.children.length > 1) container.append(technical);
}

export function createGraph({ state, diagram, viewport, features, featureFiles, titleOf, chooseNode, openDetails, overview, evidenceButton, renderClaim, askQuestion, returnToAnswer, explainNode }) {
  let width = 1000, height = 530;
  let flowKey = null, flowAnswer = null, flowFeature = null;
  function featureAnswer(feature) {
    const answer = feature && state.explanations.get(state.project?.commit + ':' + feature.id);
    return answer?.commit === state.project?.commit ? answer : null;
  }
  function previewOf(node) { return nodePreview(node, featureAnswer(node), state.project?.commit); }
  function featureSteps(feature) {
    const answer = featureAnswer(feature);
    return answer?.reading ? readingClaims(answer).filter(claim => claim.flow) : [];
  }
  function featureAction(feature) {
    const label = textElement('span', featureSteps(feature).length ? '查看流程 →' : '探索功能 →', 'node-action');
    label.dataset.featureAction = feature.id;
    return label;
  }
  function renderFlow(feature) {
    // Explanations may load while the overview is open; update labels without
    // rebuilding the graph or moving the user's reading position.
    for (const label of $$('[data-feature-action]')) {
      label.textContent = featureSteps(state.nodes.get(label.dataset.featureAction)).length ? '查看流程 →' : '探索功能 →';
    }
    const key = state.project?.commit + ':' + (feature?.id || '');
    const answer = featureAnswer(feature);
    const summary = answer?.summary || '';
    const status = state.explanationStates.get(key);
    if (flowKey === key + ':' + status && flowAnswer === answer && flowFeature === feature) return;
    const container = $('#featureFlow'), active = document.activeElement;
    const sameFeature = container.dataset.featureKey === key;
    const openSections = sameFeature ? $$('.feature-disclosure[open]').map(details => details.dataset.readingSection) : [];
    const focusedSection = sameFeature && active.tagName === 'SUMMARY' && active.parentElement.dataset.readingSection;
    const focusAction = sameFeature && container.contains(active)
      ? active.classList.contains('flow-refresh') ? '.flow-refresh' : active.classList.contains('flow-ask') ? '.flow-ask' : null
      : null;
    const restoreActionFocus = () => {
      for (const details of $$('.feature-disclosure')) {
        if (openSections.includes(details.dataset.readingSection)) details.open = true;
        if (focusedSection === details.dataset.readingSection && state.screen === 'map' && !$('#detailPanel').open)
          details.querySelector('summary').focus({ preventScroll: true });
      }
      if (!focusAction || state.screen !== 'map' || $('#detailPanel').open) return;
      const previous = container.querySelector(focusAction);
      const target = previous && !previous.disabled ? previous : container.querySelector('.flow-ask');
      target?.focus({ preventScroll: true });
    };
    flowKey = key + ':' + status; flowAnswer = answer; flowFeature = feature;
    container.dataset.featureKey = key; container.replaceChildren(); container.hidden = !feature;
    $('#featureTitle').textContent = feature ? titleOf(feature) : '';
    $('#featureDescription').replaceChildren();
    if (!feature) return;
    const olderStyle = answer?.generation?.needs_style_refresh === true;
    renderFeatureIntroduction($('#featureDescription'), olderStyle ? '' : summary, feature.description);
    renderWarnings($('#featureDescription'), answer, feature);
    if (feature.implementation_changed) $('#featureDescription').prepend(textElement('p', '實作有變動', 'coverage-warning'));
    const documentScope = '文件支持，實作未確認';
    if (feature.description?.includes(documentScope) && !$('#featureDescription').innerText.includes(documentScope)) {
      $('#featureDescription').append(textElement('p', documentScope, 'coverage-warning'));
    }
    const steps = featureSteps(feature);
    const completeSummary = summaryHasFlow(summary);
    const heading = textElement('h3', completeSummary ? '來源與延伸閱讀' : '如何運作'); heading.tabIndex = -1;
    const actions = textElement('div', '', 'feature-reading-actions');
    actions.append(actionButton('詢問此功能', () => askQuestion(feature.id), 'folder-button flow-ask'));
    container.append(actions);
    const claims = readingClaims(answer);
    renderRisks(container, answer, claims, 'feature-risks', 'h4');
    const introduction = olderStyle ? feature.description || '' : summary;
    const summaryLines = summaryStatements(summary);
    const introductionLines = olderStyle ? summaryStatements(introduction) : summaryLines;
    const alreadyIntroduced = claim => introductionLines.has(claim.text.trim()) || claim.text.trim() === titleOf(feature);
    const sameSummary = claim => summaryLines.has(claim.text.trim()) || alreadyIntroduced(claim);
    const primaryClaims = claims.filter(c => !c.flow && c.status !== 'Unresolved' && !alreadyIntroduced(c)
      && !c.text.startsWith('技術細節／') && (!olderStyle || /^(?:生效條件|使用限制|失敗情況)／/.test(c.text)));
    for (const claim of primaryClaims) {
      container.append(renderClaim(claim, answer.commit));
    }
    const appendix = document.createDocumentFragment();
    const extra = claims.filter(c => c.status === 'Unresolved' ? c.evidence?.length
      : !primaryClaims.includes(c) && (!c.flow || completeSummary || !steps.length));
    const original = olderStyle && summary.trim() && summary.trim() !== feature.description?.trim();
    if (original || extra.length) {
      const supporting = textElement('details', '', 'feature-supporting');
      supporting.append(textElement('summary', original ? '查看先前的完整說明與依據' : '結論依據與技術補充'));
      if (original) {
        const body = document.createElement('div'); markdown(body, summary); supporting.append(body);
      }
      const citations = new Map();
      for (const claim of extra) {
        const content = claim.text.startsWith('技術細節／')
          ? { ...claim, text: claim.text.slice('技術細節／'.length) } : claim;
        supporting.append(renderClaim(content, answer.commit, claim.status !== 'Unresolved' && !sameSummary(claim), citations));
      }
      appendix.append(supporting);
    }
    const update = !answer
      ? actionButton('產生說明', () => explainNode(feature), 'tertiary-button flow-refresh')
      : iconButton(status === 'refreshing' ? '正在更新流程說明' : status === 'refresh_failed' ? '更新失敗，重試流程說明' : '更新此功能流程說明', 'refresh', () => explainNode(feature), 'tertiary-button flow-refresh');
    update.disabled = state.busy || status === 'refreshing' || status === 'processing';
    actions.append(update);
    if (status === 'refreshing' || status === 'refresh_failed') container.append(textElement('p', status === 'refreshing' ? '更新中，舊說明仍可閱讀。' : '更新失敗，舊說明與來源仍保留。', 'feature-reading-status'));
    const sourceList = uniqueEvidence([...(answer?.evidence || []), ...(feature.evidence_commit ? [] : feature.evidence || [])]);
    const previousSources = feature.evidence_commit ? uniqueEvidence(feature.evidence) : [];
    const sourceCount = sourceList.length + previousSources.length;
    if (feature.description && featurePreview(feature.description) !== feature.description
      && !$('#featureDescription').textContent.includes(feature.description)) {
      const fullDescription = document.createElement('details');
      fullDescription.append(textElement('summary', '完整功能簡介'), textElement('p', feature.description));
      appendix.append(fullDescription);
    }
    if (sourceCount || answer?.generation) {
      const sources = textElement('details', '', 'feature-sources');
      sources.append(textElement('summary', sourceCount ? '功能來源 · ' + sourceCount : '說明產生資訊'));
      for (const evidence of sourceList) sources.append(evidenceButton(evidence, state.project.commit));
      for (const evidence of previousSources) sources.append(evidenceButton(evidence, feature.evidence_commit));
      if (steps.length) sources.append(textElement('p', '流程順序不代表函式呼叫關係。', 'feature-reading-guide'));
      if (answer?.generation) sources.append(textElement('p', '模型：' + (answer.generation.model || '預設') + ' · 推理：' + effortLabel(answer.generation.reasoning_effort), 'feature-generation'));
      appendix.append(sources);
    }
    container.append(heading);
    if (!steps.length) {
      const message = answer
        ? completeSummary ? '既有說明包含流程，尚未逐步對應來源。' : !olderStyle && answer.reading?.version === 1
          ? '已完成此功能說明，但目前證據不足以呈現逐步流程。'
          : '已有此功能的說明，尚未逐步對應來源。'
        : status === 'failed'
          ? '此功能說明未完成，簡介與來源仍可閱讀。'
          : status === 'processing' ? '正在產生說明' : '尚未產生說明';
      container.append(textElement('p', message, 'feature-reading-guide'));
      container.append(appendix);
      restoreActionFocus();
      return;
    }
    if (completeSummary) { container.append(appendix); restoreActionFocus(); return; }
    const list = document.createElement('ol');
    for (const step of steps) {
      const item = document.createElement('li');
      const text = flowText(step.text);
      item.append(textElement('strong', text));
      const nodes = [...state.nodes.values()].filter(n => ['Symbol', 'API', 'DataModel'].includes(n.type) && step.evidence.some(e => e.path === n.path && n.line <= e.end && n.end_line >= e.start));
      const related = document.createElement('details'); related.append(textElement('summary', '查看這一步的來源與實作'));
      const basis = textElement('span', claimLabel(step), 'claim-status');
      if (step.status === 'Inferred' || step.kind === 'document') item.append(basis);
      else related.append(basis);
      for (const evidence of step.evidence) related.append(evidenceButton(evidence, answer.commit));
      for (const node of nodes) related.append(actionButton('查看實作 · ' + titleOf(node), () => openDetails(node.id), 'source-row'));
      item.append(related);
      if (!nodes.length) related.append(textElement('p', '此步驟尚無可定位的實作符號。'));
      list.append(item);
    }
    // A short flow fits next to its purpose. Keep a long saved explanation
    // available in full, without trying to paraphrase its verified claims.
    if (olderStyle || steps.reduce((size, step) => size + flowText(step.text).length, 0) > 160) {
      const fullFlow = readingDisclosure('查看完整流程（' + steps.length + ' 步）', 'claim-flow');
      fullFlow.append(list); container.append(fullFlow);
    } else container.append(list);
    container.append(appendix);
    restoreActionFocus();
  }
  function featureGraph(feature) {
    const flow = featureSteps(feature);
    const current = feature.implementation_changed ? { ...feature, evidence: [] } : feature;
    return projectFeatureGraph(current, { files: featureFiles(feature), nodes: state.nodes,
      edges: state.project.edges || [], flow, located: state.located });
  }
  function locateNode(id) {
    const node = state.nodes.get(id); if (!node) return;
    rememberMap();
    if (node.type === 'Feature') { state.located = null; chooseNode(id); return; }
    const matches = features().filter(feature => !feature.implementation_changed && (
      (feature.evidence || []).some(e => e.path === node.path && node.line <= e.end && node.end_line >= e.start)
      || (state.project.edges || []).some(e => e.type === 'IMPLEMENTS' && e.source === id && e.target === feature.id)));
    const feature = matches.find(n => n.id === state.feature) || matches[0];
    state.feature = feature?.id || null; state.located = id;
    if (feature) for (const group of featureGraph(feature).groups) if (group.members.some(n => n.id === id)) state.expandedGroups.add(group.id);
    chooseNode(id);
  }
  let searchNodes, searchIndex = [], searchMatches = [], searchLimit = 30;
  function closeSearch() { $('#locateResults').hidden = true; $('#quickLocate').setAttribute('aria-expanded', 'false'); }
  function renderSearch() {
    const focusedNode = $('#locateResults').contains(document.activeElement) ? document.activeElement.dataset.node : null;
    const results = $('#locateResults'); results.replaceChildren();
    results.append(textElement('p', searchMatches.length ? '找到 ' + searchMatches.length + ' 個結果 · 目前顯示 ' + Math.min(searchLimit, searchMatches.length) : '目前已載入的功能／方法名稱、路徑與用途無相符項目；不代表專案沒有此能力。', 'locate-count'));
    for (const { node } of searchMatches.slice(0, searchLimit)) {
      const result = actionButton('', () => {
        closeSearch(); $('#quickLocate').value = ''; locateNode(node.id);
      }, 'source-row locate-result');
      result.dataset.node = node.id;
      result.append(textElement('strong', node.name), textElement('span', previewOf(node), 'locate-purpose'),
        textElement('span', nodeTypeLabel(node) + ' · ' + (node.implementation_changed ? '實作有變動' : (node.path || '專案功能') + (node.line ? ':' + node.line : '')), 'locate-meta'));
      results.append(result);
      if (node.id === focusedNode) result.focus({ preventScroll: true });
    }
    if (searchMatches.length > searchLimit) results.append(actionButton('顯示更多結果', () => {
      const previous = searchLimit; searchLimit += 30; renderSearch();
      results.querySelectorAll('.locate-result')[previous]?.focus();
    }, 'locate-more'));
  }
  $('#quickLocate').addEventListener('input', () => {
    const query = $('#quickLocate').value.trim().toLocaleLowerCase();
    closeSearch(); if (!query) return;
    if (searchNodes !== state.nodes) {
      searchNodes = state.nodes;
      searchIndex = [...state.nodes.values()].filter(n => ['Feature', 'Symbol'].includes(n.type)).map(node => ({node,
        name: node.name.toLocaleLowerCase(), text: [node.name, node.qualified, node.path, node.description].filter(Boolean).join(' ').toLocaleLowerCase()}));
    }
    const terms = query.split(/\s+/);
    const score = item => item.name === query ? 0 : item.name.startsWith(query) ? 1 : item.name.includes(query) ? 2 : 3;
    searchMatches = searchIndex.filter(item => {
      const text = item.text + ' ' + previewOf(item.node).toLocaleLowerCase();
      return terms.every(term => text.includes(term));
    }).sort((a,b) => score(a)-score(b));
    searchLimit = 30; renderSearch(); $('#locateResults').hidden = false; $('#quickLocate').setAttribute('aria-expanded', 'true');
  });
  $('#quickLocate').addEventListener('keydown', event => {
    if (event.key === 'Escape') { closeSearch(); event.stopPropagation(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); $('#locateResults button')?.focus(); }
  });
  $('#locateResults').addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.stopPropagation(); closeSearch(); $('#quickLocate').focus(); }
    if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...$('#locateResults').querySelectorAll('button')], index = buttons.indexOf(document.activeElement);
    if (event.key === 'ArrowUp' && index === 0) $('#quickLocate').focus();
    else buttons[Math.max(0, Math.min(buttons.length-1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  });
  document.addEventListener('pointerdown', event => { if (!event.target.closest('.quick-locate')) closeSearch(); });
  function renderSupplementary(graph) {
    const section = $('#supplementaryRelations');
    const wasOpen = section.open; section.replaceChildren(); section.hidden = !graph?.extra.length;
    if (!graph) return;
    section.append(textElement('summary', '補充關係 · ' + graph.extra.length));
    section.append(textElement('p', '測試、匯入及待確認關係保留於此；變更分析仍使用完整專案資料。'));
    for (const group of groupRelations(graph.extra, graph.reason)) {
      const edge = group[0];
      const row = textElement('div', '', 'supplementary-relation');
      Object.assign(row.dataset, { source: edge.source, target: edge.target, type: edge.type });
      for (const [index, id] of [edge.source, edge.target].entries()) {
        if (index) row.append(textElement('span', edge.type === 'CALLS' ? ' 呼叫 ' : ' → ' + (edgeNames[edge.type] || edge.type) + ' → '));
        const node = state.nodes.get(id);
        const control = node ? actionButton(titleOf(node), () => openDetails(id), 'supplementary-node') : textElement('span', id);
        if (node) control.dataset.explain = id;
        row.append(control);
      }
      row.append(textElement('span', graph.reason(edge), 'relation-reason'));
      if (edge.path && Number.isInteger(edge.line) && edge.line > 0) row.append(evidenceButton({ path: edge.path, start: edge.line, end: edge.line }, state.project.commit));
      if (group.length > 1) {
        const details = document.createElement('details');
        details.append(textElement('summary', group.length + ' 筆關係 · 查看符號差異'));
        const descriptions = group.map(item => ['symbol', 'alias'].filter(key => item[key])
          .map(key => ({ symbol: '符號', alias: '別名' }[key]) + '：' + item[key]).join(' · ')
          || '相同端點與來源位置；舊索引未保留符號名稱，可查閱來源。');
        for (const description of new Set(descriptions)) details.append(textElement('p', description));
        row.append(details);
      }
      section.append(row);
    }
    section.open = wasOpen;
  }
  function renderBreadcrumbs() {
    const nav = $('#breadcrumbs'); nav.replaceChildren(); const chain = [{ id: null, name: '專案總覽' }];
    for (const id of [...new Set([state.feature, state.selected].filter(Boolean))]) { const node = state.nodes.get(id); if (node) chain.push({ id, name: titleOf(node) }); }
    chain.forEach((item, index) => {
      if (index) nav.append(textElement('span', '/', 'crumb-divider'));
      if (index === chain.length - 1) { const current = textElement('span', item.name); current.setAttribute('aria-current', 'location'); nav.append(current); }
      else nav.append(actionButton(item.name, () => item.id ? chooseNode(item.id) : overview()));
    });
  }
  function renderImpact() {
    const section = $('#impactScope'), impact = state.impact;
    section.hidden = !impact && !state.answerLocation; section.replaceChildren();
    const details = $('#impactDetails'); details.replaceChildren(); details.hidden = !impact;
    if (!impact) {
      if (state.answerLocation) section.append(textElement('h3', '回答中的方法'), actionButton('返回原回答', returnToAnswer, 'return-button'));
      return;
    }
    const answer = impact.entry.answer;
    impact.items = impactItems(answer, state.project, state.nodes);
    section.append(textElement('h3', '這則回答的影響範圍'),
      actionButton('返回原回答', returnToAnswer, 'return-button'));
    const counts = new Map();
    for (const item of impact.items) counts.set(item.classification, (counts.get(item.classification) || 0) + 1);
    section.append(textElement('p', [...counts].map(([label, count]) => label + ' ' + count).join(' · ') || '尚無可定位的既有候選', 'impact-counts'));
    if (answer.commit !== state.project.commit) section.append(textElement('p', '回答版本 ' + answer.commit.slice(0,12) + ' 與目前版本不同；只保留原證據，不疊加舊位置。', 'coverage-warning'));
    const list = document.createElement('details'); list.append(textElement('summary', '所有候選、未定位項目與來源 · ' + impact.items.length));
    for (const item of impact.items) {
      const row = textElement('details', '', 'impact-item');
      row.append(textElement('summary', item.classification + ' · ' + item.path + (item.symbol ? ' · ' + item.symbol : '')),
        textElement('p', item.reason), textElement('p', item.location, 'claim-status'));
      if (item.node) row.append(actionButton('定位 · ' + item.path, () => { state.selected = item.node; renderGraph(); focusNode(item.node); }, 'source-row'));
      for (const e of item.evidence || []) row.append(evidenceButton(e, answer.commit));
      if (item.node && item.node === state.selected) { row.open = true; details.append(row); }
      else list.append(row);
    }
    if (list.children.length > 1) details.append(list);
    const context = document.createElement('details'); context.append(textElement('summary', '問題與文字影響'), textElement('p', impact.entry.question));
    for (const text of answer.impact || []) context.append(textElement('p', '文字影響（未建立關係）：' + text));
    details.append(context);
    if (answer.recommendations?.length) {
      const plan = document.createElement('details'); plan.append(textElement('summary','原回答的計畫項目'));
      for (const text of answer.recommendations) plan.append(textElement('p',text));
      details.append(plan);
    }
  }
  function focusNode(id) {
    const node = $$('.graph-node,.catalog-item').find(node => node.dataset.node === id && node.getClientRects().length);
    node?.querySelector('.node-select,.catalog-select')?.focus({ preventScroll: true }); revealSelection();
  }
  function revealSelection() {
    const node = $$('.graph-node,.catalog-item').find(node => node.dataset.node === (state.selected || 'project') && node.getClientRects().length); if (!node) return;
    const box = node.getBoundingClientRect(), area = viewport.getBoundingClientRect();
    if (box.top < 70 || box.bottom > innerHeight - 20) window.scrollBy(0, box.top - Math.max(90, (innerHeight - box.height) / 2));
    if (node.classList.contains('graph-node') && (box.left < area.left + 8 || box.right > area.right - 8)) viewport.scrollLeft += (box.left + box.right) / 2 - (area.left + area.right) / 2;
  }
  function appendCallDirections(card, node, graph) {
    const relations = nodeRelations(node.id, state.project.edges, state.nodes);
    const list = textElement('dl', '', 'call-directions');
    for (const heading of ['誰呼叫它', '它呼叫誰']) {
      const peers = relations.get(heading);
      if (!peers?.size) continue;
      const peer = peers.values().next().value;
      const value = document.createElement('dd');
      if (peer.id === node.id) value.append(textElement('span', '自己（遞迴）'));
      else {
        const follow = actionButton(titleOf(peer), () => {
          if (state.impact) { openDetails(peer.id); return; }
          const group = graph?.groups.find(item => item.members.some(n => n.id === peer.id));
          if (group) { state.expandedGroups.add(group.id); chooseNode(peer.id); }
          else locateNode(peer.id);
        }, 'call-peer');
        follow.setAttribute('aria-label', '追蹤 ' + (peer.qualified || titleOf(peer)));
        follow.dataset.direction = heading;
        follow.title = [peer.qualified || titleOf(peer), peer.path].filter(Boolean).join('\n');
        value.append(follow);
      }
      if (peers.size > 1) {
        const more = actionButton('另 ' + (peers.size - 1) + ' 個', () => openDetails(node.id, heading), 'call-more');
        more.setAttribute('aria-label', heading + '，查看全部 ' + peers.size + ' 個');
        more.dataset.callGroup = heading;
        value.append(more);
      }
      list.append(textElement('dt', heading), value);
    }
    if (list.childElementCount) card.append(list);
  }
  function graphNode(node, root = false, graph = null) {
    const kind = root ? 'root' : node.type === 'Feature' ? 'feature' : node.type === 'File' ? 'file' : node.type === 'Symbol' ? 'method' : node.type.toLowerCase();
    const button = textElement('div', '', 'graph-node ' + kind);
    const select = actionButton('', () => chooseNode(root ? null : node.id), 'node-select');
    button.dataset.node = root ? 'project' : node.id; select.setAttribute('aria-label', root ? state.project.name : titleOf(node));
    button.title = root ? state.project.name : node.name + (node.path ? '\n' + node.path : '');
    const core = document.createElement('span'); core.className = 'node-core'; core.innerHTML = icon(root || kind === 'feature' ? 'map' : kind === 'file' ? 'file' : 'code');
    select.append(core, textElement('span', root ? state.project.name : titleOf(node), 'node-label'));
    if (root || node.type !== 'Feature') select.append(textElement('span', root ? '專案' : nodeTypeLabel(node), 'node-caption'));
    if (!root && node.id !== state.feature) select.append(textElement('span', previewOf(node), 'node-description node-purpose'));
    if (node.implementation_changed) select.append(textElement('span', '實作有變動', 'coverage-warning'));
    if (node.type === 'Feature') select.append(featureAction(node));
    const explain = iconButton('查看 ' + (root ? state.project.name : titleOf(node)) + ' 說明', node.type === 'Feature' ? 'arrow' : 'info', () => openDetails(root ? null : node.id), 'node-explain');
    explain.dataset.explain = root ? 'project' : node.id; explain.setAttribute('aria-label', '查看 ' + (root ? state.project.name : titleOf(node)) + ' 說明');
    button.append(select, explain); button.classList.toggle('selected', node?.id === state.selected); select.setAttribute('aria-pressed', String(node?.id === state.selected)); diagram.append(button);
    if (!root && node.id === state.selected && node.type !== 'Feature') appendCallDirections(button, node, graph);
    const impact = state.impact?.items?.filter(item => item.node === node.id) || [];
    if (impact.length) { button.classList.add('impact-node'); button.append(textElement('span', [...new Set(impact.map(item => item.classification))].join('／'), 'impact-classification')); }
    return { element: button, node, w: button.offsetWidth, h: button.offsetHeight, x: 0, y: 0 };
  }
  function positionNode(item, x, top) {
    item.x = x; item.y = top + item.h / 2;
    item.element.style.left = x + 'px'; item.element.style.top = item.y + 'px';
  }
  function toggleGroup(group) {
    if (state.expandedGroups.has(group.id)) state.expandedGroups.delete(group.id); else state.expandedGroups.add(group.id);
    renderGraph();
    [...diagram.querySelectorAll('[data-group]')].find(item => item.dataset.group === group.id)?.focus({ preventScroll: true });
  }
  function renderGraph(savedScroll) {
    if (state.screen !== 'map') return;
    const previousFocus = diagram.contains(document.activeElement) ? document.activeElement.closest('[data-node]')?.dataset.node : null;
    const scroll = savedScroll || [viewport.scrollLeft, 0], project = state.project;
    const focused = Boolean(state.feature || state.located || state.impact || state.answerLocation);
    $('#mapPage').classList.toggle('catalog-mode', !focused);
    const catalog = features();
    const excluded = (project?.overview?.features || []).filter(feature => feature.evidence_excluded);
    const count = catalog.length + excluded.length;
    $('#mapPage').classList.toggle('has-catalog', count > 0);
    $('#catalogHeading').hidden = focused || !count;
    $('#catalogMeta').textContent = count + ' 項';
    const list = $('#featureCatalog'); list.replaceChildren();
    if (!focused) for (const feature of catalog) {
      const item = textElement('article', '', 'catalog-item');
      item.dataset.node = feature.id;
      const select = actionButton('', () => chooseNode(feature.id), 'catalog-select');
      select.setAttribute('aria-label', titleOf(feature));
      const mark = textElement('span', '', 'catalog-icon'); mark.innerHTML = icon('map');
      select.append(mark, textElement('strong', titleOf(feature)), textElement('span', featurePreview(feature.description)), featureAction(feature));
      if (feature.implementation_changed) select.querySelector('strong').append(textElement('span', ' · 實作有變動', 'coverage-warning'));
      item.append(select); list.append(item);
    }
    // Excluded features remain readable without linking back into the live graph.
    if (!focused) for (const feature of excluded) {
      const item = textElement('article', '', 'catalog-item');
      item.append(textElement('strong', feature.name), textElement('p', feature.description));
      renderWarnings(item, feature);
      list.append(item);
    }
    const overviewPanel = $('.project-overview');
    if (focused !== overviewPanel.classList.contains('focused')) {
      overviewPanel.classList.toggle('focused', focused); overviewPanel.classList.remove('expanded');
      $('#toggleOverview').setAttribute('aria-expanded', 'false');
      $('#toggleOverview').setAttribute('aria-label', '展開專案資訊與技術標籤');
      $('#toggleOverview').title = '展開專案資訊與技術標籤';
    }
    const availableWidth = $('#mapWorkspace').clientWidth - 2;
    diagram.replaceChildren();
    renderImpact();
    $('#quickLocate').disabled = Boolean(state.impact);
    const feature = state.impact ? null : state.nodes.get(state.feature);
    const graphPanel = $('#implementationGraph'), featureKey = [project?.commit, feature?.id || ''].join(':');
    graphPanel.querySelector(':scope > summary').hidden = !feature;
    if (graphPanel.dataset.feature !== featureKey) {
      graphPanel.dataset.feature = featureKey;
      graphPanel.open = !feature || !matchMedia('(max-width:600px)').matches;
    }
    if (state.located || state.impact || state.answerLocation) graphPanel.open = true;
    const graph = feature ? featureGraph(feature) : null;
    const entries = count || !project ? catalog : project.nodes.filter(node => node.type === 'File');
    const displayable = entries.length || state.located || state.impact?.items?.some(item => item.node);
    $('#graphEmpty').hidden = Boolean(project?.commit && displayable);
    $('#graphEmpty strong').textContent = !project ? '尚未選擇專案' : !project.commit ? '尚未建立索引' : '尚無功能分組';
    $('#relationsButton').disabled = !state.selected;
    $('#graphLegend').textContent = feature ? '虛線連到功能來源。選取函式或方法可查看呼叫關係。' : '';
    $('#featureSummary').hidden = !feature;
    renderFlow(feature);
    renderSupplementary(graph);
    const key = [project?.commit, state.impact ? 'impact:' + state.impact.entry.id : feature?.id || 'project'].join(':'), newLayer = state.mapKey !== key;
    state.mapKey = key; state.graphHub = state.impact?.items?.find(item => item.node)?.node || feature?.id || 'project';
    const rendered = new Map(), navigation = [];
    width = Math.max(600, availableWidth); height = state.impact ? 240 : Math.max(340, Math.min(540, innerHeight - 300));
    if (project?.commit && displayable) {
      const root = graph ? null : graphNode({ id: 'project' }, true);
      if (root) { rendered.set('project', root); positionNode(root, 150, 56); }
      const columns = graph ? 1 : Math.max(1, Math.floor((availableWidth - 380) / 320));
      let top = graph || state.impact ? 56 : root.h + 110, rowHeight = 0;
      const shown = state.impact ? [...new Set(state.impact.items.map(item => item.node).filter(Boolean))].map(id => state.nodes.get(id)) : graph ? [feature] : state.located && state.nodes.has(state.located) ? [state.nodes.get(state.located), ...catalog] : entries;
      for (const [index, node] of shown.entries()) {
        if (index && index % columns === 0) { top += rowHeight + 28; rowHeight = 0; }
        const item = graphNode(node); rendered.set(node.id, item); positionNode(item, (graph ? 150 : 510) + index % columns * 320, top); rowHeight = Math.max(rowHeight, item.h);
        if (!state.impact && !graph) navigation.push({ source: 'project', target: node.id });
      }
      height = Math.max(height, top + rowHeight + 24); width = Math.max(width, 664 + (columns - 1) * 320);
      for (const [name, x] of (graph ? [['功能', 30], ['實作與來源', 450]] : [['專案', 30], [state.impact ? '候選位置' : count ? '功能' : '檔案', 390]])) {
        const label = textElement('span', name, 'graph-lane'); Object.assign(label.style, { left: x + 'px', top: '18px' }); diagram.append(label);
      }
      if (graph) {
        const membersByGroup = new Map(graph.groups.map(group => [group.id, state.expandedGroups.has(group.id)
          ? group.members : group.members.slice(0, graph.dense ? 0 : group.primaryCount)]));
        const visible = [...membersByGroup.values()].flat();
        const visibleIds = new Set(visible.map(node => node.id));
        const drawnRelations = graph.edges.filter(edge => edge.type !== 'CALLS');
        const edges = drawnRelations.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target));
        // Dense nodes share ports by type and direction while retaining each arrow.
        const ports = new Map(visible.map(node => [node.id, []]));
        const degree = new Map();
        for (const {source, target} of edges) for (const id of [source, target])
          degree.set(id, (degree.get(id) || 0) + 1);
        function port(edge, index, outgoing) {
          const id = outgoing ? edge.source : edge.target;
          const key = (degree.get(id) > 6 ? edge.type : index) + (outgoing ? ':out' : ':in');
          const list = ports.get(id);
          if (!list.includes(key)) list.push(key);
          return list.indexOf(key);
        }
        const routes = edges.map((edge, index) => ({out: port(edge, index, true), in: port(edge, index, false)}));
        let row = Math.max(56, rendered.get(feature.id).y - rendered.get(feature.id).h / 2);
        for (const group of graph.groups) {
          const members = membersByGroup.get(group.id);
          if (!members.length) {
            const button = actionButton('', () => toggleGroup(group), 'graph-node relation-group');
            button.dataset.group = group.id; button.setAttribute('aria-expanded', 'false');
            button.setAttribute('aria-label', '展開 ' + group.name + '，' + group.members.length + ' 個節點');
            button.append(textElement('span', group.name, 'node-label'), textElement('span', group.members.length + ' 個節點 · 展開', 'node-caption')); diagram.append(button);
            const item = { element: button, w: button.offsetWidth, h: button.offsetHeight };
            positionNode(item, 570, row); rendered.set(group.id, item); row += item.h + 28;
            navigation.push({ source: feature.id, target: group.id, inferred: true });
            continue;
          }
          if (graph.dense || group.primaryCount < group.members.length) {
            const expanded = state.expandedGroups.has(group.id);
            const count = expanded ? group.members.length : members.length + '／' + group.members.length + ' · 展開全部';
            const heading = actionButton(group.name + ' · ' + count, () => toggleGroup(group), 'group-heading');
            heading.dataset.group = group.id; heading.setAttribute('aria-expanded', String(expanded)); heading.setAttribute('aria-label', (expanded ? '收合 ' : '展開 ') + group.name + '，' + group.members.length + ' 個節點');
            Object.assign(heading.style, { left: '450px', top: row + 'px' }); diagram.append(heading); row += 44;
          }
          for (const node of members) {
            const item = graphNode(node, false, graph), count = ports.get(node.id).length;
            item.element.style.minHeight = Math.max(item.h, count * 36 + 24) + 'px'; item.h = item.element.offsetHeight;
            positionNode(item, 570, row); rendered.set(node.id, item); row += item.h + 28;
            if (graph.seeds.has(node.id)) navigation.push({ source: feature.id, target: node.id, inferred: true });
          }
        }
        height = Math.max(height, row + 24); width = Math.max(width, 750);
        if (drawnRelations.length > edges.length) {
          const notice = textElement('p', '展開群組可查看其餘 ' + (drawnRelations.length - edges.length) + ' 條處理或資料存取關係。', 'graph-group-notice');
          Object.assign(notice.style, { left: '450px', top: row + 'px' }); diagram.append(notice); height = Math.max(height, row + 80);
        }
        const selected = state.selected && state.selected !== state.feature;
        const neighbors = new Set([state.selected]);
        for (const edge of graph.edges) if (edge.source === state.selected || edge.target === state.selected) { neighbors.add(edge.source); neighbors.add(edge.target); }
        for (const [id, item] of rendered) {
          item.element.classList.toggle('dimmed', Boolean(selected && !neighbors.has(id)));
          item.element.classList.toggle('related', Boolean(selected && neighbors.has(id) && id !== state.selected));
        }
        const portLabels = new Map();
        edges.forEach((edge, index) => {
          const a = rendered.get(edge.source), b = rendered.get(edge.target);
          const ay = a.y - a.h / 2 + 30 + routes[index].out * 36;
          const by = b.y - b.h / 2 + 30 + routes[index].in * 36;
          const ax = a.x + a.w / 2, bx = b.x + b.w / 2, rail = Math.max(ax, bx) + 130 + index * 18;
          const labelKey = edge.source + ':' + routes[index].out;
          const active = edge.source === state.selected || edge.target === state.selected;
          let label = portLabels.get(labelKey);
          if (!label) {
            label = textElement('span', edgeNames[edge.type] || edge.type, 'edge-label');
            Object.assign(label.dataset, { source: edge.source, target: edge.target, type: edge.type, edge: String(index) });
            Object.assign(label.style, { left: ax + 60 + 'px', top: ay + 'px' });
            label.classList.toggle('dimmed', Boolean(selected));
            portLabels.set(labelKey, label); diagram.append(label);
          }
          if (active) { label.classList.add('selected-edge'); label.classList.remove('dimmed'); }
          edgePath(`M${ax},${ay} H${rail} V${by} H${bx}`, edge, index, active ? 'selected-edge' : selected ? 'dimmed' : '');
          width = Math.max(width, rail + 30);
        });
      }
      for (const edge of navigation) {
        const a = rendered.get(edge.source), b = rendered.get(edge.target);
        const ax = a.x + a.w / 2, bx = b.x - b.w / 2, mid = graph ? (ax + bx) / 2 : bx - 24;
        edgePath(`M${ax},${a.y} H${mid} V${b.y} H${bx}`, edge);
      }
    }
    diagram.style.width = width + 'px'; diagram.style.height = height + 'px';
    const paths = [...diagram.querySelectorAll('path')];
    diagram.insertAdjacentHTML('afterbegin', '<svg class="connections" viewBox="0 0 ' + width + ' ' + height + '" aria-hidden="true"><defs><marker id="edgeArrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M1,1 L7,4 L1,7" fill="none" stroke="#2858d9" stroke-width="1.5"/></marker></defs></svg>');
    diagram.querySelector('.connections').append(...paths); renderBreadcrumbs();
    if (newLayer) {
      const saved = state.mapViews.get(key);
      if (saved) { state.autoFit = saved.autoFit; state.zoom = saved.zoom; state.mapPageScroll = saved.page; applyZoom(saved.scroll); viewport.scrollTo(...saved.scroll); }
      else fitMap();
    } else { applyZoom(scroll); viewport.scrollTo(...scroll); }
    if (state.impact && state.autoFit) {
      const hub = rendered.get(state.graphHub);
      if (hub) viewport.scrollLeft = Math.max(0, hub.x - viewport.clientWidth / 2);
    }
    state.mapScroll = [viewport.scrollLeft, 0];
    if (previousFocus && !$('#detailPanel').open) [...diagram.querySelectorAll('[data-node]')].find(node => node.dataset.node === previousFocus)?.querySelector('.node-select')?.focus({ preventScroll: true });
  }
  function edgePath(d, edge, index, active = '') {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d); path.setAttribute('class', (edge.type ? 'confirmed ' : edge.inferred ? 'inferred ' : 'navigation ') + active);
    if (edge.type) path.setAttribute('marker-end', 'url(#edgeArrow)');
    Object.assign(path.dataset, { source: edge.source, target: edge.target, type: edge.type || 'navigation', edge: String(index ?? '') });
    diagram.append(path);
  }
  function applyZoom(scroll = [0, 0]) {
    diagram.style.transform = 'scale(' + state.zoom + ')';
    // Keep the explored horizontal position when the available width changes.
    $('#diagramExtent').style.width = Math.max(width * state.zoom, viewport.clientWidth + scroll[0]) + 'px';
    $('#diagramExtent').style.height = height * state.zoom + 'px';
    $('#zoomValue').textContent = Math.round(state.zoom * 100) + '%'; $('#zoomScale').value = Math.round(state.zoom * 100);
    $('#zoomOut').disabled = state.zoom <= .5; $('#zoomIn').disabled = state.zoom >= 2;
  }
  function rememberMap() { if (state.mapKey) state.mapViews.set(state.mapKey, { zoom: state.zoom, autoFit: state.autoFit, scroll: [viewport.scrollLeft, 0], page: window.scrollY }); }
  function setZoom(value) {
    const centerX = (viewport.scrollLeft + viewport.clientWidth / 2) / state.zoom;
    const box = viewport.getBoundingClientRect(), anchor = Math.max(80, Math.min(innerHeight / 2, box.bottom));
    const centerY = (anchor - box.top) / state.zoom;
    state.autoFit = false; state.zoom = Math.max(.5, Math.min(2, value)); applyZoom();
    viewport.scrollLeft = centerX * state.zoom - viewport.clientWidth / 2;
    window.scrollBy(0, centerY * state.zoom - (anchor - box.top));
    state.mapScroll = [viewport.scrollLeft, 0]; state.mapPageScroll = window.scrollY;
  }
  function fitMap() {
    state.autoFit = true; state.zoom = 1; applyZoom();
    const hub = [...diagram.querySelectorAll('[data-node]')].find(node => node.dataset.node === state.graphHub);
    viewport.scrollLeft = Math.max(0, Number.parseFloat(hub?.style.left || 150) - viewport.clientWidth / 2);
    state.mapScroll = [viewport.scrollLeft, 0];
  }
  $('#zoomOut').addEventListener('click', () => setZoom(state.zoom - .1));
  $('#implementationGraph').addEventListener('toggle', () => {
    if ($('#implementationGraph').open && state.screen === 'map') {
      renderGraph(state.mapScroll);
      const node = diagram.querySelector('.graph-node.selected') || diagram.querySelector('.graph-node.feature');
      if (state.feature && node) {
        viewport.scrollLeft = Math.max(0, Number.parseFloat(node.style.left) - viewport.clientWidth / 2);
        state.mapScroll = [viewport.scrollLeft, 0];
      }
    }
  });
  $('#zoomIn').addEventListener('click', () => setZoom(state.zoom + .1));
  $('#zoomScale').addEventListener('input', event => setZoom(Number(event.target.value) / 100));
  $('#fitMap').addEventListener('click', fitMap);
  $('#toggleCatalogGraph').addEventListener('click', event => {
    const visible = $('#mapPage').classList.toggle('show-overview-graph');
    event.currentTarget.textContent = visible ? '返回功能清單' : '查看關係圖';
    event.currentTarget.setAttribute('aria-pressed', String(visible));
    renderGraph();
  });
  let drag;
  viewport.addEventListener('pointerdown', event => { if (event.target.closest('button') || event.button !== 0) return; drag = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: window.scrollY }; viewport.setPointerCapture(event.pointerId); });
  viewport.addEventListener('pointermove', event => { if (drag) { viewport.scrollLeft = drag.left - event.clientX + drag.x; window.scrollTo(0, drag.top - event.clientY + drag.y); } });
  viewport.addEventListener('pointerup', () => drag = null); viewport.addEventListener('pointercancel', () => drag = null);
  let previousWidth;
  new ResizeObserver(() => { if (state.screen === 'map' && viewport.clientWidth !== previousWidth) { previousWidth = viewport.clientWidth; renderGraph(); } }).observe(viewport);
  function refreshFlow() {
    renderFlow(state.nodes.get(state.feature));
    // A new explanation preview changes card height. Relayout only when needed,
    // retaining selection and scroll rather than moving neighboring cards over it.
    const changed = [...diagram.querySelectorAll('.graph-node[data-node] .node-purpose')].some(element => {
      const node = state.nodes.get(element.closest('[data-node]').dataset.node);
      return node && element.textContent !== previewOf(node);
    });
    if (changed) renderGraph(state.mapScroll);
    if (!$('#locateResults').hidden) renderSearch();
  }
  return { renderGraph, refreshFlow, focusNode, revealSelection, rememberMap, locateNode, setZoom, fitMap };
}
