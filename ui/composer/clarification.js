import { el, icon } from '../shared/ui.js';

const panel = document.getElementById('clarify');
const question = document.getElementById('clarify-question');
const choices = document.getElementById('clarify-options');
const list = choices.firstElementChild;
const toggle = document.getElementById('clarify-toggle');
const input = document.getElementById('prompt');
toggle.append(icon('chevron'));

export function saveDraft(chat) {
  if (chat.clarifyDraft) chat.clarifyDraft.text = input.value;
  else chat.draft = input.value;
}

export function answerText(draft) {
  return [draft.choice, input.value.trim()].filter(Boolean).join('\n');
}

// Keep both drafts per conversation. Polling a pending question must not reset the selection.
export function syncClarification(chat, pending, updateForm) {
  if (chat && pending?.id !== chat.clarifyDraft?.id) {
    if (!chat.clarifyDraft) chat.draft = input.value;
    chat.clarifyDraft = pending ? {
      id: pending.id, choice: '', text: '',
    } : null;
    input.value = chat.clarifyDraft?.text ?? chat.draft;
  }
  const draft = chat?.clarifyDraft;
  panel.inert = !draft;
  if (panel.inert) return;
  if (panel.dataset.id !== draft.id) {
    panel.dataset.id = draft.id;
    list.replaceChildren();
    for (const value of pending.options) {
      const button = el('button', '', value);
      button.dataset.value = value;
      button.type = 'button';
      button.onclick = () => {
        draft.choice = draft.choice === value ? '' : value;
        updateForm();
        if (!matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });
      };
      list.append(button);
    }
    toggle.hidden = !pending.options.length;
    toggle.onclick = () => {
      draft.collapsed = !draft.collapsed;
      updateForm();
    };
    panel.firstElementChild.scrollTop = 0;
  }
  const label = pending.question + (draft.collapsed && draft.choice ? '  ·  ' + draft.choice : '');
  if (question.textContent !== label) question.textContent = label;
  choices.inert = !!draft.collapsed;
  toggle.setAttribute('aria-expanded', String(!draft.collapsed));
  toggle.title = draft.collapsed ? '展开选项' : '收起选项';
  toggle.setAttribute('aria-label', toggle.title);
  for (const option of list.children) {
    option.disabled = !!draft.sending;
    option.setAttribute('aria-pressed', String(draft.choice === option.dataset.value));
  }
}
