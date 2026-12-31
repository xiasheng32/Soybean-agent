import { el, icon, setupPicker } from '../shared/ui.js';

const $ = id => document.getElementById(id);
export let selectedModel, selectedEffort, chooseEffort, chooseModel;
export function setupModel(config, updateContext) {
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
