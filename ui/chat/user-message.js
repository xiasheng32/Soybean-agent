import { el, tool, toast } from '../shared/ui.js';
import { copyText } from './code.js';
import { messageImages } from './attachments.js';

export function userContent(msg) {
  return {
    text: msg.blocks.find(block => block.type === 'text')?.text || '',
    images: msg.blocks.filter(block => block.type === 'image'),
  };
}

// 纯图片消息优先写入系统图片剪贴板。多图或普通局域网 HTTP 使用浏览器的富文本复制。
async function copyImages(bubble) {
  const images = bubble.querySelectorAll('img');
  if (images.length === 1 && navigator.clipboard?.write && window.ClipboardItem) {
    const image = images[0];
    const png = image.decode().then(() => {
      const canvas = el('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    });
    try {
      await navigator.clipboard.write([new ClipboardItem({'image/png': png})]);
      return;
    } catch {
      // 浏览器禁止图片写入或图片超出画布上限，继续尝试选区复制。
    }
  }
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(bubble);
  selection.removeAllRanges();
  selection.addRange(range);
  try {
    if (!document.execCommand('copy')) throw Error('无法复制图片，请打开原图后复制。');
  } finally {
    selection.removeAllRanges();
  }
}

export function renderUser(node, chat, msg, onLoad, resend) {
  const {text, images} = userContent(msg);
  const bubble = el('div', 'user-bubble');
  const body = el('div', 'user-text', text);
  const actions = el('div', 'user-actions');
  if (images.length) {
    const row = messageImages(chat.id, images);
    if (images.length === 1) row.querySelector('img').onload = onLoad;
    bubble.append(row);
  }
  if (text) bubble.append(body);
  actions.append(tool('复制消息', 'copy', async () => {
    if (text) await copyText(text);
    else await copyImages(bubble);
    toast('已复制消息');
  }));
  node.append(bubble, actions);
  if (msg.blocks.some(block => block.type === 'execution')) return;

  const edit = tool('编辑消息', 'edit', () => {
    if (chat.busy || chat.clearing) return toast('请等当前回答结束后再编辑。');
    const editor = el('form', 'user-editor');
    const field = el('textarea');
    field.value = text;
    field.rows = 2;
    field.setAttribute('aria-label', '编辑消息内容');
    field.placeholder = '为图片补充说明…';
    const bar = el('div', 'edit-actions');
    const cancel = el('button', '', '取消');
    cancel.type = 'button';
    const submit = el('button', '', '重新发送');
    submit.type = 'submit';
    bar.append(el('span', '', '将在新对话中继续，原对话保留。'), cancel, submit);
    editor.append(field, bar);
    node.classList.add('editing');
    body.hidden = actions.hidden = true;
    bubble.append(editor);
    function update() {
      field.style.height = 'auto';
      field.style.height = field.scrollHeight + 'px';
      const next = field.value.trim();
      submit.disabled = !next || next === text;
    }
    field.oninput = update;
    update();
    field.focus({preventScroll: true});
    field.setSelectionRange(text.length, text.length);
    editor.scrollIntoView({block: 'nearest'});
    cancel.onclick = () => {
      editor.remove();
      node.classList.remove('editing');
      body.hidden = actions.hidden = false;
      edit.focus({preventScroll: true});
    };
    field.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') cancel.click();
      else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!submit.disabled) editor.requestSubmit();
      }
    };
    editor.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      field.readOnly = cancel.disabled = submit.disabled = true;
      try {
        await resend(field.value.trim());
      } catch (error) {
        toast(error.message);
      } finally {
        field.readOnly = cancel.disabled = false;
        update();
      }
    };
  });
  edit.classList.add('user-edit');
  actions.append(edit);
}
