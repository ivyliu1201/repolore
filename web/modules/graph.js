import { $, $$, icon, types, edgeNames, textElement, actionButton } from './dom.js';

export function createGraph({ state, diagram, viewport, features, featureFiles, titleOf, chooseNode, openDetails, overview, evidenceButton }) {
  let width = 1000, height = 530;
  function featureGraph(feature) {
    const files = featureFiles(feature), seeds = new Set(files.map(node => node.id));
    const actual = state.project.edges || [];
    for (const edge of actual) if (edge.type === 'IMPLEMENTS' && edge.target === feature.id) seeds.add(edge.source);
    for (const node of state.nodes.values()) if (['Symbol', 'API', 'DataModel'].includes(node.type) &&
      (feature.evidence || []).some(e => e.path === node.path && node.line <= e.end && node.end_line >= e.start)) seeds.add(node.id);
    const related = actual.filter(edge => !['CONTAINS', 'IMPLEMENTS'].includes(edge.type) && (seeds.has(edge.source) || seeds.has(edge.target)));
    const reason = edge => {
      if (edge.type === 'TESTS' || [edge.source, edge.target].some(id => state.nodes.get(id)?.type === 'Test')) return '測試關係';
      if (edge.type === 'IMPORTS') return '一般匯入';
      if (edge.status !== 'Verified') return '未查證';
      if (!edge.path || !Number.isInteger(edge.line) || edge.line < 1) return '缺少來源位置';
      if (!['CALLS', 'HANDLES', 'READS', 'WRITES'].includes(edge.type)) return '補充關係';
      if (![edge.source, edge.target].every(id => state.nodes.has(id))) return '缺少端點';
      return '';
    };
    const edges = related.filter(edge => !reason(edge)), extra = related.filter(edge => reason(edge));
    const ids = new Set([...seeds].filter(id => state.nodes.get(id)?.type !== 'Test'));
    for (const edge of edges) { ids.add(edge.source); ids.add(edge.target); }
    const children = [...ids].map(id => state.nodes.get(id)).filter(node => node && node.type !== 'Feature');
    const groups = new Map();
    for (const node of children) {
      const name = node.type === 'File' ? /\.(md|markdown|txt|rst)$/i.test(node.path) ? '規格來源' : '實作檔案' : seeds.has(node.id) ? types[node.type] || node.type : '直接關係';
      if (!groups.has(name)) groups.set(name, { id: '@group:' + feature.id + ':' + name, name, members: [] });
      groups.get(name).members.push(node);
    }
    return { children, edges, extra, reason, seeds, groups: [...groups.values()], dense: children.length > 10 };
  }
  function renderSupplementary(graph) {
    const section = $('#supplementaryRelations');
    const wasOpen = section.open; section.replaceChildren(); section.hidden = !graph?.extra.length;
    if (!graph) return;
    section.append(textElement('summary', '補充關係 · ' + graph.extra.length));
    section.append(textElement('p', '測試、匯入及待確認關係保留於此；變更分析仍使用完整專案資料。'));
    for (const edge of graph.extra) {
      const row = textElement('div', '', 'supplementary-relation');
      Object.assign(row.dataset, { source: edge.source, target: edge.target, type: edge.type });
      for (const [index, id] of [edge.source, edge.target].entries()) {
        if (index) row.append(textElement('span', ' → ' + (edgeNames[edge.type] || edge.type) + ' → '));
        const node = state.nodes.get(id);
        const control = node ? actionButton(titleOf(node), () => openDetails(id), 'supplementary-node') : textElement('span', id);
        if (node) control.dataset.explain = id;
        row.append(control);
      }
      row.append(textElement('span', graph.reason(edge), 'relation-reason'));
      if (edge.path && Number.isInteger(edge.line) && edge.line > 0) row.append(evidenceButton({ path: edge.path, start: edge.line, end: edge.line }, state.project.commit));
      section.append(row);
    }
    section.open = wasOpen;
  }
  function renderBreadcrumbs() {
    const nav = $('#breadcrumbs'); nav.replaceChildren(); const chain = [{ id: null, name: '專案總覽' }];
    for (const id of [...new Set([state.feature, state.selected].filter(Boolean))]) { const node = state.nodes.get(id); if (node) chain.push({ id, name: titleOf(node) }); }
    chain.forEach((item, index) => {
      if (index) nav.append(textElement('span', '/', 'crumb-divider'));
      if (index === chain.length - 1) { const current = textElement('span', item.name); current.setAttribute('aria-current', 'location'); nav.append(current); }
      else nav.append(actionButton(item.name, () => item.id ? chooseNode(item.id) : overview()));
    });
  }
  function focusNode(id) {
    const node = $$('.graph-node').find(node => node.dataset.node === id);
    node?.querySelector('.node-select')?.focus({ preventScroll: true }); revealSelection();
  }
  function revealSelection() {
    const node = $$('.graph-node').find(node => node.dataset.node === (state.selected || 'project')); if (!node) return;
    const box = node.getBoundingClientRect(), area = viewport.getBoundingClientRect();
    if (box.top < 70 || box.bottom > innerHeight - 20) window.scrollBy(0, box.top - Math.max(90, (innerHeight - box.height) / 2));
    if (box.left < area.left + 8 || box.right > area.right - 8) viewport.scrollLeft += (box.left + box.right) / 2 - (area.left + area.right) / 2;
  }
  function graphNode(node, root = false) {
    const kind = root ? 'root' : node.type === 'Feature' ? 'feature' : node.type === 'File' ? 'file' : node.type === 'Symbol' ? 'method' : node.type.toLowerCase();
    const button = textElement('div', '', 'graph-node ' + kind);
    const select = actionButton('', () => chooseNode(root ? null : node.id), 'node-select');
    button.dataset.node = root ? 'project' : node.id; select.setAttribute('aria-label', root ? state.project.name : titleOf(node));
    button.title = root ? state.project.name : node.name + (node.path ? '\n' + node.path : '');
    const core = document.createElement('span'); core.className = 'node-core'; core.innerHTML = icon(root || kind === 'feature' ? 'map' : kind === 'file' ? 'file' : 'code');
    select.append(core, textElement('span', root ? state.project.name : titleOf(node), 'node-label'), textElement('span', root ? '專案' : types[node.type] || node.type, 'node-caption'));
    if (!root && node.type !== 'Feature' && node.path) select.append(textElement('span', node.path, 'node-path'));
    if (!root && node.description) select.append(textElement('span', node.description, 'node-description'));
    const explain = actionButton('', () => openDetails(root ? null : node.id), 'node-explain'); explain.innerHTML = icon('plus');
    explain.dataset.explain = root ? 'project' : node.id; explain.setAttribute('aria-label', '查看 ' + (root ? state.project.name : titleOf(node)) + ' 說明');
    button.append(select, explain); button.classList.toggle('selected', node?.id === state.selected); select.setAttribute('aria-pressed', String(node?.id === state.selected)); diagram.append(button);
    return { element: button, node, w: button.offsetWidth, h: button.offsetHeight, x: 0, y: 0 };
  }
  function positionNode(item, x, top) {
    item.x = x; item.y = top + item.h / 2;
    item.element.style.left = x + 'px'; item.element.style.top = item.y + 'px';
  }
  function toggleGroup(group) {
    if (state.expandedGroups.has(group.id)) state.expandedGroups.delete(group.id); else state.expandedGroups.add(group.id);
    renderGraph();
    [...diagram.querySelectorAll('[data-group]')].find(item => item.dataset.group === group.id)?.focus({ preventScroll: true });
  }
  function renderGraph(savedScroll) {
    if (state.screen !== 'map') return;
    const previousFocus = diagram.contains(document.activeElement) ? document.activeElement.closest('[data-node]')?.dataset.node : null;
    const scroll = savedScroll || [viewport.scrollLeft, 0], project = state.project;
    const availableWidth = $('#mapWorkspace').clientWidth - 2;
    diagram.replaceChildren();
    const catalog = features(), feature = state.nodes.get(state.feature);
    const graph = feature ? featureGraph(feature) : null;
    $('#graphEmpty').hidden = Boolean(project?.commit && catalog.length);
    $('#graphEmpty strong').textContent = !project ? '尚未選擇專案' : !project.commit ? '尚未建立索引' : '尚無功能分組';
    $('#relationsButton').disabled = !state.selected;
    $('#graphLegend').textContent = feature ? '虛線：功能來源對照　箭頭：已查證直接關係' : '專案總覽';
    $('#featureSummary').hidden = !feature;
    $('#featureDescription').textContent = feature?.description || '';
    renderSupplementary(graph);
    const key = [project?.commit, feature?.id || 'project'].join(':'), newLayer = state.mapKey !== key;
    state.mapKey = key; state.graphHub = feature?.id || 'project';
    const rendered = new Map(), navigation = [];
    width = Math.max(600, availableWidth); height = Math.max(340, Math.min(540, innerHeight - 300));
    if (project?.commit && catalog.length) {
      const root = graphNode({ id: 'project' }, true); rendered.set('project', root); positionNode(root, 150, 56);
      const columns = graph ? 1 : Math.max(1, Math.floor((availableWidth - 380) / 320));
      let top = graph ? 56 : root.h + 110, rowHeight = 0;
      for (const [index, node] of catalog.entries()) {
        if (index && index % columns === 0) { top += rowHeight + 28; rowHeight = 0; }
        const item = graphNode(node); rendered.set(node.id, item); positionNode(item, 510 + index % columns * 320, top); rowHeight = Math.max(rowHeight, item.h);
        navigation.push({ source: 'project', target: node.id });
      }
      height = Math.max(height, top + rowHeight + 24); width = Math.max(width, 664 + (columns - 1) * 320);
      for (const [name, x] of [['專案', 30], ['功能', 390], ...(graph ? [['實作與來源', 810]] : [])]) {
        const label = textElement('span', name, 'graph-lane'); Object.assign(label.style, { left: x + 'px', top: '18px' }); diagram.append(label);
      }
      if (graph) {
        const visible = graph.groups.flatMap(group => !graph.dense || state.expandedGroups.has(group.id) ? group.members : []);
        const visibleIds = new Set(visible.map(node => node.id));
        const edges = graph.edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target));
        // Each semantic endpoint has its own port. Labels occupy only outgoing ports;
        // all routing rails sit beyond the label column, outside every card.
        const ports = new Map(visible.map(node => [node.id, []]));
        edges.forEach((edge, index) => { ports.get(edge.source).push(index + ':out'); ports.get(edge.target).push(index + ':in'); });
        let row = Math.max(56, rendered.get(feature.id).y - rendered.get(feature.id).h / 2);
        for (const group of graph.groups) {
          const expanded = !graph.dense || state.expandedGroups.has(group.id);
          if (!expanded) {
            const button = actionButton('', () => toggleGroup(group), 'graph-node relation-group');
            button.dataset.group = group.id; button.setAttribute('aria-expanded', 'false');
            button.setAttribute('aria-label', '展開 ' + group.name + '，' + group.members.length + ' 個節點');
            button.append(textElement('span', group.name, 'node-label'), textElement('span', group.members.length + ' 個節點 · 展開', 'node-caption')); diagram.append(button);
            const item = { element: button, w: button.offsetWidth, h: button.offsetHeight };
            positionNode(item, 930, row); rendered.set(group.id, item); row += item.h + 28;
            navigation.push({ source: feature.id, target: group.id, inferred: true });
            continue;
          }
          if (graph.dense) {
            const heading = actionButton(group.name + ' · ' + group.members.length, () => toggleGroup(group), 'group-heading');
            heading.dataset.group = group.id; heading.setAttribute('aria-expanded', 'true'); heading.setAttribute('aria-label', '收合 ' + group.name + '，' + group.members.length + ' 個節點');
            Object.assign(heading.style, { left: '810px', top: row + 'px' }); diagram.append(heading); row += 44;
          }
          for (const node of group.members) {
            const item = graphNode(node), count = ports.get(node.id).length;
            item.element.style.minHeight = Math.max(item.h, count * 36 + 24) + 'px'; item.h = item.element.offsetHeight;
            positionNode(item, 930, row); rendered.set(node.id, item); row += item.h + 28;
            if (graph.seeds.has(node.id)) navigation.push({ source: feature.id, target: node.id, inferred: true });
          }
        }
        height = Math.max(height, row + 24); width = Math.max(width, 1110);
        if (graph.edges.length > edges.length) {
          const notice = textElement('p', '展開群組後顯示 ' + (graph.edges.length - edges.length) + ' 條核心關係；箭頭只連接實際節點。', 'graph-group-notice');
          Object.assign(notice.style, { left: '810px', top: row + 'px' }); diagram.append(notice); height = Math.max(height, row + 80);
        }
        const selected = state.selected && state.selected !== state.feature;
        const neighbors = new Set([state.selected]);
        for (const edge of graph.edges) if (edge.source === state.selected || edge.target === state.selected) { neighbors.add(edge.source); neighbors.add(edge.target); }
        for (const [id, item] of rendered) {
          item.element.classList.toggle('dimmed', Boolean(selected && !neighbors.has(id)));
          item.element.classList.toggle('related', Boolean(selected && neighbors.has(id) && id !== state.selected));
        }
        edges.forEach((edge, index) => {
          const a = rendered.get(edge.source), b = rendered.get(edge.target);
          const ay = a.y - a.h / 2 + 30 + ports.get(edge.source).indexOf(index + ':out') * 36;
          const by = b.y - b.h / 2 + 30 + ports.get(edge.target).indexOf(index + ':in') * 36;
          const ax = a.x + a.w / 2, bx = b.x + b.w / 2, rail = Math.max(ax, bx) + 130 + index * 18;
          const label = textElement('span', edgeNames[edge.type] || edge.type, 'edge-label');
          Object.assign(label.dataset, { source: edge.source, target: edge.target, type: edge.type, edge: String(index) });
          Object.assign(label.style, { left: ax + 60 + 'px', top: ay + 'px' }); diagram.append(label);
          const active = edge.source === state.selected || edge.target === state.selected;
          label.classList.toggle('selected-edge', active); label.classList.toggle('dimmed', Boolean(selected && !active));
          edgePath(`M${ax},${ay} H${rail} V${by} H${bx}`, edge, index, active ? 'selected-edge' : selected ? 'dimmed' : '');
          width = Math.max(width, rail + 30);
        });
      }
      for (const edge of navigation) {
        const a = rendered.get(edge.source), b = rendered.get(edge.target);
        const ax = a.x + a.w / 2, bx = b.x - b.w / 2, mid = graph ? (ax + bx) / 2 : bx - 24;
        edgePath(`M${ax},${a.y} H${mid} V${b.y} H${bx}`, edge);
      }
    }
    diagram.style.width = width + 'px'; diagram.style.height = height + 'px';
    const paths = [...diagram.querySelectorAll('path')];
    diagram.insertAdjacentHTML('afterbegin', '<svg class="connections" viewBox="0 0 ' + width + ' ' + height + '" aria-hidden="true"><defs><marker id="edgeArrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M1,1 L7,4 L1,7" fill="none" stroke="#2858d9" stroke-width="1.5"/></marker></defs></svg>');
    diagram.querySelector('.connections').append(...paths); renderBreadcrumbs();
    if (newLayer) {
      const saved = state.mapViews.get(key);
      if (saved) { state.autoFit = saved.autoFit; state.zoom = saved.zoom; state.mapPageScroll = saved.page; applyZoom(saved.scroll); viewport.scrollTo(...saved.scroll); }
      else fitMap();
    } else { applyZoom(scroll); viewport.scrollTo(...scroll); }
    state.mapScroll = [viewport.scrollLeft, 0];
    if (previousFocus && !state.panelOpen) [...diagram.querySelectorAll('[data-node]')].find(node => node.dataset.node === previousFocus)?.querySelector('.node-select')?.focus({ preventScroll: true });
  }
  function edgePath(d, edge, index, active = '') {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d); path.setAttribute('class', (edge.type ? 'confirmed ' : edge.inferred ? 'inferred ' : 'navigation ') + active);
    if (edge.type) path.setAttribute('marker-end', 'url(#edgeArrow)');
    Object.assign(path.dataset, { source: edge.source, target: edge.target, type: edge.type || 'navigation', edge: String(index ?? '') });
    diagram.append(path);
  }
  function applyZoom(scroll = [0, 0]) {
    diagram.style.transform = 'scale(' + state.zoom + ')';
    // Keep the explored horizontal position when the available width changes.
    $('#diagramExtent').style.width = Math.max(width * state.zoom, viewport.clientWidth + scroll[0]) + 'px';
    $('#diagramExtent').style.height = height * state.zoom + 'px';
    $('#zoomValue').textContent = Math.round(state.zoom * 100) + '%'; $('#zoomScale').value = Math.round(state.zoom * 100);
    $('#zoomOut').disabled = state.zoom <= .5; $('#zoomIn').disabled = state.zoom >= 2;
  }
  function rememberMap() { if (state.mapKey) state.mapViews.set(state.mapKey, { zoom: state.zoom, autoFit: state.autoFit, scroll: [viewport.scrollLeft, 0], page: window.scrollY }); }
  function setZoom(value) {
    const centerX = (viewport.scrollLeft + viewport.clientWidth / 2) / state.zoom;
    const box = viewport.getBoundingClientRect(), anchor = Math.max(80, Math.min(innerHeight / 2, box.bottom));
    const centerY = (anchor - box.top) / state.zoom;
    state.autoFit = false; state.zoom = Math.max(.5, Math.min(2, value)); applyZoom();
    viewport.scrollLeft = centerX * state.zoom - viewport.clientWidth / 2;
    window.scrollBy(0, centerY * state.zoom - (anchor - box.top));
    state.mapScroll = [viewport.scrollLeft, 0]; state.mapPageScroll = window.scrollY;
  }
  function fitMap() {
    state.autoFit = true; state.zoom = 1; applyZoom();
    const hub = [...diagram.querySelectorAll('[data-node]')].find(node => node.dataset.node === state.graphHub);
    viewport.scrollLeft = Math.max(0, Number.parseFloat(hub?.style.left || 150) - viewport.clientWidth / 2);
    state.mapScroll = [viewport.scrollLeft, 0];
  }
  $('#zoomOut').addEventListener('click', () => setZoom(state.zoom - .1));
  $('#zoomIn').addEventListener('click', () => setZoom(state.zoom + .1));
  $('#zoomScale').addEventListener('input', event => setZoom(Number(event.target.value) / 100));
  $('#fitMap').addEventListener('click', fitMap);
  let drag;
  viewport.addEventListener('pointerdown', event => { if (event.target.closest('button') || event.button !== 0) return; drag = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: window.scrollY }; viewport.setPointerCapture(event.pointerId); });
  viewport.addEventListener('pointermove', event => { if (drag) { viewport.scrollLeft = drag.left - event.clientX + drag.x; window.scrollTo(0, drag.top - event.clientY + drag.y); } });
  viewport.addEventListener('pointerup', () => drag = null); viewport.addEventListener('pointercancel', () => drag = null);
  let previousWidth;
  new ResizeObserver(() => { if (state.screen === 'map' && viewport.clientWidth !== previousWidth) { previousWidth = viewport.clientWidth; renderGraph(); } }).observe(viewport);
  return { renderGraph, focusNode, revealSelection, rememberMap, setZoom, fitMap };
}
