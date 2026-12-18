import { renderImpact } from './flow-graph.js';
import { impactKinds } from './graph-data.js';
import { textElement, actionButton } from './dom.js';
export function formatElapsed(milliseconds, format = 'seconds') {
  const seconds = Math.floor(milliseconds / 1000);
  if (format === 'clock') {
    const pad = value => String(value).padStart(2, '0');
    return '已用 ' + pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
  }
  return '已用 ' + seconds + ' 秒';
}

export function renderSendLimit(container, answer) {
  if (answer?.sent?.limit_reached) {
    container.prepend(textElement('p', '已達本次送出上限，回答只依已取得的證據。', 'coverage-warning'));
  }
}

export function renderWarnings(container, answer, feature) {
  renderSendLimit(container, answer);
  if (answer?.evidence_excluded || feature?.evidence_excluded) {
    container.prepend(textElement('p', '依據已被排除，此內容不再作為證據。', 'coverage-warning'));
  }
}

export function renderRisks(container, answer, claims, sectionClass, heading = 'h3') {
  const unresolved = claims.filter(claim => claim.status === 'Unresolved').map(claim => claim.text);
  const risks = new Set([...(answer?.risks || []), ...unresolved]);
  if (!risks.size) return;
  const section = sectionClass ? textElement('section', '', sectionClass) : container;
  const list = document.createElement('ul');
  for (const risk of risks) list.append(textElement('li', risk));
  section.append(textElement(heading, '限制與待確認'), list);
  if (sectionClass) container.append(section);
}

function inlineText(parent, text) {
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
export function readingClaims(answer) {
  const grouped = new Map();
  for (const claim of answer?.reading?.claims || answer?.claims || []) {
    const key = JSON.stringify([claim.text.trim(), claim.status, claim.kind, claim.label, Boolean(claim.flow)]);
    const prior = grouped.get(key);
    if (prior) prior.evidence = uniqueEvidence([...prior.evidence, ...(claim.evidence || [])]);
    else grouped.set(key, { ...claim, evidence: [...(claim.evidence || [])] });
  }
  return [...grouped.values()];
}
export function flowText(text) { return text.replace(/^流程／/, '').replace(/^\s*[0-9０-９]+(?:[.．](?![0-9０-９])|[、)）])\s*/, ''); }
export function summaryStatements(summary = '') {
  return new Set([summary.trim(), ...summary.split(/\n|(?<=[。！？])\s*/u).map(line => line.trim())]);
}
export function claimLabel(claim) {
  const kinds = { code: '程式依據', mixed: '程式與文件依據', document: '文件依據', inferred: '推論', unresolved: '待確認' };
  return kinds[claim.kind] || (claim.status === 'Unresolved' ? '待確認' : claim.status === 'Inferred' ? '推論' :
    /文件|設定/.test(claim.label || '') ? '文件依據' : /程式|靜態/.test(claim.label || '') ? '程式依據' :
      /修改建議/.test(claim.label || '') ? '修改建議' : '依據類型待確認');
}

function answerList(parent, title, items, ordered = false) {
  if (!items?.length) return;
  const section = textElement('section', '', 'answer-section');
  parent.append(section);
  if (title) section.append(textElement('h3', title));
  const list = document.createElement(ordered ? 'ol' : 'ul');
  items.forEach(item => {
    const li = document.createElement('li'); markdown(li, item);
    if (ordered && li.firstElementChild?.tagName === 'OL') {
      const numbered = li.firstElementChild, steps = [...numbered.children];
      list.append(...steps); numbered.remove();
      steps.at(-1).append(...li.childNodes);
    } else list.append(li);
  });
  section.append(list);
}

// Only link literal paths backed by this answer's references, never arbitrary Markdown URLs.
function linkPaths(container, references, open) {
  const paths = new Map(references.filter(ref => ref.path).map(ref => [ref.path, ref]));
  if (!paths.size) return;
  const names = [...paths.keys()].sort((a, b) => b.length - a.length).map(path => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp('(?<![\\w./-])(' + names.join('|') + ')(?![\\w/-])', 'g');
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.closest('button,svg,pre,summary,.label,.version')) texts.push(node);
  }
  for (const node of texts) {
    const parts = node.data.split(pattern);
    if (parts.length > 1) node.replaceWith(...parts.map((part, i) =>
      i % 2 ? actionButton(part, () => open(paths.get(part)), 'answer-path') : part));
  }
}

