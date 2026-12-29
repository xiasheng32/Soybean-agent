import { actions } from './activity.js';
import { el, icon } from './ui.js';
import { keyEditor, logo, setupProviders, skillImport } from './settings.js';

const states = {
  available: ['可用', 'ready'],
  restricted: ['受限', 'muted'],
  readOnly: ['只读', 'muted'],
  fullAccess: ['可读写', 'ready'],
  checking: ['检查中', 'muted'],
  configured: ['已配置', 'ready'],
  unconfigured: ['未配置', 'muted'],
  optional: ['免密钥', 'muted'],
  connected: ['已连接', 'live'],
  active: ['使用中', 'live'],
  offline: ['已离线', 'muted'],
  unknown: ['状态未知', 'muted', '暂时无法读取配置，请稍后刷新。'],
};
const shapes = { skill: 'page', custom: 'toolbox', operations: 'terminal' };
const customLabels = {
  todo: '任务清单', show_table: '表格展示',
  generate_image: '图片生成', show_images: '图片展示', convert_live_photo: '实况照片转换',
};

function group(key, title, tools) {
  const button = el('button', 'tool-group');
  button.type = 'button';
  button.setAttribute('aria-controls', 'tools-detail');
  button.setAttribute('aria-expanded', 'false');
  const status = el('span', 'tool-status');
  const hint = el('p', 'tool-hint');
  const list = el('ul');
  button.append(shapes[key] ? icon(shapes[key]) : logo(key), el('span', 'tool-name', title));
  if (tools.length) button.append(el('span', 'tool-count', String(tools.length)));
  button.append(status, icon('chevron'));
  const rows = tools.map(([name, label]) => {
    const row = el('li', '', label);
    list.append(row);
    return {name, row};
  });
  return { key, title, button, status, hint, list, rows };
}

