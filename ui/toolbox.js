import { actions } from './activity.js';
import { el, icon } from './ui.js';

const states = {
  available: ['可用', 'ready'],
  restricted: ['受限', 'muted'],
  readOnly: ['只读', 'muted'],
  fullAccess: ['完全访问', 'ready'],
  checking: ['检查中', 'muted'],
  configured: ['已配置', 'ready'],
  optional: ['未设密钥', 'muted', 'Exa 的密钥为可选项，可按需尝试连接。'],
  missing: ['未配置', 'notice', '请在服务端配置高德地图密钥后重启服务。'],
  authorized: ['已授权', 'ready'],
  unauthorized: ['待授权', 'notice', '在服务端运行 python bot02.py --login-notion 完成授权。'],
  refresh: ['待刷新', 'muted', '调用时会尝试刷新授权。'],
  expired: ['授权过期', 'notice', '请在服务端重新授权 Notion。'],
  connected: ['已连接', 'live'],
  offline: ['已离线', 'muted'],
  unknown: ['状态未知', 'muted', '暂时无法读取配置，请稍后刷新。'],
};
const shapes = { custom: 'toolbox', operations: 'terminal', exa: 'globe', amap: 'pin', notion: 'page' };
const customLabels = {
  generate_image: '文生图', generate_video: '文生视频', generate_3d: '文生3D', convert_live_photo: '实况照片转换',
};

function group(key, title, tools) {
  const button = el('button', 'tool-group');
  button.type = 'button';
  button.setAttribute('aria-controls', 'tools-detail');
  button.setAttribute('aria-expanded', 'false');
  const status = el('span', 'tool-status');
  const hint = el('p', 'tool-hint');
  const list = el('ul');
  button.append(icon(shapes[key] || 'globe'), el('span', 'tool-name', title));
  if (key !== 'operations') button.append(el('span', 'tool-count', String(tools.length)));
  button.append(status, icon('chevron'));
  const rows = tools.map(([name, label]) => {
    const row = el('li');
    row.append(el('span', '', label), el('code', '', name));
    list.append(row);
    return { name, row };
  });
  return { key, title, button, status, hint, list, rows };
}

