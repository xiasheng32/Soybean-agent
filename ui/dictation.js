import { icon, toast } from './ui.js';

const messages = {
  'not-allowed': '没有麦克风权限，请在浏览器的网站设置中允许访问麦克风。',
  'service-not-allowed': '浏览器未允许语音识别，请检查语音和听写设置。',
  'audio-capture': '无法使用麦克风，请检查设备连接和系统权限。',
  'no-speech': '没有听清，请再试一次。',
  'language-not-supported': '当前浏览器不支持普通话识别，可使用系统听写。',
  network: '无法连接语音识别服务，请检查网络或使用系统听写。',
};

export function setupDictation(input, updateForm) {
  const button = document.getElementById('voice-input');
  const bar = document.getElementById('voice-bar');
  const status = document.getElementById('voice-status');
  const cancelButton = document.getElementById('voice-cancel');
  let session;

  function render() {
    const active = !!session;
    bar.hidden = !active;
    button.disabled = !!session?.stopping;
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', active ? '结束语音输入' : '语音输入');
    button.title = active ? '结束语音输入' : '语音输入（普通话）';
    button.replaceChildren(icon(active ? 'stop' : 'mic'));
    document.getElementById('starters').inert = active;
    updateForm();
  }

  function finish(keep) {
    const { original, start, end, timer } = session;
    session = null;
    clearTimeout(timer);
    if (!keep) {
      input.value = original;
      input.setSelectionRange(start, end);
    }
    render();
  }

  function cancel() {
    if (!session) return;
    const { recognition } = session;
    finish(false);
    recognition.abort();
  }

  function stop() {
    if (session.stopping) return;
    const current = session;
    current.stopping = true;
    status.textContent = '正在整理语音…';
    render();
    // Some engines never send an end event after a connection failure.
    current.timer = setTimeout(() => {
      if (session !== current) return;
      finish(current.hasText);
      current.recognition.abort();
      if (!current.hasText) toast(messages['no-speech']);
    }, 5000);
    current.recognition.stop();
  }

  function start() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!window.isSecureContext) return toast('语音输入需要本机地址或 HTTPS。也可以使用系统键盘听写。');
    if (!Recognition) return toast('浏览器不支持语音识别，请使用系统听写或换用支持的浏览器。');

    const recognition = new Recognition();
    recognition.lang = 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;
    const original = input.value, start = input.selectionStart, end = input.selectionEnd;
    const current = { recognition, original, start, end, hasText: false };
    session = current;
    status.textContent = '正在启动麦克风…';
    render();
    recognition.onstart = () => {
      if (session === current && !current.stopping) status.textContent = '正在聆听，点红色按钮结束';
    };
    recognition.onresult = event => {
      if (session !== current) return;
      // Results contain the entire utterance, including revisions to the last words.
      const text = Array.from(event.results, result => result[0].transcript).join('').trim();
      if (original.length - (end - start) + text.length > input.maxLength) {
        cancel();
        return toast('语音内容超过字数限制，已保留原草稿。');
      }
      current.hasText = !!text;
      input.value = text ? original.slice(0, start) + text + original.slice(end) : original;
      const cursor = start + text.length;
      input.setSelectionRange(cursor, cursor);
      updateForm();
    };
    recognition.onerror = event => {
      if (session !== current) return;
      finish(current.hasText);
      toast(messages[event.error] || '语音输入中断，请重试或使用系统听写。');
    };
    recognition.onend = () => {
      if (session !== current) return;
      finish(current.hasText);
      if (!current.hasText) toast(messages['no-speech']);
      else input.focus({ preventScroll: true });
    };
    recognition.start();
  }

  button.onclick = () => {
    try {
      if (session) stop();
      else start();
    } catch {
      cancel();
      toast('无法启动语音识别，请检查麦克风和浏览器设置。');
    }
  };
  cancelButton.onclick = cancel;
  document.addEventListener('keydown', event => {
    if (session && event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel();
  });
  document.addEventListener('focusin', event => {
    if (session && event.target.closest('dialog[open]')) cancel();
  });
  window.addEventListener('pagehide', cancel);
  return { cancel, get active() { return !!session; } };
}
