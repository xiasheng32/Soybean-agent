import { clips, paint, setupFooterSkater } from '../assets/pet.js?v=skate';

const $ = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const header = $('#head');
const menu = $('.menu');
const nav = all('nav a');
const sections = nav.map(link => $(link.hash));
const dialog = $('dialog');

function showMenu(open) {
  header.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? '收起导航' : '展开导航');
  $('.menu path').setAttribute('d', open ? 'M6 6l12 12M6 18 18 6' : 'M4 8h16M4 16h16');
}
menu.onclick = () => showMenu(!header.classList.contains('open'));
document.addEventListener('click', e => {
  if (!menu.contains(e.target) && header.classList.contains('open')) showMenu(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && header.classList.contains('open')) {
    showMenu(false);
    menu.focus();
  }
});
matchMedia('(max-width: 860px)').addEventListener('change', () => showMenu(false));

let queued = false;
function updateNav() {
  const index = sections.findLastIndex(section => section.getBoundingClientRect().top <= innerHeight * .35);
  header.classList.toggle('scrolled', scrollY > 24);
  nav.forEach((link, i) => {
    if (index === i) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
  queued = false;
}
window.addEventListener('scroll', () => {
  if (!queued) requestAnimationFrame(updateNav);
  queued = true;
}, {passive: true});
updateNav();

// 离屏时停止绘制，保留 48 像素网格上每个动作原有的节奏。
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const toggles = all('.motion');
let paused = reduce.matches;
const pauseSkater = setupFooterSkater($('#skater'), $('.skate-rail'), paused);
function mascot(button, initial, actions) {
  const canvas = document.createElement('canvas');
  canvas.width = 56;
  canvas.height = 80;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  ctx.translate(4, 31);
  button.replaceChildren(canvas);
  let base = initial, pose = initial, frame = 0, next = 0, timer;
  let onScreen = false;

  function draw() {
    clearTimeout(timer);
    const [length, still] = clips[pose];
    paint(ctx, pose, paused ? still : frame);
    if (paused || document.hidden || !onScreen) return;
    timer = setTimeout(() => {
      if (++frame >= length) {
        frame = 0;
        pose = base;
      }
      draw();
    }, 100);
  }
  function play(action, persistent = false) {
    if (persistent) base = action;
    pose = action;
    frame = 0;
    draw();
  }
  button.onclick = () => play(actions[next++ % actions.length]);
  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    draw();
  }).observe(button);
  document.addEventListener('visibilitychange', draw);
  draw();
  return { play, draw };
}

const sprout = mascot($('#sprout'), 'wave', ['heart','dance','bloom','cheer','skip','water','computer','pull','wink']);
const guide = mascot($('#guide'), 'plant', ['wink','heart','dance','bloom']);
const helper = mascot($('#helper'), 'inspect', ['browse','think','computer','cheer']);
function setMotion(value) {
  paused = value;
  document.documentElement.classList.toggle('still', paused);
  document.documentElement.classList.toggle('animate', !paused);
  for (const toggle of toggles) {
    toggle.title = paused ? '开启动效' : '暂停动效';
    toggle.setAttribute('aria-label', toggle.title);
  }
  pauseSkater(paused);
  sprout.draw();
  helper.draw();
  guide.draw();
}
for (const toggle of toggles) {
  toggle.hidden = false;
  toggle.onclick = () => setMotion(!paused);
}
reduce.addEventListener('change', () => setMotion(reduce.matches));
setMotion(paused);

all('.details details').forEach(item => {
  item.ontoggle = () => {
    if (item.open) helper.play(item.dataset.pose, true);
    else helper.play($('.details details[open]')?.dataset.pose || 'idle', true);
  };
});

