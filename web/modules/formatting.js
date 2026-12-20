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

export function renderWarnings(container, answer, feature) {
  if (answer?.evidence_excluded || feature?.evidence_excluded) {
    container.prepend(textElement('p', '依據已被排除，此內容不再作為證據。', 'coverage-warning'));
  }
}

function renderRisks(container, answer, claims, sectionClass, heading = 'h3') {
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
function uniqueEvidence(items) { return [...new Map(items.map(item => [[item.path, item.start, item.end].join(':'), item])).values()]; }
function readingClaims(answer) {
  const grouped = new Map();
  const annotated = answer?.reading?.claims || [];
  const covered = new Set(annotated.map(claim => JSON.stringify([claim.text, claim.status])));
  const remaining = (answer?.claims || []).filter(claim => !covered.has(JSON.stringify([claim.text, claim.status])));
  for (const claim of [...annotated, ...remaining]) {
    const key = JSON.stringify([claim.text.trim(), claim.status, claim.kind, claim.label, Boolean(claim.flow)]);
    const prior = grouped.get(key);
    if (prior) prior.evidence = uniqueEvidence([...prior.evidence, ...(claim.evidence || [])]);
    else grouped.set(key, { ...claim, evidence: [...(claim.evidence || [])] });
  }
  return [...grouped.values()];
}
function flowText(text) { return text.replace(/^流程／/, '').replace(/^\s*[0-9０-９]+(?:[.．](?![0-9０-９])|[、)）])\s*/, ''); }
function summaryStatements(summary = '') {
  return new Set([summary.trim(), ...summary.split(/\n|(?<=[。！？])\s*/u).map(line => line.trim())]);
}
function claimLabel(claim) {
  const kinds = { code: '程式依據', mixed: '程式與文件依據', document: '文件依據', inferred: '推論', unresolved: '待確認' };
  return kinds[claim.kind] || (claim.status === 'Unresolved' ? '待確認' : claim.status === 'Inferred' ? '推論' :
    /文件|設定/.test(claim.label || '') ? '文件依據' : /程式|靜態/.test(claim.label || '') ? '程式依據' :
      /修改建議/.test(claim.label || '') ? '修改建議' : '依據類型待確認');
}

function foldAfterThree(container, items, wrapper) {
  if (items.length <= 3) return;
  const more = textElement('details', '', 'more');
  more.append(textElement('summary', '還有 ' + (items.length - 3) + ' 項'));
  if (wrapper) {
    more.append(wrapper);
    if (wrapper.tagName === 'OL') wrapper.start = 4;
  }
  (wrapper || more).append(...items.slice(3));
  container.append(more);
}

function answerList(parent, title, items, ordered = false, fold = false) {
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
  if (fold) foldAfterThree(section, [...list.children], list.cloneNode());
}

// Only link literal paths backed by this answer's references, never arbitrary Markdown URLs.
function linkReferences(container, references, methods, open) {
  const paths = new Map();
  for (const [name, node] of methods) paths.set(name, { ref: node, node });
  for (const ref of references) if (ref.path) paths.set(ref.path, { ref });
  if (!paths.size) return;
  const names = [...paths.keys()].sort((a, b) => b.length - a.length).map(path => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp('(?<![\\w$/-])(' + names.join('|') + ')(?![\\w$/-])', 'g');
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.closest('button,svg,pre,summary,.label,.version,.unread,.sent-list > p')) texts.push(node);
  }
  for (const node of texts) {
    const parts = node.data.split(pattern);
    if (parts.length > 1) node.replaceWith(...parts.map((part, i) =>
      i % 2 ? actionButton(part, () => open(paths.get(part)), paths.get(part).node ? 'answer-path symbol-link' : 'answer-path') : part));
  }
}

export function sentSummary({ items = [], chars, rounds = 1 }) {
  const count = '讀取 ' + items.length + ' 項 · ' + (chars?.toLocaleString('zh-TW') ?? '—') + ' 字元';
  return rounds >= 2 ? count + ' · 共 ' + rounds + ' 輪' : count;
}

export function tokenUsage(tokens) {
  if (!tokens) return '';
  const { input, cached_input, output } = tokens;
  return '用量：輸入 ' + input.toLocaleString('zh-TW') + '（快取 ' + cached_input.toLocaleString('zh-TW') +
    '）· 輸出 ' + output.toLocaleString('zh-TW') + ' tokens';
}

