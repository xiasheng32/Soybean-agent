import { el, icon } from '../shared/ui.js';

function webURL(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Ignore malformed and relative URLs.
  }
}

export function rememberSources(view, items) {
  for (const { id, source, title } of items) {
    if (!Number.isSafeInteger(id) || id < 1 || view.sources.has(id)) continue;
    const url = webURL(source);
    if (url) view.sources.set(id, { id, url, title });
  }
}

function citationLink({ id, url, title }) {
  const link = el('a', 'citation');
  const host = url.hostname.replace(/^www\./, '');
  link.append(el('bdi', '', host));
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = title && title !== host ? title + ' · ' + url.hostname : url.hostname;
  link.setAttribute('aria-label', '来源' + (id ? ' ' + id : '') + '，' + link.title + '，在新标签页打开');
  return link;
}

function linkNumbers(div, sources) {
  if (!sources.size) return;
  // Operate only on prose, after Markdown and math rendering.
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (/[【\[]/.test(node.data) && !node.parentElement.closest('a, code, pre, math, .katex')) {
      nodes.push(node);
    }
  }
  const pattern = /【\s*(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)\s*】|\[\s*(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)\s*\](?!\()/g;
  for (const node of nodes) {
    const fragment = document.createDocumentFragment();
    let start = 0;
    for (const match of node.data.matchAll(pattern)) {
      if (match[2] && /[\w$]/.test(node.data[match.index - 1] || '')) continue;
      const ids = new Set((match[1] || match[2]).split(/[,，、]/).map(Number));
      const known = [...ids].map(id => sources.get(id)).filter(Boolean);
      if (!known.length) continue;
      fragment.append(node.data.slice(start, match.index));
      for (const source of known) fragment.append(citationLink(source));
      start = match.index + match[0].length;
    }
    if (start) {
      fragment.append(node.data.slice(start));
      node.replaceWith(fragment);
    }
  }
}

// A titled reference gets a badge at the end of its line unless explicitly cited there.
function addMissingBadges(div, titles) {
  const links = new Map(), cited = new Set();
  let block;
  function flush(before) {
    for (const [href, source] of links) {
      if (!cited.has(href)) block.insertBefore(citationLink(source), before || block.querySelector(':scope > :is(ul,ol)'));
    }
    links.clear();
    cited.clear();
  }
  for (const node of div.querySelectorAll('a, br')) {
    const parent = node.closest('p, li, h1, h2, h3, h4, h5, h6') || div;
    if (block !== parent) flush();
    block = parent;
    if (node.tagName === 'BR') flush(node.parentNode === block ? node : null);
    else if (titles.has(node)) links.set(node.href, titles.get(node));
    else if (node.classList.contains('citation')) cited.add(node.href);
  }
  flush();
}

export function linkCitations(div, sources) {
  const pages = new Map([...sources.values()].map(item => [item.url.href, item]));
  const titles = new Map();
  for (const link of div.querySelectorAll('a')) {
    if (link.classList.contains('picture-source')) continue;
    const label = link.textContent.trim();
    const href = link.getAttribute('href');
    const ref = href.match(/^#source-(\d+)$/i);
    const number = label.match(/^(?:【(\d{1,2})】|\[(\d{1,2})\]|(\d{1,2}))$/);
    // Resolve source IDs against this reply's actual tool results, even if the model supplied a URL.
    const id = number ? Number(number[1] || number[2] || number[3]) : Number(ref?.[1]);
    const source = sources.get(id);
    if (!source && (ref || (number && sources.size))) {
      link.replaceWith(...link.childNodes);
      continue;
    }
    const url = source?.url || webURL(href);
    if (!url) {
      if (!href.startsWith('#') && !href.startsWith('mailto:')) link.replaceWith(...link.childNodes);
      continue;
    }
    const page = source || pages.get(url.href);
    const bare = /^(?:https?:\/\/|来源$|原文$|source$)/i.test(label);
    const item = page || { url, title: bare ? '' : label };
    if (number || bare) {
      link.replaceWith(citationLink(item));
    } else {
      link.href = url.href;
      if (page || !sources.size) titles.set(link, item);
    }
  }
  linkNumbers(div, sources);
  if (titles.size) addMissingBadges(div, titles);
  // 相邻标记可能横跨 Markdown 链接和纯文本。按网址去重，保留每个不同页面。
  let group = new Map();
  function fold() {
    const [first, ...rest] = group.values();
    group.clear();
    if (!rest.length || (rest.length === 1 && first.hostname !== rest[0].hostname)) return;
    const toggle = el('button', 'citation-more');
    toggle.type = 'button';
    function reveal(open) {
      for (const link of rest) link.hidden = !open;
      toggle.textContent = open ? '收起' : '+' + rest.length;
      toggle.setAttribute('aria-label', open ? '收起来源' : '查看另外 ' + rest.length + ' 个来源');
      toggle.setAttribute('aria-expanded', String(open));
    }
    reveal(false);
    toggle.onclick = () => reveal(rest[0].hidden);
    rest.at(-1).after(toggle);
  }
  for (const badge of div.querySelectorAll('a.citation')) {
    let prev = badge.previousSibling;
    while (prev?.nodeType === Node.TEXT_NODE && !prev.data.trim()) prev = prev.previousSibling;
    if (!prev?.classList?.contains('citation')) fold();
    if (group.has(badge.href)) badge.remove();
    else group.set(badge.href, badge);
  }
  fold();
}

export function showSourceFallback(view, resize) {
  // 未标注到具体结论的检索结果放在文末，默认只占一行。
  if (!view.node.isConnected || view.node.querySelector('.citation, :scope > .source-list')) return;
  const unique = new Map([...view.sources.values()].map(page => [page.url.href, page]));
  if (!unique.size) return;
  const details = el('details', 'source-list');
  const summary = el('summary', '', '检索来源');
  summary.append(el('span', '', String(unique.size)), icon('chevron'));
  const list = el('div', 'source-pages');
  for (const page of unique.values()) {
    const host = page.url.hostname.replace(/^www\./, '');
    const link = citationLink(page);
    link.className = 'source-page';
    link.replaceChildren(el('span', 'source-number', String(page.id)), el('bdi', '', page.title || host));
    if (page.title && page.title !== host) link.append(el('small', '', host));
    link.append(icon('arrow'));
    list.append(link);
  }
  details.append(summary, list);
  view.node.append(details);
  resize();
}