export function sentList({ items, chars, limit_reached }, commit, limit, selectReference, prefix = '') {
  const sent = textElement('details', '', 'sent-list');
  const header = textElement('summary', prefix + '讀取 ' + items.length + ' 項 · ' + (chars?.toLocaleString('zh-TW') ?? '—') + ' 字元');
  if (limit && chars != null) {
    const usage = textElement('span', '', 'usage'), fill = textElement('i', '');
    usage.title = chars.toLocaleString('zh-TW') + ' / ' + limit.toLocaleString('zh-TW');
    fill.style.width = Math.min(100, 100 * chars / limit) + '%';
    usage.append(fill);
    header.append(usage);
  }
  if (limit_reached && selectReference) header.append(textElement('strong', '已達送出上限', 'flag'));
  sent.append(header);
  for (const item of items) {
    const range = item.start ? ':' + item.start + '–' + item.end : item.line ? ':' + item.line : '';
    const line = textElement('p', item.tool || item.kind);
    if (item.path) {
      const label = item.path + range;
      line.append(' · ', selectReference ? actionButton(label, () => selectReference(item, item.target || commit), 'link') : label);
    }
    if (item.target) line.append(' · ' + item.target);
    if (item.calls) line.append(' · ' + item.calls + ' 次');
    sent.append(line);
  }
  return sent;
}

