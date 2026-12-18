import { $, $$, icon } from './modules/dom.js';
import { createApi } from './modules/api.js';
import { createAnswerRenderer, formatElapsed } from './modules/formatting.js';
import { createProject } from './modules/project.js';
import { createGraph } from './modules/graph.js';
import { answerMethods } from './modules/graph-data.js';
import { createDetails } from './modules/details.js';
import { createSource } from './modules/source.js';
import { createChat } from './modules/chat.js';
import { createModels, modelSelection } from './modules/models.js';
const state = { mapViews: new Map(), project: null, nodes: new Map(), selected: null, feature: null, screen: 'map', zoom: 1, autoFit: true, busy: false, chats: [], context: null, explanations: new Map(), explanationStates: new Map(), expandedGroups: new Set(), source: null, mapScroll: [0, 0], mapPageScroll: 0, detailScroll: 0 };
const diagram = $('#diagram'), viewport = $('#graphViewport'), panel = $('#detailPanel');
document.body.append(panel);
viewport.before($('.map-footer'));
let timer, operation = 0;
let reopenDetailsAfterReader = false;
const hasDetailSelection = () => panel.open || reopenDetailsAfterReader;
state.navigationEpoch = 0;
state.switching = false;

const { api, cancelPending } = createApi({ applyProject: project => applyProject(project), getSession: () => state.project?.session_id });
const { loadModels, resetModels } = createModels({ state, api });
const { evidenceButton, renderAnswer, renderClaim } = createAnswerRenderer({ loadSource: (...args) => loadSource(...args),
  getAnswerMethods: answer => answerMethods(answer, state.project, state.nodes),
  readExcerpt: (e, commit) => api('/api/source?' + new URLSearchParams({ commit, path: e.path, start: e.start, end: Math.min(e.end, e.start + 39) })) });
const { applyProject, allNodes, features, fileNode, titleOf, featureFiles } = createProject({ state, viewport, resetModels, hasDetailSelection, cancelPending,
  renderConversation: () => renderConversation(), renderDetails: () => renderDetails(), showScreen, evidenceButton });
const { renderDetails, explainNode, loadExplanations, updateExplanationStatus } = createDetails({ state, api, runModelWork, notify, setBusy, titleOf, featureFiles, fileNode,
  allNodes, evidenceButton, renderClaim, hasDetailSelection, refreshFlow: () => refreshFlow(), loadNodeSource: node => loadNodeSource(node), chooseNode: openDetails,
  askQuestion: question => openQuestion(question) });
const { loadNodeSource, loadSource, appendSource, renderSource } = createSource({ state, api, runBusy: runSource, notify, showScreen });
const { renderContext, renderConversation, resizeInput, requestAnswer, renderQuestionStatus, loadConversation, resumeConversation, newConversation } = createChat({ state, api,
  runBusy, runModelWork, applyProject, notify, titleOf, renderAnswer, showImpact: entry => showImpact(entry), showAnswerNode });
const { renderGraph, refreshFlow, focusNode, revealSelection, rememberMap, locateNode } = createGraph({ state, diagram, viewport,
  features, featureFiles, titleOf, chooseNode, openDetails, overview, evidenceButton, renderClaim,
  askQuestion: id => { state.selected = id; openQuestion(); }, returnToAnswer, explainNode });

function showImpact(entry) {
  if (state.screen === 'map') rememberMap();
  state.impact = { entry, chatScroll: $('#conversation').scrollTop, trigger: document.activeElement,
    previous: Object.fromEntries(['feature','selected','located','zoom','autoFit','mapScroll','mapPageScroll','mapKey'].map(key => [key,state[key]])) };
  state.feature = state.selected = state.located = null; state.mapKey = null;
  state.answerLocation = null;
  state.mapScroll = [0,0]; state.mapPageScroll = 0;
  showScreen('map', false); $('#impactScope').scrollIntoView({block:'start'});
}
function showAnswerNode(entry, id) {
  if (!answerMethods(entry.answer, state.project, state.nodes).some(n => n.id === id)) return;
  state.answerLocation = { entry, chatScroll: $('#conversation').scrollTop, trigger: document.activeElement,
    previous: Object.fromEntries(['feature','selected','located','zoom','autoFit','mapScroll','mapPageScroll','mapKey'].map(key => [key,state[key]])) };
  state.impact = null; locateNode(id);
}
function returnToAnswer() {
  const impact = state.impact || state.answerLocation; if (!impact) return;
  state.impact = state.answerLocation = null; Object.assign(state, impact.previous);
  showScreen('question', false);
  requestAnimationFrame(() => { $('#conversation').scrollTop = impact.chatScroll; if (impact.trigger?.isConnected) impact.trigger.focus({preventScroll:true}); });
}

