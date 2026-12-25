import { el, icon, tool, toast, setupPicker } from './ui.js';
import { imagePayload, messageImages, setupImages, showDraftImages } from './attachments.js';

// 链接中的凭据只在当前标签页使用，不进入请求地址或来源头。
const access = location.hash.slice(1) || sessionStorage.getItem('soyagent02.access') || '';
if (location.hash) {
  window.history.replaceState(null, '', location.pathname);
  sessionStorage.setItem('soyagent02.access', access);
}
let config, mode;
const $ = (id) => document.getElementById(id);
const form = $('form'),
  input = $('prompt'),
  conversation = $('conversation');
const narrow = matchMedia('(max-width:760px)');
const chats = new Map(),
  views = new Map(),
  dirty = new Map();
let current = null,
  visualRenderer = null,
  menu = null,
  navigation = 0,
  autoscroll = true,
  creating = null;
const initialDraft = { images: [] };
const activeDraft = () => current || initialDraft;
const md = window.markdownit({ html: false, linkify: false, breaks: true }).disable('image');
const renderFence = md.renderer.rules.fence,
  renderIndentedCode = md.renderer.rules.code_block,
  copyIcon = icon('copy').outerHTML;
function codeBlock(markup, language = '') {
  const label = md.utils.escapeHtml(language || '代码');
  return (
    '<div class="code-block"><div class="code-header"><span class="code-language">' + label +
    '</span><button type="button" class="code-copy" title="复制代码" aria-label="复制代码">' +
    copyIcon + '<span class="code-copy-label" aria-live="polite">复制</span></button></div>' + markup + '</div>\n'
  );
}
md.renderer.rules.fence = (tokens, i, options, env, self) => {
  const language = md.utils.unescapeAll(tokens[i].info).trim().split(/\s+/)[0].slice(0, 40);
  return codeBlock(renderFence(tokens, i, options, env, self), language);
};
md.renderer.rules.code_block = (tokens, i, options, env, self) =>
  codeBlock(renderIndentedCode(tokens, i, options, env, self));
md.renderer.rules.link_open = (tokens, i, options, env, self) => {
  tokens[i].attrSet('target', '_blank');
  tokens[i].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, i, options);
};
md.renderer.rules.table_open = () => '<div class="table-wrap"><table>';
md.renderer.rules.table_close = () => '</table></div>';
for (const b of document.querySelectorAll('[data-icon]')) b.prepend(icon(b.dataset.icon));

const webToggle = $('web-toggle');
let webAccess = { available: false, reason: '正在读取联网配置' };
let allowWeb = true, lastWebFailed = false;
try {
  allowWeb = localStorage.getItem('soyagent02.web') !== 'off';
} catch {
  // The switch also works without persistent storage.
}
const canUseWeb = () => webAccess.available && navigator.onLine && allowWeb;
function updateWeb() {
  const msg = streamingReply(current);
  const phase = !msg?.pausedAt && msg?.web?.phase;
  const live = phase === 'web_search' || phase === 'web_fetch';
  const available = webAccess.available && navigator.onLine;
  const enabled = available && (msg?.webEnabled ?? allowWeb);
  let hint = 'Exa 已启用，模型按需搜索或读取网页';
  if (!webAccess.available) {
    hint = webAccess.reason;
  } else if (!navigator.onLine) {
    hint = '当前设备离线';
  } else if (!enabled) {
    hint = current?.busy ? '本轮已关闭联网' : '联网已关闭，点击允许按需搜索和读取网页';
  } else if (live) {
    hint = phase === 'web_search' ? '正在通过 Exa 搜索' : '正在通过 Exa 读取网页';
  } else if (lastWebFailed) {
    hint = '上次 Exa 请求失败，后续问题仍可重试';
  }
  webToggle.disabled = !available || !!current?.busy;
  webToggle.setAttribute('aria-pressed', String(enabled));
  webToggle.classList.toggle('live', live && available);
  webToggle.classList.toggle('failed', !live && enabled && lastWebFailed);
  const action = available && current?.busy ? '，回答结束后可切换' : enabled ? '，点击关闭' : '';
  webToggle.title = hint + action;
  webToggle.setAttribute('aria-label', webToggle.title);
}
webToggle.onclick = () => {
  allowWeb = !allowWeb;
  try {
    localStorage.setItem('soyagent02.web', allowWeb ? 'on' : 'off');
  } catch {
    // Use the current page's setting.
  }
  updateWeb();
};
window.addEventListener('online', updateWeb);
window.addEventListener('offline', updateWeb);

