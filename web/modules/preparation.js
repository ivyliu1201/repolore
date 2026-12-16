import { formatElapsed } from './formatting.js';
// Owns preparation turns, retry counts and node statuses. UI effects are callbacks.
// getContext reads current navigation/model selections; explanations is the shared cache.
export function createPreparation({ getContext, api, explanations,
  notify, setProgress, onDetailsChanged, onTurnComplete, updateExplanationStatus, refreshFlow }) {
  let states, currentTurn = null, resultSummary;
  function needsPreparation(commit, id) {
    const answer = explanations.get(commit + ':' + id);
    return !answer || answer.generation?.needs_style_refresh === true;
  }
  function hasMissingExplanations() {
    const { nodes, project } = getContext();
    return [...nodes.keys()].some(id => needsPreparation(project.commit, id));
  }
  async function prepareExplanations() {
    const project = getContext().project;
    if (!project?.overview || project.commit !== project.head) return;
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
      const priority = getContext().selected ? { priority_node: getContext().selected } : {};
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
