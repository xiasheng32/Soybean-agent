import { solarTerm } from './solar.js';

function greeting(date) {
  const hour = date.getHours();
  if (hour < 5 || hour >= 23) return '夜深了，还在忙吗？';
  if (hour < 9) return '早上好，去田里看看？';
  if (hour < 12) return '上午好，今天研究什么？';
  if (hour < 14) return '中午好，聊点什么？';
  if (hour < 18) return '下午好，试验顺利吗？';
  return '晚上好，整理数据吗？';
}

// 只在首页可见时按整点更新问候。
export function setupGreeting() {
  const title = document.getElementById('greeting');
  let timer;
  function refresh() {
    clearTimeout(timer);
    if (document.hidden || document.body.classList.contains('talking')) return;
    const now = new Date();
    const term = solarTerm(now);
    title.textContent = term ? '今日' + term[0] + '，' + ({
      green: '新芽初长', petals: '春意正好', rain: '雨润田间', grain: '田间正忙',
      sun: '夏日正长', leaves: '秋意渐浓', frost: '露凝叶尖', snow: '冬日安好',
    })[term[1]] : greeting(now);
    const next = new Date(now);
    next.setMinutes(60, 0, 0);
    timer = setTimeout(refresh, next - now + 50);
  }
  document.addEventListener('visibilitychange', refresh);
  return refresh;
}
