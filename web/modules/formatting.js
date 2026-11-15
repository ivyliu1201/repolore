import { $, statuses, textElement, actionButton } from './dom.js';
export function inlineText(parent, text) {
  for (const part of text.split(/(\*\*[^*]+\*\*|\x60[^\x60]+\x60)/g)) {
    if (part.startsWith('**') && part.endsWith('**')) parent.append(textElement('strong', part.slice(2, -2)));
    else if (part.startsWith('\x60') && part.endsWith('\x60')) parent.append(textElement('code', part.slice(1, -1)));
    else parent.append(document.createTextNode(part));
  }
}
export function markdown(container, value, firstLine = 1) {
  container.replaceChildren(); const lines = (value || '').split('\n'); let index = 0;
  const add = (element, line) => { element.dataset.sourceLine = firstLine + line; container.append(element); return element; };
  while (index < lines.length) {
    const line = lines[index], start = index;
    if (!line.trim()) { index++; continue; }
    if (/^\s*\x60{3}/.test(line)) {
      const code = []; index++;
      while (index < lines.length && !/^\s*\x60{3}/.test(lines[index])) code.push(lines[index++]);
      add(textElement('pre', code.join('\n')), start); index++; continue;
    }
    if (line.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1] || '')) {
      const wrapper = add(textElement('div', '', 'table-scroll'), start), table = document.createElement('table');
      const row = (text, heading) => { const tr = document.createElement('tr'); for (const cell of text.replace(/^\s*\||\|\s*$/g, '').split('|')) { const td = document.createElement(heading ? 'th' : 'td'); inlineText(td, cell.trim()); tr.append(td); } table.append(tr); };
      row(line, true); index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) row(lines[index++], false);
      wrapper.append(table); continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) { const element = add(document.createElement('h' + heading[1].length), start); inlineText(element, heading[2]); index++; continue; }
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line), list = add(document.createElement(ordered ? 'ol' : 'ul'), start);
      while (index < lines.length && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/).test(lines[index])) {
        const li = document.createElement('li'); li.dataset.sourceLine = firstLine + index; inlineText(li, lines[index++].replace(/^\s*(?:[-*]|\d+\.)\s+/, '')); list.append(li);
      }
      continue;
    }
    const paragraph = add(document.createElement('p'), start);
    inlineText(paragraph, line); index++;
    while (index < lines.length && lines[index].trim() && !/^(?:#{1,6}\s|\s*[-*]\s|\s*\d+\.\s|\s*\x60{3})/.test(lines[index])) {
      paragraph.append(document.createElement('br')); inlineText(paragraph, lines[index++]);
    }
  }
}
export function uniqueEvidence(items) { return [...new Map(items.map(item => [[item.path, item.start, item.end].join(':'), item])).values()]; }

export function createAnswerRenderer({ loadSource }) {
  function evidenceButton(evidence, commit) { return actionButton(evidence.path + ':' + evidence.start + '–' + evidence.end, () => loadSource(evidence.path, evidence.start, evidence.end, commit), 'evidence-button'); }
  function renderAnswer(answer, container, question = '') {
    const plan = ['candidates', 'impact', 'verification'].some(key => answer[key]?.length);
    const summary = document.createElement('div'); summary.className = 'answer-summary'; markdown(summary, answer.summary); container.append(summary);
    const claims = (answer.claims || []).filter(claim => claim.text.trim() !== answer.summary.trim());
    const points = claims.filter(claim => claim.status !== 'Unresolved');
    for (const claim of (plan ? [] : points.slice(0, 3))) {
      const block = textElement('div', '', 'answer-point'); block.append(textElement('strong', statuses[claim.status], 'claim-status'));
      const body = document.createElement('div'); markdown(body, claim.text); block.append(body); container.append(block);
    }
    const risks = [...new Set([...(answer.risks || []), ...claims.filter(claim => claim.status === 'Unresolved').map(claim => claim.text)])];
    if (risks.length) { container.append(textElement('h3', '限制與待確認')); const list = document.createElement('ul'); risks.forEach(risk => list.append(textElement('li', risk))); container.append(list); }
    const sections = plan ? textElement('div', '', 'answer-sections') : container;
    if (plan) container.append(sections);
    if (answer.candidates?.length) {
      const section = textElement('section', '', 'answer-section wide'); sections.append(section);
      section.append(textElement('h3', '需要修改的檔案與文件'));
      const wrapper = textElement('div', '', 'table-scroll'), table = textElement('table', '', 'candidate-table'), head = document.createElement('tr');
      for (const title of ['檔案／符號', '分類', '原因與修改內容']) head.append(textElement('th', title));
      table.append(head);
      for (const candidate of answer.candidates) {
        const row = document.createElement('tr'), location = document.createElement('td'), reason = document.createElement('td');
        location.append(textElement('code', candidate.path)); if (candidate.symbol) location.append(document.createElement('br'), textElement('code', candidate.symbol));
        markdown(reason, candidate.reason); row.append(location, textElement('td', candidate.classification), reason); table.append(row);
      }
      wrapper.append(table); section.append(wrapper);
    }
    for (const [key, title] of [['impact', '影響範圍'], ['recommendations', '實作順序'], ['verification', '驗證方式']]) {
      if (!answer[key]?.length) continue;
      const section = textElement('section', '', 'answer-section'); sections.append(section);
      const orderTitle = plan || /修改|新增|刪除|變更|實作/.test(question) ? '實作順序' : /接手|閱讀|開始看|先看|入門/.test(question) ? '閱讀順序' : '建議順序';
      section.append(textElement('h3', key === 'recommendations' ? orderTitle : title)); const list = document.createElement(key === 'recommendations' ? 'ol' : 'ul');
      answer[key].forEach(item => {
        const li = document.createElement('li'); markdown(li, item);
        if (key === 'recommendations' && li.firstElementChild?.tagName === 'OL') {
          const numbered = li.firstElementChild, steps = [...numbered.children];
          list.append(...steps); numbered.remove();
          steps.at(-1).append(...li.childNodes);
        } else list.append(li);
      }); section.append(list);
    }
    const details = document.createElement('details'); details.append(textElement('summary', '來源與完整分析'));
    details.append(textElement('p', 'commit ' + answer.commit.slice(0, 12), 'version'));
    for (const claim of (plan ? points : points.slice(3))) { const block = document.createElement('div'); markdown(block, claim.text); details.append(block); }
    const evidence = uniqueEvidence([...(answer.evidence || []), ...claims.flatMap(claim => claim.evidence || []), ...(answer.candidates || []).flatMap(item => item.evidence || [])]);
    evidence.forEach(item => details.append(evidenceButton(item, answer.commit))); container.append(details);
  }
  return { evidenceButton, renderAnswer };
}
