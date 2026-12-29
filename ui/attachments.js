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

function pictureSource(link, label) {
  const source = el('a', 'picture-source', label);
  source.href = link;
  source.target = '_blank';
  source.rel = 'noopener noreferrer';
  return source;
}

export function imageGallery(chat, {items, unavailable = []}, onLoad, webLinks) {
  const fragment = document.createDocumentFragment();
  let gallery;
  for (const {id, caption, link} of items) {
    if (!/^[a-f0-9]{32}$/.test(id)) continue;
    // 旧会话也有 link。按连续的图片类型分组，混排时保留原顺序和本机图的比例。
    const web = !!link?.startsWith('https://');
    if (web) {
      if (webLinks.size >= 4 || webLinks.has(link)) continue;
      webLinks.add(link);
    }
    if (!gallery || gallery.classList.contains('web-pictures') !== web) {
      gallery = el('div', 'image-gallery ' + (web ? 'web-pictures' : 'local-pictures'));
      fragment.append(gallery);
    }
    const card = el('figure');
    const picture = thumbnail('/images/' + chat + '/' + id, caption, true);
    const image = picture.querySelector('img');
    image.onload = onLoad;
    image.onerror = () => {
      if (web) {
        const row = card.parentElement;
        card.remove();
        if (!row.childElementCount) row.replaceWith(el('div', 'picture-unavailable', '图片暂时无法显示。'));
        return;
      }
      picture.disabled = true;
      picture.textContent = '图片暂时无法显示';
    };
    const note = el('figcaption');
    if (web) {
      const summary = el('span', 'picture-caption', caption);
      summary.title = caption;
      const source = pictureSource(link, '图片来源');
      source.textContent = source.hostname.replace(/^www\./, '') || '图片来源';
      source.title = '图片来源 · ' + link;
      note.append(summary, source);
    } else {
      note.textContent = caption;
    }
    card.append(picture, note);
    gallery.append(card);
  }
  for (const {caption, link, reason} of unavailable) {
    if (!link?.startsWith('https://')) continue;
    const note = el('div', 'picture-unavailable', caption + ' · ' + reason + ' ');
    note.append(pictureSource(link, '打开来源'));
    fragment.append(note);
  }
  return fragment;
}

