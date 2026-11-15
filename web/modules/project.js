import { $, icon, statuses, textElement } from './dom.js';
import { markdown } from './formatting.js';

export function createProject({ state, viewport, renderConversation, renderDetails, showScreen, evidenceButton, resetModels }) {
  function allNodes() { return [...state.nodes.values()]; }
  function features() { return allNodes().filter(node => node.type === 'Feature'); }
  function fileNode(path) { return allNodes().find(node => node.type === 'File' && node.path === path); }
  function titleOf(node) { return node.type === 'File' ? node.path.split('/').at(-1) : node.name; }
  function featureFiles(feature) {
    const paths = new Set((feature?.evidence || []).map(item => item.path));
    for (const edge of state.project?.edges || []) if (edge.type === 'IMPLEMENTS' && edge.target === feature?.id) {
      const related = state.nodes.get(edge.source); if (related) paths.add(related.path);
    }
    return [...paths].map(fileNode).filter(Boolean);
  }
  function applyProject(project) {
    const preparationStatus = $('#cacheState').textContent;
    const changedProject = project?.path !== state.project?.path;
    const oldCommit = state.project?.commit;
    if (state.screen === 'map') state.mapScroll = [viewport.scrollLeft, viewport.scrollTop];
    if (project?.path !== state.project?.path) {
      Object.assign(state, { selected: null, feature: null, file: null, chats: [], context: null, zoom: 1, autoFit: true, panelOpen: false, source: null, screen: 'map', view: 'mindmap', mapScroll: [0, 0], mapPageScroll: 0, detailScroll: 0 });
      state.explanations.clear(); $('#questionInput').value = ''; renderConversation();
      clearTimeout(state.notificationTimer); state.unread = false; $('#answerNotification').hidden = true;
      state.mapKey = null; state.mapViews.clear(); state.expandedGroups.clear();
    }
    state.project = project; state.nodes = new Map((project?.nodes || []).map(node => [node.id, node]));
    if (changedProject || !project) resetModels();
    for (const key of ['selected', 'feature', 'file', 'context']) if (!state.nodes.has(state[key])) state[key] = null;
    $('#currentProject').textContent = project?.name || '尚未選擇專案'; $('#projectTitle').textContent = project?.name || '';
    $('#projectPath').textContent = project?.path || ''; $('#projectPath').title = project?.path || '';
    $('#folderButton').innerHTML = icon('folder') + (project ? '更換專案' : '選擇本機資料夾');
    $('#leaveButton').hidden = !project; $('#indexButton').hidden = !project;
    $('#indexButton').textContent = project?.needs_index ? '重試索引與概述' : '重新分析概述';
    $('#projectCommit').textContent = project?.commit?.slice(0, 12) || '尚未索引'; $('#projectCommit').title = project?.commit || '';
    markdown($('.project-description'), project?.overview?.summary || (project?.commit ? '概述尚未完成。' : '建立索引中。'));
    $('#techStack').replaceChildren();
    const tech = (project?.overview?.claims || []).filter(claim => /^技術棧[／/]/.test(claim.text) && claim.evidence?.length && claim.status !== 'Unresolved');
    const colors = { python: '#326b96', java: '#a54f11', javascript: '#665900', typescript: '#2666a0', vue: '#237753', 'vue 3': '#237753', spring: '#427b22', sqlite: '#176086', postgresql: '#355f83', fastapi: '#007d70', docker: '#166ba0' };
    const technologies = /\b(?:Vue(?:\s+3)?|TypeScript|JavaScript|Python|Java|Spring(?:\s+Boot)?|Vite|React|Angular|Node\.js|Cloudflare\s+(?:Pages|Workers)|Wrangler|Supabase|PostgreSQL|Postgres|SQLite|MySQL|Firebase(?:\s+(?:Authentication|Admin))?|jose|FastAPI|PyTorch|Web\s+MVC|JPA|Flyway|H2|Docker)\b/gi;
    const seenTech = new Set(), hasVue3 = tech.some(claim => /\bVue\s+3\b/i.test(claim.text));
    const canonical = name => /^vue(?:\s+3)?$/i.test(name) ? hasVue3 ? 'Vue 3' : 'Vue' : /^postgres(?:ql)?$/i.test(name) ? 'PostgreSQL' : name;
    for (const claim of tech) {
      const text = claim.text.replace(/^技術棧[／/][^：:]*[：:]\s*/, '');
      const item = document.createElement('details'); item.className = 'tech-evidence';
      const names = [...new Set((text.match(technologies) || []).map(canonical))].filter(name => !seenTech.has(name.toLowerCase())), summary = textElement('summary', '', 'tech-group');
      if (!names.length) continue;
      for (const name of names) {
        seenTech.add(name.toLowerCase());
        const category = claim.text.match(/^技術棧[／/]([^：:]+)/)?.[1] || '技術';
        const badge = textElement('span', '', 'tech-badge'); badge.title = text;
        badge.append(textElement('span', category, 'badge-category'), textElement('span', name, 'badge-name'));
        badge.style.backgroundColor = colors[name.toLowerCase()] || '#545c8c'; summary.append(badge);
      }
      item.append(summary, textElement('p', text), textElement('strong', statuses[claim.status]));
      claim.evidence.forEach(e => item.append(evidenceButton(e, project.commit))); $('#techStack').append(item);
    }
    const coverage = project?.coverage;
    $('#languages').replaceChildren(...(coverage?.languages || []).map(language => textElement('span', '解析語言 · ' + language)));
    $('#cacheState').textContent = !project?.commit ? '尚未索引' : project.head !== project.commit ? '顯示保存版本 · 待更新至 ' + project.head.slice(0, 12) : project.needs_index ? '目前版本 · 部分分析待完成' : '目前版本 · 可重用快取';
    if (project?.preparation_version === 1 && !changedProject && oldCommit === project.commit) {
      const complete = project.nodes.filter(node => state.explanations.has(project.commit + ':' + node.id)).length;
      if (complete === project.nodes.length) $('#cacheState').textContent = '節點說明 ' + complete + ' / ' + complete + ' · 已完成';
      else if (state.preparing) $('#cacheState').textContent = preparationStatus;
    }
    $('#coverageNotice').textContent = coverage?.errors.length || coverage?.excluded.some(item => /\.(vue|py|java|[cm]?[jt]sx?)$/i.test(item.path)) ? '功能辨識不完整：部分程式未納入分析。' : project?.needs_index || coverage?.state === 'partial' || coverage?.semantic_state === 'failed' ? '分析尚未完整或版本待更新，請查看分析狀態。' : '';
    renderCoverage(); if (oldCommit !== project?.commit || !state.panelOpen) renderDetails(); showScreen(state.screen, false);
    document.title = project ? project.name + ' · 專案導覽' : '專案導覽';
  }
  function renderCoverage() {
    const container = $('#coverage'); container.replaceChildren(); const coverage = state.project?.coverage; if (!coverage) return;
    const labels = { complete: '完成', partial: '部分完成', failed: '失敗', pending: '待分析' };
    container.append(textElement('p', '結構：' + labels[coverage.state] + ' · 語意：' + labels[coverage.semantic_state]));
    if (coverage.errors.length || coverage.excluded.some(item => /\.(vue|py|java|[cm]?[jt]sx?)$/i.test(item.path))) container.append(textElement('strong', '功能辨識不完整：部分程式未納入分析。', 'coverage-warning'));
    const details = document.createElement('details'); details.append(textElement('summary', coverage.files + ' 份檔案 · ' + coverage.excluded.length + ' 份排除'));
    const list = document.createElement('ul');
    for (const item of [...coverage.errors, ...coverage.excluded]) list.append(textElement('li', item.path + ' — ' + item.reason));
    for (const limitation of coverage.limitations) list.append(textElement('li', limitation));
    details.append(list); container.append(details);
  }
  return { applyProject, renderCoverage, allNodes, features, fileNode, titleOf, featureFiles };
}
