// Pure graph projections: preserve evidence and never mutate the indexed graph.
import { edgeNames, nodeTypeLabel } from './dom.js';

export function nodeRelations(id, edges, nodes) {
  const groups = new Map();
  function add(direction, edge, target) {
    const verified = edge.status === 'Verified' && (edge.type !== 'CALLS' || edge.path && Number.isInteger(edge.line) && edge.line > 0);
    const label = direction + (verified ? '' : '（待確認）');
    if (!groups.has(label)) groups.set(label, new Map());
    groups.get(label).set(target.id, target);
  }
  for (const edge of edges) {
    if (edge.source !== id && edge.target !== id) continue;
    if (!['CALLS','IMPORTS','HANDLES','READS','WRITES','TESTS'].includes(edge.type)) continue;
    const outgoing = edge.source === id;
    const target = nodes.get(outgoing ? edge.target : edge.source);
    if (!target) continue;
    const direction = edge.type === 'CALLS' ? (outgoing ? '呼叫對象' : '呼叫端') : (outgoing ? '' : '被') + edgeNames[edge.type];
    add(direction, edge, target);
    if (edge.type === 'CALLS' && edge.source === edge.target) add('呼叫端', edge, target);
  }
  return groups;
}

export function featurePreview(description = '') {
  if (!description) return '';
  // Older descriptions attach examples and the screen evidence in one clause.
  const boundary = description.indexOf('；');
  if (boundary > 0) {
    const scope = description.slice(boundary + 1);
    if (/(?:為文件支持，畫面實作未確認|後端行為已確認，畫面操作未確認)[。.]?$/.test(scope)
      && !/均為|皆為|[。；].+/.test(scope)) return description.slice(0, boundary) + '。畫面實作待確認。';
  }
  // Keep qualifications attached to a long introduction; details retain the full text.
  if (description.length <= 90) return description;
  const [purpose, ...rest] = description.split(/(?<=[。！？])\s*|(?<=[.!?])\s+/u);
  const limits = rest.filter(sentence => /未|僅|限|只有|必須|需要|無法|不會|失敗|除非|前提|待確認|待查證|\b(?:only|unless|requires?|cannot|unverified|not)\b/i.test(sentence));
  return [purpose, ...limits].join(/[a-z][.!?]$/i.test(purpose) ? ' ' : '');
}

