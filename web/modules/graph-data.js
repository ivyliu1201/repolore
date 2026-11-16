// Pure graph projections: preserve evidence and never mutate the indexed graph.
import { types } from './dom.js';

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
  for (const node of children) {
    const name = node.type === 'File' ? /\.(md|markdown|txt|rst)$/i.test(node.path) ? '規格來源' : '實作檔案' : seeds.has(node.id) ? types[node.type] || node.type : '直接關係';
    if (!groups.has(name)) groups.set(name, { id: '@group:' + feature.id + ':' + name, name, members: [] });
    groups.get(name).members.push(node);
  }
  // The full file-supported set remains reachable in collapsed groups even
  // when a narrower, explicitly supported flow drives the default reading.
  for (const node of nodes.values()) if (flow.length && !ids.has(node.id) && ['Symbol', 'API', 'DataModel'].includes(node.type) &&
    (feature.evidence || []).some(e => e.path === node.path && node.line <= e.end && node.end_line >= e.start)) {
    if (!groups.has('其他來源實作')) groups.set('其他來源實作', { id: '@group:' + feature.id + ':其他來源實作', name: '其他來源實作', members: [] });
    groups.get('其他來源實作').members.push(node);
  }
  const fullIds = new Set([...groups.values()].flatMap(g => g.members.map(n => n.id)));
  const fullEdges = actual.filter(edge => !['CONTAINS', 'IMPLEMENTS'].includes(edge.type) && fullIds.has(edge.source) && fullIds.has(edge.target));
  const supplementary = [...new Set([...extra, ...fullEdges.filter(edge => reason(edge))])];
  return { children, edges: fullEdges.filter(edge => !reason(edge)), extra: supplementary, reason, seeds, groups: [...groups.values()], dense: children.length > 10 };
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
