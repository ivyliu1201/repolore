import { $, $$, icon } from './modules/dom.js';
import { createApi } from './modules/api.js';
import { createAnswerRenderer } from './modules/formatting.js';
import { createProject } from './modules/project.js';
import { createGraph } from './modules/graph.js';
import { answerMethods } from './modules/graph-data.js';
import { createPreparation } from './modules/preparation.js';
import { createDetails } from './modules/details.js';
import { createSource } from './modules/source.js';
import { createChat } from './modules/chat.js';
import { createModels, modelSelection } from './modules/models.js';
const state = { mapViews: new Map(), project: null, nodes: new Map(), selected: null, feature: null, file: null, view: 'mindmap', screen: 'map', zoom: 1, autoFit: true, busy: false, chats: [], context: null, explanations: new Map(), expandedGroups: new Set(), panelOpen: false, source: null, mapScroll: [0, 0], mapPageScroll: 0, detailScroll: 0 };
const diagram = $('#diagram'), viewport = $('#graphViewport'), panel = $('#detailPanel');
document.body.append(panel);
viewport.before($('.map-footer'));
let timer, operation = 0;
state.navigationEpoch = 0;
state.switching = false;

const { api, cancelPending } = createApi({ applyProject: project => applyProject(project), getSession: () => state.project?.session_id });
const { loadModels, resetModels } = createModels({ state, api });
const { evidenceButton, renderAnswer, renderClaim } = createAnswerRenderer({ loadSource: (...args) => loadSource(...args),
  getAnswerMethods: answer => answerMethods(answer, state.project, state.nodes),
  readExcerpt: (e, commit) => api('/api/source?' + new URLSearchParams({ commit, path: e.path, start: e.start, end: Math.min(e.end, e.start + 39) })) });
const { applyProject, allNodes, features, fileNode, titleOf, featureFiles } = createProject({ state, viewport, resetModels,
  renderConversation: () => renderConversation(), renderDetails: () => renderDetails(), showScreen, evidenceButton });
const preparation = createPreparation({
  getContext: () => ({ project: state.project, nodes: state.nodes, selected: state.selected,
    epoch: state.navigationEpoch, panelOpen: state.panelOpen, busy: state.busy,
    foregroundWork: state.foregroundWork, resumeAt: state.preparationResumeAt, selection: modelSelection(state) }),
  api, explanations: state.explanations, titleOf, loadExplanation: (...args) => loadExplanation(...args), notify,
  setProgress: text => { $('#cacheState').textContent = text; },
  onDetailsChanged: () => renderDetails(), updateExplanationStatus: () => updateExplanationStatus(),
  refreshFlow: () => refreshFlow(),
  onTurnComplete: () => {
    const pending = state.chats.find(entry => entry.status === 'pending');
    if (pending?.element) pending.element.querySelector('.pending-answer').lastChild.textContent = '正在分析…';
  },
});
const { renderDetails, loadExplanation, explainNode, refreshExplanation, prepareExplanations, hasMissingExplanations, updateExplanationStatus } = createDetails({ state, preparation, api, runBusy, notify, setBusy, titleOf, featureFiles, fileNode,
  allNodes, evidenceButton, renderClaim, refreshFlow: () => refreshFlow(), loadNodeSource: node => loadNodeSource(node), chooseNode: openDetails,
  askQuestion: question => openQuestion(question) });
const { loadNodeSource, loadSource, appendSource, renderSource } = createSource({ state, api, runBusy: runSource, notify, showScreen });
const { renderContext, renderConversation, resizeInput, requestAnswer, renderQuestionStatus, loadConversation, resumeConversation, newConversation } = createChat({ state, getPreparationTurn: () => preparation.currentTurn, api,
  runBusy, applyProject, notify, titleOf, renderAnswer, showImpact: entry => showImpact(entry), showAnswerNode });
const { renderGraph, refreshFlow, focusNode, revealSelection, rememberMap, locateNode } = createGraph({ state, diagram, viewport,
  features, featureFiles, titleOf, chooseNode, openDetails, overview, evidenceButton, renderClaim,
  askQuestion: id => { state.selected = id; openQuestion(); }, returnToAnswer, preparation, refreshExplanation });

function showImpact(entry) {
  if (state.screen === 'map') rememberMap();
  state.impact = { entry, chatScroll: $('#conversation').scrollTop, trigger: document.activeElement,
    previous: Object.fromEntries(['feature','selected','located','zoom','autoFit','mapScroll','mapPageScroll','mapKey'].map(key => [key,state[key]])) };
  state.feature = state.selected = state.located = null; state.panelOpen = false; state.mapKey = null;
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
  state.impact = state.answerLocation = null; Object.assign(state, impact.previous); state.panelOpen = false;
  showScreen('question', false);
  requestAnimationFrame(() => { $('#conversation').scrollTop = impact.chatScroll; if (impact.trigger?.isConnected) impact.trigger.focus({preventScroll:true}); });
}