// Reuse only the current explanation's supported purpose; otherwise keep the
// indexed description and make a missing purpose explicit.
export function nodePreview(node, answer, commit) {
  const plain = value => (value || '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
  const compact = text => {
    const sentence = text.split(/(?<=[。！？])\s*/u)[0];
    return sentence.length > 160 ? sentence.slice(0, 160) + '…' : sentence;
  };
  const useful = text => text && ![node.name, node.qualified, node.path].some(value => plain(value) === text)
    && !/^(?:function|method|class|symbol|函式|方法|類別|程式項目|符號定義)\s*[:：]?\s*[\w.$]+$/i.test(text);
  const purpose = value => {
    const lines = (value || '').split('\n');
    let collecting = false, content = [];
    for (const line of lines) {
      const heading = line.trim().match(/^(?:#{1,6}\s+(.+)|\*\*([^*]+)\*\*)[：:]?$/);
      if (heading) {
        const title = (heading[1] || heading[2]).replace(/[：:]$/, '');
        if (content.length || collecting) break;
        if (!/^(?:這個方法是什麼|這個功能是什麼|功能用途|用途|檔案職責|檔案用途|檔案責任)$/.test(title)) break;
        collecting = true;
      } else if (line.trim()) content.push(line.trim());
      else if (content.length) break;
    }
    return plain(content.join(' ')).replace(/^(?:這個方法是什麼|方法用途|功能用途|用途|檔案職責|檔案用途|檔案責任)[／：:]\s*/, '');
  };
  const description = plain(node.description);
  if (answer?.commit === commit) {
    const supported = (answer.reading?.claims || answer.claims || []).filter(claim => claim.status === 'Verified' && claim.evidence?.length);
    const summary = purpose(answer.summary).split(/(?<=[。！？])\s*/u)[0];
    if (useful(summary) && supported.some(claim => purpose(claim.text).split(/(?<=[。！？])\s*/u).includes(summary))) return compact(summary);
    const claim = supported.find(claim => /^(?:這個方法是什麼|方法用途|功能用途|用途|檔案職責|檔案用途|檔案責任)[／：:]/.test(claim.text));
    if (claim && useful(purpose(claim.text))) return compact(purpose(claim.text));
    if (['Symbol', 'DataModel', 'API'].includes(node.type) && !useful(description)) {
      // A legacy summary may paraphrase its proof. Quote the verified behavior
      // itself. API nodes carry the route line, while declarations carry a span.
      const behavior = supported.find(item => (!item.text.includes('／') || node.type === 'API' && item.text.startsWith('流程／'))
        && useful(plain(item.text)) && item.evidence.some(e => e.path === node.path && (node.type === 'API'
          ? e.start <= node.line && node.line <= e.end : e.start >= node.line && e.end <= node.end_line)));
      if (behavior) return compact(plain(behavior.text).replace(/^流程／\s*(?:\d+[.、]\s*)?/, ''));
    }
  }
  return useful(description) ? compact(description) : '用途尚待確認，點開查看來源與說明。';
}

export function groupRelations(edges, reason) {
  const groups = new Map();
  for (const edge of edges) {
    const key = JSON.stringify([edge.source, edge.target, edge.type, edge.status, edge.path, edge.line, edge.commit, reason(edge)]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(edge);
  }
  return [...groups.values()];
}

export function answerMethods(answer, project, nodes) {
  if (!project || answer.commit !== project.commit) return [];
  const claims = answer.reading?.claims || answer.claims || [];
  const passages = [{ text: answer.summary || '', evidence: answer.evidence || claims.flatMap(c => c.evidence || []) }, ...claims];
  const found = new Map(), symbols = [...nodes.values()].filter(n => n.type === 'Symbol');
  for (const passage of passages) {
    if (passage.status === 'Unresolved') continue;
    const names = new Set(symbols.flatMap(n => [n.name, n.qualified].filter(Boolean)));
    for (const name of names) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp('(?<![\\p{L}\\p{N}_$])' + escaped + '(?![\\p{L}\\p{N}_$])', 'u').test(passage.text)) continue;
      const matches = symbols.filter(n => (n.name === name || n.qualified === name) && (passage.evidence || []).some(e =>
        e.path === n.path && e.start >= 1 && e.end >= e.start && e.end <= (project.files.find(f => f.path === e.path)?.line_count || 0) && n.line <= e.end && n.end_line >= e.start));
      if (matches.length === 1) found.set(matches[0].id, matches[0]);
    }
  }
  return [...found.values()];
}

export function featureGraph(feature, { files, nodes, edges: actual, flow, located }) {
  const seeds = new Set(files.map(node => node.id));
  if (!flow.length) for (const edge of actual) if (edge.type === 'IMPLEMENTS' && edge.target === feature.id) seeds.add(edge.source);
  const spans = flow.length ? flow.flatMap(c => c.evidence) : feature.evidence || [];
  for (const node of nodes.values()) if (['Symbol', 'API', 'DataModel'].includes(node.type) &&
    spans.some(e => e.path === node.path && node.line <= e.end && node.end_line >= e.start)) seeds.add(node.id);
  if (located && nodes.has(located)) seeds.add(located);
  const related = actual.filter(edge => !['CONTAINS', 'IMPLEMENTS'].includes(edge.type) && (seeds.has(edge.source) || seeds.has(edge.target)));
  const reason = edge => {
    if (edge.type === 'TESTS' || [edge.source, edge.target].some(id => nodes.get(id)?.type === 'Test')) return '測試關係';
    if (edge.type === 'IMPORTS') return '一般匯入';
    if (edge.status !== 'Verified') return '未查證';
    if (!edge.path || !Number.isInteger(edge.line) || edge.line < 1) return '缺少來源位置';
    if (!['CALLS', 'HANDLES', 'READS', 'WRITES'].includes(edge.type)) return '補充關係';
    if (![edge.source, edge.target].every(id => nodes.has(id))) return '缺少端點';
    return '';
  };
  const edges = related.filter(edge => !reason(edge)), extra = related.filter(edge => reason(edge));
  const ids = new Set([...seeds].filter(id => nodes.get(id)?.type !== 'Test'));
  for (const edge of edges) { ids.add(edge.source); ids.add(edge.target); }
  const children = [...ids].map(id => nodes.get(id)).filter(node => node && node.type !== 'Feature');
  const groups = new Map();
  const addGroup = (name, role, node) => {
    const key = role + ':' + name;
    if (!groups.has(key)) groups.set(key, { id: '@group:' + feature.id + ':' + key, name, role, members: [] });
    groups.get(key).members.push(node);
  };
  for (const node of children) {
    const name = node.type === 'File' ? /\.(md|markdown|txt|rst)$/i.test(node.path) ? '文件' : '原始碼檔案' : nodeTypeLabel(node);
    addGroup(name, 'source', node);
  }
  // The full file-supported set remains reachable in collapsed groups even
  // when a narrower, explicitly supported flow drives the default reading.
  for (const node of nodes.values()) if (flow.length && !ids.has(node.id) && ['Symbol', 'API', 'DataModel'].includes(node.type) &&
    (feature.evidence || []).some(e => e.path === node.path && node.line <= e.end && node.end_line >= e.start)) {
    addGroup(nodeTypeLabel(node) === '種類未辨識' ? '其他程式（種類未辨識）' : '其他' + nodeTypeLabel(node), 'additional', node);
  }
  const fullIds = new Set([...groups.values()].flatMap(g => g.members.map(n => n.id)));
  const fullEdges = actual.filter(edge => !['CONTAINS', 'IMPLEMENTS'].includes(edge.type) && fullIds.has(edge.source) && fullIds.has(edge.target));
  const supplementary = [...new Set([...extra, ...fullEdges.filter(edge => reason(edge))])];
  const confirmed = fullEdges.filter(edge => !reason(edge));
  return { children, edges: confirmed, extra: supplementary, reason, seeds, groups: [...groups.values()], dense: children.length > 10 };
}

export function impactItems(answer, project, nodes) {
  const sameVersion = answer.commit === project.commit;
  return (answer.candidates || []).map(candidate => {
    const file = project.files.find(f => f.path === candidate.path);
    const supported = file && candidate.evidence?.some(e => e.path === candidate.path && e.start >= 1 && e.end >= e.start && e.end <= file.line_count);
    const matches = sameVersion && supported ? [...nodes.values()].filter(n => n.path === candidate.path && n.type === 'Symbol' &&
      (n.name === candidate.symbol || n.qualified === candidate.symbol) && candidate.evidence.some(e => e.path === n.path && n.line <= e.end && n.end_line >= e.start)) : [];
    const node = !sameVersion || !supported ? null : candidate.symbol && matches.length === 1 ? matches[0] : [...nodes.values()].find(n => n.type === 'File' && n.path === candidate.path);
    const location = !sameVersion ? '歷史版本 · 不套用目前圖譜' : !file ? '計畫項 · 尚無既有節點' : !supported ? '未定位 · 缺少可靠位置證據' : candidate.symbol && matches.length !== 1 ? '符號未唯一定位 · 改以檔案定位' : node ? '已定位' : '未定位';
    return { ...candidate, node: node?.id, location };
  });
}