export function generatedMedia(chat, block, onLoad = null) {
  const video = block.file.endsWith('.mp4');
  const base = chat ? '/media/' + chat + '/' : '/library/';
  const url = base + block.file;
  const card = el('figure', 'generated-media');
  const caption = el('figcaption');
  const label = el('span', '', block.model);
  const save = el('a');
  save.href = url;
  save.download = block.model + '-' + block.file.slice(0, 8) + block.file.slice(block.file.lastIndexOf('.'));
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
const previews = new WeakMap();
const draftPhotos = new Map();

function heifType(file) {
  // Some browsers leave the file type blank when dragging an iPhone photo.
  const match = /^image\/(?:x-)?(hei[cf])(?:-sequence)?$/i.exec(file.type) || /\.(hei[cf])s?$/i.exec(file.name);
  return match?.[1].toUpperCase();
}

// A canvas JPEG loses the Apple pairing tag. Check it on the device, never send the ID.
// This is only a label for a locally prepared JPEG. Originals are checked by the host.
async function nativePhotoKind(file) {
  const limit = 256 * 1024;
  const parts = file.size > limit * 2 ? [file.slice(0, limit), file.slice(-limit)] : [file];
  for (const part of parts) {
    const buffer = await part.arrayBuffer();
    const text = new TextDecoder('latin1').decode(buffer);
    const start = text.indexOf('Apple iOS\0');
    if (start < 0 || start + 16 > buffer.byteLength) continue;
    const order = text.slice(start + 12, start + 14);
    if (order !== 'MM' && order !== 'II') continue;
    const le = order === 'II';
    const note = new DataView(buffer, start);
    const end = 16 + 12 * note.getUint16(14, le);
    if (end > note.byteLength) continue;
    for (let p = 16; p < end; p += 12) {
      if (note.getUint16(p, le) !== 0x11 || note.getUint16(p + 2, le) !== 2) continue;
      const size = note.getUint32(p + 4, le);
      const index = start + note.getUint32(p + 8, le);
      if ((size === 36 || size === 37) && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\0?$/i.test(
        text.slice(index, index + size))) return 'live';
    }
  }
  return 'still';
}

// Safari can display a Live Photo even if the host cannot decode its HEIF variant.
// Use the full, correctly oriented image behind the thumbnail, only on send.
async function photoJPEG(file, maxEdge) {
  const img = draftPhotos.get(file);
  if (!img) return null;
  // The picker can supply a different file name or MIME type. Check the container too.
  if (!heifType(file)) {
    const brand = await file.slice(4, 12).text();
    if (!/^ftyp(hei[csxm]|hev[csxm]|mif1|msf1)$/.test(brand)) return null;
  }
  if (!img.complete) await img.decode();
  const { naturalWidth: width, naturalHeight: height } = img;
  const edge = Math.max(width, height);
  if (!width || !height || edge > maxEdge || width * height > 50_000_000) return null;
  const scale = Math.min(1, 2560 / edge);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!jpeg?.size || jpeg.type !== 'image/jpeg') return null;
    return { blob: jpeg, photo: await nativePhotoKind(file).catch(() => 'still') };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function draftThumbnail(file, previewPhoto) {
  const url = URL.createObjectURL(previews.get(file)?.blob || file);
  urls.push(url);
  const button = thumbnail(url, file.name);
  const img = button.querySelector('img');
  draftPhotos.set(file, img);
  const format = heifType(file);
  if (!format || previews.has(file)) return button;

  // Prefer native previews. Only send the draft to the host if the user requests a preview.
  img.onerror = () => {
    button.replaceChildren(el('strong', '', format), el('span', '', '预览'));
    button.title = '在聊天服务上转换并预览 ' + file.name;
    button.setAttribute('aria-label', button.title);
    button.onclick = async () => {
      button.disabled = true;
      button.lastChild.textContent = '转换中';
      try {
        previews.set(file, await previewPhoto(file));
        if (!button.isConnected) return;
        const ready = draftThumbnail(file, previewPhoto);
        button.replaceWith(ready);
        if (!tray.hidden && !viewer.open) ready.click();
      } catch (error) {
        button.disabled = false;
        button.lastChild.textContent = '预览';
        toast(error.message);
      }
    };
  };
  return button;
}

export function showDraftImages(draft, update, previewPhoto) {
  if (displayed === draft.images) return;
  displayed = draft.images;
  for (const url of urls) URL.revokeObjectURL(url);
  urls.length = 0;
  draftPhotos.clear();
  tray.replaceChildren();
  tray.hidden = !displayed.length;
  for (const file of displayed) {
    const item = el('div', 'draft-image');
    const remove = tool('移除 ' + file.name, 'close', () => {
      draft.images = draft.images.filter((entry) => entry !== file);
      update();
      prompt.focus();
    });
    item.append(draftThumbnail(file, previewPhoto), remove);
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
    if (next.some((file) => !file.size || (!supported.includes(file.type) && !heifType(file)))) {
      return toast('请添加有效的 JPEG、PNG、WebP、GIF、HEIC 或 HEIF 图片。');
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

// The preview endpoint and browsers without native HEIF support can send the original.
export async function imagePayload(image, maxEdge) {
  if (image.id) return { id: image.id };
  let preview = previews.get(image);
  if (!preview && maxEdge) preview = await photoJPEG(image, maxEdge).catch(() => null);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = reader.result.slice(reader.result.indexOf(',') + 1);
      resolve({ name: image.name, data, photo: preview?.photo });
    };
    reader.onerror = reader.onabort = () => reject(Error('无法读取图片，请重新添加。'));
    reader.readAsDataURL(preview?.blob || image);
  });
}
