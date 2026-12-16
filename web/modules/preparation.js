import { formatElapsed } from './formatting.js';
// Owns preparation turns, retry counts and node statuses. UI effects are callbacks.
// getContext reads current navigation/model selections; explanations is the shared cache.
export function createPreparation({ getContext, api, explanations, titleOf, loadExplanation,
  notify, setProgress, onDetailsChanged, onTurnComplete, updateExplanationStatus, refreshFlow }) {
  let states, currentTurn = null, resultSummary;
  function needsPreparation(commit, id) {
    const answer = explanations.get(commit + ':' + id);
    return !answer || answer.generation?.needs_style_refresh === true;
  }
  function hasMissingExplanations() {
    const { nodes, project } = getContext();
    return [...nodes.keys()].some(id => project.preparation_version === 1
      ? needsPreparation(project.commit, id) : !explanations.has(project.commit + ':' + id));
  }
  async function prepareExplanations() {
    const project = getContext().project;
    if (!project?.overview || project.commit !== project.head) return;
    if (project.preparation_version === 1) return prepareSourceGroups(project);
    const nodes = [...getContext().nodes.values()], commit = project.commit, failures = [], selection = getContext().selection;
    const batchSize = Number.isInteger(project.explanation_batch_size) ? Math.max(1, Math.min(5, project.explanation_batch_size)) : 1;
    let complete = nodes.filter(node => explanations.has(commit + ':' + node.id)).length;
    const groups = new Map();
    for (const node of nodes) {
      if (explanations.has(commit + ':' + node.id)) continue;
      if (!groups.has(node.path)) groups.set(node.path, []);
      groups.get(node.path).push(node);
    }
    for (const group of groups.values()) {
      let remaining = group.map(node => node.id);
      while (remaining.length) {
        const batch = remaining.slice(0, batchSize);
        const progress = '正在整理說明 ' + complete + ' / ' + nodes.length;
        setProgress(progress + ' · ' + titleOf(getContext().nodes.get(batch[0])));
        notify(progress + '，完成後即可提問');
        try {
          if (batchSize === 1) {
            await loadExplanation(getContext().nodes.get(batch[0]), commit, selection);
            complete++; remaining.shift(); continue;
          }
          const result = await api('/api/explain', { nodes: batch, commit, ...selection });
          const pending = new Set(result.pending || []);
          if (batch.every(id => pending.has(id))) throw new Error('批次說明未回傳處理結果，可重試。');
          for (const id of batch) {
            const item = result.answers?.find(answer => answer.node === id);
            if (item?.answer?.commit === commit) {
              const answer = item.needs_style_refresh ? { ...item.answer, generation: {
                ...item.answer.generation, needs_style_refresh: true } } : item.answer;
              explanations.set(commit + ':' + id, answer); complete++;
            } else if (pending.has(id)) continue;
            else failures.push(result.errors?.find(error => error.node === id)?.error || '節點說明未完成，可重試。');
          }
          remaining = remaining.filter(id => !batch.includes(id) || pending.has(id));
          if (getContext().panelOpen) onDetailsChanged();
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          failures.push(...batch.map(() => error.message));
          remaining = remaining.filter(id => !batch.includes(id));
        }
      }
    }
    const progress = '說明快取 ' + complete + ' / ' + nodes.length;
    const completion = failures.length ? ' · ' + failures.length + ' 個未完成，可重試。' + failures[0] : ' · 快取齊全';
    notify(project.needs_index ? '部分內容尚未整理完成，請查看「分析狀態」' : '可以開始問答' + (failures.length ? ' · 部分說明未完成，可在「分析狀態」重試' : ''), Boolean(failures.length));
    setProgress((project.needs_index ? '部分索引待完成 · ' : '目前版本 · ') + progress + completion);
    updateExplanationStatus();
    if (getContext().panelOpen) onDetailsChanged();
  }
  async function prepareSourceGroups(project) {
    const epoch = getContext().epoch, commit = project.commit, started = performance.now();
    const selection = getContext().selection;
    const failures = new Map(), failedAttempts = new Map();
    states = new Map(project.nodes.map(node => [commit + ':' + node.id, { status: 'pending' }]));
    let next = [];
    const valid = () => epoch === getContext().epoch && getContext().project?.commit === commit;
    const receive = result => {
      if (!valid()) { const error = new Error('專案已切換'); error.name = 'AbortError'; throw error; }
      const selectedKey = commit + ':' + getContext().selected;
      const previousAnswer = explanations.get(selectedKey), previousStatus = states.get(selectedKey)?.status;
      for (const item of result.answers || []) {
        if (item.answer?.commit !== commit) continue;
        const key = commit + ':' + item.node;
        const generation = { model: item.model, reasoning_effort: item.reasoning_effort };
        if (item.needs_style_refresh) generation.needs_style_refresh = true;
        explanations.set(key, { ...item.answer, generation });
        if (!item.needs_style_refresh) failures.delete(item.node);
        states.set(key, { status: item.needs_style_refresh ? 'pending' : 'complete' });
      }
      for (const item of result.errors || []) {
        const key = commit + ':' + item.node;
        failures.set(item.node, item.error);
        failedAttempts.set(item.node, (failedAttempts.get(item.node) || 0) + 1);
        states.set(key, { status: explanations.has(key) ? 'refresh_failed' : 'failed', error: item.error });
      }
      next = result.next || [];
      const complete = project.nodes.filter(node => !needsPreparation(commit, node.id)).length;
      const status = '說明快取 ' + complete + ' / ' + project.nodes.length + ' · ' + failures.size + ' 個失敗 · ' + (project.nodes.length - complete - failures.size) + ' 個待處理 · ' + formatElapsed(performance.now() - started);
      setProgress(status);
      if (getContext().panelOpen && (previousAnswer !== explanations.get(selectedKey) || previousStatus !== states.get(selectedKey)?.status)) onDetailsChanged();
      updateExplanationStatus();
      refreshFlow();
    };
    receive(await api('/api/prepare', { commit, cached_only: true }));
    while (valid() && project.nodes.some(node => needsPreparation(commit, node.id) && (failedAttempts.get(node.id) || 0) < 2)) {
      while (valid() && (getContext().foregroundWork || performance.now() < (getContext().resumeAt || 0))) {
        if (getContext().foregroundWork) await getContext().foregroundWork;
        else await new Promise(resolve => setTimeout(resolve, Math.min(250, getContext().resumeAt - performance.now())));
      }
      if (!valid()) return;
      for (const id of next) if ((failedAttempts.get(id) || 0) < 2) states.set(commit + ':' + id, { status: 'queued' });
      if (getContext().panelOpen && needsPreparation(commit, getContext().selected)) onDetailsChanged();
      if (next.includes(getContext().selected)) refreshFlow();
      const priority = project.preparation_priority && getContext().selected ? { priority_node: getContext().selected } : {};
      const turn = api('/api/prepare', { commit, exclude: [...failures.keys()].filter(id => failedAttempts.get(id) >= 2), ...priority, ...selection });
      currentTurn = turn;
      if (!getContext().busy) notify('正在補齊說明，可以先閱讀功能或提問');
      let result;
      try {
        result = await turn;
        if (result.interrupted) {
          for (const [key, value] of states) if (value.status === 'queued') states.set(key, {status:'pending'});
        }
        receive(result);
      }
      finally { if (currentTurn === turn) currentTurn = null; }
      onTurnComplete();
      if (!(result.attempted || []).length) break;
      // Allow queued user input to claim the next model turn.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!valid()) return;
    const complete = project.nodes.filter(node => !needsPreparation(commit, node.id)).length;
    const status = '說明快取 ' + complete + ' / ' + project.nodes.length + (complete === project.nodes.length ? ' · 快取齊全' : ' · 未完成，可重試');
    setProgress(status);
    if (!getContext().busy) notify('可以開始問答' + (complete !== project.nodes.length ? ' · 部分說明未完成，可在「分析狀態」重試' : ''), complete !== project.nodes.length);
    resultSummary = { complete, total: project.nodes.length, failed: failures.size, seconds: (performance.now() - started) / 1000 };
    updateExplanationStatus();
  }
  return {
    prepareExplanations, hasMissingExplanations,
    get states() { return states; },
    get currentTurn() { return currentTurn; },
    get result() { return resultSummary; },
    setNodeStatus(key, status) { (states ||= new Map()).set(key, status); },
  };
}