export function setupToolbox(config, getMode, api, prepareDialog, applySkill) {
  if (config.settings) setupProviders(config, api, prepareDialog);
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
  const searches = services.filter(([, service]) => service.search).map(([key]) => key);
  const registered = new Set(Object.values(config.tools.full || config.tools.qa).flat());
  const remote = new Set(services.flatMap(([, service]) => Object.keys(service.tools)));
  const customNames = new Set(config.custom_tools ?? Object.keys(customLabels));
  const custom = [], operations = [];
  for (const name of registered) {
    if (remote.has(name)) continue;
    const list = customNames.has(name) ? custom : operations;
    list.push([name, customLabels[name] || actions[name] || '其他工具']);
  }
  const groups = [group('custom', '自定义工具', custom)];
  if (operations.length) groups.push(group('operations', '本地操作', operations));
  document.getElementById('tools-local').append(...groups.map(item => item.button));
  for (const [key, service] of services) {
    const item = group(key, service.name, Object.entries(service.tools));
    if (config.settings && service.search) {
      item.editor = keyEditor(api, key, service.name, () => {
        snapshot[key] = 'configured';
        render();
        refresh();
      }, {search: true});
    }
    groups.push(item);
    document.getElementById('tools-mcp').append(item.button);
  }
  const preset = config.media && readPreset(config.media);
  const presets = preset && presetForm(config.media, preset);
  const skillMenu = document.getElementById('tools-skills');
  const empty = el('div', 'skill-empty');
  empty.append(icon('page'), el('strong', '', '暂无技能'), el('p', '', config.settings
    ? '导入 SKILL.md 后，可在这里查看技能并用于对话。' : '此设备还没有可用的共享技能。'));
  async function importSkill(source) {
    const skill = await api('import-skill', { source });
    config.skills.push(skill);
    const item = addSkill(skill);
    skills.push(item);
    bind(item);
    panel.querySelector('[data-tab="skills"] span').textContent = String(skills.length);
    empty.remove();
    if (panel.open && category === 'skills') show(item, true);
    return skill;
  }
  if (config.settings) skillMenu.append(skillImport(importSkill));
  function addSkill(skill) {
    const item = group('skill', skill.title, []);
    item.skill = skill;
    item.button.querySelector('.tool-count')?.remove();
    item.status.remove();
    item.button.append(el('span', 'skill-id', '$' + skill.name));
    skillMenu.append(item.button);
    return item;
  }
  const skills = config.skills.map(addSkill);
  const categories = {
    mcp: groups.filter(item => item.key in config.mcp),
    skills,
    local: groups.filter(item => !(item.key in config.mcp)),
  };
  const tabs = [...panel.querySelectorAll('[data-tab]:not([hidden])')];
  for (const tab of tabs) {
    const key = tab.dataset.tab;
    const count = key === 'local' ? custom.length + operations.length : categories[key].length;
    tab.append(el('span', '', String(count)));
    tab.onclick = () => selectTab(key);
  }

  const provider = el('select');
  provider.id = 'search-service';
  provider.setAttribute('aria-label', '联网服务');
  const errorNote = el('p', 'settings-feedback');
  errorNote.dataset.error = 'true';
  errorNote.setAttribute('role', 'alert');
  if (config.settings) {
    provider.add(new Option('不联网', ''));
    for (const key of searches) provider.add(new Option(config.mcp[key].name, key));
    refreshButton.before(provider);
    document.querySelector('.tools-services').after(errorNote);
  }
  let snapshot = {}, selected, category;
  let changing = false, requestNumber = 0;
  provider.onchange = async () => {
    if (changing || refreshButton.disabled) return;
    changing = refreshButton.disabled = provider.disabled = true;
    errorNote.textContent = '';
    try {
      snapshot = await api('mcp-select', {service: provider.value || null});
      if (panel.open && category === 'mcp' && !compact.matches && provider.value) {
        show(categories.mcp.find(item => item.key === provider.value));
      }
    } catch (error) {
      errorNote.textContent = error.message;
    } finally {
      changing = refreshButton.disabled = false;
      render();
    }
  };
  function render() {
    if (!panel.isConnected) return; // 退出页面后，之前发起的状态查询仍可能返回。
    const current = searches.find(id => snapshot.enabled?.[id]);
    provider.disabled = refreshButton.disabled || !snapshot.enabled;
    if (!changing) provider.value = current || '';
    for (const option of provider.options) option.disabled = snapshot[option.value] === 'unconfigured';
    const mode = getMode();
    document.getElementById('tools-mode').textContent = [config.modes[mode], config.user_no].filter(Boolean).join(' · ');
    const allowed = new Set(Object.values(config.tools[mode]).flat());
    for (const { key, rows, status, hint, editor } of groups) {
      const restricted = rows.some(({ name }) => !allowed.has(name));
      let state = snapshot[key];
      if (key === 'custom') state = restricted ? 'restricted' : 'available';
      if (key === 'operations') state = restricted ? 'readOnly' : 'fullAccess';
      editor?.configured(['configured', 'connected'].includes(state));
      if (searches.includes(key)) {
        if (!navigator.onLine) state = 'offline';
        else if (current === key && state !== 'connected') state = 'active';
      }
      const [text, tone, note] = states[state] || states.unknown;
      status.textContent = text;
      status.dataset.tone = tone;
      hint.textContent = note || '';
      if (restricted) hint.textContent = key === 'custom' ? 'Plan 只制定方案，切换到 Ask 或 Build 后可生成图片。'
        : config.modes.full ? '灰色项仅在 Build 模式下可用。' : '当前设备仅支持 Ask，本地文件只读。';
      if (state === 'unconfigured') {
        hint.textContent = config.settings ? '保存密钥后，即可选择此服务。' : '请在本机配置此服务。';
      }
      hint.hidden = !hint.textContent;
      for (const {name, row} of rows) row.classList.toggle('restricted', !allowed.has(name));
    }
  }
  async function refresh() {
    if (changing) return;
    errorNote.textContent = '';
    const request = ++requestNumber;
    refreshButton.disabled = true;
    render();
    try {
      const result = await api('mcp');
      if (request === requestNumber) snapshot = result;
    } catch {
      if (request === requestNumber) snapshot = {};
    } finally {
      if (request === requestNumber) {
        refreshButton.disabled = false;
        render();
      }
    }
  }
  function show(item, focus = false) {
    selected?.button.setAttribute('aria-expanded', 'false');
    selected = item;
    menu.hidden = compact.matches && !!item;
    back.hidden = !menu.hidden;
    detail.hidden = !item;
    contents.querySelector('.key-editor input')?.form.reset();
    contents.replaceChildren();
    if (!item) {
      if (category === 'skills' && !skills.length) {
        if (compact.matches) skillMenu.append(empty);
        else {
          detail.hidden = false;
          document.getElementById('tools-title').textContent = '技能';
          contents.append(empty);
        }
      }
      return;
    }
    item.button.setAttribute('aria-expanded', 'true');
    const title = document.getElementById('tools-title');
    title.textContent = item.title;
    if (item.key in config.mcp) title.prepend(logo(item.key));
    if (item.skill) {
      const {name, description} = item.skill;
      const use = el('button', 'skill-use', '使用此技能');
      use.onclick = () => {
        panel.close();
        applySkill(name);
      };
      const body = el('div', 'skill-body', item.body || '正在读取技能…');
      contents.append(el('p', 'skill-desc', description), use);
      if (name === 'skill-creator') {
        const starters = el('div', 'skill-starters');
        starters.append(el('h4', '', '从示例开始'));
        for (const prompt of [
          '帮我创建一个技能，按育种目标对比大豆品系，列出入选依据。',
          '把每周巡田记录按地块整理成表格，标出异常和待办，做成技能。',
          '我想把病虫害观察笔记整理成植保简报，请引导我设计这个技能。',
        ]) {
          const example = el('button', '', prompt);
          example.append(icon('arrow'));
          example.onclick = () => {
            panel.close();
            applySkill(name, prompt);
          };
          starters.append(example);
        }
        const instructions = el('details', 'skill-instructions');
        instructions.append(el('summary', '', '查看技能说明'), body);
        contents.append(starters, instructions);
      } else contents.append(body);
      if (!item.body) api('skill', { name }).then(data => {
        body.textContent = item.body = data.body;
      }).catch(error => { body.textContent = error.message; });
    } else {
      if (item.key in config.mcp) {
        contents.append(item.hint, item.list);
        if (item.editor) {
          const box = el('div', 'service-settings');
          box.append(el('h4', 'tools-label', item.key === 'tavily' ? '服务密钥' : '服务密钥（可选）'), item.editor.form);
          contents.append(box);
        }
      } else {
        contents.append(item.hint, item.list);
        if (item.key === 'custom' && presets) contents.append(presets);
      }
    }
    contents.scrollTop = 0;
    if (focus) (menu.hidden ? back : detail).focus({ preventScroll: true });
  }
  function selectTab(key) {
    category = key;
    for (const tab of tabs) {
      const active = tab.dataset.tab === key;
      tab.setAttribute('aria-pressed', String(active));
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    menu.scrollTop = 0;
    const active = key === 'mcp' && categories.mcp.find(item => snapshot.enabled?.[item.key]);
    show(compact.matches ? null : active || categories[key][0]);
  }
  function bind(item) {
    item.button.onclick = () => show(item, true);
    item.button.onkeydown = event => {
      if (event.key === 'ArrowRight') show(item, true);
    };
  }
  [...groups, ...skills].forEach(bind);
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
    if (event.key !== 'ArrowLeft' || event.target.closest('input, select')) return;
    if (menu.hidden) back.click();
    else selected?.button.focus();
  };
  compact.addEventListener('change', () => {
    if (panel.open) show(selected || categories[category][0]);
  });
  toggle.onclick = () => {
    prepareDialog();
    if (!changing && !snapshot.enabled) snapshot = Object.fromEntries(services.map(([id]) => [id, 'checking']));
    render();
    panel.showModal();
    selectTab('mcp');
    toggle.setAttribute('aria-expanded', 'true');
    refresh();
  };
  closeButton.onclick = () => panel.close();
  panel.onclose = () => {
    if (panel.open || !panel.isConnected) return;
    contents.querySelector('.key-editor input')?.form.reset();
    toggle.setAttribute('aria-expanded', 'false');
    if (!toggle.getClientRects().length && document.activeElement === document.body)
      document.getElementById('sidebar-toggle').focus({preventScroll: true});
  };
  refreshButton.onclick = refresh;
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  toggle.disabled = false;
  return { preset, refreshMode: render, importSkill: config.settings ? importSkill : null };
}

