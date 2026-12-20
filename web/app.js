import { $, $$, actionButton } from './modules/dom.js';
import { createApi } from './modules/api.js';
import { createAnswerRenderer, formatElapsed, mapProgressMessage } from './modules/formatting.js';
import { createProject, titleOf } from './modules/project.js';
import { renderMap, renderTable } from './modules/map-view.js';
import { renderStructure } from './modules/structure-panel.js';
import { createPrivacy } from './modules/privacy-view.js';
import { confirmSending } from './modules/consent.js';
import { answerMethods, answerImpact, evidenceNode } from './modules/graph-data.js';
import { createDetails } from './modules/detail-panel.js';
import { createSource } from './modules/source.js';
import { createChat, questionControls, STOPPED_MESSAGE } from './modules/chat.js';
import { createModels, modelSelection } from './modules/models.js';

const state = {
  project: null, nodes: new Map(), selected: null, feature: null, screen: 'map',
  structureOpen: false, detailOpen: false, busy: false, chats: [], context: null,
  explanations: new Map(), source: null, navigationEpoch: 0, switching: false
};
let timer, operation = 0;
const { api, cancelPending } = createApi({ applyProject: project => applyProject(project), getSession: () => state.project?.session_id });
const { loadModels, resetModels } = createModels({ state, api });
const readExcerpt = (e, commit) => api('/api/source?' + new URLSearchParams({ commit, path: e.path, start: e.start, end: Math.min(e.end, e.start + 39) }));
const { loadNodeSource, loadSource, appendSource, renderSource } = createSource({ state, api, runBusy: runSource, notify, showScreen });
const { evidenceButton, renderAnswer } = createAnswerRenderer({ loadSource, readExcerpt });
const chatRenderer = createAnswerRenderer({
  loadSource: (path, start, end, commit) => selectReference({ path, start, end }, commit),
  readExcerpt, selectReference, getLimit: () => state.project.request_source_chars,
  getImpact: answer => answerImpact(answer, state.project, state.nodes),
  getAnswerMethods: answer => answerMethods(answer, state.project, state.nodes),
});
const applyProject = createProject({ state, resetModels, cancelPending, locateNode: select, renderProject });
const { renderDetails, loadExplanations, clearSelection } = createDetails({ state, api, runModelWork, notify, titleOf, select,
  ask: openQuestion, loadNodeSource, loadSource, renderAnswer, evidenceButton });
const { renderContext, renderConversation, resizeInput, requestAnswer, renderQuestionStatus, loadConversation, resumeConversation, newConversation } = createChat({ state, api,
  runBusy, runModelWork, showStop: setAction, applyProject, notify, titleOf, renderAnswer: chatRenderer.renderAnswer });
const loadPrivacy = createPrivacy({ state, api, runBusy, applyProject, loadExplanations, loadConversation, notify });

function renderProject() {
  renderMap(state, select, buildMap, selectReference, checkIndex);
  renderStructure(state, select);
  if (state.detailOpen && state.screen !== 'reader') renderDetails();
  showScreen(state.screen);
  setBusy(state.busy);
}

function updatePanels() {
  const reader = state.screen === 'reader';
  const left = !reader && state.structureOpen, right = !reader && state.detailOpen;
  $('#appShell').classList.toggle('with-structure', left);
  $('#appShell').classList.toggle('with-detail', right);
  $('#structurePanel').inert = !left;
  $('#detailPanel').inert = !right;
  $('#toggleStructure').setAttribute('aria-pressed', left);
  $('#toggleDetail').setAttribute('aria-pressed', right);
  $('#toggleDetail').disabled = reader || !(state.selected || state.reference);
  $('#toggleStructure').disabled = reader;
  $('#quickLocate').disabled = reader;
}

