import { el, icon, tool, toast, setupPicker, modeInfo } from './ui.js';
import { imageGallery, generatedMedia, imagePayload, messageImages, setupImages, showDraftImages } from './attachments.js';
import { answerText, saveDraft, syncClarification } from './clarification.js';
import { linkCitations, rememberSources, showSourceFallback } from './citations.js';
import { activityFor } from './activity.js';
import { duration, syncTodos } from './tasks.js';
import { setupCodeBlocks, highlightCode } from './code.js';
import { setupCompletions } from './completions.js';
import { dataTable, tableView } from './data-table.js';
import { setupLibrary } from './library.js';
import { setupMath } from './math.js';
import { setupHome } from './home.js';

// 本机凭据按浏览器来源（含端口）隔离，服务器重启后旧凭据失效。
const accessKey = 'soyagent02.access';
const loopback = location.hostname === '127.0.0.1';
let access = '';
if (loopback) {
  access = location.hash.slice(1);
  if (!access) {
    try { access = localStorage.getItem(accessKey) || ''; } catch {}
  }
}
if (location.hash) window.history.replaceState(null, '', location.pathname);
let config, mode, plugins;
const $ = (id) => document.getElementById(id);
const form = $('form'),
  input = $('prompt'),
  welcomePlaceholder = input.dataset.welcome,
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
setupCodeBlocks(md, conversation, () => plugins?.importSkill);
md.renderer.rules.link_open = (tokens, i, options, env, self) => {
  tokens[i].attrSet('target', '_blank');
  tokens[i].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, i, options);
};
setupMath(md);
for (const b of document.querySelectorAll('[data-icon]')) b.prepend(icon(b.dataset.icon));

function setMode(id) {
  mode = id;
  const toggle = $('mode-toggle');
  const { icon: shape, description } = modeInfo[id];
  toggle.replaceChildren(icon(shape), config.modes[id]);
  toggle.title = description;
  toggle.setAttribute('aria-label', '权限模式 ' + config.modes[id] + '，' + description);
  for (const option of $('mode-panel').children) {
    option.setAttribute('aria-pressed', String(option.dataset.mode === id));
  }
  plugins?.refreshMode();
  completions.refresh();
}

function setupModes() {
  const allModes = config.modes;
  const panel = $('mode-panel'), toggle = $('mode-toggle'), picker = $('mode-picker');
  const { open, close } = setupPicker('mode', () => {
    panel.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });
  picker.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || toggle.disabled) return;
    event.preventDefault();
    if (panel.inert) return open();
    const buttons = [...panel.children];
    const next = buttons.indexOf(document.activeElement) + (event.key === 'ArrowUp' ? -1 : 1);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (next + buttons.length) % buttons.length;
    buttons[index].focus({ preventScroll: true });
  });
  function sync() {
    if (closed) return;
    close();
    config.modes = narrow.matches || mobileKeyboard.matches ? {qa: allModes.qa} : allModes;
    const fixed = Object.keys(config.modes).length === 1;
    toggle.disabled = fixed;
    panel.replaceChildren();
    if (!fixed) for (const [id, name] of Object.entries(config.modes)) {
      const option = el('button');
      option.type = 'button';
      option.dataset.mode = id;
      option.title = modeInfo[id].description;
      option.append(icon(modeInfo[id].icon), name, icon('check'));
      option.onclick = () => {
        setMode(id);
        close(true);
      };
      panel.append(option);
    }
    // 切到窄屏后降为 Ask。恢复宽屏时不自动重新授予写权限。
    setMode(Object.hasOwn(config.modes, mode) ? mode : 'qa');
    picker.hidden = false;
  }
  mode = config.mode;
  sync();
  narrow.addEventListener('change', sync);
  mobileKeyboard.addEventListener('change', sync);
}

