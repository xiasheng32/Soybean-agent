import { setupFooterSkater } from './assets/pet.js?v=0.5.1';

const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const versions = $('.versions');
function action(button, label, icon) {
  button.title = label;
  button.setAttribute('aria-label', label);
  button.querySelector('use').setAttribute('href', '#' + icon);
}

function choose(button) {
  for (const item of button.parentElement.children) item.setAttribute('aria-pressed', String(item === button));
}

const shot = $('.shot img'), zoom = $('#zoom');
for (const button of all('[data-view]')) {
  button.onclick = () => {
    choose(button);
    shot.src = 'shots/' + button.dataset.view + '-050.webp';
    shot.alt = button.dataset.alt;
  };
}
$('.shot').onclick = () => {
  const image = $('#zoom img');
  image.src = shot.src;
  image.alt = shot.alt;
  $('#zoom span').textContent = shot.alt;
  zoom.showModal();
};
zoom.onclick = event => { if (event.target === zoom) zoom.close(); };
document.addEventListener('click', event => { if (!event.target.closest('.versions summary')) versions.open = false; });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && versions.open) {
    versions.open = false;
    $('.versions summary').focus();
  }
});

// 测算和下载使用同一份样表。用千分数计算，避免浮点舍入影响追平判断。
const oil = $('#oil');
let year = 2026, column = 0, order = 0, sample = [];
async function setupTrial() {
  const controls = all('.board button, .board input');
  controls.forEach(item => item.disabled = true);
  try {
    const response = await fetch($('#trial [download]').href);
    if (!response.ok) throw Error();
    sample = (await response.text()).trim().split(/\r?\n/).slice(1).map(line => {
      const [date, group, amount, rate] = line.split(',');
      return {year: Number(date), group, amount: Number(amount), rate: Math.round(Number(rate) * 10)};
    });
    reset();
    controls.forEach(item => item.disabled = false);
  } catch {
    $('#result').textContent = '未能读取样表，请刷新页面或下载 CSV。';
  }
}

function reset() {
  oil.value = sample.find(item => item.year === year && item.group === '乙组').rate / 10;
  order = column = 0;
  render();
}
function render() {
  const rate = Math.round(oil.valueAsNumber * 10);
  const rows = sample.filter(item => item.year === year).map(item => {
    const current = item.group === '乙组' ? rate : item.rate;
    return [item.group, item.amount, current, item.amount * current];
  });
  const delta = rows.find(r => r[0] === '乙组')[3] - rows.find(r => r[0] === '甲组')[3];
  const result = delta === 0 ? '乙组追平了甲组。' :
    '乙组每亩比甲组' + (delta > 0 ? '多' : '少') + ' ' + (Math.abs(delta) / 1000).toFixed(2) + ' 公斤油。';
  $('output').value = (rate / 10).toFixed(1) + '%';
  oil.setAttribute('aria-valuetext', $('output').value);
  $('#result').textContent = result;
  for (const button of all('[data-sort]')) {
    button.parentElement.setAttribute('aria-sort', column === +button.dataset.sort && order ?
      (order > 0 ? 'ascending' : 'descending') : 'none');
  }
  if (order) rows.sort((a, b) => (a[column] - b[column]) * order);
  $('tbody').replaceChildren(...rows.map(([group, amount, pct, value]) => {
    const row = document.createElement('tr');
    if (group === '乙组') row.className = 'current';
    for (const text of [group, amount, (pct / 10).toFixed(1) + '%', (value / 1000).toFixed(2)]) {
      row.insertCell().textContent = text;
    }
    return row;
  }));
}
for (const button of all('[data-sort]')) {
  button.onclick = () => {
    const next = +button.dataset.sort;
    order = next !== column || !order ? 1 : order > 0 ? -1 : 0;
    column = next;
    render();
  };
}
for (const button of all('[data-year]')) {
  button.onclick = () => {
    if (year === +button.dataset.year) return;
    year = +button.dataset.year;
    choose(button);
    reset();
  };
}
oil.oninput = render;
$('.reset').onclick = reset;
setupTrial();

function tableText() {
  return ['年份\t组别\t亩产(公斤/亩)\t含油率\t亩含油量(公斤/亩)',
    ...all('tbody tr').map(row => [year, ...Array.from(row.cells, cell => cell.textContent)].join('\t'))].join('\n');
}
for (const button of all('[data-copy]')) {
  const label = button.querySelector('span'), key = button.dataset.copy;
  const original = label.textContent;
  let timer;
  button.onclick = async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(key === 'table' ? tableText() : $('#' + key).textContent);
      label.textContent = '已复制';
      button.querySelector('use').setAttribute('href', '#tick');
    } catch {
      label.textContent = '请手动复制';
    }
    timer = setTimeout(() => {
      label.textContent = original;
      button.querySelector('use').setAttribute('href', '#copy');
    }, 1800);
  };
}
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
