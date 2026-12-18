import { $, actionButton, textElement as el } from './dom.js';
import { markdown, renderWarnings, sentList } from './formatting.js';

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

function status(card, label, value) {
  const line = el('div', '', 'state-line');
  line.append(el('span', label, 'k'), el('code', value));
  card.append(line);
}

export function renderMap(state, select, build, selectReference) {
  const page = $('#mapPage'), { project, layers } = state;
  const { overview, map, commit } = project;
  const head = el('div', '', 'head'), purpose = el('section', '', 'card'), info = el('section', '', 'card');
  page.replaceChildren(head);
  head.append(purpose, info);
  if (!commit) {
    purpose.append(el('p', '等待本機索引完成'));
    info.hidden = true;
    return;
  }
  if (overview) {
    purpose.append(el('div', '專案用途', 'label'));
    const summary = el('div', '', 'project-description');
    markdown(summary, overview.summary);
    renderWarnings(summary, overview);
    const risks = el('ul', '', 'limits');
    for (const risk of new Set(overview.risks)) risks.append(el('li', risk));
    purpose.append(summary, risks);
    info.append(el('div', '地圖狀態', 'label'));
    status(info, '地圖建於', (map?.commit || overview.commit).slice(0, 12));
    status(info, '目前版本', commit.slice(0, 12));
    status(info, '有變動', layers.changed.size + ' 個功能');
    info.append(overview.sent
      ? sentList(overview.sent, overview.commit, project.request_source_chars, selectReference, '上次建立：')
      : el('div', '上次建立沒有送出紀錄', 'label'));
  } else {
    purpose.append(el('div', '本機索引完成 · ' + commit.slice(0, 12), 'label'),
      el('p', '已解析 ' + project.files.length + ' 個檔案、' + project.nodes.length + ' 個節點、' + project.edges.length + ' 條關係。'),
      el('p', '從「結構」瀏覽檔案，搜尋與來源閱讀都只在本機進行。'));
    info.append(el('div', '尚未建立功能地圖', 'label'), el('p', '由 Codex 整理專案用途、功能及實作關係。'));
  }
  if (project.coverage?.state === 'partial' || project.needs_index) purpose.append(el('p', '索引待更新或解析不完整，請查看分析狀態。', 'coverage-warning'));
  const button = actionButton(!overview ? '建立功能地圖' : map?.status === 'current' ? '重新建立功能地圖' : '更新有變動的功能', build, 'btn send');
  button.id = 'mapButton';
  button.disabled = state.busy;
  info.append(button);
  if (!overview) {
    page.append(directoryBars(project.files));
    return;
  }
  const matrix = el('div', '', 'matrix');
  matrix.id = 'featureCatalog';
  page.append(matrix, el('p', layers.verified + ' 個檔案由模型查證分層，其餘依檔名推論', 'label'));
  renderTable(state, select);
}

export function renderTable(state, select) {
  const matrix = $('#featureCatalog');
  if (!matrix) return;
  const { columns, rows, paths } = state.layers;
  const compact = state.detailOpen;
  matrix.classList.toggle('compact', compact);
  const table = document.createElement('table');
  table.setAttribute('aria-label', '功能 × 分層');
  const heading = table.createTHead().insertRow();
  for (const label of ['功能', ...columns]) heading.append(el('th', label));
  const body = table.createTBody();
  for (const { feature, cells, changed } of rows.values()) {
    const row = body.insertRow(), title = row.insertCell();
    const choose = () => select(feature.id);
    row.classList.toggle('changed', changed);
    row.setAttribute('aria-selected', compact && state.feature === feature.id);
    const button = actionButton(feature.name, choose, 'fname');
    button.dataset.node = feature.id;
    title.append(button);
    if (changed) title.append(el('span', '實作有變動', 'flag'));
    if (compact) row.addEventListener('click', event => { if (!event.target.closest('button')) choose(); });
    for (const items of cells) {
      const cell = row.insertCell();
      if (!items.length) { cell.append(el('span', '—', 'empty-cell')); continue; }
      const group = el('div', '', compact ? 'dots' : 'symbols');
      if (compact) group.setAttribute('aria-label', items.length + ' 個實作');
      for (const node of items) {
        const symbol = compact ? el('i', '') : actionButton(node.name, () => select(node.id, feature.id), 'sym');
        symbol.dataset.node = node.id;
        symbol.title = node.name + ' · ' + node.path;
        symbol.classList.toggle('changed', paths.has(node.path));
        group.append(symbol);
      }
      cell.append(group);
    }
  }
  for (const feature of state.project.overview.features || []) {
    if (!feature.evidence_excluded) continue;
    const cell = body.insertRow().insertCell();
    cell.colSpan = columns.length + 1;
    cell.append(el('strong', feature.name));
    renderWarnings(cell, feature);
  }
  matrix.replaceChildren(table);
}
