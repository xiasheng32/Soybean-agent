export const modeInfo = {
  qa: { icon: 'chat', description: '问答、查阅资料与图片创作' },
  plan: { icon: 'checklist', description: '只读调研，制定执行计划' },
  full: { icon: 'hammer', description: '允许改写文件和执行命令' },
};

const paths = {
  chat: 'M7.5 18.5 3 21l1.2-4.8A8 8 0 0 1 2.5 11c0-4.5 4.1-8 9.5-8s9.5 3.5 9.5 8-4.1 8-9.5 8a12 12 0 0 1-4.5-.5ZM8 10h8m-8 4h4',
  hammer: 'm12 13-7.4 7.4a1.8 1.8 0 0 1-2.5-2.5L9.5 10.5M8 9l2.5-2.5L9 5c3-3 6-2.5 8.5 0L21 8.5l-4.5 4.5-2-2-2.5 2.5Z',
  checklist: 'M3 6l1.6 1.6L8 4M3 13l1.6 1.6L8 11M4 20h2M12 6h9M12 13h9M12 20h9',
  account: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM5.6 19.5a6.7 6.7 0 0 1 12.8 0',
  dna: 'M4 2c0 11 16 9 16 20M20 2c0 4-2.8 6.6-5.9 8.5M4 22c0-4 2.8-6.6 5.9-8.5M5 5h14M8 8h8m-8 8h8M5 19h14',
  seedling: 'M12 21v-5C12 9 8 7 2 7c0 6 3 9 10 9Zm0-3c0-8 2-13 10-13 0 6-3 10-9.5 10M6 21h12',
  shieldLeaf: 'M12 2C9 4.2 6 5 3.5 5.3V10c0 6 3.7 9.7 8.5 12 4.8-2.3 8.5-6 8.5-12V5.3C18 5 15 4.2 12 2ZM9 15C7 10 11 9 16 8c0 5-1 9-7 7Zm0 0 4-4',
  panel: 'M5 4h14a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM7 9v6',
  plus: 'M12 5v14M5 12h14',
  plug: 'M17.25 19.31A9 9 0 1 1 21 12a3.75 3.75 0 0 1-6.35 2.65M9.35 14.65l-1-1a.75 .75 0 0 1 0-1.06l4.24-4.24a.75 .75 0 0 1 1.06 0l1 1a3.75 3.75 0 0 1-5.3 5.3ZM7.5 10.5 9 12m1.5-4.5L12 9',
  library: 'M4 5a1 1 0 0 1 1-1h4l2 2h8a1 1 0 0 1 1 1v2H4zM2 10h20l-2 9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
  back: 'M20 12H4m7-7-7 7 7 7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  minus: 'M5 12h14',
  reply: 'M9 5 3 11l6 6M3 11h11a7 7 0 0 1 7 7v1',
  fullscreen: 'M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5',
  restore: 'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5',
  folder: 'M3 5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  terminal: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM6 9l3 3-3 3m6 0h5',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5.5 5-5.5 15 0 20 5.5-5 5.5-15 0-20Z',
  page: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 12h8M8 16h6',
  image: 'M5 3.5h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM3 17l5-5 4 4 5-6 4 4M10.5 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z',
  video: 'M4 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM16 10l6-4v12l-6-4',
  close: 'M6 6l12 12M18 6 6 18',
  compose: 'M9.5 3h-3A3.5 3.5 0 0 0 3 6.5v11A3.5 3.5 0 0 0 6.5 21h11a3.5 3.5 0 0 0 3.5-3.5v-3M8.5 15.5l1-4 7.8-7.8a2.13 2.13 0 0 1 3 3l-7.8 7.8Z',
  toolbox: 'M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M4 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM2 12h20m-15-1v3m10-3v3',
  refresh: 'M21 10a9 9 0 0 0-15-5L3 8m0-5v5h5m-5 6a9 9 0 0 0 15 5l3-3m0 5v-5h-5',
  send: 'M12 20V4m-7 7 7-7 7 7',
  arrowDown: 'M12 4v16m-7-7 7 7 7-7',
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

let toastTimer;
export function toast(text) {
  const node = document.getElementById('toast');
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), 3500);
}
