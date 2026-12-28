import { setupFooterSkater } from './assets/pet.js?v=0.4.0';

const $ = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const header = $('#head'), menu = $('.menu');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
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

function revealDetails(hash) {
  const section = document.getElementById(hash.slice(1));
  if (section?.matches('details')) section.open = true;
}
for (const link of all('a[href^="#"]')) link.addEventListener('click', () => revealDetails(link.hash));
revealDetails(location.hash);
window.addEventListener('hashchange', () => revealDetails(location.hash));

// 复制示例和安装命令。浏览器不允许访问剪贴板时保留手动复制入口。
function enableCopy(button, getText, label, iconOnly = false) {
  let timer;
  button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#copy"/></svg><span role="status"></span>';
  const status = $('span', button);
  function reset() {
    action(button, label, 'copy');
    status.textContent = iconOnly ? '' : label;
  }
  reset();
  button.onclick = async () => {
    clearTimeout(timer);
    const text = getText();
    try {
      await navigator.clipboard.writeText(text);
      action(button, '已复制', 'tick');
      status.textContent = '已复制';
      timer = setTimeout(reset, 1800);
    } catch {
      window.prompt('请手动复制以下内容', text);
    }
  };
}
for (const code of all('.guide pre code')) {
  const copy = document.createElement('button');
  copy.className = 'copy';
  code.after(copy);
  enableCopy(copy, () => code.textContent, '复制' + $('h3', code.closest('section')).textContent + '的命令', true);
}
for (const button of all('[data-prompt]')) enableCopy(button, () => button.dataset.prompt, button.textContent);

const table = $('.report table');
const body = table.tBodies[0];
const rows = Array.from(body.rows);
const headers = Array.from(table.tHead.rows[0].cells);
headers.forEach((header, i) => {
  const sort = document.createElement('button');
  const label = header.textContent;
  sort.setAttribute('aria-label', '按' + label + '排序');
  sort.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#sort"/></svg>';
  sort.prepend(label);
  header.replaceChildren(sort);
  sort.onclick = () => {
    const prev = header.getAttribute('aria-sort');
    const order = !prev ? 'ascending' : prev === 'ascending' ? 'descending' : null;
    for (const cell of headers) {
      cell.removeAttribute('aria-sort');
      $('use', cell).setAttribute('href', '#sort');
    }
    if (!order) return body.replaceChildren(...rows);
    header.setAttribute('aria-sort', order);
    $('use', header).setAttribute('href', '#down');
    const cell = row => row.cells[i].textContent.replace('−','-');
    const sorted = rows.slice().sort((a, b) => i ? Number(cell(a)) - Number(cell(b)) : cell(a).localeCompare(cell(b), 'zh-CN'));
    body.replaceChildren(...(order === 'ascending' ? sorted : sorted.reverse()));
  };
});
enableCopy($('#copy-table'), () => Array.from(table.rows, row =>
  Array.from(row.cells, cell => cell.textContent.replace('−', '-')).join('\t')).join('\n'), '复制表格');

const buttons = all('.chapters button');
const steps = all('.explanations article');
const panels = all('.source-panels figure');
function select(index) {
  buttons.forEach((button, i) => {
    button.setAttribute('aria-pressed', String(i === index));
    panels[i].hidden = steps[i].hidden = i !== index;
  });
}
buttons.forEach((button, i) => { button.onclick = () => select(i); });
select(0);

// 预览从首屏移动到图文栏，不接管滚轮或触摸滚动。
const preview = $('#preview');
const origin = $('.origin');
const destination = $('.destination');
const desktop = $('.desk');
const nav = all('nav a[href^="#"]');
const movie = $('#movie');
const film = $('.film');
const player = $('video', film);
const report = $('.report');
const trial = $('#trial');
const wide = matchMedia('(min-width:901px) and (min-height:635px) and (prefers-reduced-motion:no-preference)');
const unit = value => Math.max(0, Math.min(1, value));
const smooth = t => t * t * (3 - 2 * t);
let pending = false;
function align() {
  pending = false;
  const height = innerHeight;
  const center = (height + header.offsetHeight) / 2;
  const active = nav.findLast(link => $(link.hash).getBoundingClientRect().top <= center);
  if (wide.matches) {
    const a = origin.getBoundingClientRect(), b = destination.getBoundingClientRect();
    const start = Math.min(height * .24, center - a.height / 2);
    const end = center - b.height / 2;
    const distance = b.top - a.top;
    // 垂直方向跟随滚动，水平方向先让出左侧的文字区。
    const t = unit((start - a.top) / Math.max(1, distance + start - end));
    const x = smooth(unit(t * 1.6));
    const scale = 1 + (b.width / a.width - 1) * x;
    const transform = 'translate3d(' + (b.left - a.left) * x + 'px,' + distance * t + 'px,0) scale(' + scale + ')';
    const v = smooth(unit((height - film.getBoundingClientRect().top) / (height * .54)));
    const r = smooth(unit((height - trial.getBoundingClientRect().top) / (height * .48)));
    desktop.style.transform = transform;
    film.style.setProperty('--entry', v.toFixed(3));
    report.style.setProperty('--entry', r.toFixed(3));
  }
  for (const link of nav) {
    if (link === active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
function update() {
  if (!pending) requestAnimationFrame(align);
  pending = true;
}
function layout() {
  preview.classList.toggle('moving', wide.matches);
  if (!wide.matches) {
    desktop.style.transform = '';
    film.style.removeProperty('--entry');
    report.style.removeProperty('--entry');
  }
  align();
}
wide.addEventListener('change', layout);
window.addEventListener('scroll', update, {passive: true});
window.addEventListener('resize', update);
window.addEventListener('pageshow', update);
const geometry = new ResizeObserver(update);
for (const node of [origin, destination, preview, header]) geometry.observe(node);
layout();

// 靠近视频再加载。只在首次进入视口时静音播放一次，离开即暂停。
new IntersectionObserver(([entry], observer) => {
  if (!entry.isIntersecting) return;
  player.preload = 'auto';
  observer.disconnect();
}, {rootMargin: '320px'}).observe(movie);
let played = false;
player.addEventListener('play', () => { played = true; });
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) {
    if (!document.fullscreenElement) player.pause();
  } else if (entry.intersectionRatio >= .8 && !played && !reduce.matches && player.muted) {
    played = true;
    player.play().catch(() => {});
  }
}, {threshold: [0, .8]}).observe(player);
document.addEventListener('visibilitychange', () => { if (document.hidden) player.pause(); });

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
reduce.addEventListener('change', () => setStill(reduce.matches));
