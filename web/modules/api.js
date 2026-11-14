
export function createApi({ applyProject, getSession = () => null }) {
  let epoch = 0;
  const pending = new Set();
  function cancelPending() {
    epoch++;
    for (const controller of pending) controller.abort();
    pending.clear();
  }
  async function api(path, body) {
    const started = epoch, controller = new AbortController(), session = getSession();
    pending.add(controller);
    try {
      const headers = session ? { 'X-PUA-Session': session } : {};
      const response = await fetch(path, { signal: controller.signal, headers,
        ...(body === undefined ? {} : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-PUA-Request': '1' }, body: JSON.stringify(body) }) });
      const result = await response.json();
      if (started !== epoch || response.status === 409 && result.cancelled) throw new DOMException('操作已取消', 'AbortError');
      if (!response.ok) { if ('project' in result) applyProject(result.project); throw new Error(result.error || '操作失敗'); }
      return result;
    } catch (error) {
      if (started !== epoch) throw new DOMException('操作已取消', 'AbortError');
      throw error;
    } finally { pending.delete(controller); }
  }
  return { api, cancelPending };
}
