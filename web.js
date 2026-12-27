import { el, icon, tool, toast, setupPicker } from './ui.js';
import { setupStarters } from './starters.js';
import { setupDictation } from './dictation.js';
import { generatedMedia, imagePayload, messageImages, setupImages, showDraftImages } from './attachments.js';
import { answerText, saveDraft, syncClarification } from './clarification.js';
import { linkCitations, rememberSources, showSourceFallback } from './citations.js';
import { activityFor } from './activity.js';
import { setupCodeBlocks, highlightCode } from './code.js';
import { commands, setupCompletions } from './completions.js';
import { setupLibrary } from './library.js';

// 链接中的凭据只在当前标签页使用，不进入请求地址或来源头。
let access = location.hash.slice(1) || sessionStorage.getItem('soyagent02.access') || '';
if (location.hash) {
  window.history.replaceState(null, '', location.pathname);
  sessionStorage.setItem('soyagent02.access', access);
}
let config, mode, toolbox;
const $ = (id) => document.getElementById(id);
const form = $('form'),
  input = $('prompt'),
  welcomePlaceholder = input.placeholder,
  conversation = $('conversation');
const narrow = matchMedia('(max-width:760px)');
const chats = new Map(),
  views = new Map();
let current = null,
  menu = null,
  navigation = 0,
  autoscroll = true,
  creating = null;
const initialDraft = { images: [] };
const activeDraft = () => current || initialDraft;
const md = window.markdownit({ html: false, linkify: true, breaks: true }).disable('image');
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
setupCodeBlocks(md, conversation);
md.renderer.rules.link_open = (tokens, i, options, env, self) => {
  tokens[i].attrSet('target', '_blank');
  tokens[i].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, i, options);
};
// Keep dollar prices out of KaTeX without touching code or paired math delimiters.
md.renderer.rules.text = (tokens, i) => {
  const text = md.utils.escapeHtml(tokens[i].content);
  if (!text.includes('$')) return text;
  return text.replace(/\$\$.*?\$\$|\$[^\s$](?:[^$]*?[^\s$])?\$(?!\d)|\$(\d[\d,]*(?:\.\d+)?)/g,
    (match, price) => price ? '<span>' + match + '</span>' : match);
};
for (const b of document.querySelectorAll('[data-icon]')) b.prepend(icon(b.dataset.icon));

let selectedModel, selectedEffort, chooseModel, chooseEffort;
function setupEffort(defaultModel) {
  const slider = $('effort'),
    picker = $('effort-picker'),
    toggle = $('effort-toggle'),
    panel = $('effort-panel'),
    stops = $('effort-stops'),
    names = { off: 'Off', low: 'Low', high: 'High', xhigh: 'XHigh', max: 'Max' };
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
        if (saved === 'max' && levels.includes('xhigh')) saved = 'xhigh';
      }
    } catch {
      // Keep separate preferences in memory when localStorage is unavailable.
    }
    // Both models previously used High for the old platform-default setting.
    if (saved === 'default') saved = 'high';
    selectedEffort = levels.includes(saved) ? saved : model.effort;
    preferences.set(modelId, selectedEffort);
    slider.max = levels.length - 1;
    dots = levels.map(() => el('i'));
    stops.replaceChildren(...dots);
    showSelection();
  };
}

