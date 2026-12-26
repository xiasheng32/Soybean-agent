import { el, icon, toast, tool } from './ui.js';

const viewer = document.getElementById('image-viewer');
const enlarged = viewer.querySelector('img');
viewer.onclick = () => viewer.close();
viewer.onclose = () => enlarged.removeAttribute('src');

function thumbnail(url, name, saved = false) {
  const button = el('button', 'image-thumb');
  button.type = 'button';
  button.title = name;
  button.setAttribute('aria-label', '预览 ' + name);
  const image = el('img');
  image.alt = name;
  image.decoding = 'async';
  if (saved) image.loading = 'lazy';
  image.onerror = () => {
    image.alt = '无法预览';
    button.title = '图片无法预览';
  };
  image.src = url;
  button.append(image);
  button.onclick = () => {
    enlarged.alt = name;
    enlarged.src = url;
    viewer.showModal();
  };
  return button;
}

export function messageImages(chat, images) {
  const row = el('div', 'message-images');
  for (const image of images) {
    row.append(thumbnail('/images/' + chat + '/' + image.id, image.name, true));
  }
  return row;
}

export function generatedMedia(chat, block, onLoad) {
  const video = block.file.endsWith('.mp4');
  const url = '/media/' + chat + '/' + block.file;
  const card = el('figure', 'generated-media');
  const caption = el('figcaption');
  const label = el('span', '', block.model);
  const save = el('a');
  save.href = url;
  save.download = block.model + '-' + block.file.slice(0, 8) + (video ? '.mp4' : '.png');
  save.append(icon('download'), video ? '下载视频' : '下载图片');
  caption.append(label, save);
  if (video) {
    const player = el('video');
    player.controls = true;
    player.playsInline = true;
    player.preload = 'metadata';
    player.setAttribute('aria-label', block.model + ' 生成的视频');
    player.onloadedmetadata = onLoad;
    player.onerror = () => { label.textContent = '视频无法预览'; };
    player.src = url;
    card.append(player);
  } else {
    const preview = thumbnail(url, block.model + ' 生成的图片', true);
    preview.querySelector('img').onload = onLoad;
    card.append(preview);
  }
  card.append(caption);
  return card;
}

// Keep local files in their respective drafts. Only the visible draft needs blob URLs.
const tray = document.getElementById('attachments');
const prompt = document.getElementById('prompt');
let displayed = null;
const urls = [];
export function showDraftImages(draft, update) {
  if (displayed === draft.images) return;
  displayed = draft.images;
  for (const url of urls) URL.revokeObjectURL(url);
  urls.length = 0;
  tray.replaceChildren();
  tray.hidden = !displayed.length;
  for (const file of displayed) {
    const url = URL.createObjectURL(file);
    urls.push(url);
    const item = el('div', 'draft-image');
    const remove = tool('移除 ' + file.name, 'close', () => {
      draft.images = draft.images.filter((entry) => entry !== file);
      update();
      prompt.focus();
    });
    item.append(thumbnail(url, file.name), remove);
    tray.append(item);
  }
}

export function setupImages(limits, activeDraft, update) {
  const picker = document.getElementById('image-files');
  const add = document.getElementById('add-image');
  const form = document.getElementById('form');
  const supported = picker.accept.split(',');
  const addFiles = (files) => {
    if (!files.length) return;
    if (add.disabled) return toast('请先用文字或选项补充信息。');
    const draft = activeDraft();
    const next = [...draft.images, ...files];
    if (next.length > limits.count) return toast('每条消息最多添加 ' + limits.count + ' 张图片。');
    if (next.some((file) => !supported.includes(file.type) || !file.size)) {
      return toast('请添加有效的 JPEG、PNG、WebP 或 GIF 图片。');
    }
    if (next.reduce((size, file) => size + file.size, 0) > limits.bytes) {
      return toast('图片合计不能超过 ' + limits.bytes / 1024 ** 2 + ' MiB。');
    }
    draft.images = next;
    update();
    tray.scrollLeft = tray.scrollWidth;
    prompt.focus();
  };
  add.disabled = !!activeDraft().clarifyDraft;
  add.title = `添加图片，可粘贴或拖入。最多 ${limits.count} 张，合计 ${limits.bytes / 1024 ** 2} MiB，宽高不超过 ${limits.edge} 像素`;
  add.onclick = () => picker.click();
  picker.onchange = () => {
    addFiles(picker.files);
    picker.value = '';
  };
  document.addEventListener('paste', (event) => {
    if (document.querySelector('dialog[open]') || !event.clipboardData?.files.length) return;
    event.preventDefault();
    addFiles(event.clipboardData.files);
  });
  form.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    form.classList.add('drag-images');
  });
  form.addEventListener('dragleave', (event) => {
    if (!form.contains(event.relatedTarget)) form.classList.remove('drag-images');
  });
  form.addEventListener('drop', (event) => {
    form.classList.remove('drag-images');
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
}

// Encode files only on send. Retries reuse an existing image in the same chat.
export function imagePayload(image) {
  if (image.id) return { id: image.id };
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = reader.result.slice(reader.result.indexOf(',') + 1);
      resolve({ name: image.name, data });
    };
    reader.onerror = reader.onabort = () => reject(Error('无法读取图片，请重新添加。'));
    reader.readAsDataURL(image);
  });
}