const choices = all('.choice');
const images = all('.shot img');
const stories = all('.story article');
const resetQuestion = enableCopy($('.story .copy-prompt'), () => $('h3', stories[current]));
const zoom = $('.zoom');
const large = $('picture', zoom);
let current = 0;
function loadLarge() {
  zoom.classList.remove('large');
  const source = images[current];
  $('img', large).src = source.src;
  $('img', large).alt = source.alt;
}
function select(index) {
  resetQuestion();
  current = (index + images.length) % images.length;
  guide.play(choices[current].dataset.pose, true);
  choices.forEach((button, i) => {
    button.setAttribute('aria-pressed', String(i === current));
    stories[i].hidden = i !== current;
    images[i].classList.toggle('active', i === current);
    images[i].setAttribute('aria-hidden', String(i !== current));
  });
  $('.caption').textContent = choices[current].textContent;
  $('.count').textContent = [current + 1, images.length].map(n => String(n).padStart(2, '0')).join(' / ');
  if (dialog.open) loadLarge();
}
select(0);
choices.forEach((button,i) => button.onclick = () => select(i));
all('.prev').forEach(btn => btn.onclick = () => select(current - 1));
all('.next').forEach(btn => btn.onclick = () => select(current + 1));
function move(e) {
  if (!['ArrowLeft','ArrowRight'].includes(e.key) || zoom.classList.contains('large')) return;
  e.preventDefault();
  select(current + (e.key === 'ArrowLeft' ? -1 : 1));
  if (e.target.closest('.choice')) choices[current].focus();
}
$('.tour').onkeydown = dialog.onkeydown = move;
$('.shot').onclick = () => {
  loadLarge();
  dialog.showModal();
};
$('.close').onclick = () => dialog.close();
dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
dialog.onclose = () => zoom.classList.remove('large');
zoom.onclick = e => {
  const x = e.offsetX / large.clientWidth;
  const y = e.offsetY / large.clientHeight;
  if (zoom.classList.toggle('large')) {
    zoom.scrollTo(large.clientWidth * x - zoom.clientWidth / 2, large.clientHeight * y - zoom.clientHeight / 2);
  }
};

let touch;
$('.shot').addEventListener('touchstart', e => { touch = e.touches[0]; }, {passive:true});
$('.shot').addEventListener('touchend', e => {
  if (!touch || e.touches.length) return;
  const dx = e.changedTouches[0].clientX - touch.clientX;
  const dy = e.changedTouches[0].clientY - touch.clientY;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) select(current - Math.sign(dx));
}, {passive:true});

// 点击封面后交给浏览器原生控件，保留音量、字幕和全屏操作。
const film = $('video');
const watch = $('.watch');
film.controls = false;
watch.hidden = false;
watch.onclick = async () => {
  watch.hidden = true;
  film.controls = true;
  film.focus();
  try {
    await film.play();
  } catch (error) {
    if (error.name !== 'AbortError') {
      $('.film-status').hidden = false;
    }
  }
};

const versions = $('.versions');
document.addEventListener('click', event => {
  if (!event.target.closest('.versions summary')) versions.open = false;
});
versions.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    versions.open = false;
    $('summary', versions).focus();
  }
});
versions.addEventListener('focusout', event => {
  if (!versions.contains(event.relatedTarget)) versions.open = false;
});

// 同一套复制反馈用于场景问题、创作提示词和安装步骤。
function enableCopy(button, source) {
  const label = $('span', button);
  const initial = label.textContent;
  let timer;
  function reset() {
    clearTimeout(timer);
    label.textContent = initial;
    $('use', button).setAttribute('href', '#copy');
  }
  button.onclick = async () => {
    reset();
    const content = source();
    try {
      await navigator.clipboard.writeText(content.textContent);
      $('use', button).setAttribute('href', '#tick');
      label.textContent = '已复制';
    } catch {
      window.getSelection().selectAllChildren(content);
      label.textContent = '已选中，请手动复制';
    }
    timer = setTimeout(reset, 1900);
  };
  return reset;
}
all('[data-copy]').forEach(button => enableCopy(button, () => $(button.dataset.copy)));
all('pre').forEach(block => {
  const button = document.createElement('button');
  button.className = 'copy';
  button.innerHTML = '<svg class="icon"><use href="#copy"/></svg><span role="status"></span>';
  button.setAttribute('aria-label', '复制' + $('h3', block.parentElement).textContent + '的命令');
  enableCopy(button, () => $('code', block));
  block.append(button);
});
