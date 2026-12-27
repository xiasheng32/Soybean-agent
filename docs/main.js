import { setupFooterSkater } from './assets/pet.js?v=0.3.0';

const $ = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const header = $('#head'), menu = $('.menu'), dialog = $('dialog');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const compact = matchMedia('(max-width: 960px), (max-height: 660px)');
const popups = all('.downloads, .versions');
function action(button, label, icon) {
  button.title = label;
  button.setAttribute('aria-label', label);
  $('use', button).setAttribute('href', '#' + icon);
}
function showMenu(open) {
  header.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? '收起导航' : '展开导航');
  $('path', menu).setAttribute('d', open ? 'M6 6l12 12M6 18 18 6' : 'M4 8h16M4 16h16');
}
menu.onclick = () => showMenu(!header.classList.contains('open'));
document.addEventListener('click', e => {
  if (!menu.contains(e.target)) showMenu(false);
  for (const popup of popups) if (!$('summary', popup).contains(e.target)) popup.open = false;
});
for (const popup of popups) {
  popup.addEventListener('focusout', e => {
    if (e.relatedTarget && !popup.contains(e.relatedTarget)) popup.open = false;
  });
}
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (header.classList.contains('open')) {
    showMenu(false);
    menu.focus();
  }
  for (const popup of popups) {
    if (!popup.open) continue;
    popup.open = false;
    $('summary', popup).focus();
  }
});
matchMedia('(max-width:860px)').addEventListener('change', () => showMenu(false));

function copyButton(source, label) {
  const button = document.createElement('button');
  button.className = label ? 'copy-prompt' : 'copy';
  button.innerHTML = '<svg class="icon"><use href="#copy"/></svg><span role="status"></span>';
  const status = $('span', button);
  const title = label || '复制' + $('h3', source.closest('section')).textContent + '的命令';
  let timer;
  function reset() {
    status.textContent = label || '';
    action(button, title, 'copy');
  }
  reset();
  button.onclick = async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(source.textContent);
      action(button, '已复制', 'tick');
      status.textContent = '已复制';
    } catch {
      window.getSelection().selectAllChildren(source);
      status.textContent = '已选中，请手动复制';
    }
    timer = setTimeout(reset, 2000);
  };
  return button;
}
for (const el of all('pre code')) el.after(copyButton(el));
for (const el of all('.story h3')) el.after(copyButton(el, '复制问题'));
for (const el of all('.gallery-info p')) $('small', el.parentElement).after(copyButton(el, '复制提示词'));

