import { el, icon, modeInfo } from './ui.js';
import { isImageRequest } from './image-suggestions.js';

function commands(config) {
  return [
    ['/mode', config.modes.full ? '查看或切换权限模式' : '查看权限模式'],
    ['/model', '切换对话模型'],
    ['/effort', '调整推理强度'],
    ['/clear', '清空当前对话记录'],
    ['/quit', config.local ? '关闭服务并退出所有页面' : '仅退出当前标签页'],
  ];
}

// Match just the token at the caret. Quoted paths can contain spaces.
function fileToken(before) {
  const match = /(?:^|[\s\p{Script=Han}，。！？：、（])@(?:"([^"\n]*)|([^\s"@]*))$/u.exec(before);
  if (!match) return;
  const prefix = match[1] ?? match[2];
  const quoted = match[1] !== undefined;
  const start = before.length - prefix.length - Number(quoted) - 1;
  const needsSpace = start > 0 && !/\s/.test(before[start - 1]);
  return { start, prefix, quoted, needsSpace };
}

export function setupCompletions(input, getState, loadFiles, loadImagePrompt) {
  const panel = document.getElementById('completions');
  const list = document.getElementById('completion-list');
  const title = document.getElementById('completion-title');
  const note = document.getElementById('completion-note');
  let session, timer, optimizing, active = 0;

  function close() {
    clearTimeout(timer);
    optimizing?.controller.abort();
    optimizing = null;
    session = null;
    panel.hidden = true;
    panel.classList.remove('image-suggestion');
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
      const label = session.labels?.[name] || name;
      row.title = label;
      if (session.file) row.append(icon(folder ? 'folder' : 'page'));
      else if (session.modes) row.append(icon(modeInfo[name].icon));
      row.append(el('span', 'completion-name', label));
      if (description) row.append(el('span', 'completion-description', description));
      row.onclick = () => accept(i);
      return row;
    }));
    panel.classList.toggle('files', !!session.file);
    panel.classList.toggle('image-suggestion', !!session.replacement);
    panel.hidden = false;
    position();
    list.scrollTop = 0;
    if (items.length) select(0);
  }

  function accept(index) {
    const { start, end, file, items } = session;
    const [name, , folder] = items[index];
    let text = session.labels?.[name] || name, moveBack = 0;
    if (file) {
      const path = file.prefix.slice(0, file.prefix.lastIndexOf('/') + 1) + name + (folder ? '/' : '');
      const quote = file.quoted || /[\s@]/.test(path);
      text = (file.needsSpace ? ' @' : '@') + (quote ? '"' + path + '"' : path);
      if (folder && quote) moveBack = 1;
      if (!folder && !/^\s/.test(input.value.slice(end))) text += ' ';
    } else if (['/mode', '/model', '/effort'].includes(name)) text += ' ';
    close();
    input.focus({preventScroll: true});
    input.setRangeText(text, start, end, 'end');
    if (moveBack) input.setSelectionRange(input.selectionEnd - 1, input.selectionEnd - 1);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    if (!file && !text.endsWith(' ')) close();
  }

  function atDraftEnd({value, draft, images, preset}, suffix = '') {
    const state = getState();
    return !state.disabled && state.mode !== 'plan' && state.draft === draft && !draft.imageSuggestion?.accepted
      && draft.images === images && preset === JSON.stringify(state.preset) && input.value === value + suffix
      && document.activeElement === input && input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
  }

  function offerImagePrompt(value, {draft, config, preset}) {
    if (draft.imageSuggestion?.accepted || !config.custom_tools.includes('generate_image')) return;
    const request = { value, draft, images: draft.images, preset: JSON.stringify(preset) };
    const cached = draft.imageSuggestion;
    if (cached && cached.value === value && cached.images === draft.images && cached.preset === request.preset) {
      if (cached.replacement) {
        session = { ...request, replacement: cached.replacement };
        show('提示词优化', [], cached.replacement);
      }
      return;
    }
    draft.imageSuggestion = null;
    timer = setTimeout(async () => {
      if (!atDraftEnd(request) || !isImageRequest(value, request.images.length, config.local)) return;
      const controller = new AbortController();
      optimizing = { ...request, controller };
      try {
        const prompt = await loadImagePrompt(value, request.images, controller.signal);
        if (controller.signal.aborted || !atDraftEnd(request)) return;
        const replacement = prompt === value.trim() ? '' : prompt;
        draft.imageSuggestion = { value, images: request.images, preset: request.preset, replacement };
        if (!replacement) return;
        session = { ...request, replacement };
        show('提示词优化', [], replacement);
      } catch {
        // Suggestions are optional. Typing and submitting remain available on failure.
      } finally {
        if (optimizing?.controller === controller) optimizing = null;
      }
    }, 750);
  }

  function refresh() {
    if (optimizing && atDraftEnd(optimizing)) return;
    close();
    const state = getState();
    const { config, disabled, model } = state;
    const cursor = input.selectionStart;
    if (!config || disabled || cursor !== input.selectionEnd || document.activeElement !== input) return;
    const before = input.value.slice(0, cursor);
    const after = input.value.slice(cursor);
    const command = /^\s*(\/[a-z\p{Script=Han}]*)(?:[ \t]+([\w.\p{Script=Han}-]*))?$/iu.exec(before);
    if (command && !after.trim() && (command[2] === undefined || ['/mode', '/model', '/effort'].includes(command[1].toLowerCase()))) {
      const name = command[1].toLowerCase();
      const argument = command[2] !== undefined;
      const prefix = argument ? command[2].toLowerCase() : name;
      let title = '快捷命令', labels, options = commands(config);
      if (argument && name === '/mode') {
        title = '权限模式';
        labels = config.modes;
        options = Object.keys(labels).map(key => [key, modeInfo[key].description]);
      } else if (argument && name === '/model') {
        title = '对话模型';
        labels = Object.fromEntries(config.models.map(m => [m.id, m.label]));
        options = config.models.map(m => [m.id, '']);
      } else if (argument) {
        title = '推理强度';
        const names = {off: '关闭', low: '低', high: '高', max: '最高'};
        options = config.models.find(m => m.id === model).efforts.map(key => [key, names[key]]);
      }
      const items = options.filter(([key, description]) => key.toLowerCase().startsWith(prefix)
        || (argument ? labels?.[key].toLowerCase().startsWith(prefix) : description.includes(prefix.slice(1))));
      if (items.length) {
        session = { start: cursor - prefix.length, end: cursor, prefix, labels, modes: argument && name === '/mode' };
        show(title, items);
        return;
      }
    }
    const file = config.local && fileToken(before);
    if (!file) {
      if (state.mode !== 'plan' && !after && before.trim()) offerImagePrompt(before, state);
      return;
    }
    const suffix = file.quoted ? after.match(/^[^"\n]*"/)?.[0] : file.prefix && after.match(/^[^\s"@]*/)[0];
    const request = { file, start: file.start, end: cursor + (suffix?.length || 0), loading: true };
    session = request;
    const label = '工作目录  /' + file.prefix.slice(0, file.prefix.lastIndexOf('/') + 1);
    show(label, [], '正在查找…');
    timer = setTimeout(async () => {
      try {
        const files = await loadFiles(file.prefix);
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

  function fillImagePrompt(spaceInserted = false) {
    if (!session?.replacement || !atDraftEnd(session, spaceInserted ? ' ' : '')) return false;
    const { draft, replacement } = session;
    // Mark the draft before dispatching input. Subsequent edits must not start a second rewrite.
    draft.imageSuggestion = {accepted: true};
    input.setRangeText(replacement, 0, input.value.length, 'end');
    if (!spaceInserted) input.dispatchEvent(new Event('input', {bubbles: true}));
    return true;
  }

  function handleKey(event, acceptSpace) {
    if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
    const { key } = event;
    if (!session) {
      if (key === 'Escape') close();
      return false;
    }
    const { items, file, prefix } = session;
    if (key === 'Escape') {
      if (session.replacement) session.draft.imageSuggestion.replacement = '';
      close();
    } else if (session.replacement) {
      if (key !== 'Tab' && !(acceptSpace && key === ' ')) return false;
      if (!fillImagePrompt()) return false;
    } else if (!items.length) {
      if (!session.loading || (key !== 'Tab' && key !== 'Enter')) return false;
      session.complete = true;
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      select((active + (key === 'ArrowUp' ? -1 : 1) + items.length) % items.length);
    } else if (key === 'Tab' || key === 'Enter') {
      const [name, , folder] = items[active];
      // A complete command or mention can be submitted directly with Enter.
      const complete = file
        ? !folder && !file.needsSpace && !file.quoted && file.prefix.split('/').pop() === name
        : prefix === name.toLowerCase() || prefix === session.labels?.[name].toLowerCase();
      if (key === 'Enter' && complete) return false;
      accept(active);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  list.onmousedown = e => e.preventDefault();
  input.addEventListener('compositionstart', close);
  input.addEventListener('input', event => event.isComposing ? close() : refresh());
  input.addEventListener('compositionend', refresh);
  input.addEventListener('focus', refresh);
  input.addEventListener('click', refresh);
  input.addEventListener('keyup', event => {
    if (!event.isComposing && (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
        || ((session?.replacement || optimizing) && ['ArrowUp', 'ArrowDown'].includes(event.key)))) refresh();
  });
  input.addEventListener('blur', close);
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  return { close, handleKey, refresh, fillImagePrompt };
}