let selectedModel, selectedEffort, chooseModel, chooseEffort;
function setupEffort(defaultModel) {
  const slider = $('effort'),
    picker = $('effort-picker'),
    toggle = $('effort-toggle'),
    panel = $('effort-panel'),
    stops = $('effort-stops'),
    names = { default: '默认', off: 'Off', low: 'Low', high: 'High', xhigh: 'XHigh', max: 'Max' };
  const preferences = new Map();
  let pointer = null, levels = [], dots = [], modelId;
  function showSelection() {
    slider.step = '1';
    slider.value = levels.indexOf(selectedEffort);
    $('effort-value').textContent = names[selectedEffort];
    toggle.setAttribute('aria-label', '调整推理强度，当前 ' + names[selectedEffort]);
    paint();
  }
  function paint() {
    const position = slider.valueAsNumber;
    const level = levels[Math.round(position)];
    stops.style.setProperty('--position', (100 * position) / slider.max + '%');
    dots.forEach((dot, i) => dot.classList.toggle('filled', i <= position));
    $('effort-preview').textContent = names[level];
    slider.setAttribute('aria-valuetext', level === 'off' ? '关闭' : names[level]);
  }
  const { close: closePicker } = setupPicker(
    'effort',
    () => slider.focus({ preventScroll: true }),
    () => {
      pointer = null;
      picker.classList.remove('dragging');
      showSelection();
    },
  );
  function commit(restoreFocus = true) {
    selectedEffort = levels[Math.round(slider.valueAsNumber)];
    preferences.set(modelId, selectedEffort);
    closePicker(restoreFocus);
    try {
      localStorage.setItem('soyagent02.effort.' + modelId, selectedEffort);
    } catch {
      // Keep the selection for this page even if storage is unavailable.
    }
  }
  chooseEffort = (value) => {
    slider.value = levels.indexOf(value);
    commit(false);
    showSelection();
  };
  function previewAt(clientX) {
    const { left, width } = stops.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (clientX - left) / width));
    slider.valueAsNumber = fraction * (levels.length - 1);
    paint();
  }
  // Capture drags beyond the small track and only commit the final position.
  slider.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    pointer = e.pointerId;
    slider.setPointerCapture(pointer);
    slider.step = 'any';
    previewAt(e.clientX);
  };
  slider.onpointermove = (e) => {
    if (e.pointerId !== pointer) return;
    picker.classList.add('dragging');
    previewAt(e.clientX);
  };
  slider.oninput = paint;
  slider.onpointerup = (e) => {
    if (e.pointerId !== pointer) return;
    previewAt(e.clientX);
    commit();
  };
  slider.onpointercancel = (e) => {
    if (e.pointerId === pointer) closePicker();
  };
  picker.onkeydown = (e) => {
    if (panel.inert) return;
    if (e.target === slider && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      commit();
    } else if (e.target === slider && e.key === 'Tab') {
      commit();
    }
  };
  return (model) => {
    closePicker();
    modelId = model.id;
    levels = model.efforts;
    let saved = preferences.get(modelId);
    try {
      saved ||= localStorage.getItem('soyagent02.effort.' + modelId);
      if (!saved && modelId === defaultModel) {
        saved = localStorage.getItem('soyagent02.effort');
        if (saved === 'max') saved = 'xhigh';
      }
    } catch {
      // Keep separate preferences in memory when localStorage is unavailable.
    }
    selectedEffort = levels.includes(saved) ? saved : model.effort;
    preferences.set(modelId, selectedEffort);
    slider.max = levels.length - 1;
    dots = levels.map(() => el('i'));
    stops.replaceChildren(...dots);
    showSelection();
  };
}

function setupModels(data) {
  const models = data.models || [{
    id: data.model, label: data.model, efforts: data.efforts, effort: data.effort,
  }];
  const panel = $('model-panel'), toggle = $('model-toggle');
  const configureEffort = setupEffort(data.model);
  const buttons = new Map();
  const { close: closePicker } = setupPicker('model', () => {
    buttons.get(selectedModel)?.focus({ preventScroll: true });
  });
  function selectModel(model, persist = false) {
    selectedModel = model.id;
    $('model').textContent = model.label;
    toggle.title = '选择下条消息使用的模型 · ' + model.id;
    toggle.setAttribute('aria-label', '切换模型，当前 ' + model.label);
    for (const [id, button] of buttons) button.setAttribute('aria-pressed', String(id === model.id));
    configureEffort(model);
    if (persist) {
      try {
        localStorage.setItem('soyagent02.model', model.id);
      } catch {
        // Keep the selection for this page even if storage is unavailable.
      }
    }
  }
  chooseModel = (value) => selectModel(models.find(m => m.id === value), true);
  for (const model of models) {
    const button = el('button', '', model.label);
    button.type = 'button';
    button.title = model.id;
    button.onclick = () => {
      selectModel(model, true);
      closePicker(true);
    };
    buttons.set(model.id, button);
    panel.append(button);
  }
  let saved;
  try {
    saved = localStorage.getItem('soyagent02.model');
  } catch {
    // Default to the existing Qwen model.
  }
  selectModel(models.find((model) => model.id === saved) || models.find((model) => model.id === data.model));
}

