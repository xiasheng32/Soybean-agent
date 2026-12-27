import { el, icon } from './ui.js';

const panel = document.getElementById('clarify');
const question = document.getElementById('clarify-question');
const choices = document.getElementById('clarify-options');
const list = choices.firstElementChild;
const toggle = document.getElementById('clarify-toggle');
const input = document.getElementById('prompt');
const media = id => document.getElementById('media-' + id);
const dialog = media('dialog'), seconds = media('seconds'), confirm = media('confirm');
const money = cents => '¥' + (cents / 100).toFixed(2);
toggle.append(icon('chevron'));

export function saveDraft(chat) {
  if (chat.clarifyDraft) chat.clarifyDraft.text = input.value;
  else chat.draft = input.value;
}

export function answerText(draft) {
  if (draft.paid) return confirm.disabled ? '' : draft.choice;
  return [draft.choice, input.value.trim()].filter(Boolean).join('\n');
}

function selectModel(draft, model) {
  Object.assign(draft, {
    model, choice: '', ratio: model?.ratio, duration: model?.duration,
    audio: model?.audio, enhance: model?.sizes ? true : undefined,
  });
}

function modelButton(model, draft, update) {
  const button = el('button');
  const video = model.duration != null;
  const info = el('span');
  const details = Object.keys(model.rates).join(' / ');
  const hint = video ? model.minimum + '–45 秒 · ' + (model.audio == null ? '固定有声' : '可选静音')
    : model.sizes ? '可选提示词优化' : '支持自动画幅';
  info.append(el('strong', '', model.label), el('small', '', details + ' · ' + hint));
  const unit = video ? '/秒起' : '/张起';
  const price = el('span', 'media-price', money(Math.min(...Object.values(model.rates))) + unit);
  button.append(icon(video ? 'video' : 'image'), info, price, icon('chevron'));
  button.onclick = () => {
    selectModel(draft, model);
    update();
  };
  return button;
}

function setupFields(draft, update) {
  const { model } = draft;
  const ratio = media('ratio');
  ratio.replaceChildren(...model.ratios.map(r => new Option(
    r === 'adaptive' || r === 'auto' ? '自动' : r, r)));
  ratio.value = draft.ratio;
  ratio.onchange = () => { draft.ratio = ratio.value; update(); };
  media('enhance-row').hidden = !model.sizes;
  media('sound').hidden = media('time').hidden = model.duration == null;
  media('audio').hidden = model.audio == null;
  media('fixed').hidden = model.audio != null;
  for (const field of ['audio', 'enhance']) {
    const select = media(field);
    select.value = draft[field] ? 'on' : 'off';
    select.onchange = () => { draft[field] = select.value === 'on'; update(); };
  }
  if (model.duration != null) {
    media('range').textContent = '时长（' + model.minimum + '–45 秒）';
    seconds.min = model.minimum;
    seconds.value = draft.duration;
    seconds.oninput = () => { draft.duration = seconds.valueAsNumber; update(); };
  }
  media('tier-label').textContent = model.duration == null ? '分辨率 · 生成 1 张' : '视频规格 · 按所选时长估价';
}

function setup3D(draft, update) {
  for (const [field, rates] of [['geometry', draft.model.geometry], ['texture', draft.model.textures]]) {
    const group = media(field);
    group.replaceChildren();
    for (const [name, cents] of Object.entries(rates)) {
      const label = el('label');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = field;
      radio.value = name;
      radio.checked = draft[field] === name;
      radio.onchange = () => {
        draft[field] = name;
        // 沿用服务端的组合规格，确认时仍由服务端校验并计算费用。
        draft.choice = draft.geometry && draft.texture ? draft.geometry + ' · ' + draft.texture : '';
        update();
      };
      const cost = (field === 'texture' ? '+' : '') + money(cents);
      label.append(radio, el('span', '', name), el('small', '', cost));
      group.append(label);
    }
  }
}

