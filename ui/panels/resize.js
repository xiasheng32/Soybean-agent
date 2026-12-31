export function setupSidebarResize(narrow) {
  const grip = document.getElementById('sidebar-resize');
  const key = 'soyagent02.sidebarWidth';
  const defaultWidth = narrow.matches ? 272 : 232;
  let preferred = defaultWidth, width, min, max, drag;
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isInteger(saved) && saved > 0) preferred = saved;
  } catch {
    // 禁用本地存储时，本页仍可调整宽度。
  }
  function apply(value) {
    width = Math.max(min, Math.min(max, Math.round(value)));
    document.documentElement.style.setProperty('--sidebar', width + 'px');
    grip.setAttribute('aria-valuenow', width);
    grip.setAttribute('aria-valuetext', width + ' 像素');
  }
  function fit() {
    // 桌面给聊天区留出空间，抽屉模式保留右侧关闭区域。窗口变窄时不覆盖用户偏好。
    max = narrow.matches ? Math.min(360, innerWidth - 32) : Math.min(420, innerWidth - 450);
    min = Math.min(224, max);
    grip.setAttribute('aria-valuemin', min);
    grip.setAttribute('aria-valuemax', max);
    apply(preferred);
  }
  function save(value) {
    preferred = value;
    apply(preferred);
    try {
      localStorage.setItem(key, String(preferred));
    } catch {
      // 仅保留在当前页面。
    }
  }
  grip.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    e.preventDefault();
    drag = { id: e.pointerId, start: e.clientX, width };
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing-sidebar');
  };
  grip.onpointermove = e => {
    if (drag?.id === e.pointerId) apply(drag.width + e.clientX - drag.start);
  };
  grip.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    if (width !== drag.width) save(width);
    grip.releasePointerCapture(e.pointerId);
  };
  grip.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    document.body.classList.remove('resizing-sidebar');
    drag = null;
    apply(preferred);
  };
  grip.ondblclick = () => save(defaultWidth);
  grip.onkeydown = e => {
    const step = e.shiftKey ? 32 : 8;
    const values = { ArrowLeft: Math.max(min, width - step), ArrowRight: Math.min(max, width + step),
      Home: min, End: max, Enter: defaultWidth };
    if (!Object.hasOwn(values, e.key)) return;
    e.preventDefault();
    save(values[e.key]);
  };
  window.addEventListener('resize', fit);
  fit();
}
