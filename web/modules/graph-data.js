// Pure graph projections: preserve evidence and never mutate the indexed graph.

// Reuse only the current explanation's supported purpose; otherwise keep the
// indexed description and make a missing purpose explicit.
export function nodePreview(node, answer, commit) {
  const plain = value => (value || '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
  const compact = text => {
    const sentence = text.split(/(?<=[。！？])\s*/u)[0];
    return sentence.length > 160 ? sentence.slice(0, 160) + '…' : sentence;
  };
  const useful = text => text && ![node.name, node.qualified, node.path].some(value => plain(value) === text)
    && !/^(?:function|method|class|symbol|函式|方法|類別|程式項目|符號定義)\s*[:：]?\s*[\w.$]+$/i.test(text);
  const purpose = value => {
    const lines = (value || '').split('\n');
    let collecting = false, content = [];
    for (const line of lines) {
      const heading = line.trim().match(/^(?:#{1,6}\s+(.+)|\*\*([^*]+)\*\*)[：:]?$/);
      if (heading) {
        const title = (heading[1] || heading[2]).replace(/[：:]$/, '');
        if (content.length || collecting) break;
        if (!/^(?:這個方法是什麼|這個功能是什麼|功能用途|用途|檔案職責|檔案用途|檔案責任)$/.test(title)) break;
        collecting = true;
      } else if (line.trim()) content.push(line.trim());
      else if (content.length) break;
    }
    return plain(content.join(' ')).replace(/^(?:這個方法是什麼|方法用途|功能用途|用途|檔案職責|檔案用途|檔案責任)[／：:]\s*/, '');
  };
  const description = plain(node.description);
  if (answer?.commit === commit) {
    const supported = (answer.reading?.claims || answer.claims || []).filter(claim => claim.status === 'Verified' && claim.evidence?.length);
    const summary = purpose(answer.summary).split(/(?<=[。！？])\s*/u)[0];
    if (useful(summary) && supported.some(claim => purpose(claim.text).split(/(?<=[。！？])\s*/u).includes(summary))) return compact(summary);
    const claim = supported.find(claim => /^(?:這個方法是什麼|方法用途|功能用途|用途|檔案職責|檔案用途|檔案責任)[／：:]/.test(claim.text));
    if (claim && useful(purpose(claim.text))) return compact(purpose(claim.text));
    if (['Symbol', 'DataModel', 'API'].includes(node.type) && !useful(description)) {
      // A legacy summary may paraphrase its proof. Quote the verified behavior
      // itself. API nodes carry the route line, while declarations carry a span.
      const behavior = supported.find(item => (!item.text.includes('／') || node.type === 'API' && item.text.startsWith('流程／'))
        && useful(plain(item.text)) && item.evidence.some(e => e.path === node.path && (node.type === 'API'
          ? e.start <= node.line && node.line <= e.end : e.start >= node.line && e.end <= node.end_line)));
      if (behavior) return compact(plain(behavior.text).replace(/^流程／\s*(?:\d+[.、]\s*)?/, ''));
    }
  }
  return useful(description) ? compact(description) : '用途尚待確認，點開查看來源與說明。';
}

export function answerMethods(answer, project, nodes) {
  if (!project || answer.commit !== project.commit) return [];
  const claims = answer.reading?.claims || answer.claims || [];
  const passages = [{ text: answer.summary || '', evidence: answer.evidence || claims.flatMap(c => c.evidence || []) }, ...claims];
  const found = new Map(), symbols = [...nodes.values()].filter(n => n.type === 'Symbol');
  for (const passage of passages) {
    if (passage.status === 'Unresolved') continue;
    const names = new Set(symbols.flatMap(n => [n.name, n.qualified].filter(Boolean)));
    for (const name of names) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp('(?<![\\p{L}\\p{N}_$])' + escaped + '(?![\\p{L}\\p{N}_$])', 'u').test(passage.text)) continue;
      const matches = symbols.filter(n => (n.name === name || n.qualified === name) && (passage.evidence || []).some(e =>
        e.path === n.path && e.start >= 1 && e.end >= e.start && e.end <= (project.files.find(f => f.path === e.path)?.line_count || 0) && n.line <= e.end && n.end_line >= e.start));
      if (matches.length === 1) found.set(matches[0].id, matches[0]);
    }
  }
  return [...found.values()];
}

export function impactItems(answer, project, nodes) {
  const sameVersion = answer.commit === project.commit;
  return (answer.candidates || []).map(candidate => {
    const file = project.files.find(f => f.path === candidate.path);
    const supported = file && candidate.evidence?.some(e => e.path === candidate.path && e.start >= 1 && e.end >= e.start && e.end <= file.line_count);
    const matches = sameVersion && supported ? [...nodes.values()].filter(n => n.path === candidate.path && n.type === 'Symbol' &&
      (n.name === candidate.symbol || n.qualified === candidate.symbol) && candidate.evidence.some(e => e.path === n.path && n.line <= e.end && n.end_line >= e.start)) : [];
    const node = !sameVersion || !supported ? null : candidate.symbol && matches.length === 1 ? matches[0] : [...nodes.values()].find(n => n.type === 'File' && n.path === candidate.path);
    const location = !sameVersion ? '歷史版本 · 不套用目前圖譜' : !file ? '計畫項 · 尚無既有節點' : !supported ? '未定位 · 缺少可靠位置證據' : candidate.symbol && matches.length !== 1 ? '符號未唯一定位 · 改以檔案定位' : node ? '已定位' : '未定位';
    return { ...candidate, node: node?.id, location };
  });
}