// 场景完全在客户端播放。演示不读取麦克风、文件或本机服务。
const tour = $('.tour'), stage = $('.stage'), screen = $('.screen'), app = $('.app');
const choices = all('.choice'), stories = all('.story article'), recent = all('.recent span');
const answers = all('.answer'), clips = all('.app video'), library = $('.collection');
const specs = $('.specs');
const prompt = $('.question'), draft = $('.draft'), play = $('.playback');
const textRows = answers.map(answer => all('small, strong, p', answer).map(node => ({node, text: node.textContent})));
const duration = 12000;
let current = 0, time = 0, last = 0, frame = 0, inView = false, chapter = -1;
let paused = reduce.matches, finished = false;
function write(el, value) {
  if (el.textContent !== value) el.textContent = value;
}
function render() {
  const question = $('h3', stories[current])?.textContent || '';
  const typing = current < 4 && time < 2300;
  const thinking = current < 4 && time >= 2300 && time < 3100;
  const partial = question.slice(0, Math.ceil(question.length * Math.min(1, time / 1950)));
  write(prompt, current === 0 ? partial : question);
  write(draft, typing && current > 0 ? partial || (current === 1 ? '请说话…' : '输入问题…') : '继续提问…');
  app.classList.toggle('typing', typing);
  app.classList.toggle('thinking', thinking);
  app.classList.toggle('streaming', time >= 3100 && time < 8100);
  if (current === 1 && typing) app.style.setProperty('--pulse', .7 + .42 * Math.sin(time / 93));
  specs.hidden = current !== 3 || time < 2450 || time >= 4440;
  specs.classList.toggle('confirm', time > 4140);
  if (current < 3) {
    const rows = textRows[current];
    const total = rows.reduce((sum, r) => sum + r.text.length, 0);
    let visible = Math.floor(total * Math.max(0, time - 3100) / 4750);
    for (const {node, text} of rows) {
      write(node, text.slice(0, Math.max(0, visible)));
      node.classList.toggle('cursor', visible >= 0 && visible < text.length);
      visible -= text.length;
    }
  }
  if (current === 4) {
    library.classList.toggle('filtered', time > 2700 && time < 10500);
    library.classList.toggle('detail', time > 4650 && time < 10500);
  }
  $('.progress').style.transform = 'scaleX(' + time / duration + ')';
  syncVideo();
}
function running() {
  return !paused && !finished && !document.hidden && (inView || dialog.open);
}
function syncVideo() {
  const activeClip = current === 3 && time >= 4440 ? clips[0] :
    current === 4 && time >= 4650 && time < 10500 ? clips[1] : null;
  for (const clip of clips) {
    if (running() && clip === activeClip) {
      if (clip.paused && !clip.ended && !clip.dataset.failed) {
        clip.play().catch(e => { if (e.name !== 'AbortError') clip.dataset.failed = 'true'; });
      }
    } else if (!clip.paused) clip.pause();
  }
}
function select(index, final = false) {
  const resume = finished;
  finished = false;
  current = (index + choices.length) % choices.length;
  time = final ? duration : 0;
  app.dataset.scene = current;
  choices.forEach((button, i) => {
    button.setAttribute('aria-pressed', String(i === current));
    stories[i].classList.toggle('current', i === current);
    if (answers[i]) answers[i].hidden = i !== current;
    recent[i]?.classList.toggle('current', i === current);
  });
  write($('.chat-title'), recent[current]?.textContent || '资料空间');
  write($('.caption'), choices[current].textContent);
  write($('.count'), '0' + (current + 1) + ' / 05');
  $('.pod').hidden = current !== 0;
  library.hidden = current !== 4;
  $('.exchange').hidden = current === 4;
  for (const clip of clips) {
    clip.pause();
    if (clip.readyState) clip.currentTime = 0;
  }
  render();
  if (resume) setPaused(paused);
}
function tick(now) {
  if (!running()) return;
  if (!last || now - last >= 33) {
    time += last ? Math.min(100, now - last) : 0;
    last = now;
    if (time >= duration) {
      // 滚动阅读时停在对应章节，不替访客滚动页面。
      if (chapter >= 0 && !dialog.open) {
        time = duration;
        finished = true;
        render();
        action(play, '播放演示', 'play');
        return;
      }
      select(current + 1);
    } else render();
  }
  frame = requestAnimationFrame(tick);
}
function schedule() {
  cancelAnimationFrame(frame);
  last = 0;
  if (running()) frame = requestAnimationFrame(tick);
  syncVideo();
}
function setPaused(value) {
  paused = value;
  action(play, paused ? '播放演示' : '暂停演示', paused ? 'play' : 'pause');
  schedule();
}
function go(index) {
  const next = (index + choices.length) % choices.length;
  if (chapter >= 0 && !dialog.open) {
    chapter = next;
    stories[next].scrollIntoView({block: 'center', behavior: 'instant'});
  }
  select(next, paused);
}
play.onclick = () => {
  const start = paused || finished;
  if (start && time >= duration) select(current);
  setPaused(!start);
};
$('.replay').onclick = () => { select(current); setPaused(false); };
choices.forEach((button, i) => button.onclick = () => go(i));
$('.prev').onclick = () => go(current - 1);
$('.next').onclick = () => go(current + 1);
screen.onkeydown = e => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  go(current + (e.key === 'ArrowRight' ? 1 : -1));
  if (e.target.closest('.choice')) choices[current].focus();
};
let touch;
app.addEventListener('touchstart', e => { touch = e.touches.length === 1 ? e.touches[0] : null; }, {passive: true});
app.addEventListener('touchend', e => {
  if (!touch || e.touches.length) return;
  const dx = e.changedTouches[0].clientX - touch.clientX;
  const dy = e.changedTouches[0].clientY - touch.clientY;
  if (Math.abs(dx) > Math.max(50, Math.abs(dy) * 1.5)) go(current - Math.sign(dx));
}, {passive: true});

