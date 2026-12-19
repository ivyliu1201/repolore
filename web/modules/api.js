
export function createApi({ applyProject, getSession = () => null }) {
  let epoch = 0;
  const pending = new Set();
  const sources = new Map(), sourceRequests = new Map();
  function cancelPending() {
    epoch++;
    for (const controller of pending) controller.abort();
    pending.clear();
    sources.clear(); sourceRequests.clear();
  }
  function api(path, body) {
    if (body !== undefined || !path.startsWith('/api/source?')) return request(path, body);
    const params = new URL(path, location.origin).searchParams;
    params.sort();
    const key = (getSession() || '') + ':' + params.toString();
    if (sources.has(key)) {
      const value = sources.get(key); sources.delete(key); sources.set(key, value);
      return Promise.resolve(structuredClone(value));
    }
    if (sourceRequests.has(key)) return sourceRequests.get(key).then(structuredClone);
    const started = epoch;
    const work = request(path).then(result => {
      if (started === epoch && result.commit === params.get('commit') && result.path === params.get('path')
          && result.start === Number(params.get('start') || 1) && typeof result.text === 'string') {
        sources.set(key, result);
        if (sources.size > 64) sources.delete(sources.keys().next().value);
      }
      return result;
    }).finally(() => { if (sourceRequests.get(key) === work) sourceRequests.delete(key); });
    sourceRequests.set(key, work);
    return work.then(structuredClone);
  }
  async function request(path, body) {
    const started = epoch, controller = new AbortController(), session = getSession();
    pending.add(controller);
    try {
      const headers = session ? { 'X-RepoLore-Session': session } : {};
      const response = await fetch(path, { signal: controller.signal, headers,
        ...(body === undefined ? {} : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-RepoLore-Request': '1' }, body: JSON.stringify(body) }) });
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
