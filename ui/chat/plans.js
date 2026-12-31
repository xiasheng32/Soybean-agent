import { el, icon, toast } from '../shared/ui.js';

export function planCard(plan, state, submit) {
  const node = el('section', 'plan-card');
  node.setAttribute('aria-label', '执行计划');
  const head = el('div', 'plan-head');
  const badge = el('span', 'plan-state');
  const list = el('ol', 'plan-list');
  const editor = el('textarea', 'plan-editor');
  editor.setAttribute('aria-label', '修改计划，每行一步');
  editor.spellcheck = false;
  const footer = el('div', 'plan-footer');
  const note = el('span', 'plan-hint');
  const actions = el('div', 'plan-actions');
  const button = (name, label, shape) => {
    const b = el('button', 'plan-' + name, label);
    b.type = 'button';
    if (shape) b.prepend(icon(shape));
    return b;
  };
  const edit = button('edit', '修改', 'edit');
  const cancel = button('cancel', '取消');
  const save = button('save', '保存修改');
  const decline = button('decline', '不执行');
  const confirm = button('confirm', '确认执行', 'resume');
  head.append(icon('checklist'), el('strong', '', '执行计划'), badge, edit);
  actions.append(cancel, save, decline, confirm);
  footer.append(note, actions);
  node.append(head, list, editor, footer);

  let editing = false, sending = false, rendered;
  function sync() {
    const {latest, allowed, busy} = state();
    const pending = plan.status === 'pending';
    const active = pending && latest && allowed;
    const writing = active && editing;
    if (rendered !== plan.steps) {
      rendered = plan.steps;
      list.replaceChildren(...rendered.map(step => el('li', '', step)));
    }
    badge.textContent = pending ? (latest ? plan.steps.length + ' 步' : '已失效')
      : plan.status === 'approved' ? '已确认' : '已拒绝';
    edit.hidden = !active || writing;
    list.hidden = writing;
    editor.hidden = !writing;
    footer.hidden = !active;
    cancel.hidden = save.hidden = !writing;
    decline.hidden = writing;
    note.textContent = writing ? '每行一步，确认时一并保存并切换至 Build' : '确认后切换至 Build，可修改文件、运行命令';
    for (const control of [edit, editor, cancel, save, decline, confirm]) {
      control.disabled = busy || sending;
    }
  }
  function fit() {
    editor.style.height = 'auto';
    editor.style.height = (editor.scrollHeight + 2) + 'px';
  }
  edit.onclick = () => {
    editing = true;
    editor.value = plan.steps.join('\n');
    sync();
    fit();
    editor.focus();
    editor.setSelectionRange(0, 0);
  };
  cancel.onclick = () => {
    editing = false;
    sync();
    edit.focus();
  };
  editor.oninput = fit;
  editor.onkeydown = (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') cancel.click();
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      save.click();
    }
  };
  async function perform(action) {
    const {latest, allowed, busy} = state();
    if (!latest || !allowed || busy || sending || plan.status !== 'pending') return;
    const payload = {version: plan.version};
    if (editing) {
      payload.steps = editor.value.split('\n').map(s => s.trim()).filter(Boolean);
      if (!payload.steps.length) {
        toast('请至少保留一个步骤。');
        editor.focus();
        return;
      }
    }
    sending = true;
    sync();
    try {
      await submit(action, payload);
      if (action !== 'execute-plan' || plan.status === 'approved') editing = false;
    } catch (error) {
      toast(error.message);
    } finally {
      sending = false;
      sync();
    }
  }
  save.onclick = () => perform('plan-edit');
  decline.onclick = () => perform('plan-decline');
  confirm.onclick = () => perform('execute-plan');
  sync();
  return {node, sync};
}
