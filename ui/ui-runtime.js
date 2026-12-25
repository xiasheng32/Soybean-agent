// The same DOM renderer is used for live answers, restored conversations and offline exports.
// Model input is data. jsep parses expressions, but only these operations can run.
const math = new Map(
  'abs acos asin atan atan2 ceil cos exp floor hypot log log10 log2 max min pow sign sin sqrt tan trunc'
    .split(' ').map((name) => [name, Math[name]]),
);
math.set('round', (n, digits = 0) => {
  const scale = 10 ** Math.max(-10, Math.min(10, digits));
  return Math.round(n * scale) / scale;
});
const binary = new Map([
  ['+', (a, b) => a + b], ['-', (a, b) => a - b], ['*', (a, b) => a * b],
  ['/', (a, b) => a / b], ['%', (a, b) => a % b], ['**', (a, b) => a ** b],
  ['>', (a, b) => a > b], ['>=', (a, b) => a >= b], ['<', (a, b) => a < b], ['<=', (a, b) => a <= b],
  ['==', (a, b) => a === b], ['===', (a, b) => a === b],
  ['!=', (a, b) => a !== b], ['!==', (a, b) => a !== b],
]);

function evaluate(node, read, x) {
  const get = (part) => evaluate(part, read, x);
  switch (node.type) {
    case 'Literal': return node.value;
    case 'Identifier':
      if (node.name === 'PI') return Math.PI;
      if (node.name === 'x' && x !== undefined) return x;
      return read(node.name);
    case 'UnaryExpression':
      if (node.operator === '!') return !get(node.argument);
      if (node.operator === '-') return -get(node.argument);
      if (node.operator === '+') return +get(node.argument);
      break;
    case 'BinaryExpression': {
      const left = get(node.left);
      if (node.operator === '&&') return left && get(node.right);
      if (node.operator === '||') return left || get(node.right);
      const result = binary.get(node.operator)(left, get(node.right));
      if (typeof result === 'string' && result.length > 4096) throw Error('结果过长');
      return result;
    }
    case 'ConditionalExpression':
      return get(node.test) ? get(node.consequent) : get(node.alternate);
    case 'MemberExpression': {
      if (!node.computed && node.object.name === 'Math' && node.property.name === 'PI') return Math.PI;
      if (node.computed && node.object.type === 'ArrayExpression') {
        const index = get(node.property);
        if (Number.isInteger(index) && index >= 0 && index < node.object.elements.length)
          return get(node.object.elements[index]);
        return NaN;
      }
      break;
    }
    case 'CallExpression': {
      const fn = node.callee;
      if (fn.type === 'MemberExpression' && !fn.computed && fn.property.name === 'toFixed') {
        const n = get(fn.object);
        if (typeof n === 'number') return n.toFixed(node.arguments.length ? clamp(get(node.arguments[0]), 0, 10) : 0);
      }
      const name = fn.type === 'Identifier' ? fn.name :
        !fn.computed && fn.object?.name === 'Math' ? fn.property.name : '';
      if (math.has(name)) return math.get(name)(...node.arguments.map(get));
      break;
    }
  }
  throw Error('不支持的表达式');
}

function compile(source, read) {
  if (typeof source !== 'string' || !source.includes('{')) return () => source;
  const parts = source.split(/\{([^{}]+)\}/g).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.length > 512) throw Error('公式过长');
    return window.jsep(part);
  });
  if (parts.length === 3 && !parts[0] && !parts[2]) return (x) => evaluate(parts[1], read, x);
  return (x) => parts.map((part, i) => i % 2 ? display(evaluate(part, read, x)) : part).join('');
}

