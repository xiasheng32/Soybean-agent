import { el, icon } from '../shared/ui.js';
import { generatedMedia } from '../chat/attachments.js';

const $ = id => document.getElementById('library-' + id);
const kinds = {
  image: ['图片', 'image'],
  video: ['视频', 'video'],
};
const batch = 24;
const day = new Intl.DateTimeFormat('zh-CN', {year: 'numeric', month: '2-digit', day: '2-digit'});
const kindOf = file => file.endsWith('.mp4') ? 'video' : 'image';

function cover(item, kind) {
  const thumb = el('span', 'library-cover');
  const [label, shape] = kinds[kind];
  const badge = el('span', 'library-kind', label);
  badge.prepend(icon(shape));
  const fallback = () => thumb.replaceChildren(icon(shape), badge);
  fallback();
  if (kind === 'video') {
    const video = el('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = '/library/' + item.file + '#t=0.1';
    video.onerror = fallback;
    thumb.replaceChildren(video, badge, icon('resume'));
  } else {
    const img = el('img');
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = fallback;
    img.src = '/library/' + item.file;
    thumb.replaceChildren(img, badge);
  }
  return thumb;
}

// 历史视频只取用户停留的那一帧，不把视频文件交给图片模型。
async function videoFrame(video, title) {
  video.pause();
  if (video.readyState < 2 || video.seeking) throw Error('请先播放视频，再暂停到想引用的画面。');
  const canvas = el('canvas');
  const scale = Math.min(1, 2560 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .94));
  if (!blob) throw Error('无法读取视频画面，请换一帧重试。');
  return new File([blob], title + ' · 当前帧.jpg', {type: blob.type});
}

