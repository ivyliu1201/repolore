const layers = ['入口', '流程', '規則', '資料', '測試'];
const frontend = ['頁面', '狀態與流程', '邏輯', 'API 與儲存', '測試'];
const overrides = { API: '入口', Test: '測試', DataModel: '資料' };

export function classify(node, project) {
  const { side, layer } = project.layers?.[node.path] || {};
  const rank = layers.indexOf(overrides[node.type] || layer);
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
  for (const row of rows.values()) {
    row.cells = columns.map(column => [...row.implementations.values()].filter(item => item.column === column));
  }
  return { columns, rows, paths, changed, verified };
}