let selectedModel, selectedEffort, chooseEffort, chooseModel;
function setupModel() {
  const slider = $('effort'),
    picker = $('effort-picker'),
    toggle = $('effort-toggle'),
    panel = $('effort-panel'),
    stops = $('effort-stops'),
    names = { off: 'Off', low: 'Low', high: 'High', max: 'Max' };
  const preferences = new Map();
  let levels, dots, pointer = null;
  for (const model of config.models) {
    const option = el('button');
    option.type = 'button';
    option.dataset.model = model.id;
    const label = el('span', '', model.label);
    option.append(label, icon('check'));
    option.onclick = () => {
      chooseModel(model);
      closePicker(true);
    };
    $('model-options').append(option);
  }
  function showSelection() {
    slider.step = '1';
    slider.value = levels.indexOf(selectedEffort);
    $('effort-value').textContent = names[selectedEffort];
    toggle.setAttribute('aria-label', '切换模型和推理强度，当前 ' + $('model').textContent + '，' + names[selectedEffort]);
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
    preferences.set(selectedModel, selectedEffort);
    closePicker(restoreFocus);
    try {
      localStorage.setItem('soyagent02.effort.' + selectedModel, selectedEffort);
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
    } else if (e.target === slider && e.key === 'Tab' && !e.shiftKey) {
      commit();
    }
  };
  chooseModel = (model) => {
    selectedModel = model.id;
    levels = model.efforts;
    let saved = preferences.get(model.id);
    try {
      localStorage.setItem('soyagent02.model', model.id);
      saved ??= localStorage.getItem('soyagent02.effort.' + model.id);
    } catch {}
    selectedEffort = levels.includes(saved) ? saved : model.effort;
    $('model').textContent = toggle.title = model.label;
    $('model-short').textContent = model.label.replace(/^DeepSeek-/, '').replace(/-\d{4}$/, '').replace('-', ' ');
    for (const option of $('model-options').children) {
      option.setAttribute('aria-pressed', String(option.dataset.model === model.id));
    }
    dots = levels.map(() => el('i'));
    slider.max = levels.length - 1;
    stops.replaceChildren(...dots);
    showSelection();
    updateContext();
  };
  let savedModel;
  try { savedModel = localStorage.getItem('soyagent02.model'); } catch {}
  chooseModel(config.models.find(m => m.id === savedModel) || config.models.find(m => m.id === config.model));
}

// 和服务端使用相同的草稿估算规则。草稿只在本地计数，未提交的内容不发给模型。
function contextK(value) {
  if (value > 0 && value < 52) return '<0.1k';
  return Number((value / 1024).toFixed(1)) + 'k';
}

function updateContext() {
  const info = current?.context || config?.context;
  if (!info || !selectedModel) return;
  const model = config.models.find(m => m.id === selectedModel);
  const limit = model.context_window || info.limit;
  const text = input.value.trim();
  let chars = 0;
  for (const ch of text) chars += ch.charCodeAt(0) <= 127 ? 1 : 2;
  const images = current?.clarifyDraft ? 0 : activeDraft().images.length;
  const draft = Math.ceil(chars * 0.3) + images * info.image;
  const used = info.used + draft;
  const percent = Math.min(100, used * 100 / limit);
  const display = percent > 0 && percent < 0.1 ? '<0.1' : String(+percent.toFixed(1));
  const ring = $('context-ring');
  const measured = info.measured && !draft;
  ring.hidden = false;
  ring.setAttribute('aria-valuenow', percent.toFixed(3));
  $('context-arc').setAttribute('stroke-dasharray', percent + ' 100');
  $('context-arc').style.opacity = used ? '1' : '0';
  const label = display + '%';
  const tokens = contextK(used) + ' / ' + contextK(limit);
  $('context-percent').textContent = label;
  $('context-tokens').textContent = tokens;
  ring.setAttribute('aria-valuetext', '上下文已用 ' + label + '，' + (measured || !used ? '' : '约 ') + tokens);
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
function prepareDialog() {
  if (narrow.matches) drawer(false);
  for (const player of conversation.querySelectorAll('video')) player.pause();
}
const library = setupLibrary(api, prepareDialog);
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
    waiting: [],
    busy: !!info.busy,
    draft: '',
    images: [],
    deleted: false,
    stream: false,
  };
  chats.set(c.id, c);
  return c;
}
const jumpLatest = $('jump-latest');
const reduceScrollMotion = matchMedia('(prefers-reduced-motion: reduce)');
let scrollFrame = 0, jump = null;
const nearLatest = () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY <= 36;
function syncJumpButton() {
  const hidden = !document.body.classList.contains('talking') || !!jump || nearLatest();
  if (jumpLatest.hidden === hidden) return;
  jumpLatest.hidden = hidden;
  updatePet();
}

