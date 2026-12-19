import { $, actionButton, symbolText, textElement as el } from './dom.js';
import { canReadMore, markdown, renderWarnings, disclosure } from './formatting.js';
import { titleOf } from './project.js';

export function directoryBars(files, sent) {
  const groups = new Map();
  for (const { path } of files) {
    const name = path.includes('/') ? path.split('/')[0] + '/' : '根目錄';
    if (!groups.has(name)) groups.set(name, { total: 0, count: 0 });
    const group = groups.get(name);
    group.total++;
    if (sent?.has(path)) group.count++;
  }
  const bars = el('div', '', 'bars');
  for (const [name, { total, count }] of groups) {
    const row = el('div', '', 'brow'), track = el('div', '', 'track');
    const fill = el('i', '');
    fill.style.width = 100 * (sent ? count / total : total / files.length) + '%';
    track.append(fill);
    row.append(el('code', name), track, el('span', sent ? count + ' / ' + total : total + ' 個檔案', 'num'));
    bars.append(row);
  }
  return bars;
}

function coverageLine(project, layers) {
  const line = el('div', '', 'side-coverage');
  for (const side of layers.sides) {
    const count = [...layers.rows.values()].filter(row => row.sides.has(side)).length;
    if (line.childNodes.length) line.append(' · ');
    if (count) {
      line.append(el('span', side + ' ' + count + ' 個功能有實作依據'));
      continue;
    }
    const missing = el('details', '', 'missing-side');
    missing.append(el('summary', side + ' 未讀到'));
    const paths = project.entry_paths?.[side] || [];
    for (const path of paths) missing.append(el('code', path));
    if (!paths.length) missing.append(el('span', '本機未辨識到入口檔'));
    line.append(missing);
  }
  return line;
}

export function renderMap(state, select, build, selectReference) {
  const page = $('#mapPage'), { project, layers } = state;
  const { overview, commit } = project;
  const head = el('div', '', 'head'), purpose = el('section', '', 'card');
  let info = purpose;
  page.replaceChildren(head);
  head.append(purpose);
  if (!commit) {
    purpose.append(el('p', '等待本機索引完成'));
    return;
  }
  if (overview) {
    purpose.append(el('div', '專案用途', 'label'));
    const summary = el('div', '', 'project-description');
    markdown(summary, overview.summary);
    renderWarnings(summary, overview);
    const risks = el('ul', '', 'limits');
    for (const risk of new Set(overview.risks)) risks.append(el('li', risk));
    purpose.append(summary, risks, coverageLine(project, layers));
    const current = overview.commit === commit && project.head === commit;
    info = disclosure(overview, project.map_source_chars, selectReference, true,
      current && canReadMore(overview.sent, project.auto_rounds) ? event => build(true, event.currentTarget) : null).row;
    purpose.append(info);
  } else {
    purpose.append(el('div', '本機索引完成', 'label'),
      el('p', '已解析 ' + project.files.length + ' 個檔案、' + project.nodes.length + ' 個節點、' + project.edges.length + ' 條關係。'),
      el('p', '從「結構」瀏覽檔案，搜尋與來源閱讀都只在本機進行。'));
    info.append(el('div', '尚未建立功能地圖', 'label'));
  }
  if (project.coverage?.state === 'partial' || project.needs_index) purpose.append(el('p', '索引待更新或解析不完整，請查看分析狀態。', 'coverage-warning'));
  const count = layers.changed.size;
  const button = actionButton(!overview ? '建立功能地圖' : count ? count + ' 個功能有變動 · 更新' : '重新建立',
    () => build(), !overview || count ? 'btn send' : 'link');
  button.id = 'mapButton';
  button.disabled = state.busy;
  info.append(button);
  if (!overview) {
    page.append(directoryBars(project.files));
    return;
  }
  const matrix = el('div', '', 'matrix');
  matrix.id = 'featureCatalog';
  page.append(matrix);
  renderTable(state, select);
}

export function renderTable(state, select) {
  const matrix = $('#featureCatalog');
  if (!matrix) return;
  const { columns, rows, paths, sides, visible } = state.layers;
  const compact = state.detailOpen;
  matrix.classList.toggle('compact', compact);
  const table = document.createElement('table');
  table.setAttribute('aria-label', '功能 × 分層');
  const heading = table.createTHead().insertRow();
  const headers = compact ? [] : visible;
  for (const label of ['功能', ...headers]) heading.append(el('th', label));
  const tip = el('button', 'ⓘ', 'layer-info');
  tip.title = state.layers.verified + ' 個檔案由模型查證分層，其餘依程式碼與路徑推論';
  tip.setAttribute('aria-label', tip.title);
  const note = el('span', tip.title, 'layer-note');
  note.hidden = true;
  tip.addEventListener('click', () => note.hidden = !note.hidden);
  heading.cells[0].append(tip, note);
  const body = table.createTBody();
  for (const { feature, cells, changed, sides: covered } of rows.values()) {
    const row = body.insertRow(), title = row.insertCell();
    const choose = () => select(feature.id);
    row.classList.toggle('changed', changed);
    row.setAttribute('aria-selected', compact && state.feature === feature.id);
    const button = actionButton(feature.name, choose, 'fname');
    button.dataset.node = feature.id;
    title.append(button);
    if (changed && !compact) title.append(el('span', '實作有變動', 'flag'));
    if (compact) {
      row.addEventListener('click', event => { if (!event.target.closest('button')) choose(); });
      const markers = el('span', '', 'side-markers');
      for (const side of [...sides].reverse()) {
        const marker = el('span', side[0], covered.has(side) ? 'filled' : '');
        marker.title = side + (covered.has(side) ? '有實作依據' : '無實作依據');
        marker.setAttribute('aria-label', marker.title);
        markers.append(marker);
      }
      button.setAttribute('aria-label', feature.name);
      button.setAttribute('aria-description', [...markers.children].map(marker => marker.title).join('，'));
      button.append(markers);
      continue;
    }
    for (const column of headers) {
      const items = cells[columns.indexOf(column)];
      const cell = row.insertCell();
      cell.dataset.column = column;
      if (!items.length) { cell.append(el('span', '—', 'empty-cell')); continue; }
      const group = el('div', '', 'symbols');
      for (const node of items) {
        const file = node.type === 'File';
        const symbol = actionButton('', () => select(node.id, file ? null : feature.id), 'sym');
        symbolText(symbol, node.entry || titleOf(node));
        symbol.dataset.node = node.id;
        symbol.title = file ? node.path : node.name + ' · ' + node.path;
        symbol.classList.toggle('changed', paths.has(node.path));
        group.append(symbol);
      }
      cell.append(group);
    }
  }
  for (const feature of state.project.overview.features || []) {
    if (!feature.evidence_excluded) continue;
    const cell = body.insertRow().insertCell();
    cell.colSpan = headers.length + 1;
    cell.append(el('strong', feature.name));
    renderWarnings(cell, feature);
  }
  matrix.replaceChildren(table);
}