const expand = $('.expand');
expand.onclick = () => {
  if (dialog.open) return dialog.close();
  stage.style.height = stage.offsetHeight + 'px';
  dialog.append(screen);
  action(expand, '退出放大', 'close');
  dialog.showModal();
  expand.focus({preventScroll: true});
  schedule();
};
dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
dialog.onclose = () => {
  stage.append(screen);
  stage.style.height = '';
  action(expand, '放大演示', 'expand');
  expand.focus({preventScroll: true});
  if (chapter >= 0 && current !== chapter) go(current);
  schedule();
};
new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting;
  schedule();
}, {threshold: 0}).observe($('.device'));
document.addEventListener('visibilitychange', schedule);
select(0, paused);
setPaused(paused);

// 原生页面滚动。窄屏直接显示当前场景的说明，避免滚动时强制换页。
const nav = all('nav a[href^="#"]');
let pending = false;
function align() {
  pending = false;
  if (dialog.open) return;
  const top = tour.getBoundingClientRect().top;
  const position = innerHeight * .53;
  const active = nav.findLast(link => $(link.hash).getBoundingClientRect().top <= position);
  for (const link of nav) {
    if (link === active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
  const progress = compact.matches ? 0 : Math.max(0, Math.min(1, (220 - top) / 480));
  const t = reduce.matches ? +(progress > .5) : progress * progress * (3 - 2 * progress);
  tour.style.setProperty('--t', t.toFixed(4));
  const index = compact.matches ? -1 : stories.findLastIndex(el => el.getBoundingClientRect().top <= position);
  if (index === chapter) return;
  chapter = index;
  if (index >= 0) select(index, paused);
  else if (finished) select(current);
}
function update() {
  if (!pending) requestAnimationFrame(align);
  pending = true;
}
window.addEventListener('scroll', update, {passive: true});
window.addEventListener('resize', update);
align();

const model = $('model-viewer');
const formats = all('.formats button'), works = all('.work'), descriptions = all('.gallery-info article');
function chooseWork(i) {
  formats.forEach((button, j) => {
    button.setAttribute('aria-pressed', String(i === j));
    works[j].hidden = descriptions[j].hidden = i !== j;
  });
  if (i !== 2) $('.work video').pause();
}
formats.forEach((button, i) => button.onclick = () => chooseWork(i));
$('.story a[href="#media"]').onclick = () => chooseWork(0);
function modelFallback() {
  $('#model-hint').textContent = '此浏览器无法显示交互模型。可下载 GLB 或切换到视频查看。';
  model.replaceWith($('img', model));
  $('.reset').hidden = true;
}
model.addEventListener('error', modelFallback, {once: true});
new IntersectionObserver(([entry], observer) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  import('./assets/model-viewer.min.js').catch(modelFallback);
}, {rootMargin: '500px'}).observe($('.exhibit'));
$('.reset').onclick = () => {
  model.cameraOrbit = '-26deg 72deg auto';
  model.cameraTarget = 'auto auto auto';
  model.fieldOfView = 'auto';
  model.jumpCameraToGoal?.();
};

const motion = $('.motion');
const stopSkater = setupFooterSkater($('#skater'), $('.skate-rail'), reduce.matches);
let still;
function setStill(value) {
  still = value;
  stopSkater(still);
  action(motion, still ? '播放小豆芽动画' : '暂停小豆芽动画', still ? 'play' : 'pause');
}
motion.onclick = () => setStill(!still);
setStill(reduce.matches);
reduce.addEventListener('change', () => {
  setStill(reduce.matches);
  select(current, reduce.matches);
  setPaused(reduce.matches);
  align();
});
