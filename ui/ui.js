const paths = {
  panel: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16',
  plus: 'M12 5v14M5 12h14',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5.5 5-5.5 15 0 20 5.5-5 5.5-15 0-20Z',
  page: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 12h8M8 16h6',
  image: 'M5 3.5h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM3 17l5-5 4 4 5-6 4 4M10.5 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z',
  close: 'M6 6l12 12M18 6 6 18',
  compose: 'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M10 14l1-4 8-8 3 3-8 8-4 1',
  database: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
  chart: 'M3 3v17h18M6 15l5-6 4 3 6-8',
  bars: 'M3 21h18M5 21v-8h5v8M14 21V4h5v17',
  seedling: 'M5 21h14M12 21V11M12 15C6 15 3 12 3 7c6 0 9 3 9 8ZM12 11c0-5 3-8 9-8 0 5-3 8-9 8Z',
  seed: 'M5 8C9 3 16 1 20 6s0 13-6 15C6 23 0 16 5 8ZM8 14c1-3 3-5 6-6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  pause: 'M8 6v12M16 6v12',
  resume: 'M7 5.5a1 1 0 0 1 1.5-.85l11 6.5a1 1 0 0 1 0 1.7l-11 6.5a1 1 0 0 1-1.5-.85Z',
  stop: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
  more: 'M5 12h.25M12 12h.25M19 12h.25',
  edit: 'M3 21l4.5-1L21 6.5 17.5 3 4 16.5 3 21ZM14 6.5l3.5 3.5',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7',
  copy: 'M9 9h12v12H9zM15 5V3H3v12h2',
  expand: 'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',
  shrink: 'M9 4v5H4m11-5v5h5M9 20v-5H4m11 5v-5h5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  vector: 'M6 3h9l4 4v14H5V3h1m8 0v5h5M8 17l4-5 2 3 2-1',
  arrow: 'M6 18 18 6M7 6h11v11',
  reply: 'M3 12l7-7v4c7 0 10 3 11 11-3-5-6-5-11-5v4z',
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