// 三类生成共用弹窗。单模型直接进入参数页，只有最终确认才发送选择。
function syncMedia(draft, pending, update, rebuild) {
  const model = draft?.model;
  const paid = !!draft?.paid;
  const choosing = paid && !model;
  const is3D = !!model?.geometry;
  panel.classList.toggle('paid', paid);
  media('models').hidden = !choosing;
  media('3d').hidden = !is3D;
  media('fields').hidden = media('tier-label').hidden = !model || is3D;
  media('back').hidden = !model || pending.models.length === 1;
  media('resume').hidden = !paid || !draft.minimized;
  media('later').hidden = !paid;
  media('actions').hidden = !paid;
  confirm.hidden = choosing;
  if ((!paid || draft.minimized) && dialog.open) dialog.close();
  if (!paid) {
    if (dialog.contains(panel)) document.getElementById('form').before(panel);
    return;
  }
  if (!dialog.contains(panel)) dialog.append(panel);
  const later = () => { draft.minimized = true; update(); };
  dialog.oncancel = e => { e.preventDefault(); later(); };
  media('later').onclick = later;
  media('resume').onclick = () => { draft.minimized = false; update(); };
  media('back').onclick = () => { selectModel(draft, null); update(); };
  if (rebuild) {
    if (choosing) media('models').replaceChildren(...pending.models.map(m => modelButton(m, draft, update)));
    else if (is3D) setup3D(draft, update);
    else setupFields(draft, update);
  }
  const valid = model?.duration == null || seconds.validity.valid;
  for (const field of panel.querySelectorAll('select, input, #media-back, #media-cancel')) {
    field.disabled = !!draft.sending;
  }
  confirm.disabled = !!draft.sending || !draft.choice || !valid;
  const price = name => money(model.rates[name] * (draft.duration ?? 1));
  if (is3D) {
    const base = model.geometry[draft.geometry], extra = model.textures[draft.texture];
    media('breakdown').textContent = draft.choice ? money(base) + ' + ' + money(extra)
      : draft.geometry ? '请选择贴图' : draft.texture ? '请选择几何精度' : '请选择几何精度和贴图';
    media('total').textContent = draft.choice ? price(draft.choice) : '—';
  }
  confirm.textContent = valid && draft.choice ? '确认生成 · ' + price(draft.choice) : '确认生成';
  media('note').textContent = choosing ? '选定参数并确认后才会提交' :
    valid ? '预估费用以千问平台账单为准' : '请输入 ' + model.minimum + '–45 之间的整数秒数';
  for (const option of list.children) {
    const name = option.dataset.value;
    const size = model.sizes?.[draft.ratio]?.[name];
    if (size) option.querySelector('small').textContent = size.replace('*', ' × ');
    option.lastElementChild.textContent = valid ? price(name) : '—';
  }
  if (!draft.minimized) {
    if (!dialog.open) dialog.showModal();
    if (rebuild) {
      const first = choosing ? media('models').firstElementChild :
        is3D ? media('geometry').querySelector('input') : media('ratio');
      first.focus({preventScroll: true});
    }
  }
}

// Keep both drafts per conversation. Polling a pending question must not reset the selection.
export function syncClarification(chat, pending, updateForm) {
  if (chat && pending?.id !== chat.clarifyDraft?.id) {
    if (!chat.clarifyDraft) chat.draft = input.value;
    chat.clarifyDraft = pending ? {
      id: pending.id, choice: '', text: '', paid: !!pending.models,
    } : null;
    if (pending?.models?.length === 1) selectModel(chat.clarifyDraft, pending.models[0]);
    input.value = chat.clarifyDraft?.text ?? chat.draft;
  }
  const draft = chat?.clarifyDraft;
  if (!draft) {
    panel.inert = true;
    syncMedia(null, null, updateForm, false);
    return;
  }
  const { paid, model } = draft;
  const options = model && !model.geometry ? Object.keys(model.rates) : pending.options;
  const key = draft.id + '/' + (model?.id || '');
  const rebuild = panel.dataset.id !== key;
  if (rebuild) {
    panel.dataset.id = key;
    list.replaceChildren();
    for (const value of options) {
      const button = el('button', '', value);
      button.dataset.value = value;
      button.type = 'button';
      if (model?.sizes) button.append(el('small'));
      if (paid) button.append(el('span', 'media-price'));
      button.onclick = () => {
        draft.choice = draft.choice === value ? '' : value;
        updateForm();
        if (!paid && !matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });
      };
      list.append(button);
    }
    toggle.hidden = paid || !options.length;
    toggle.onclick = () => {
      draft.collapsed = !draft.collapsed;
      updateForm();
    };
    panel.firstElementChild.scrollTop = 0;
  }
  const label = model && pending.models.length > 1 ? model.label :
    pending.question + (draft.collapsed && draft.choice ? '  ·  ' + draft.choice : '');
  if (question.textContent !== label) question.textContent = label;
  panel.inert = false;
  choices.inert = !!draft.collapsed;
  toggle.setAttribute('aria-expanded', String(!draft.collapsed));
  toggle.title = draft.collapsed ? '展开选项' : '收起选项';
  toggle.setAttribute('aria-label', toggle.title);
  for (const option of list.children) {
    option.disabled = !!draft.sending;
    option.setAttribute('aria-pressed', String(draft.choice === option.dataset.value));
  }
  syncMedia(draft, pending, updateForm, rebuild);
}