function scrollDown() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(now => {
    scrollFrame = 0;
    if (autoscroll && document.body.classList.contains('talking')) {
      // The target moves while new text, images or a clarification are arriving.
      const bottom = document.documentElement.scrollHeight - window.innerHeight;
      if (jump) {
        const t = Math.max(0, (now - jump.start) / 220);
        if (t < 1) {
          window.scrollTo(0, bottom - (bottom - jump.from) * (1 - t) ** 3);
          scrollDown();
          return;
        }
        jump = null;
      }
      window.scrollTo(0, bottom);
    }
    syncJumpButton();
  });
}
function followLatest(animate = false) {
  autoscroll = true;
  jump = animate && !reduceScrollMotion.matches ? {from: window.scrollY, start: performance.now()} : null;
  if (!jumpLatest.hidden) {
    jumpLatest.hidden = true;
    updatePet();
  }
  scrollDown();
}
jumpLatest.onclick = () => followLatest(true);
for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
  window.addEventListener(type, () => {
    if (!jump) return;
    jump = null;
    autoscroll = false;
    syncJumpButton();
  }, {passive: true});
}
const chatSize = new ResizeObserver(scrollDown);
chatSize.observe(conversation);
chatSize.observe(jumpLatest.parentElement);
window.addEventListener('resize', scrollDown);
// Keep the control under the pointer when new UI or prose arrives underneath it.
for (const type of ['pointerdown', 'keydown', 'input']) {
  conversation.addEventListener(type, (e) => {
    if (e.target.closest('.activity, .data-table')) autoscroll = false;
  });
}
window.addEventListener('scroll', () => {
  if (jump) return;
  autoscroll = nearLatest();
  syncJumpButton();
}, {passive: true});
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
  setSidebarOpen(open);
  closeMenu();
}
setSidebarOpen(!narrow.matches);
sidebarToggle.onclick = () => drawer(sidebarToggle.getAttribute('aria-expanded') !== 'true');
$('shade').onclick = () => drawer(false);
function setupSidebarResize() {
  const grip = $('sidebar-resize');
  const key = 'soyagent02.sidebarWidth';
  const defaultWidth = narrow.matches ? 272 : 232;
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
  setSidebarOpen(!narrow.matches);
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
  $('edit-text').textContent = remove ? '您确定要删除此对话吗？' : '';
  $('confirm').title = remove
    ? '将删除“' + c.title + '”中的消息和上传的图片。资料空间中的生成文件会保留。此操作无法撤销。'
    : '';
  $('confirm').textContent = remove ? '删除' : '保存';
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

// Keep the companion beside the composer so live status fits on one line.
// Historical messages and background conversations never get their own timers.
const pet = $('chat-pet'), greeting = pet.parentElement;
let companion, enteredHome = false;
const homepage = setupHome(input, action => companion?.play(action), updateForm);
for (const event of ['focus', 'blur']) input.addEventListener(event, () => {
  if (pet.parentElement === greeting) updatePet();
});
function updatePet() {
  const msg = streamingReply(current);
  const last = current?.messages?.at(-1);
  const home = current?.messages?.length ? $('pet-dock') : greeting;
  if (pet.parentElement !== home) home.prepend(pet);
  let pose = 'idle';
  if (msg?.pausedAt) pose = 'sleep';
  else if (msg?.clarification) pose = 'listen';
  else if (msg?.web?.phase === 'web_search' || msg?.web?.phase === 'web_fetch') pose = 'browse';
  else if (msg?.web?.phase === 'reading') pose = 'inspect';
  else if (msg?.phase === 'thinking') pose = 'think';
  else if (msg?.blocks.length) pose = 'write';
  else if (msg) pose = msg.effort === 'off' ? 'wait' : 'computer';
  else if (current?.busy) pose = 'wait';
  else if (activeDraft().images.length) pose = 'photo';
  else if (input.value) pose = 'listen';
  else if (last?.role === 'assistant' && last.status === 'done') pose = jumpLatest.hidden ? 'skate' : 'sit';
  else if (home === greeting) pose = document.activeElement === input ? 'peek' : 'wave';
  companion?.set(pose);
  if (home !== greeting) enteredHome = false;
  else if (homepage.visible && companion && !enteredHome) {
    enteredHome = true;
    // newChat focuses the composer immediately after activation.
    queueMicrotask(() => { if (homepage.visible) homepage.enter(); });
  }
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
  const appending = !!(active && msg && !msg.clarification && (input.value.trim() || current.images.length));
  $('send').hidden = active && !msg?.clarification && !appending;
  $('interrupt').hidden = $('queue-label').hidden = !appending;
  $('interrupt').disabled = !!current?.enqueuing || !!msg?.pendingAction;
  form.classList.toggle('appending', appending);
  $('generation-actions').hidden = !$('send').hidden;
  $('stop-extra').hidden = !active || $('send').hidden;
  $('stop-extra').disabled = !msg || !!msg.pendingAction;
  $('mention').hidden = !config?.local || !!msg?.clarification;
  $('send').parentElement.classList.toggle('busy', active);
  pause.disabled = $('stop').disabled = !msg || !!msg.pendingAction;
  pause.hidden = !active || !!msg?.clarification;
  if (pause.classList.contains('resume') !== paused) {
    pause.classList.toggle('resume', paused);
    pause.replaceChildren(icon(paused ? 'resume' : 'pause'), paused ? '继续输出' : '暂停输出');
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
$('stop').onclick = $('stop-extra').onclick = () => controlReply('stop');
$('interrupt').onclick = () => {
  if (streamingReply(current) && !$('interrupt').disabled)
    run(() => enqueue(current, input.value.trim(), current.images.slice(), true))();
};
const more = setupPicker('more', () => {
  $('more-panel').querySelector('button:not([hidden]):enabled')?.focus({preventScroll: true});
});
$('more-panel').addEventListener('click', event => {
  if (event.target.closest('button')) more.close(true);
});
$('mention').onclick = () => {
  more.close();
  input.focus();
  const space = /\S$/.test(input.value.slice(0, input.selectionStart));
  input.setRangeText(space ? ' @' : '@', input.selectionStart, input.selectionEnd, 'end');
  input.dispatchEvent(new Event('input', {bubbles: true}));
};

let renderedQueue;
function renderQueue() {
  const waiting = current?.waiting;
  if (renderedQueue === waiting) return;
  renderedQueue = waiting;
  const box = $('question-queue');
  box.hidden = !waiting?.length;
  box.replaceChildren();
  const c = current;
  for (const [i, item] of (waiting || []).entries()) {
    const row = el('div', 'queued-question');
    row.setAttribute('role', 'listitem');
    const text = [item.text, item.images ? item.images + ' 张图片' : ''].filter(Boolean).join(' · ');
    const title = el('span', 'queued-text', text);
    title.title = text;
    row.append(el('span', 'queued-number', String(i + 1)), title);
    for (const [action, label] of [['promote', '插队'], ['dequeue', '移除']]) {
      const button = el('button', 'queue-' + action);
      button.type = 'button';
      button.title = action === 'promote' ? '打断当前回答，优先回答这条问题' : '从队列中移除';
      button.setAttribute('aria-label', label + '第 ' + (i + 1) + ' 条排队问题');
      button.append(action === 'promote' ? label : icon('close'));
      button.onclick = run(async () => {
        button.disabled = true;
        try {
          const result = await api(action, {chat: c.id, item: item.id});
          if (!c.stream && c.busy) c.waiting = result.waiting;
          if (current === c) renderQueue();
        } finally {
          button.disabled = false;
        }
      });
      row.append(button);
    }
    box.append(row);
  }
}

// 预测属于一条已经结束的回答，永远不写入草稿或待发送的消息。
let composing = false;
const mobileKeyboard = matchMedia('(pointer: coarse)');
function predictionShortcut() {
  if (!input.classList.contains('predicting')) return;
  input.setAttribute('aria-keyshortcuts', mobileKeyboard.matches ? 'Space Tab' : 'Tab');
  input.title = mobileKeyboard.matches ? '按空格键填入预测消息' : '按 Tab 填入预测消息';
}
mobileKeyboard.addEventListener('change', predictionShortcut);
function canPredict(c) {
  const last = c?.messages?.at(-1);
  return last?.role === 'assistant' && last.status === 'done' && !c.deleted && !c.clearing
    && !c.busy && !c.enqueuing && !c.waiting?.length && !c.clarifyDraft;
}
function emptyDraft(c) {
  return !c.images.length && (c === current ? !input.value && !composing : !c.draft);
}
function dismissPrediction(c) {
  if (!c?.prediction) return;
  c.prediction.controller.abort();
  c.prediction = null;
}
async function predictNext(c) {
  if (!canPredict(c) || !emptyDraft(c) || c.prediction) return;
  const prediction = {id: c.messages.at(-1).id, controller: new AbortController()};
  c.prediction = prediction;
  try {
    const result = await api('predict', {chat: c.id, message: prediction.id}, {signal: prediction.controller.signal});
    if (closed || c.prediction !== prediction) return;
    prediction.text = result.message;
    if (c === current) updateForm();
  } catch {
    // 预测失败不打断回答，也不重复请求。
    if (c.prediction === prediction) c.prediction = null;
  }
}

function fitPrompt() {
  form.classList.remove('long-prediction');
  input.style.height = 'auto';
  if (input.classList.contains('predicting') && input.scrollHeight > input.clientHeight + 1) {
    form.classList.add('long-prediction');
  }
  if (input.value || input.classList.contains('predicting')) input.style.height = Math.min(192, input.scrollHeight) + 'px';
}
let promptWidth;
new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === promptWidth) return;
  promptWidth = entry.contentRect.width;
  fitPrompt();
}).observe(input);

