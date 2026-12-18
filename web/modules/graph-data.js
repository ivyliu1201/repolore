import { layerColumns } from './layers.js';

// Pure graph projections: preserve evidence and never mutate the indexed graph.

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
  return useful(description) ? compact(description) : '用途尚待確認。';
}

export function answerMethods(answer, project, nodes) {
  const found = new Map();
  if (!project || answer.commit !== project.commit) return found;
  const claims = [...(answer.reading?.claims || []), ...(answer.claims || [])];
  const references = [...(answer.evidence || []), ...claims.flatMap(c => c.evidence || [])];
  const passages = [answer.summary, ...claims.map(c => c.text), ...['recommendations', 'impact', 'risks', 'verification'].flatMap(key => answer[key] || [])];
  const text = passages.join('\n');
  const matches = new Map();
  for (const node of nodes.values()) {
    if (!['Symbol', 'Test', 'DataModel', 'API'].includes(node.type)) continue;
    for (const name of new Set([node.name, node.qualified])) {
      if (!name || !text.includes(name)) continue;
      if (!matches.has(name)) matches.set(name, []);
      matches.get(name).push(node);
    }
  }
  for (const [name, choices] of matches) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp('(?<![\\w$])' + escaped + '(?![\\w$])').test(text)) continue;
    const supported = choices.filter(node => references.some(ref => overlaps(node, ref)
      && ref.start >= 1 && ref.end >= ref.start && ref.end <= project.files.find(file => file.path === ref.path)?.line_count));
    const match = supported.length === 1 ? supported[0] : choices.length === 1 ? choices[0] : null;
    if (match) found.set(name, match);
  }
  return found;
}

function overlaps(node, ref) {
  const start = ref.start || ref.line;
  return node.path === ref.path && ['Symbol', 'API', 'Test', 'DataModel'].includes(node.type) &&
    node.line <= (ref.end || start) && (node.end_line || node.line) >= start;
}

export function impactItems(answer, project, nodes) {
  const sameVersion = answer.commit === project.commit;
  return (answer.candidates || []).map(candidate => {
    const file = project.files.find(f => f.path === candidate.path);
    const ranges = (candidate.evidence || []).filter(e => e.path === candidate.path);
    const valid = ranges.filter(e => e.start >= 1 && e.end >= e.start && e.end <= file?.line_count);
    const supported = valid.length > 0;
    const matches = sameVersion && supported && candidate.symbol ? [...nodes.values()].filter(n =>
      (n.name === candidate.symbol || n.qualified === candidate.symbol) && valid.some(e => overlaps(n, e))) : [];
    const node = !sameVersion || !supported ? null : candidate.symbol && matches.length === 1 ? matches[0] : [...nodes.values()].find(n => n.type === 'File' && n.path === candidate.path);
    const location = !sameVersion ? '歷史版本 · 不套用目前圖譜' : !file ? '計畫項 · 尚無既有節點' : !supported ? '未定位 · 缺少可靠位置證據' : candidate.symbol && matches.length !== 1 ? '符號未唯一定位 · 改以檔案定位' : node ? '已定位' : '未定位';
    const ref = matches.length === 1 ? valid.find(e => overlaps(node, e)) : valid[0] || ranges[0];
    return { ...candidate, node: node?.id, location, ref };
  });
}

export function evidenceNode(ref, project) {
  const matches = project.nodes.filter(node => overlaps(node, ref));
  if (matches.length === 1) return matches[0];
  return project.nodes.find(node => node.type === 'File' && node.path === ref.path);
}

export const impactKinds = {
  must: '必須修改', new: '建議新增', maybe: '可能修改', confirm: '需要確認', related: '相關，不在候選內',
};

export function answerImpact(answer, project, nodes) {
  const current = answer.commit === project.commit;
  const { columns, place } = layerColumns(current ? project : {});
  const items = new Map(), edges = [], positions = [];
  const required = new Set();
  function add(node, kind, ref, layerNode = node) {
    const item = { ...node, kind, category: impactKinds[kind], ref, column: place(layerNode).column };
    items.set(item.id, item);
    return item;
  }
  for (const candidate of impactItems(answer, project, nodes)) {
    const kind = Object.keys(impactKinds).find(key => impactKinds[key] === candidate.classification);
    const node = nodes.get(candidate.node) || { type: 'File', id: 'candidate:' + positions.length, path: candidate.path };
    const item = add(node, kind, candidate.ref || { path: candidate.path });
    positions.push({ ...candidate, item });
    if (kind === 'must' && candidate.node) required.add(candidate.node);
  }

  function anchorNode(ref) {
    const node = current && evidenceNode(ref, project);
    const existing = items.get(node?.id) || [...items.values()].find(item => item.type === 'File' && item.path === ref.path);
    return existing || add(node || { type: 'File', id: 'anchor:' + ref.path, path: ref.path }, 'related', ref);
  }
  for (const addition of answer.additions || []) {
    const anchors = (addition.anchors || []).map(anchorNode);
    const index = Math.max(0, anchors.findIndex(node => node.column !== '未分類'));
    const target = anchors[index];
    const item = add({ id: 'addition:' + positions.length, name: addition.symbol || addition.path.split('/').at(-1),
      path: addition.path, anchor: target }, 'new', addition.anchors?.[index], target || {});
    positions.push({ ...addition, item });
    for (const id of new Set(anchors.map(anchor => anchor.id))) {
      edges.push({ source: item.id, target: id, type: 'ANCHOR' });
    }
  }
  if (current) {
    let callers = 0;
    for (const edge of project.edges) {
      if (edge.type !== 'CALLS' || !required.has(edge.target) || items.has(edge.source)) continue;
      const caller = nodes.get(edge.source);
      if (!caller) continue;
      add(caller, 'related');
      if (++callers === 6) break;
    }
    for (const edge of project.edges) {
      if (items.has(edge.source) && items.has(edge.target) && ['CALLS', 'HANDLES', 'READS', 'WRITES'].includes(edge.type)) edges.push(edge);
    }
  }
  const members = [...items.values()];
  return { positions, edges, columns: columns.filter(label => members.some(item => item.column === label)), nodes: members };
}