const palette = new Map(Object.entries({
  teal: '#147b70', blue: '#4778ca', violet: '#8361be', rose: '#be5670', amber: '#bc7629',
  green: '#4e925a', ink: '#292c2c', muted: '#737775', soft: '#e5efec',
}));
function color(value, fallback = palette.get('teal')) {
  return palette.get(value) || (/^(#[0-9a-f]{3,8}|[a-z]{1,20})$/i.test(value || '') ? value : fallback);
}
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const numeric = (v, fallback = 0) => Number.isFinite(+v) ? +v : fallback;
const display = (v) => typeof v === 'number' ? Number.isFinite(v) ? String(+v.toPrecision(12)) : '—' : String(v ?? '');
const formats = new Map();
function format(v, digits) {
  if (!Number.isFinite(+v)) return display(v);
  const places = digits === undefined ? -1 : clamp(Math.round(numeric(digits)), 0, 10);
  if (!formats.has(places)) formats.set(places, new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: Math.max(0, places), maximumFractionDigits: places < 0 ? 4 : places,
  }));
  return formats.get(places).format(v);
}

function html(parent, tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.type = 'button';
  parent.append(node);
  return node;
}
const svgNS = 'http://www.w3.org/2000/svg';
function svg(parent, tag, attrs = {}) {
  const node = document.createElementNS(svgNS, tag);
  updateAttrs(node, attrs);
  parent.append(node);
  return node;
}
function updateAttrs(node, attrs) {
  for (const [key, value] of Object.entries(attrs))
    if (node.getAttribute(key) !== String(value)) node.setAttribute(key, value);
}
const vectorTags = new Set('svg g text tspan line rect circle ellipse path polyline polygon'.split(' '));
const geometry = new Set(('viewBox x y x1 x2 y1 y2 r rx ry cx cy width height d points transform opacity ' +
  'fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray fill-opacity font-size font-weight text-anchor').split(' '));
const validKey = (key) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key || '');

