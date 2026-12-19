import { formatElapsed } from './formatting.js';
import { $, icon, textElement, actionButton } from './dom.js';
import { effortLabel, modelSelection } from './models.js';

export const STOPPED_MESSAGE = '已停止，可重試';

export function canContinueAnswer(entry, { chats, project }) {
  return entry === chats.at(-1) && entry.status === 'complete' && entry.answer?.sent?.limit_reached === true
    && entry.answer.commit === project.commit && entry.answer.commit === project.head;
}

export function suggestedQuestions(node, name) {
  const questions = {
    Feature: ['什麼時候會用到這個功能？請舉一個例子。', '開始前要準備什麼？完成後怎麼知道成功了？', '什麼情況會讓結果不同？有哪些限制要留意？'],
    Symbol: [`修改 ${name} 時，哪些呼叫端與測試需要一併確認？`, `${name} 由誰呼叫，又依賴哪些方法？`, `${name} 在哪些條件下會失敗，呼叫端如何處理？`],
    API: [`${name} 接受什麼請求，會回傳什麼結果？`, `${name} 從收到請求到產生回應，經過哪些處理？`, `${name} 有哪些驗證條件與錯誤回應？`],
    File: [`${name} 負責什麼，與其他檔案如何分工？`, `閱讀 ${name} 時應先看哪個入口，接著追哪些方法？`, `${name} 的輸入從哪裡來，處理結果交給誰？`],
    Module: [`${name} 負責哪一部分功能，包含哪些主要元件？`, `理解 ${name} 應先讀哪個檔案，為什麼？`, `${name} 與其他模組如何交換資料？`],
    DataModel: [`${name} 表達什麼資料，主要欄位各有什麼用途？`, `${name} 在哪裡建立、讀取與更新？`, `${name} 有哪些資料限制與驗證規則？`],
    Test: [`${name} 驗證什麼行為，成功條件是什麼？`, `${name} 涵蓋哪些正常與失敗情境？`, `${name} 還有哪些行為無法從現有測試確認？`],
  };
  return questions[node?.type] || [`${name} 服務誰、能完成什麼？`, `使用 ${name} 時，從開始到完成會經過哪些步驟？`, `了解 ${name} 時，有哪些限制或尚未確認的地方？`];
}

