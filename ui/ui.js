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
  seedling: 'M5 21h14M12 21V11M12 15C6 15 3 12 3 7c6 0 9 3 9 8ZM12 11c0-5 3-8 9-8 0 5-3 8-9 8Z',
  dna: 'M6 2c0 10 12 10 12 20M18 2C18 12 6 12 6 22M6.5 5h11M9 9h6M9 15h6M6.5 19h11',
  bug: 'M8 3l2 2m6-2-2 2M8 9a4 4 0 0 1 8 0M6 12a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v3a6 6 0 0 1-12 0zM12 13v8M3 8l3 3m15-3-3 3M2 14h4m12 0h4M3 20l4-3m14 3-4-3',
  send: 'M12 20V4m-7 7 7-7 7 7',
  pause: 'M8 6v12M16 6v12',
  resume: 'M7 5.5a1 1 0 0 1 1.5-.85l11 6.5a1 1 0 0 1 0 1.7l-11 6.5a1 1 0 0 1-1.5-.85Z',
  stop: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
  more: 'M5 12h.25M12 12h.25M19 12h.25',
  edit: 'M3 21l4.5-1L21 6.5 17.5 3 4 16.5 3 21ZM14 6.5l3.5 3.5',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7',
  code: 'M6 7l-4 5 4 5M18 7l4 5-4 5M14 7l-4 10',
  copy: 'M5.5 8h7A3.5 3.5 0 0 1 16 11.5v7a3.5 3.5 0 0 1-3.5 3.5h-7A3.5 3.5 0 0 1 2 18.5v-7A3.5 3.5 0 0 1 5.5 8ZM8 8V5.5A3.5 3.5 0 0 1 11.5 2h7A3.5 3.5 0 0 1 22 5.5v7a3.5 3.5 0 0 1-3.5 3.5H16',
  check: 'M4 12l5 5L20 6',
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
  ['栽培', 'seedling', [
    {
      online: '刚下过雨，帮我看看天气，哪天能下地播大豆？',
      offline: '雨后地还粘鞋，现在播大豆会不会烂种？',
    },
    '一垄里隔几步就缺一截豆苗，还用补种吗？',
    '豆子开花了，中午蔫，傍晚又挺起来，要浇水吗？',
    {
      image: '画一张图，教我数豆苗、算每亩有多少株',
      fallback: '我拍下豆种包装，能帮我算算一亩地要播几斤吗？',
    },
    {
      video: '生成一段 5 秒视频，演示用尺子量大豆播深',
      fallback: '大豆刚出苗，什么时候能下地松土才不伤苗？',
    },
  ]],
  ['育种', 'dna', [
    {
      online: '帮我查查，种子袋上这品种在我们县能种吗？',
      offline: '怎么看种子袋上的生育期，判断大豆能不能赶在霜前熟？',
    },
    '去年豆秧倒了一大片，今年怎么挑抗倒的品种？',
    '新豆种比老豆种贵，一亩得多收多少斤才划算？',
    {
      image: '画一张新老豆种对比试种的排垄图',
      fallback: '我想试几垄新豆种，秋收时怎么跟老品种比产量？',
    },
    {
      video: '生成一段 5 秒视频，演示用湿毛巾给豆种试芽',
      fallback: '去年剩下的豆种今年还能用吗？在家怎么试发芽率？',
    },
  ]],
  ['植保', 'bug', [
    '雨后豆苗发黄，想查是不是烂根，该拍哪儿？',
    {
      online: '帮我查查，本地大豆每株有多少蚜虫才要治？',
      offline: '豆叶背面有蚜虫，怎么数才知道要不要治？',
    },
    '草快盖过豆苗了，现在怎么除草才不伤苗？',
    {
      image: '画一张豆田查虫路线图，标出在哪儿数虫',
      fallback: '打完除草剂，豆苗卷叶不长了，先查什么？',
    },
    {
      video: '生成一段 5 秒视频，演示怎么剥开豆荚查虫',
      fallback: '豆荚上有小孔，剥开有虫粪，现在还能怎么补救？',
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