export function mountUI(root, block, actions = {}) {
  root.classList.add('iui');
  const state = block.state || {};
  const saved = state.inherited ? {} : state.controls || {};
  const inherited = state.inherited ? state.controls : state.defaults;
  const controls = new Map(), values = new Map(), effects = new Map(), pending = new Set();
  const parents = [], charts = new Map(), cleanups = [];
  let active, scheduled, live = false, disposed = false, failed = false, lastSize = -1;

  function report() {
    if (failed) return;
    failed = true;
    actions.error?.();
  }
  function read(id) {
    if (active) {
      if (!effects.has(id)) effects.set(id, new Set());
      effects.get(id).add(active);
    }
    return values.has(id) ? values.get(id) : NaN;
  }
  function write(id, value) {
    if (Object.is(values.get(id), value)) return;
    values.set(id, value);
    for (const effect of effects.get(id) || []) pending.add(effect);
  }
  function watch(fn) {
    pending.add(fn);
  }
  function save() {
    const data = { controls: Object.fromEntries([...controls.keys()].map((id) => [id, values.get(id)])) };
    if (live && inherited) data.defaults = inherited;
    actions.update?.(block, data);
  }
  function change(id, value) {
    if (!controls.has(id) || !Number.isFinite(+value)) return;
    const v = controls.get(id)(+value);
    if (v === values.get(id)) return;
    write(id, v);
    schedule();
    save();
  }
  function define(p, normalize, initial) {
    if (!validKey(p.id) || values.has(p.id) || controls.size >= 256) throw Error('控件名称或数量无效');
    let v = initial;
    if (Object.hasOwn(saved, p.id)) v = saved[p.id];
    else if (inherited && Object.hasOwn(inherited, p.id) && p.reset !== 'true') v = inherited[p.id];
    controls.set(p.id, normalize);
    write(p.id, normalize(numeric(v, initial)));
  }
  const binding = (source) => compile(source, read);
  function content(node, source) {
    const value = binding(source);
    watch(() => {
      const text = display(value());
      if (text !== node.textContent) node.textContent = text;
    });
  }
  function bindAction(node, p) {
    if (!validKey(p.set)) return;
    const next = binding(p.value);
    node.addEventListener('click', () => {
      try { change(p.set, next()); } catch { report(); }
    });
    if (node.namespaceURI === svgNS) {
      updateAttrs(node, { role: 'button', tabindex: 0, 'aria-label': p.label || p.set });
      node.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }
      });
    }
  }
  function vector(parent, tag, p) {
    if (!vectorTags.has(tag)) throw Error('图形标签无效');
    const node = svg(parent, tag);
    if (tag === 'svg') {
      updateAttrs(node, { viewBox: '0 0 400 220', 'aria-label': p.label || block.title });
    }
    for (const [name, source] of Object.entries(p)) {
      if (!geometry.has(name) || (tag === 'svg' && (name === 'width' || name === 'height'))) continue;
      const value = binding(source);
      watch(() => {
        const v = value();
        if (name === 'fill' || name === 'stroke') updateAttrs(node, { [name]: color(v, 'none') });
        else if (v !== '' && !/NaN|Infinity|url\s*\(/i.test(v)) updateAttrs(node, { [name]: v });
      });
    }
    return node;
  }

  function control(node, tag, p) {
    const id = p.id, label = p.label || id, unit = p.unit || '';
    const initial = numeric(binding(p.value)());
    node.dataset.key = id;
    const title = html(node, 'span', 'iui-label');
    content(title, label);
    if (tag === 'tabs' || tag === 'select') {
      const options = (p.options || '').split(/[|｜]/).slice(0, 64);
      define(p, (n) => clamp(Math.round(n), 0, options.length - 1), initial);
      if (tag === 'select') {
        const menu = html(node, 'select');
        menu.setAttribute('aria-label', label);
        options.forEach((name) => html(menu, 'option', '', name));
        menu.onchange = () => change(id, menu.selectedIndex);
        watch(() => { menu.selectedIndex = read(id); });
      } else {
        const group = html(node, 'div', 'iui-options');
        updateAttrs(group, { role: 'group', 'aria-label': label });
        const buttons = options.map((name, i) => {
          const b = html(group, 'button', '', name);
          b.onclick = () => change(id, i);
          return b;
        });
        watch(() => buttons.forEach((b, i) => updateAttrs(b, { 'aria-pressed': read(id) === i })));
      }
      return;
    }
    if (tag === 'check') {
      define(p, (n) => Number(!!n), initial);
      const check = html(node, 'input');
      check.type = 'checkbox';
      node.prepend(check);
      check.onchange = () => change(id, Number(check.checked));
      watch(() => { check.checked = !!read(id); });
      return;
    }
    const min = numeric(p.min, tag === 'number' ? -1e12 : 0);
    const max = Math.max(min, numeric(p.max, tag === 'slider' ? 100 : 1e12));
    const step = Math.max(1e-10, numeric(p.step, 1));
    define(p, (n) => {
      const value = tag === 'slider' ? min + Math.round((n - min) / step) * step : n;
      return clamp(+value.toPrecision(12), min, max);
    }, initial);
    if (tag === 'stepper') {
      const group = html(node, 'div', 'iui-count');
      const minus = html(group, 'button', '', '−'), value = html(group, 'output'), plus = html(group, 'button', '', '+');
      minus.setAttribute('aria-label', '减少' + label);
      plus.setAttribute('aria-label', '增加' + label);
      minus.onclick = () => change(id, read(id) - step);
      plus.onclick = () => change(id, read(id) + step);
      watch(() => {
        const n = read(id);
        minus.disabled = n <= min;
        plus.disabled = n >= max;
        value.textContent = format(n, p.digits) + (unit ? ' ' + unit : '');
      });
      return;
    }
    const field = html(node, 'input');
    field.type = tag === 'slider' ? 'range' : 'number';
    updateAttrs(field, { 'aria-label': label, min, max, step });
    field.oninput = () => change(id, field.valueAsNumber);
    field.onblur = () => { field.value = values.get(id); };
    const output = html(node, tag === 'slider' ? 'output' : 'span', 'iui-reading');
    watch(() => {
      const n = read(id);
      if (field.valueAsNumber !== n && (tag === 'slider' || document.activeElement !== field))
        field.value = n;
      if (tag === 'slider') {
        const ratio = (n - min) / (max - min || 1);
        field.style.setProperty('--position', clamp(ratio * 100, 0, 100) + '%');
        output.textContent = format(n, p.digits) + (unit ? ' ' + unit : '');
        field.setAttribute('aria-valuetext', output.textContent);
      } else output.textContent = unit;
    });
  }

  function append([parent, tag, p], index) {
    const host = parent === -1 ? root : parents[parent];
    if (tag === '#') {
      const node = document.createTextNode('');
      host.append(node);
      content(node, p);
      return;
    }
    if (tag === 'ask') {
      if (p.label) actions.suggest?.(p.label.slice(0, 80));
      return;
    }
    if (tag === 'point') {
      charts.get(parent).add(p);
      return;
    }
    if (tag === 'calc') {
      if (!validKey(p.id) || values.has(p.id)) throw Error('计算名称无效');
      const value = binding(p.value);
      write(p.id, NaN);
      watch(() => write(p.id, value()));
      return;
    }
    if (tag === 'state') {
      define(p, (v) => v, numeric(binding(p.value)()));
      return;
    }
    let node;
    if (tag === 'svg' || host.namespaceURI === svgNS) node = vector(host, tag, p);
    else {
      const element = tag === 'button' ? 'button' : tag === 'check' ? 'label' : 'div';
      node = html(host, element, 'iui-' + tag);
      if (p.color) {
        const ink = binding(p.color);
        watch(() => node.style.setProperty('--accent', color(ink())));
      }
      switch (tag) {
        case 'slider': case 'stepper': case 'number': case 'check': case 'tabs': case 'select':
          control(node, tag, p);
          break;
        case 'metric': case 'bar': case 'progress': {
          content(html(node, 'span', 'iui-label'), p.label);
          const reading = html(node, 'span', 'iui-amount');
          const value = binding(p.value), limit = binding(p.max ?? 100);
          const output = html(reading, 'b');
          if (p.unit) content(html(reading, 'small'), p.unit);
          const fill = tag !== 'metric' && html(html(node, 'div', 'iui-track'), 'i');
          watch(() => {
            const n = value();
            output.textContent = format(n, p.digits);
            if (fill) fill.style.width = clamp(numeric(n / +limit()) * 100, 0, 100) + '%';
          });
          break;
        }
        case 'chart':
          if (p.id) define(p, (v) => Math.max(0, Math.floor(v)), numeric(p.value));
          charts.set(index, mountChart(node, p, { binding, read, change, watch, schedule, cleanups }));
          break;
        case 'text': case 'heading': case 'note': case 'button':
          if (p.label) content(node, p.label);
          break;
      }
    }
    parents[index] = node;
    if (p.when !== undefined) {
      const visible = binding(p.when);
      watch(() => {
        const show = visible();
        node.style.display = show && show !== 'false' && show !== '0' ? '' : 'none';
      });
    }
    bindAction(node, p);
  }

  function paint() {
    scheduled = 0;
    if (disposed) return;
    // A frame drains only new operations plus effects that read a changed variable.
    const before = parents.length;
    // A resumed stream may deliver a large backlog in one frame. Leave time for input and layout.
    const end = Math.min(block.ui.length, before + 160);
    for (let i = before; i < end; i++) {
      parents.push(null);
      try { append(block.ui[i], i); } catch { report(); }
    }
    // Limit cycles in a malformed chain of calculated values.
    let budget = Math.max(128, parents.length * 2, pending.size * 3);
    for (const fn of pending) {
      if (--budget < 0) {
        pending.clear();
        report();
        break;
      }
      pending.delete(fn);
      active = fn;
      try { fn(); } catch { report(); }
      active = null;
    }
    if (before !== parents.length) actions.resize?.();
    if (parents.length < block.ui.length) schedule();
    else if (!live && lastSize !== parents.length) {
      lastSize = parents.length;
      if (controls.size) save();
    }
  }
  function schedule() {
    if (!scheduled && !disposed) scheduled = requestAnimationFrame(paint);
  }
  return {
    sync(streaming) {
      live = streaming;
      schedule();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(scheduled);
      cleanups.forEach((cleanup) => cleanup());
    },
  };
}