async function request(path, data = {}, stream = false, keepalive = false) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soybean': access },
      body: JSON.stringify(data),
      keepalive,
    });
  } catch (_) {
    throw Error('无法连接聊天服务，请确认服务正在运行。');
  }
  if (!response.ok) {
    const e = await response.json().catch(() => ({}));
    throw Error(e.error || '请求未完成，请重试。');
  }
  return stream ? response : response.json();
}
const api = (name, data) => request('/api/' + name, data);
function run(action) {
  return (...args) =>
    Promise.resolve()
      .then(() => action(...args))
      .catch((e) => toast(e.message));
}
function chatData(info) {
  const c = {
    ...info,
    messages: null,
    busy: !!info.busy,
    draft: '',
    images: [],
    ref: null,
    deleted: false,
    stream: false,
  };
  chats.set(c.id, c);
  return c;
}
let scrollFrame = 0;
function scrollDown() {
  if (!autoscroll || scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (autoscroll && !document.body.classList.contains('full'))
      window.scrollTo(0, document.body.scrollHeight);
  });
}
// Keep the control under the pointer when new UI or prose arrives underneath it.
for (const type of ['pointerdown', 'keydown', 'input']) {
  conversation.addEventListener(type, (e) => {
    if (e.target.closest('.iui')) autoscroll = false;
  });
}
window.addEventListener(
  'scroll',
  () => {
    autoscroll = window.innerHeight + scrollY >= document.documentElement.scrollHeight - 100;
  },
  { passive: true },
);
function drawer(open) {
  if (narrow.matches) {
    document.body.classList.toggle('drawer', open);
    $('shade').hidden = !open;
  } else document.body.classList.toggle('folded', !open);
  closeMenu();
}
$('collapse').onclick = () => drawer(false);
$('expand').onclick = () => drawer(true);
$('shade').onclick = () => drawer(false);
narrow.addEventListener('change', () => {
  document.body.classList.remove('drawer', 'folded');
  $('shade').hidden = true;
});
function closeMenu() {
  menu?.remove();
  menu = null;
}
function exitFull() {
  visualRenderer?.exitFull();
}
document.addEventListener('pointerdown', (e) => {
  if (!menu?.contains(e.target) && !e.target.closest('.more')) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (menu) closeMenu();
  else if (document.body.classList.contains('full')) exitFull();
  else if (narrow.matches) drawer(false);
});
function history() {
  const rail = $('history');
  rail.replaceChildren();
  for (const c of [...chats.values()].sort((a, b) => b.updated - a.updated)) {
    const item = el('div', 'thread'),
      choose = el('button', 'select', c.title);
    choose.title = c.title;
    item.classList.toggle('current', c === current);
    item.classList.toggle('busy', c.busy);
    item.classList.toggle('paused', !!streamingReply(c)?.pausedAt);
    if (c === current) choose.setAttribute('aria-current', 'page');
    choose.onclick = run(() => openChat(c));
    const more = tool('管理对话 ' + c.title, 'more', () => actions(c, more));
    more.classList.add('more');
    item.append(choose, more);
    rail.append(item);
  }
  if (!chats.size) rail.append(el('div', 'empty', '还没有对话'));
  $('chat-title').textContent = current?.messages?.length ? current.title : '';
}
function actions(c, button) {
  const same = menu?.owner === c;
  closeMenu();
  if (same) return;
  const box = button.getBoundingClientRect();
  menu = el('div');
  menu.id = 'menu';
  menu.owner = c;
  for (const [name, shape] of [
    ['重命名', 'edit'],
    ['删除', 'trash'],
  ]) {
    const b = el('button', '', name);
    b.prepend(icon(shape));
    b.onclick = () => editChat(c, shape === 'trash');
    menu.append(b);
  }
  document.body.append(menu);
  menu.style.left = Math.max(8, box.right - menu.offsetWidth) + 'px';
  menu.style.top = Math.max(8, Math.min(box.bottom, innerHeight - menu.offsetHeight - 10)) + 'px';
  menu.firstElementChild.focus();
}
function editChat(c, remove) {
  closeMenu();
  const dialog = $('edit'),
    name = $('edit-name');
  $('edit-heading').textContent = remove ? '删除对话？' : '重命名对话';
  $('edit-text').textContent = remove
    ? '将删除“' + c.title + '”和其中的消息、图片、图表与参数。此操作无法撤销。'
    : '';
  $('confirm').textContent = remove ? '删除' : '保存';
  $('confirm').classList.toggle('delete', remove);
  name.hidden = remove;
  name.disabled = remove;
  name.required = !remove;
  name.value = c.title;
  dialog.returnValue = 'cancel';
  dialog.onclose = run(async () => {
    if (dialog.returnValue !== 'ok' || c.deleted) return;
    if (!remove) {
      const title = name.value.trim();
      if (!title) throw Error('请输入对话名称。');
      const info = await api('title', { chat: c.id, title });
      c.title = info.title;
    } else {
      await api('delete', { chat: c.id });
      c.deleted = true;
      c.images = [];
      chats.delete(c.id);
      for (const [id, row] of dirty)
        if (row.c === c) {
          clearTimeout(row.timer);
          dirty.delete(id);
        }
      if (c === current) {
        const next = [...chats.values()].sort((a, b) => b.updated - a.updated)[0];
        activate(null);
        if (next) await openChat(next);
      }
      toast('已删除对话');
    }
    history();
  });
  dialog.showModal();
  if (!remove) name.select();
}

function streamingReply(c) {
  const last = c?.messages?.at(-1);
  return last?.status === 'streaming' ? last : null;
}

// Move one companion between the greeting, current reply and composer.
// Historical messages and background conversations never get their own timers.
const pet = $('chat-pet'), greeting = pet.parentElement;
let companion;
function updatePet() {
  const msg = streamingReply(current);
  const last = current?.messages?.at(-1);
  const home = (msg && views.get(msg.id)?.status) ||
    (current?.messages?.length ? $('pet-dock') : greeting);
  if (pet.parentElement !== home) home.prepend(pet);
  let pose = 'idle';
  if (msg?.pausedAt) pose = 'sleep';
  else if (msg?.web?.phase === 'web_search' || msg?.web?.phase === 'web_fetch') pose = 'browse';
  else if (msg?.web?.phase === 'reading') pose = 'inspect';
  else if (msg?.building || msg?.liveUI) pose = 'draw';
  else if (msg?.blocks.length) pose = 'write';
  else if (msg) pose = msg.effort === 'off' ? 'wait' : 'computer';
  else if (current?.busy) pose = 'wait';
  else if (last?.role === 'assistant' && last.status === 'done') pose = 'skate';
  else if (activeDraft().images.length) pose = 'photo';
  else if (current?.ref) pose = 'inspect';
  else if (input.value) pose = 'listen';
  else if (home === greeting) pose = 'wave';
  companion?.set(pose);
}
import('./pet.js').then(({ setupPet }) => {
  companion = setupPet(pet, $('pet-dock'));
  updatePet();
}).catch(() => {
  // Older local servers can still display the static mascot and run the chat.
});

