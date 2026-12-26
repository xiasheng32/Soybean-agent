const paths = {
  panel: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16',
  plus: 'M12 5v14M5 12h14',
  folder: 'M3 5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  terminal: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM6 9l3 3-3 3m6 0h5',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5.5 5-5.5 15 0 20 5.5-5 5.5-15 0-20Z',
  page: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 12h8M8 16h6',
  image: 'M5 3.5h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM3 17l5-5 4 4 5-6 4 4M10.5 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z',
  video: 'M4 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM16 10l6-4v12l-6-4',
  close: 'M6 6l12 12M18 6 6 18',
  compose: 'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M10 14l1-4 8-8 3 3-8 8-4 1',
  toolbox: 'M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M4 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM2 12h20m-15-1v3m10-3v3',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  refresh: 'M21 10a9 9 0 0 0-15-5L3 8m0-5v5h5m-5 6a9 9 0 0 0 15 5l3-3m0 5v-5h-5',
  book: 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14',
  seedling: 'M5 21h14M12 21V11M12 15C6 15 3 12 3 7c6 0 9 3 9 8ZM12 11c0-5 3-8 9-8 0 5-3 8-9 8Z',
  seed: 'M5 8C9 3 16 1 20 6s0 13-6 15C6 23 0 16 5 8ZM8 14c1-3 3-5 6-6',
  bug: 'M8 3l2 2m6-2-2 2M8 9a4 4 0 0 1 8 0M6 12a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v3a6 6 0 0 1-12 0zM12 13v8M3 8l3 3m15-3-3 3M2 14h4m12 0h4M3 20l4-3m14 3-4-3',
  field: 'M2 13h20M7 13a5 5 0 0 1 10 0M12 3v2M4 6l1.5 1.5M20 6l-1.5 1.5M3 21l6-8m3 8v-8m9 8-6-8',
  send: 'M12 20V4m-7 7 7-7 7 7',
  pause: 'M8 6v12M16 6v12',
  resume: 'M7 5.5a1 1 0 0 1 1.5-.85l11 6.5a1 1 0 0 1 0 1.7l-11 6.5a1 1 0 0 1-1.5-.85Z',
  stop: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
  more: 'M5 12h.25M12 12h.25M19 12h.25',
  edit: 'M3 21l4.5-1L21 6.5 17.5 3 4 16.5 3 21ZM14 6.5l3.5 3.5',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7',
  copy: 'M9 9h12v12H9zM15 5V3H3v12h2',
  arrow: 'M6 18 18 6M7 6h11v11',
  chevron: 'M6 9l6 6 6-6',
};
export function el(tag, cls = '', text = '') {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text) element.textContent = text;
  return element;
}
export function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[key]);
  if (key === 'more') path.setAttribute('stroke-width', '3');
  svg.append(path);
  return svg;
}
export function tool(label, shape, click) {
  const b = el('button', 'icon');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(icon(shape));
  b.addEventListener('click', () =>
    Promise.resolve()
      .then(click)
      .catch((e) => toast(e.message)),
  );
  return b;
}