function showScreen(screen) {
  const previous = state.screen;
  const returning = previous === 'reader' && screen === state.source?.returnScreen;
  if (screen !== previous && !returning && screen !== 'reader') {
    state.detailOpen = false;
    state.reference = null;
    renderTable(state, select);
  }
  state.screen = screen;
  for (const key of ['map', 'question', 'reader', 'privacy']) $('#' + key + 'Page').hidden = key !== screen;
  for (const button of $$('[data-screen]')) {
    if (button.dataset.screen === screen) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  updatePanels();
  if (screen === 'privacy') loadPrivacy();
  if (screen === 'question') {
    state.unread = false;
    clearTimeout(state.notificationTimer);
    $('#answerNotification').hidden = true;
    renderContext();
    renderConversation();
    resizeInput();
  }
  renderQuestionStatus();
  if (returning) state.sourceReturnFocus?.focus({ preventScroll: true });
  if (screen === 'reader') $('#closeReader').focus();
}

function panel(open) {
  if (open && !state.detailOpen) {
    state.detailReturnFocus = document.activeElement;
    state.detailReturnGraph = document.activeElement.closest('.impact-graph');
  }
  state.detailOpen = open;
  if (open) renderDetails();
  updatePanels();
  renderTable(state, select);
  if (open) $('#closeDetail').focus({ preventScroll: true });
  else {
    const trigger = state.detailReturnFocus;
    const replacement = state.detailReturnGraph?.querySelector('[data-node="' + CSS.escape(trigger.dataset.node) + '"]')
      || $$('#featureCatalog button').find(button => button.dataset.node === trigger?.dataset.node);
    (trigger?.isConnected ? trigger : replacement || $('#toggleDetail')).focus({ preventScroll: true });
  }
}
function select(id, feature = null, reference = null) {
  const node = state.nodes.get(id);
  if (!node && !reference) return;
  state.selected = node?.id || null;
  state.feature = node?.type === 'Feature' ? id : feature;
  state.reference = reference;
  if (innerWidth <= 850) state.structureOpen = false;
  panel(true);
}
function selectReference(ref, commit, node) {
  const current = commit === state.project.commit;
  const target = current && (node || evidenceNode(ref, state.project));
  const start = ref.start || ref.line || 1;
  select(target?.id, null, { commit, path: ref.path, start, end: ref.end || ref.end_line || start });
}
let dismissStatus;
function notify(text, error = false) {
  clearTimeout(dismissStatus);
  const line = $('#statusLine');
  line.hidden = !text && !state.busy;
  line.classList.toggle('error', error);
  $('#statusMessage').textContent = text;
  if (text && !error && !state.busy) dismissStatus = setTimeout(() => line.hidden = true, 4000);
}
function setAction(action, queued = false) {
  const answering = action === 'ask' || action === 'ask_continue';
  state.action = action;
  // A poll may reach the server before the submitted question does.
  state.queued = !answering && Boolean(queued || state.queuedAnswer || state.afterBusy);
  renderQuestionStatus();
  let parent = null;
  if (action === 'ask_continue') parent = $('.pending-answer');
  else if (action === 'ask') parent = $('#questionForm');
  else if (action === 'map' || action === 'explain') parent = $('#statusLine');
  $('.send-button').hidden = answering;
  const previous = $('.stop-model');
  if (previous && previous.parentElement === parent) return;
  previous?.remove();
  if (!parent) return;
  const button = actionButton('停止', async () => {
    button.disabled = true;
    button.textContent = '正在停止';
    try {
      const { stopped } = await api('/api/stop', {});
      if (stopped) return;
    } catch (error) {
      if (button.isConnected && error.name !== 'AbortError') notify(error.message, true);
    }
    button.disabled = false;
    button.textContent = '停止';
  }, 'btn stop-model');
  parent.append(button);
}
function setBusy(busy) {
  if (state.busy && !busy) {
    $('#elapsed').textContent = '';
    const line = $('#statusLine');
    if (!line.classList.contains('error')) {
      if ($('#statusMessage').textContent === state.workMessage) line.hidden = true;
      else dismissStatus = setTimeout(() => line.hidden = true, 4000);
    }
  }
  state.busy = busy; $('#statusLine').classList.toggle('busy', busy);
  if (!busy || state.switching) setAction(null);
  for (const button of $$('#folderButton,#leaveButton,#projectSwitchButton')) button.disabled = state.switching;
  for (const button of $$('#indexButton,.check-index,#mapButton,#newConversation,.agent-answer .continue-reading')) button.disabled = busy;
  const more = $('#mapPage .continue-reading');
  if (more && state.project) {
    const { overview, commit, head, sending_confirmed } = state.project;
    more.disabled = busy || !sending_confirmed || !overview.sent || overview.commit !== commit || head !== commit;
  }
  for (const button of $$('.flow-refresh,.exclusions button,#privacyPage .link')) button.disabled = busy;
  const unavailable = busy || !state.project?.commit;
  for (const button of $$('.retry-answer')) button.disabled = unavailable;
  for (const button of $$('#nextSource,#viewSource,.evidence-button,.source-row')) button.disabled = state.switching || state.sourceBusy;
  $('#questionInput').disabled = !state.project?.commit || state.switching;
  renderQuestionStatus();
}
async function runSource(message, work) {
  if (state.sourceBusy || state.switching) return;
  const epoch = state.navigationEpoch;
  state.sourceBusy = true; setBusy(state.busy);
  try { await work(); } catch (error) { if (epoch === state.navigationEpoch && error.name !== 'AbortError') notify(error.message, true); }
  finally { if (epoch === state.navigationEpoch) { state.sourceBusy = false; setBusy(state.busy); } }
}
async function finishQueuedAnswer() {
  setAction('ask');
  notify('分析中');
  await state.queuedAnswer;
}

async function runBusy(message, work) {
  if (state.busy) return;
  const started = performance.now(), current = ++operation;
  const tick = () => {
    $('#elapsed').textContent = formatElapsed(performance.now() - started, 'clock');
    const entry = state.chats.find(item => item.status === 'pending');
    if (entry?.element) entry.element.querySelector('.answer-elapsed').textContent = formatElapsed(performance.now() - entry.started);
  };
  state.workMessage = message;
  setBusy(true); notify(message); tick(); timer = setInterval(tick, 250);
  const workTimer = timer;
  try { await work(); }
  catch (error) {
    if (current === operation && error.name !== 'AbortError') notify(error.message, error.message !== STOPPED_MESSAGE);
  }
  finally {
    if (current === operation && state.queuedAnswer) await finishQueuedAnswer();
    clearInterval(workTimer);
    if (current === operation) {
      const next = state.afterBusy;
      state.afterBusy = null;
      tick(); setBusy(false);
      if (next) await next();
    }
  }
}

async function runModelWork(action, message, work, trigger = $('.send-button')) {
  if (!state.project || $('dialog[open]')) return;
  if (action === 'ask' ? !questionControls(state).canSend : state.busy) return;
  const current = operation;
  const epoch = state.navigationEpoch;
  const needsConsent = !state.project.sending_confirmed;
  if (needsConsent && !await confirmSending(state.project, trigger)) {
    notify('已取消送出，本機功能仍可使用');
    return;
  }
  if (epoch !== state.navigationEpoch || current !== operation) return;
  const start = () => runBusy(message, async () => {
    if (needsConsent) {
      const { project } = await api('/api/consent', { accepted: true });
      applyProject(project);
    }
    const pending = work();
    setAction(action);
    await pending;
  });
  if (!state.busy) return start();
  setAction(state.action, true);
  // Consent requires the exclusive session lock. Only /api/ask can queue on the server.
  if (needsConsent) {
    state.afterBusy = start;
    return;
  }
  state.queuedAnswer = work().catch(error => {
    if (epoch === state.navigationEpoch && error.name !== 'AbortError') notify(error.message, error.message !== STOPPED_MESSAGE);
  }).finally(() => {
    if (epoch !== state.navigationEpoch) return;
    state.queuedAnswer = null;
    if (state.queued) setAction(state.action);
  });
  return state.queuedAnswer;
}

async function changeProject(action) {
  if (state.switching) return;
  const epoch = ++state.navigationEpoch;
  operation++; clearInterval(timer); cancelPending();
  state.queuedAnswer = state.afterBusy = null;
  state.busy = false; state.sourceBusy = false; state.switching = true;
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
      state.switching = false; setAction('open'); setBusy(true);
      if (action === 'leave') { notify('已返回專案選擇'); return; }
      if (result.cancelled) {
        if (state.project) {
          await loadConversation();
          notify(state.project.needs_index
            ? '已保留原專案，可按「檢查更新」重試索引'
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

async function indexProject(retryParser = false) {
  setAction('index');
  notify('正在建立本機索引');
  const result = await api('/api/index', { retry_parser: retryParser });
  await publishAnalysis(result.project, '本機索引已完成，可以開始問答');
}

async function publishAnalysis(project, message) {
  if (!state.queuedAnswer) {
    setAction(null);
    applyProject(project);
    notify(message);
    return;
  }
  // A commit change aborts outstanding requests. Explanation reads also need
  // the session lock held by the queued answer.
  const previous = state.project, epoch = state.navigationEpoch;
  if (project.commit === previous.commit) applyProject(project);
  await finishQueuedAnswer();
  if (epoch !== state.navigationEpoch) throw new DOMException('操作已取消', 'AbortError');
  if (state.project === previous) applyProject(project);
}

function openQuestion(id) {
  state.context = id;
  if (state.screen === 'question') panel(false);
  showScreen('question');
  $('#questionInput').focus();
}
async function restoreProject() {
  setAction('open');
  const conversation = await resumeConversation();
  if (state.remoteWork?.alive === false) { notify('後端已停止；請重新選取專案後重試', true); return; }
  await loadModels(conversation.model, conversation.reasoning_effort);
  if (state.project.needs_index) await indexProject();
  else notify('已載入本機索引，可以開始問答');
  await loadExplanations();
}
$('#newConversation').addEventListener('click', newConversation);

$('#answerNotification button').addEventListener('click', () => { showScreen('question'); $('#questionInput').focus(); });
$('#folderButton').addEventListener('click', () => changeProject('select'));
$('#leaveButton').addEventListener('click', () => changeProject('leave'));
$('#projectSwitchButton').addEventListener('click', () => { const menu=$('#projectSwitchMenu'); menu.hidden=!menu.hidden; $('#projectSwitchButton').setAttribute('aria-expanded',String(!menu.hidden)); });
document.addEventListener('click', event => { if (!event.target.closest('#projectSwitch')) { $('#projectSwitchMenu').hidden=true; $('#projectSwitchButton').setAttribute('aria-expanded','false'); } });
$('#projectSwitch').addEventListener('keydown', event => { if(event.key==='Escape') { $('#projectSwitchMenu').hidden=true; $('#projectSwitchButton').setAttribute('aria-expanded','false'); $('#projectSwitchButton').focus(); event.stopPropagation(); } });
function checkIndex() {
  return runBusy('檢查本機索引中', async () => {
    await indexProject(state.project.coverage?.state === 'partial');
    await loadExplanations();
  });
}
$('#indexButton').addEventListener('click', checkIndex);

function buildMap(continuing = false, trigger = $('#mapButton')) {
  const options = continuing ? { continue: true } : { rebuild: state.project.map?.status === 'current' };
  return runModelWork('map', continuing ? '正在補讀未讀部分' : '正在建立功能地圖', async () => {
    const current = operation;
    let polling = false, finished = false;
    const timer = setInterval(async () => {
      if (polling || current !== operation) return;
      polling = true;
      try {
        const { conversation } = await api('/api/conversation');
        const progress = conversation.map_progress;
        if (!progress || current !== operation || finished) return;
        notify(mapProgressMessage(progress));
      } catch { /* A missed progress update must not interrupt the map. */ }
      finally { polling = false; }
    }, 1000);
    let result;
    try { result = await api('/api/map', { ...modelSelection(state), ...options }); }
    finally { finished = true; clearInterval(timer); }
    await publishAnalysis(result.project, '功能地圖已更新');
    await loadExplanations();
  }, trigger);
}
for (const button of $$('[data-screen]')) button.addEventListener('click', () => {
  showScreen(button.dataset.screen);
});
$('#questionForm').addEventListener('submit', event => {
  event.preventDefault(); const question = $('#questionInput').value.trim(); if (!question || composing) return;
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

$('#closeDetail').addEventListener('click', () => panel(false));
$('#toggleDetail').addEventListener('click', () => panel(!state.detailOpen));
for (const toggle of $$('#toggleStructure,#closeStructure')) toggle.addEventListener('click', () => {
  state.structureOpen = !state.structureOpen;
  if (innerWidth <= 850 && state.structureOpen && state.detailOpen) panel(false);
  updatePanels();
});
for (const button of $$('#allFiles,#changedFiles')) button.addEventListener('click', () => {
  state.changedOnly = button.id === 'changedFiles';
  renderStructure(state, select);
});
$('#questionContext').addEventListener('click', () => { state.context = null; renderContext(); if (!state.chats.length) renderConversation(); $('#questionInput').focus(); });

$('#nextSource').addEventListener('click', () => runSource('讀取後續內容中', async () => { const scroll = $('.reader-scroll').scrollTop; await appendSource(); renderSource(); $('.reader-scroll').scrollTop = scroll; notify('來源已載入'); }));
$('#closeReader').addEventListener('click', () => showScreen(state.source?.returnScreen || 'map'));
$('#readerMode').addEventListener('click', () => { state.source.raw = !state.source.raw; renderSource(); });
$('#wrapSource').addEventListener('click', () => { state.source.wrapped = !state.source.wrapped; renderSource(); });

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || $('dialog[open]')) return;
  if (event.key === 'Escape') {
    if (state.screen === 'reader') showScreen(state.source.returnScreen);
    else if (state.detailOpen && state.feature && state.selected !== state.feature) clearSelection();
    else if (state.detailOpen) panel(false);
    else if (state.structureOpen) $('#toggleStructure').click();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && state.project && state.screen !== 'reader') {
    event.preventDefault();
    $('#quickLocate').focus();
    $('#quickLocate').select();
  }
});

function saveReadingPosition() {
  if (!state.project || state.switching) return;
  const source = state.source && Object.fromEntries(['path', 'commit', 'start', 'anchor', 'end', 'raw', 'wrapped', 'returnScreen'].map(key => [key, state.source[key]]));
  try {
    sessionStorage.setItem('repolore-reading', JSON.stringify({ path: state.project.path, commit: state.project.commit,
      screen: state.screen, selected: state.selected, feature: state.feature, context: state.context,
      structureOpen: state.structureOpen, mapScrollTop: $('#mapPage').scrollTop,
      panelOpen: state.detailOpen, detailScroll: $('.detail-body').scrollTop, draft: $('#questionInput').value,
      chatScroll: $('#conversation').scrollTop, source, readerScroll: $('.reader-scroll').scrollTop }));
  } catch { /* Storage is optional. */ }
}
async function restoreReadingPosition() {
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem('repolore-reading')); } catch { return; }
  if (!saved || saved.path !== state.project?.path) return;
  if (saved.commit !== state.project.commit) { notify('專案版本已改變，已返回目前版本總覽'); return; }
  for (const key of ['selected', 'feature', 'context']) state[key] = state.nodes.has(saved[key]) ? saved[key] : null;

  state.structureOpen = Boolean(saved.structureOpen);
  $('#questionInput').value = saved.draft || '';
  const screen = saved.screen === 'reader' ? saved.source?.returnScreen : saved.screen;
  showScreen(['question', 'privacy'].includes(screen) ? screen : 'map');
  if (saved.panelOpen && state.selected) panel(true);
  $('#mapPage').scrollTop = saved.mapScrollTop || 0;
  $('.detail-body').scrollTop = saved.detailScroll || 0;
  state.restoreChatScroll = saved.chatScroll || 0;
  if (saved.screen === 'reader' && saved.source) {
    const source = saved.source;
    await loadSource(source.path, source.start || source.anchor, source.anchor, source.commit, source.anchor);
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
