import { $, $$, icon } from './modules/dom.js';
import { createApi } from './modules/api.js';
import { createAnswerRenderer } from './modules/formatting.js';
import { createProject } from './modules/project.js';
import { createGraph } from './modules/graph.js';
import { createDetails } from './modules/details.js';
import { createSource } from './modules/source.js';
import { createChat } from './modules/chat.js';
import { createModels, modelSelection } from './modules/models.js';
const state = { mapViews: new Map(), project: null, nodes: new Map(), selected: null, feature: null, file: null, view: 'mindmap', screen: 'map', zoom: 1, autoFit: true, busy: false, chats: [], context: null, explanations: new Map(), expandedGroups: new Set(), panelOpen: false, source: null, mapScroll: [0, 0], mapPageScroll: 0, detailScroll: 0 };
const diagram = $('#diagram'), viewport = $('#graphViewport'), panel = $('#detailPanel');
document.body.append(panel);
$('.map-surface').insertBefore($('.map-footer'), viewport);
let timer, operation = 0;
state.navigationEpoch = 0;
state.switching = false;

const { api, cancelPending } = createApi({ applyProject: project => applyProject(project), getSession: () => state.project?.session_id });
const { loadModels, resetModels } = createModels({ state, api });
const { evidenceButton, renderAnswer } = createAnswerRenderer({ loadSource: (...args) => loadSource(...args) });
const { applyProject, allNodes, features, fileNode, titleOf, featureFiles } = createProject({ state, viewport, resetModels,
  renderConversation: () => renderConversation(), renderDetails: () => renderDetails(), showScreen, evidenceButton });
const { renderDetails, explainNode, prepareExplanations, hasMissingExplanations, updateExplanationStatus } = createDetails({ state, api, runBusy, notify, setBusy, titleOf, featureFiles, fileNode,
  allNodes, evidenceButton, loadNodeSource: node => loadNodeSource(node), chooseNode: openDetails });
const { loadNodeSource, loadSource, appendSource, renderSource } = createSource({ state, api, runBusy: runSource, notify, showScreen });
const { renderContext, renderConversation, resizeInput, requestAnswer, renderQuestionStatus, loadConversation, newConversation } = createChat({ state, api,
  runBusy, applyProject, notify, titleOf, renderAnswer });
const { renderGraph, focusNode, revealSelection, rememberMap } = createGraph({ state, diagram, viewport,
  features, featureFiles, titleOf, chooseNode, openDetails, overview, evidenceButton });