export function setupLibrary(api, onOpen, attach, activeDraft) {
  const dialog = document.getElementById('library');
  const grid = $('grid'), search = $('search'), filters = $('filters');
  const chosen = new Map();
  let picking = false, draft;
  let items = [], matches = [], filter = 'all', selected, opener, version = 0;

  const reference = item => ({library: item.file, name: item.title, size: item.size});

  function syncSelection() {
    const order = [...chosen.keys()];
    for (const card of grid.children) {
      if (!card.dataset.file) continue;
      const index = order.indexOf(card.dataset.file);
      card.setAttribute('aria-pressed', index >= 0);
      card.querySelector('.library-order').textContent = index >= 0 ? index + 1 : '';
    }
    $('hint').textContent = chosen.size ? '已选 ' + chosen.size + ' 张，按选择顺序引用。' : '按顺序选择图片，或打开视频选取一帧。';
    $('attach').disabled = !chosen.size;
    $('attach').textContent = chosen.size ? '引用 ' + chosen.size + ' 张' : '引用所选';
  }

  function insert(files, status) {
    const report = message => { status.textContent = message; };
    if (draft !== activeDraft()) return report('对话已切换，请重新选择资料。');
    if (attach(files, report)) dialog.close('attached');
  }
  $('attach').onclick = () => insert([...chosen.values()], $('hint'));
  $('use').onclick = async () => {
    const item = selected;
    const video = $('preview').querySelector('video');
    $('use').disabled = true;
    try {
      const file = video ? await videoFrame(video, item.title) : reference(item);
      if (dialog.open && selected === item) insert([...chosen.values(), file], $('error'));
    } catch (error) {
      if (selected === item) $('error').textContent = error.message;
    } finally {
      $('use').disabled = false;
    }
  };

  // 按卡片实际高度占用 4px 网格行，预留 12px 间距，下一张自动排到最短列。
  const masonry = new ResizeObserver(entries => {
    for (const {target, borderBoxSize} of entries) {
      const height = borderBoxSize[0].blockSize;
      if (height) target.style.gridRowEnd = 'span ' + Math.ceil((height + 12) / 4);
    }
  });

  function appendBatch() {
    const start = grid.childElementCount;
    for (const item of matches.slice(start, start + batch)) {
      const kind = kindOf(item.file);
      const card = el('button', 'library-card');
      card.dataset.kind = kind;
      card.title = item.title;
      const meta = el('span', 'library-meta', day.format(item.created));
      meta.append(el('span', '', item.model));
      card.append(cover(item, kind), el('span', 'library-title', item.title), meta);
      if (picking && kind === 'image') {
        card.dataset.file = item.file;
        const order = el('span', 'library-order');
        order.setAttribute('aria-hidden', 'true');
        card.firstChild.append(order);
        card.onclick = () => {
          if (!chosen.delete(item.file)) chosen.set(item.file, reference(item));
          syncSelection();
        };
      } else card.onclick = () => show(item, card);
      grid.append(card);
      masonry.observe(card);
    }
    $('more').hidden = grid.childElementCount >= matches.length;
    if (picking) syncSelection();
  }

  function render() {
    const query = search.value.toLowerCase().trim();
    matches = items.filter(item =>
      (filter === 'all' || kindOf(item.file) === filter) &&
      (item.title + ' ' + item.model).toLowerCase().includes(query));
    $('count').textContent = matches.length + ' 件';
    masonry.disconnect();
    grid.replaceChildren();
    $('scroll').scrollTop = 0;
    $('empty').hidden = !!matches.length;
    if (!matches.length) {
      const text = query ? '没有找到匹配的资料' :
        filter === 'all' ? '还没有生成的资料' : '还没有生成的' + kinds[filter][0];
      $('empty').replaceChildren(icon(query ? 'search' : 'library'), el('strong', '', text),
        el('p', '', query ? '试试其他名称或模型' : '在对话中生成后，作品会自动出现在这里。'));
    }
    appendBatch();
  }

  // 只在浏览资料时读取索引。忽略较晚返回的旧请求，避免重新显示刚移除的条目。
  async function refresh() {
    if (!dialog.open) return;
    const request = ++version;
    try {
      const data = await api('library');
      if (request !== version) return;
      items = data.filter(item => /\.(png|jpg|webp|mp4)$/.test(item.file));
      for (const file of chosen.keys()) if (!items.some(item => item.file === file)) chosen.delete(file);
      render();
    } catch (error) {
      if (request !== version) return;
      const retry = el('button', '', '重新加载');
      retry.onclick = refresh;
      $('empty').hidden = false;
      $('empty').replaceChildren(el('p', '', error.message), retry);
    }
  }

  function selectFilter(kind) {
    filter = kind;
    for (const b of filters.children) b.setAttribute('aria-pressed', b.dataset.kind === kind);
    render();
  }
  filters.onclick = event => {
    const kind = event.target.closest('button')?.dataset.kind;
    if (kind) selectFilter(kind);
  };
  search.oninput = render;
  $('more').onclick = appendBatch;

  function show(item, card) {
    selected = item;
    opener = card;
    $('list').hidden = $('count').hidden = true;
    $('detail').hidden = $('back').hidden = false;
    $('name').textContent = item.title;
    $('remove').hidden = picking;
    $('use').hidden = !attach || !!draft.clarifyDraft;
    $('use').textContent = kindOf(item.file) === 'video' ? '引用当前帧' : '引用到对话';
    $('date').textContent = new Date(item.created).toLocaleString('zh-CN');
    $('preview').replaceChildren(generatedMedia(null, item));
    $('detail').scrollTop = 0;
    $('back').focus({preventScroll: true});
  }

  function back() {
    $('preview').querySelector('video')?.pause();
    $('preview').replaceChildren();
    $('detail').hidden = $('back').hidden = $('confirm').hidden = true;
    $('list').hidden = $('count').hidden = $('remove').hidden = false;
    $('error').textContent = '';
    selected = null;
    if (dialog.open) (opener?.isConnected ? opener : $('close')).focus({preventScroll: true});
    opener = null;
  }
  $('back').onclick = back;
  $('remove').onclick = () => {
    $('confirm').hidden = false;
    $('use').hidden = $('remove').hidden = true;
    $('cancel').focus();
  };
  $('cancel').onclick = () => {
    $('confirm').hidden = true;
    $('remove').hidden = false;
    $('use').hidden = !attach || !!draft.clarifyDraft;
    $('error').textContent = '';
    $('remove').focus();
  };
  $('delete').onclick = async () => {
    const item = selected;
    $('delete').disabled = true;
    try {
      await api('library-remove', {file: item.file});
      if (!dialog.open) return;
      ++version;
      items = items.filter(entry => entry.file !== item.file);
      render();
      if (selected?.file === item.file) back();
    } catch (error) {
      if (selected === item) $('error').textContent = error.message;
    } finally {
      $('delete').disabled = false;
    }
  };

  function open(pick) {
    onOpen();
    dialog.returnValue = '';
    draft = activeDraft();
    picking = pick;
    $('title').textContent = pick ? '引用资料空间' : '资料空间';
    $('note').hidden = pick;
    $('selection').hidden = !pick;
    search.value = '';
    selectFilter('all');
    $('count').textContent = '';
    $('empty').textContent = '正在加载资料…';
    dialog.showModal();
    refresh();
  }
  $('open').onclick = () => open(false);
  $('close').onclick = () => dialog.close();
  dialog.oncancel = event => {
    if (!selected) return;
    event.preventDefault();
    if (!$('confirm').hidden) $('cancel').click();
    else back();
  };
  dialog.onclose = () => {
    ++version;
    back();
    masonry.disconnect();
    grid.replaceChildren();
    items = matches = [];
    chosen.clear();
    draft = null;
    if (dialog.returnValue === 'attached') document.getElementById('prompt').focus({preventScroll: true});
    else if (picking) document.getElementById('more-toggle').focus({preventScroll: true});
    else if (!$('open').getClientRects().length) document.getElementById('sidebar-toggle').focus({preventScroll: true});
  };
  return { refresh, pick: () => open(true) };
}
