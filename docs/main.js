import { setupFooterSkater } from './assets/pet.js?v=0.4.0';

const $ = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const header = $('#head'), menu = $('.menu');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const versions = $('.versions');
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
  if (!$('summary', versions).contains(e.target)) versions.open = false;
});
versions.addEventListener('focusout', e => {
  if (e.relatedTarget && !versions.contains(e.relatedTarget)) versions.open = false;
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (header.classList.contains('open')) {
    showMenu(false);
    menu.focus();
  }
  if (versions.open) {
    versions.open = false;
    $('summary', versions).focus();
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

// 复制示例和试验结果。浏览器不允许访问剪贴板时保留手动复制入口。
function enableCopy(button, getText, label) {
  let timer;
  button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#copy"/></svg><span role="status"></span>';
  const status = $('span', button);
  function reset() {
    action(button, label, 'copy');
    status.textContent = label;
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
for (const button of all('[data-prompt]')) enableCopy(button, () => button.dataset.prompt, button.textContent);

const table = $('.report table');
const body = table.tBodies[0];
const rows = Array.from(body.rows);
const headers = Array.from(table.tHead.rows[0].cells);
function sortRows() {
  const index = headers.findIndex(h => h.hasAttribute('aria-sort'));
  if (index < 0) return body.replaceChildren(...rows);
  const direction = headers[index].getAttribute('aria-sort') === 'ascending' ? 1 : -1;
  const value = row => row.cells[index].textContent;
  const ordered = rows.slice().sort((a, b) => direction * (index
    ? parseFloat(value(a)) - parseFloat(value(b))
    : value(a).localeCompare(value(b), 'zh-CN')));
  body.replaceChildren(...ordered);
}
headers.forEach(header => {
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
    if (order) {
      header.setAttribute('aria-sort', order);
      $('use', header).setAttribute('href', '#down');
    }
    sortRows();
  };
});

const season = $('#season'), oil = $('#oil');
const yields = rows.map(row => [Number(row.dataset.previous), Number(row.cells[1].textContent)]);
function compareOil() {
  const rates = [20, oil.valueAsNumber, 23];
  const amounts = rows.map((row, i) => {
    const weight = yields[i][season.selectedIndex];
    // 用整数克计算，最后统一换算成公斤显示。
    const grams = weight * Math.round(rates[i] * 10);
    row.cells[1].textContent = weight;
    row.cells[2].textContent = rates[i] + '%';
    row.cells[3].textContent = (grams / 1000).toFixed(2);
    return grams;
  });
  const best = Math.max(...amounts);
  const winner = rows[amounts.indexOf(best)].cells[0].textContent;
  rows.forEach((row, i) => row.classList.toggle('leading', amounts[i] === best));
  const rate = oil.valueAsNumber.toFixed(1) + '%';
  $('.oil-control output').textContent = rate;
  oil.setAttribute('aria-valuetext', rate);
  $('#oil-up').disabled = oil.value === oil.max;
  $('#oil-down').disabled = oil.value === oil.min;
  const diff = amounts[1] - amounts[0];
  $('.result').textContent = '乙组比甲组' + (diff > 0 ? '多 ' : '少 ') +
    (Math.abs(diff) / 1000).toFixed(2) + ' 公斤/亩。' + winner + '最高。';
  sortRows();
}
season.onchange = oil.oninput = compareOil;
$('#oil-up').onclick = () => { oil.stepUp(); compareOil(); };
$('#oil-down').onclick = () => { oil.stepDown(); compareOil(); };
compareOil();
enableCopy($('#copy-trial'), () => '根据 @品种试验.xlsx 中 ' + season.value +
  '的亩产，假设甲、乙、丙三组含油率分别为 ' + rows.map(row => row.cells[2].textContent).join('、') +
  '，按相同水分口径计算各组的亩含油量，比较排名和甲乙两组的差距。', '复制问题');
enableCopy($('#copy-table'), () => [
  season.value + '（模拟）\t亩产（公斤/亩）\t含油率\t亩含油量（公斤/亩）',
  ...Array.from(body.rows, row => Array.from(row.cells, cell => cell.textContent).join('\t')),
].join('\n'), '复制表格');

function switchExamples(selector, figures = []) {
  const buttons = all(selector);
  function select(current) {
    buttons.forEach((button, index) => {
      const selected = button === current;
      button.setAttribute('aria-pressed', String(selected));
      document.getElementById(button.getAttribute('aria-controls')).hidden = !selected;
      if (figures[index]) {
        figures[index].hidden = !selected;
        figures[index].inert = !selected;
      }
    });
  }
  for (const button of buttons) button.onclick = () => select(button);
  select(buttons[0]);
}
switchExamples('.topics button');
switchExamples('.chapters button', all('.source-panels figure'));

// 首屏保留两端主界面，案例随页面滚动进入视口。
const preview = $('#preview');
const demos = [$('#illustration'), $('#trial')];
const nav = all('nav a[href^="#"]');
const movie = $('#movie');
const player = $('video', movie);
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
    for (const section of demos) {
      const entry = smooth(unit((height - section.getBoundingClientRect().top) / (height * .48)));
      section.style.setProperty('--entry', entry.toFixed(3));
    }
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
    for (const section of demos) section.style.removeProperty('--entry');
  }
  align();
}
wide.addEventListener('change', layout);
window.addEventListener('scroll', update, {passive: true});
window.addEventListener('resize', update);
window.addEventListener('pageshow', update);
const geometry = new ResizeObserver(update);
for (const node of [preview, header]) geometry.observe(node);
layout();

// 宽屏演示随滚动静音播放一次。小屏和减少动态效果模式保留封面，点按后再加载。
new IntersectionObserver(([entry], observer) => {
  if (!entry.isIntersecting || !wide.matches) return;
  player.preload = 'auto';
  observer.disconnect();
}, {rootMargin: '320px'}).observe(movie);
const playClip = $('.play-clip');
playClip.hidden = false;
player.controls = false;
function showControls() {
  playClip.hidden = true;
  player.controls = true;
}
playClip.onclick = () => {
  showControls();
  player.focus({preventScroll: true});
  player.play().catch(() => {});
};
player.addEventListener('playing', showControls, {once: true});
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) {
    if (!document.fullscreenElement) player.pause();
  } else if (entry.intersectionRatio >= .8 && !playClip.hidden && wide.matches && player.muted) {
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
