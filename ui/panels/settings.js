import { el, icon } from '../shared/ui.js';

export function logo(key) {
  const image = el('img', 'service-logo');
  image.alt = '';
  image.src = '/assets/' + key + (key === 'anysearch' ? '.ico' : '.svg');
  return image;
}

function feedback() {
  const message = el('p', 'settings-feedback');
  message.setAttribute('role', 'status');
  return message;
}

const keyPages = {
  deepseek: ['https://platform.deepseek.com/api_keys', 'DeepSeek 开放平台'],
  ling: ['https://chat.ant-ling.com/platform/api', 'Ling Studio · 创建令牌'],
  exa: ['https://dashboard.exa.ai/api-keys', 'Exa Dashboard'],
  tavily: ['https://app.tavily.com/home', '密钥以 tvly- 开头'],
  anysearch: ['https://www.anysearch.com/console/api-keys', '可直接使用，密钥可选'],
};

function officialLink(url, title) {
  const link = el('a', '', title);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.append(icon('arrow'));
  return link;
}

export function keyEditor(api, service, name, onSave, {search = false} = {}) {
  const form = el('form', 'key-editor');
  form.autocomplete = 'off';
  const input = el('input');
  input.type = 'password';
  input.autocomplete = 'new-password';
  input.spellcheck = false;
  input.required = true;
  input.setAttribute('aria-label', name + ' API Key');
  const save = el('button', '', '保存');
  save.disabled = true;
  const note = feedback();
  const [url, tip, consoleUrl] = keyPages[service];
  const guide = el('div', 'provider-guide');
  guide.append(consoleUrl ? officialLink(consoleUrl, tip) : tip);
  const link = officialLink(url, '获取 API Key');
  link.setAttribute('aria-label', '获取 ' + name + ' API Key');
  guide.append(link);
  form.append(input, save, note, guide);
  function configured(ready) {
    input.placeholder = ready ? '输入新 API Key 以替换' : '输入 API Key';
  }
  configured(false);
  input.oninput = () => {
    save.disabled = !input.value.trim();
    note.textContent = '';
  };
  form.onreset = () => {
    save.disabled = true;
    note.textContent = '';
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = input.disabled = true;
    save.textContent = '保存中';
    try {
      await api('save-key', { service, key: input.value.trim() });
      input.value = '';
      configured(true);
      onSave();
      note.dataset.error = 'false';
      note.textContent = search ? '已保存，可在联网服务中选择。' : '已保存，下次请求时生效。';
    } catch (error) {
      note.dataset.error = 'true';
      note.textContent = error.message;
    } finally {
      input.disabled = false;
      save.disabled = !input.value.trim();
      save.textContent = '保存';
    }
  };
  return { form, configured };
}

export function setupProviders(config, api, prepareDialog) {
  const button = document.getElementById('providers-toggle');
  const panel = document.getElementById('providers');
  const list = document.getElementById('provider-list');
  const providers = [
    ['deepseek', 'DeepSeek', '对话模型', config.models.map(m => m.label).join('\n')],
    ['ling', '百灵', '图片模型', config.media.imageName],
  ];
  button.hidden = false;
  button.onclick = async () => {
    prepareDialog();
    list.replaceChildren(el('p', '', '正在读取配置…'));
    panel.showModal();
    button.setAttribute('aria-expanded', 'true');
    try {
      const saved = await api('providers');
      if (!panel.open) return;
      list.replaceChildren();
      for (const [id, title, type, model] of providers) {
        const card = el('section', 'provider-card');
        const head = el('div', 'provider-head');
        const label = el('h3', '', title);
        const modelLine = el('p', 'provider-model');
        modelLine.append(el('span', '', type), el('bdi', '', model));
        const status = el('span', 'tool-status');
        const editor = keyEditor(api, id, title, () => update(true));
        function update(ready) {
          editor.configured(ready);
          status.dataset.tone = ready ? 'ready' : 'muted';
          status.textContent = ready ? '已配置' : '未配置';
        }
        update(saved[id]);
        head.append(logo(id), label, status, modelLine);
        card.append(head, editor.form);
        list.append(card);
      }
    } catch (error) {
      list.textContent = error.message;
    }
  };
  document.getElementById('providers-close').onclick = () => panel.close();
  panel.onclose = () => {
    list.replaceChildren();
    button.setAttribute('aria-expanded', 'false');
    if (!button.getClientRects().length) document.getElementById('sidebar-toggle').focus({preventScroll: true});
  };
}

export function skillImport(importSkill) {
  const box = el('div', 'skill-import');
  const button = el('button');
  button.append(icon('plus'), '导入技能');
  const picker = el('input');
  picker.type = 'file';
  picker.accept = '.md';
  picker.hidden = true;
  const note = feedback();
  const hint = el('p', '', '选择可信的 SKILL.md 文件，最大 32 KB。');
  box.append(button, picker, hint, note);
  button.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = '';
    button.disabled = true;
    try {
      if (!/\.md$/i.test(file.name) || file.size > 32768) throw Error('请选择不超过 32 KB 的 Markdown 文件。');
      const source = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
      const skill = await importSkill(source);
      note.dataset.error = 'false';
      note.textContent = '已导入 ' + skill.title;
    } catch (error) {
      note.dataset.error = 'true';
      note.textContent = error instanceof TypeError ? '无法读取文件，请使用 UTF-8 编码。' : error.message;
    } finally {
      button.disabled = false;
    }
  };
  return box;
}