function setupModels(data) {
  const models = data.models;
  const panel = $('model-panel'), toggle = $('model-toggle');
  const configureEffort = setupEffort(data.model);
  const buttons = new Map();
  const { close: closePicker } = setupPicker('model', () => {
    buttons.get(selectedModel)?.focus({ preventScroll: true });
  });
  function selectModel(model, persist = false) {
    selectedModel = model.id;
    $('model').textContent = model.label;
    toggle.title = '选择下条消息使用的模型 · ' + model.label;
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
  chooseModel = (model) => selectModel(model, true);
  for (const model of models) {
    const button = el('button', '', model.label);
    button.type = 'button';
    button.title = model.label;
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
    // Use the server preference when browser storage is unavailable.
  }
  const preferred = models.find((model) => model.id === saved);
  selectModel(preferred || models.find((model) => model.id === data.model), !!saved && !preferred);
}

async function request(path, data = {}, stream = false, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soybean': access },
      body: JSON.stringify(data),
    });
  } catch (_) {
    throw Error('无法连接聊天服务，请确认服务正在运行。');
  }
  if (!response.ok) {
    const e = await response.json().catch(() => ({}));
    throw Object.assign(Error(e.error || '请求未完成，请重试。'), { status: response.status });
  }
  return stream ? response : response.json();
}
const api = (name, data, options) => request('/api/' + name, data, false, options);
const library = setupLibrary(api, () => {
  if (narrow.matches) drawer(false);
  for (const player of conversation.querySelectorAll('video')) player.pause();
});
async function previewPhoto(file) {
  const response = await request('/api/image-preview', { images: [await imagePayload(file)] }, true);
  return { blob: await response.blob(), photo: response.headers.get('X-Photo-Kind') };
}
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
    if (autoscroll) window.scrollTo(0, document.body.scrollHeight);
  });
}
// Follow the expanding panel only when the reader was already at the bottom.
new ResizeObserver(scrollDown).observe($('clarify'));
// Keep the control under the pointer when new UI or prose arrives underneath it.
for (const type of ['pointerdown', 'keydown', 'input']) {
  conversation.addEventListener(type, (e) => {
    if (e.target.closest('.activity')) autoscroll = false;
  });
}
window.addEventListener(
  'scroll',
  () => {
    autoscroll = window.innerHeight + scrollY >= document.documentElement.scrollHeight - 100;
  },
  { passive: true },
);
const sidebarToggle = $('sidebar-toggle');
function setSidebarOpen(open) {
  const overlay = narrow.matches && open;
  document.body.classList.toggle('drawer', overlay);
  document.body.classList.toggle('folded', !narrow.matches && !open);
  $('shade').hidden = !overlay;
  sidebarToggle.title = open ? '收起侧栏' : '打开侧栏';
  sidebarToggle.setAttribute('aria-label', sidebarToggle.title);
  sidebarToggle.setAttribute('aria-expanded', String(open));
}
function drawer(open) {
  if (closed) return;
  if (narrow.matches && open) voice.cancel();
  setSidebarOpen(open);
  closeMenu();
}
setSidebarOpen(!narrow.matches);
sidebarToggle.onclick = () => drawer(sidebarToggle.getAttribute('aria-expanded') !== 'true');
$('shade').onclick = () => drawer(false);
function setupSidebarResize() {
  const grip = $('sidebar-resize');
  const key = 'soyagent02.sidebarWidth';
  const defaultWidth = 272;
  let preferred = defaultWidth, width, min, max, drag;
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isInteger(saved) && saved > 0) preferred = saved;
  } catch {
    // 禁用本地存储时，本页仍可调整宽度。
  }
  function apply(value) {
    width = Math.max(min, Math.min(max, Math.round(value)));
    document.documentElement.style.setProperty('--sidebar', width + 'px');
    grip.setAttribute('aria-valuenow', width);
    grip.setAttribute('aria-valuetext', width + ' 像素');
  }
  function fit() {
    // 桌面给聊天区留出空间，抽屉模式保留右侧关闭区域。窗口变窄时不覆盖用户偏好。
    max = narrow.matches ? Math.min(360, innerWidth - 32) : Math.min(420, innerWidth - 450);
    min = Math.min(224, max);
    grip.setAttribute('aria-valuemin', min);
    grip.setAttribute('aria-valuemax', max);
    apply(preferred);
  }
  function save(value) {
    preferred = value;
    apply(preferred);
    try {
      localStorage.setItem(key, String(preferred));
    } catch {
      // 仅保留在当前页面。
    }
  }
  grip.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    e.preventDefault();
    drag = { id: e.pointerId, start: e.clientX, width };
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing-sidebar');
  };
  grip.onpointermove = e => {
    if (drag?.id === e.pointerId) apply(drag.width + e.clientX - drag.start);
  };
  grip.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    if (width !== drag.width) save(width);
    grip.releasePointerCapture(e.pointerId);
  };
  grip.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    document.body.classList.remove('resizing-sidebar');
    drag = null;
    apply(preferred);
  };
  grip.ondblclick = () => save(defaultWidth);
  grip.onkeydown = e => {
    const step = e.shiftKey ? 32 : 8;
    const values = { ArrowLeft: Math.max(min, width - step), ArrowRight: Math.min(max, width + step),
      Home: min, End: max, Enter: defaultWidth };
    if (!Object.hasOwn(values, e.key)) return;
    e.preventDefault();
    save(values[e.key]);
  };
  window.addEventListener('resize', fit);
  fit();
}
setupSidebarResize();
narrow.addEventListener('change', () => {
  if (closed) return;
  setSidebarOpen(!narrow.matches || !$('toolbox').inert);
});
function closeMenu() {
  menu?.remove();
  menu = null;
}
document.addEventListener('pointerdown', (e) => {
  if (!menu?.contains(e.target) && !e.target.closest('.more')) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (menu) closeMenu();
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
    const reply = streamingReply(c);
    item.classList.toggle('paused', !!(reply?.pausedAt || reply?.clarification));
    if (reply?.clarification) choose.title = '等待补充信息 · ' + c.title;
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
    ? '将删除“' + c.title + '”中的消息和上传的图片。资料空间中的生成文件会保留。此操作无法撤销。'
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
      Object.assign(c, info);
    } else {
      await api('delete', { chat: c.id });
      c.deleted = true;
      c.images = [];
      chats.delete(c.id);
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

let greetingTimer;
function updateGreeting() {
  clearTimeout(greetingTimer);
  if (document.hidden || closed) return;
  const now = new Date(), hour = now.getHours();
  const salutation = hour < 5 ? '凌晨好' : hour < 9 ? '早上好' : hour < 11 ? '上午好'
    : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const name = config?.greeting_name;
  $('greeting').textContent = name ? salutation + '，' + name : salutation;
  const nextHour = new Date(now);
  nextHour.setMinutes(60, 0, 0);
  greetingTimer = setTimeout(updateGreeting, nextHour - now);
}
document.addEventListener('visibilitychange', updateGreeting);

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
  else if (msg?.clarification) pose = 'listen';
  else if (msg?.web?.phase === 'web_search' || msg?.web?.phase === 'web_fetch') pose = 'browse';
  else if (msg?.web?.phase === 'reading') pose = 'inspect';
  else if (msg?.blocks.length) pose = 'write';
  else if (msg) pose = msg.effort === 'off' ? 'wait' : 'computer';
  else if (current?.busy) pose = 'wait';
  else if (last?.role === 'assistant' && last.status === 'done') pose = 'skate';
  else if (activeDraft().images.length) pose = 'photo';
  else if (voice.active || input.value) pose = 'listen';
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
  const msg = streamingReply(current),
    pause = $('pause'),
    paused = !!msg?.pausedAt;
  const active = !!current?.busy && !!selectedEffort && !isQuit();
  $('send').hidden = active && !msg?.clarification;
  $('generation-actions').hidden = !active;
  $('send').parentElement.classList.toggle('busy', active);
  pause.disabled = $('stop').disabled = !msg || !!msg.pendingAction;
  pause.hidden = !!msg?.clarification;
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
$('media-cancel').onclick = () => controlReply('stop');

const voice = setupDictation(input, updateForm);
function updateForm() {
  const pending = streamingReply(current)?.clarification;
  // Cancel against the old draft before syncClarification swaps in a different one.
  if (voice.active && pending?.id !== current?.clarifyDraft?.id) return voice.cancel();
  if (pending) completions.close();
  syncClarification(current, pending, updateForm);
  updateControls();
  updatePet();
  const draft = activeDraft();
  const reply = draft.clarifyDraft;
  showDraftImages(draft, updateForm, previewPhoto);
  if (config?.image_limits) $('add-image').disabled = !!reply || voice.active;
  $('voice-input').hidden = !!(current?.busy && !reply) || !!reply?.paid || !!reply?.sending;
  $('attachments').hidden = !draft.images.length || !!reply;
  input.readOnly = !!reply?.sending || voice.active;
  input.maxLength = reply ? 3600 : 20000;
  input.setAttribute('aria-label', reply ? '补充回答' : '输入问题');
  $('send').title = reply ? '提交补充，继续回答' : '发送';
  $('send').setAttribute('aria-label', $('send').title);
  input.style.height = 'auto';
  input.style.height = Math.min(192, input.scrollHeight) + 'px';
  $('send').disabled = voice.active || (reply ? reply.sending || !answerText(reply)
    : ((current?.busy || current?.clearing) && !isQuit()) || (!input.value.trim() && !draft.images.length));
  if (voice.active) input.placeholder = '请说话…';
  else if (reply?.paid) input.placeholder = '请在生成面板中确认参数和费用…';
  else if (reply?.choice) input.placeholder = '可补充细节，或直接发送所选答案…';
  else if (reply) input.placeholder = pending.options.length && !reply.collapsed
    ? '选择上方选项，或直接输入回答…' : '请输入你的回答…';
  else if (draft.images.length) input.placeholder = '你想了解图片中的什么？';
  else input.placeholder = current?.messages?.length ? '继续提问…' : welcomePlaceholder;
}
function activate(c) {
  voice.cancel();
  if (current !== c) companion?.reset();
  if (current) saveDraft(current);
  closeStarters();
  completions.close();
  closeMenu();
  if (narrow.matches) drawer(false);
  current = c;
  input.value = c?.clarifyDraft?.text ?? c?.draft ?? '';
  for (const view of views.values()) clearTimeout(view.thinkingTimer);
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
  voice.cancel();
  const response = await api('open', { chat: c.id });
  if (id !== navigation || c.deleted) return;
  if (!c.messages || (!c.stream && c.busy)) {
    Object.assign(c, response.chat);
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
  Object.assign(msg, { web: null, pausedAt: null, clarification: null }, state);
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], existing = msg.blocks[i];
    if (!existing) {
      msg.blocks.push(block);
      addBlock(view, block);
      if (block.type === 'media') library.refresh();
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
    while (!closed && c.busy && !c.deleted && !c.stream) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (closed || c.deleted || c.stream) break;
      const response = await api('open', { chat: c.id, select: false });
      if (closed || c.deleted || c.stream) break;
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
    if (!closed && !c.deleted) toast(e.message);
  } finally {
    c.polling = false;
  }
}
async function clearChat(c) {
  if (!c?.messages?.length) return toast('当前对话没有记录');
  if (c.clearing) return;
  c.clearing = true;
  updateForm();
  try {
    await api('clear', { chat: c.id });
    c.messages = [];
    if (current === c) {
      activate(c);
      input.focus();
      toast('已清空当前对话记录');
    }
  } finally {
    c.clearing = false;
    if (current === c) updateForm();
  }
}
async function newChat() {
  voice.cancel();
  if (creating) return creating;
  const id = ++navigation;
  if (current?.messages?.length === 0 && !current.busy && !current.manual && current.title === '新对话') {
    if (narrow.matches) drawer(false);
    input.focus();
    return current;
  }
  creating = api('new')
    .then((info) => {
      // Reuse the local draft and attachments when the server selects an existing chat.
      const c = chats.get(info.id) ?? chatData(info);
      c.messages ??= [];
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
input.addEventListener('input', updateForm);
const completions = setupCompletions(input, () => ({
  config, disabled: !!current?.clarifyDraft || voice.active,
}), (prefix, images) => api('files', { prefix, images }));
input.addEventListener('keydown', (e) => {
  if (completions.handleKey(e)) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!$('send').disabled) form.requestSubmit();
  }
});
let closeStarters;

// Keep old Markdown data readable as plain lists, including inline links and code.
function renderMarkdown(text) {
  const template = document.createElement('template');
  template.innerHTML = md.render(text);
  for (const table of template.content.querySelectorAll('table')) {
    const heading = el('strong'), list = el('ul');
    for (const row of table.rows) {
      const line = row.rowIndex === 0 ? heading : el('li');
      for (const cell of row.cells) {
        if (cell.cellIndex) line.append(' · ');
        if (cell.hasChildNodes()) line.append(...cell.childNodes);
        else line.append('—');
      }
      if (line !== heading) list.append(line);
    }
    table.replaceWith(heading, list);
  }
  return template.content;
}
function drawText(div, text, sources) {
  // Raw HTML stays escaped in Markdown. Math is local, untrusted and rendered as MathML.
  div.replaceChildren(renderMarkdown(text));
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
  highlightCode(div);
}
function addBlock(view, b) {
  if (['text', 'archive', 'media'].includes(b.type)) view.activity?.finish();
  if (b.type === 'tool' || b.type === 'clarified') {
    activityFor(view).add(b);
  } else if (b.type === 'sources') {
    rememberSources(view, b.items);
  } else if (b.type === 'text') {
    const text = el('div', 'markdown');
    drawText(text, b.text, view.sources);
    view.text = text;
    view.node.append(text);
  } else if (b.type === 'media') {
    view.node.append(generatedMedia(view.chat, b, scrollDown));
  } else if (b.type === 'archive') {
    view.node.append(el('div', 'reply-note', '历史图表 · ' + b.title));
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
  if (msg.status !== 'streaming') view.activity?.finish();
  if (view.status) {
    clearTimeout(view.thinkingTimer);
    view.status.remove();
    view.status = null;
  }
  if (msg.status === 'streaming' && msg.clarification) {
    const note = el('div', 'reply-note', msg.clarification.models ? '等待你确认生成参数和费用' : '等待你补充信息');
    view.node.append(note);
    view.status = note;
  } else if (msg.status === 'streaming' && msg.pausedAt) {
    const note = el('div', 'reply-note', '已暂停');
    if (!view.text || msg.web) note.append(thinkingTime(c, view, msg));
    view.node.append(note);
    view.status = note;
  } else if (msg.status === 'streaming' && (msg.web?.name || view.activity?.working)) {
    const activity = activityFor(view);
    activity.refresh(msg.web);
    const live = el('div', 'activity-live');
    live.append(thinkingTime(c, view, msg));
    activity.head.prepend(live);
    view.status = live;
  } else if (msg.status === 'streaming' && msg.web) {
    view.status = webStatus(c, view, msg);
    view.node.append(view.status);
  } else if (msg.status === 'streaming' && !msg.blocks.some(b => b.type === 'text' || b.type === 'media')) {
    const wait = el('div', 'wait', msg.effort === 'off' ? '等待回答…' : '思考中...');
    wait.append(thinkingTime(c, view, msg));
    view.node.append(wait);
    view.status = wait;
  } else if (msg.status === 'done' && view.sources.size) {
    // Allow the final scheduled text update to finish before deciding whether a list is needed.
    if (view.scheduled) requestAnimationFrame(() => showSourceFallback(view, scrollDown));
    else showSourceFallback(view, scrollDown);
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
      await send(c, text, { images });
    });
    warning.append(retry);
    view.node.append(warning);
    view.status = warning;
  }
  if (msg === c.messages.at(-1)) updatePet();
}
function userContent(msg) {
  return {
    text: msg.blocks.find((block) => block.type === 'text')?.text || '',
    images: msg.blocks.filter((block) => block.type === 'image'),
  };
}
function render(c, msg) {
  const node = el('article', 'message ' + msg.role);
  const view = { node, msg, chat: c.id, sources: new Map() };
  views.set(msg.id, view);
  conversation.append(node);
  if (msg.role === 'user') {
    const { text, images } = userContent(msg);
    if (images.length) {
      const row = messageImages(c.id, images);
      if (images.length === 1) row.querySelector('img').onload = scrollDown;
      node.append(row);
    }
    if (text) node.append(el('div', 'user-text', text));
  } else {
    for (const b of msg.blocks) addBlock(view, b);
    status(c, msg, view);
  }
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
async function send(c, prompt, { typed = false, images = [] } = {}) {
  if (c.busy || c.clearing || c.deleted) return;
  c.stream = c.busy = true;
  history();
  updateForm();
  let msg,
    ended = false;
  try {
    const payload = {
      chat: c.id, prompt,
      model: selectedModel, effort: selectedEffort, mode,
    };
    if (images.length) {
      // Keep only one full-size photo conversion in memory on mobile.
      payload.images = [];
      for (const image of images) payload.images.push(await imagePayload(image, config.image_limits.edge));
    }
    if (closed || c.deleted) return;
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
      if (e.type === 'text') msg.web = null;
      if (e.type === 'control') {
        msg.pausedAt = e.pausedAt;
        msg.pausedMs = e.pausedMs;
        msg.clarification = e.clarification;
        msg.web = e.web;
        if (current === c) updateForm();
        history();
      } else if (e.type === 'web') {
        msg.web = e.web;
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
          if (view) addBlock(view, e);
        }
      } else if (['tool', 'sources', 'clarified', 'media'].includes(e.type)) {
        msg.blocks.push(e);
        if (view) addBlock(view, e);
        if (e.type === 'media') library.refresh();
      } else if (e.type === 'done' || e.type === 'error' || e.type === 'stopped') {
        ended = true;
        msg.status = e.type;
        msg.clarification = null;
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
    if (closed || c.deleted) return;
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
let closed = false, watcher;
function leavePage() {
  if (!watcher) return;
  watcher.abort();
  watcher = null;
  // pagehide 可能紧接着卸载页面。保留同一浏览器其他标签页使用的 Cookie。
  api('leave', { page: config.page }, { keepalive: true }).catch(() => {});
}
function closePage(serviceClosed) {
  if (closed) return;
  voice.cancel();
  clearTimeout(greetingTimer);
  closed = true;
  if (serviceClosed) watcher?.abort();
  else leavePage();
  watcher = null;
  access = '';
  sessionStorage.removeItem('soyagent02.access');
  // A queued dialog close event must not restore focus after the page has exited.
  $('edit').onclose = null;
  window.close();
  // 有些浏览器只允许脚本关闭由脚本打开的窗口。
  const note = el('div', '', serviceClosed ? 'Soybean agent 服务已关闭，可以关闭此标签页。' : '已退出当前页面，可以关闭此标签页。');
  note.id = 'closed';
  for (const view of views.values()) clearTimeout(view.thinkingTimer);
  document.body.hidden = false;
  document.body.replaceChildren(note);
  document.title = serviceClosed ? 'Soybean agent · 已关闭' : 'Soybean agent · 已退出';
}
async function watchShutdown() {
  if (closed || watcher || !config) return;
  watcher = new AbortController();
  const { signal } = watcher;
  while (!signal.aborted) {
    try {
      const state = await api('watch', { page: config.page }, { signal });
      if (signal.aborted) return;
      if (state.closed) return closePage(true);
      $('connection-notice').textContent = '';
    } catch (error) {
      if (signal.aborted) return;
      $('connection-notice').textContent = '聊天服务已断开';
      if (error.status === 403) return;
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}
window.addEventListener('pagehide', leavePage);
window.addEventListener('pageshow', event => {
  if (event.persisted) watchShutdown();
});
async function command(question) {
  const [name, value, ...extra] = question.toLowerCase().split(/\s+/);
  if (name === '/quit') {
    if (!config?.local) return closePage(false);
    await api('quit');
    closePage(true);
    return;
  }
  if (name === '/clear') return clearChat(current);
  if (name === '/tools' && toolbox) return toolbox.open();
  if (name === '/mode') {
    if (value && (!Object.hasOwn(config.modes, value) || extra.length)) throw Error('此设备不支持该权限模式。');
    mode = value || mode;
    toast('当前权限模式 ' + config.modes[mode]);
    return;
  }
  if (name === '/model' || name === '/effort') {
    const model = config.models.find(m => m.id === selectedModel);
    const choices = name === '/model' ? config.models.map(m => m.label) : model.efforts;
    if (!value) return toast(name + ' ' + choices.join(' | '));
    const selection = name === '/model'
      ? config.models.find(m => m.id === value || m.label.toLowerCase() === value)
      : model.efforts.find(level => level === value);
    if (extra.length || !selection) throw Error('可选值为 ' + choices.join(' | '));
    if (name === '/model') chooseModel(selection);
    else chooseEffort(selection);
    toast($('model').textContent + ' · ' + $('effort-value').textContent);
    return;
  }
  const lines = name === '/tools'
    ? Object.entries(config.tools[mode]).map(([k,v]) => k + ' · ' + v.join(', '))
    : commands(config).map(([key, label]) => key + '   ' + label + (key === '/mode' ? '（当前 ' + config.modes[mode] + '）' : ''));
  if (name !== '/tools' && config.local) lines.push('@文件   引用工作目录中的文件或目录');
  if (name !== '/tools' && config.user_no) lines.push('\n我的用户号 ' + config.user_no);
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
  if (voice.active) return;
  completions.close();
  const question = input.value.trim();
  const c = current, reply = c?.clarifyDraft;
  if (c?.busy && question.toLowerCase() === '/clear') return toast('请先停止当前回答，再清空对话记录。');
  if (reply && !isQuit()) {
    const answer = answerText(reply);
    if (!answer || reply.sending) return;
    reply.sending = true;
    updateForm();
    api('control', { chat: c.id, message: streamingReply(c).id, action: 'clarify', id: reply.id,
      answer, duration: reply.duration, mediaModel: reply.model?.id, ratio: reply.ratio,
      audio: reply.audio, enhance: reply.enhance })
      .catch((error) => {
        reply.sending = false;
        if (current === c && c.clarifyDraft === reply) {
          updateForm();
          if ($('media-dialog').open) $('media-note').textContent = error.message;
          else toast(error.message);
        }
      });
    return;
  }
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
    await send(c, question, { typed: true, images });
  })();
});
async function start() {
  updateGreeting();
  const data = config = await api('index');
  if (closed) return;
  updateGreeting();
  $('library-open').disabled = false;
  closeStarters = setupStarters(input, updateForm, data);
  mode = data.mode;
  watchShutdown();
  if (data.mcp) {
    try {
      const { setupToolbox } = await import('./toolbox.js');
      toolbox = setupToolbox(data, () => mode, () => api('mcp'));
    } catch {
      $('tools-toggle').disabled = false;
      $('tools-toggle').onclick = () => command('/tools');
    }
  } else {
    $('tools-toggle').disabled = false;
    $('tools-toggle').onclick = () => toast('请重启网页服务以查看工具与 MCP 状态。');
  }
  if (data.models) setupModels(data);
  else toast('请重启聊天服务以启用推理滑条和生成控制。');
  for (const info of data.chats) chatData(info);
  const active = chats.get(data.selected);
  if (active) await openChat(active);
  else activate(null);
  if (data.image_limits) setupImages(data.image_limits, activeDraft, updateForm);
  $('voice-input').disabled = false;
  for (const c of chats.values()) if (c.busy) poll(c);
}
start().catch((e) => {
  if (closed) return;
  toast(e.message);
  $('connection-notice').textContent = '聊天服务未连接';
});
