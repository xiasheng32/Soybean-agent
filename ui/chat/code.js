import { el, icon, toast } from '../shared/ui.js';

const aliases = new Map([
  ['python3', 'python'], ['py3', 'python'], ['node', 'javascript'], ['nodejs', 'javascript'],
  ['shell', 'bash'], ['shellscript', 'bash'], ['objective-c', 'objectivec'],
]);
const labels = new Map([
  ['jsx', 'JSX'], ['tsx', 'TSX'], ['shell', 'Shell'], ['zsh', 'Zsh'], ['php', 'PHP'],
  ['text', '纯文本'], ['txt', '纯文本'], ['plaintext', '纯文本'],
]);
const languageId = tag => aliases.get(tag) || tag;
function languageName(tag) {
  const id = tag.toLowerCase();
  const name = window.hljs?.getLanguage(languageId(id))?.name;
  // The same grammar handles HTML and XML, and likewise TOML and INI.
  return labels.get(id) || (name?.includes(',') ? id.toUpperCase() : name) || tag || '代码';
}

export function setupCodeBlocks(md, conversation, getImportSkill) {
  const fence = md.renderer.rules.fence, indented = md.renderer.rules.code_block;
  const codeIcon = icon('code').outerHTML, copyIcon = icon('copy').outerHTML;
  function block(markup, tag = '') {
    const skill = /^(skill|skill[.]md)$/i.test(tag);
    const label = skill ? 'SKILL.md' : md.utils.escapeHtml(languageName(tag));
    const actions = skill ? '<span class="skill-actions">' +
      (getImportSkill() ? '<button class="import-generated" type="button" title="核对内容后导入本机">导入技能</button>' : '') +
      '<button class="icon download-skill" type="button" title="下载 SKILL.md" aria-label="下载 SKILL.md">' +
      icon('download').outerHTML + '</button></span>' : '';
    return (
      '<div class="code-block"><div class="code-header">' + codeIcon +
      '<span class="code-language">' + label + '</span>' + actions +
      '<button type="button" class="code-copy" title="复制代码" aria-label="复制代码" aria-live="polite">' +
      copyIcon + '</button></div>' + markup + '</div>\n'
    );
  }
  md.renderer.rules.fence = (tokens, i, options, env, self) => {
    const tag = md.utils.unescapeAll(tokens[i].info).trim().split(/\s+/)[0].slice(0, 40);
    return block(fence(tokens, i, options, env, self), tag);
  };
  md.renderer.rules.code_block = (...args) => block(indented(...args));
  conversation.addEventListener('click', event => {
    const button = event.target.closest('.code-copy');
    if (button) copyCode(button);
    const action = event.target.closest('.reply-done .skill-actions button');
    if (!action) return;
    const source = action.closest('.code-block').querySelector('pre > code').textContent;
    if (action.classList.contains('download-skill')) {
      const link = el('a');
      link.href = URL.createObjectURL(new Blob([source], {type: 'text/markdown;charset=utf-8'}));
      link.download = 'SKILL.md';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } else {
      action.disabled = true;
      getImportSkill()(source).then(skill => {
        action.textContent = '已导入';
        toast('已导入「' + skill.title + '」，可在「插件系统 → 技能」中使用。');
      }).catch(error => {
        action.disabled = false;
        toast(error.message);
      });
    }
  });
}

// Highlight.js leaves many identifiers and operators as plain text in these grammars.
// Only decorate unstyled text nodes, preserving strings, comments and the exact copy text.
const identifierLanguages = new Set([
  'Go', 'Python', 'JavaScript', 'TypeScript', 'Java', 'Kotlin', 'Swift', 'Rust',
  'C', 'C++', 'C#', 'Objective-C', 'php', 'Ruby', 'Lua', 'R', 'SQL',
]);
function accentIdentifiers(code) {
  for (const group of [code, ...code.querySelectorAll('.hljs-params, .hljs-function, .hljs-subst')]) {
    for (const node of [...group.childNodes]) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const parts = node.data.split(/([\p{L}_$][\p{L}\p{M}\p{N}_$]*|[-+=!*\/%<>:&|^~?]+)/gu);
      if (parts.length === 1) continue;
      node.replaceWith(...parts.map((part, i) => {
        if (i % 2 === 0) return part;
        return el('span', /^[\p{L}_$]/u.test(part) ? 'hljs-variable' : 'hljs-operator', part);
      }));
    }
  }
}

const pending = new WeakMap();
const maxExtraHighlight = 12000;
const autoLanguages = ['python', 'javascript', 'go', 'java', 'cpp', 'rust', 'sql', 'xml', 'json', 'bash'];
function highlight(code, language) {
  try {
    const source = code.textContent;
    let result;
    if (language) {
      result = window.hljs.highlight(source, { language, ignoreIllegals: true });
    } else {
      result = window.hljs.highlightAuto(source, autoLanguages);
      if (!result.language || result.relevance < 3 || result.relevance <= result.secondBest?.relevance) return;
      language = result.language;
      code.closest('.code-block').querySelector('.code-language').textContent = languageName(language);
    }
    code.innerHTML = result.value;
    code.classList.add('hljs');
    if (source.length <= maxExtraHighlight && identifierLanguages.has(window.hljs.getLanguage(language).name)) {
      accentIdentifiers(code);
    }
  } catch (_) {
    // Leave the original escaped code readable if a grammar cannot handle it.
  }
}

export function highlightCode(div) {
  if (!window.hljs) return;
  clearTimeout(pending.get(div));
  const deferred = [];
  for (const code of div.querySelectorAll('.code-block pre > code')) {
    const tag = [...code.classList].find(name => name.startsWith('language-'))?.slice(9).toLowerCase();
    const language = languageId(tag);
    const size = code.textContent.length;
    if (language && !window.hljs.getLanguage(language)) continue;
    // Highlight small tagged blocks as the reply streams. Defer costly work until a pause.
    if (language && size <= 4096) highlight(code, language);
    else if (language || size <= maxExtraHighlight) deferred.push([code, language]);
  }
  if (deferred.length) pending.set(div, setTimeout(() => {
    pending.delete(div);
    if (div.isConnected) for (const [code, language] of deferred) highlight(code, language);
  }, 150));
}

export async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch (_) {
      // Try the browser's selection-based copy when clipboard access is denied.
    }
  }
  const previous = document.activeElement, field = el('textarea');
  field.value = value;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, field.value.length);
    if (!document.execCommand('copy')) throw Error('无法复制，请手动选择后复制。');
  } finally {
    field.remove();
    previous?.focus?.({ preventScroll: true });
  }
}

const copyTimers = new WeakMap();
function copyState(button, copied) {
  button.replaceChildren(icon(copied ? 'check' : 'copy'));
  button.classList.toggle('copied', copied);
  button.title = copied ? '已复制代码' : '复制代码';
  button.setAttribute('aria-label', button.title);
}
async function copyCode(button) {
  const code = button.closest('.code-block')?.querySelector('pre > code');
  if (!code) return;
  try {
    await copyText(code.textContent);
    if (!button.isConnected) return toast('已复制代码');
    copyState(button, true);
    clearTimeout(copyTimers.get(button));
    copyTimers.set(button, setTimeout(() => {
      copyState(button, false);
      copyTimers.delete(button);
    }, 1800));
  } catch (_) {
    toast('无法复制，请手动选择后复制。');
  }
}
