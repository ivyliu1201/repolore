import { $, icon, statuses, textElement } from './dom.js';
import { markdown, renderWarnings } from './formatting.js';

export function createProject({ state, viewport, renderConversation, renderDetails, showScreen, evidenceButton, resetModels, hasDetailSelection, cancelPending }) {
  function allNodes() { return [...state.nodes.values()]; }
  function features() { return allNodes().filter(node => node.type === 'Feature'); }
  function fileNode(path) { return allNodes().find(node => node.type === 'File' && node.path === path); }
  function titleOf(node) { return node.type === 'File' ? node.path.split('/').at(-1) : node.name; }
  function featureFiles(feature) {
    if (feature?.implementation_changed) return [];
    const paths = new Set((feature?.evidence || []).map(item => item.path));
    for (const edge of state.project?.edges || []) if (edge.type === 'IMPLEMENTS' && edge.target === feature?.id) {
      const related = state.nodes.get(edge.source); if (related) paths.add(related.path);
    }
    return [...paths].map(fileNode).filter(Boolean);
  }
  function applyProject(project) {
    const changedProject = project?.path !== state.project?.path;
    const oldCommit = state.project?.commit;
    const changedRules = !changedProject && JSON.stringify(project?.exclusions || []) !== JSON.stringify(state.project?.exclusions || []);
    if (changedRules) {
      cancelPending(); // Drop cached and in-flight source ranges for all commits.
      state.explanations.clear();
    }
    if (state.screen === 'map') state.mapScroll = [viewport.scrollLeft, viewport.scrollTop];
    if (project?.path !== state.project?.path) {
      Object.assign(state, { selected: null, feature: null, located: null, impact: null, chats: [], context: null, zoom: 1, autoFit: true, source: null, screen: 'map', mapScroll: [0, 0], mapPageScroll: 0, detailScroll: 0 });
      state.explanations.clear(); $('#questionInput').value = ''; renderConversation();
      clearTimeout(state.notificationTimer); state.unread = false; $('#answerNotification').hidden = true;
      state.mapKey = null; state.mapViews.clear(); state.expandedGroups.clear();
    }
    state.project = project; state.nodes = new Map((project?.nodes || []).map(node => [node.id, node]));
    const changedVersion = !changedProject && oldCommit && (oldCommit !== project?.commit || changedRules);
    if (changedVersion) {
      Object.assign(state, { selected:null, feature:null, located:null, impact:null, source:null,
        screen:state.screen === 'question' ? 'question' : 'map', mapScroll:[0,0], mapPageScroll:0,
        zoom:1, autoFit:true, mapKey:null });
      state.mapViews.clear(); state.expandedGroups.clear();
    }
    if (changedProject || !project) resetModels();
    if (changedProject || changedVersion || !project) {
      state.answerLocation = null;
      state.explanationStates.clear();
      $('#mapPage').classList.remove('show-overview-graph');
      $('#toggleCatalogGraph').textContent = '查看關係圖'; $('#toggleCatalogGraph').setAttribute('aria-pressed', 'false');
      $('#quickLocate').value = ''; $('#quickLocate').setAttribute('aria-expanded', 'false'); $('#locateResults').hidden = true;
    }
    for (const key of ['selected', 'feature', 'context']) if (!state.nodes.has(state[key])) state[key] = null;
    $('#currentProject').textContent = project?.name || '尚未選擇專案'; $('#projectTitle').textContent = project?.name || '';
    $('.project-identity').hidden = !project;
    $('#projectSwitch').hidden = !project;
    if (project) $('#projectSwitchMenu').append($('#folderButton'));
    else $('#emptyPage').append($('#folderButton'));
    $('#projectSwitchMenu').hidden = true; $('#projectSwitchButton').setAttribute('aria-expanded','false');
    $('#projectPath').textContent = project?.path || ''; $('#projectPath').title = project?.path || '';
    $('#folderButton').innerHTML = icon('folder') + (project ? '更換專案' : '選擇本機資料夾');
    $('#leaveButton').hidden = !project; $('#indexButton').hidden = !project;
    $('#indexButton').textContent = project?.coverage?.state === 'partial' ? '重試部分解析' : '檢查更新';
    $('#mapButton').hidden = !project?.commit;
    const mapLabels = { missing: '建立功能地圖', outdated: '更新功能地圖', current: '重新建立功能地圖' };
    $('#mapButton').textContent = mapLabels[project?.map?.status] || mapLabels.missing;
    const mapCommit = project?.map?.commit || project?.overview?.commit;
    const showVersion = mapCommit && project?.commit && mapCommit !== project.commit;
    $('#mapVersion').hidden = !showVersion;
    $('#mapVersion').textContent = showVersion ? '功能地圖版本 ' + mapCommit.slice(0, 12) + '，目前 ' + project.commit.slice(0, 12) : '';
    const summaryCommit = project?.overview?.summary_commit;
    if (summaryCommit && summaryCommit !== mapCommit) {
      $('#mapVersion').hidden = false;
      $('#mapVersion').append(textElement('div', '介紹版本 ' + summaryCommit.slice(0, 12)));
    }
    $('#projectCommit').textContent = project?.commit?.slice(0, 12) || '待分析'; $('#projectCommit').title = project?.commit || '';
    $('#mapWorkspace').hidden = !project?.commit;
    $('#toggleOverview').hidden = !project?.commit;
    const description = project?.overview?.summary || (project?.commit ? '尚未建立功能地圖，可先瀏覽檔案、搜尋方法或提問。' : '正在建立本機索引。');
    const introduction = description.split(/(?<=[。！？])\s*/u)[0];
    markdown($('.project-description'), introduction);
    renderWarnings($('.project-description'), project?.overview);
    const fullIntroduction = project?.overview?.summary?.trim() || '';
    markdown($('#overviewFull'), fullIntroduction);
    renderWarnings($('#overviewFull'), project?.overview);
    $('#overviewIntroduction').hidden = !fullIntroduction;
    const analysisRisk = risk => /索引|解析器|解析不完整|靜態關係/.test(risk);
    const productRisks = [...new Set((project?.overview?.risks || []).map(risk => risk.trim()).filter(risk => risk && !analysisRisk(risk)))];
    const risks = document.createElement('ul');
    risks.append(...productRisks.map(risk => textElement('li', risk)));
    $('#overviewRisks').replaceChildren(...(productRisks.length ? [risks] : []));
    $('#techStack').replaceChildren();
    const tech = (project?.overview?.claims || []).filter(claim => /^技術棧[／/]/.test(claim.text) && claim.evidence?.length && claim.status !== 'Unresolved');
    const colors = { python: '#326b96', java: '#a54f11', javascript: '#665900', typescript: '#2666a0', vue: '#237753', 'vue 3': '#237753', spring: '#427b22', sqlite: '#176086', postgresql: '#355f83', fastapi: '#007d70', docker: '#166ba0' };
    const technologies = /\b(?:Vue|TypeScript|JavaScript|Python|Java|Spring(?:\s+Boot)?|Vite|React|Angular|Node\.js|Cloudflare\s+(?:Pages|Workers)|Wrangler|Supabase|PostgreSQL|Postgres|SQLite|MySQL|Firebase(?:\s+(?:Authentication|Admin))?|jose|FastAPI|PyTorch|Web\s+MVC|JPA|Flyway|H2|Docker)\b(?:\s+v?\d+(?:\.\d+)*)?/gi;
    const seenTech = new Set();
    const canonical = name => name.replace(/^vue\b/i, 'Vue').replace(/^postgres(?:ql)?\b/i, 'PostgreSQL').replace(/\s+/g, ' ');
    for (const claim of tech) {
      const text = claim.text.replace(/^技術棧[／/][^：:]*[：:]\s*/, '');
      const item = document.createElement('details'); item.className = 'tech-evidence';
      const names = [...new Map((text.match(technologies) || []).map(canonical).map(name => [name.toLowerCase(), name])).values()].filter(name => !seenTech.has(name.toLowerCase())), summary = textElement('summary', '', 'tech-group');
      if (!names.length) continue;
      for (const name of names) {
        seenTech.add(name.toLowerCase());
        const category = claim.text.match(/^技術棧[／/]([^：:]+)/)?.[1] || '技術';
        const badge = textElement('span', '', 'tech-badge'); badge.title = text;
        badge.append(textElement('span', category, 'badge-category'), textElement('span', name, 'badge-name'));
        badge.style.backgroundColor = colors[name.toLowerCase()] || '#545c8c'; summary.append(badge);
      }
      item.append(summary, textElement('p', text), textElement('strong', statuses[claim.status]));
      claim.evidence.forEach(e => item.append(evidenceButton(e, mapCommit || project.commit))); $('#techStack').append(item);
    }
    const coverage = project?.coverage;
    $('#languages').replaceChildren(...(coverage?.languages || []).map(language => textElement('span', '解析語言 · ' + language)));
    $('#cacheState').textContent = !project?.commit ? '尚未索引' : project.head !== project.commit ? '顯示保存版本 · 待更新至 ' + project.head.slice(0, 12) : project.needs_index ? '目前版本 · 部分分析待完成' : '目前版本 · 可重用快取';
    $('#coverageNotice').textContent = !project?.commit ? '' : coverage?.errors.length || coverage?.excluded.some(item => /\.(vue|py|java|[cm]?[jt]sx?)$/i.test(item.path)) ? '功能辨識不完整：部分程式未納入分析。' : project?.needs_index || coverage?.state === 'partial' || coverage?.semantic_state === 'failed' ? '分析尚未完整或版本待更新，請查看分析狀態。' : '';
    const hasLimitations = Boolean($('#coverageNotice').textContent || productRisks.length);
    $('#overviewLimitations').hidden = !hasLimitations;
    $('#overviewMore').hidden = !fullIntroduction && !hasLimitations;
    $('#overviewMore > summary').textContent = hasLimitations ? '完整介紹與限制 · 有未確認事項' : '完整介紹與限制';
    $('#versionNotice').textContent = changedVersion ? '版本已更新；歷史回答保留原版本。' : '';
    // Keep the overview's limitations together; the analysis panel retains
    // file-level diagnostics and historical indexing notes.
    renderCoverage();
    const keepDetails = !changedProject && !changedVersion && hasDetailSelection();
    if (oldCommit !== project?.commit || !keepDetails) renderDetails();
    showScreen(state.screen, false, keepDetails);
    document.title = project ? project.name + ' · RepoLore' : 'RepoLore';
  }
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
  return { applyProject, renderCoverage, allNodes, features, fileNode, titleOf, featureFiles };
}