function updateControls() {
  updateWeb();
  const msg = streamingReply(current),
    pause = $('pause'),
    paused = !!msg?.pausedAt;
  const active = !!current?.busy && !!selectedEffort && !isQuit();
  $('send').hidden = active;
  $('generation-actions').hidden = !active;
  $('send').parentElement.classList.toggle('busy', active);
  pause.disabled = $('stop').disabled = !msg || !!msg.pendingAction;
  if (pause.classList.contains('resume') !== paused) {
    pause.classList.toggle('resume', paused);
    pause.replaceChildren(icon(paused ? 'resume' : 'pause'));
    pause.title = paused ? '继续输出' : '暂停输出';
    pause.setAttribute('aria-label', pause.title);
  }
}
async function controlReply(action) {
  const c = current,
    msg = streamingReply(c);
  if (!msg || msg.pendingAction) return;
  msg.pendingAction = action;
  updateControls();
  try {
    const state = await api('control', { chat: c.id, message: msg.id, action });
    // The active stream delivers state changes in order with the text.
    if (!c.stream && action !== 'stop' && streamingReply(c) === msg) {
      Object.assign(msg, state);
      if (current === c) status(c, msg, views.get(msg.id));
      history();
    }
  } catch (e) {
    if (!c.deleted && streamingReply(c) === msg) toast(e.message);
  } finally {
    msg.pendingAction = null;
    if (current === c) updateControls();
  }
}
$('pause').onclick = () => controlReply(streamingReply(current)?.pausedAt ? 'resume' : 'pause');
$('stop').onclick = () => controlReply('stop');

function updateForm() {
  updateControls();
  updatePet();
  const draft = activeDraft();
  showDraftImages(draft, updateForm);
  input.style.height = 'auto';
  input.style.height = Math.min(192, input.scrollHeight) + 'px';
  $('send').disabled = (!!current?.busy && !isQuit()) || (!input.value.trim() && !draft.images.length);
  $('reference').hidden = !current?.ref;
  $('ref-name').textContent = current?.ref?.title || '';
  if (draft.images.length) input.placeholder = '你想了解图片中的什么？';
  else if (current?.ref) input.placeholder = '继续追问这张图…';
  else input.placeholder = current?.messages?.length ? '继续提问…' : '输入问题，或输入 /help 查看命令';
}
function activate(c) {
  if (current !== c) companion?.reset();
  if (current) current.draft = input.value;
  exitFull();
  closeMenu();
  if (narrow.matches) drawer(false);
  current = c;
  input.value = c?.draft || '';
  for (const view of views.values()) {
    clearTimeout(view.thinkingTimer);
    for (const dispose of view.disposers) dispose();
  }
  views.clear();
  conversation.replaceChildren();
  document.body.classList.toggle('talking', !!c?.messages?.length);
  for (const msg of c?.messages || []) render(c, msg);
  history();
  updateForm();
  autoscroll = true;
  scrollDown();
}
async function openChat(c) {
  const id = ++navigation;
  if (c === current) {
    if (narrow.matches) drawer(false);
    return;
  }
  const response = await api('open', { chat: c.id });
  if (id !== navigation || c.deleted) return;
  if (!c.messages || (!c.stream && c.busy)) {
    c.updated = response.chat.updated;
    c.messages = response.messages;
    c.busy = c.messages.at(-1)?.status === 'streaming';
  }
  activate(c);
  if (c.busy && !c.stream) poll(c);
}
// After a reload there is no reader for the original response. Replay only the
// append-only part of each checkpoint so focus, selection and local edits survive.
function applyCheckpoint(c, next) {
  const msg = streamingReply(c);
  const view = msg && views.get(msg.id);
  if (!view || msg.id !== next?.id || msg.blocks.length > next.blocks.length) return false;
  const { blocks, ...state } = next;
  Object.assign(msg, { liveUI: null, web: null, building: '', pausedAt: null }, state);
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], existing = msg.blocks[i];
    if (!existing) {
      msg.blocks.push(block);
      addBlock(c, view, block);
    } else if (block.ui) {
      const start = existing.ui.length;
      if (start < block.ui.length) existing.ui.push(...block.ui.slice(start));
      view.panels.get(block.id)?.sync(msg.liveUI === block.id);
    } else if (block.type === 'text' && existing.text !== block.text) {
      existing.text = block.text;
      drawText(view.text, block.text, view.sources);
    }
  }
  status(c, msg, view);
  updateForm();
  scrollDown();
  return true;
}

async function poll(c) {
  if (c.polling) return;
  c.polling = true;
  try {
    while (c.busy && !c.deleted && !c.stream) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (c.deleted || c.stream) break;
      const response = await api('open', { chat: c.id, select: false });
      if (c.deleted || c.stream) break;
      c.updated = response.chat.updated;
      const last = response.messages.at(-1);
      c.busy = last?.status === 'streaming';
      if (current !== c || !applyCheckpoint(c, last)) {
        c.messages = response.messages;
        if (current === c) activate(c);
      }
      history();
    }
  } catch (e) {
    if (!c.deleted) toast(e.message);
  } finally {
    c.polling = false;
  }
}
async function newChat() {
  if (creating) return creating;
  const id = ++navigation;
  creating = api('new')
    .then((info) => {
      const c = chatData(info);
      c.messages = [];
      if (navigation === id) {
        if (!current) {
          c.draft = input.value;
          c.images = initialDraft.images.slice();
          initialDraft.images = [];
        }
        activate(c);
        input.focus();
      } else history();
      return c;
    })
    .finally(() => (creating = null));
  return creating;
}
$('new').onclick = $('new-mobile').onclick = run(newChat);
$('clear-reference').onclick = () => {
  if (current) current.ref = null;
  updateForm();
  input.focus();
};
input.addEventListener('input', updateForm);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && /^\/q(?:u(?:i(?:t)?)?)?$/i.test(input.value)) {
    e.preventDefault();
    input.value = '/quit';
    updateForm();
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!$('send').disabled) form.requestSubmit();
  }
});
for (const b of $('starters').querySelectorAll('[data-prompt]')) {
  b.onclick = () => {
    input.value = b.dataset.prompt;
    updateForm();
    input.focus();
  };
}