function updateForm() {
  const pending = streamingReply(current)?.clarification;
  homepage.sync(!current?.messages?.length && !current?.busy, activeDraft().images.length > 0);
  if (pending) completions.close();
  syncClarification(current, pending, updateForm);
  updateContext();
  syncTodos(streamingReply(current));
  updateControls();
  renderQueue();
  updatePet();
  const draft = activeDraft();
  const reply = draft.clarifyDraft;
  if (!reply && !input.value.trim()) draft.imageSuggestion = null;
  showDraftImages(draft, updateImages, previewPhoto);
  if (config?.image_limits) $('add-image').disabled = !!reply;
  $('attachments').hidden = !draft.images.length || !!reply;
  input.readOnly = !!reply?.sending;
  if (reply) input.maxLength = 3600;
  else input.removeAttribute('maxlength');
  input.setAttribute('aria-label', reply ? '补充回答' : '输入问题');
  $('send').title = reply ? '提交补充，继续回答' : form.classList.contains('appending') ? '排队发送' : '发送';
  $('send').setAttribute('aria-label', $('send').title);
  if (current?.prediction && (!canPredict(current) || current.messages.at(-1)?.id !== current.prediction.id)) {
    dismissPrediction(current);
  }
  const predicted = current?.prediction && emptyDraft(current) ? current.prediction.text : '';
  input.classList.toggle('predicting', !!predicted);
  if (predicted) {
    predictionShortcut();
  } else {
    input.removeAttribute('aria-keyshortcuts');
    input.removeAttribute('title');
  }
  $('send').disabled = reply ? reply.sending || !answerText(reply)
    : ((current?.enqueuing || current?.clearing || (current?.busy && !streamingReply(current))) && !isQuit())
      || (!input.value.trim() && !draft.images.length);
  if (reply?.choice) input.placeholder = '可补充细节，或直接发送所选答案…';
  else if (reply) input.placeholder = pending.options.length && !reply.collapsed
    ? '选择上方选项，或直接输入回答…' : '请输入你的回答…';
  else if (draft.images.length) input.placeholder = '问问图片内容，或描述想生成的画面…';
  else if (current?.busy) input.placeholder = '继续提问，默认排队发送…';
  else input.placeholder = predicted || (current?.messages?.length ? '输入消息…' : homepage.placeholder || welcomePlaceholder);
  fitPrompt();
}
function updateImages() {
  updateForm();
  completions.refresh();
}
function activate(c) {
  if (current !== c) {
    companion?.reset();
    homepage.reset();
  }
  if (current) saveDraft(current);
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
  followLatest();
}
async function openChat(c) {
  const id = ++navigation;
  if (c === current) {
    if (narrow.matches) drawer(false);
    return;
  }
  const response = await api('open', { chat: c.id });
  if (id !== navigation || c.deleted) return;
  if (!c.stream) {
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
  let delay = 1200;
  try {
    while (!closed && c.busy && !c.deleted && !c.stream) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (closed || c.deleted || c.stream) break;
      let response;
      try {
        response = await api('open', { chat: c.id, select: false, message: streamingReply(c)?.id });
        delay = 1200;
      } catch (e) {
        if (e.status && e.status < 500) throw e;
        delay = Math.min(10000, delay * 2);
        continue;
      }
      if (closed || c.deleted || c.stream || !c.busy) break;
      if (response.message) {
        const prev = streamingReply(c), next = response.message;
        if (prev?.id !== next.id) continue;
        const changed = prev.pausedAt !== next.pausedAt || prev.clarification?.id !== next.clarification?.id;
        c.waiting = response.waiting;
        c.context = next.context || c.context;
        if (current !== c || !applyCheckpoint(c, next)) {
          c.messages[c.messages.length - 1] = next;
          if (current === c) activate(c);
        }
        if (changed) history();
        continue;
      }
      c.updated = response.chat.updated;
      c.context = response.chat.context;
      c.waiting = response.chat.waiting;
      const last = response.messages.at(-1);
      c.busy = last?.status === 'streaming';
      if (current !== c || !applyCheckpoint(c, last)) {
        c.messages = response.messages;
        if (current === c) activate(c);
      }
      history();
      if (!c.busy) void predictNext(c);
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
    c.context = config.context;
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
          c.images = initialDraft.images;
          c.imageSuggestion = initialDraft.imageSuggestion;
          initialDraft.images = [];
          initialDraft.imageSuggestion = null;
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
input.addEventListener('compositionstart', () => {
  composing = true;
  if (current?.prediction) updateForm();
});
input.addEventListener('compositionend', () => {
  composing = false;
  if (current?.prediction && !input.value) updateForm();
});
// 手机软键盘可能只发送文本输入事件，或将 keydown 报为 229。
function mobileSpace(event) {
  return mobileKeyboard.matches && event.inputType === 'insertText' && event.data === ' '
    && !event.isComposing && !composing;
}
input.addEventListener('beforeinput', event => {
  if (!event.cancelable || !mobileSpace(event)) return;
  if (completions.fillImagePrompt() || fillPrediction()) event.preventDefault();
});
input.addEventListener('input', event => {
  // 某些软键盘无法取消 beforeinput，仅在原草稿末尾恰好多出一个空格时采纳。
  if (mobileSpace(event) && !completions.fillImagePrompt(true)) fillPrediction(true);
  updateForm();
  homepage.reactToReference();
});
const completions = setupCompletions(input, () => ({
  config, mode, model: selectedModel, draft: activeDraft(), preset: plugins?.preset, disabled: composing || !!current?.clarifyDraft,
}), prefix => api('files', { prefix }), loadImagePrompt);

function fillPrediction(spaceInserted = false) {
  if (!input.classList.contains('predicting') || !current?.prediction?.text || !canPredict(current)
      || current.images.length || composing || input.value !== (spaceInserted ? ' ' : '')) return false;
  input.focus({preventScroll: true});
  input.setRangeText(current.prediction.text, 0, input.value.length, 'end');
  dismissPrediction(current);
  if (!spaceInserted) input.dispatchEvent(new Event('input', {bubbles: true}));
  return true;
}
input.addEventListener('keydown', (e) => {
  if (completions.handleKey(e, mobileKeyboard.matches)) return;
  if (current?.prediction && emptyDraft(current) && !e.isComposing && e.keyCode !== 229
      && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === 'Escape') {
      dismissPrediction(current);
      updateForm();
      e.preventDefault();
      return;
    }
    if ((e.key === 'Tab' || (mobileKeyboard.matches && e.key === ' ')) && fillPrediction()) {
      e.preventDefault();
      return;
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!$('send').disabled) form.requestSubmit();
  }
});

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
function addBlock(view, b) {
  if (['text', 'archive', 'media', 'table', 'gallery'].includes(b.type)) view.activity?.finish();
  if (b.type === 'tool' && ['show_table', 'show_images'].includes(b.name) && !b.failed) return;
  if (['tool', 'clarified', 'progress'].includes(b.type)) {
    activityFor(view).add(b);
  } else if (b.type === 'sources') {
    rememberSources(view, b.items);
  } else if (b.type === 'text') {
    const text = el('div', 'markdown');
    drawText(text, b.text, view.sources);
    view.text = text;
    view.node.append(text);
  } else if (b.type === 'table') {
    const figure = dataTable(b);
    linkCitations(figure, view.sources);
    view.node.append(figure);
  } else if (b.type === 'gallery') {
    const gallery = imageGallery(view.chat, b, scrollDown, view.webImageLinks);
    linkCitations(gallery, view.sources);
    view.node.append(gallery);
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
    timer.textContent = duration(elapsed);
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
  view.node.classList.toggle('reply-done', msg.status === 'done');
  if (view.status) {
    clearTimeout(view.thinkingTimer);
    view.status.remove();
    view.status = null;
  }
  if (msg.status !== 'streaming' || msg.phase === 'writing') view.activity?.finish();
  else if (view.activity?.working && (msg.clarification || msg.pausedAt)) {
    if (view.activity.latest) view.activity.summarize();
    else view.activity.finish();
  }
  if (msg.status === 'streaming' && msg.clarification) {
    const note = el('div', 'reply-note', '等待你补充信息');
    view.node.append(note);
    view.status = note;
  } else if (msg.status === 'streaming' && msg.pausedAt) {
    const note = el('div', 'reply-note', '已暂停');
    if (!view.text || msg.web) note.append(thinkingTime(c, view, msg));
    view.node.append(note);
    view.status = note;
  } else if (msg.status === 'streaming' && msg.web?.name) {
    view.status = activityFor(view).live(msg.web, thinkingTime(c, view, msg));
  } else if (msg.status === 'streaming' && msg.web) {
    view.status = webStatus(c, view, msg);
    view.node.append(view.status);
  } else if (msg.status === 'streaming' && msg.phase !== 'writing') {
    const phase = msg.phase === 'thinking' && msg.effort !== 'off' ? '思考中'
      : msg.phase === 'preparing' ? '准备调用工具' : msg.blocks.length ? '继续处理' : '等待响应';
    if (view.activity?.working) {
      view.status = view.activity.live({phaseLabel: phase, phase: msg.phase}, thinkingTime(c, view, msg));
    } else {
      const wait = el('div', 'wait phase-status');
      const label = el('span', '', phase);
      label.setAttribute('role', 'status');
      wait.append(label, thinkingTime(c, view, msg));
      view.node.append(wait);
      view.status = wait;
    }
  } else if (msg.status === 'done' && view.sources.size) {
    // Allow the final scheduled text update to finish before deciding whether a list is needed.
    if (view.scheduled) requestAnimationFrame(() => showSourceFallback(view, scrollDown));
    else showSourceFallback(view, scrollDown);
  } else if (msg.status === 'error' || msg.status === 'stopped') {
    const stopped = msg.status === 'stopped';
    const warning = stopped
      ? el('div', 'reply-note', msg.error || '已打断')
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
  if (msg === c.messages.at(-1)) {
    updatePet();
    syncTodos(streamingReply(current));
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
  const view = { node, msg, chat: c.id, sources: new Map(), webImageLinks: new Set() };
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
  } catch (e) {
    // A broken connection can end partway through a JSON line. Once the turn
    // has started, send() will follow that same turn through snapshots.
    if (!(e instanceof TypeError || e instanceof SyntaxError || e.name === 'AbortError')) throw e;
  } finally {
    reader.releaseLock();
  }
}
async function draftPayload(prompt, images, signal) {
  const payload = {prompt};
  if (plugins?.preset) payload.preset = { ...plugins.preset };
  if (images.length) {
    // Keep only one full-size photo conversion in memory on mobile.
    payload.images = [];
    for (const image of images) {
      signal?.throwIfAborted();
      payload.images.push(await imagePayload(image, config.image_limits.edge));
    }
  }
  return payload;
}
async function loadImagePrompt(prompt, images, signal) {
  const payload = await draftPayload(prompt, images, signal);
  signal.throwIfAborted();
  const result = await api('image-prompt', payload, {signal});
  return typeof result.prompt === 'string' ? result.prompt.trim() : '';
}
async function questionPayload(c, prompt, images) {
  const payload = {chat: c.id, model: selectedModel, effort: selectedEffort, mode};
  return Object.assign(payload, await draftPayload(prompt, images));
}
function clearSubmitted(c, prompt, images) {
  if (c === current && !c.clarifyDraft && input.value.trim() === prompt) input.value = '';
  if (c.draft.trim() === prompt) c.draft = '';
  c.imageSuggestion = null;
  if (images.length) c.images = c.images.filter(file => !images.includes(file));
}
async function enqueue(c, prompt, images, interrupt) {
  if (c.enqueuing || c.deleted) return;
  c.enqueuing = true;
  updateForm();
  try {
    const payload = await questionPayload(c, prompt, images);
    if (closed || c.deleted) return;
    const result = await api('enqueue', {...payload, interrupt});
    if (result.idle) {
      // 上一轮在上传附件期间已经结束。等它落屏后直接发送，避免丢失这次输入。
      if (c.stream) await c.finished;
      if (c.busy && !c.stream) {
        const snapshot = await api('open', {chat: c.id, select: false});
        Object.assign(c, snapshot.chat, { messages: snapshot.messages });
        c.busy = !!streamingReply(c);
        if (current === c) activate(c);
      }
      if (c.busy) return toast('已有新的回答开始，请再次发送。');
      if (!closed && !c.deleted) void send(c, prompt, {typed: true, images, payload});
      return;
    }
    clearSubmitted(c, prompt, images);
    if (!c.stream && c.busy) c.waiting = result.waiting;
  } finally {
    c.enqueuing = false;
    if (current === c) updateForm();
  }
}
async function send(c, prompt, { typed = false, images = [], payload } = {}) {
  if (c.busy || c.clearing || c.deleted) return;
  dismissPrediction(c);
  c.stream = c.busy = true;
  let finish;
  c.finished = new Promise(resolve => { finish = resolve; });
  history();
  updateForm();
  let msg, ended = false, reconnect = false;
  try {
    payload ??= await questionPayload(c, prompt, images);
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
          clearSubmitted(c, prompt, images);
          typed = false;
        }
        if (current === c) {
          document.body.classList.add('talking');
          render(c, e.user);
          render(c, msg);
          updateForm();
          followLatest();
        }
        history();
        continue;
      }
      if (!msg) throw Error('未收到消息编号。');
      if (e.type === 'queue') {
        c.waiting = e.waiting;
        if (c === current) {
          renderQueue();
          scrollDown();
        }
        continue;
      }
      if (e.context) {
        c.context = e.context;
        if (current === c) updateContext();
      }
      if (e.type === 'context') continue;
      if (e.type === 'thinking_time') {
        // Older servers count these blocks in their recovery snapshots.
        msg.blocks.push(e);
        continue;
      }
      const view = views.get(msg.id);
      if (e.type === 'text') {
        msg.web = null;
        msg.phase = 'writing';
      }
      if (['progress', 'tool', 'clarified'].includes(e.type)) msg.phase = 'waiting';
      if (e.type === 'todo') {
        msg.todos = e.items;
      } else if (e.type === 'control') {
        const controlsChanged = msg.pausedAt !== e.pausedAt || msg.clarification?.id !== e.clarification?.id;
        msg.pausedAt = e.pausedAt;
        msg.pausedMs = e.pausedMs;
        msg.clarification = e.clarification;
        msg.web = e.web;
        msg.phase = e.phase;
        if (controlsChanged) {
          if (current === c) updateForm();
          history();
        }
      } else if (e.type === 'phase') {
        msg.phase = e.phase;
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
      } else if (['tool', 'sources', 'clarified', 'media', 'table', 'gallery', 'progress'].includes(e.type)) {
        msg.blocks.push(e);
        if (view) addBlock(view, e);
        if (e.type === 'media') library.refresh();
      } else if (e.type === 'done' || e.type === 'error' || e.type === 'stopped') {
        ended = !e.more;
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
    if (!ended && !msg) throw Error('连接已中断，请重试。');
    reconnect = !ended;
  } catch (e) {
    if (closed || c.deleted) return;
    if (msg) {
      msg.status = 'error';
      msg.error = e.message;
      const view = views.get(msg.id);
      if (view) status(c, msg, view);
    } else toast(e.message);
  } finally {
    c.stream = false;
    c.busy = reconnect;
    finish();
    if (!c.deleted && !closed) {
      if (reconnect) poll(c);
      history();
      if (current === c) {
        updateForm();
        if (!msg || msg.status === 'error') companion?.play('oops');
        scrollDown();
      }
      if (ended && msg.status === 'done') void predictNext(c);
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
  closed = true;
  if (serviceClosed) watcher?.abort();
  else leavePage();
  watcher = null;
  access = '';
  if (loopback) { try { localStorage.removeItem(accessKey); } catch {} }
  // A queued dialog close event must not restore focus after the page has exited.
  $('edit').onclose = null;
  window.close();
  // 有些浏览器只允许脚本关闭由脚本打开的窗口。
  const note = el('div', '', serviceClosed ? 'SoyBuddy 服务已关闭，可以关闭此标签页。' : '已退出当前页面，可以关闭此标签页。');
  note.id = 'closed';
  for (const view of views.values()) clearTimeout(view.thinkingTimer);
  document.body.hidden = false;
  document.body.replaceChildren(note);
  document.title = serviceClosed ? 'SoyBuddy · 已关闭' : 'SoyBuddy · 已退出';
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
      if (error.status === 401 || error.status === 403) {
        $('connection-notice').textContent = '登录已失效，请刷新页面重新连接';
        return;
      }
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
  if (name === '/mode') {
    const aliases = { '问答模式': 'qa', '完全控制': 'full' };
    const selected = Object.keys(config.modes).find(id =>
      id === value || id === aliases[value] || config.modes[id].toLowerCase() === value);
    if (value && (!selected || extra.length)) throw Error('此设备不支持该权限模式。');
    if (selected) setMode(selected);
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
    if (name === '/effort') chooseEffort(selection);
    else chooseModel(selection);
    toast($('model').textContent + ' · ' + $('effort-value').textContent);
    return;
  }
}
form.addEventListener('submit', (e) => {
  e.preventDefault();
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
      answer })
      .catch((error) => {
        reply.sending = false;
        if (current === c && c.clarifyDraft === reply) {
          updateForm();
          toast(error.message);
        }
      });
    return;
  }
  if (question === '/') return;
  if (isQuit() || (config && /^(?:\/clear|\/(?:mode|model|effort)(?:\s+.*)?)$/i.test(question))) {
    input.value = '';
    updateForm();
    run(() => command(question))();
    return;
  }
  if (/^\/[a-z]+(?:\s|$)/i.test(question)) {
    return toast('未知命令，输入 / 可补全命令。');
  }
  const images = activeDraft().images.slice();
  if (!question && !images.length) return;
  if (c?.busy) {
    if (streamingReply(c)) run(() => enqueue(c, question, images, false))();
    return;
  }
  run(async () => {
    const c = current || (await newChat());
    if (!current || current !== c) return;
    await send(c, question, { typed: true, images });
  })();
});
async function start() {
  const data = config = await api('index');
  if (loopback && data.local && access) {
    try { localStorage.setItem(accessKey, access); } catch {}
  }
  if (closed) return;
  $('library-open').disabled = false;
  setupModes();
  watchShutdown();
  if (data.mcp) {
    try {
      const { setupToolbox } = await import('./toolbox.js');
      plugins = setupToolbox(data, () => mode, api, prepareDialog, (name, example) => {
        if (current?.clarifyDraft) return toast('请先回答当前追问。');
        const head = input.value.match(/^\$([a-z0-9-]+)(?:\s|$)/);
        const old = head && data.skills.some(s => s.name === head[1]) ? head[0].length : 0;
        input.value = '$' + name + ' ' + [example, input.value.slice(old)].filter(Boolean).join('\n');
        input.focus();
        input.dispatchEvent(new Event('input', {bubbles: true}));
      });
    } catch {
      $('tools-toggle').disabled = false;
      $('tools-toggle').onclick = () => toast('插件未能加载，请刷新页面重试。');
    }
  } else {
    $('tools-toggle').disabled = false;
    $('tools-toggle').onclick = () => toast('请重启网页服务以查看插件。');
  }
  if (data.models) setupModel();
  else toast('请重启聊天服务以启用推理滑条和生成控制。');
  for (const info of data.chats) chatData(info);
  const active = chats.get(data.selected);
  if (active) await openChat(active);
  else activate(null);
  if (data.image_limits) setupImages(data.image_limits, activeDraft, updateImages);
  for (const c of chats.values()) if (c.busy) poll(c);
}
start().catch((e) => {
  if (closed) return;
  toast(e.message);
  input.placeholder = '连接失败，请刷新页面重试';
  $('connection-notice').textContent = '聊天服务未连接';
});
