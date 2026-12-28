import { clips, paint, setupFooterSkater } from './assets/pet.js?v=skate';

const $ = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const header = $('#head');
const menu = $('.menu');
const nav = all('nav a');
const sections = nav.map(link => $(link.hash));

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
}
for (const toggle of toggles) {
  toggle.hidden = false;
  toggle.onclick = () => setMotion(!paused);
}
reduce.addEventListener('change', () => setMotion(reduce.matches));
setMotion(paused);

all('details').forEach(item => {
  item.ontoggle = () => {
    if (item.open) helper.play(item.dataset.pose, true);
    else helper.play($('details[open]')?.dataset.pose || 'idle', true);
  };
});

all('pre').forEach(block => {
  const copy = document.createElement('button');
  copy.className = 'copy';
  copy.innerHTML = '<svg class="icon"><use href="#copy"/></svg>';
  copy.setAttribute('aria-label', '复制' + $('h3', block.parentElement).textContent + '的命令');
  const code = $('code', block);
  let timer;
  copy.onclick = async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(code.textContent);
      $('use', copy).setAttribute('href', '#tick');
      copy.dataset.state = '已复制';
    } catch {
      window.getSelection().selectAllChildren(code);
      copy.dataset.state = '已选中，请手动复制';
    }
    timer = setTimeout(() => {
      delete copy.dataset.state;
      $('use', copy).setAttribute('href','#copy');
    }, 1900);
  };
  block.append(copy);
});
