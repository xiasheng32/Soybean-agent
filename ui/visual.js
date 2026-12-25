import { mountUI } from './ui-runtime.js';
import { imageSource, png } from './snapshot.js';
import { el, icon, tool, toast } from './ui.js';

function download(title, ext, blob) {
  const url = URL.createObjectURL(blob),
    a = el('a');
  a.download = (title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) || '图表') + '.' + ext;
  a.href = url;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function pack(data) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}
async function exportUI(block) {
  const [css, parser, runtime] = await Promise.all(
    ['/ui-runtime.css', '/jsep.js', '/ui-runtime.js'].map(async (path) => {
      const res = await fetch(path);
      if (!res.ok) throw Error('无法生成离线文件。');
      return res.text();
    }),
  );
  // Only local, trusted code is bundled. All model output (including the title) travels as data.
  const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>Soybean</title><style>body{max-width:780px;margin:3em auto;padding:0 1em;font:15px system-ui}${css}</style>
    </head><body><h2></h2><main></main>
    <script>${parser}</script><script type="module">${runtime}
    const block = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('${pack(block)}'), c => c.charCodeAt(0))));
    document.title = document.querySelector('h2').textContent = block.title;
    mountUI(document.querySelector('main'), block).sync(false);
    </script></body></html>`;
  download(block.title, 'html', new Blob([page], { type: 'text/html;charset=utf-8' }));
}
async function exportHTML(block) {
  if (block.ui) return exportUI(block);
  const response = await fetch('/frame.html');
  if (!response.ok) throw Error('无法生成离线文件。');
  // Standalone output has the same network restrictions and opaque sandbox as the live view.
  const packed = pack({ html: block.html, state: block.state });
  const src = (await response.text()).replace('<html ', '<html data-saved="' + packed + '" ');
  const frame = el('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.title = block.title;
  frame.srcdoc = src;
  const page =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; frame-src about: \'self\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data: blob:"><title>Soybean · 交互图表</title><style>body{margin:0}iframe{display:block;border:0;width:min(100%,1100px);margin:auto;height:100dvh}</style></head><body>' +
    frame.outerHTML +
    '</body></html>';
  download(block.title, 'html', new Blob([page], { type: 'text/html;charset=utf-8' }));
}
function cleanedSVG(source) {
  if (typeof source !== 'string' || source.length > 5000000) throw Error('无法导出此图形。');
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg')
    throw Error('图形格式不完整。');
  const passive =
    /^(svg|g|text|tspan|title|desc|defs|use|path|circle|ellipse|rect|line|polygon|polyline|clipPath|mask|pattern|marker|linearGradient|radialGradient|stop|textPath)$/;
  for (const n of [svg, ...svg.querySelectorAll('*')]) {
    if (n.namespaceURI !== svg.namespaceURI || !passive.test(n.localName)) {
      n.remove();
      continue;
    }
    for (const a of Array.from(n.attributes)) {
      if (
        /^on/i.test(a.localName) ||
        (/^(href|src)$/i.test(a.localName) && !a.value.startsWith('#')) ||
        /(?:javascript:|@import|url\(\s*["']?(?!#))/i.test(a.value)
      )
        n.removeAttributeNode(a);
    }
  }
  return new XMLSerializer().serializeToString(svg);
}

let currentFull;
export function exitFull() {
  if (currentFull) currentFull();
}
export function mountVisual(block, actions, live = false) {
  const node = el('section', 'visual'),
    canvas = el('div', 'canvas'),
    tools = el('div', 'tools');
  const root = block.ui ? el('div') : null;
  const title = el('strong', '', block.title),
    questions = el('div', 'suggestions');
  const pending = new Map();
  let port,
    disposed = false,
    ready = false;
  async function capture(type) {
    if (root) return type === 'png' ? png(root) : imageSource(root.querySelector('svg'));
    return new Promise((resolve, reject) => {
      if (!port || !ready) return reject(Error('图表仍在加载。'));
      const key = crypto.randomUUID();
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(Error('生成图片超时，请重试。'));
      }, 8000);
      pending.set(key, (result) => {
        clearTimeout(timer);
        if (result) resolve(result);
        else reject(Error('无法复制此图，请下载 HTML。'));
      });
      port.postMessage({ type, key });
    });
  }
  async function copy() {
    const result = capture('png');
    try {
      if (!window.ClipboardItem || !navigator.clipboard?.write) throw Error();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': result })]);
      toast('已复制图片');
    } catch (_) {
      download(block.title, 'png', await result);
      toast('剪贴板不可用，已下载 PNG');
    }
  }
  async function svg() {
    const source = cleanedSVG(await capture('svg'));
    download(block.title, 'svg', new Blob([source], { type: 'image/svg+xml' }));
  }
  function toggle() {
    const isFull = node.classList.toggle('maximized');
    document.body.classList.toggle('full', isFull);
    currentFull = isFull ? toggle : null;
    maximize.replaceChildren(icon(isFull ? 'shrink' : 'expand'));
    maximize.title = isFull ? '退出全屏' : '全屏查看';
    maximize.setAttribute('aria-label', maximize.title);
    if (isFull) node.scrollTop = 0;
    else maximize.focus({ preventScroll: true });
  }
  const vector = tool('下载 SVG', 'vector', svg),
    maximize = tool('全屏查看', 'expand', toggle);
  const refer = tool('基于这张图追问', 'reply', () => {
    exitFull();
    actions.refer(block);
  });
  const copyButton = tool('复制为图片', 'copy', copy);
  vector.hidden = true;
  maximize.classList.add('expand');
  tools.append(
    title,
    refer,
    copyButton,
    vector,
    tool('下载交互 HTML', 'download', () => exportHTML(block)),
    maximize,
  );
  function suggest(prompt) {
    if (questions.childElementCount >= 3) return;
    const b = el('button', '', prompt);
    b.type = 'button';
    b.append(icon('arrow'));
    b.onclick = () => {
      exitFull();
      actions.ask(prompt, block);
    };
    questions.append(b);
  }
  block.asks.forEach(suggest);
  const error = el('div', 'problem-box', '图表运行出错，正文和此前的图仍可查看。');
  const fix = el('button', '', '请模型修复');
  fix.onclick = () => {
    exitFull();
    actions.ask('请修复这张图的运行错误，保留原有功能，重新生成完整的交互图。', block);
  };
  error.hidden = true;
  error.append(fix);
  if (root) {
    node.classList.add('native-ui');
    node.setAttribute('aria-label', block.title);
    canvas.append(tools, root, error);
    node.append(canvas, questions);
    const runtime = mountUI(root, block, {
      ...actions,
      suggest,
      resize() {
        vector.hidden = !root.querySelector('svg');
        actions.resize();
      },
      error() { error.hidden = false; },
    });
    function sync(streaming) {
      node.classList.toggle('streaming', streaming);
      runtime.sync(streaming);
    }
    sync(live);
    return { node, sync, dispose: runtime.dispose };
  }
  const frame = el('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.title = block.title;
  frame.referrerPolicy = 'no-referrer';
  let watchdog = setTimeout(() => {
    error.hidden = false;
  }, 12000);
  frame.addEventListener('load', () => {
    if (disposed) return;
    if (port) {
      port.close();
      error.hidden = false;
      return;
    }
    const channel = new MessageChannel();
    port = channel.port1;
    // The only authority passed to this particular frame is a private port.
    port.onmessage = ({ data }) => {
      if (disposed || !data || typeof data !== 'object') return;
      switch (data.type) {
        case 'ready':
          ready = true;
          clearTimeout(watchdog);
          vector.hidden = !data.svg;
          break;
        case 'height':
          if (Number.isFinite(data.value)) {
            frame.style.height = Math.min(2200, Math.max(50, data.value)) + 'px';
            actions.resize();
          }
          break;
        case 'state':
          if (data.state && typeof data.state === 'object') actions.update(block, data.state);
          break;
        case 'overflow':
          toast('图表状态过大，暂时无法保存。');
          break;
        case 'error':
          error.hidden = false;
          break;
        case 'snapshot': {
          const done = pending.get(data.key);
          if (done) {
            pending.delete(data.key);
            done(data.result);
          }
          break;
        }
      }
    };
    frame.contentWindow.postMessage({ type: 'init', html: block.html, state: block.state }, '*', [
      channel.port2,
    ]);
  });
  frame.src = '/frame.html';
  canvas.append(tools, frame, error);
  node.append(canvas, questions);
  return {
    node,
    dispose() {
      disposed = true;
      clearTimeout(watchdog);
      port?.close();
      for (const done of pending.values()) done(null);
      pending.clear();
    },
  };
}