export function setupToolbox(config, getMode, readStatus) {
  const toggle = document.getElementById('tools-toggle');
  const panel = document.getElementById('toolbox');
  const closeButton = document.getElementById('tools-close');
  const refreshButton = document.getElementById('tools-refresh');
  const menu = panel.querySelector('.tools-menu');
  const detail = document.getElementById('tools-detail');
  const back = document.getElementById('tools-back');
  const contents = detail.querySelector('.tools-scroll');
  const compact = matchMedia('(max-width: 630px)');
  const services = Object.entries(config.mcp);
  // A tool such as maps_geo can appear in several groups. Count it only once.
  const registered = new Set(Object.values(config.tools.full || config.tools.qa).flat());
  const remote = new Set(services.flatMap(([, service]) => Object.keys(service.tools)));
  // Servers started before the catalog split only have one custom tool.
  const customNames = new Set(config.custom_tools ?? ['get_current_time']);
  const custom = [], operations = [];
  for (const name of registered) {
    if (remote.has(name)) continue;
    const list = customNames.has(name) ? custom : operations;
    list.push([name, customLabels[name] || actions[name] || name]);
  }
  const groups = [group('custom', '自定义工具', custom)];
  if (operations.length) groups.push(group('operations', '本地操作', operations));
  document.getElementById('tools-local').append(...groups.map(item => item.button));
  for (const [key, service] of services) {
    const item = group(key, service.name, Object.entries(service.tools));
    groups.push(item);
    document.getElementById('tools-mcp').append(item.button);
  }
  document.getElementById('tools-count').textContent = custom.length + ' 个工具 · ' + services.length + ' 个 MCP';
  toggle.title = '查看工具与 MCP';
  toggle.setAttribute('aria-label', '工具与 MCP，' + custom.length + ' 个自定义工具，' + services.length + ' 个 MCP 服务');

  let snapshot = {};
  function render() {
    const mode = getMode();
    document.getElementById('tools-mode').textContent = config.modes[mode];
    const allowed = new Set(Object.values(config.tools[mode]).flat());
    for (const { key, rows, status, hint } of groups) {
      const restricted = rows.some(({ name }) => !allowed.has(name));
      let state = snapshot[key];
      if (key === 'custom') state = restricted ? 'restricted' : 'available';
      if (key === 'operations') state = restricted ? 'readOnly' : 'fullAccess';
      if (key === 'exa' && !navigator.onLine) state = 'offline';
      const [text, tone, note] = states[state] || states.unknown;
      status.textContent = text;
      status.dataset.tone = tone;
      const restriction = restricted ? '灰色项仅限 Full Access 模式。' : '';
      hint.textContent = [note, restriction].filter(Boolean).join(' ');
      hint.hidden = !hint.textContent;
      for (const { name, row } of rows) row.classList.toggle('restricted', !allowed.has(name));
    }
  }
  async function refresh() {
    if (refreshButton.disabled) return;
    refreshButton.disabled = true;
    try {
      snapshot = await readStatus();
    } catch {
      snapshot = {};
    } finally {
      refreshButton.disabled = false;
      render();
    }
  }
  let selected, hoverTimer;
  function layout() {
    const single = compact.matches && !!selected;
    menu.hidden = single;
    back.hidden = !single;
    if (single) back.focus({ preventScroll: true });
  }
  function show(item, focusDetail = false) {
    clearTimeout(hoverTimer);
    if (panel.inert) return;
    if (selected !== item) {
      selected?.button.setAttribute('aria-expanded', 'false');
      selected = item;
      item.button.setAttribute('aria-expanded', 'true');
      document.getElementById('tools-title').textContent = item.title;
      contents.replaceChildren(item.hint, item.list);
      contents.scrollTop = 0;
      detail.hidden = false;
      layout();
    }
    if (focusDetail && !compact.matches) detail.focus({ preventScroll: true });
  }
  function hideDetail(restoreFocus = false) {
    clearTimeout(hoverTimer);
    if (!selected) return;
    const { button } = selected;
    selected = null;
    button.setAttribute('aria-expanded', 'false');
    detail.hidden = true;
    menu.hidden = false;
    if (restoreFocus) button.focus({ preventScroll: true });
  }
  for (const item of groups) {
    const { button } = item;
    button.onclick = () => show(item, true);
    button.onpointerenter = event => {
      if (compact.matches || event.pointerType !== 'mouse') return;
      // Allow diagonal movement from a group to its flyout across nearby rows.
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => show(item), selected ? 150 : 65);
    };
    button.onpointerleave = () => clearTimeout(hoverTimer);
    button.onkeydown = event => {
      if (event.key !== 'ArrowRight') return;
      event.preventDefault();
      show(item, true);
    };
  }
  back.onclick = () => hideDetail(true);
  compact.addEventListener('change', () => {
    clearTimeout(hoverTimer);
    if (!selected) return;
    layout();
    if (!compact.matches) selected.button.focus({ preventScroll: true });
  });
  function open() {
    if (!panel.inert) return;
    snapshot = Object.fromEntries(services.map(([key]) => [key, 'checking']));
    render();
    panel.inert = false;
    toggle.setAttribute('aria-expanded', 'true');
    panel.querySelector('.tools-scroll').scrollTop = 0;
    closeButton.focus({ preventScroll: true });
    refresh();
  }
  function close(restoreFocus = false) {
    if (panel.inert) return;
    hideDetail();
    panel.inert = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) (toggle.getClientRects().length ? toggle : document.getElementById('prompt')).focus({ preventScroll: true });
  }
  function dismiss(event) {
    if (event.target.id === 'sidebar-resize') return;
    if (!panel.contains(event.target) && !toggle.contains(event.target)) close();
  }
  toggle.onclick = () => panel.inert ? open() : close(true);
  closeButton.onclick = () => close(true);
  refreshButton.onclick = refresh;
  document.addEventListener('keydown', event => {
    if (panel.inert) return;
    const backKey = event.key === 'ArrowLeft' && selected && panel.contains(event.target);
    if (event.key !== 'Escape' && !backKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (selected) hideDetail(true);
    else close(true);
  }, true);
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  toggle.disabled = false;
  return { open };
}
