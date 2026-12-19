const layers = ['入口', '流程', '規則', '資料', '測試'];
const frontend = ['頁面', '狀態與流程', '邏輯', 'API 與儲存', '測試'];
const overrides = { API: '入口', Test: '測試' };

export function classify(node, project) {
  const { side, layer } = project.layers?.[node.path] || {};
  const role = node.direction === 'outbound' ? '資料' : overrides[node.type];
  const rank = layers.indexOf(project.symbol_layers?.[node.id] || role || layer);
  const label = rank < 0 ? '其他' : (side === '前端' ? frontend : layers)[rank];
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
  const labels = project.layers || {};
  const classified = new Set(Object.keys(labels).filter(path => labels[path].layer));
  for (const node of project.nodes || []) {
    if (project.symbol_layers?.[node.id]) classified.add(node.path);
  }
  const present = new Set([...classified].map(path => labels[path]?.side));
  const sides = ['後端', '前端'].filter(side => present.has(side));
  const mixed = sides.length === 2;
  const columns = mixed ? ['前端', ...layers] : [...(sides.includes('前端') ? frontend : layers)];
  function place(node) {
    const item = classify(node, project);
    if (item.label === '其他') {
      if (!columns.includes(item.label)) columns.push(item.label);
      item.column = item.label;
    } else {
      item.column = mixed && item.side === '前端' ? '前端' : columns[item.rank + Number(mixed)];
    }
    return item;
  }
  return { columns, place, sides, classified, verified: Object.values(labels).filter(item => item.source === 'model').length };
}

function visibleColumns(project, nodes, columns, sides) {
  const side = sides.includes('後端') ? '後端' : sides[0];
  const names = side === '前端' ? frontend : layers;
  const present = new Set();
  function include(path, layer) {
    const label = project.layers?.[path];
    if (!label || !layer) return;
    // Files without a side are placed in the main layer columns, so they count toward them too.
    if (!side || label.side === side || label.side == null) present.add(names[layers.indexOf(layer)]);
  }
  for (const [path, label] of Object.entries(project.layers || {})) include(path, label.layer);
  for (const [id, layer] of Object.entries(project.symbol_layers || {})) include(nodes.get(id)?.path, layer);
  return columns.filter(column => column === '其他' || column === '前端' || present.has(column));
}

function importedTests(project, nodes) {
  // A named import ties a test to that symbol; default or namespace imports tie it to the whole file.
  const importsByPath = new Map();
  for (const edge of project.edges) {
    if (edge.type !== 'IMPORTS') continue;
    const test = nodes.get(edge.source), target = nodes.get(edge.target);
    if (test?.type !== 'File' || target?.type !== 'File' || project.layers?.[test.path]?.layer !== '測試') continue;
    if (project.layers?.[target.path]?.layer === '測試') continue;
    if (!importsByPath.has(target.path)) importsByPath.set(target.path, []);
    importsByPath.get(target.path).push({ test, symbol: edge.symbol });
  }
  const whole = symbol => !symbol || symbol === 'default' || symbol === '*';
  return function testsFor(path, name) {
    const tests = new Set();
    for (const { test, symbol } of importsByPath.get(path) || []) {
      if (whole(symbol) || (name && symbol === name)) tests.add(test);
    }
    return tests;
  };
}

export function projectLayers(project, nodes) {
  const { columns, place, sides, classified, verified } = layerColumns(project);
  const testsFor = importedTests(project, nodes);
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
    if (node.type !== 'API' || node.direction === 'outbound') continue;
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
  for (const row of rows.values()) {
    const evidence = row.feature.evidence || [];
    row.sides = new Set(evidence.filter(ref => classified.has(ref.path)).map(ref => project.layers[ref.path]?.side));
    const items = [...row.implementations.values()];
    // Keep import-derived links out of the feature flow and its grouping threshold.
    const tests = new Set();
    const named = new Set(items.map(item => item.path));
    for (const item of items) for (const file of testsFor(item.path, item.name)) tests.add(file);
    for (const ref of evidence) {
      if (!named.has(ref.path)) for (const file of testsFor(ref.path)) tests.add(file);
    }
    for (const file of tests) if (!row.implementations.has(file.id)) items.push(place(file));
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
  const visible = visibleColumns(project, nodes, columns, sides);
  return { columns, rows, paths, changed, verified, visible, sides, testsFor };
}
