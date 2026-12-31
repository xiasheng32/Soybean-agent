// 本机凭据按浏览器来源（含端口）隔离，服务器重启后旧凭据失效。
const accessKey = 'soyagent02.access';
const loopback = location.hostname === '127.0.0.1';
let access = '';
if (loopback) {
  access = location.hash.slice(1);
  if (!access) {
    try { access = localStorage.getItem(accessKey) || ''; } catch {}
  }
}
if (location.hash) window.history.replaceState(null, '', location.pathname);

export function rememberAccess(local) {
  if (loopback && local && access) {
    try { localStorage.setItem(accessKey, access); } catch {}
  }
}

export function clearAccess() {
  access = '';
  if (loopback) { try { localStorage.removeItem(accessKey); } catch {} }
}

export async function request(path, data = {}, stream = false, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soybean': access },
      body: JSON.stringify(data),
    });
  } catch (_) {
    throw Error('无法连接聊天服务，请确认服务正在运行。');
  }
  if (!response.ok) {
    const e = await response.json().catch(() => ({}));
    throw Object.assign(Error(e.error || '请求未完成，请重试。'), { status: response.status });
  }
  return stream ? response : response.json();
}
export const api = (name, data, options) => request('/api/' + name, data, false, options);

export async function* events(response) {
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.trim()) yield JSON.parse(line);
      if (done) break;
    }
    if (buffer.trim()) yield JSON.parse(buffer);
  } catch (e) {
    // A broken connection can end partway through a JSON line. Once the turn
    // has started, send() will follow that same turn through snapshots.
    if (!(e instanceof TypeError || e instanceof SyntaxError || e.name === 'AbortError')) throw e;
  } finally {
    reader.releaseLock();
  }
}