function sentList(receipt, commit, limit, selectReference, prefix = '') {
  const { items = [], chars, rounds = 1 } = receipt;
  const sent = textElement('details', '', 'sent-list');
  const header = textElement('summary', prefix + sentSummary(receipt));
  if (limit && chars != null) {
    limit *= rounds;
    const usage = textElement('span', '', 'usage'), fill = textElement('i', '');
    usage.title = chars.toLocaleString('zh-TW') + ' / ' + limit.toLocaleString('zh-TW');
    fill.style.width = Math.min(100, 100 * chars / limit) + '%';
    usage.append(fill);
    header.append(usage);
  }
  sent.append(header);
  for (const item of items) {
    const range = item.start ? ':' + item.start + '–' + item.end : item.line ? ':' + item.line : '';
    const line = textElement('p', item.tool || item.kind);
    if (item.path) {
      const label = item.path + range;
      line.append(' · ', selectReference ? actionButton(label, () => selectReference(item, item.target || commit), 'link') : label);
    }
    if (item.target) line.append(' · ', commitLabel(item.target));
    if (item.calls) line.append(' · ' + item.calls + ' 次');
    sent.append(line);
  }
  return sent;
}

function commitLabel(value) {
  const label = textElement('code', value.slice(0, 7));
  label.title = value;
  return label;
}

export function canReadMore(sent, rounds = 2) {
  return Boolean(sent?.incomplete_round || sent?.limit_reached && (sent.rounds || 1) >= rounds);
}

export function mapCoverage(layers, entries = {}) {
  const sides = ['後端', '前端'].filter(side => layers.sides.includes(side) || entries[side]?.length);
  return sides.map(side => {
    const count = [...layers.rows.values()].filter(row => row.sides.has(side)).length;
    return { side, count, missing: !count && Boolean(entries[side]?.length) };
  });
}

export function progressLabel(progress) {
  if (progress.round > 1 && progress.stage === 'model') return '第 ' + progress.round + ' 輪 · 補讀未讀部分';
  return { model: '讀取來源', validation: '驗證引用', repair: '修正一次' }[progress.stage];
}

export function mapProgressMessage(progress) {
  const sides = Object.entries(progress.sides).map(([side, counts]) => side + ' 已讀 ' + counts.read + '／' + counts.total + ' 檔');
  const last = progress.latest;
  const location = last && last.path + (last.start ? ':' + last.start : '');
  return [progressLabel(progress), ...sides, location].filter(Boolean).join(' · ');
}

export function continueButton(label, limit, onContinue) {
  const next = actionButton(label, onContinue, 'btn send continue-reading');
  if (limit) next.title = '最多再送 ' + limit.toLocaleString('zh-TW') + ' 字元';
  return next;
}

export function disclosure(answer, limit, open, map = false, onContinue) {
  const row = textElement('div', '', 'disclosure');
  const list = sentList(answer.sent || {}, answer.commit, limit, open, map ? '功能地圖 · ' : '依據與送出：');
  if (!answer.sent && map) {
    row.append(textElement('span', '上次建立沒有送出紀錄'));
    return { row };
  }
  if (!answer.sent) list.firstChild.textContent = '依據與送出';
  if (map && answer.sent?.tokens) list.append(textElement('div', tokenUsage(answer.sent.tokens), 'version'));
  row.append(list);
  if (answer.sent?.limit_reached) {
    const unread = answer.unread || [];
    const note = textElement('div', '', 'unread');
    note.hidden = true;
    const button = actionButton('讀到上限' + (unread.length ? ' · 還有 ' + unread.length + ' 處未讀' : '') + ' ⓘ', () => {
      note.hidden = !note.hidden;
      button.setAttribute('aria-expanded', !note.hidden);
    }, 'limit-info');
    button.setAttribute('aria-expanded', 'false');
    const subject = map ? '地圖' : '回答';
    note.append(textElement('p', '這次' + (map ? '建立' : '回答') + '用完送出額度，' +
      (unread.length ? '以下檔案還沒讀到，' + subject + '可能缺少這部分' : subject + '只涵蓋已讀取的來源。')));
    for (const { path, reason } of unread) {
      const line = textElement('p', '');
      line.append(actionButton(path, () => open({ path, start: 1, end: 1 }, answer.commit), 'link'), ' · ' + reason);
      note.append(line);
    }
    row.append(button);
    row.append(note);
  }
  const incomplete = answer.sent?.incomplete_round;
  if (incomplete) row.append(textElement('span', '第 ' + incomplete + ' 輪未完成，可重試', 'flag'));
  if (onContinue) row.append(continueButton(incomplete ? '重試' : '再讀一輪', limit, onContinue));
  return { row, list };
}

