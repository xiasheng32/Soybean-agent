import { el, icon } from '../shared/ui.js';

export function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) {
    return Math.floor(minutes / 60) + ' 小时' + (minutes % 60 ? ' ' + minutes % 60 + ' 分钟' : '');
  }
  if (minutes) return minutes + ' 分钟' + (seconds % 60 ? ' ' + seconds % 60 + ' 秒' : '');
  return seconds + ' 秒';
}

const plan = document.getElementById('todo');
const toggle = document.getElementById('todo-toggle');
const count = document.getElementById('todo-count');
const track = document.querySelector('#todo-track span');
const list = document.getElementById('todo-list');
const todoLabels = {pending: '待处理', in_progress: '进行中', completed: '已完成'};
let shown;
function expandPlan(open) {
  toggle.setAttribute('aria-expanded', String(open));
  toggle.title = open ? '收起任务清单' : '展开任务清单';
  list.hidden = !open;
  if (open) {
    const active = list.querySelector('.in_progress');
    if (active && (active.offsetTop < list.scrollTop ||
        active.offsetTop + active.offsetHeight > list.scrollTop + list.clientHeight)) {
      list.scrollTop = active.offsetTop - list.clientHeight / 3;
    }
  }
}
toggle.onclick = () => expandPlan(list.hidden);

export function syncTodos(msg) {
  const items = msg?.todos;
  if (!items?.length || msg.clarification || items.every(t => t.status === 'completed')) {
    plan.hidden = true;
    shown = null;
    return;
  }
  // 刷新后每次轮询都会得到新数组。内容没变时，保留用户滚动到的位置。
  if (shown === items || (shown?.length === items.length && plan.dataset.message === msg.id &&
      items.every((t, i) => t.content === shown[i].content && t.status === shown[i].status))) return;
  shown = items;
  const done = items.filter(t => t.status === 'completed').length;
  count.textContent = done + ' / ' + items.length;
  track.style.width = 100 * done / items.length + '%';
  list.replaceChildren(...items.map(item => {
    const row = el('li', item.status);
    const marker = el('span', 'todo-marker');
    marker.setAttribute('role', 'img');
    marker.setAttribute('aria-label', todoLabels[item.status]);
    if (item.status === 'completed') marker.append(icon('check'));
    row.append(marker, el(item.status === 'completed' ? 's' : 'span', 'todo-text', item.content));
    return row;
  }));
  const keepClosed = plan.dataset.message === msg.id && list.hidden;
  plan.dataset.message = msg.id;
  plan.hidden = false;
  expandPlan(!keepClosed);
}
