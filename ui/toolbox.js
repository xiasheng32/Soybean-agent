import { actions } from './activity.js';
import { el, icon, toast } from './ui.js';

const states = {
  available: ['可用', 'ready'],
  restricted: ['受限', 'muted'],
  readOnly: ['只读', 'muted'],
  fullAccess: ['完全控制', 'ready'],
  checking: ['检查中', 'muted'],
  configured: ['已配置', 'ready'],
  optional: ['未设密钥', 'muted', 'Exa 的密钥为可选项，可按需尝试连接。'],
  authorized: ['已授权', 'ready'],
  unauthorized: ['待授权', 'notice'],
  refresh: ['待刷新', 'muted', '调用时会尝试刷新授权。'],
  expired: ['授权过期', 'notice', '请在服务端重新授权 Notion。'],
  connected: ['已连接', 'live'],
  offline: ['已离线', 'muted'],
  unknown: ['状态未知', 'muted', '暂时无法读取配置，请稍后刷新。'],
};
const shapes = { skill: 'page', custom: 'toolbox', operations: 'terminal', exa: 'globe', notion: 'page' };
const customLabels = {
  generate_image: '文生图', generate_video: '文生视频', convert_live_photo: '实况照片转换',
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

export function setupToolbox(config, getMode, api, prepareDialog, applySkill) {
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
  const registered = new Set(Object.values(config.tools.full || config.tools.qa).flat());
  const remote = new Set(services.flatMap(([, service]) => Object.keys(service.tools)));
  const customNames = new Set(config.custom_tools ?? Object.keys(customLabels));
  const custom = [], operations = [];
  for (const name of registered) {
    if (remote.has(name)) continue;
    const list = customNames.has(name) || name === 'show_table' ? custom : operations;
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
  const preset = config.media && readPreset(config.media);
  const presets = preset && presetForm(config.media, preset);
  const skills = (config.skills || []).map(skill => {
    const item = group('skill', skill.title, []);
    item.skill = skill;
    item.button.querySelector('.tool-count')?.remove();
    item.status.remove();
    item.button.append(el('span', 'skill-id', '$' + skill.name));
    document.getElementById('tools-skills').append(item.button);
    return item;
  });
  const categories = {
    mcp: groups.filter(item => item.key in config.mcp),
    skills,
    local: groups.filter(item => !(item.key in config.mcp)),
  };
  const tabs = [...panel.querySelectorAll('[data-tab]')];
  for (const tab of tabs) {
    const key = tab.dataset.tab;
    const count = key === 'local' ? custom.length + operations.length : categories[key].length;
    tab.append(el('span', '', String(count)));
    tab.onclick = () => selectTab(key);
  }
  if (!skills.length) document.getElementById('tools-skills').append(el('p', 'tool-hint', '暂无已安装的技能。'));

  const online = el('div', 'tool-hint');
  if (config.local) document.getElementById('tools-mcp').append(online);
  const login = el('button', 'notion-login', '授权 Notion');
  login.type = 'button';
  login.onclick = async () => {
    login.disabled = true;
    login.textContent = '请在浏览器中完成授权…';
    try {
      await api('notion-login');
      toast('Notion 已授权');
    } catch (error) {
      toast(error.message);
    } finally {
      login.disabled = false;
      login.textContent = '授权 Notion';
      await refresh();
    }
  };
  let snapshot = {};
  function render() {
    if (!panel.isConnected) return; // 退出页面后，之前发起的状态查询仍可能返回。
    online.hidden = !snapshot.online;
    online.textContent = snapshot.online || '';
    const mode = getMode();
    document.getElementById('tools-mode').textContent = [config.modes[mode], config.user_no].filter(Boolean).join(' · ');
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
      const restriction = restricted ? '灰色项仅在「完全控制」模式下可用。' : '';
      hint.textContent = [note, restriction].filter(Boolean).join(' ');
      if (key === 'notion' && ['unauthorized', 'expired'].includes(state)) {
        if (config.local) hint.append(login);
        else hint.textContent = '请在本机网页完成授权。';
      }
      hint.hidden = !hint.textContent;
      for (const { name, row } of rows) row.classList.toggle('restricted', !allowed.has(name));
    }
  }
  async function refresh() {
    if (refreshButton.disabled) return;
    refreshButton.disabled = true;
    try {
      snapshot = await api('mcp');
    } catch {
      snapshot = {};
    } finally {
      refreshButton.disabled = false;
      render();
    }
  }
  let selected, category;
  function show(item, focus = false) {
    selected?.button.setAttribute('aria-expanded', 'false');
    selected = item;
    menu.hidden = compact.matches && !!item;
    back.hidden = !menu.hidden;
    detail.hidden = !item;
    contents.replaceChildren();
    if (!item) return;
    item.button.setAttribute('aria-expanded', 'true');
    document.getElementById('tools-title').textContent = item.title;
    if (item.skill) {
      const {name, description} = item.skill;
      const use = el('button', 'skill-use', '使用此技能');
      use.onclick = () => {
        panel.close();
        applySkill(name);
      };
      const body = el('div', 'skill-body', item.body || '正在读取技能…');
      contents.append(el('p', 'skill-desc', description), use, body);
      if (!item.body) api('skill', { name }).then(data => {
        body.textContent = item.body = data.body;
      }).catch(error => { body.textContent = error.message; });
    } else {
      if (item.key === 'custom' && presets) contents.append(presets);
      contents.append(item.hint, item.list);
    }
    contents.scrollTop = 0;
    if (focus) (menu.hidden ? back : detail).focus({ preventScroll: true });
  }
  function selectTab(key, forceDetail = false) {
    category = key;
    for (const tab of tabs) {
      const active = tab.dataset.tab === key;
      tab.setAttribute('aria-pressed', String(active));
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    menu.scrollTop = 0;
    show(!compact.matches || forceDetail ? categories[key][0] : null);
  }
  for (const item of [...groups, ...skills]) {
    item.button.onclick = () => show(item, true);
    item.button.onkeydown = event => {
      if (event.key === 'ArrowRight') show(item, true);
    };
  }
  back.onclick = () => {
    const button = selected.button;
    show(null);
    button.focus({ preventScroll: true });
  };
  panel.oncancel = event => {
    if (!menu.hidden) return;
    event.preventDefault();
    back.click();
  };
  detail.onkeydown = event => {
    if (event.key !== 'ArrowLeft' || event.target.closest('select')) return;
    if (menu.hidden) back.click();
    else selected.button.focus();
  };
  compact.addEventListener('change', () => {
    if (panel.open) show(selected || categories[category][0]);
  });
  function open(key) {
    prepareDialog();
    snapshot = Object.fromEntries(services.map(([id]) => [id, 'checking']));
    render();
    panel.showModal();
    selectTab(key, key === 'local');
    toggle.setAttribute('aria-expanded', 'true');
    refresh();
  }
  toggle.onclick = () => open('mcp');
  closeButton.onclick = () => panel.close();
  panel.onclose = () => {
    if (panel.open || !panel.isConnected) return;
    toggle.setAttribute('aria-expanded', 'false');
    if (!toggle.getClientRects().length && document.activeElement === document.body)
      document.getElementById('sidebar-toggle').focus({preventScroll: true});
  };
  refreshButton.onclick = refresh;
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  toggle.disabled = false;
  const shortcut = document.getElementById('media-settings');
  shortcut.hidden = !preset;
  shortcut.onclick = () => open('local');
  return { preset };
}

const presetKey = 'soyagent02.kling';
function readPreset(media) {
  try {
    const saved = JSON.parse(localStorage.getItem(presetKey));
    if (typeof saved?.image === 'string' && typeof saved.video === 'string'
        && Object.hasOwn(media.image, saved.image) && Object.hasOwn(media.video, saved.video)
        && media.durations.includes(saved.duration)) {
      return {image: saved.image, video: saved.video, duration: saved.duration};
    }
  } catch { /* 隐私模式中保留本页设置。 */ }
  return { ...media.defaults };
}

function presetForm(media, preset) {
  const box = el('section', 'media-presets');
  const money = cents => '¥' + (cents / 100).toFixed(2);
  const total = el('output');
  const note = el('p', 'preset-note');
  function update() {
    total.textContent = '有声视频预计 ' + money(media.video[preset.video] * preset.duration);
  }
  function setting(key, label, choices) {
    const row = el('label', '', label);
    const select = el('select');
    select.id = 'preset-' + key;
    for (const [value, text] of choices) select.add(new Option(text, value));
    select.value = preset[key];
    select.onchange = () => {
      preset[key] = key === 'duration' ? Number(select.value) : select.value;
      update();
      try {
        localStorage.setItem(presetKey, JSON.stringify(preset));
        note.textContent = '已保存到当前浏览器';
      } catch { note.textContent = '设置仅在当前页面生效'; }
    };
    row.append(select);
    box.append(row);
  }
  box.append(el('h4', '', '图片与视频预设'));
  setting('image', media.imageName, Object.entries(media.image).map(([r, price]) => [r, r + ' · ' + money(price) + '/张']));
  setting('video', media.videoName, Object.entries(media.video).map(([r, price]) => [r, r + ' · ' + money(price) + '/秒']));
  setting('duration', '视频时长', media.durations.map(n => [n, n + ' 秒']));
  update();
  box.append(total, el('p', '', '画幅由模型决定，明确指定的参数优先。价格为千问平台生成原价，不含提示词增强费用。'), note);
  return box;
}
