import { $, textElement as el, actionButton } from './dom.js';

function directory() {
  return { folders: new Map(), files: [], count: 0 };
}

export function renderStructure(state, select) {
  const root = directory(), tree = $('#fileTree');
  for (const { path } of state.project.files) {
    if (state.changedOnly && !state.layers.paths.has(path)) continue;
    const parts = path.split('/'), name = parts.pop();
    let parent = root;
    for (const part of parts) {
      if (!parent.folders.has(part)) parent.folders.set(part, directory());
      parent = parent.folders.get(part);
      parent.count++;
    }
    parent.files.push({ name, path });
  }
  function append(parent, folder, depth) {
    for (const [name, child] of folder.folders) {
      const group = document.createElement('details'), summary = el('summary', name, 'dir');
      summary.append(el('span', child.count, 'n'));
      group.open = state.changedOnly || depth === 0;
      group.append(summary);
      append(group, child, depth + 1);
      parent.append(group);
    }
    for (const { name, path } of folder.files) {
      const node = state.files.get(path);
      const button = actionButton(name, () => select(node.id), 'file');
      button.title = path;
      button.disabled = !node;
      if (state.layers.paths.has(path)) button.append(el('span', '', 'cdot'));
      parent.append(button);
    }
  }
  tree.replaceChildren();
  append(tree, root, 0);
  if (!tree.childElementCount) tree.append(el('p', state.changedOnly ? '沒有變動檔案' : '沒有已索引檔案'));
  $('#allFiles').setAttribute('aria-pressed', !state.changedOnly);
  $('#changedFiles').setAttribute('aria-pressed', state.changedOnly);
}