function notify(text, error = false) { $('#statusMessage').textContent = text; $('#statusLine').classList.toggle('error', error); }
function setBusy(busy) {
  state.busy = busy; $('#statusLine').classList.toggle('busy', busy);
  for (const button of $$('#folderButton,#leaveButton,#projectSwitchButton')) button.disabled = state.switching;
  for (const button of $$('#indexButton,#newConversation')) button.disabled = busy || state.preparing;
  $('#retryExplanation').disabled = busy;
  for (const button of $$('.flow-refresh')) button.disabled = busy;
  const unavailable = busy || !state.project?.overview;
  for (const button of $$('.send-button,.retry-answer')) button.disabled = unavailable;
  for (const button of $$('#nextSource,#viewSource,.evidence-button,.source-row')) button.disabled = state.switching || state.sourceBusy;
  $('#questionInput').disabled = !state.project?.overview || state.switching; $('#relationsButton').disabled = !state.selected;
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
    const seconds = Math.floor((performance.now() - started) / 1000); $('#elapsed').textContent = '已用 ' + String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    const entry = state.chats.find(item => item.status === 'pending');
    if (entry?.element) entry.element.querySelector('.answer-elapsed').textContent = '已用 ' + Math.floor((performance.now() - entry.started) / 1000) + ' 秒';
  };
  setBusy(true); notify(message); tick(); timer = setInterval(tick, 250);
  const workTimer = timer;
  try { await work(); } catch (error) { if (current === operation && error.name !== 'AbortError') notify(error.message, true); }
  finally { clearInterval(workTimer); if (current === operation) { tick(); setBusy(false); } }
}
async function changeProject(action) {
  if (state.switching) return;
  const epoch = ++state.navigationEpoch;
  operation++; clearInterval(timer); cancelPending();
  state.busy = false; state.preparing = false; state.sourceBusy = false; state.foregroundWork = null; state.switching = true;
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
          notify(state.project.needs_index || hasMissingExplanations()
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
// Repository HTML is text; supported Markdown is built exclusively with DOM nodes.
function showScreen(screen, remember = true) {
  const returningFromSource = state.screen === 'reader' && screen !== 'reader';
  if (remember && state.screen === 'map') { state.mapScroll = [viewport.scrollLeft, 0]; state.mapPageScroll = window.scrollY; }
  if (panel.open) { state.detailScroll = $('.detail-body').scrollTop; panel.close(); }
  state.screen = screen; $('#emptyPage').hidden = Boolean(state.project); $('#appLayout').hidden = !state.project; $('#mainNavigation').hidden = !state.project; $('#appShell').hidden = !state.project;
  document.body.classList.toggle('bounded-screen', screen !== 'map');
  for (const key of ['map', 'question', 'reader']) $('#' + key + 'Page').hidden = key !== screen;
  panel.hidden = screen !== 'map' || !state.panelOpen;
  $$('[data-screen]').forEach(button => { if (button.dataset.screen === screen) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  if (screen === 'map') {
    renderGraph(state.mapScroll);
    requestAnimationFrame(() => { viewport.scrollTo(...state.mapScroll); window.scrollTo(0, state.mapPageScroll); });
    if (state.panelOpen) { panel.showModal(); requestAnimationFrame(() => $('.detail-body').scrollTop = state.detailScroll); }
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
  if (node.type === 'Feature') { state.feature = id; state.file = null; state.view = 'mindmap'; }
  state.panelOpen = false; showScreen('map');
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
  state.selected = id; state.panelOpen = true; state.detailScroll = 0;
  renderGraph(state.mapScroll);
  $('#technicalDetails').open = false; renderDetails(); panel.hidden = false;
  if (!panel.open) panel.showModal();
  $('.detail-body').scrollTop = 0; $('#closeDetail').focus({ preventScroll: true });
  if (callGroup) {
    const group = $$('#relatedCalls details').find(item => item.dataset.callGroup === callGroup);
    if (group) { group.open = true; group.querySelector('summary').focus(); }
  }
  if (node) explainNode(node);
}
function closePanel() {
  state.panelOpen = false; panel.close(); panel.hidden = true;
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
function overview() { rememberMap(); const feature = state.feature; state.selected = state.feature = state.file = state.located = null; state.view = 'mindmap'; state.panelOpen = false; showScreen('map', false); if (feature) requestAnimationFrame(() => focusNode(feature)); }
async function ensureIndex() {
  if (!state.project?.needs_index) { notify('已載入上次整理的專案介紹'); return; }
  notify(state.project.commit ? '正在更新專案介紹，目前顯示上次整理的版本' : '正在閱讀專案，整理主要功能');
  const result = await api('/api/index', modelSelection(state));
  applyProject(result.project);
  notify(result.project.needs_index ? '部分內容尚未整理完成，可在「分析狀態」重試' : '專案介紹已就緒');
}
function openQuestion(question) {
  state.context = state.selected; state.panelOpen = false; showScreen('question');
  if (typeof question === 'string') $('#questionInput').value = question;
  resizeInput(); $('#questionInput').focus();
}
async function restoreProject() {
  const conversation = await resumeConversation();
  if (state.remoteWork?.alive === false) { notify('後端已停止；請重新選取專案後重試', true); return; }
  await loadModels(conversation.model, conversation.reasoning_effort);
  await ensureIndex();
  await prepareProject();
}
async function prepareProject() {
  const epoch = state.navigationEpoch;
  state.preparing = true; setBusy(state.project?.preparation_version !== 1);
  try { await prepareExplanations(); }
  finally { if (epoch === state.navigationEpoch) { state.preparing = false; setBusy(state.busy); refreshFlow(); } }
}
$('#newConversation').addEventListener('click', newConversation);
$('#askNode').addEventListener('click', openQuestion);
$('#questionGraph').addEventListener('click', () => {
  const node = state.nodes.get(state.context);
  if (!node) return;
  state.panelOpen = false;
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
$('#indexButton').addEventListener('click', () => runBusy('準備專案說明中', async () => {
  if (state.project.needs_index || !hasMissingExplanations()) {
    const retryParser = state.project.coverage?.state === 'partial';
    const result = await api('/api/index', { refresh_overview: !state.project.needs_index && !retryParser, retry_parser: retryParser, ...modelSelection(state) });
    applyProject(result.project);
  }
  await prepareProject();
}));
$$('[data-screen]').forEach(button => button.addEventListener('click', () => button.dataset.screen === 'question' && state.screen === 'map' ? openQuestion() : showScreen(button.dataset.screen)));
$('#questionForm').addEventListener('submit', event => {
  event.preventDefault(); const question = $('#questionInput').value.trim(); if (!question || state.busy || composing) return;
  const entry = { id: crypto.randomUUID(), question, node: state.context }; state.chats.push(entry);
  $('#questionInput').value = ''; resizeInput(); requestAnswer(entry);
  $('#conversation').scrollTop = $('#conversation').scrollHeight;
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
$('#retryExplanation').addEventListener('click', () => { const node = state.nodes.get(state.selected); if (node) state.explanations.has(state.project.commit + ':' + node.id) ? refreshExplanation(node) : explainNode(node); });
$('#nextSource').addEventListener('click', () => runSource('讀取後續內容中', async () => { const scroll = $('.reader-scroll').scrollTop; await appendSource(); renderSource(); $('.reader-scroll').scrollTop = scroll; notify('來源已載入'); }));
$('#closeReader').addEventListener('click', () => showScreen(state.source?.returnScreen || 'map'));
$('#readerMode').addEventListener('click', () => { state.source.raw = !state.source.raw; renderSource(); });
$('#wrapSource').addEventListener('click', () => { state.source.wrapped = !state.source.wrapped; renderSource(); });
document.addEventListener('keydown', event => { if (event.key !== 'Escape') return; if (state.screen === 'reader') showScreen(state.source.returnScreen); else if (state.screen === 'map' && state.panelOpen) closePanel(); });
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
      panelOpen: state.panelOpen, detailScroll: $('.detail-body').scrollTop, draft: $('#questionInput').value,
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
    panelOpen: Boolean(saved.panelOpen && state.selected && state.nodes.get(state.selected)?.type !== 'Feature'), detailScroll: saved.detailScroll || 0 });
  if (saved.panelOpen && state.nodes.get(state.selected)?.type === 'Feature') state.feature = state.selected;
  $('#questionInput').value = saved.draft || '';
  showScreen(saved.screen === 'question' ? 'question' : 'map', false);
  state.restoreChatScroll = saved.chatScroll || 0;
  if (saved.screen === 'reader' && saved.source) {
    const source = saved.source;
    showScreen(source.returnScreen === 'question' ? 'question' : 'map', false);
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
