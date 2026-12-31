export function setupScroll(conversation, jumpLatest, updatePet) {
  let autoscroll = true;
  const reduceScrollMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let scrollFrame = 0, jump = null;
  const nearLatest = () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY <= 36;
  function syncJumpButton() {
    const hidden = !document.body.classList.contains('talking') || !!jump || nearLatest();
    if (jumpLatest.hidden === hidden) return;
    jumpLatest.hidden = hidden;
    updatePet();
  }

  function scrollDown() {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(now => {
      scrollFrame = 0;
      if (autoscroll && document.body.classList.contains('talking')) {
        // The target moves while new text, images or a clarification are arriving.
        const bottom = document.documentElement.scrollHeight - window.innerHeight;
        if (jump) {
          const t = Math.max(0, (now - jump.start) / 220);
          if (t < 1) {
            window.scrollTo(0, bottom - (bottom - jump.from) * (1 - t) ** 3);
            scrollDown();
            return;
          }
          jump = null;
        }
        window.scrollTo(0, bottom);
      }
      syncJumpButton();
    });
  }
  function followLatest(animate = false) {
    autoscroll = true;
    jump = animate && !reduceScrollMotion.matches ? {from: window.scrollY, start: performance.now()} : null;
    if (!jumpLatest.hidden) {
      jumpLatest.hidden = true;
      updatePet();
    }
    scrollDown();
  }
  jumpLatest.onclick = () => followLatest(true);
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(type, () => {
      if (!jump) return;
      jump = null;
      autoscroll = false;
      syncJumpButton();
    }, {passive: true});
  }
  const chatSize = new ResizeObserver(scrollDown);
  chatSize.observe(conversation);
  chatSize.observe(jumpLatest.parentElement);
  window.addEventListener('resize', scrollDown);
  // Keep the control under the pointer when new UI or prose arrives underneath it.
  for (const type of ['pointerdown', 'keydown', 'input']) {
    conversation.addEventListener(type, (e) => {
      if (e.target.closest('.activity, .data-table, .user-actions, .user-editor')) autoscroll = false;
    });
  }
  window.addEventListener('scroll', () => {
    if (jump) return;
    autoscroll = nearLatest();
    syncJumpButton();
  }, {passive: true});
  return {scrollDown, followLatest};
}