// The SVG container and marks stay mounted while data arrives and while the user scrubs.
function mountChart(node, p, { binding, read, change, watch, schedule, cleanups }) {
  const points = [], labels = [], bars = [];
  const formula = p.formula && binding(p.formula);
  const line = p.type === 'line' || !!formula;
  const lo = numeric(p.xMin, -5), hi = numeric(p.xMax, 5);
  const header = html(node, 'div', 'iui-chart-header');
  const title = html(header, 'span'), output = html(header, 'b');
  const plot = svg(node, 'svg', {
    role: 'slider', tabindex: 0, 'aria-label': p.label || '选择数据点', 'aria-valuemin': 0,
    viewBox: '0 0 560 208', opacity: 0,
  });
  const grid = Array.from({ length: 5 }, () => ({
    line: svg(plot, 'line', { stroke: '#e5e7e4' }),
    text: svg(plot, 'text', { 'text-anchor': 'end', fill: '#757973' }),
  }));
  const base = svg(plot, 'line', { stroke: '#c7cdc8' });
  const series = svg(plot, 'g');
  const path = svg(series, 'path', { 'stroke-width': 2.6, fill: 'none', 'stroke-linejoin': 'round' });
  const guide = svg(plot, 'line', { 'stroke-dasharray': '4 4', opacity: 0.45 });
  const dot = svg(plot, 'circle', { r: 5, stroke: '#fff', 'stroke-width': 2 });
  let width = 560, left = 48, step, selected = null, current = 0;
  const observer = new ResizeObserver(([entry]) => {
    const next = Math.max(200, Math.floor(entry.contentRect.width));
    if (width === next) return;
    width = next;
    watch(draw);
    schedule();
  });
  observer.observe(node);
  cleanups.push(() => observer.disconnect());

  function select(i) {
    if (!points.length) return;
    selected = clamp(i, 0, points.length - 1);
    if (p.id) change(p.id, selected);
    else {
      watch(draw);
      schedule();
    }
  }
  function scrub(e) {
    if (!step) return;
    const rect = plot.getBoundingClientRect();
    const x = (e.clientX - rect.left) * width / rect.width - left;
    select(Math.round(x / step - (line && points.length > 1 ? 0 : 0.5)));
  }
  plot.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    plot.setPointerCapture(e.pointerId);
    scrub(e);
  };
  plot.onpointermove = (e) => {
    if (plot.hasPointerCapture(e.pointerId)) scrub(e);
  };
  plot.onkeydown = (e) => {
    const index = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: points.length - 1 }[e.key];
    if (typeof index === 'number') {
      e.preventDefault();
      select(index);
    }
  };

  const ink = binding(p.color);
  function draw() {
    if (formula) {
      for (let i = 0; i <= 120; i++) {
        const x = lo + (hi - lo) * i / 120;
        points[i] = { label: display(x), value: +formula(x) };
      }
    }
    const count = points.length;
    const height = width < 400 ? 178 : 208;
    updateAttrs(plot, { viewBox: '0 0 ' + width + ' ' + height });
    if (!count) return;
    const stroke = color(ink());
    const range = points.map((point) => point.value).filter(Number.isFinite);
    updateAttrs(plot, { opacity: range.length ? 1 : 0 });
    if (!range.length) {
      title.textContent = '当前范围内没有可显示的数值';
      output.textContent = '';
      return;
    }
    let min = Math.min(...range), max = Math.max(...range);
    if (!line) {
      min = Math.min(0, min);
      max = Math.max(0, max);
    }
    if (min === max) max = min + 1;
    // Snap bar axes to readable intervals, including when values cross zero.
    if (!line) {
      const scale = 10 ** Math.floor(Math.log10((max - min) / 4));
      const interval = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15]
        .map((v) => v * scale)
        .find((v) => Math.ceil(max / v) - Math.floor(min / v) <= 4);
      if (interval) {
        min = Math.floor(min / interval) * interval;
        max = min + 4 * interval;
      }
    }
    const right = width - (line ? 22 : 5);
    const top = line ? 16 : 20, bottom = height - 32;
    const tick = (n) => Math.abs(n) >= 1e5 || (n && Math.abs(n) < 0.001) ? n.toExponential(1) : format(+n.toPrecision(4));
    const ticks = grid.map((_, i) => tick(min + (max - min) * i / 4));
    left = clamp(10 + Math.max(...ticks.map((s) => s.length)) * 7, 25, 80);
    step = (right - left) / Math.max(1, count - (line ? 1 : 0));
    const X = (i) => left + (i + (line && count > 1 ? 0 : 0.5)) * step;
    const Y = (v) => bottom - (v - min) / (max - min) * (bottom - top);
    grid.forEach(({ line, text }, i) => {
      const y = bottom - (bottom - top) * i / 4;
      updateAttrs(line, { x1: left, x2: right, y1: y, y2: y });
      updateAttrs(text, { x: left - 8, y: y + 4 });
      text.textContent = ticks[i];
    });
    updateAttrs(base, { x1: left, x2: right, y1: Y(0), y2: Y(0), opacity: min <= 0 && max >= 0 ? 1 : 0 });
    current = clamp(p.id ? read(p.id) : selected ?? count - 1, 0, count - 1);
    const point = points[current];
    const label = formula ? 'x = ' + format(+point.label) : point.label;
    title.textContent = label;
    output.textContent = format(point.value, p.digits) + (p.unit ? ' ' + p.unit : '');
    updateAttrs(plot, { 'aria-valuemax': count - 1, 'aria-valuenow': current, 'aria-valuetext': label + ' ' + output.textContent });
    const spacing = Math.max(1, Math.floor((right - left) / 68));
    const slots = Math.min(spacing + 1, count);
    for (let i = 0; i < slots; i++) {
      const index = Math.round(i * (count - 1) / Math.max(1, slots - 1));
      const text = labels[i] ||= svg(plot, 'text', { fill: '#70756f' });
      const value = formula ? format(+points[index].label, 1) : points[index].label;
      text.textContent = value.length > 6 ? value.slice(0, 5) + '…' : value;
      const anchor = X(index) < 36 ? 'start' : X(index) > width - 36 ? 'end' : 'middle';
      updateAttrs(text, { x: X(index), y: height - 7, 'text-anchor': anchor });
    }
    while (labels.length > slots) labels.pop().remove();
    if (line) {
      let d = '', move = true;
      points.forEach(({ value }, i) => {
        if (!Number.isFinite(value)) { move = true; return; }
        d += (move ? 'M' : 'L') + X(i).toFixed(2) + ' ' + Y(value).toFixed(2);
        move = false;
      });
      updateAttrs(path, { d, stroke });
      updateAttrs(guide, { x1: X(current), x2: X(current), y1: top, y2: bottom, stroke });
      updateAttrs(dot, { cx: X(current), cy: Y(numeric(point.value, min)), fill: stroke,
        opacity: Number.isFinite(point.value) ? 1 : 0 });
    } else {
      dot.setAttribute('opacity', 0);
      const w = Math.min(80, step * 0.62);
      points.forEach((point, i) => {
        const bar = bars[i] ||= {
          rect: svg(series, 'rect'),
          value: svg(series, 'text', {
            'text-anchor': 'middle', 'paint-order': 'stroke', stroke: '#fff', 'stroke-width': 3,
          }),
        };
        const y = Y(numeric(point.value));
        const h = Math.abs(Y(0) - y);
        updateAttrs(bar.rect, { x: X(i) - w / 2, y: Math.min(y, Y(0)), width: w, height: h,
          rx: Math.min(5, h / 2), fill: color(point.color, stroke), opacity: current === i ? 1 : 0.55 });
        const text = format(point.value, p.digits);
        bar.value.textContent = step >= text.length * 7 + 12 ? text : '';
        updateAttrs(bar.value, { x: X(i), y: y + (point.value < 0 ? 13 : -6),
          fill: current === i ? color(point.color, stroke) : '#686e69', 'font-weight': 550 });
      });
    }
  }
  watch(draw);
  return {
    add(props) {
      if (formula) return;
      const point = { label: '', value: NaN };
      points.push(point);
      const value = binding(props.value), label = binding(props.label ?? String(points.length));
      const shade = binding(props.color);
      watch(() => {
        Object.assign(point, { value: +value(), label: display(label()), color: shade() });
        watch(draw);
      });
    },
  };
}
