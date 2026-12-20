import { $, actionButton, symbolText, textElement as el } from './dom.js';
import { canReadMore, continueButton, mapCoverage, markdown, renderWarnings, disclosure } from './formatting.js';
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

function analysisScope(project, coverage, onContinue, checkIndex) {
  const scope = el('div', '', 'analysis-scope');
  const line = el('div', '', 'side-coverage');
  const missing = [];
  for (const item of coverage) {
    const { side, count } = item;
    if (line.childNodes.length) line.append(' · ');
    if (!item.missing) {
      line.append(el('span', side + ' ' + count + ' 個功能'));
      continue;
    }
    missing.push(side);
    const paths = project.entry_paths[side];
    const files = el('details', '', 'missing-side');
    files.append(el('summary', side + '未讀到（' + paths.length + ' 個入口檔）', 'coverage-warning'));
    for (const path of paths) files.append(el('code', path));
    line.append(files);
  }
  if (missing.length) {
    const label = missing.length === 2 ? '前後端' : missing[0];
    line.append(continueButton('補讀' + label, project.map_source_chars, onContinue));
  }
  if (project.needs_index || project.coverage?.state === 'partial') {
    line.append(el('span', project.needs_index ? '索引待更新' : '解析不完整', 'coverage-warning'),
      actionButton('檢查更新', checkIndex, 'link check-index'));
  }
  if (line.childNodes.length) scope.append(el('strong', '分析範圍'), line);
  const risks = new Set(project.overview?.risks);
  if (risks.size) {
    const details = el('details', '', 'limits'), list = el('ul', '');
    for (const risk of risks) list.append(el('li', risk));
    details.append(el('summary', '其他限制 ' + risks.size + ' 項'), list);
    scope.append(details);
  }
  return scope;
}

export function renderMap(state, select, build, selectReference, checkIndex) {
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
    purpose.append(el('h2', '專案用途'));
    const summary = el('div', '', 'project-description');
    markdown(summary, overview.summary);
    renderWarnings(summary, overview);
    const coverage = mapCoverage(layers, project.entry_paths);
    const onContinue = event => build(true, event.currentTarget);
    purpose.append(summary, analysisScope(project, coverage, onContinue, checkIndex));
    // app.js disables the map continuation while the map is stale, unconfirmed or busy.
    const current = overview.commit === commit && project.head === commit;
    const more = current && !coverage.some(item => item.missing) && canReadMore(overview.sent, project.auto_rounds);
    info = disclosure(overview, project.map_source_chars, selectReference, true, more ? onContinue : null).row;
    purpose.append(info);
  } else {
    purpose.append(el('div', '本機索引完成', 'label'),
      el('p', '已解析 ' + project.files.length + ' 個檔案、' + project.nodes.length + ' 個節點、' + project.edges.length + ' 條關係。'),
      el('p', '從「結構」瀏覽檔案，搜尋與來源閱讀都只在本機進行。'));
    info.append(el('div', '尚未建立功能地圖', 'label'));
    purpose.append(analysisScope(project, [], null, checkIndex));
  }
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
