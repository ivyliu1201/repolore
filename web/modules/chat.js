import { $, icon, types, textElement, actionButton } from './dom.js';
import { effortLabel, modelSelection } from './models.js';

export function createChat({ state, getPreparationTurn, api, runBusy, applyProject, notify, titleOf, renderAnswer, renderClaim, showImpact, showAnswerNode }) {
  const jump = actionButton('閱讀新答案開頭', () => {
    const entry = state.chats.find(item => item.id === jump.dataset.message);
    if (entry) focusAnswer(entry);
  }, 'folder-button new-answer-link');
  jump.hidden = true; $('#conversation').before(jump);
  function focusAnswer(entry) {
    const container = $('#conversation');
    container.scrollTop += entry.element.getBoundingClientRect().top - container.getBoundingClientRect().top;
    jump.hidden = true;
  }
  function answerReady(entry, follow) {
    if (state.screen === 'question' && follow) focusAnswer(entry);
    else { jump.dataset.message = entry.id; jump.hidden = false; }
  }
  function updatePending(entry) {
    const pending = entry.element?.querySelector('.pending-answer');
    if (!pending) return;
    const progress = entry.progress;
    const phase = { model: '模型查證中', validation: '正在驗證回答與來源', repair: '正在修正候選來源，完成後重新驗證' }[progress?.stage];
    const text = progress ? (phase || '等待進度回報') + (progress.files_read ? ' · 本題已讀取 ' + progress.files_read + ' 份來源、' + progress.ranges_read + ' 段內容' : ' · 尚無來源讀取回報')
      : getPreparationTurn() || state.remoteWork?.queued ? '問題已送出，等待目前說明回合完成' : '問題已送出，等待查證進度回報';
    pending.replaceChildren(textElement('span', '', 'activity-indicator'), document.createTextNode(text));
  }
  function restoreConversation(conversation) {
    const container = $('#conversation'), scroll = container.scrollTop;
    const follow = container.scrollHeight - scroll - container.clientHeight < 64;
    const previous = new Map(state.chats.map(entry => [entry.id, entry]));
    const same = state.conversationId === conversation.id;
    state.conversationId = conversation.id;
    state.chats = conversation.messages.map(message => ({
      id: message.id, question: message.question, node: message.context?.id || null,
      context: message.context, status: message.status, answer: message.answer, progress: message.progress,
      model: message.model, reasoningEffort: message.reasoning_effort, error: message.error, commit: message.commit,
      ...(same ? { element: previous.get(message.id)?.element, rendered: previous.get(message.id)?.rendered } : {}),
      started: performance.now() - Math.max(0, Date.now() - Date.parse(message.created_at)),
      finished: message.status === 'pending' ? null : performance.now() - Math.max(0, Date.now() - Date.parse(message.updated_at)),
    }));
    if (!same) { container.replaceChildren(); jump.hidden = true; }
    $('#conversationNotice').textContent = conversation.resume_error || '';
    $('#conversationNotice').hidden = !conversation.resume_error;
    renderConversation();
    container.scrollTop = state.restoreChatScroll ?? scroll;
    delete state.restoreChatScroll;
    const completed = same && state.chats.find(entry => entry.status === 'complete' && previous.get(entry.id)?.status === 'pending');
    if (completed) answerReady(completed, follow);
    renderQuestionStatus();
  }

  async function loadConversation() {
    try {
      const result = await api('/api/conversation');
      const pending = state.chats.some(entry => entry.status === 'pending');
      restoreConversation(result.conversation);
      state.remoteWork = result.work;
      if (pending && !state.chats.some(entry => entry.status === 'pending') && state.screen !== 'question') {
        state.unread = true; $('#answerNotification').hidden = false; renderQuestionStatus();
      }
      return result.conversation;
    } catch (error) {
      if (error.name !== 'AbortError') {
        $('#conversationNotice').hidden = false;
        $('#conversationNotice').textContent = '對話載入失敗，已保存紀錄仍保留。';
        $('#conversationNotice').append(actionButton('重新連接', () => runBusy('重新連接中', resumeConversation)));
      }
      throw error;
    }
  }

  async function resumeConversation() {
    const epoch = state.navigationEpoch;
    let conversation = await loadConversation();
    while (epoch === state.navigationEpoch && state.remoteWork?.alive && (state.remoteWork.action || state.remoteWork.queued)) {
      notify(state.remoteWork.queued ? '問題等待目前說明回合完成' : state.remoteWork.action === 'ask' ? '已接回進行中的回答' : '已接回進行中的專案分析');
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (epoch !== state.navigationEpoch) return conversation;
      conversation = await loadConversation();
    }
    if (epoch === state.navigationEpoch) {
      const result = await api('/api/project');
      applyProject(result.project);
    }
    return conversation;
  }

  async function newConversation() {
    if (state.busy) return;
    return runBusy('建立新對話中', async () => {
      const result = await api('/api/conversation/new', {});
      restoreConversation(result.conversation);
      state.context = null; state.unread = false;
      clearTimeout(state.notificationTimer); $('#answerNotification').hidden = true;
      $('#questionInput').value = ''; renderContext(); resizeInput();
      notify('已開始新對話，索引仍保留');
    });
  }
  function renderContext() { const node = state.nodes.get(state.context); $('#questionContext').hidden = !node; $('#questionContext').textContent = node ? titleOf(node) + ' ×' : ''; $('#questionGraph').hidden = !node; }
  function renderConversation() {
    const container = $('#conversation');
    if (!state.chats.length) {
      jump.hidden = true;
      container.replaceChildren();
      const node = state.nodes.get(state.context), name = node ? titleOf(node) : state.project?.name || '這個專案';
      const welcome = textElement('div', '', 'question-welcome'); welcome.innerHTML = icon('chat');
      welcome.append(textElement('h2', node ? '關於 ' + name : '從專案的哪裡開始？'), textElement('p', node ? '以目前選取的' + (types[node.type] || '節點') + '與來源為脈絡。' : '了解主要功能、實作流程與變更影響。'));
      const questions = node?.type === 'Symbol' ? [`${name} 的輸入、輸出與主要流程是什麼？`, `${name} 呼叫了哪些方法？有哪些依賴？`, `修改 ${name} 時需要檢查哪些測試與來源？`] : [`${name} 服務誰、能完成什麼？`, `使用 ${name} 時，從開始到完成會經過哪些步驟？`, `了解 ${name} 時，有哪些限制或尚未確認的地方？`];
      for (const question of questions) welcome.append(actionButton(question, () => { $('#questionInput').value = question; resizeInput(); $('#questionInput').focus(); }, 'suggested-question'));
      container.append(welcome);
    } else container.querySelector('.question-welcome')?.remove();
    for (const entry of state.chats) {
      if (!entry.element) {
        const question = textElement('div', '', 'user-question');
        question.append(textElement('strong', '你', 'message-role'), textElement('div', entry.question));
        entry.element = textElement('div', '', 'agent-answer'); container.append(question, entry.element);
      }
      if (entry.rendered === entry.status) { if (entry.status === 'pending') updatePending(entry); continue; }
      entry.rendered = entry.status; entry.element.replaceChildren(textElement('strong', 'AI', 'message-role'));
      if (entry.status === 'pending') {
        const pending = textElement('div', getPreparationTurn() ? '已送出，等待目前說明回合完成後優先回答…' : '正在分析…', 'pending-answer');
        pending.setAttribute('role', 'status'); pending.prepend(textElement('span', '', 'activity-indicator'));
        entry.element.append(pending);
        updatePending(entry);
        const cached = state.explanations.get(state.project?.commit + ':' + entry.node);
        const reference = cached?.commit === state.project?.commit && cached.reading?.version === 1
          ? cached.reading.claims?.find(claim => claim.status === 'Verified' && claim.text === cached.summary && claim.evidence?.length) : null;
        if (reference) {
          const preview = textElement('aside', '', 'pending-reference');
          preview.append(textElement('strong', '已查證的節點摘要（非本題答案）'), renderClaim(reference, cached.commit));
          entry.element.append(preview);
        }
      } else if (entry.status === 'failed' || entry.status === 'interrupted') {
        entry.element.append(textElement('p', entry.error), actionButton('重試回答', () => requestAnswer(entry), 'retry-answer folder-button'));
      } else {
        renderAnswer(entry.answer, entry.element, entry.question, () => showImpact(entry), id => showAnswerNode(entry, id));
        if (entry.model) entry.element.append(textElement('span', '模型：' + entry.model + ' · 推理：' + effortLabel(entry.reasoningEffort), 'answer-model'));
      }
      const elapsed = textElement('span', '', 'answer-elapsed'); entry.element.append(elapsed);
      elapsed.textContent = '已用 ' + Math.floor(((entry.finished ?? performance.now()) - entry.started) / 1000) + ' 秒';
    }
  }
  function resizeInput() {
    if (state.screen !== 'question') return;
    const input = $('#questionInput'), maximum = Math.max(44, Math.min(6 * 26 + 18, $('#questionPage').clientHeight * .25));
    input.style.height = '44px';
    input.style.height = Math.min(maximum, Math.max(44, input.scrollHeight + 2)) + 'px';
    input.style.overflowY = input.scrollHeight + 2 > maximum ? 'auto' : 'hidden';
  }
  function requestAnswer(entry) {
    if (state.busy) return;
    const epoch = state.navigationEpoch;
    entry.status = 'pending'; entry.started = performance.now(); entry.finished = null;
    entry.progress = null; state.remoteWork = null; jump.hidden = true;
    renderConversation();
    const work = runBusy(getPreparationTurn() ? '問題已送出，等待目前模型回合' : '分析中', async () => {
      let atBottom = false;
      let stopped = false, pollTimer;
      const poll = async () => {
        try {
          const result = await api('/api/conversation');
          if (stopped || epoch !== state.navigationEpoch) return;
          const message = result.conversation.messages.find(item => item.id === entry.id);
          entry.progress = message?.progress; state.remoteWork = result.work; updatePending(entry);
        } catch { /* Keep the question running; missing progress is not a failed answer. */ }
        if (!stopped && epoch === state.navigationEpoch) pollTimer = setTimeout(poll, 1500);
      };
      pollTimer = setTimeout(poll, 1000);
      try {
        const result = await api('/api/ask', { question: entry.question, node: entry.node, ...modelSelection(state), message_id: entry.id });
        if (result.status === 'pending') { await resumeConversation(); return; }
        const conversation = $('#conversation'); atBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 64;
        entry.id = result.message_id; entry.answer = result.answer; entry.model = result.model; entry.reasoningEffort = result.reasoning_effort; entry.status = 'complete';
        applyProject(result.project); notify('回答已完成');
        if (state.screen !== 'question') {
          state.unread = true; $('#answerNotification').hidden = false; renderQuestionStatus();
          clearTimeout(state.notificationTimer); state.notificationTimer = setTimeout(() => $('#answerNotification').hidden = true, 5000);
        }
      } catch (error) {
        if (epoch === state.navigationEpoch && error.name !== 'AbortError') {
          try {
            const saved = await api('/api/conversation');
            // A rejected request may not have reached storage. Preserve its
            // original local question/retry ID instead of replacing it with
            // unrelated history from a response that never acknowledged it.
            if (saved.conversation.messages.some(item => item.id === entry.id)) {
              restoreConversation(saved.conversation); state.remoteWork = saved.work;
              if (saved.work?.alive && (saved.work.action || saved.work.queued)) await resumeConversation();
              if (state.chats.find(item => item.id === entry.id)?.status === 'complete') return;
            }
          } catch { /* Keep the original error and the reconnect control. */ }
          const current = state.chats.find(item => item.id === entry.id) || entry;
          if (current.status !== 'interrupted') { current.status = 'failed'; current.error = error.message; }
        }
        throw error;
      }
      finally {
        stopped = true; clearTimeout(pollTimer);
        if (epoch === state.navigationEpoch) {
        state.preparationResumeAt = performance.now() + 10000;
        entry.finished = performance.now();
        renderConversation(); if (entry.status === 'complete') answerReady(entry, atBottom);
        if (entry.element?.isConnected) entry.element.querySelector('.answer-elapsed').textContent = '已用 ' + Math.floor((entry.finished - entry.started) / 1000) + ' 秒';
        renderQuestionStatus();
        }
      }
    });
    state.foregroundWork = work;
    work.finally(() => { if (state.foregroundWork === work) state.foregroundWork = null; });
    return work;
  }

  function renderQuestionStatus() {
    const status = state.chats.some(entry => entry.status === 'pending') ? '分析中' : state.unread ? '未讀' : state.chats.some(entry => entry.status === 'failed') ? '回答失敗' : state.chats.some(entry => entry.status === 'interrupted') ? '回答中斷' : '';
    $('#questionStatus').textContent = status; $('#questionStatus').title = status;
    $('#questionStatus').setAttribute('aria-label', status);
    $('#assistantStatus').textContent = status;
  }
  return { renderContext, renderConversation, resizeInput, requestAnswer, renderQuestionStatus, loadConversation, resumeConversation, newConversation };
}