export function createAnswerRenderer({ loadSource, readExcerpt, getAnswerMethods = () => [], getImpact, selectReference, getLimit }) {
  function evidenceButton(evidence, commit) {
    const button = actionButton(evidence.path + ':' + evidence.start + '–' + evidence.end, () => loadSource(evidence.path, evidence.start, evidence.end, commit), 'evidence-button');
    button.dataset.evidence = [commit, evidence.path, evidence.start, evidence.end].join(':');
    return button;
  }
  function renderClaim(claim, commit, includeText = true, citations = new Map()) {
    const block = textElement('section', '', 'answer-point');
    if (includeText) {
      const body = document.createElement('div');
      const section = !claim.flow && claim.text.match(/^(舉例|生效條件|拒絕條件|其他使用者|影響範圍|失敗情況|輸入驗證失敗|實際寫入失敗|判斷依據|程式已實作|文件約定)／([\s\S]+)$/);
      if (section) block.append(textElement('h4', section[1], 'claim-heading'));
      markdown(body, claim.flow ? flowText(claim.text) : section ? section[2] : claim.text); block.append(body);
    }
    const label = textElement('span', claimLabel(claim), 'claim-status');
    label.title = claim.label || '來源類型待重新驗證'; block.append(label);
    const sources = uniqueEvidence(claim.evidence || []);
    let sourceContainer = block;
    if (sources.length > 1) {
      sourceContainer = textElement('details', '', 'claim-sources');
      sourceContainer.append(textElement('summary', '查看依據（' + sources.length + '）')); block.append(sourceContainer);
    }
    for (const evidence of sources) {
      const key = [commit, evidence.path, evidence.start, evidence.end].join(':');
      const previous = citations.get(key);
      if (previous) {
        previous.texts.add(claim.text);
        sourceContainer.append(actionButton('查看前述引用', () => {
          for (let node = previous.details; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
          previous.details.scrollIntoView({ block: 'nearest' }); previous.details.querySelector('summary').focus();
        }, 'shared-citation'));
        continue;
      }
      const details = textElement('details', '', 'claim-evidence');
      details.dataset.evidence = key;
      const record = { details, texts: new Set([claim.text]) }; citations.set(key, record);
      details.append(textElement('summary', sources.length > 1 ? evidence.path + ':' + evidence.start + '–' + evidence.end : '查看依據'));
      let loaded = false, loading = false;
      details.addEventListener('toggle', async () => {
        if (!details.open || loaded || loading) return;
        loading = true;
        details.querySelector('.evidence-preview')?.remove();
        const content = textElement('div', '讀取固定版本的引用…', 'evidence-preview'); details.append(content);
        try {
          const source = await readExcerpt(evidence, commit);
          if (!details.isConnected) return;
          if (source.commit !== commit || source.path !== evidence.path || source.start !== evidence.start) throw new Error('來源版本或位置不符，請重新查證。');
          content.replaceChildren(textElement('p', '支持的結論（分析）：' + [...record.texts].join('；')), textElement('p', (claim.label || '來源類型待確認') + '；靜態來源不等於執行驗證。'), textElement('p', source.path + ' · commit ' + commit + ' · 第 ' + source.start + '–' + source.end + ' 行', 'version'));
          content.append(textElement('pre', source.text, 'evidence-excerpt'));
          if (source.end < evidence.end) content.append(textElement('p', '引用較長，先顯示前段；完整範圍請開啟來源。'));
          content.append(actionButton(selectReference ? '在詳情查看來源' : '開啟完整來源', () => loadSource(evidence.path, evidence.start, evidence.end, commit), 'evidence-button'));
          loaded = true;
        } catch (error) {
          if (error.name !== 'AbortError' && details.isConnected) content.replaceChildren(textElement('p', '引用讀取失敗，收合後可重試：' + error.message));
        } finally { loading = false; }
      });
      sourceContainer.append(details);
    }
    if (includeText && claim.text.startsWith('技術細節／')) {
      const details = textElement('details', '', 'technical-claim');
      const subject = claim.text.slice('技術細節／'.length).split(/[：:。；\n]/, 1)[0].trim();
      const label = subject.length > 42 ? subject.slice(0, 42) + '…' : subject;
      details.append(textElement('summary', '技術細節' + (label ? ' · ' + label : '')), block);
      return details;
    }
    return block;
  }
  function renderPlan(container, answer, citations, claims) {
    const flow = getImpact(answer);
    const open = item => {
      const node = item.anchor || item;
      selectReference(item.ref || node, answer.commit, node);
    };
    const heading = textElement('h3', '影響範圍', 'impact-heading');
    const legend = textElement('span', '', 'legend');
    for (const [kind, label] of Object.entries(impactKinds)) legend.append(textElement('span', label, kind));
    heading.append(legend);
    container.append(heading, renderImpact(flow, open));
    answerList(container, '', answer.impact);
    const cards = textElement('div', '', 'tiers');
    for (const kind of ['must', 'maybe', 'confirm']) {
      const positions = flow.positions.filter(({ item }) => item.kind === kind || kind === 'must' && item.kind === 'new');
      if (!positions.length) continue;
      const card = textElement('section', '', 'tier ' + kind);
      const title = textElement('h4', impactKinds[kind]);
      title.append(textElement('span', positions.length));
      card.append(title);
      for (const { item, path, symbol, reason, evidence, anchors } of positions) {
        const block = textElement('div', '', anchors ? 'position addition' : 'position');
        const link = actionButton('', () => open(item), 'position-link');
        link.append(textElement('code', path));
        if (!anchors && item.ref.start) link.append(':' + item.ref.start + '–' + item.ref.end);
        if (symbol) link.append(' · ', textElement('code', symbol));
        if (anchors) {
          link.append(textElement('span', '新增', 'newtag'));
          link.title = '查看接入位置 ' + (item.anchor?.path || '');
        }
        const description = textElement('div', '');
        markdown(description, reason);
        block.append(link, description, renderClaim({ text: reason, evidence: anchors || evidence,
          label: anchors ? '修改建議 · 接入或並列位置' : '修改建議 · 來源支持位置與原因' }, answer.commit, false, citations));
        card.append(block);
      }
      cards.append(card);
    }
    container.append(cards);
    const steps = textElement('div', '', 'plan-steps');
    answerList(steps, '做法與順序', answer.recommendations, true);
    const checks = textElement('div', '');
    answerList(checks, '驗證', answer.verification);
    const unresolved = claims.filter(claim => claim.status === 'Unresolved').map(claim => claim.text);
    answerList(checks, '風險', [...new Set([...(answer.risks || []), ...unresolved])]);
    if (checks.childElementCount) steps.append(checks);
    if (steps.childElementCount) container.append(steps);
  }

  function renderAnswer(answer, container, question = '') {
    renderWarnings(container, answer);
    const plan = getImpact && ['candidates', 'additions'].some(key => answer[key]?.length);
    const concise = !plan && /(?:三|3)[^。？！\n]{0,16}(?:步|點)/.test(question) && answer.recommendations?.length === 3;
    const citations = new Map();
    const summary = document.createElement('div'); summary.className = 'answer-summary'; markdown(summary, answer.summary); container.append(summary);
    const allClaims = readingClaims(answer);
    if (plan) renderPlan(container, answer, citations, allClaims);
    const summaryLines = summaryStatements(answer.summary);
    const inSummary = claim => summaryLines.has(claim.text.trim());
    const claims = allClaims.filter(claim => !inSummary(claim));
    const matched = allClaims.filter(inSummary);
    for (const claim of matched.filter(claim => claim.status === 'Inferred'))
      container.append(renderClaim(claim, answer.commit, false, citations));
    const points = claims.filter(claim => claim.status !== 'Unresolved');
    let flowList = null, claimGroup = null, groupHeading = null;
    for (const claim of (concise || plan ? [] : points)) {
      if (claim.flow) {
        claimGroup = null; groupHeading = null;
        if (!flowList) {
          const section = textElement('section', '', 'answer-flow');
          section.append(textElement('h3', '運作流程'));
          flowList = document.createElement('ol'); section.append(flowList); container.append(section);
        }
        const step = document.createElement('li'); step.append(renderClaim(claim, answer.commit, true, citations));
        flowList.append(step);
      } else {
        const point = renderClaim(claim, answer.commit, true, citations);
        const heading = point.querySelector(':scope > .claim-heading');
        if (heading) {
          if (groupHeading !== heading.textContent) {
            groupHeading = heading.textContent;
            claimGroup = textElement('section', '', 'answer-claim-group');
            claimGroup.append(heading); container.append(claimGroup);
          } else heading.remove();
          claimGroup.append(point);
        } else {
          claimGroup = null; groupHeading = null;
          container.append(point);
        }
      }
    }
    const scope = document.createDocumentFragment();
    for (const gap of answer.reading?.gaps || []) scope.append(textElement('p', gap, 'coverage-warning'));
    if (answer.reading?.next_step) scope.append(textElement('p', answer.reading.next_step));
    if (!plan) {
      const methods = getAnswerMethods(answer);
      if (methods.length) {
        const links = textElement('div', '', 'answer-methods');
        for (const node of methods) links.append(actionButton('查看 ' + node.name + ' · ' + node.path + ':' + node.line, () => selectReference(node, answer.commit, node), 'folder-button'));
        container.append(links);
      }
      const orderTitle = /修改|新增|刪除|變更|實作/.test(question) ? '實作順序' : /接手|閱讀|開始看|開始了解|先看|入門/.test(question) ? '閱讀順序' : '建議順序';
      if (!concise) answerList(container, '影響範圍', answer.impact);
      answerList(container, concise ? '三個步驟' : orderTitle, answer.recommendations, true);
      if (!concise) answerList(container, '驗證方式', answer.verification);
      renderRisks(container, answer, allClaims, 'answer-risks');
    }
    const details = document.createElement('details'); details.append(textElement('summary', '來源與完整分析'));
    details.append(textElement('p', 'commit ' + answer.commit.slice(0, 12), 'version'));
    for (const claim of matched.filter(claim => claim.status !== 'Inferred')) details.append(renderClaim(claim, answer.commit, false, citations));
    for (const claim of claims.filter(c => c.status === 'Unresolved' && c.evidence?.length))
      details.append(renderClaim(claim, answer.commit, true, citations));
    for (const claim of (concise || plan ? points : [])) details.append(renderClaim(claim, answer.commit, true, citations));
    if (concise) {
      for (const item of [...(answer.impact || []), ...(answer.verification || [])]) details.append(textElement('p', item));
    }
    details.append(scope);
    if (!allClaims.some(c => c.evidence?.length) && answer.evidence?.length) container.append(textElement('p', '此答案尚未逐項配對結論與來源；保留原文與完整來源清單。'));
    const evidence = uniqueEvidence([...(answer.evidence || []), ...claims.flatMap(claim => claim.evidence || []), ...(answer.candidates || []).flatMap(item => item.evidence || [])]);
    evidence.filter(item => !citations.has([answer.commit, item.path, item.start, item.end].join(':')))
      .forEach(item => details.append(evidenceButton(item, answer.commit))); container.append(details);
    if (selectReference) {
      const references = [...allClaims.flatMap(claim => claim.evidence), ...evidence, ...(answer.additions || []).flatMap(item => item.anchors || [])];
      linkPaths(container, references, ref => selectReference(ref, answer.commit));
    }
    if (answer.sent) container.append(sentList(answer.sent, answer.commit, getLimit?.(), selectReference));
  }
  return { evidenceButton, renderAnswer, renderClaim };
}