export function setupPicker(name, onOpen, onClose = () => {}) {
  const picker = document.getElementById(name + '-picker'),
    toggle = document.getElementById(name + '-toggle'),
    panel = document.getElementById(name + '-panel');
  function close(restoreFocus = false) {
    if (panel.inert) return;
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus({ preventScroll: true });
    panel.inert = true;
    onClose();
  }
  function open() {
    panel.inert = false;
    toggle.setAttribute('aria-expanded', 'true');
    onOpen();
  }
  function dismissOutside(event) {
    if (!picker.contains(event.target)) close();
  }
  toggle.onclick = () => panel.inert ? open() : close(true);
  picker.addEventListener('keydown', (event) => {
    if (panel.inert || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  });
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  window.addEventListener('blur', () => close());
  toggle.disabled = false;
  return { open, close };
}

const starterTopics = [
  ['大豆选种', 'seed', [
    {
      online: '今年我们这儿主推哪些高产稳产的大豆品种？',
      offline: '看大豆种子包装，怎么知道适不适合本地种？',
    },
    '地里浇不上水，怎么挑耐旱的大豆品种？',
    '自家收的大豆能留到明年当种子吗？',
    {
      image: '画一张适合机收的大豆株型图，标出底荚高度',
      fallback: '怕赶上早霜，怎么选能及时成熟的大豆品种？',
    },
    {
      video: '生成一段 5 秒视频，演示如何挑出破损的豆种',
      fallback: '大豆和玉米套种，怎么选耐阴的品种？',
    },
  ]],
  ['播种出苗', 'seedling', [
    {
      online: '看看本地天气，这几天适合播大豆吗？',
      offline: '地温多少、土有多湿才适合播大豆？',
    },
    '一亩地要几斤大豆种子？行距、株距留多少？',
    '大豆出苗不齐，缺多少苗才要补种？',
    {
      image: '画一张大豆播种示意图，标出行距、株距和播深',
      fallback: '大豆播多深合适？地干和地湿有区别吗？',
    },
    {
      video: '生成一段 5 秒延时视频，展示大豆破土出苗',
      fallback: '大豆刚播完就下大雨，地面结硬壳了怎么办？',
    },
  ]],
  ['田间管理', 'field', [
    '大豆开花多、结荚少，怎么保花保荚？',
    '大豆叶子中午打蔫，怎么判断该不该浇水？',
    '大豆开始结荚了，怎么看还要不要追肥？',
    {
      image: '画一张大豆开花、结荚、鼓粒三个阶段的对比图',
      fallback: '大豆秧长得太旺，怎么防倒伏？',
    },
    {
      video: '生成一段 5 秒慢动作视频，展示大豆炸荚掉粒',
      fallback: '大豆什么时候收，豆荚不容易炸开掉粒？',
    },
  ]],
  ['病虫防治', 'bug', [
    {
      online: '查查本地最新预报，大豆田要防哪些病虫害？',
      offline: '大豆叶子上长了褐斑，怎么分辨是哪种病？',
    },
    '大豆叶背有蚜虫，多到什么程度才要防治？',
    '大豆食心虫钻进豆荚前，怎么发现和防治？',
    {
      image: '画一张大豆根系对比图，标出根腐病症状',
      fallback: '大豆黄叶烂根，是水淹了还是得了根腐病？',
    },
    {
      video: '生成一段 5 秒微距视频，展示瓢虫捕食大豆蚜虫',
      fallback: '大豆该收了，叶子还绿、豆荚却是空的，怎么回事？',
    },
  ]],
  ['科研前沿', 'book', [
    {
      online: '检索近一年大豆高油高蛋白协同改良的论文，附 DOI',
      offline: '为大豆蛋白与油分协同改良拟中英文检索词',
    },
    {
      online: '查阅 HiEGP 原文，评估大豆百粒重的跨环境预测精度',
      offline: '如何验证大豆 AI 育种模型的跨环境预测精度？',
    },
    {
      online: '近两年哪些大豆抗旱研究有多点田间试验支持？',
      offline: '如何评估大豆抗旱研究中盆栽结果的田间适用性？',
    },
    {
      image: '画一张大豆泛基因组的核心与可变基因示意图',
      fallback: '如何用大豆泛基因组分析结构变异与抗病性的关联？',
    },
    {
      video: '生成一段 5 秒视频，立体展示大豆根瘤剖面',
      fallback: '大豆根瘤单细胞图谱揭示了哪些固氮机制？',
    },
  ]],
];

export function setupStarters(input, updateForm, config) {
  const tools = new Set(config.custom_tools);
  const prompts = new Set(starterTopics.flatMap(([, , items]) =>
    items.flatMap(item => typeof item === 'string' ? item : Object.values(item))));
  const root = document.getElementById('starters');
  const topics = document.getElementById('starter-topics');
  const panel = document.getElementById('starter-panel');
  const title = document.getElementById('starter-title');
  const questions = document.getElementById('starter-questions');
  let active;
  function close(restoreFocus = false) {
    if (!active) return;
    panel.hidden = true;
    topics.inert = false;
    active.setAttribute('aria-expanded', 'false');
    if (restoreFocus) active.focus({ preventScroll: true });
    active = null;
  }
  function choose(question) {
    close();
    const draft = input.value.trimEnd();
    const replace = !draft || prompts.has(draft);
    input.value = replace ? question : draft + '\n' + question;
    updateForm();
    input.focus();
  }
  for (const [label, shape, items] of starterTopics) {
    const button = el('button', '', label);
    button.type = 'button';
    button.prepend(icon(shape));
    button.setAttribute('aria-controls', panel.id);
    button.setAttribute('aria-expanded', 'false');
    button.onclick = () => {
      active = button;
      button.setAttribute('aria-expanded', 'true');
      title.replaceChildren(icon(shape), label);
      const mode = config.web?.available && navigator.onLine ? 'online' : 'offline';
      questions.replaceChildren(...items.map(option => {
        let media, question = option;
        if (typeof option !== 'string') {
          if (option.image && tools.has('generate_image')) media = 'image';
          if (option.video && tools.has('generate_video')) media = 'video';
          question = media ? option[media] : option[mode] ?? option.fallback;
        }
        const item = el('button', '', question);
        item.type = 'button';
        if (media) item.append(icon(media));
        item.onclick = () => choose(question);
        return item;
      }));
      topics.inert = true;
      panel.hidden = false;
      questions.firstElementChild.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'nearest' });
    };
    topics.append(button);
  }
  document.getElementById('starter-close').onclick = () => close(true);
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  });
  function dismissOutside(event) {
    if (active && !root.contains(event.target)) close();
  }
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  return close;
}

let toastTimer;
export function toast(text) {
  const node = document.getElementById('toast');
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), 3500);
}
