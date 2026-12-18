import { classify } from './layers.js';

const relations = new Set(['CALLS', 'HANDLES', 'READS', 'WRITES', 'TESTS']);
const relationNames = { CALLS: '呼叫', HANDLES: '處理', READS: '讀取', WRITES: '寫入', TESTS: '測試', ANCHOR: '接入位置' };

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
    sections.push({ title: side || '未指定端', rows: depthRows(members, edges.values()) });
  }
  return { sections, edges: [...edges.values()], grouped };
}

// HANDLES is stored handler → API. Reading starts at the API.
function depthRows(members, edges) {
  const next = new Map(members.map(node => [node.id, []]));
  const targets = new Set();
  for (const edge of edges) {
    const { source, target } = edge.type === 'HANDLES' ? { source: edge.target, target: edge.source } : edge;
    if (!next.has(source) || !next.has(target) || source === target || edge.type === 'TESTS') continue;
    next.get(source).push(target);
    targets.add(target);
  }
  const depths = new Map();
  function visit(roots) {
    const queue = roots.map(node => [node.id, 0]);
    for (const [id, depth] of queue) {
      if (depths.has(id)) continue;
      depths.set(id, depth);
      for (const target of next.get(id)) queue.push([target, depth + 1]);
    }
  }
  members.sort((a, b) => a.rank - b.rank);
  visit(members.filter(node => node.type === 'API' || (!targets.has(node.id) && next.get(node.id).length)));
  // Disconnected cycles and isolated implementations still need a row.
  for (const node of members) if (!depths.has(node.id) && next.get(node.id).length) visit([node]);
  const rows = new Map();
  const last = Math.max(...depths.values(), -1) + 1;
  for (const node of members) {
    const depth = depths.get(node.id) ?? (node.rank === 0 ? 0 : last);
    if (!rows.has(depth)) rows.set(depth, []);
    rows.get(depth).push(node);
  }
  return new Map([...rows].sort(([a], [b]) => a - b));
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
  return { sections: [{ rows }], edges, incoming: [...incoming.values()], outgoing: [...outgoing.values()], tests: [...tests.values()] };
}

