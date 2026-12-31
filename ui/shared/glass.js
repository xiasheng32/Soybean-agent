// 选中底色只随选项和尺寸变化，不在动画的每一帧测量布局。
function slidingSelection(group) {
  const position = () => {
    const active = group.querySelector('button[aria-pressed=true]');
    if (!active?.offsetWidth) return;
    group.style.setProperty('--tab-offset', active.offsetLeft + 'px');
    group.style.setProperty('--tab-width', active.offsetWidth + 'px');
    group.classList.add('sliding');
  };
  const sizes = new ResizeObserver(position);
  for (const button of group.children) sizes.observe(button);
  new MutationObserver(position).observe(group, {subtree: true, attributeFilter: ['aria-pressed']});
}

// 只给输入栏生成一张小型位移贴图，圆角边缘向内折射，中心和前景文字保持原位。
// 贴图按尺寸变化更新，鼠标移动只会影响 CSS 高光。
function setupLens(form) {
  if (!CSS.supports('backdrop-filter', 'url("#glass-lens") blur(1px)')) return;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none';
  const filter = document.createElementNS(ns, 'filter');
  filter.id = 'glass-lens';
  for (const [key, value] of Object.entries({x: 0, y: 0, width: '100%', height: '100%'})) {
    filter.setAttribute(key, value);
  }
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  const map = document.createElementNS(ns, 'feImage');
  map.setAttribute('result', 'lens');
  map.setAttribute('preserveAspectRatio', 'none');
  const bend = document.createElementNS(ns, 'feDisplacementMap');
  for (const [key, value] of Object.entries({
    in: 'SourceGraphic', in2: 'lens', xChannelSelector: 'R', yChannelSelector: 'G', scale: '14',
  })) bend.setAttribute(key, value);
  filter.append(map, bend);
  svg.append(filter);
  document.body.append(svg);

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const enabled = matchMedia('(prefers-reduced-motion: no-preference) and (pointer: fine) and (min-width: 761px)'
    + ' and (prefers-reduced-transparency: no-preference) and (prefers-contrast: no-preference)');
  const observer = new ResizeObserver(() => {
    const w = form.offsetWidth, h = form.offsetHeight;
    if (!w || !h || (canvas.width === w && canvas.height === h)) return;
    const radius = Math.min(parseFloat(getComputedStyle(form).borderRadius), h / 2);
    canvas.width = w;
    canvas.height = h;
    const pixels = ctx.createImageData(w, h);
    const data = pixels.data;
    for (let y = 0; y < h; y++) {
      const dy = Math.max(0, radius - y) - Math.max(0, y + 1 - h + radius);
      for (let x = 0; x < w; x++) {
        const dx = Math.max(0, radius - x) - Math.max(0, x + 1 - w + radius);
        const distance = Math.hypot(dx, dy);
        const edge = Math.max(0, 1 - (radius - Math.min(distance, radius)) / 12);
        const shift = 112 * edge * edge / (distance || 1);
        const i = (y * w + x) * 4;
        data[i] = 128 + dx * shift;
        data[i + 1] = 128 + dy * shift;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    map.setAttribute('width', w);
    map.setAttribute('height', h);
    map.setAttribute('href', canvas.toDataURL());
  });
  function sync() {
    observer.disconnect();
    if (enabled.matches) observer.observe(form, {box: 'border-box'});
    form.classList.toggle('refracting', enabled.matches);
  }
  enabled.addEventListener('change', sync);
  sync();
}

export function setupGlass(form) {
  setupLens(form);
  for (const group of document.querySelectorAll('.plugin-filters, #library-filters')) slidingSelection(group);

  // 首页使用静态玻璃，进入对话后才启用跟随高光。
  const enabled = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  let frame, x, y;
  function move(event) {
    x = event.clientX;
    y = event.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const rect = form.getBoundingClientRect();
      form.style.setProperty('--shine-x', Math.round(x - rect.left) + 'px');
      form.style.setProperty('--shine-y', Math.round(y - rect.top) + 'px');
    });
  }
  function reset() {
    cancelAnimationFrame(frame);
    frame = null;
    form.style.removeProperty('--shine-x');
    form.style.removeProperty('--shine-y');
  }
  function sync() {
    if (enabled.matches && document.body.classList.contains('talking')) {
      form.addEventListener('pointermove', move, {passive: true});
      form.addEventListener('pointerleave', reset);
    } else {
      form.removeEventListener('pointermove', move);
      form.removeEventListener('pointerleave', reset);
      reset();
    }
  }
  enabled.addEventListener('change', sync);
  return sync;
}