const presetKey = 'soyagent02.ming';
function readPreset(media) {
  const preset = { ...media.defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(presetKey));
    if (media.image.includes(saved?.image)) preset.image = saved.image;
    if (media.ratios.includes(saved?.ratio)) preset.ratio = saved.ratio;
    if (saved && Object.hasOwn(saved, 'style')) localStorage.setItem(presetKey, JSON.stringify(preset));
  } catch { /* 隐私模式中保留本页设置。 */ }
  return preset;
}

function presetForm(media, preset) {
  const box = el('section', 'media-presets');
  const title = el('h4', '', '图片生成预设');
  title.append(el('span', '', media.imageName));
  const note = el('p', 'preset-note');
  note.setAttribute('role', 'status');
  function save(key, value) {
    preset[key] = value;
    try {
      localStorage.setItem(presetKey, JSON.stringify(preset));
      note.textContent = '已保存到当前浏览器';
    } catch { note.textContent = '设置仅在当前页面生效'; }
  }
  function choices(key, label, values) {
    const field = el('fieldset');
    field.id = 'preset-' + key;
    field.append(el('legend', '', label));
    const options = el('div', 'preset-options');
    for (const value of values) {
      const cell = el('label');
      const input = el('input');
      input.type = 'radio';
      input.name = field.id;
      input.value = value;
      input.checked = value === preset[key];
      input.onchange = () => save(key, value);
      cell.append(input);
      if (key === 'ratio') {
        const frame = el('span', 'preset-frame');
        if (value === 'auto') frame.append(el('span', '', '✦'));
        else {
          const [w, h] = value.split(':').map(Number);
          const rect = el('span');
          rect.style.width = 26 * w / Math.max(w, h) + 'px';
          rect.style.height = 26 * h / Math.max(w, h) + 'px';
          frame.append(rect);
        }
        frame.setAttribute('aria-hidden', 'true');
        cell.append(frame);
      }
      cell.append(value === 'auto' ? '自动' : value);
      options.append(cell);
    }
    field.append(options);
    return field;
  }

  box.append(title, choices('ratio', '画面比例', media.ratios), choices('image', '清晰度', media.image),
    el('p', '', '生成图片时，本轮附图会按顺序作为参考图。自动画幅按内容选择，提示词中指定的要求优先。'), note);
  return box;
}
