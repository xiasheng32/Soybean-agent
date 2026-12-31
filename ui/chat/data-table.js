import { el, tool, toast } from '../shared/ui.js';
import { copyText } from './code.js';

const compare = new Intl.Collator('zh-CN', { numeric: true });
const value = cell => cell.textContent.trim();
function number(s) {
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(s) ? parseFloat(s) / (s.endsWith('%') ? 100 : 1) : NaN;
}

export function tableView(table, title = '') {
  const figure = el('figure', 'data-table');
  const bar = el('figcaption');
  const body = table.tBodies[0];
  const headers = Array.from(table.tHead.rows[0].cells);
  const rows = Array.from(body?.rows || []);
  const copy = tool('复制表格', 'copy', async () => {
    const cells = Array.from(table.rows, row => Array.from(row.cells, cell => {
      const s = value(cell).replace(/[\t\r\n]+/g, ' ');
      return /^[=+@-]/.test(s) && isNaN(number(s)) ? "'" + s : s;
    }).join('\t'));
    await copyText(cells.join('\n'));
    toast('已复制表格，可粘贴到电子表格');
  });
  if (title) bar.append(el('strong', '', title));
  bar.append(copy);
  if (headers.length >= 7) figure.classList.add('wide');
  const scroll = el('div', 'table-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', title || '数据表格');
  // 短值和日期保持完整，长说明只在自己的列内换行。
  for (const row of table.rows) {
    for (const cell of row.cells) {
      const text = value(cell);
      const unit = cell.tagName === 'TH' && text.length > 12 && !cell.children.length &&
        text.match(/^(.+?)([（(].+?[）)])$/);
      if (unit) cell.replaceChildren(unit[1], el('span', 'column-unit', unit[2]));
      if (text.length > 32 || /[\u3000-\u9fff]/.test(text) && text.length > 18) {
        const wrap = el('span', 'cell-wrap');
        wrap.append(...cell.childNodes);
        cell.append(wrap);
      }
    }
  }
  for (const [i, th] of headers.entries()) {
    th.scope = 'col';
    if (rows.length < 2) continue;
    const numeric = rows.every(row => !isNaN(number(value(row.cells[i]))));
    if (numeric) {
      th.classList.add('numeric');
      rows.forEach(row => row.cells[i].classList.add('numeric'));
    }
    const sort = el('button', 'sort-column');
    sort.type = 'button';
    sort.title = '按' + value(th) + '排序';
    sort.setAttribute('aria-label', sort.title);
    sort.onclick = () => {
      const current = th.getAttribute('aria-sort');
      const direction = !current ? 1 : current === 'ascending' ? -1 : 0;
      headers.forEach(cell => cell.removeAttribute('aria-sort'));
      if (direction) th.setAttribute('aria-sort', direction > 0 ? 'ascending' : 'descending');
      const result = direction ? rows.slice().sort((a, b) => {
        const left = value(a.cells[i]), right = value(b.cells[i]);
        return direction * (numeric ? number(left) - number(right) : compare.compare(left, right));
      }) : rows;
      body.replaceChildren(...result);
    };
    th.append(sort);
  }
  table.replaceWith(figure);
  scroll.append(table);
  figure.append(bar, scroll);
  return figure;
}

export function dataTable({ title, columns, rows }) {
  const table = el('table');
  const head = table.createTHead().insertRow();
  for (const label of columns) head.append(el('th', '', label));
  const body = table.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const text of cells) row.insertCell().textContent = text;
  }
  return tableView(table, title);
}