export function createAnswerRenderer({ loadSource, readExcerpt, getAnswerMethods = () => [], getImpact, selectReference, getLimit }) {
  function evidenceButton(evidence, commit) {
    const button = actionButton(evidence.path + ':' + evidence.start + '–' + evidence.end, () => loadSource(evidence.path, evidence.start, evidence.end, commit), 'evidence-button');
    button.dataset.evidence = [commit, evidence.path, evidence.start, evidence.end].join(':');
    return button;
  }
  function renderClaim(claim, commit, includeText = true, citations = new Map(), numbered = false, sharedStatus = false) {
    const sources = uniqueEvidence(claim.evidence || []);
    const block = textElement('section', '', 'answer-point');
    if (includeText) {
      const body = document.createElement('div');
      const section = !claim.flow && claim.text.match(/^(舉例|生效條件|拒絕條件|其他使用者|影響範圍|失敗情況|輸入驗證失敗|實際寫入失敗|判斷依據|程式已實作|文件約定)／([\s\S]+)$/);
      if (numbered) {
        // Models often put a short title on the first line; the list already numbers it.
        const split = claim.text.match(/^([^／：。\n]{1,36})[／：]([\s\S]+)$/)
          || !claim.flow && claim.text.match(/^([^。\n]{1,40})\n+([\s\S]+)$/);
        const title = split?.[1].replace(/\*\*|^#+\s*/g, '').replace(/^(\p{Extended_Pictographic}\uFE0F?\s*)?\d+[.、．]\s*/u, '$1').trim();
        const heading = title || (claim.flow ? '流程' : '重點');
        block.append(textElement('h4', heading, 'claim-heading'));
        markdown(body, claim.flow ? flowText(claim.text) : split?.[2] || claim.text);
        block.append(body);
      } else {
        if (section) block.append(textElement('h4', section[1], 'claim-heading'));
        markdown(body, claim.flow ? flowText(claim.text) : section ? section[2] : claim.text); block.append(body);
      }
    }
    const status = claim.status === 'Inferred' ? '推論' : '已確認';
    const badge = (sharedStatus ? '' : status + ' · ') + '依據 ' + sources.length;
    if (!numbered || !sources.length) {
      const label = textElement('span', numbered ? badge : claimLabel(claim), 'claim-status');
      label.title = claim.label || '來源類型待重新驗證';
      block.append(label);
    }
    let sourceContainer = block;
    if (sources.length > 1) {
      sourceContainer = textElement('details', '', 'claim-sources');
      sourceContainer.append(textElement('summary', numbered ? badge : '查看依據（' + sources.length + '）', numbered ? 'claim-status' : '')); block.append(sourceContainer);
    }
    for (const evidence of sources) {
      const key = [commit, evidence.path, evidence.start, evidence.end].join(':');
      const previous = citations.get(key);
      if (previous && !numbered) {
        previous.texts.add(claim.text);
        sourceContainer.append(actionButton('查看前述引用', () => {
          for (let node = previous.details; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
          previous.details.scrollIntoView({ block: 'nearest' }); previous.details.querySelector('summary').focus();
        }, 'shared-citation'));
        continue;
      }
      const details = textElement('details', '', 'claim-evidence');
      details.dataset.evidence = key;
      const record = previous || { details, texts: new Set() };
      record.texts.add(claim.text);
      citations.set(key, record);
      const single = numbered && sources.length === 1;
      const range = evidence.path + ':' + evidence.start + '–' + evidence.end;
      details.append(textElement('summary', single ? badge : sources.length > 1 ? range : '查看依據', single ? 'claim-status' : ''));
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
          content.replaceChildren(textElement('p', '支持的結論（分析）：' + [...record.texts].join('；')), textElement('p', (claim.label || '來源類型待確認') + '；靜態來源不等於執行驗證。'), textElement('p', source.path + ' · commit ' + commit.slice(0, 7) + ' · 第 ' + source.start + '–' + source.end + ' 行', 'version'));
          content.querySelector('.version').title = commit;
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
    if (numbered) {
      block.classList.add('numbered');
      block.querySelector('.claim-status').title = claim.label || claimLabel(claim);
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
      const title = textElement('h4', kind === 'must' ? '必須修改＋新增' : impactKinds[kind]);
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
      foldAfterThree(card, [...card.querySelectorAll(':scope > .position')]);
      cards.append(card);
    }
    container.append(cards);
    const steps = textElement('div', '', 'plan-steps');
    answerList(steps, '做法', answer.recommendations, true, true);
    const unresolved = claims.filter(claim => claim.status === 'Unresolved').map(claim => claim.text);
    answerList(steps, '先決定', [...new Set([...(answer.risks || []), ...unresolved])], false, true);
    if (steps.childElementCount) container.append(steps);
  }

  function renderPoints(container, points, commit, citations, sharedStatus) {
    if (!points.length) return;
    if (getImpact) {
      const section = textElement('section', '', 'answer-flow');
      const list = document.createElement('ol');
      for (const claim of points) {
        const step = document.createElement('li');
        step.append(renderClaim(claim, commit, true, citations, true, sharedStatus));
        list.append(step);
      }
      section.append(list);
      container.append(section);
      return;
    }
    // Node explanations retain their semantic headings and separate flow numbering.
    let flowList = null, claimGroup = null, groupHeading = null;
    for (const claim of points) {
      if (claim.flow) {
        claimGroup = null; groupHeading = null;
        if (!flowList) {
          const section = textElement('section', '', 'answer-flow');
          section.append(textElement('h3', '運作流程'));
          flowList = document.createElement('ol'); section.append(flowList); container.append(section);
        }
        const step = document.createElement('li'); step.append(renderClaim(claim, commit, true, citations));
        flowList.append(step);
      } else {
        const point = renderClaim(claim, commit, true, citations);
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
  }

  function renderAnswer(answer, container, question = '', metadata, onContinue) {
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
    const sharedStatus = getImpact && !concise && !plan && points.length && points.every(c => c.status === points[0].status);
    if (!concise && !plan) renderPoints(container, points, answer.commit, citations, sharedStatus);
    if (!plan) {
      const more = textElement('details', '', 'guidance');
      more.append(textElement('summary', '建議順序、驗證方式與限制'));
      const target = getImpact ? more : container;
      if (!concise) answerList(container, '影響範圍', answer.impact);
      answerList(concise ? container : target, concise ? '三個步驟' : '建議順序', answer.recommendations, true);
      answerList(target, '驗證方式', answer.verification);
      renderRisks(target, answer, allClaims, 'answer-risks');
      if (more.childElementCount > 1) container.append(more);
    }
    const open = selectReference || ((ref, commit) => loadSource(ref.path, ref.start, ref.end, commit));
    const { row, list: details } = disclosure(answer, getLimit?.(), open, false, onContinue);
    if (sharedStatus) details.firstChild.after(textElement('div', points[0].status === 'Inferred' ? '所有重點皆為推論' : '所有重點均已確認', 'points-status'));
    for (const claim of matched.filter(claim => claim.status !== 'Inferred')) details.append(renderClaim(claim, answer.commit, false, citations));
    for (const claim of claims.filter(c => c.status === 'Unresolved' && c.evidence?.length))
      details.append(renderClaim(claim, answer.commit, true, citations));
    for (const claim of (concise || plan ? points : [])) details.append(renderClaim(claim, answer.commit, true, citations));
    if (concise) answerList(details, '影響範圍', answer.impact);
    if (plan) answerList(details, '驗證方式', answer.verification);
    if (!allClaims.some(c => c.evidence?.length) && answer.evidence?.length) container.append(textElement('p', '此答案尚未逐項配對結論與來源；保留原文與完整來源清單。'));
    const evidence = uniqueEvidence([...(answer.evidence || []), ...claims.flatMap(claim => claim.evidence || []), ...(answer.candidates || []).flatMap(item => item.evidence || [])]);
    evidence.filter(item => !citations.has([answer.commit, item.path, item.start, item.end].join(':')))
      .forEach(item => details.append(evidenceButton(item, answer.commit)));
    const version = textElement('div', 'commit ', 'version');
    version.append(commitLabel(answer.commit));
    if (answer.sent?.tokens) version.append(' · ', tokenUsage(answer.sent.tokens));
    details.append(version);
    if (metadata) details.append(metadata);
    container.append(row);
    if (selectReference) {
      const references = [...allClaims.flatMap(claim => claim.evidence), ...evidence, ...(answer.additions || []).flatMap(item => item.anchors || [])];
      linkReferences(container, references, getAnswerMethods(answer), ({ ref, node }) => selectReference(ref, answer.commit, node));
    }
  }
  return { evidenceButton, renderAnswer, renderClaim };
}
