import { $, textElement, nodeTypeLabel, actionButton } from './dom.js';
import { nodePreview } from './graph-data.js';
import { projectLayers } from './layers.js';

export function titleOf(node) {
  return node.type === 'File' ? node.path.split('/').at(-1) : node.name;
}

export function createProject({ state, resetModels, cancelPending, locateNode, renderProject }) {
  function applyProject(project) {
    const previous = state.project;
    const switched = !project || project.path !== previous?.path;
    const changed = switched || previous?.commit !== project?.commit ||
      JSON.stringify(previous?.exclusions) !== JSON.stringify(project?.exclusions);
    if (changed) {
      cancelPending();
      state.explanations.clear();
      for (const entry of state.chats) entry.rendered = null;
      Object.assign(state, { selected: null, feature: null, source: null, reference: null, detailOpen: false,
        changedOnly: false, screen: switched || state.screen === 'reader' ? 'map' : state.screen });
      $('#quickLocate').value = '';
      closeSearch();
      $('.detail-body').replaceChildren();
      $('#sourceCode').replaceChildren();
      $('#documentContent').replaceChildren();
      $('#mapPage').scrollTop = 0;
    }
    if (switched) {
      resetModels();
      Object.assign(state, { context: null, chats: [], unread: false, structureOpen: false });
      $('#questionInput').value = '';
      $('#conversation').replaceChildren();
      $('#answerNotification').hidden = true;
      clearTimeout(state.notificationTimer);
    }
    state.project = project;
    state.nodes = new Map((project?.nodes || []).map(node => [node.id, node]));
    state.files = new Map((project?.nodes || []).filter(n => n.type === 'File').map(n => [n.path, n]));
    for (const key of ['context', 'feature', 'selected']) if (!state.nodes.has(state[key])) state[key] = null;
    if (!state.selected && !state.reference) state.detailOpen = false;
    document.title = project ? project.name + ' · RepoLore' : 'RepoLore';
    $('#emptyPage').hidden = Boolean(project);
    $('#appShell').hidden = !project;
    $('#folderButton').lastChild.textContent = project ? '更換專案' : '選擇本機資料夾';
    $(project ? '#projectSwitchMenu' : '#emptyPage').append($('#folderButton'));
    $('#projectSwitchMenu').hidden = true;
    $('#projectSwitchButton').setAttribute('aria-expanded', 'false');
    if (!project) return;
    state.layers = projectLayers(project, state.nodes);
    $('#currentProject').textContent = project.name;
    $('#currentProject').title = project.path;
    $('#projectCommit').textContent = project.commit?.slice(0, 12) || '待索引';
    $('#projectCommit').title = project.commit || '';
    $('#indexButton').textContent = project.coverage?.state === 'partial' ? '重試部分解析' : '檢查更新';
    renderCoverage();
    renderProject();
  }

  function previewOf(node) {
    return nodePreview(node, state.explanations.get(node.id)?.answer, state.project.commit);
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
      searchIndex = [...state.nodes.values()].filter(n => ['Feature', 'Symbol', 'File', 'Test', 'API', 'DataModel'].includes(n.type)).map(node => ({node,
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


  function renderCoverage() {
    const container = $('#coverage'); container.replaceChildren(); const coverage = state.project?.coverage; if (!coverage) return;
    const labels = { complete: '完成', partial: '部分完成', failed: '失敗', pending: '待分析' };
    container.append(textElement('p', '結構：' + labels[coverage.state] + ' · 概述：' + labels[coverage.semantic_state]));
    if (coverage.errors.length || coverage.excluded.some(item => /\.(vue|py|java|[cm]?[jt]sx?)$/i.test(item.path))) container.append(textElement('strong', '功能辨識不完整：部分程式未納入分析。', 'coverage-warning'));
    const details = document.createElement('details'); details.append(textElement('summary', coverage.files + ' 份檔案 · ' + coverage.excluded.length + ' 份排除'));
    const list = document.createElement('ul');
    const categories = { default: '預設', custom: '自訂', too_large: '過大', sensitive: '機密內容' };
    for (const item of [...coverage.errors, ...coverage.excluded]) {
      const category = categories[item.category];
      list.append(textElement('li', item.path + ' — ' + item.reason + (category ? '（' + category + '）' : '')));
    }
    for (const limitation of coverage.limitations) list.append(textElement('li', limitation));
    details.append(list); container.append(details);
    const archived = (state.project.overview?.risks || []).filter(risk => /索引|解析器|解析不完整|靜態關係/.test(risk));
    if (archived.length) {
      const previous = document.createElement('details');
      previous.append(textElement('summary', '概述生成時的分析備註（非目前狀態）'));
      archived.forEach(risk => previous.append(textElement('p', risk))); container.append(previous);
    }
    container.append(textElement('p', '索引與語意查詢完成不代表全部功能、畫面或執行結果已確認。'));
    if (coverage.errors.length || coverage.excluded.length) container.append(textElement('p', '專案級缺口：不能僅憑排除檔名判定特定功能的影響。可自行新增不含機密的說明文件並提交，再檢查更新；文件支持不代表實作已確認。'));
  }

  return applyProject;
}
