import { symbolText } from './dom.js';
import { classify } from './layers.js';

const relations = new Set(['CALLS', 'HANDLES', 'READS', 'WRITES', 'TESTS']);
const relationNames = { CALLS: '呼叫', HANDLES: '處理', READS: '讀取', WRITES: '寫入', TESTS: '測試', ANCHOR: '接入位置' };

export function featureFlow(row, project, files, grouped = row.implementations.size > 14) {
  const items = new Map(), ids = new Map(), edges = new Map();
  for (const item of row.implementations.values()) {
    const file = grouped && files.get(item.path);
    const node = file ? classify(file, project) : item;
    ids.set(item.id, node.id);
    if (file && (item.entry || items.get(node.id)?.entry)) node.entry = item.entry || items.get(node.id).entry;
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
  return arrangeFlow([...items.values()], [...edges.values()], grouped);
}

export function focusFlow(flow, id, peers, project = null) {
  const edges = flow.edges.filter(edge => edge.source === id || edge.target === id);
  const related = new Set([id]);
  const incoming = new Set(), outgoing = new Set();
  for (const { source, target, type } of edges) {
    related.add(source === id ? target : source);
    if (type !== 'CALLS') continue;
    if (source === id) outgoing.add(target);
    if (target === id) incoming.add(source);
  }
  const items = new Map();
  for (const { rows } of flow.sections) for (const row of rows.values()) {
    for (const node of row) if (related.has(node.id)) items.set(node.id, node);
  }

  // A card can navigate to a caller or test outside the feature.
  function include(node) {
    if (!items.has(node.id)) items.set(node.id, project ? classify(node, project) : node);
  }
  if (!items.has(id)) {
    const { self, ...selected } = peers.sections[0].rows.get('此節點')[0];
    include(selected);
  }
  for (const peer of peers.incoming) {
    include(peer);
    if (!incoming.has(peer.id)) edges.push({ type: 'CALLS', source: peer.id, target: id });
  }
  for (const peer of peers.outgoing) {
    include(peer);
    if (!outgoing.has(peer.id) && peer.id !== id) edges.push({ type: 'CALLS', source: id, target: peer.id });
  }
  return arrangeFlow([...items.values()], edges, flow.grouped);
}

function arrangeFlow(items, edges, grouped) {
  const sections = [];
  for (const side of ['前端', '後端', null]) {
    const members = items.filter(item => (item.side || null) === side);
    if (!members.length) continue;
    sections.push({ title: side || '未指定端', rows: depthRows(members, edges) });
  }
  return { sections, edges, grouped };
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

function route(a, b, index, width) {
  const bottom = a.y + a.height, peerBottom = b.y + b.height;
  if (a.node.rank != null && (a.y === b.y || Math.abs(a.y - b.y) > 60)) {
    if (a.y === b.y) {
      const offset = a === b ? a.half / 2 : 0;
      return 'M' + (a.x - offset) + ' ' + a.y + 'v-10H' + (b.x + offset) + 'V' + b.y;
    }
    const down = b.y > a.y;
    const end = down ? b.y : peerBottom, gap = down ? 9 : -9;
    return 'M' + a.x + ' ' + (down ? bottom : a.y) + 'v' + gap + 'H4V' + (end - gap) + 'H' + b.x + 'V' + end;
  }
  if (a === b) return 'M' + (a.x + 24) + ' ' + a.y + 'c25 -20 30 4 18 0';
  if (a.y === b.y) {
    const d = Math.sign(b.x - a.x);
    return 'M' + (a.x + d * a.half) + ' ' + (a.y + a.height / 2) + 'h' + (d * 18);
  }
  const down = b.y > a.y;
  const start = down ? bottom : a.y, end = down ? b.y : peerBottom;
  const middle = (start + end) / 2;
  if (Math.abs(a.y - b.y) > 80) {
    const lane = index % 4;
    const gap = (down ? 1 : -1) * (8 + lane * 2);
    const left = a.x + b.x < width + 54 || (a.x + b.x === width + 54 && !down);
    const gutter = left ? 59 - lane * 4 : width - 12 + lane * 3;
    const offset = (left ? -1 : 1) * (42 + 7 * lane);
    return 'M' + (a.x + offset) + ' ' + start + 'v' + gap + 'H' + gutter + 'V' + (end - gap) + 'H' + (b.x + offset) + 'V' + end;
  }
  return 'M' + a.x + ' ' + start + 'C' + a.x + ' ' + middle + ' ' + b.x + ' ' + middle + ' ' + b.x + ' ' + end;
}

function layoutFlow({ sections, edges }, sizes = new Map()) {
  const labels = [], boxes = new Map();
  let y = 14, canvasWidth = 420;
  for (const { rows } of sections) {
    for (const [depth, nodes] of rows) {
      const min = Math.max(0, ...nodes.map(n => sizes.get(n)?.width || 0));
      const width = typeof depth === 'number' ? nodes.length * (min + 10) + 20 : 2 * (min + 18) + 66;
      canvasWidth = Math.max(canvasWidth, width);
    }
  }
  for (const { title, rows } of sections) {
    if (sections.length > 1) {
      labels.push({ text: title, y: y + 10, heading: true });
      y += 22;
    }
    for (const [text, nodes] of rows) {
      if (typeof text === 'number') {
        const pitch = (canvasWidth - 20) / nodes.length;
        const height = Math.max(30, ...nodes.map(n => sizes.get(n)?.height || 0));
        nodes.forEach((node, i) => boxes.set(node.id, { node, x: 10 + pitch * (i + .5), y, half: pitch / 2 - 4, height }));
        y += height + 22;
        continue;
      }
      labels.push({ text, y: y + 19 });
      if (!nodes.length) labels.push({ text: '—', x: 226, y: y + 19 });
      const pitch = (canvasWidth - 66) / 2;
      for (let i = 0; i < Math.max(1, nodes.length); i += 2) {
        const pair = nodes.slice(i, i + 2);
        const height = Math.max(30, ...pair.map(n => sizes.get(n)?.height || 0));
        pair.forEach((node, j) => {
          const x = 60 + pitch * (pair.length === 1 ? 1 : j + .5);
          boxes.set(node.key || node.id, { node, x, y, height, half: pitch / 2 - 9 });
        });
        y += height + 22;
      }
    }
  }
  return { labels, boxes: [...boxes.values()], canvasWidth, height: y - 8,
    paths: edges.map((edge, index) => ({ ...edge, d: route(boxes.get(edge.source), boxes.get(edge.target), index, canvasWidth) })) };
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
function nodeName(node) {
  return node.type === 'File' ? node.path.split('/').at(-1) : node.name;
}

function tagWidth(node) {
  return node.rank == null ? 0 : Math.max(38, node.label.length * 14 + 8);
}

function flowLabel(node) {
  const label = document.createElement('div');
  label.className = 'flow-label';
  symbolText(label, node.entry || nodeName(node));
  return label;
}

export function renderFlow(flow, changed, select) {
  // Measure wrapped labels together before placing boxes and routing connectors.
  const probe = document.createElement('div'), labels = new Map();
  probe.className = 'flow-measure';
  for (const { rows } of flow.sections) for (const nodes of rows.values()) {
    for (const node of nodes) {
      const label = flowLabel(node);
      labels.set(node, label);
      probe.append(label);
    }
  }
  document.body.append(probe);
  const sizes = new Map();
  for (const [node, label] of labels) {
    sizes.set(node, { width: label.scrollWidth + tagWidth(node) + 12, height: label.scrollHeight + 8 });
  }
  probe.remove();
  return drawFlow(layoutFlow(flow, sizes), changed, select);
}

function drawFlow({ labels, boxes, height, paths, width, canvasWidth }, changed, select) {
  const canvas = svg('svg', { viewBox: '0 0 ' + (width || canvasWidth) + ' ' + height });
  if (canvasWidth) canvas.style.minWidth = canvasWidth * 0.6 + 'px';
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
  for (const { node, x, y, half, height: boxHeight = 30 } of boxes) {
    const name = nodeName(node);
    const style = width ? node.kind : node.self ? 'self' : changed.has(node.path) ? 'changed' : '';
    const group = svg('g', { class: 'nd ' + style, transform: 'translate(' + x + ' ' + y + ')',
      role: 'button', tabindex: 0, 'aria-label': node.entry || name });
    if (width) group.setAttribute('aria-description', node.category + ' · ' + node.path);
    if (node.id) group.dataset.node = node.id;
    const feature = !width && node.rank != null;
    const tag = feature ? tagWidth(node) : 0;
    const content = svg('foreignObject', { x: -half + tag + 4, width: 2 * half - tag - 8, height: boxHeight });
    content.append(flowLabel(node));
    group.append(svg('title', {}, [feature && node.label, width && node.category, node.entry, name, node.path].filter(Boolean).join(' · ')),
      svg('rect', { x: -half, width: 2 * half, height: boxHeight, rx: 6 }), content);
    if (feature) {
      group.dataset.layer = node.label;
      group.style.setProperty('--layer', ['#3d6fb6', '#2f7d6b', '#8052a4', '#915c22', '#5e6b78'][node.rank] || '#68717b');
      group.append(svg('rect', { class: 'stripe', x: -half, width: tag, height: boxHeight, rx: 3 }));
      group.append(svg('text', { class: 'tag', x: -half + tag / 2, y: boxHeight / 2 + 4, 'text-anchor': 'middle' }, node.label));
    }
    group.addEventListener('click', () => select(node));
    group.addEventListener('keydown', event => {
      if (['Enter', ' '].includes(event.key)) { event.preventDefault(); select(node); }
    });
    canvas.append(group);
  }
  return canvas;
}