export function createChat({ state, api, runBusy, runModelWork, showStop, applyProject, notify, titleOf, renderAnswer }) {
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
  function focusReplacement(entry) {
    if (state.screen !== 'question' || entry.continueError) return;
    const summary = entry.element.querySelector('.answer-summary');
    summary.tabIndex = -1;
    summary.focus({ preventScroll: true });
  }
  function updatePending(entry) {
    const pending = entry.element?.querySelector('.pending-answer');
    if (!pending) return;
    const progress = entry.progress;
    const content = pending.querySelector('.progress-content');
    if (!progress) {
      if (entry.answer) {
        content.textContent = '繼續查證中，等待讀取進度';
        return;
      }
      content.textContent = state.remoteWork?.queued ? (state.remoteWork.action === 'map' ? '問題已送出，等待功能地圖完成' : '問題已送出，等待目前分析完成') : '問題已送出，等待查證進度回報';
      return;
    }
    const labels = { model: '讀取來源', validation: '驗證引用', repair: '修正一次' };
    const { latest, stage, files_read, ranges_read, chars } = progress;
    const limit = progress.limit ?? state.project.request_source_chars;
    content.replaceChildren();
    if (latest) {
      const location = textElement('div', latest.kind === 'search' ? '搜尋 ' : '讀取 ');
      location.append(textElement('code', latest.path));
      if (latest.kind === 'read') location.append(' ' + latest.start + '–' + latest.end);
      content.append(location);
    }
    const usage = chars == null ? '' : ' · ' + chars.toLocaleString('zh-TW') + (limit ? ' / ' + limit.toLocaleString('zh-TW') : '') + ' 字元';
    content.append(textElement('div', (entry.answer ? '本輪' : '本題') + '已讀取 ' + files_read + ' 份來源、' + ranges_read + ' 段內容' + usage, 'read-count'));
    if (labels[stage] && entry.stages.at(-1) !== stage) entry.stages.push(stage);
    const phases = textElement('div', '', 'phases');
    entry.stages.forEach((key, i) => phases.append(textElement('span', labels[key], i === entry.stages.length - 1 ? 'now' : 'done')));
    content.append(phases);
  }
  function restoreConversation(conversation) {
    const container = $('#conversation'), scroll = container.scrollTop;
    const follow = container.scrollHeight - scroll - container.clientHeight < 64;
    const previous = new Map(state.chats.map(entry => [entry.id, entry]));
    const same = state.conversationId === conversation.id;
    state.conversationId = conversation.id;
    state.chats = conversation.messages.map(message => ({
      id: message.id, question: message.question, node: message.context?.id || null,
      continueError: message.continue_error, updated: message.updated_at,
      context: message.context, status: message.status, answer: message.answer, progress: message.progress,
      model: message.model, reasoningEffort: message.reasoning_effort, error: message.error, commit: message.commit,
      ...(same ? { element: previous.get(message.id)?.element, rendered: previous.get(message.id)?.rendered } : {}),
      stages: same && previous.get(message.id)?.stages || [],
      started: performance.now() - Math.max(0, Date.now() - Date.parse(message.status === 'pending' && message.answer ? message.updated_at : message.created_at)),
      finished: message.status === 'pending' ? null : performance.now() - Math.max(0, Date.now() - Date.parse(message.updated_at)),
    }));
    if (!same) { container.replaceChildren(); jump.hidden = true; }
    $('#conversationNotice').textContent = conversation.resume_error || '';
    $('#conversationNotice').hidden = !conversation.resume_error;
    renderConversation();
    container.scrollTop = state.restoreChatScroll ?? scroll;
    delete state.restoreChatScroll;
    const completed = same && state.chats.find(entry => entry.status === 'complete' && previous.get(entry.id)?.status === 'pending');
    if (completed && previous.get(completed.id).answer) focusReplacement(completed);
    else if (completed) answerReady(completed, follow);
    renderQuestionStatus();
  }

  async function loadConversation() {
    try {
      const result = await api('/api/conversation');
      const pending = state.chats.find(entry => entry.status === 'pending');
      state.remoteWork = result.work;
      restoreConversation(result.conversation);
      showStop(result.work?.action);
      if (pending && state.chats.some(entry => entry.id === pending.id && entry.status === 'complete') && state.screen !== 'question') {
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
      notify(state.remoteWork.queued ? (state.remoteWork.action === 'map' ? '問題等待功能地圖完成' : '問題等待目前分析完成') : ['ask', 'ask_continue'].includes(state.remoteWork.action) ? '已接回進行中的回答' : '已接回進行中的專案分析');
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
    const previousDraft = $('#questionInput').value;
    return runBusy('建立新對話中', async () => {
      const result = await api('/api/conversation/new', {});
      state.context = null; state.unread = false;
      restoreConversation(result.conversation);
      clearTimeout(state.notificationTimer); $('#answerNotification').hidden = true;
      if ($('#questionInput').value === previousDraft) $('#questionInput').value = '';
      renderContext(); resizeInput();
      notify('已開始新對話，索引仍保留');
    });
  }
  function renderContext() {
    const node = state.nodes.get(state.context), chip = $('#questionContext');
    chip.hidden = !node;
    chip.textContent = node ? titleOf(node) + ' ×' : '';
    chip.setAttribute('aria-label', node ? '移除提問範圍：' + titleOf(node) : '');
  }
  function fillQuestion(question) {
    $('#questionInput').value = question;
    resizeInput(); $('#questionInput').focus();
    $('#questionInput').dispatchEvent(new Event('input', { bubbles: true }));
  }
  function renderFollowups() {
    const last = state.chats.at(-1);
    const section = $('.answer-next-questions');
    section.replaceChildren();
    if (last?.status !== 'complete') return;
    const answer = last.answer || {};
    const change = answer.candidates?.length || answer.additions?.length || answer.impact?.length;
    const claims = answer.reading?.claims || answer.claims || [];
    const flow = claims.some(claim => claim.flow || /^流程[／/]/.test(claim.text))
      || /流程|從開始到完成|經過哪些步驟/.test(last.question);
    const example = /舉例|舉.{0,4}例子|具體例子/.test(last.question) || claims.some(claim => /^舉例／/.test(claim.text));
    const questions = change ? [
      ['如何驗證？', '如何驗證剛才建議的修改？請列出正常、失敗與邊界情境。'],
      ['影響哪些行為？', '剛才的修改需要保留哪些既有行為，哪些呼叫端可能受影響？'],
      ['先做哪三步？', '請把剛才的修改建議整理成三個最重要的步驟。'],
    ] : flow ? [
      ['哪三步最重要？', '請把剛才的流程整理成三個最重要的步驟。'],
      ['失敗時呢？', '如果其中一步失敗，使用者會看到什麼，資料會如何處理？請區分已確認與待查證的部分。'],
      ['哪些方法負責？', '剛才的流程分別由哪些方法負責？請附來源。'],
    ] : [
      example ? ['有哪些前提？', '剛才的例子需要哪些前提？實際使用前該確認什麼？']
        : ['舉個例子？', '請用一個具體例子說明剛才的行為，區分來源已確認的結果與假設。'],
      ['對應哪些實作？', '剛才提到的行為對應哪些實作？請附來源。'],
      ['哪裡待確認？', '剛才的回答中，哪些部分尚未確認，會影響什麼判斷？'],
    ];
    for (const [label, question] of questions) {
      if (question === last.question) continue;
      const button = actionButton(label, () => fillQuestion(question), 'followup-question');
      button.title = question;
      section.append(button);
    }
  }
  function renderConversation() {
    const container = $('#conversation');
    if (!state.chats.length) {
      jump.hidden = true;
      container.replaceChildren();
      const node = state.nodes.get(state.context), name = node ? titleOf(node) : state.project?.name || '這個專案';
      const welcome = textElement('div', '', 'question-welcome'); welcome.append(icon('chat'));
      welcome.append(textElement('h2', name));
      for (const question of suggestedQuestions(node, name)) {
        const draft = node?.type === 'Feature' ? name + '：' + question : question;
        welcome.append(actionButton(question, () => fillQuestion(draft), 'suggested-question'));
      }
      container.append(welcome);
    } else container.querySelector('.question-welcome')?.remove();
    for (const entry of state.chats) {
      if (!entry.element) {
        const question = textElement('div', '', 'user-question');
        const message = textElement('div', '');
        const context = entry.context || state.nodes.get(entry.node);
        if (context) message.append(textElement('div', '◆ 節點脈絡：' + titleOf(context), 'question-scope'));
        message.append(textElement('div', entry.question));
        question.append(textElement('strong', '你', 'message-role'), message);
        entry.element = textElement('div', '', 'agent-answer'); container.append(question, entry.element);
      }
      const canContinue = canContinueAnswer(entry, state);
      const renderKey = [entry.status, entry.updated, entry.continueError, canContinue].join('|');
      if (entry.rendered === renderKey) { if (entry.status === 'pending') updatePending(entry); continue; }
      entry.rendered = renderKey;
      const keepAnswer = entry.status === 'pending' && entry.answer && entry.element.querySelector('.answer-summary');
      if (keepAnswer) {
        entry.element.querySelector('.pending-answer')?.remove();
        entry.element.querySelector('.continue-error')?.remove();
        entry.element.querySelector('.continue-reading')?.remove();
      } else entry.element.replaceChildren();
      const elapsed = textElement('span', formatElapsed((entry.finished ?? performance.now()) - entry.started), 'answer-elapsed');
      if (entry.status === 'pending') {
        const pending = textElement('div', '', 'pending-answer');
        pending.setAttribute('role', 'status');
        pending.append(elapsed, textElement('div', '', 'progress-content'));
        entry.element.prepend(pending);
        updatePending(entry);
        if (keepAnswer) continue;
      } else if (entry.status === 'failed' || entry.status === 'interrupted') {
        const message = entry.error === STOPPED_MESSAGE ? '已停止' : entry.error;
        entry.element.append(elapsed, textElement('p', message), actionButton('重試回答', () => requestAnswer(entry), 'retry-answer folder-button'));
      }
      if (entry.answer) {
        const resume = event => {
          const current = state.chats.at(-1);
          if (current?.id === entry.id && canContinueAnswer(current, state)) {
            requestAnswer(current, true, event.currentTarget);
          }
        };
        if (canContinue && entry.continueError) {
          const label = entry.continueError === STOPPED_MESSAGE ? '已停止' : '失敗';
          const warning = textElement('div', '繼續查證' + label + '，可重試', 'continue-error');
          warning.setAttribute('role', 'status');
          const retry = actionButton('重試', resume, 'btn send continue-reading');
          if (state.project.request_source_chars) retry.title = '最多再送 ' + state.project.request_source_chars.toLocaleString('zh-TW') + ' 字元';
          warning.append(retry);
          entry.element.append(warning);
        }
        const meta = textElement('div', '', 'label');
        if (entry.status !== 'pending') meta.append(elapsed);
        if (entry.model) meta.append(textElement('span', '模型：' + entry.model + ' · 推理：' + effortLabel(entry.reasoningEffort), 'answer-model'));
        renderAnswer(entry.answer, entry.element, entry.question, meta, canContinue && !entry.continueError ? resume : null);
      }
    }
    renderFollowups();
  }
  function resizeInput() {
    if (state.screen !== 'question') return;
    const input = $('#questionInput'), maximum = Math.max(44, Math.min(6 * 26 + 18, $('#questionPage').clientHeight * .25));
    input.placeholder = input.clientWidth < 370 ? '輸入專案問題' : '問這個專案：在哪實作、為何這樣寫、想改某功能要動哪裡';
    input.style.height = '44px';
    input.style.height = Math.min(maximum, Math.max(44, input.scrollHeight + 2)) + 'px';
    input.style.overflowY = input.scrollHeight + 2 > maximum ? 'auto' : 'hidden';
  }
  function requestAnswer(entry, continuing = false, trigger) {
    return runModelWork(continuing ? 'ask_continue' : 'ask', continuing ? '繼續查證中' : '分析中', async () => {
      const epoch = state.navigationEpoch;
      const isNew = !entry.status;
      if (isNew) {
        state.chats.push(entry);
        if ($('#questionInput').value.trim() === entry.question) $('#questionInput').value = '';
        resizeInput();
      }
      entry.continueError = null;
      entry.status = 'pending'; entry.started = performance.now(); entry.finished = null;
      entry.progress = null; entry.stages = []; state.remoteWork = null; jump.hidden = true;
      renderConversation();
      if (isNew) $('#conversation').scrollTop = $('#conversation').scrollHeight;
      renderQuestionStatus();
      let atBottom = false;
      let stopped = false, pollTimer;
      const poll = async () => {
        try {
          const result = await api('/api/conversation');
          if (stopped || epoch !== state.navigationEpoch) return;
          const message = result.conversation.messages.find(item => item.id === entry.id);
          entry.progress = message?.progress; state.remoteWork = result.work; updatePending(entry);
          if (result.work?.action) showStop(result.work.action);
        } catch { /* Keep the question running; missing progress is not a failed answer. */ }
        if (!stopped && epoch === state.navigationEpoch) pollTimer = setTimeout(poll, 1500);
      };
      pollTimer = setTimeout(poll, 1000);
      try {
        const request = { ...modelSelection(state), message_id: entry.id };
        const result = continuing ? await api('/api/ask/continue', request)
          : await api('/api/ask', { ...request, question: entry.question, node: entry.node });
        if (result.status === 'pending') { await resumeConversation(); return; }
        const conversation = $('#conversation'); atBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 64;
        entry.id = result.message_id; entry.answer = result.answer; entry.model = result.model; entry.reasoningEffort = result.reasoning_effort; entry.status = 'complete';
        const scroll = conversation.scrollTop;
        applyProject(result.project);
        if (continuing) conversation.scrollTop = scroll;
        notify('回答已完成');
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
              const savedEntry = state.chats.find(item => item.id === entry.id);
              if (savedEntry?.status === 'complete' && (!continuing ||
                  (savedEntry.answer.sent?.rounds || 1) > (entry.answer.sent?.rounds || 1))) return;
            }
          } catch { /* Keep the original error and the reconnect control. */ }
          const current = state.chats.find(item => item.id === entry.id) || entry;
          if (continuing) {
            current.status = 'complete';
            current.continueError ||= error.message;
          } else if (current.status !== 'interrupted') { current.status = 'failed'; current.error = error.message; }
        }
        throw error;
      }
      finally {
        stopped = true; clearTimeout(pollTimer);
        if (epoch === state.navigationEpoch) {
          entry.finished = performance.now();
          renderConversation();
          if (entry.status === 'complete' && continuing) focusReplacement(entry);
          else if (entry.status === 'complete') answerReady(entry, atBottom);
          const elapsed = entry.element?.querySelector('.answer-elapsed');
          if (elapsed) elapsed.textContent = formatElapsed(entry.finished - entry.started);
          renderQuestionStatus();
        }
      }
    }, trigger);
  }

  function renderQuestionStatus() {
    const failed = state.chats.findLast(entry => entry.status === 'failed');
    let status = '';
    if (state.chats.some(entry => entry.status === 'pending')) status = '分析中';
    else if (state.unread) status = '未讀';
    else if (failed) status = failed.error === STOPPED_MESSAGE ? '已停止' : '回答失敗';
    else if (state.chats.some(entry => entry.status === 'interrupted')) status = '回答中斷';
    $('#questionStatus').textContent = status; $('#questionStatus').title = status;
    $('#questionStatus').setAttribute('aria-label', status);
  }
  return { renderContext, renderConversation, resizeInput, requestAnswer, renderQuestionStatus, loadConversation, resumeConversation, newConversation };
}
