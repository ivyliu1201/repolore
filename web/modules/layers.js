const layers = ['入口', '流程', '規則', '資料', '測試'];
const frontend = ['頁面', '狀態與流程', '邏輯', 'API 與儲存', '測試'];
const overrides = { API: '入口', Test: '測試', DataModel: '資料' };

export function classify(node, project) {
  const { side, layer } = project.layers?.[node.path] || {};
  const rank = layers.indexOf(project.symbol_layers?.[node.id] || overrides[node.type] || layer);
  const label = rank < 0 ? '未分類' : (side === '前端' ? frontend : layers)[rank];
  return { ...node, side, label, rank: rank < 0 ? layers.length : rank };
}

function changedPaths(project, features, changed) {
  const paths = new Set();
  for (const feature of features) {
    if (!changed.has(feature.name)) continue;
    for (const span of feature.evidence || []) paths.add(span.path);
  }
  for (const file of project.files) {
    if (file.implementation_changed) paths.add(file.path);
  }
  return paths;
}

export function layerColumns(project) {
  const labels = Object.values(project.layers || {});
  const sides = new Set(labels.map(item => item.side));
  const mixed = sides.has('前端') && sides.has('後端');
  const columns = mixed ? ['前端', ...layers] : [...(sides.has('前端') ? frontend : layers)];
  function place(node) {
    const item = classify(node, project);
    if (item.label === '未分類') {
      if (!columns.includes(item.label)) columns.push(item.label);
      item.column = item.label;
    } else {
      item.column = mixed && item.side === '前端' ? '前端' : columns[item.rank + Number(mixed)];
    }
    return item;
  }
  return { columns, place, verified: labels.filter(item => item.source === 'model').length };
}

export function projectLayers(project, nodes) {
  const { columns, place, verified } = layerColumns(project);
  const features = project.nodes.filter(node => node.type === 'Feature');
  const changed = new Set(project.map?.changed_features);
  for (const feature of features) if (feature.implementation_changed) changed.add(feature.name);
  const paths = changedPaths(project, features, changed);
  const rows = new Map(features.map(feature => [feature.id, {
    feature, changed: changed.has(feature.name), implementations: new Map()
  }]));
  for (const edge of project.edges) {
    if (edge.type !== 'IMPLEMENTS') continue;
    const row = rows.get(edge.target), node = nodes.get(edge.source);
    if (!row || !node) continue;
    const item = place(node);
    if (row.changed || node.implementation_changed) paths.add(node.path);
    row.implementations.set(item.id, item);
  }
  const endpoints = new Map();
  for (const node of project.nodes) {
    if (node.type !== 'API') continue;
    if (!endpoints.has(node.path)) endpoints.set(node.path, []);
    endpoints.get(node.path).push(node);
  }
  for (const { feature, implementations } of rows.values()) {
    if (feature.evidence_commit && feature.evidence_commit !== project.commit) continue;
    for (const ref of feature.evidence || []) {
      for (const api of endpoints.get(ref.path) || []) {
        if (ref.start <= api.line && api.line <= ref.end) implementations.set(api.id, place(api));
      }
    }
  }
  const sides = ['後端', '前端'].filter(side => Object.values(project.layers || {}).some(item => item.side === side));
  for (const row of rows.values()) {
    row.sides = new Set((row.feature.evidence || []).map(ref => project.layers?.[ref.path]?.side));
    const items = [...row.implementations.values()];
    row.cells = columns.map(column => {
      const cell = items.filter(item => item.column === column);
      const apis = cell.filter(item => item.type === 'API');
      return column === '入口' && apis.length ? apis : cell;
    });
    if (!row.feature.entry) continue;
    const entry = row.cells[columns.indexOf('入口')]?.[0] || row.cells[columns.indexOf('頁面')]?.[0]
      || row.cells[columns.indexOf('前端')]?.find(node => node.rank === 0);
    if (entry) entry.entry = row.feature.entry;
  }
  const visible = columns.filter((column, i) => [...rows.values()].some(row => row.cells[i].length));
  return { columns, rows, paths, changed, verified, visible, sides };
}
