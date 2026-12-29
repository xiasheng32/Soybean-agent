// 在 Markdown 转义、强调和换行之前读取公式。反引号和围栏内的内容由代码规则独占。
export function setupMath(md) {
  md.inline.ruler.before('escape', 'math', (state, silent) => {
    const { src, pos, posMax } = state;
    let open, close, display = false;
    if (src.startsWith('\\[', pos)) {
      open = '\\['; close = '\\]'; display = true;
    } else if (src.startsWith('\\(', pos)) {
      open = '\\('; close = '\\)';
    } else if (src.startsWith('$$', pos)) {
      open = close = '$$'; display = true;
    } else if (src[pos] === '$' && !/\s/.test(src[pos + 1])) {
      open = close = '$';
    } else if (src.startsWith('[\n', pos) && (!pos || src[pos - 1] === '\n')) {
      // 兼容只剩方括号的旧回答，普通列表、链接和引用不是公式。
      open = '[\n'; close = '\n]'; display = true;
    } else return false;

    const start = pos + open.length;
    let end = start;
    while (end < posMax && !src.startsWith(close, end)) {
      if (!display && (src[end] === '\n' || src[end] === '`')) return false;
      end += src[end] === '\\' ? 2 : 1;
    }
    if (end + close.length > posMax) return false;
    if (open === '$' && (/\s/.test(src[end - 1]) || /\d/.test(src[end + 1]))) return false;
    const formula = src.slice(start, end).trim();
    if (open === '$' && (/^\d[\d,.]*[，。；：、]/.test(formula) || src[end + 1] === '$')) return false;
    if (!formula || (open === '[\n' && !/\\[a-zA-Z]+/.test(formula))) return false;
    if (!silent) {
      const token = state.push('math', '', 0);
      token.content = formula;
      token.block = display;
    }
    state.pos = end + close.length;
    return true;
  });
  md.renderer.rules.math = (tokens, i) => {
    const { content, block } = tokens[i];
    if (!window.katex) return md.utils.escapeHtml(content);
    try {
      const math = window.katex.renderToString(content, {
        displayMode: block, output: 'mathml', trust: false,
        throwOnError: true, maxExpand: 500, maxSize: 8,
      });
      return block ? '<span class="katex-display">' + math + '</span>' : math;
    } catch {
      return md.utils.escapeHtml(content);
    }
  };
  const lineBreak = md.renderer.rules.softbreak;
  md.renderer.rules.softbreak = (tokens, i, ...args) =>
    [tokens[i - 1], tokens[i + 1]].some(t => t?.type === 'math' && t.block)
      ? '\n' : lineBreak(tokens, i, ...args);
}
