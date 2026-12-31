import { setupCodeBlocks, highlightCode } from './code.js';
import { linkCitations } from './citations.js';
import { tableView } from './data-table.js';
import { setupMath } from './math.js';

export function setupMarkdown(conversation, getImportSkill) {
  const md = window.markdownit({ html: false, linkify: true, breaks: true }).disable('image');
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
  setupCodeBlocks(md, conversation, getImportSkill);
  md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
    tokens[i].attrSet('target', '_blank');
    tokens[i].attrSet('rel', 'noopener noreferrer');
    return self.renderToken(tokens, i, options);
  };
  setupMath(md);

  function renderMarkdown(text) {
    const template = document.createElement('template');
    template.innerHTML = md.render(text);
    for (const table of template.content.querySelectorAll('table')) tableView(table);
    return template.content;
  }
  // 慢速网络下先进入对话，排版脚本就绪后只重绘需要它的段落。
  const pendingFormats = new WeakMap();
  for (const script of document.querySelectorAll('script[async]')) {
    script.addEventListener('load', () => {
      for (const div of conversation.querySelectorAll('.markdown')) {
        const args = pendingFormats.get(div);
        if (args) drawText(div, ...args);
      }
    });
  }
  function drawText(div, text, sources) {
    // Raw HTML stays escaped in Markdown. Math is local, untrusted and rendered as MathML.
    // A newly streamed paragraph must not reset the reader's position in a wide table.
    const positions = Array.from(div.querySelectorAll('.table-scroll'), e => [e.scrollLeft, e.scrollTop]);
    div.replaceChildren(renderMarkdown(text));
    if ((!window.katex && /[\\$]/.test(text)) || (!window.hljs && div.querySelector('.code-block'))) {
      pendingFormats.set(div, [text, sources]);
    } else pendingFormats.delete(div);
    if (positions.length) div.querySelectorAll('.table-scroll').forEach((e, i) => {
      if (positions[i]?.some(Boolean)) e.scrollTo(...positions[i]);
    });
    linkCitations(div, sources);
    highlightCode(div);
  }
  return drawText;
}