function notify(text, error = false) { $('#statusMessage').textContent = text; $('#statusLine').classList.toggle('error', error); }
function setBusy(busy) {
  state.busy = busy; $('#statusLine').classList.toggle('busy', busy);
  for (const button of $$('#folderButton,#leaveButton,#projectSwitchButton')) button.disabled = state.switching;
  for (const button of $$('#indexButton,#mapButton,#newConversation')) button.disabled = busy;
  $('#retryExplanation').disabled = busy;
  for (const button of $$('.flow-refresh')) button.disabled = busy;
  const unavailable = busy || !state.project?.commit;
  for (const button of $$('.send-button,.retry-answer')) button.disabled = unavailable;
  for (const button of $$('#nextSource,#viewSource,.evidence-button,.source-row')) button.disabled = state.switching || state.sourceBusy;
  $('#questionInput').disabled = !state.project?.commit || state.switching; $('#relationsButton').disabled = !state.selected;
  const selected = state.nodes.get(state.selected);
  if (busy && selected?.path === state.source?.path && state.project?.commit === state.source?.commit) $('#viewSource').disabled = false;
  renderQuestionStatus();
  updateExplanationStatus();
}
async function runSource(message, work) {
  if (state.sourceBusy || state.switching) return;
  const epoch = state.navigationEpoch;
  state.sourceBusy = true; setBusy(state.busy);
  try { await work(); } catch (error) { if (epoch === state.navigationEpoch && error.name !== 'AbortError') notify(error.message, true); }
  finally { if (epoch === state.navigationEpoch) { state.sourceBusy = false; setBusy(state.busy); } }
}
async function runBusy(message, work) {
  if (state.busy) return;
  const started = performance.now(), current = ++operation;
  const tick = () => {
    $('#elapsed').textContent = formatElapsed(performance.now() - started, 'clock');
    const entry = state.chats.find(item => item.status === 'pending');
    if (entry?.element) entry.element.querySelector('.answer-elapsed').textContent = formatElapsed(performance.now() - entry.started);
  };
  setBusy(true); notify(message); tick(); timer = setInterval(tick, 250);
  const workTimer = timer;
  try { await work(); } catch (error) { if (current === operation && error.name !== 'AbortError') notify(error.message, true); }
  finally { clearInterval(workTimer); if (current === operation) { tick(); setBusy(false); } }
}
// prepare runs after any confirmation but before busy controls are disabled, so it can
// record UI state (such as which action keeps focus) that disabling would otherwise lose.
function runModelWork(message, work, notice = '', prepare = () => {}) {
  if (state.busy) return;
  const needsConsent = state.project?.sending_confirmed === false;
  if (!needsConsent && !notice) { prepare(); return runBusy(message, work); }
  const lines = needsConsent ? [
    '允許此專案透過你的 ChatGPT 帳號將資料送給 Codex 嗎？確認結果會保存在本機。',
    '提問、產生或更新說明、建立或更新功能地圖時，模型會選取程式碼片段、搜尋命中、檔案與符號資訊及 Git 歷史。',
    '建立索引、瀏覽地圖、閱讀來源、已存說明與對話都在本機進行。可透過 /api/exclusions 設定排除路徑。',
    '資料保留及訓練用途依 ChatGPT 方案與設定而定。https://openai.com/policies/'
  ] : [];
  lines.push(notice || '可在本機 /api/disclosures 查看累計送出紀錄。');
  const accepted = window.confirm(lines.join('\n\n'));
  if (!accepted) {
    notify('已取消送出，本機功能仍可使用');
    return;
  }
  prepare();
  return runBusy(message, async () => {
    if (needsConsent) {
      const { project } = await api('/api/consent', { accepted: true });
      applyProject(project);
    }
    await work();
  });
}
async function changeProject(action) {
  if (state.switching) return;
  const epoch = ++state.navigationEpoch;
  operation++; clearInterval(timer); cancelPending();
  state.busy = false; state.sourceBusy = false; state.explanationStates.clear(); state.switching = true;
  try {
    await runBusy(action === 'leave' ? '停止分析並返回專案選擇中' : state.project ? '停止分析並選擇資料夾中' : '開啟專案中', async () => {
      let result;
      try { result = await api(action === 'leave' ? '/api/leave' : '/api/select-folder', {}); }
      catch (error) {
        if (error.name === 'AbortError') throw error;
        if (state.project) {
          try { await loadConversation(); } catch (restoreError) { if (restoreError.name === 'AbortError') throw restoreError; }
        }
        throw error;
      }
      if ('project' in result) applyProject(result.project);
      state.switching = false; setBusy(true);
      if (action === 'leave') { notify('已返回專案選擇'); return; }
      if (result.cancelled) {
        if (state.project) {
          await loadConversation();
          notify(state.project.needs_index
            ? '已保留原專案，可在「分析狀態」重試未完成的內容'
            : '已取消選擇，可以繼續閱讀原專案');
          $('#projectSwitchButton').focus();
        } else {
          notify('已取消選擇，可重新選擇資料夾');
          $('#folderButton').focus();
        }
        return;
      }
      await restoreProject();
    });
  } finally { if (epoch === state.navigationEpoch) { state.switching = false; setBusy(state.busy); } }
}
function showScreen(screen, remember = true, restoreDetails = reopenDetailsAfterReader) {
  if (screen !== 'reader') reopenDetailsAfterReader = false;
  else if (state.screen !== 'reader') reopenDetailsAfterReader = panel.open;
  const returningFromSource = state.screen === 'reader' && screen !== 'reader';
  if (remember && state.screen === 'map') { state.mapScroll = [viewport.scrollLeft, 0]; state.mapPageScroll = window.scrollY; }
  if (panel.open) { state.detailScroll = $('.detail-body').scrollTop; panel.close(); }
  state.screen = screen; $('#emptyPage').hidden = Boolean(state.project); $('#appLayout').hidden = !state.project; $('#mainNavigation').hidden = !state.project; $('#appShell').hidden = !state.project;
  document.body.classList.toggle('bounded-screen', screen !== 'map');
  for (const key of ['map', 'question', 'reader']) $('#' + key + 'Page').hidden = key !== screen;
  panel.hidden = screen !== 'map' || !restoreDetails;
  $$('[data-screen]').forEach(button => { if (button.dataset.screen === screen) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  if (screen === 'map') {
    renderGraph(state.mapScroll);
    requestAnimationFrame(() => { viewport.scrollTo(...state.mapScroll); window.scrollTo(0, state.mapPageScroll); });
    if (restoreDetails) { panel.showModal(); requestAnimationFrame(() => $('.detail-body').scrollTop = state.detailScroll); }
  }
  if (screen === 'question') { state.unread = false; clearTimeout(state.notificationTimer); $('#answerNotification').hidden = true; renderContext(); renderConversation(); resizeInput(); }
  if (screen !== 'map') requestAnimationFrame(() => { if (state.screen !== 'map') window.scrollTo(0, 0); });
  renderQuestionStatus();
  if (returningFromSource) requestAnimationFrame(() => {
    if (state.sourceReturnFocus?.isConnected) { state.sourceReturnFocus.focus({ preventScroll: true }); return; }
    const candidates = $$('.evidence-button').filter(button => button.dataset.evidence === state.sourceReturnEvidence && button.closest('#' + screen + 'Page'));
    const replacement = candidates.find(button => state.sourceReturnRegion && button.closest(state.sourceReturnRegion)) || candidates[0];
    if (replacement) {
      for (let parent = replacement.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
      replacement.focus({ preventScroll: true });
    }
  });
}
function chooseNode(id) {
  const node = state.nodes.get(id); if (!node) { overview(); return; }
  if (node.type === 'Feature' && state.feature !== id) rememberMap();
  state.selected = id;
  if (node.type === 'Feature') state.feature = id;
  showScreen('map');
  requestAnimationFrame(() => {
    if (node.type === 'Feature') {
      $('.map-heading').scrollIntoView({ block: 'start' });
      $('#featureTitle').focus({ preventScroll: true });
      state.mapPageScroll = window.scrollY;
    } else focusNode(id);
  });
}
function openDetails(id, callGroup) {
  const node = state.nodes.get(id); if (id && !node) return;
  if (node?.type === 'Feature') { chooseNode(id); return; }
  if (!panel.open) {
    $('#relatedCalls').removeAttribute('data-node');
    state.detailReturnFocus = document.activeElement;
    state.mapScroll = [viewport.scrollLeft, 0]; state.mapPageScroll = window.scrollY;
    state.detailTrigger = id || 'project';
    state.detailReturnGroup = document.activeElement?.dataset.callGroup;
    state.detailFromSupplementary = document.activeElement?.classList.contains('supplementary-node');
  }
  state.selected = id; state.detailScroll = 0;
  renderGraph(state.mapScroll);
  $('#technicalDetails').open = false; renderDetails(); panel.hidden = false;
  if (!panel.open) panel.showModal();
  $('.detail-body').scrollTop = 0; $('#closeDetail').focus({ preventScroll: true });
  if (callGroup) {
    const group = $$('#relatedCalls details').find(item => item.dataset.callGroup === callGroup);
    if (group) { group.open = true; group.querySelector('summary').focus(); }
  }
}
function closePanel() {
  panel.close(); panel.hidden = true;
  const peerLink = state.detailReturnFocus?.closest('.call-peer');
  if (peerLink && state.impact) {
    state.selected = peerLink.closest('.graph-node').dataset.node;
    renderGraph(state.mapScroll);
  }
  requestAnimationFrame(() => {
    viewport.scrollTo(...state.mapScroll); window.scrollTo(0, state.mapPageScroll);
    if (state.detailReturnFocus?.isConnected) { state.detailReturnFocus.focus({ preventScroll: true }); return; }
    if (peerLink && state.impact) {
      const link = $$('.graph-node.selected .call-peer').find(item => item.dataset.direction === peerLink.dataset.direction);
      if (link) { link.focus({ preventScroll: true }); return; }
    }
    if (state.detailReturnGroup) {
      const more = $$('.graph-node .call-more').find(item => item.closest('.graph-node').dataset.node === state.detailTrigger && item.dataset.callGroup === state.detailReturnGroup);
      if (more) { more.focus({preventScroll:true}); return; }
    }
    $$(state.detailFromSupplementary ? '.supplementary-node' : '.node-explain,.catalog-explain').find(button => button.dataset.explain === state.detailTrigger && button.getClientRects().length)?.focus({ preventScroll: true });
  });
}
function overview() { rememberMap(); const feature = state.feature; state.selected = state.feature = state.located = null; showScreen('map', false); if (feature) requestAnimationFrame(() => focusNode(feature)); }
async function indexProject(retryParser = false) {
  notify('正在建立本機索引');
  const result = await api('/api/index', { retry_parser: retryParser });
  applyProject(result.project);
  notify('本機索引已完成，可以開始問答');
}
function openQuestion(question) {
  state.context = state.selected; showScreen('question');
  if (typeof question === 'string') $('#questionInput').value = question;
  resizeInput(); $('#questionInput').focus();
}
async function restoreProject() {
  const conversation = await resumeConversation();
  if (state.remoteWork?.alive === false) { notify('後端已停止；請重新選取專案後重試', true); return; }
  await loadModels(conversation.model, conversation.reasoning_effort);
  if (state.project.needs_index) await indexProject();
  else notify('已載入本機索引，可以開始問答');
  await loadExplanations();
}
$('#newConversation').addEventListener('click', newConversation);
$('#askNode').addEventListener('click', openQuestion);
$('#questionGraph').addEventListener('click', () => {
  const node = state.nodes.get(state.context);
  if (!node) return;
  if (node.type === 'Feature' && state.feature === node.id && !state.impact) {
    state.selected = node.id;
    showScreen('map');
    requestAnimationFrame(() => $('#featureFlow .flow-ask')?.focus({ preventScroll: true }));
  } else {
    state.impact = state.answerLocation = null;
    locateNode(node.id);
  }
});
$('#answerNotification button').addEventListener('click', () => { showScreen('question'); $('#questionInput').focus(); });
$('#folderButton').addEventListener('click', () => changeProject('select'));
$('#leaveButton').addEventListener('click', () => changeProject('leave'));
$('#projectSwitchButton').addEventListener('click', () => { const menu=$('#projectSwitchMenu'); menu.hidden=!menu.hidden; $('#projectSwitchButton').setAttribute('aria-expanded',String(!menu.hidden)); });
document.addEventListener('click', event => { if (!event.target.closest('#projectSwitch')) { $('#projectSwitchMenu').hidden=true; $('#projectSwitchButton').setAttribute('aria-expanded','false'); } });
$('#projectSwitch').addEventListener('keydown', event => { if(event.key==='Escape') { $('#projectSwitchMenu').hidden=true; $('#projectSwitchButton').setAttribute('aria-expanded','false'); $('#projectSwitchButton').focus(); event.stopPropagation(); } });
$('#indexButton').addEventListener('click', () => runBusy('檢查本機索引中', async () => {
  await indexProject(state.project.coverage?.state === 'partial');
  await loadExplanations();
}));
$('#mapButton').addEventListener('click', () => {
  const rebuild = state.project.map?.status === 'current';
  return runModelWork('正在建立功能地圖', async () => {
    const result = await api('/api/map', { ...modelSelection(state), rebuild });
    applyProject(result.project);
    await loadExplanations();
    notify('功能地圖已更新');
  }, '本次建立或更新功能地圖時，模型會自行選擇讀取哪些片段。單次請求有送出上限。完成後可在送出紀錄（/api/disclosures）查看實際送出內容。');
});
$$('[data-screen]').forEach(button => button.addEventListener('click', () => button.dataset.screen === 'question' && state.screen === 'map' ? openQuestion() : showScreen(button.dataset.screen)));
$('#questionForm').addEventListener('submit', event => {
  event.preventDefault(); const question = $('#questionInput').value.trim(); if (!question || state.busy || composing) return;
  requestAnswer({ id: crypto.randomUUID(), question, node: state.context });
});
let composing = false;
$('#questionInput').addEventListener('compositionstart', () => composing = true);
$('#questionInput').addEventListener('compositionend', () => { composing = false; resizeInput(); });
$('#questionInput').addEventListener('input', resizeInput);
$('#questionInput').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !composing) { event.preventDefault(); $('#questionForm').requestSubmit(); }
});
new ResizeObserver(resizeInput).observe($('#questionPage'));
$('#closeDetail').addEventListener('click', closePanel);
panel.addEventListener('cancel', event => { event.preventDefault(); closePanel(); });
$('#relationsButton').addEventListener('click', () => { if (state.selected) focusNode(state.selected); });
$('#toggleOverview').addEventListener('click', () => { const expanded = $('.project-overview').classList.toggle('expanded'); $('#toggleOverview').setAttribute('aria-expanded', String(expanded)); $('#toggleOverview').setAttribute('aria-label', expanded ? '收合專案資訊與技術標籤' : '展開專案資訊與技術標籤'); $('#toggleOverview').title = $('#toggleOverview').getAttribute('aria-label'); if (!expanded) $$('#techStack details').forEach(item => item.open = false); });
$('#techStack').addEventListener('click', event => { if (event.target.closest('summary') && !$('.project-overview').classList.contains('expanded')) $('#toggleOverview').click(); });
function setNavigation(collapsed) { $('#appShell').classList.toggle('nav-collapsed', collapsed); $('#toggleNavigation').setAttribute('aria-expanded', String(!collapsed)); $('#toggleNavigation').setAttribute('aria-label', collapsed ? '展開導覽' : '收合導覽'); $('#toggleNavigation').title = collapsed ? '展開導覽' : '收合導覽'; }
$('#toggleNavigation').addEventListener('click', () => setNavigation(!$('#appShell').classList.contains('nav-collapsed')));
const compactNavigation = matchMedia('(max-width:850px)');
setNavigation(compactNavigation.matches);
compactNavigation.addEventListener('change', event => { if (event.matches) setNavigation(true); });
$('#questionContext').addEventListener('click', () => { state.context = null; renderContext(); if (!state.chats.length) renderConversation(); $('#questionInput').focus(); });
$('#viewSource').addEventListener('click', () => { const node = state.nodes.get(state.selected); if (node) loadNodeSource(node); });
$('#retryExplanation').addEventListener('click', () => { const node = state.nodes.get(state.selected); if (node) explainNode(node); });
$('#nextSource').addEventListener('click', () => runSource('讀取後續內容中', async () => { const scroll = $('.reader-scroll').scrollTop; await appendSource(); renderSource(); $('.reader-scroll').scrollTop = scroll; notify('來源已載入'); }));
$('#closeReader').addEventListener('click', () => showScreen(state.source?.returnScreen || 'map'));
$('#readerMode').addEventListener('click', () => { state.source.raw = !state.source.raw; renderSource(); });
$('#wrapSource').addEventListener('click', () => { state.source.wrapped = !state.source.wrapped; renderSource(); });
document.addEventListener('keydown', event => { if (event.key !== 'Escape') return; if (state.screen === 'reader') showScreen(state.source.returnScreen); else if (state.screen === 'map' && panel.open) closePanel(); });
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || !state.project || event.isComposing) return;
  event.preventDefault();
  if (panel.open || state.impact) return;
  showScreen('map');
  $('#quickLocate').scrollIntoView({ block: 'nearest' });
  $('#quickLocate').focus({ preventScroll: true }); $('#quickLocate').select();
});
function saveReadingPosition() {
  if (!state.project || state.switching) return;
  if (state.screen === 'map') rememberMap();
  const source = state.source && Object.fromEntries(['path', 'commit', 'anchor', 'end', 'raw', 'wrapped', 'returnScreen'].map(key => [key, state.source[key]]));
  try {
    sessionStorage.setItem('pua-reading', JSON.stringify({ path: state.project.path, commit: state.project.commit,
      screen: state.screen, selected: state.selected, feature: state.feature, located: state.located, context: state.context,
      zoom: state.zoom, autoFit: state.autoFit, mapViews: [...state.mapViews], expandedGroups: [...state.expandedGroups],
      mapScroll: [viewport.scrollLeft, 0], mapPageScroll: state.screen === 'map' ? window.scrollY : state.mapPageScroll,
      panelOpen: hasDetailSelection(), detailScroll: $('.detail-body').scrollTop, draft: $('#questionInput').value,
      chatScroll: $('#conversation').scrollTop, source, readerScroll: $('.reader-scroll').scrollTop }));
  } catch { /* Optional browser storage must not block normal usage. */ }
}
async function restoreReadingPosition() {
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem('pua-reading')); } catch { return; }
  if (!saved || saved.path !== state.project?.path) return;
  if (saved.commit !== state.project.commit) { notify('專案版本已改變，已返回目前版本總覽'); return; }
  for (const key of ['selected', 'feature', 'located', 'context']) state[key] = state.nodes.has(saved[key]) ? saved[key] : null;
  Object.assign(state, { zoom: Math.max(.5, Math.min(2, Number(saved.zoom) || 1)), autoFit: Boolean(saved.autoFit),
    mapViews: new Map(saved.mapViews || []), expandedGroups: new Set(saved.expandedGroups || []),
    mapScroll: saved.mapScroll || [0, 0], mapPageScroll: saved.mapPageScroll || 0,
    detailScroll: saved.detailScroll || 0 });
  const restoreDetails = Boolean(saved.panelOpen && state.selected && state.nodes.get(state.selected)?.type !== 'Feature');
  if (saved.panelOpen && state.nodes.get(state.selected)?.type === 'Feature') state.feature = state.selected;
  $('#questionInput').value = saved.draft || '';
  showScreen(saved.screen === 'question' ? 'question' : 'map', false, restoreDetails);
  state.restoreChatScroll = saved.chatScroll || 0;
  if (saved.screen === 'reader' && saved.source) {
    const source = saved.source;
    showScreen(source.returnScreen === 'question' ? 'question' : 'map', false, restoreDetails);
    await loadSource(source.path, source.anchor, source.anchor, source.commit);
    if (state.source) {
      while (state.source.end < source.end && state.source.end < state.source.total_lines) await appendSource();
      Object.assign(state.source, { raw: source.raw, wrapped: source.wrapped }); renderSource();
      requestAnimationFrame(() => $('.reader-scroll').scrollTop = saved.readerScroll || 0);
    }
  }
}
window.addEventListener('pagehide', saveReadingPosition);
api('/api/project').then(async result => {
  applyProject(result.project);
  notify('');
  if (result.project) {
    await restoreReadingPosition();
    runBusy('載入專案中', async () => {
      const work = restoreProject();
      await work;
      if (state.restoreChatScroll !== undefined) { $('#conversation').scrollTop = state.restoreChatScroll; delete state.restoreChatScroll; }
    });
  }
}).catch(error => {
  if (error.name === 'AbortError') return;
  if (!state.project) applyProject(null);
  notify(error.message, true);
});