// Coalesce slider events. Serialize writes for each visual to prevent an older value winning.
function saveIndicator() {
  const failed = [...dirty.values()].some((r) => r.failed);
  $('storage').classList.toggle('problem', failed);
  $('saved').textContent = failed ? '有参数尚未保存' : dirty.size ? '正在保存…' : '保存在服务端';
}
async function flush(row, leaving = false) {
  clearTimeout(row.timer);
  const id = row.b.id;
  if (row.c.deleted || !dirty.has(id) || (row.active && !leaving)) return;
  row.active = true;
  const state = row.b.state;
  try {
    await request('/api/state', { chat: row.c.id, visual: id, state }, false, leaving);
    if (state === row.b.state) dirty.delete(id);
    row.failed = false;
  } catch (e) {
    if (!row.c.deleted) {
      row.failed = true;
      toast('参数未保存。' + e.message);
    }
  } finally {
    row.active = false;
    saveIndicator();
    if (!row.c.deleted && state !== row.b.state && !leaving) flush(row);
  }
}
function persist(c, b, state) {
  if (c.deleted || JSON.stringify(b.state) === JSON.stringify(state)) return;
  b.state = state;
  const row = dirty.get(b.id) || { b, c };
  dirty.set(b.id, row);
  clearTimeout(row.timer);
  row.timer = setTimeout(() => flush(row), 120);
  saveIndicator();
}
window.addEventListener('pagehide', () => {
  for (const row of dirty.values()) flush(row, true);
});
window.addEventListener('online', () => {
  for (const row of dirty.values()) flush(row);
});
function visualActions(c) {
  return {
    resize: scrollDown,
    refer(block) {
      c.ref = block;
      updateForm();
      input.focus();
    },
    ask: run(async (prompt, block) => {
      if (c.busy) {
        toast('请等待此对话的回答完成。');
        return;
      }
      await send(c, prompt, block);
    }),
    update: (block, state) => persist(c, block, state),
  };
}
function rememberSources(view, items) {
  for (const { id, source, title } of items) {
    if (!Number.isSafeInteger(id) || id < 1 || view.sources.has(id)) continue;
    let url;
    try {
      url = new URL(source);
    } catch {
      continue;
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
    view.sources.set(id, { id, url, title: title || url.hostname });
  }
}

function citationLink({ id, url, title }) {
  const link = el('a', 'citation', String(id));
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = title === url.hostname ? title : title + ' · ' + url.hostname;
  link.setAttribute('aria-label', '来源 ' + id + '，' + link.title + '，在新标签页打开');
  return link;
}

function linkCitations(div, sources) {
  if (!sources.size) return;
  // A model may wrap a reference number in a Markdown link. Never use its URL as a citation.
  for (const link of div.querySelectorAll('a')) {
    const number = link.textContent.trim().match(/^(?:【(\d{1,2})】|\[(\d{1,2})\]|(\d{1,2}))$/);
    if (!number) continue;
    const source = sources.get(Number(number[1] || number[2] || number[3]));
    if (source) link.replaceWith(citationLink(source));
    else link.replaceWith(link.textContent);
  }
  // Operate on text nodes after Markdown and math rendering. Never replace inside HTML attributes.
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (/[【\[]/.test(node.data) && !node.parentElement.closest('a, code, pre, math, .katex')) {
      nodes.push(node);
    }
  }
  const pattern = /【\s*(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)\s*】|\[(\d{1,2})\](?!\()/g;
  for (const node of nodes) {
    const fragment = document.createDocumentFragment();
    let start = 0;
    for (const match of node.data.matchAll(pattern)) {
      const ids = (match[1] || match[2]).split(/[,，、]/).map(Number);
      if (match[2] && (!sources.has(ids[0]) || /[\w$]/.test(node.data[match.index - 1] || ''))) continue;
      fragment.append(node.data.slice(start, match.index));
      for (const id of new Set(ids)) {
        const source = sources.get(id);
        if (source) fragment.append(citationLink(source));
      }
      start = match.index + match[0].length;
    }
    if (start) {
      fragment.append(node.data.slice(start));
      node.replaceWith(fragment);
    }
  }
}

function showSourceFallback(view) {
  // If no claim was annotated, label these as retrieved pages, not evidence for a specific sentence.
  if (!view.node.isConnected || view.node.querySelector('.citation')) return;
  const row = el('div', 'source-list', '检索来源');
  for (const source of view.sources.values()) {
    const link = citationLink(source);
    if (view.sources.size <= 3) link.append(el('bdi', '', source.url.hostname));
    row.append(link);
  }
  view.node.append(row);
  scrollDown();
}

const highlightTimers = new WeakMap(), copyTimers = new WeakMap();
function scheduleHighlight(div) {
  clearTimeout(highlightTimers.get(div));
  if (!window.hljs) return;
  highlightTimers.set(div, setTimeout(() => {
    highlightTimers.delete(div);
    if (!div.isConnected) return;
    for (const code of div.querySelectorAll('.code-block pre > code')) {
      const language = [...code.classList].find((name) => name.startsWith('language-'))?.slice(9);
      const source = code.textContent;
      if (!language || !window.hljs.getLanguage(language)) continue;
      try {
        code.innerHTML = window.hljs.highlight(source, { language, ignoreIllegals: true }).value;
        code.classList.add('hljs');
      } catch (_) {
        // Keep the escaped, readable code if a language grammar cannot handle it.
      }
    }
  }, 150));
}
async function copyText(value) {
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
    if (!document.execCommand('copy')) throw Error('无法复制代码，请手动选择后复制。');
  } finally {
    field.remove();
    previous?.focus?.({ preventScroll: true });
  }
}
conversation.addEventListener('click', async (event) => {
  const button = event.target.closest('.code-copy');
  if (!button || !conversation.contains(button)) return;
  const code = button.closest('.code-block')?.querySelector('pre > code');
  if (!code) return;
  try {
    await copyText(code.textContent);
    if (!button.isConnected) {
      toast('已复制代码');
      return;
    }
    const label = button.querySelector('.code-copy-label');
    label.textContent = '已复制';
    button.title = '已复制代码';
    button.setAttribute('aria-label', button.title);
    clearTimeout(copyTimers.get(button));
    copyTimers.set(button, setTimeout(() => {
      label.textContent = '复制';
      button.title = '复制代码';
      button.setAttribute('aria-label', button.title);
      copyTimers.delete(button);
    }, 1800));
  } catch (_) {
    toast('无法复制代码，请手动选择后复制。');
  }
});
function drawText(div, text, sources) {
  // Raw HTML stays escaped in Markdown. Math is local, untrusted and rendered as MathML.
  div.innerHTML = md.render(text);
  if (text.includes('$') && window.renderMathInElement) {
    renderMathInElement(div, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '$', right: '$', display: false },
      ],
      output: 'mathml',
      throwOnError: false,
      trust: false,
      maxExpand: 500,
      maxSize: 8,
    });
  }
  linkCitations(div, sources);
  scheduleHighlight(div);
}
function addBlock(c, view, b) {
  if (b.type === 'tool') {
    view.node.append(el('div', 'tool-log' + (b.failed ? ' failed' : ''), b.label));
  } else if (b.type === 'sources') {
    rememberSources(view, b.items);
  } else if (b.type === 'text') {
    const text = el('div', 'markdown');
    drawText(text, b.text, view.sources);
    view.text = text;
    view.node.append(text);
  } else if (b.type === 'visual') {
    // Reserve the inline slot so later text stays below it while the module loads.
    const slot = document.createComment('visual');
    view.node.append(slot);
    view.text = null;
    import('./visual.js')
      .then((renderer) => {
        if (!slot.isConnected) return;
        visualRenderer = renderer;
        const panel = renderer.mountVisual(b, visualActions(c), view.msg.liveUI === b.id);
        if (b.ui) view.panels.set(b.id, panel);
        view.disposers.push(panel.dispose);
        slot.replaceWith(panel.node);
        scrollDown();
      })
      .catch(() => {
        if (slot.isConnected) slot.replaceWith(el('div', 'problem-box', '图表加载失败，请刷新页面。'));
      });
  }
}
function thinkingTime(c, view, msg) {
  const timer = el('span', 'thinking-time');
  timer.setAttribute('role', 'timer');
  // The server records the latest question's start in microseconds, even across reloads.
  const startedAt = Math.floor(c.updated / 1000) + (msg.pausedMs || 0);
  function tick() {
    const elapsed = Math.max(0, (msg.pausedAt || Date.now()) - startedAt);
    timer.textContent = Math.floor(elapsed / 1000) + ' 秒';
    if (!msg.pausedAt) view.thinkingTimer = setTimeout(tick, 1000 - (elapsed % 1000));
  }
  tick();
  return timer;
}
function webStatus(c, view, msg) {
  const { phase, host } = msg.web;
  const labels = {
    tool: '正在调用',
    web_search: '正在联网搜索',
    web_fetch: '正在读取网页',
    reading: '正在整理网页资料',
    empty: '未找到可用资料',
    failed: '本次联网失败',
  };
  const wait = el('div', 'wait web-wait');
  const label = el('span', 'web-status');
  label.setAttribute('role', 'status');
  label.append(icon(phase === 'web_fetch' ? 'page' : 'globe'), labels[phase] || '思考中');
  if (phase === 'failed' || phase === 'empty') wait.classList.add('unavailable');
  if (host) label.append(el('bdi', 'web-host', host));
  wait.append(label, thinkingTime(c, view, msg));
  return wait;
}
function status(c, msg, view) {
  if (msg.status !== 'streaming' && msg.liveUI) {
    view.panels.get(msg.liveUI)?.sync(false);
    msg.liveUI = null;
  }
  if (
    view.status &&
    !msg.pausedAt &&
    msg.building &&
    msg.status === 'streaming' &&
    view.status.classList.contains('building')
  ) {
    if (msg.progress)
      view.status.querySelector('small').textContent =
        '生成中 · ' + msg.progress.toLocaleString('zh-CN') + ' 字符';
    return;
  }
  if (view.status) {
    clearTimeout(view.thinkingTimer);
    view.status.remove();
    view.status = null;
  }
  if (msg.status === 'streaming' && msg.pausedAt) {
    const note = el('div', 'reply-note', '已暂停');
    if ((!view.text || msg.web) && !msg.building) note.append(thinkingTime(c, view, msg));
    view.node.append(note);
    view.status = note;
  } else if (msg.status === 'streaming' && msg.web) {
    view.status = webStatus(c, view, msg);
    view.node.append(view.status);
  } else if (msg.status === 'streaming' && (msg.building || !msg.blocks.some(b => b.type !== 'tool'))) {
    const wait = el(
      'div', msg.building ? 'wait building' : 'wait',
      msg.building ? '正在绘制 · ' + msg.building : msg.effort === 'off' ? '等待回答…' : '思考中...',
    );
    if (msg.building) {
      const progress = msg.progress ? ' · ' + msg.progress.toLocaleString('zh-CN') + ' 字符' : '';
      wait.append(el('small', '', '生成中' + progress));
    } else wait.append(thinkingTime(c, view, msg));
    view.node.append(wait);
    view.status = wait;
  } else if (msg.status === 'done' && view.sources.size) {
    // Allow the final scheduled text update to finish before deciding whether a list is needed.
    if (view.scheduled) requestAnimationFrame(() => showSourceFallback(view));
    else showSourceFallback(view);
  } else if (msg.status === 'error' || msg.status === 'stopped') {
    const stopped = msg.status === 'stopped';
    const warning = stopped
      ? el('div', 'reply-note', '已打断')
      : el('div', 'problem-box', msg.error || '回答中断。');
    const retry = el('button', '', stopped ? '重新生成' : '重试');
    retry.onclick = run(async () => {
      const original = c.messages[c.messages.indexOf(msg) - 1];
      if (original?.role !== 'user') return;
      const { text, images } = userContent(original);
      await send(c, text, findVisual(c, original.target), { images });
    });
    warning.append(retry);
    view.node.append(warning);
    view.status = warning;
  }
  if (msg === c.messages.at(-1)) {
    updatePet();
    updateWeb();
  }
}
function userContent(msg) {
  return {
    text: msg.blocks.find((block) => block.type === 'text')?.text || '',
    images: msg.blocks.filter((block) => block.type === 'image'),
  };
}
function render(c, msg) {
  const node = el('article', 'message ' + msg.role);
  const view = { node, msg, disposers: [], sources: new Map(), panels: new Map() };
  views.set(msg.id, view);
  conversation.append(node);
  if (msg.role === 'user') {
    if (msg.target_title) node.append(el('small', '', '↳ ' + msg.target_title));
    const { text, images } = userContent(msg);
    if (images.length) {
      const row = messageImages(c.id, images);
      if (images.length === 1) row.querySelector('img').onload = scrollDown;
      node.append(row);
    }
    if (text) node.append(el('div', 'user-text', text));
  } else {
    for (const b of msg.blocks) addBlock(c, view, b);
    status(c, msg, view);
  }
}
function findVisual(c, id) {
  if (!id) return null;
  return c.messages.flatMap((m) => m.blocks).find((b) => b.type === 'visual' && b.id === id);
}
async function* events(response) {
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.trim()) yield JSON.parse(line);
      if (done) break;
    }
    if (buffer.trim()) yield JSON.parse(buffer);
  } finally {
    reader.releaseLock();
  }
}
async function send(c, prompt, target, { typed = false, images = [] } = {}) {
  if (c.busy || c.deleted) return;
  c.stream = c.busy = true;
  history();
  updateForm();
  let msg,
    ended = false;
  try {
    const payload = {
      chat: c.id, prompt, target: target?.id, state: target?.state,
      model: selectedModel, effort: selectedEffort, mode, web: canUseWeb(),
    };
    if (images.length) payload.images = await Promise.all(images.map(imagePayload));
    if (c.deleted) return;
    const response = await request('/chat', payload, true);
    delete payload.images;
    for await (const e of events(response)) {
      if (c.deleted || closed) return;
      if (e.type === 'start') {
        msg = e.message;
        Object.assign(c, e.chat);
        c.messages.push(e.user, msg);
        if (typed) {
          if (c === current && input.value.trim() === prompt) input.value = '';
          if (c.draft.trim() === prompt) c.draft = '';
          if (images.length) c.images = c.images.filter((file) => !images.includes(file));
          if (c.ref === target) c.ref = null;
        }
        if (current === c) {
          document.body.classList.add('talking');
          autoscroll = true;
          render(c, e.user);
          render(c, msg);
          updateForm();
          scrollDown();
        }
        history();
        continue;
      }
      if (!msg) throw Error('未收到消息编号。');
      const view = views.get(msg.id);
      if (e.type === 'text' || e.type === 'building' || e.type === 'visual') msg.web = null;
      if (e.type === 'control') {
        msg.pausedAt = e.pausedAt;
        msg.pausedMs = e.pausedMs;
        msg.web = e.web;
        if (current === c) updateControls();
        history();
      } else if (e.type === 'web') {
        msg.web = e.web;
        msg.building = '';
        if (e.web.phase === 'failed') lastWebFailed = true;
        if (e.web.phase === 'reading' || e.web.phase === 'empty') lastWebFailed = false;
      } else if (e.type === 'building') {
        msg.building = e.title;
        msg.progress = 0;
      } else if (e.type === 'progress') {
        msg.progress = e.size;
      } else if (e.type === 'text') {
        const tail = msg.blocks.at(-1);
        if (tail?.type === 'text') {
          tail.text += e.text;
          if (view && view.scheduled !== view.text) {
            const text = view.text;
            view.scheduled = text;
            requestAnimationFrame(() => {
              drawText(text, tail.text, view.sources);
              if (view.scheduled === text) view.scheduled = null;
              scrollDown();
            });
          }
        } else {
          msg.blocks.push(e);
          if (view) addBlock(c, view, e);
        }
      } else if (e.type === 'ui_delta' || e.type === 'ui_end') {
        const block = msg.blocks.at(-1);
        if (block?.id !== e.id || !block.ui) throw Error('界面内容顺序错误。');
        if (e.type === 'ui_delta') {
          block.ui.push(...e.nodes);
          view?.panels.get(e.id)?.sync(true);
          continue;
        }
        msg.liveUI = null;
        view?.panels.get(e.id)?.sync(false);
      } else if (e.type === 'tool' || e.type === 'visual' || e.type === 'sources') {
        if (e.type === 'visual') {
          msg.building = '';
          if (e.ui) msg.liveUI = e.id;
        }
        msg.blocks.push(e);
        if (view) addBlock(c, view, e);
      } else if (e.type === 'done' || e.type === 'error' || e.type === 'stopped') {
        ended = true;
        msg.status = e.type;
        msg.error = e.error;
      }
      if (view) {
        // Once the first text has replaced the wait indicator, only the text changes.
        if (e.type !== 'sources' && (e.type !== 'text' || view.status)) status(c, msg, view);
        scrollDown();
      }
      if (ended) break;
    }
    if (!ended) throw Error('连接已中断，请重试。');
  } catch (e) {
    if (c.deleted) return;
    if (msg) {
      msg.status = 'error';
      msg.error = e.message;
      const view = views.get(msg.id);
      if (view) status(c, msg, view);
    } else toast(e.message);
  } finally {
    c.busy = c.stream = false;
    if (!c.deleted && !closed) {
      history();
      if (current === c) {
        updateForm();
        if (!msg || msg.status === 'error') companion?.play('oops');
        scrollDown();
      }
    }
  }
}
const isQuit = () => input.value.trim().toLowerCase() === '/quit';
let closed = false;
function closePage() {
  if (closed) return;
  closed = true;
  sessionStorage.removeItem('soyagent02.access');
  window.close();
  // 有些浏览器只允许脚本关闭由脚本打开的窗口。
  const note = el('div', '', 'Soybean agent 服务已关闭，可以关闭此标签页。');
  note.id = 'closed';
  for (const view of views.values()) clearTimeout(view.thinkingTimer);
  document.body.hidden = false;
  document.body.replaceChildren(note);
  document.title = 'Soybean agent · 已关闭';
}
async function watchShutdown() {
  while (!closed) {
    try {
      if ((await api('watch')).closed) closePage();
    } catch {
      if (!closed) $('saved').textContent = '聊天服务已断开';
      return;
    }
  }
}
async function command(question) {
  const [name, value, ...extra] = question.toLowerCase().split(/\s+/);
  if (name === '/quit') {
    await api('quit');
    closePage();
    return;
  }
  if (name === '/clear') return newChat();
  if (name === '/mode') {
    if (value && (!Object.hasOwn(config.modes, value) || extra.length)) throw Error('此设备不支持该权限模式。');
    mode = value || mode;
    toast('当前权限模式 ' + config.modes[mode]);
    return;
  }
  if (name === '/model' || name === '/effort') {
    const model = config.models.find(m => m.id === selectedModel);
    const choices = name === '/model' ? config.models.map(m => m.id) : model.efforts;
    if (!value) return toast(name + ' ' + choices.join(' | '));
    if (extra.length || !choices.includes(value)) throw Error('可选值为 ' + choices.join(' | '));
    if (name === '/model') chooseModel(value);
    else chooseEffort(value);
    toast(selectedModel + ' · ' + selectedEffort);
    return;
  }
  const lines = name === '/tools'
    ? Object.entries(config.tools[mode]).filter(([k]) => canUseWeb() || !k.startsWith('Exa')).map(([k,v]) => k + ' · ' + v.join(', '))
    : ['/help   查看命令', '/tools   查看工具', '/model   切换模型', '/effort   调整推理强度',
       '/mode   ' + Object.keys(config.modes).join(' | ') + '（当前 ' + config.modes[mode] + '）',
       ...(config.local ? ['/image   读取图片路径，也可用 @路径 附加文件'] : []),
       '/clear   新建对话', '/quit   关闭页面并停止整个服务'];
  const dialog = $('edit');
  dialog.onclose = null;
  $('edit-heading').textContent = name === '/tools' ? '可用工具' : '命令';
  $('edit-text').style.whiteSpace = 'pre-line';
  $('edit-text').textContent = lines.join('\n');
  $('edit-name').hidden = $('edit-name').disabled = true;
  $('confirm').hidden = true;
  const back = dialog.querySelector('[value="cancel"]');
  back.textContent = '关闭';
  dialog.onclose = () => {
    back.textContent = '取消';
    $('confirm').hidden = false;
    $('edit-text').style.whiteSpace = '';
    input.focus();
  };
  dialog.showModal();
}
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const question = input.value.trim();
  if (isQuit() || (config && /^(?:\/|\/help|\/tools|\/clear|\/(?:mode|model|effort)(?:\s+.*)?)$/i.test(question))) {
    input.value = '';
    updateForm();
    run(() => command(question))();
    return;
  }
  const images = activeDraft().images.slice();
  if ((!question && !images.length) || current?.busy) return;
  run(async () => {
    const c = current || (await newChat());
    if (!current || current !== c) return;
    await send(c, question, c.ref, { typed: true, images });
  })();
});
async function start() {
  const data = config = await api('index');
  mode = data.mode;
  watchShutdown();
  webAccess = data.web || { available: false, reason: '重启聊天服务后可使用联网功能' };
  updateWeb();
  if (data.efforts) setupModels(data);
  else toast('请重启聊天服务以启用推理滑条和生成控制。');
  for (const info of data.chats) chatData(info);
  const active = chats.get(data.selected);
  if (active) await openChat(active);
  else activate(null);
  if (data.image_limits) setupImages(data.image_limits, activeDraft, updateForm);
  for (const c of chats.values()) if (c.busy) poll(c);
}
start().catch((e) => {
  webAccess = { available: false, reason: '聊天服务未连接' };
  updateWeb();
  toast(e.message);
  $('saved').textContent = '聊天服务未连接';
});
