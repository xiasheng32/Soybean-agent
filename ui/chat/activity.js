import { el, icon } from '../shared/ui.js';

export const actions = {
  todo: '更新任务清单',
  load_skill: '加载技能', load_tools: '加载工具', read: '读取文件', ls: '查看目录', find: '查找文件', grep: '搜索文件',
  write: '写入文件', edit: '编辑文件', bash: '执行命令',
  web_search_exa: '搜索网页', web_fetch_exa: '读取网页',
  search: '搜索网页', extract: '读取网页',
  tavily_search: '搜索网页', tavily_extract: '读取网页',
  generate_image: '生成图片', generate_video: '生成视频',
  show_table: '展示表格', show_images: '展示图片',
  convert_live_photo: '转换照片',
};

// Retired tools can still appear in stored conversation logs.
const historyLabels = {
  batch_search: '批量搜索', get_sub_domains: '查询搜索分类', score: '提交评分',
  web_search_advanced_exa: '高级搜索', agent_run: '启动研究', agent_run_status: '查询研究进度',
  tavily_crawl: '抓取网站', tavily_map: '网站地图', tavily_research: '深度研究',
  webSearch: '网页搜索',
  get_weather: '查询天气', calculate: '计算',
  maps_weather: '查询天气', maps_geo: '查询地址', maps_text_search: '搜索地点',
  maps_around_search: '查询周边', maps_direction_driving: '规划路线',
};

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
  return [action || '调用工具', subject];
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

// Keep public progress and adjacent calls together without moving them past the answer.
class Activity {
  constructor(view) {
    this.counts = new Map();
    this.failures = 0;
    this.clarifications = 0;
    this.sources = view.sources;
    this.node = el('div', 'activity');
    this.toggle = el('button', 'activity-toggle');
    this.toggle.type = 'button';
    this.title = el('span', 'activity-title');
    this.warning = el('span', 'activity-warning');
    this.arrow = icon('chevron');
    this.toggle.append(this.title, this.warning, this.arrow);
    this.body = el('div', 'activity-body');
    this.body.id = 'activity-' + view.msg.id + '-' + view.node.childElementCount;
    this.toggle.setAttribute('aria-controls', this.body.id);
    this.toggle.onclick = () => this.expand(this.body.inert);
    this.list = el('div', 'activity-list');
    this.pending = el('div', 'activity-pending');
    this.list.append(this.pending);
    this.body.append(this.list);
    this.node.append(this.toggle, this.body);
    view.node.append(this.node);
    this.expand(false);
  }

  expand(open) {
    if (!open && this.body.contains(document.activeElement)) this.toggle.focus({ preventScroll: true });
    this.toggle.setAttribute('aria-expanded', String(open));
    this.body.inert = !open;
    if (this.running) this.liveTitle();
  }

  add(block) {
    this.latest = block;
    if (block.type === 'progress') {
      this.pending.before(el('div', 'progress-note', block.text));
      return;
    }
    if (block.type === 'clarified') {
      this.clarifications++;
      const row = el('dl', 'activity-clarification');
      row.append(
        el('dt', '', '追问'), el('dd', '', block.question),
        el('dt', '', '补充'), el('dd', '', block.answer),
      );
      this.pending.before(row);
      return;
    }
    const [action, subject] = describe(block);
    if (block.failed) {
      this.failures++;
      this.lastFailure = action;
    } else this.counts.set(action, (this.counts.get(action) || 0) + 1);
    const row = el('details', 'activity-step' + (block.failed ? ' failed' : ''));
    const summary = el('summary');
    // 旧记录在摘要前保存了原始函数签名。参数和标题已由上方中文摘要展示。
    const log = (block.label || '').replace(/^[\w-]+(?:\(.*?\))? · (\d+(?:\.\d+)?)s\s+/, '用时 $1 秒 · ');
    const detail = el('div', 'tool-log', block.name === 'load_tools' && !block.failed ? '工具已就绪' : log);
    if (block.prompt) {
      detail.append(el('strong', 'prompt-heading', '实际提示词'), el('p', 'media-prompt', block.prompt));
    }
    const pages = (block.sourceIds || []).map(id => this.sources.get(id)).filter(Boolean);
    if (!block.failed && ['web_fetch_exa', 'tavily_extract', 'extract'].includes(block.name) && pages.length === 1) {
      summary.append(el('span', 'step-action', '已读取网页'), pageLink(pages[0]));
    } else {
      stepLabel(summary, block.failed ? action + '失败' : '已' + action, subject, block.offset);
      for (const page of pages) detail.append(pageLink(page));
    }
    summary.append(icon('chevron'));
    row.append(summary, detail);
    this.pending.before(row);
  }

  // The timer is the transient status node. Keep the disclosure and its contents
  // in place across phase changes, including when the reader opens a tool log.
  live(running, timer) {
    this.running = running;
    this.arrow.before(timer);
    this.title.setAttribute('role', 'status');
    this.warning.textContent = this.failures ? this.failures + ' 项失败' : '';
    this.liveTitle();
    return timer;
  }

  liveTitle() {
    const running = this.running;
    this.pending.replaceChildren();
    if (this.body.inert && running.name === 'generate_image' && this.latest?.type === 'progress'
        && this.latest.name === running.name) {
      this.title.textContent = this.latest.text;
    } else if (running.name) {
      const [action, subject] = describe(running);
      this.title.textContent = this.body.inert ? '' : '正在调用工具';
      stepLabel(this.body.inert ? this.title : this.pending, '正在' + action, subject, running.offset);
    } else if (this.body.inert && this.latest?.type === 'progress' && running.phase !== 'preparing') {
      this.title.textContent = this.latest.text;
    } else if (this.body.inert && this.latest?.type === 'tool' && !this.latest.failed && running.phase === 'thinking') {
      this.title.textContent = '已' + describe(this.latest)[0] + '，' + running.phaseLabel;
    } else {
      this.title.textContent = running.phaseLabel;
    }
  }

  summarize() {
    this.running = null;
    this.pending.replaceChildren();
    this.title.removeAttribute('role');
    const entries = [...this.counts];
    const actions = entries.filter(([action]) => action !== '加载工具');
    const visible = actions.length || this.failures || this.clarifications ? actions : entries;
    const parts = visible.slice(0, 2).map(([action, count]) =>
      '已' + action + (count > 1 ? ' ' + count + ' 次' : ''));
    if (visible.length > 2) parts.push('另有 ' + (visible.length - 2) + ' 类操作');
    if (!parts.length && this.clarifications) {
      parts.push('已补充信息' + (this.clarifications > 1 ? ' ' + this.clarifications + ' 次' : ''));
    }
    if (!parts.length && this.lastFailure) parts.push(this.lastFailure);
    this.title.textContent = parts.join('，') || this.latest?.text || '处理记录';
    this.warning.textContent = this.failures ? this.failures + ' 项失败' : '';
  }

  finish() {
    if (!this.working) return;
    this.working = false;
    if (!this.latest) return this.node.remove();
    this.summarize();
    // Close once at the answer boundary. Reopening while text streams must stick.
    this.expand(false);
  }
}

export function activityFor(view) {
  if (!view.activity?.working) view.activity = new Activity(view);
  view.activity.working = true;
  return view.activity;
}
