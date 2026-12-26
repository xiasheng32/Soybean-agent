import { el, icon } from './ui.js';

const takesArgument = new Set(['/mode', '/image']);

// The menu and /help describe the same commands, scoped to the current device.
export function commands(config) {
  return [
    ['/help', '查看命令帮助'],
    ['/tools', '查看工具与 MCP 状态'],
    ['/mode', '查看或切换权限模式'],
    ...(config.local ? [['/image', '选择本机图片并提问']] : []),
    ['/clear', '清空当前对话记录'],
    ['/quit', config.local ? '关闭服务并退出所有页面' : '仅退出当前标签页'],
  ];
}

// Match just the token at the caret. Quoted paths can contain spaces.
function fileToken(before) {
  const image = /^\s*\/image[ \t]+(@?)(?:"([^"\n]*)|([^\s"]*))$/i.exec(before);
  const match = image || /(?:^|[\s\p{Script=Han}，。！？：、（])(@)(?:"([^"\n]*)|([^\s"@]*))$/u.exec(before);
  if (!match) return;
  const prefix = match[2] ?? match[3];
  const quoted = match[2] !== undefined;
  const start = before.length - prefix.length - Number(quoted) - match[1].length;
  const needsSpace = !image && start > 0 && !/\s/.test(before[start - 1]);
  return { start, prefix, quoted, image: !!image, needsSpace };
}

export function setupCompletions(input, getState, loadFiles) {
  const panel = document.getElementById('completions');
  const list = document.getElementById('completion-list');
  const title = document.getElementById('completion-title');
  const note = document.getElementById('completion-note');
  let session, timer, active = 0;

  function close() {
    clearTimeout(timer);
    session = null;
    panel.hidden = true;
    input.removeAttribute('aria-activedescendant');
  }

  function position() {
    if (panel.hidden) return;
    const box = input.form.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop || 0;
    const above = box.top - top - 16;
    const below = top + (viewport?.height || innerHeight) - box.bottom - 16;
    const up = below < 180 && above > below;
    panel.classList.toggle('above', up);
    panel.style.maxHeight = Math.max(90, up ? above : below) + 'px';
  }

  function select(index) {
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const row = list.children[index];
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
    }
  }

  function show(label, items, message = '') {
    session.items = items;
    title.textContent = label;
    note.hidden = !message;
    note.textContent = message;
    list.replaceChildren(...items.map(([name, description, folder], i) => {
      const row = el('div', 'completion-row');
      row.id = 'completion-' + i;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.title = name;
      if (session.file) row.append(icon(folder ? 'folder' : 'page'));
      row.append(el('span', 'completion-name', name), el('span', 'completion-description', description));
      row.onclick = () => accept(i);
      return row;
    }));
    panel.classList.toggle('files', !!session.file);
    panel.hidden = false;
    position();
    list.scrollTop = 0;
    if (items.length) select(0);
  }

  function accept(index) {
    const { start, end, file, items } = session;
    const [name, , folder] = items[index];
    let text = name, moveBack = 0;
    if (file) {
      const path = file.prefix.slice(0, file.prefix.lastIndexOf('/') + 1) + name + (folder ? '/' : '');
      const quote = file.quoted || /[\s@]/.test(path) || (file.image && /['\\]/.test(path));
      text = quote ? '"' + path + '"' : path;
      if (!file.image) text = (file.needsSpace ? ' @' : '@') + text;
      if (folder && quote) moveBack = 1;
      if (!folder && !/^\s/.test(input.value.slice(end))) text += ' ';
    } else if (takesArgument.has(name)) text += ' ';
    close();
    input.focus({preventScroll: true});
    input.setRangeText(text, start, end, 'end');
    if (moveBack) input.setSelectionRange(input.selectionEnd - 1, input.selectionEnd - 1);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    if (!folder && !takesArgument.has(name)) close();
  }

  function refresh() {
    close();
    const { config, disabled } = getState();
    const cursor = input.selectionStart;
    if (!config || disabled || cursor !== input.selectionEnd || document.activeElement !== input) return;
    const before = input.value.slice(0, cursor);
    const after = input.value.slice(cursor);
    const command = /^\s*(\/[a-z\p{Script=Han}]*)(?:[ \t]+([\w.-]*))?$/iu.exec(before);
    if (command && !after.trim() && (command[2] === undefined || command[1].toLowerCase() === '/mode')) {
      const name = command[1].toLowerCase();
      const argument = command[2] !== undefined;
      const prefix = argument ? command[2].toLowerCase() : name;
      const options = argument ? Object.entries(config.modes).map(([key, label]) =>
        [key, label + (key === 'qa' ? ' · 本地只读' : ' · 完全访问')]) : commands(config);
      const items = options.filter(([key, description]) => key.toLowerCase().startsWith(prefix)
        || (!argument && description.includes(prefix.slice(1))));
      if (items.length) {
        session = { start: cursor - prefix.length, end: cursor, prefix };
        show(argument ? name + ' 参数' : '快捷命令', items);
        return;
      }
    }
    const file = config.local && fileToken(before);
    if (!file) return;
    const suffix = file.quoted ? after.match(/^[^"\n]*"/)?.[0] : file.prefix && after.match(/^[^\s"@]*/)[0];
    const request = { file, start: file.start, end: cursor + (suffix?.length || 0), loading: true };
    session = request;
    const label = (file.image ? '选择图片' : '工作目录') + '  /' + file.prefix.slice(0, file.prefix.lastIndexOf('/') + 1);
    show(label, [], '正在查找…');
    timer = setTimeout(async () => {
      try {
        const files = await loadFiles(file.prefix, file.image);
        if (session !== request) return;
        const items = files.map(f => [f.name, f.folder ? '目录' : '文件', f.folder]);
        show(label, items, items.length ? '' : '没有匹配的文件或目录');
        if (items.length && request.complete) accept(0);
      } catch (error) {
        if (session === request) show(label, [], error.message);
      } finally {
        request.loading = false;
      }
    }, 65);
  }

  function handleKey(event) {
    if (!session || event.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey || event.ctrlKey) return false;
    const { key } = event;
    const { items, file, prefix } = session;
    if (key === 'Escape') close();
    else if (!items.length) {
      if (!session.loading || (key !== 'Tab' && key !== 'Enter')) return false;
      session.complete = true;
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      select((active + (key === 'ArrowUp' ? -1 : 1) + items.length) % items.length);
    } else if (key === 'Tab' || key === 'Enter') {
      const [name, , folder] = items[active];
      // A complete command or mention can be submitted directly with Enter.
      const complete = file
        ? !folder && !file.needsSpace && !file.image && !file.quoted && file.prefix.split('/').pop() === name
        : name !== '/image' && prefix === name.toLowerCase();
      if (key === 'Enter' && complete) return false;
      accept(active);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  list.onmousedown = e => e.preventDefault();
  input.addEventListener('input', event => event.isComposing ? close() : refresh());
  input.addEventListener('compositionend', refresh);
  input.addEventListener('click', refresh);
  input.addEventListener('keyup', event => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && !event.isComposing) refresh();
  });
  input.addEventListener('blur', close);
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  return { close, handleKey };
}