function route(a, b, index) {
  if (a.half && (a.y === b.y || Math.abs(a.y - b.y) > 60)) {
    if (a.y === b.y) {
      const offset = a === b ? a.half / 2 : 0;
      return 'M' + (a.x - offset) + ' ' + a.y + 'v-10H' + (b.x + offset) + 'V' + b.y;
    }
    const down = b.y > a.y;
    const end = b.y + (down ? 0 : 30), gap = down ? 9 : -9;
    return 'M' + a.x + ' ' + (a.y + (down ? 30 : 0)) + 'v' + gap + 'H4V' + (end - gap) + 'H' + b.x + 'V' + end;
  }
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
      if (typeof text === 'number') {
        const pitch = 400 / nodes.length;
        nodes.forEach((node, i) => boxes.set(node.id, { node, x: 10 + pitch * (i + .5), y, half: pitch / 2 - 4 }));
        y += 52;
        continue;
      }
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

export function layoutImpact({ columns, nodes, edges }, width) {
  const pitch = width / columns.length;
  const half = Math.min(75, pitch / 2 - 14);
  const boxes = new Map(), labels = [];
  const rows = columns.map(column => nodes.filter(node => node.column === column));
  const height = 42 + Math.max(...rows.map(row => row.length)) * 48;
  rows.forEach((row, index) => {
    const x = pitch * (index + .5);
    labels.push({ x, y: 17, text: columns[index] });
    const top = 34 + (height - 42 - row.length * 48) / 2;
    row.forEach((node, i) => boxes.set(node.id, { node, x, y: top + i * 48, half }));
  });
  function connect({ source, target }, index) {
    const a = boxes.get(source), b = boxes.get(target);
    if (a === b) return 'M' + (a.x - 10) + ' ' + a.y + 'c-6 -16 26 -16 20 0';
    if (a.x === b.x) {
      const down = a.y < b.y;
      if (Math.abs(a.y - b.y) === 48) return 'M' + a.x + ' ' + (a.y + (down ? 30 : 0)) + 'v' + (down ? 18 : -18);
      const side = down ? half : -half;
      return 'M' + (a.x + side) + ' ' + (a.y + 15) + 'h' + (down ? 10 : -10) + 'V' + (b.y + 15) + 'H' + (b.x + side);
    }
    const sign = Math.sign(b.x - a.x);
    const x1 = a.x + sign * half, x2 = b.x - sign * half;
    const y1 = a.y + 15, y2 = b.y + 15, mid = (x1 + x2) / 2;
    const start = 'M' + x1 + ' ' + y1;
    if (Math.abs(a.x - b.x) > pitch * 1.5) {
      return start + 'h' + sign * 10 + 'V' + (23 + index % 3 * 3) + 'H' + (x2 - sign * 10) + 'V' + y2 + 'H' + x2;
    }
    return start + 'C' + mid + ' ' + y1 + ' ' + mid + ' ' + y2 + ' ' + x2 + ' ' + y2;
  }
  return { width, labels, boxes: [...boxes.values()], height, paths: edges.map((edge, i) => ({ ...edge, d: connect(edge, i) })) };
}

export function renderImpact(flow, select) {
  const graph = document.createElement('div');
  graph.className = 'graph impact-graph';
  let width;
  const observer = new ResizeObserver(([entry]) => {
    const next = Math.max(Math.floor(entry.contentRect.width), flow.columns.length * 80);
    if (next === width || !entry.contentRect.width) return;
    width = next;
    const canvas = drawFlow(layoutImpact(flow, width), new Set(), select);
    canvas.style.width = width + 'px';
    const focused = graph.contains(document.activeElement) && document.activeElement.dataset.node;
    graph.replaceChildren(canvas);
    if (focused) canvas.querySelector('[data-node="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
  });
  observer.observe(graph);
  return graph;
}

function svg(tag, attrs, text) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  if (text) element.textContent = text;
  return element;
}

let sequence = 0;
export function renderFlow(flow, changed, select) {
  return drawFlow(layoutFlow(flow), changed, select);
}

function drawFlow({ labels, boxes, height, paths, width }, changed, select) {
  const canvas = svg('svg', { viewBox: '0 0 ' + (width || 420) + ' ' + height });
  const id = 'arrow-' + ++sequence;
  const marker = svg('marker', { id, markerWidth: 6, markerHeight: 6, refX: 6, refY: 3, orient: 'auto' });
  marker.append(svg('polygon', { points: '0,0 6,3 0,6', fill: '#8998a5' }));
  canvas.append(marker);
  for (const label of labels) {
    canvas.append(svg('text', { x: label.x || 3, y: label.y, class: label.heading ? 'section' : 'lay' }, label.text));
  }
  for (const { type, d, status, source, target } of paths) {
    const path = svg('path', { d, class: type === 'TESTS' ? 'ln test' : type === 'ANCHOR' ? 'ln anchor' : 'ln', 'marker-end': 'url(#' + id + ')' });
    if (source && target) {
      path.dataset.source = source;
      path.dataset.target = target;
    }
    path.append(svg('title', {}, (relationNames[type] || relationNames.CALLS) + (status && status !== 'Verified' ? ' · 待確認' : '')));
    canvas.append(path);
  }
  for (const { node, x, y, half = 78 } of boxes) {
    const name = node.type === 'File' ? node.path.split('/').at(-1) : node.name;
    const style = width ? node.kind : node.self ? 'self' : changed.has(node.path) ? 'changed' : '';
    const group = svg('g', { class: 'nd ' + style, transform: 'translate(' + x + ' ' + y + ')',
      role: 'button', tabindex: 0, 'aria-label': name });
    if (width) group.setAttribute('aria-description', node.category + ' · ' + node.path);
    if (node.id) group.dataset.node = node.id;
    const feature = !width && node.rank != null;
    const tag = feature && half >= 65 ? Math.max(38, node.label.length * 14 + 8) : 0;
    const charWidth = /[^\x00-\x7f]/.test(name) ? (feature ? 14 : 12) : (feature ? 9 : 7);
    const length = Math.max(1, Math.floor((2 * half - 10 - tag) / charWidth));
    group.append(svg('title', {}, [feature && node.label, width && node.category, name, node.path].filter(Boolean).join(' · ')),
      svg('rect', { x: -half, width: 2 * half, height: 30, rx: 6 }),
      svg('text', { x: tag / 2, y: 19, 'text-anchor': 'middle' }, name.length > length ? name.slice(0, length - 1) + '…' : name));
    if (feature) {
      group.dataset.layer = node.label;
      group.style.setProperty('--layer', ['#3d6fb6', '#2f7d6b', '#8052a4', '#915c22', '#5e6b78'][node.rank] || '#68717b');
      group.append(svg('rect', { class: 'stripe', x: -half, width: tag || 4, height: 30, rx: 3 }));
      if (tag) group.append(svg('text', { class: 'tag', x: -half + tag / 2, y: 19, 'text-anchor': 'middle' }, node.label));
    }
    group.addEventListener('click', () => select(node));
    group.addEventListener('keydown', event => {
      if (['Enter', ' '].includes(event.key)) { event.preventDefault(); select(node); }
    });
    canvas.append(group);
  }
  return canvas;
}
