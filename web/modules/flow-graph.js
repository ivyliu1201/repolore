import { classify } from './layers.js';

const relations = new Set(['CALLS', 'HANDLES', 'READS', 'WRITES', 'TESTS']);

export function featureFlow(row, project, files) {
  const grouped = row.implementations.size > 14;
  const items = new Map(), ids = new Map(), edges = new Map();
  for (const item of row.implementations.values()) {
    const file = grouped && files.get(item.path);
    const node = file ? classify(file, project) : item;
    ids.set(item.id, node.id);
    items.set(node.id, node);
  }
  for (const edge of project.edges) {
    if (!relations.has(edge.type)) continue;
    const source = ids.get(edge.source), target = ids.get(edge.target);
    if (!source || !target || grouped && source === target) continue;
    const key = grouped ? JSON.stringify([source, target]) : edge;
    if (edges.has(key) && edge.type === 'TESTS') continue;
    edges.set(key, { ...edge, source, target });
  }
  const sections = [];
  for (const side of ['前端', '後端', null]) {
    const members = [...items.values()].filter(item => (item.side || null) === side);
    if (!members.length) continue;
    const rows = new Map();
    for (const node of members.sort((a, b) => a.rank - b.rank)) {
      if (!rows.has(node.label)) rows.set(node.label, []);
      rows.get(node.label).push(node);
    }
    sections.push({ title: side || '未指定端', rows });
  }
  return { sections, edges: [...edges.values()], grouped };
}

export function neighborhood(node, project, nodes) {
  const incoming = new Map(), outgoing = new Map(), tests = new Map();
  for (const edge of project.edges) {
    if (edge.source !== node.id && edge.target !== node.id) continue;
    const from = edge.target === node.id;
    const peer = nodes.get(from ? edge.source : edge.target);
    if (!peer) continue;
    if (edge.type === 'TESTS') tests.set(peer.id, peer);
    if (edge.type !== 'CALLS' || edge.status !== 'Verified' || !edge.path || !(edge.line > 0)) continue;
    (from ? incoming : outgoing).set(peer.id, peer);
    if (peer.id === node.id) outgoing.set(peer.id, peer);
  }
  const rows = new Map(), edges = [];
  function peers(title, list, before) {
    const row = list.slice(0, 6).map(peer => ({ ...peer, key: title + peer.id }));
    if (list.length > 6) row.push({ key: title, name: '+' + (list.length - 6), more: list.slice(6) });
    for (const peer of row) edges.push(before ? { source: peer.key, target: node.id } : { source: node.id, target: peer.key });
    rows.set(title, row);
  }
  peers('呼叫端', [...incoming.values()], true);
  rows.set('此節點', [{ ...node, self: true }]);
  peers('它呼叫', [...outgoing.values()], false);
  return { sections: [{ rows }], edges, tests: [...tests.values()] };
}

function route(a, b, index) {
  if (a === b) return 'M' + (a.x + 24) + ' ' + a.y + 'c25 -20 30 4 18 0';
  if (a.y === b.y) {
    const d = Math.sign(b.x - a.x);
    return 'M' + (a.x + d * 78) + ' ' + (a.y + 15) + 'h' + (d * 18);
  }
  const down = b.y > a.y;
  const start = a.y + (down ? 30 : 0), end = b.y + (down ? 0 : 30);
  const middle = (start + end) / 2;
  if (Math.abs(a.y - b.y) > 80) {
    const lane = index % 4;
    const gap = (down ? 1 : -1) * (8 + lane * 2);
    const left = a.x + b.x < 460 || (a.x + b.x === 460 && !down);
    const gutter = left ? 59 - lane * 4 : 401 + lane * 4;
    const offset = (left ? -1 : 1) * (42 + 7 * lane);
    return 'M' + (a.x + offset) + ' ' + start + 'v' + gap + 'H' + gutter + 'V' + (end - gap) + 'H' + (b.x + offset) + 'V' + end;
  }
  return 'M' + a.x + ' ' + start + 'C' + a.x + ' ' + middle + ' ' + b.x + ' ' + middle + ' ' + b.x + ' ' + end;
}

export function layoutFlow({ sections, edges }) {
  const labels = [], boxes = new Map();
  let y = 14;
  for (const { title, rows } of sections) {
    if (sections.length > 1) {
      labels.push({ text: title, y: y + 10, heading: true });
      y += 22;
    }
    for (const [text, nodes] of rows) {
      labels.push({ text, y: y + 19 });
      if (!nodes.length) labels.push({ text: '—', x: 226, y: y + 19 });
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const x = i % 2 ? 317 : i === nodes.length - 1 ? 230 : 143;
        boxes.set(node.key || node.id, { node, x, y: y + Math.floor(i / 2) * 52 });
      }
      y += Math.max(1, Math.ceil(nodes.length / 2)) * 52;
    }
  }
  return { labels, boxes: [...boxes.values()], height: y - 8,
    paths: edges.map((edge, index) => ({ ...edge, d: route(boxes.get(edge.source), boxes.get(edge.target), index) })) };
}

function svg(tag, attrs, text) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  if (text) element.textContent = text;
  return element;
}

let sequence = 0;
export function renderFlow(flow, changed, select) {
  const { labels, boxes, height, paths } = layoutFlow(flow);
  const canvas = svg('svg', { viewBox: '0 0 420 ' + height });
  const id = 'arrow-' + ++sequence;
  const marker = svg('marker', { id, markerWidth: 6, markerHeight: 6, refX: 6, refY: 3, orient: 'auto' });
  marker.append(svg('polygon', { points: '0,0 6,3 0,6', fill: '#8998a5' }));
  canvas.append(marker);
  for (const label of labels) {
    canvas.append(svg('text', { x: label.x || 3, y: label.y, class: label.heading ? 'section' : 'lay' }, label.text));
  }
  for (const { type, d, status } of paths) {
    const path = svg('path', { d, class: type === 'TESTS' ? 'ln test' : 'ln', 'marker-end': 'url(#' + id + ')' });
    path.append(svg('title', {}, (type || 'CALLS') + (status && status !== 'Verified' ? ' · 待確認' : '')));
    canvas.append(path);
  }
  for (const { node, x, y } of boxes) {
    const name = node.type === 'File' ? node.path.split('/').at(-1) : node.name;
    const style = node.self ? 'self' : changed.has(node.path) ? 'changed' : '';
    const group = svg('g', { class: 'nd ' + style, transform: 'translate(' + x + ' ' + y + ')',
      role: 'button', tabindex: 0, 'aria-label': name });
    if (node.id) group.dataset.node = node.id;
    const length = /[^\x00-\x7f]/.test(name) ? 12 : 21;
    group.append(svg('title', {}, [name, node.path].filter(Boolean).join(' · ')),
      svg('rect', { x: -78, width: 156, height: 30, rx: 6 }),
      svg('text', { y: 19, 'text-anchor': 'middle' }, name.length > length ? name.slice(0, length - 1) + '…' : name));
    group.addEventListener('click', () => select(node));
    group.addEventListener('keydown', event => {
      if (['Enter', ' '].includes(event.key)) { event.preventDefault(); select(node); }
    });
    canvas.append(group);
  }
  return canvas;
}