function notify(text, error = false) { $('#statusMessage').textContent = text; $('#statusLine').classList.toggle('error', error); }
function setBusy(busy) {
  state.busy = busy; $('#statusLine').classList.toggle('busy', busy);
  for (const button of $$('#folderButton,#leaveButton')) button.disabled = state.switching;
  for (const button of $$('#indexButton,#newConversation,#retryExplanation')) button.disabled = busy || state.preparing;
  const unavailable = busy || !state.project?.overview;
  for (const button of $$('.send-button,.retry-answer')) button.disabled = unavailable;
  for (const button of $$('#nextSource,#viewSource,.evidence-button,.source-row')) button.disabled = state.switching || state.sourceBusy;
  $('#questionInput').disabled = unavailable; $('#relationsButton').disabled = !state.selected;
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
    await runBusy(action === 'leave' ? '停止分析並返回專案選擇中' : '停止分析並選擇資料夾中', async () => {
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
        if (state.project) await loadConversation();
        notify('已取消選擇；未完成的分析可重試'); return;
      }
      await restoreProject();
    });
  } finally { if (epoch === state.navigationEpoch) { state.switching = false; setBusy(state.busy); } }
}
// Repository HTML is text; supported Markdown is built exclusively with DOM nodes.
function showScreen(screen, remember = true) {
  if (remember && state.screen === 'map') { state.mapScroll = [viewport.scrollLeft, 0]; state.mapPageScroll = window.scrollY; }
  if (panel.open) { state.detailScroll = $('.detail-body').scrollTop; panel.close(); }
  state.screen = screen; $('#emptyPage').hidden = Boolean(state.project); $('#appLayout').hidden = !state.project; $('#mainNavigation').hidden = !state.project; $('#appShell').hidden = !state.project;
  document.body.classList.toggle('bounded-screen', screen !== 'map');
  $('#assistantButton').hidden = !state.project || screen === 'question';
  for (const key of ['map', 'question', 'reader']) $('#' + key + 'Page').hidden = key !== screen;
  panel.hidden = screen !== 'map' || !state.panelOpen;
  $$('[data-screen]').forEach(button => { if (button.dataset.screen === screen) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  if (screen === 'map') {
    renderGraph(state.mapScroll);
    requestAnimationFrame(() => { viewport.scrollTo(...state.mapScroll); window.scrollTo(0, state.mapPageScroll); });
    if (state.panelOpen) { panel.showModal(); requestAnimationFrame(() => $('.detail-body').scrollTop = state.detailScroll); }
  }
  if (screen === 'question') { state.unread = false; clearTimeout(state.notificationTimer); $('#answerNotification').hidden = true; renderContext(); renderConversation(); resizeInput(); }
  renderQuestionStatus();
}
function chooseNode(id) {
  const node = state.nodes.get(id); if (!node) { overview(); return; }
  if (node.type === 'Feature' && state.feature !== id) rememberMap();
  state.selected = id;
  if (node.type === 'Feature') { state.feature = id; state.file = null; state.view = 'mindmap'; }
  state.panelOpen = false; showScreen('map');
  requestAnimationFrame(() => focusNode(id));
}
function openDetails(id) {
  const node = state.nodes.get(id); if (id && !node) return;
  if (!panel.open) {
    state.mapScroll = [viewport.scrollLeft, 0]; state.mapPageScroll = window.scrollY;
    state.detailTrigger = id || 'project';
    state.detailFromSupplementary = document.activeElement?.classList.contains('supplementary-node');
  }
  state.selected = id; state.panelOpen = true; state.detailScroll = 0;
  renderGraph(state.mapScroll);
  $('#technicalDetails').open = false; renderDetails(); panel.hidden = false;
  if (!panel.open) panel.showModal();
  $('.detail-body').scrollTop = 0; $('#closeDetail').focus({ preventScroll: true });
  if (node) explainNode(node);
}
function closePanel() {
  state.panelOpen = false; panel.close(); panel.hidden = true;
  requestAnimationFrame(() => {
    viewport.scrollTo(...state.mapScroll); window.scrollTo(0, state.mapPageScroll);
    $$(state.detailFromSupplementary ? '.supplementary-node' : '.node-explain').find(button => button.dataset.explain === state.detailTrigger)?.focus({ preventScroll: true });
  });
}
function overview() { rememberMap(); const feature = state.feature; state.selected = state.feature = state.file = null; state.view = 'mindmap'; state.panelOpen = false; showScreen('map', false); if (feature) requestAnimationFrame(() => focusNode(feature)); }
async function ensureIndex() {
  if (!state.project?.needs_index) { notify('已載入保存的索引與概述'); return; }
  notify(state.project.commit ? '更新中 · 顯示保存版本 ' + state.project.commit.slice(0, 12) : '建立索引與分析概述中');
  const result = await api('/api/index', modelSelection(state)); applyProject(result.project); notify(result.project.needs_index ? '部分分析尚未完成，可檢視分析狀態後重試' : '索引與概述已完成');
}
function openQuestion() { state.context = state.selected; state.panelOpen = false; showScreen('question'); $('#questionInput').focus(); }
async function restoreProject() {
  const conversation = await loadConversation();
  await loadModels(conversation.model, conversation.reasoning_effort);
  await ensureIndex();
  await prepareProject();
}
async function prepareProject() {
  const epoch = state.navigationEpoch;
  state.preparing = true; setBusy(state.project?.preparation_version !== 1);
  try { await prepareExplanations(); }
  finally { if (epoch === state.navigationEpoch) { state.preparing = false; setBusy(state.busy); } }
}
$('#newConversation').addEventListener('click', newConversation);
$('#askNode').addEventListener('click', openQuestion);
$('#assistantButton').addEventListener('click', openQuestion);
$('#questionGraph').addEventListener('click', () => { state.panelOpen = false; showScreen('map'); });
$('#answerNotification button').addEventListener('click', () => { showScreen('question'); $('#questionInput').focus(); });
$('#folderButton').addEventListener('click', () => changeProject('select'));
$('#leaveButton').addEventListener('click', () => changeProject('leave'));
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
setNavigation(true);
compactNavigation.addEventListener('change', event => { if (event.matches) setNavigation(true); });
$('#questionContext').addEventListener('click', () => { state.context = null; renderContext(); if (!state.chats.length) renderConversation(); });
$('#viewSource').addEventListener('click', () => { const node = state.nodes.get(state.selected); if (node) loadNodeSource(node); });
$('#retryExplanation').addEventListener('click', () => { const node = state.nodes.get(state.selected); if (node) explainNode(node); });
$('#nextSource').addEventListener('click', () => runSource('讀取後續內容中', async () => { const scroll = $('.reader-scroll').scrollTop; await appendSource(); renderSource(); $('.reader-scroll').scrollTop = scroll; notify('來源已載入'); }));
$('#closeReader').addEventListener('click', () => showScreen(state.source?.returnScreen || 'map'));
$('#readerMode').addEventListener('click', () => { state.source.raw = !state.source.raw; renderSource(); });
$('#wrapSource').addEventListener('click', () => { state.source.wrapped = !state.source.wrapped; renderSource(); });
document.addEventListener('keydown', event => { if (event.key !== 'Escape') return; if (state.screen === 'reader') showScreen(state.source.returnScreen); else if (state.screen === 'map' && state.panelOpen) closePanel(); });
api('/api/project').then(result => { applyProject(result.project); if (result.project) runBusy('載入專案中', restoreProject); }).catch(error => { if (error.name !== 'AbortError') notify(error.message, true); });
