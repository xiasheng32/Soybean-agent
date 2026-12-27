import { el, icon } from './ui.js';

export const actions = {
  load_tools: '加载工具', read: '读取文件', ls: '查看目录', find: '查找文件', grep: '搜索文件',
  write: '写入文件', edit: '编辑文件', bash: '执行命令',
  web_search_exa: '搜索网页', web_fetch_exa: '读取页面',
  get_current_time: '查询时间', maps_weather: '查询天气',
  generate_image: '生成图片', generate_video: '生成视频', generate_3d: '生成 3D 模型',
  convert_live_photo: '转换照片',
  maps_geo: '查询地址', maps_text_search: '搜索地点', maps_around_search: '查询周边',
  maps_direction_driving: '规划路线', 'notion-search': '搜索 Notion', 'notion-fetch': '读取 Notion',
  'notion-create-pages': '新建 Notion 页面', 'notion-update-page': '更新 Notion 页面',
};

// Retired tools can still appear in stored conversation logs.
const historyLabels = { get_weather: '查询天气', calculate: '计算' };

function describe(block) {
  const label = block.label || block.host || '';
  // Older messages only saved "tool(argument) · 0.1s  result".
  const match = label.match(/^([\w-]+)(?:\((.*?)\))?(?: · \d+(?:\.\d+)?s\s|$)/);
  const name = block.name || match?.[1];
  const arg = block.subject ?? match?.[2] ?? '';
  if (name === 'convert_live_photo' && block.live) return ['转换实况照片', arg];
  if (!name && label.startsWith('已附加 ')) return ['附加文件', label.slice(4)];
  if (!name) return [block.failed ? '读取附件' : '调用工具', label];
  const subject = !block.subject && ['read', 'ls', 'write', 'edit'].includes(name)
    ? arg.split('/').at(-1) || arg : arg;
  const action = actions[name] || historyLabels[name];
  return [action || '调用工具', subject || (action ? '' : name)];
}

function stepLabel(node, action, subject, offset) {
  node.append(el('span', 'step-action', action));
  if (subject) node.append(el('bdi', 'step-subject', subject));
  if (offset) node.append(el('span', 'step-offset', '第 ' + offset + ' 行起'));
}

function pageLink(page) {
  const link = el('a', 'step-subject', page.title || page.url.href);
  link.href = page.url.href;
  link.title = page.url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

// Share one disclosure across progress updates, answered questions and tool calls.
class Activity {
  constructor(view) {
    this.counts = new Map();
    this.failures = 0;
    this.clarifications = 0;
    this.sources = view.sources;
    this.node = el('div', 'activity');
    this.head = el('div', 'activity-head');
    this.toggle = el('button', 'activity-toggle');
    this.toggle.type = 'button';
    this.title = el('span', 'activity-title');
    this.warning = el('span', 'activity-warning');
    this.toggle.append(this.title, this.warning, icon('chevron'));
    this.head.append(this.toggle);
    this.body = el('div', 'activity-body');
    this.body.id = 'activity-' + view.msg.id;
    this.toggle.setAttribute('aria-controls', this.body.id);
    this.toggle.onclick = () => {
      this.followSteps = this.body.inert;
      this.expand(this.followSteps);
    };
    this.list = el('div', 'activity-list');
    this.pending = el('div', 'activity-pending');
    this.list.append(this.pending);
    this.body.append(this.list);
    this.node.append(this.head, this.body);
    view.node.append(this.node);
    this.expand(false);
  }

  expand(open) {
    this.toggle.setAttribute('aria-expanded', String(open));
    this.body.inert = !open;
    if (this.running) this.refresh(this.running);
  }

  start(view) {
    this.working = true;
    this.node.hidden = false;
    // A later tool call identifies the preceding streamed text as an interim update.
    // Move its node intact so pending Markdown renders still land in the right place.
    if (view.text?.parentNode === view.node) {
      const note = el('div', 'activity-note');
      note.append(view.text);
      this.pending.before(note);
      // Resume a manually opened list if the apparent answer was just a progress update.
      if (this.followSteps) this.expand(true);
    }
  }

  add(block) {
    if (block.type === 'clarified') {
      this.clarifications++;
      const row = el('dl', 'activity-clarification');
      row.append(
        el('dt', '', '追问'), el('dd', '', block.question),
        el('dt', '', '补充'), el('dd', '', block.answer),
      );
      this.pending.before(row);
      this.refresh();
      return;
    }
    const [action, subject] = describe(block);
    if (block.failed) {
      this.failures++;
      this.lastFailure = action;
    } else this.counts.set(action, (this.counts.get(action) || 0) + 1);
    const row = el('details', 'activity-step' + (block.failed ? ' failed' : ''));
    const summary = el('summary');
    const detail = el('div', 'tool-log', block.label);
    const pages = (block.sourceIds || []).map(id => this.sources.get(id)).filter(Boolean);
    if (block.name === 'web_fetch_exa' && pages.length === 1) {
      summary.append(el('span', 'step-action', '已读取页面'), pageLink(pages[0]));
    } else {
      stepLabel(summary, block.failed ? action + '失败' : '已' + action, subject, block.offset);
      for (const page of pages) detail.append(pageLink(page));
    }
    summary.append(icon('chevron'));
    row.append(summary, detail);
    this.pending.before(row);
    this.refresh();
  }

  refresh(running) {
    this.running = running;
    const entries = [...this.counts].filter(([action]) =>
      action !== '加载工具' || (this.counts.size === 1 && !this.failures && !this.clarifications));
    const parts = entries.slice(0, 2).map(([action, count]) =>
      '已' + action + (count > 1 ? ' ' + count + ' 次' : ''));
    if (entries.length > 2) parts.push('另有 ' + (entries.length - 2) + ' 类操作');
    if (!parts.length && this.clarifications) {
      parts.push('已补充信息' + (this.clarifications > 1 ? ' ' + this.clarifications + ' 次' : ''));
    }
    this.pending.replaceChildren();
    this.title.replaceChildren();
    if (running) {
      const [action, subject] = describe(running);
      if (this.body.inert) stepLabel(this.title, '正在' + action, subject, running.offset);
      else this.title.textContent = parts.join('，') || '处理进度';
      stepLabel(this.pending, '正在' + action, subject, running.offset);
    } else {
      this.title.textContent = parts.join('，') || this.lastFailure || '处理记录';
    }
    this.warning.textContent = this.failures ? this.failures + ' 项失败' : '';
  }

  finish() {
    if (!this.working) return;
    this.working = false;
    this.refresh();
    this.node.hidden = this.list.childElementCount === 1;
    this.expand(false);
    for (const row of this.list.querySelectorAll('details[open]')) row.open = false;
    this.list.scrollTop = 0;
  }
}

export function activityFor(view) {
  view.activity ??= new Activity(view);
  view.activity.start(view);
  return view.activity;
}
