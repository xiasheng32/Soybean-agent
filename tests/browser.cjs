// Optional Chrome regression suite. Only the local fixture receives input.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { chromium } = require('playwright-core');

async function checkFonts(page) {
  await page.evaluate(() => document.fonts.ready);
  for (const [selector, sample, family] of [
    ['#prompt', '输入问题', 'Noto Sans SC'],
    ['#model', 'DeepSeek', 'JetBrains Mono'],
    ['#prompt', 'AI', 'Noto Sans SC'],
    ['#tools-toggle', '插件', 'Noto Sans SC'],
  ]) {
    const loaded = await page.locator(selector).evaluate(async (el, sample) => {
      const style = getComputedStyle(el);
      const faces = await document.fonts.load(style.fontSize + ' ' + style.fontFamily, sample);
      return faces.map(face => face.family);
    }, sample);
    assert.ok(loaded.includes(family), selector + ' 应加载 ' + family);
  }
}

async function checkWelcome(browser, url) {
  const page = await browser.newPage({viewport: {width: 375, height: 812}, locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce'});
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  await page.goto(url);
  await page.locator('#effort-toggle:enabled').waitFor();
  const greeting = page.locator('#greeting');
  assert.equal(await greeting.innerText(), '今天想聊点什么？');
  // 语音输入功能已移除，输入框不再提供麦克风按钮。
  assert.equal(await page.locator('#voice-input').count(), 0);
  assert.equal(await page.locator('#voice-bar').count(), 0);
  const send = page.locator('#send');
  for (const width of [320, 375, 760, 1024]) {
    await page.setViewportSize({width, height: 700});
    const effort = await page.locator('#effort-toggle').boundingBox();
    const arrow = await send.boundingBox();
    assert.ok(effort.x + effort.width <= arrow.x && arrow.x + arrow.width <= width);
  }
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkCodeBlocks(page, fallback) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#new:visible, #new-mobile:visible').first().click();
  await page.locator('#greeting').waitFor();
  const samples = [
    ['golang', 'Go', 'package main\nimport "fmt"\n// 输出结果\nfunc main() {\n    nums := []int{5, 3, 1}\n    fmt.Println(nums, false)\n}'],
    ['py', 'Python', 'print("中文 <tag> & English", 42)'],
    ['JS', 'JavaScript', 'const name = "小豆芽";'],
    ['ts', 'TypeScript', 'let count: number = 1;'],
    ['c++', 'C++', 'int main() { return 0; }'],
    ['html', 'HTML', '<span class="tag">标签</span>'],
    ['sql', 'SQL', 'SELECT * FROM fields WHERE area > 10;'],
    ['shell', 'Shell', 'echo "一段很长的文本 ' + '0123456789'.repeat(12) + '"'],
    ['', 'Python', 'def square(n):\n    return n * n'],
    ['custom', 'custom', '<img src=x onerror=alert(1)>'],
  ];
  const markdown = samples.map(([tag, , text]) => '```' + tag + '\n' + text + '\n```').join('\n\n');
  await page.locator('#prompt').fill('代码示例\n' + markdown);
  await page.locator('#send').click();
  const blocks = page.locator('#conversation .code-block');
  await blocks.nth(8).locator('code.hljs').waitFor();
  assert.deepEqual(await blocks.locator('.code-language').allTextContents(), samples.map(([, name]) => name));
  assert.deepEqual(await blocks.locator('pre code').allTextContents(), samples.map(([, , text]) => text + '\n'));
  assert.equal(await blocks.locator('pre img, pre script').count(), 0);
  assert.equal(await blocks.locator('code.hljs').count(), samples.length - 1);
  const go = blocks.first();
  const colors = await go.evaluate(block => ['keyword', 'string', 'variable', 'number', 'comment'].map(
    name => getComputedStyle(block.querySelector('.hljs-' + name)).color));
  assert.equal(new Set(colors).size, colors.length);
  const wide = blocks.nth(7);
  assert.ok(await wide.locator('pre').evaluate(pre => pre.scrollWidth > pre.clientWidth &&
    document.documentElement.scrollWidth === innerWidth));
  const copy = go.getByRole('button', {name: '复制代码', exact: true});
  if (fallback) await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {value: undefined, configurable: true}));
  await copy.click();
  await go.getByRole('button', {name: '已复制代码'}).waitFor();
  if (fallback) await page.evaluate(() => delete navigator.clipboard);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), samples[0][2] + '\n');
  await copy.waitFor();
  await page.reload();
  await go.locator('.hljs-operator').first().waitFor();
  assert.equal(await go.locator('pre code').textContent(), samples[0][2] + '\n');
}

async function checkEditDialog(page) {
  const more = page.locator('.thread.current .more');
  const dialog = page.locator('#edit');
  async function open(action) {
    await more.click();
    await page.locator('#menu').getByRole('button', {name: action}).click();
    await dialog.waitFor();
  }
  async function appearance() {
    const samples = [];
    for (const width of [1360, 390, 320]) {
      await page.setViewportSize({width, height: 900});
      await page.mouse.move(0, 0);
      samples.push(await dialog.evaluate(node => {
        const props = ['width', 'padding', 'borderRadius', 'borderColor', 'backgroundColor', 'color', 'fontFamily', 'fontSize', 'fontWeight'];
        const style = element => {
          const computed = getComputedStyle(element);
          return Object.fromEntries(props.map(prop => [prop, computed[prop]]));
        };
        const box = node.getBoundingClientRect();
        return {fits: box.left >= 0 && box.right <= innerWidth,
          dialog: style(node), heading: style(node.querySelector('h2')),
          cancel: style(node.querySelector('[value=cancel]')), confirm: style(node.querySelector('#confirm'))};
      }));
    }
    await page.setViewportSize({width: 1360, height: 900});
    return samples;
  }
  await open('删除');
  assert.equal(await dialog.locator('h2').innerText(), '删除对话？');
  assert.equal(await dialog.locator('p').innerText(), '您确定要删除此对话吗？');
  assert.ok(await dialog.locator('input').isHidden());
  assert.ok(await dialog.locator('[value=cancel]').evaluate(el => document.activeElement === el));
  const deletion = await appearance();
  assert.ok(deletion.every(sample => sample.fits));
  await dialog.getByRole('button', {name: '取消'}).click();
  await open('重命名');
  assert.ok(await dialog.locator('input').isVisible());
  assert.ok(await dialog.locator('input').evaluate(el => document.activeElement === el));
  assert.equal(await dialog.locator('#confirm').innerText(), '保存');
  assert.deepEqual(await appearance(), deletion, '删除与重命名弹窗应使用相同的布局和配色');
  await page.keyboard.press('Escape');
  await open('删除');
  const count = await page.locator('.thread').count();
  await dialog.getByRole('button', {name: '删除'}).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(n => document.querySelectorAll('.thread').length === n - 1, count);
}

async function checkPluginTabs(page, skillCount) {
  const visible = page.locator('#toolbox [data-tab]:visible');
  assert.deepEqual(await visible.evaluateAll(tabs => tabs.map(tab => tab.dataset.tab)),
    skillCount ? ['mcp', 'skills', 'local'] : ['mcp', 'local']);
  if (skillCount) {
    assert.equal(await page.locator('[data-tab=skills] span').innerText(), String(skillCount));
  } else {
    assert.ok(await page.locator('#tools-skills').isHidden());
  }
}

async function checkExit(browser, host, lanUrl, errors) {
  const profile = await browser.newContext();
  const guest = await profile.newPage();
  const sibling = await profile.newPage();
  const other = await browser.newPage();
  async function connect(page) {
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.stack || error.message));
    // Exercise browsers that do not allow a script to close a user-opened tab.
    await page.addInitScript(() => { window.close = () => {}; });
    const index = page.waitForResponse(r => r.url().endsWith('/api/index'));
    await page.goto(lanUrl);
    await page.locator('#effort-toggle:enabled').waitFor();
    return (await index).json();
  }
  const first = await connect(guest);
  const second = await connect(sibling);
  const third = await connect(other);
  assert.equal(first.user_no, second.user_no);
  assert.notEqual(first.page, second.page);
  assert.notEqual(first.user_no, third.user_no);
  const prompt = guest.locator('#prompt');
  await prompt.fill('/');
  await guest.getByText('仅退出当前标签页').waitFor();
  assert.equal(await guest.locator('#completions').getByText('/help').count(), 0);
  await guest.keyboard.press('Escape');
  await guest.locator('#tools-toggle').click();
  await checkPluginTabs(guest, 0);
  const mode = await guest.locator('#tools-mode').innerText();
  assert.ok(mode.includes(first.user_no) && !mode.includes(third.user_no));
  await guest.keyboard.press('Escape');
  const leaving = guest.waitForRequest(r => r.url().endsWith('/api/leave'));
  guest.on('request', r => { if (r.url().endsWith('/api/quit')) errors.push('局域网页面请求关服'); });
  await prompt.fill('/QUIT');
  await prompt.press('Enter');
  assert.equal((await leaving).postDataJSON().page, first.page);
  assert.match(await guest.locator('#closed').innerText(), /已退出当前页面/);
  assert.equal(await guest.title(), 'SoyBuddy · 已退出');
  assert.equal(await guest.evaluate(() => sessionStorage.getItem('soyagent02.access')), null);
  await guest.setViewportSize({width: 375, height: 812});
  await guest.keyboard.press('Escape');
  for (const page of [sibling, other]) {
    await page.locator('#prompt').fill('代码示例\n仍能正常回答');
    await page.locator('#send').click();
    await page.locator('.assistant').getByText('仍能正常回答').waitFor();
  }
  await host.evaluate(() => { window.close = () => {}; });
  await host.locator('#prompt').fill('/quit');
  await host.locator('#send').click();
  for (const page of [host, sibling, other]) {
    assert.match(await page.locator('#closed').innerText(), /服务已关闭/);
    assert.equal(await page.title(), 'SoyBuddy · 已关闭');
  }
  assert.match(await guest.locator('#closed').innerText(), /已退出当前页面/);
}

async function checkLibrary(page) {
  const library = page.locator('#library');
  const cards = library.locator('.library-card');
  const preview = library.locator('#library-preview');
  async function checkAspect(locator, ratio) {
    const box = await locator.boundingBox();
    assert.ok(Math.abs(box.width - box.height * ratio) < 1, JSON.stringify({box, ratio}));
  }
  async function coverAspect(card) {
    const cover = card.locator('.library-cover');
    const ratio = await cover.locator('img, video').evaluate(async media => {
      if (media.tagName === 'IMG') {
        await media.decode();
        return media.naturalWidth / media.naturalHeight;
      }
      if (!media.videoWidth) await new Promise(resolve => media.addEventListener('loadedmetadata', resolve, {once: true}));
      return media.videoWidth / media.videoHeight;
    });
    await checkAspect(cover, ratio);
    return ratio;
  }
  await page.getByRole('button', {name: '打开侧栏'}).click();
  await page.locator('#library-open').click();
  await cards.nth(2).waitFor();
  assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.kind)),
    ['image', 'video', 'image']);
  assert.equal(await library.locator('[data-kind=model]').count(), 0);
  assert.ok(await library.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth));
  const accentText = await page.locator('#effort-value').evaluate(el => getComputedStyle(el).color);
  const activeFilter = library.locator('#library-filters [aria-pressed="true"]');
  assert.equal(await library.locator('#library-count').evaluate(el => getComputedStyle(el).color), accentText);
  assert.equal(await activeFilter.evaluate(el => getComputedStyle(el).color), accentText);
  const search = library.getByLabel('搜索资料');
  await coverAspect(cards.first());
  await coverAspect(cards.nth(1));
  await coverAspect(cards.nth(2));
  // 两列高度不同时，第三张应紧跟较短的列。
  await page.waitForFunction(() => {
    const [a, b, c] = [...document.querySelectorAll('.library-card')].map(card => card.getBoundingClientRect());
    const gap = c.top - Math.min(a.bottom, b.bottom);
    return a.top === b.top && a.left !== b.left && gap >= 12 && gap < 16;
  });
  await page.setViewportSize({width: 1360, height: 720});
  await search.fill('水彩');
  assert.ok(await library.locator('.library-search').evaluate(el =>
    getComputedStyle(el).borderTopColor === getComputedStyle(document.documentElement).accentColor));
  assert.equal(await cards.count(), 1);
  const imageRatio = await coverAspect(cards.first());
  await cards.first().click();
  await preview.locator('img').evaluate(img => img.decode());
  await checkAspect(preview.locator('img'), imageRatio);
  await preview.locator('img').click();
  await page.locator('#image-viewer[open] img').evaluate(img => img.decode());
  await page.keyboard.press('Escape');
  await page.locator('#library-back').click();
  await search.fill('');
  await library.locator('#library-filters [data-kind="video"]').click();
  assert.equal(await activeFilter.evaluate(el => getComputedStyle(el).color), accentText);
  assert.equal(await cards.count(), 1);
  const videoRatio = await coverAspect(cards.first());
  await cards.first().click();
  await preview.locator('video').evaluate(v => v.play());
  await page.waitForFunction(() => document.querySelector('#library-preview video').currentTime > 0);
  await checkAspect(preview.locator('video'), videoRatio);
  await page.setViewportSize({width: 320, height: 640});
  await checkAspect(preview.locator('video'), videoRatio);
  await page.locator('#library-remove').click();
  const confirmationColors = await page.locator('#library-confirm').evaluate(node => {
    const root = getComputedStyle(document.documentElement);
    const confirm = getComputedStyle(node.querySelector('#library-delete'));
    return {confirmBackground: confirm.backgroundColor, ink: root.color};
  });
  assert.equal(confirmationColors.confirmBackground, confirmationColors.ink);
  assert.equal(await page.locator('#library-cancel').evaluate(el => getComputedStyle(el).borderTopWidth), '1px');
  await page.locator('#library-cancel').click();
  await page.locator('#library-remove').click();
  await page.locator('#library-delete').click();
  await page.locator('#library-empty').waitFor();
  await page.locator('#library-close').click();
  await page.locator('#sidebar-toggle:focus').waitFor();
  await page.setViewportSize({width: 1360, height: 920});
  await page.locator('#library-open').click();
  await cards.nth(0).waitFor();
  assert.equal(await cards.count(), 2);
  await page.locator('#library-close').click();
  await page.setViewportSize({width: 320, height: 640});
}

async function checkQuestionQueue(browser, url) {
  const page = await browser.newPage({viewport: {width: 1150, height: 860}, locale: 'zh-CN', reducedMotion: 'reduce'});
  page.setDefaultTimeout(7000);
  const input = page.locator('#prompt'), rows = page.locator('.queued-question');
  const send = async text => { await input.fill(text); await input.press('Enter'); };
  try {
    await page.goto(url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await send('请整理试验进展');
    await page.locator('#stop:enabled').waitFor();
    assert.equal((await page.locator('#form').boundingBox()).height, 46);
    await input.fill('第一行\n第二行\n第三行');
    assert.ok((await page.locator('#form').boundingBox()).height > 80);
    await input.fill('');
    assert.equal((await page.locator('#form').boundingBox()).height, 46);
    await page.locator('#more-toggle').click();
    await page.getByRole('button', {name:'暂停输出'}).click();
    await page.locator('#pause.resume').waitFor({state:'attached'});
    await page.locator('#more-toggle').click();
    await page.getByRole('button', {name:'继续输出'}).click();
    await page.locator('#pause:not(.resume)').waitFor({state:'attached'});
    await input.fill('追加问题甲');
    assert.equal(await page.locator('#send').getAttribute('aria-label'), '排队发送');
    await input.press('Enter');
    await rows.first().waitFor();
    await page.waitForFunction(() => !document.querySelector('#prompt').value);
    await input.fill('追加问题乙');
    await page.locator('#send').click();
    await rows.nth(1).waitFor();
    assert.deepEqual(await rows.locator('.queued-text').allTextContents(), ['追加问题甲', '追加问题乙']);
    await rows.last().locator('.queue-dequeue').click();
    await rows.nth(1).waitFor({state:'detached'});
    await page.setViewportSize({width: 320, height: 680});
    await input.fill('追加问题丙');
    assert.ok(await page.locator('#form').evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    await page.locator('#more-toggle').click();
    await page.locator('#interrupt').click();
    await page.getByText('已回答甲', {exact:true}).waitFor();
    assert.deepEqual(await page.locator('.assistant .markdown').allTextContents().then(xs => xs.slice(-2).map(x => x.trim())),
      ['已回答丙', '已回答甲']);
    assert.equal(await rows.count(), 0);
    await send('请整理试验进展');
    await page.locator('#stop:enabled').waitFor();
    await send('追加问题丁');
    await rows.first().waitFor();
    await page.reload();
    await rows.first().locator('.queue-promote').click();
    await page.getByText('已回答丁', {exact:true}).waitFor();
    assert.equal(await rows.count(), 0);

    // Lose the stream after the start event and fail one snapshot. Recovery
    // must continue the same question, including its pending clarification.
    let submissions = 0, polls = 0;
    page.on('request', req => { if (req.url().endsWith('/chat')) submissions++; });
    await page.route('**/api/open', route => {
      if (route.request().postDataJSON().message && ++polls === 1) return route.abort();
      return route.continue();
    });
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (args[0] !== '/chat') return response;
        window.fetch = original;
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let first = '';
        while (!first.includes('\n')) first += (await reader.read()).value;
        await reader.cancel();
        return new Response(first.split('\n')[0] + '\n{"typ');
      };
    });
    await send('只追问');
    await page.locator('#clarify:not([inert])').waitFor();
    await send('成本');
    await page.getByText('收到，我会先比较成本。', {exact:true}).waitFor();
    assert.equal(submissions, 1);
    assert.ok(polls >= 2);
    assert.equal(await page.locator('.assistant').last().locator('.problem-box').count(), 0);
  } finally {
    await page.close();
  }
}

async function run() {
  const server = spawn(process.env.PYTHON || 'python', ['-B', join(__dirname, 'browser_fixture.py')], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  try {
    const lines = createInterface({ input: server.stdout });
    const links = lines[Symbol.asyncIterator]();
    const { value: url } = await links.next();
    const { value: lanUrl } = await links.next();
    assert.ok(url?.startsWith('http://127.0.0.1:'), '本机测试服务未启动');
    assert.ok(lanUrl?.startsWith('http://127.0.0.1:') && url !== lanUrl);
    browser = await chromium.launch(process.env.CHROME_PATH ?
      { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
    await checkWelcome(browser, lanUrl);
    await checkQuestionQueue(browser, lanUrl);
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 }, locale: 'zh-CN', reducedMotion: 'reduce' });
    const errors = [];
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.stack || error.message));
    await page.route(/^https:|\/api\/openui-|\/openui[.-]/, route => {
      errors.push(route.request().url());
      return route.abort();
    });
    // A preference saved by the removed composer switch must not silently disable Exa.
    await page.addInitScript(() => localStorage.setItem('soyagent02.web', 'off'));
    await page.goto(url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await checkFonts(page);
    const tools = page.locator('#tools-toggle');
    const toolbox = page.locator('#toolbox');
    const detail = toolbox.locator('#tools-detail');
    const custom = toolbox.locator('#tools-local .tool-group').filter({ hasText: '自定义工具' });
    const operations = toolbox.locator('#tools-local .tool-group').filter({ hasText: '本地操作' });
    const mcp = page.locator('#tools-mcp');
    const sidebar = page.locator('#sidebar');
    const grip = page.getByRole('separator', { name: '调整侧栏宽度' });
    assert.equal(await sidebar.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(244, 243, 238)');
    assert.equal(await sidebar.locator('.brand img, .brand canvas').count(), 0);
    assert.equal(await sidebar.locator('.brand .home-link').innerText(), 'SoyBuddy');
    assert.equal(await page.title(), 'SoyBuddy');
    assert.ok(await sidebar.locator('#library-open [data-icon="library"] svg').isVisible());
    assert.ok(await sidebar.locator('#new, #library-open').evaluateAll(buttons =>
      buttons.every(button => getComputedStyle(button.querySelector('svg')).stroke === getComputedStyle(button).color)));
    const sidebarToggle = page.locator('#sidebar-toggle');
    const buttonBox = await sidebarToggle.boundingBox();
    const iconBox = await sidebarToggle.locator('svg').boundingBox();
    async function toggleSidebar(open) {
      const button = page.getByRole('button', {name: open ? '打开侧栏' : '收起侧栏'});
      await button.waitFor();
      await page.mouse.click(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
      assert.equal(await sidebar.isVisible(), open);
      assert.equal(await sidebarToggle.getAttribute('aria-expanded'), String(open));
      assert.deepEqual(await sidebarToggle.boundingBox(), buttonBox);
      assert.deepEqual(await sidebarToggle.locator('svg').boundingBox(), iconBox);
    }
    assert.ok(await page.locator('.welcome #chat-pet').isVisible());
    async function dragSidebar(delta, expected) {
      const box = await grip.boundingBox();
      const x = box.x + box.width / 2, y = 70;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta, y, { steps: 8 });
      assert.equal((await sidebar.boundingBox()).width, expected);
      assert.equal(await grip.getAttribute('aria-valuenow'), String(expected));
      assert.equal((await page.locator('main').boundingBox()).x, page.viewportSize().width > 760 ? expected : 0);
      await page.mouse.up();
      assert.equal(await page.locator('.resizing-sidebar').count(), 0);
    }
    async function checkToolboxLayout() {
      const panel = await toolbox.boundingBox();
      const {width, height} = page.viewportSize();
      assert.ok(Math.abs(panel.x * 2 + panel.width - width) < 2);
      assert.ok(Math.abs(panel.y * 2 + panel.height - height) < 2);
      assert.ok(await toolbox.locator('.tools-head, .tools-scroll, li, select, code').evaluateAll(
        nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
      assert.equal(await toolbox.evaluate(el => el.matches(':modal')), true);
      assert.equal(await toolbox.locator('.tools-menu').isVisible(), width > 630);
      assert.equal(await page.locator('#tools-back').isVisible(), width <= 630);
    }
    const tab = name => toolbox.locator('[data-tab=' + name + ']').click();
    assert.equal(await tools.innerText(), '插件');
    assert.equal(await tools.evaluate(el => el.previousElementSibling.id), 'library-open');
    assert.equal(await page.locator('#tools-count, .sidebar-footer').count(), 0);
    assert.ok(await tools.locator('[data-icon=plug] svg').isVisible());
    const welcomeBox = await page.locator('.composer').boundingBox();
    assert.equal(welcomeBox.width, 658);
    assert.equal(welcomeBox.height, 104);
    assert.equal((await sidebar.boundingBox()).width, 232);
    await dragSidebar(-120, 224);
    await dragSidebar(280, 420);
    await grip.press('ArrowLeft');
    assert.equal((await sidebar.boundingBox()).width, 412);
    await page.setViewportSize({width: 800, height: 800});
    await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth === 350);
    await page.setViewportSize({width: 1360, height: 920});
    await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth === 412);
    await tools.click();
    await mcp.getByText('待授权', {exact: true}).waitFor();
    await checkToolboxLayout();
    assert.equal(await tools.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#tools-mode').innerText(), '问答模式');
    await checkPluginTabs(page, 1);
    assert.deepEqual(await mcp.locator('.tool-name').allTextContents(), ['Exa', 'Notion']);
    assert.deepEqual(await mcp.locator('.tool-count').allTextContents(), ['2', '4']);
    await mcp.getByText('Notion', {exact: true}).click();
    await detail.getByRole('button', {name: '授权 Notion'}).waitFor();
    assert.equal(await detail.locator('li').count(), 4);
    const refreshed = page.waitForResponse(response => response.url().endsWith('/api/mcp'));
    await page.locator('#tools-refresh').click();
    assert.equal((await refreshed).status(), 200);
    await tab('local');
    assert.equal(await custom.locator('.tool-count').innerText(), '4');
    assert.equal(await custom.locator('.tool-status').innerText(), '可用');
    assert.equal(await operations.locator('.tool-status').innerText(), '只读');
    assert.deepEqual(await detail.locator('li:visible code').allTextContents(),
      ['generate_image', 'generate_video', 'show_table', 'convert_live_photo']);
    assert.equal(await page.inputValue('#preset-image'), '4K');
    assert.equal(await page.inputValue('#preset-video'), '480P');
    assert.equal(await page.inputValue('#preset-duration'), '5');
    assert.match(await detail.locator('output').innerText(), /¥2[.]00/);
    await page.selectOption('#preset-duration','10');
    await page.selectOption('#preset-video','1080P');
    assert.match(await detail.locator('output').innerText(), /¥15[.]00/);
    await operations.click();
    assert.deepEqual(await detail.locator('li:visible code').allTextContents(),
      ['ls', 'read', 'find', 'grep', 'write', 'edit', 'bash']);
    assert.equal(await detail.getByText(/查询天气|计算/).count(), 0);
    assert.equal(await custom.getAttribute('aria-expanded'), 'false');
    assert.match(await detail.locator('.tool-hint').innerText(), /完全控制/);
    assert.deepEqual(await detail.locator('.restricted code').allTextContents(), ['write', 'edit', 'bash']);
    await tab('skills');
    await toolbox.locator('#tools-skills').getByText('记录整理', {exact: true}).click();
    await detail.getByText('按议题提取负责人。').waitFor();
    await detail.getByText('使用此技能').click();
    assert.equal(await page.inputValue('#prompt'), '$notes ');
    await page.fill('#prompt','');
    await page.locator('#tools-toggle[aria-expanded="false"]').waitFor();
    await toggleSidebar(false);
    assert.ok(await grip.isHidden());
    await toggleSidebar(true);
    assert.equal((await sidebar.boundingBox()).width, 412);
    await page.reload();
    await page.locator('#tools-toggle:enabled').waitFor();
    assert.equal((await sidebar.boundingBox()).width, 412);
    await grip.dblclick();
    assert.equal((await sidebar.boundingBox()).width, 232);
    await page.click('#more-toggle');
    await page.click('#media-settings');
    assert.equal(await page.inputValue('#preset-duration'), '10');
    assert.equal(await page.inputValue('#preset-video'), '1080P');
    await page.selectOption('#preset-duration','5');
    await page.selectOption('#preset-video','480P');
    await page.click('#tools-close');
    assert.equal(await page.locator('#web-toggle, #form [data-icon="globe"]').count(), 0);
    await tools.click();
    const exa = mcp.locator('.tool-group').filter({hasText: 'Exa'});
    await exa.getByText('已配置', {exact:true}).waitFor();
    await exa.press('ArrowRight');
    assert.deepEqual(await detail.locator('li:visible code').allTextContents(), ['web_search_exa', 'web_fetch_exa']);
    await page.keyboard.press('ArrowLeft');
    assert.ok(await exa.evaluate(el => document.activeElement === el));
    await page.keyboard.press('Escape');
    assert.equal(await toolbox.isVisible(), false);
    async function runCommand(value) {
      await page.locator('#prompt').fill(value);
      await page.locator('#prompt').press('Enter');
    }
    await runCommand('/mode full');
    await runCommand('/tools');
    assert.match(await page.locator('#toast').innerText(), /未知命令/);
    assert.equal(await toolbox.isVisible(), false);
    await page.locator('#prompt').fill('');
    await tools.click();
    await toolbox.waitFor();
    assert.equal(await page.locator('#tools-mode').innerText(), '完全控制');
    await tab('local');
    assert.equal(await operations.locator('.tool-status').innerText(), '完全控制');
    await operations.click();
    await checkToolboxLayout();
    assert.equal(await toolbox.locator('.restricted').count(), 0);
    await page.click('#tools-close');
    assert.equal(await toolbox.isVisible(), false);
    await runCommand('/mode qa');
    await page.setViewportSize({ width: 320, height: 568 });
    await toggleSidebar(true);
    await toggleSidebar(false);
    await toggleSidebar(true);
    await tools.click();
    assert.ok(await sidebar.isHidden());
    await checkPluginTabs(page, 1);
    await tab('local');
    await operations.click();
    await checkToolboxLayout();
    await page.locator('#tools-back').click();
    await custom.click();
    await page.keyboard.press('Escape');
    await tab('mcp');
    await mcp.getByText('Exa').click();
    await checkToolboxLayout();
    await page.setViewportSize({ width: 660, height: 350 });
    await page.locator('#tools-back').waitFor({state: 'hidden'});
    await checkToolboxLayout();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.locator('#tools-back').waitFor();
    await checkToolboxLayout();
    await page.keyboard.press('Escape');
    assert.ok(await detail.isHidden());
    assert.ok(await toolbox.isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await tools.isVisible(), false);
    await toggleSidebar(true);
    await dragSidebar(-40, 224);
    await dragSidebar(80, 288);
    await grip.press('Enter');
    assert.equal((await sidebar.boundingBox()).width, 232);
    await page.keyboard.press('Escape');
    assert.equal(await tools.isVisible(), false);
    await page.setViewportSize({ width: 1360, height: 920 });
    const model = page.locator('#model'), effort = page.locator('#effort');
    assert.equal(await page.locator('#model-toggle, #model-panel').count(), 0);
    assert.equal(await model.textContent(), 'DeepSeek-V4.1-Flash');
    assert.equal(await page.locator('#effort-value').textContent(), 'High');
    async function checkEfforts(levels) {
      await page.locator('#effort-toggle').click();
      assert.equal(await page.locator('#effort-stops i').count(), levels.length);
      await effort.press('Home');
      for (const [i, level] of levels.entries()) {
        if (i) await effort.press('ArrowRight');
        assert.equal(await page.locator('#effort-preview').textContent(), level);
      }
      await effort.press('Enter');
      assert.equal(await page.locator('#effort-value').textContent(), levels.at(-1));
    }
    await checkEfforts(['Off', 'Low', 'High', 'Max']);
    await page.evaluate(() => {
      localStorage.setItem('soyagent02.model', 'qwen4-35b-a3b');
      localStorage.setItem('soyagent02.effort.deepseek-v4.1-flash-1214', 'max');
    });
    await page.reload();
    await page.locator('#effort-toggle:enabled').waitFor();
    assert.equal(await model.textContent(), 'DeepSeek-V4.1-Flash');
    assert.equal(await page.evaluate(() => localStorage.getItem('soyagent02.model')), null);
    assert.equal(await page.locator('#effort-value').textContent(), 'Max');
    await page.setViewportSize({ width: 375, height: 800 });
    assert.ok(await model.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    await page.setViewportSize({ width: 1140, height: 920 });
    await page.locator('#prompt').fill('/model Qwen4-35B-A3B');
    await page.locator('#prompt').press('Enter');
    assert.equal(await model.textContent(), 'DeepSeek-V4.1-Flash');
    assert.equal(await page.locator('#toast').innerText(), '可选值为 DeepSeek-V4.1-Flash');

    const input = page.locator('#prompt');
    const completions = page.locator('#completions');
    const options = completions.getByRole('option');
    await input.fill('/');
    await completions.waitFor();
    assert.deepEqual(await options.locator('.completion-name').allTextContents(),
      ['/mode', '/clear', '/quit']);
    assert.equal(await page.locator('#commands').count(), 0);
    assert.ok(await options.getByText('清空当前对话记录').isVisible());
    assert.ok(await options.getByText('关闭服务并退出所有页面').isVisible());
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/mode ');
    assert.equal(await toolbox.isVisible(), false);
    await input.fill('/help');
    await input.press('Enter');
    assert.equal(await page.locator('#edit[open]').count(), 0);
    assert.match(await page.locator('#toast').innerText(), /未知命令/);
    await input.fill('/m');
    await options.first().click();
    assert.equal(await input.inputValue(), '/mode ');
    assert.deepEqual(await options.locator('.completion-name').allTextContents(), ['问答模式', '完全控制']);
    await input.press('ArrowUp');
    await input.press('Enter');
    assert.equal(await input.inputValue(), '/mode 完全控制');
    await input.press('Enter');
    assert.equal(await page.locator('#toast').innerText(), '当前权限模式 完全控制');
    await input.fill('/mode 问');
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/mode 问答模式');
    await input.press('Enter');
    assert.equal(await page.locator('#toast').innerText(), '当前权限模式 问答模式');
    await input.fill('/q');
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/quit');
    await input.fill('/effort');
    assert.equal(await completions.isVisible(), false);
    await input.fill('/model');
    assert.equal(await completions.isVisible(), false);
    await input.fill('/工具');
    assert.ok(await completions.isHidden());
    await input.fill('联系 foo@example.com');
    assert.equal(await completions.isVisible(), false);
    await input.fill('@');
    await options.first().waitFor();
    assert.deepEqual(await options.locator('.completion-name').allTextContents(),
      ['田间 数据', 'binary_search.py', 'bubble_sort.go', '苗期.png']);
    await options.first().click();
    await options.filter({hasText: '示范记录.txt'}).waitFor();
    await input.press('Tab');
    assert.equal(await input.inputValue(), '@"田间 数据/示范记录.txt" ');
    await input.fill('分析@SEARCH');
    await options.filter({hasText: 'binary_search.py'}).click();
    assert.equal(await input.inputValue(), '分析 @binary_search.py ');
    await input.fill('分析@binary_search.py');
    await options.first().waitFor();
    await input.press('Enter');
    assert.equal(await input.inputValue(), '分析 @binary_search.py ');
    await input.fill('@bubble');
    await input.press('Tab');
    await page.waitForFunction(() => document.getElementById('prompt').value === '@bubble_sort.go ');
    await input.fill('@找不到');
    await completions.getByText('没有匹配的文件或目录').waitFor();
    await input.fill('对比 @bi 和 @bubble_sort.go');
    await input.evaluate(node => node.setSelectionRange(6, 6));
    await input.press('ArrowLeft');
    await input.press('ArrowRight');
    await options.filter({hasText: 'binary_search.py'}).click();
    assert.equal(await input.inputValue(), '对比 @binary_search.py 和 @bubble_sort.go');
    await input.fill('/im');
    assert.ok(await completions.isHidden());
    for (const value of ['/image', '/image 苗期.png 识别']) {
      await input.fill(value);
      assert.ok(await completions.isHidden());
      await input.press('Enter');
      assert.match(await page.locator('#toast').innerText(), /未知命令/);
      assert.equal(await input.inputValue(), value);
    }
    await input.fill('识别 @苗');
    await options.filter({hasText: '苗期.png'}).click();
    assert.equal(await input.inputValue(), '识别 @苗期.png ');
    await input.fill('@');
    await input.press('Escape');
    assert.equal(await completions.isVisible(), false);
    await input.fill('');
    const welcomePrompt = '今天有什么可以帮您？';
    assert.equal(await input.getAttribute('placeholder'), welcomePrompt);
    assert.equal(await page.locator('#starters, #media-dialog, #media-resume').count(), 0);
    assert.equal(await page.locator('#context-toggle, #context-picker, #compact').count(), 0);
    await input.fill('豆'.repeat(37000));
    assert.equal((await input.inputValue()).length, 37000);
    await input.fill('');
    // Use the server's LAN credential and a fresh browser session, without overriding the catalog.
    const lan = await browser.newPage({viewport: {width: 375, height: 812}, locale: 'zh-CN', reducedMotion: 'reduce'});
    lan.setDefaultTimeout(7000);
    lan.on('pageerror', error => errors.push(error.stack || error.message));
    await lan.goto(lanUrl);
    await lan.locator('#effort-toggle:enabled').waitFor();
    await checkFonts(lan);
    await lan.getByRole('button', {name: '打开侧栏'}).click();
    await lan.locator('#tools-toggle').click();
    await checkPluginTabs(lan, 0);
    assert.ok(await lan.locator('#tools-detail').isHidden());
    await lan.click('[data-tab=local]');
    assert.equal(await lan.locator('#tools-local .tool-group').count(), 1);
    await lan.locator('#tools-local .tool-group').click();
    assert.deepEqual(await lan.locator('#tools-detail code').allTextContents(),
      ['generate_image', 'generate_video', 'show_table', 'convert_live_photo']);
    await lan.locator('#tools-back').click();
    await lan.click('[data-tab=mcp]');
    await lan.locator('#tools-mcp .tool-group').filter({hasText: 'Notion'}).click();
    assert.equal(await lan.locator('.notion-login').count(), 0);
    assert.deepEqual(await lan.locator('#tools-detail code').allTextContents(), ['notion-search', 'notion-fetch']);
    await lan.keyboard.press('Escape');
    await lan.keyboard.press('Escape');
    await lan.keyboard.press('Escape');
    assert.equal(await lan.locator('#starters, #media-dialog').count(), 0);
    for (const [prompt, tag, label] of [['画一张豆荚', 'img', '下载图片'], ['生成一段视频', 'video', '下载视频']]) {
      if (tag === 'video') {
        await lan.locator('#new-mobile').click();
        await lan.locator('#greeting').waitFor();
      }
      await lan.locator('#prompt').fill(prompt);
      await lan.locator('#send').click();
      const output = lan.locator('.generated-media ' + tag);
      await output.waitFor();
      assert.equal(await lan.locator('.generated-media figcaption span').innerText(),
        tag === 'img' ? 'Kling Image 4' : 'Kling 4.5 Preview');
      if (tag === 'img') await output.evaluate(img => img.decode());
      else {
        await output.evaluate(video => video.play());
        await lan.waitForFunction(() => document.querySelector('.generated-media video').currentTime > 0);
      }
      const [download] = await Promise.all([lan.waitForEvent('download'), lan.getByText(label).click()]);
      assert.equal(await download.failure(), null);
      await lan.reload();
      await output.waitFor();
    }
    await lan.locator('#new-mobile').click();
    await lan.locator('#greeting').waitFor();
    const photo = readFileSync(join(__dirname, 'fixtures/photo.heic'));
    const picker = lan.locator('#image-files');
    assert.match(await picker.getAttribute('accept'), /image\/heic,image\/heif/);
    const previews = [];
    lan.on('request', req => {
      if (req.url().endsWith('/api/image-preview')) previews.push(req);
    });
    await picker.setInputFiles({name: 'IMG_001.HEIC', mimeType: 'application/octet-stream', buffer: photo});
    const thumb = lan.locator('#attachments .image-thumb');
    await lan.waitForFunction(() => {
      const button = document.querySelector('#attachments .image-thumb');
      return button?.querySelector('img')?.naturalWidth || button?.textContent.includes('预览');
    });
    assert.equal(previews.length, 0, '选择照片不应自动上传草稿');
    const native = await thumb.locator('img').count();
    await thumb.click();
    await lan.locator('#image-viewer[open] img').evaluate(img => img.decode());
    assert.equal(previews.length, native ? 0 : 1);
    await lan.keyboard.press('Escape');
    await lan.evaluate(bytes => {
      for (const [event, name, type] of [['drop', '田间.heif', ''], ['paste', '图像', 'image/heic']]) {
        const items = new DataTransfer();
        items.items.add(new File([new Uint8Array(bytes)], name, {type}));
        const attachment = event === 'drop' ? new DragEvent(event, {dataTransfer: items, bubbles: true}) :
          new ClipboardEvent(event, {clipboardData: items, bubbles: true});
        document.querySelector('#form').dispatchEvent(attachment);
      }
    }, [...photo]);
    assert.equal(await thumb.count(), 3);
    // Exercise the native-preview path even on Chrome builds without a HEIF decoder.
    await lan.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1500;
      canvas.height = 3000;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#29754a';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const files = new DataTransfer();
      // A local canvas strips this synthetic Apple MakerNote. Preserve the kind, never the UUID.
      const note = new TextEncoder().encode('Apple iOS\0\x00\x01MM\x00\x01\x00\x11\x00\x02\x00\x00\x00\x25' +
        '\x00\x00\x00\x20\x00\x00\x00\x00' + '00000000-1111-2222-3333-444444444444\0');
      files.items.add(new File([blob, note], 'IMG_LIVE.HEIC', {type: blob.type}));
      const input = document.querySelector('#image-files');
      input.files = files.files;
      input.dispatchEvent(new Event('change', {bubbles: true}));
    });
    await thumb.nth(3).locator('img').evaluate(img => img.decode());
    assert.equal(previews.length, native ? 0 : 1);
    await lan.locator('#prompt').fill('这是什么');
    const sending = lan.waitForRequest(req => req.url().endsWith('/chat'));
    await lan.locator('#send').click();
    const {images} = (await sending).postDataJSON();
    assert.equal(images.length, 4);
    assert.match(images[0].data, /^\/9j\//, '已经预览的照片应发送 JPEG');
    if (!native) assert.equal(images[1].data, photo.toString('base64'), '无法本地解码时保留原件交给服务端');
    assert.equal(images[3].name, 'IMG_LIVE.HEIC');
    assert.equal(images[3].photo, 'live');
    assert.ok(!Buffer.from(images[3].data, 'base64').includes('00000000-1111'));
    assert.match(images[3].data, /^\/9j\//, '可直接预览的实况照片应在发送前转为 JPEG');
    await lan.getByText('已收到照片。').waitFor();
    await lan.locator('.activity-title').filter({hasText: '已转换实况照片'}).waitFor();
    await lan.reload();
    const savedPhotos = lan.locator('.message-images img');
    await savedPhotos.first().waitFor();
    assert.equal(await savedPhotos.count(), 4);
    await lan.locator('.activity-title').filter({hasText: '已转换实况照片'}).waitFor();
    for (const img of await savedPhotos.all()) await img.evaluate(node => node.decode());
    assert.deepEqual(await savedPhotos.last().evaluate(img => [img.naturalWidth, img.naturalHeight]), [1280, 2560]);
    await checkCodeBlocks(lan, true);
    await lan.close();
    await input.fill('');
    await page.setViewportSize({ width: 320, height: 568 });
    await input.fill('/');
    assert.ok(await model.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const popup = await completions.boundingBox();
    assert.ok(popup.x >= 0 && popup.y >= 0 && popup.x + popup.width <= 320 && popup.y + popup.height <= 568);
    await input.press('Escape');
    await input.fill('');
    assert.equal(await input.getAttribute('placeholder'), welcomePrompt);
    await page.setViewportSize({ width: 1140, height: 920 });
    const threads = page.locator('#history .thread');
    const newButton = page.locator('#new');
    let createRequests = 0;
    page.on('request', request => {
      if (request.url().endsWith('/api/new')) createRequests++;
    });
    await submit('/clear');
    await page.getByText('当前对话没有记录', {exact: true}).waitFor();
    assert.equal(await threads.count(), 0);
    assert.equal(createRequests, 0);
    await newButton.click({ clickCount: 5 });
    await threads.first().waitFor();
    await input.fill('保留未发送的文字');
    await newButton.click();
    assert.equal(await input.inputValue(), '保留未发送的文字');
    assert.equal(await threads.count(), 1);
    assert.equal(createRequests, 1);
    await page.reload();
    await threads.first().waitFor();
    await newButton.click();
    assert.equal(createRequests, 1);
    const pending = page.locator('#clarify:not([inert])');
    const reply = page.locator('.assistant').last();
    const summary = reply.locator('.activity-toggle');
    const record = reply.locator('.activity-clarification');
    const body = reply.locator(':scope > .markdown').last();
    async function submit(text) {
      await input.fill(text);
      await input.press('Enter');
    }
    async function start(text) {
      await submit(text);
      await pending.waitFor();
      assert.equal(await input.getAttribute('aria-label'), '补充回答');
      await aligned();
    }
    async function aligned() {
      // Compare all replies with the first one, including after streaming and history reload.
      const edges = await page.evaluate(() => {
        const elements = document.querySelectorAll('.assistant, .assistant > *, .activity-list, .activity-clarification');
        return [...elements].filter(n => n.getClientRects().length).map(n => {
          const { left, right } = n.getBoundingClientRect();
          return { name: n.className, left, right };
        });
      });
      const { left, right } = edges[0];
      assert.ok(left >= 0 && right <= page.viewportSize().width);
      const main = await page.locator('main').boundingBox();
      const inputWidth = Math.min(main.width - 32, 962);
      const composer = await page.locator('.composer').boundingBox();
      assert.ok(Math.abs(composer.width - inputWidth) < 1);
      assert.ok(Math.abs(composer.x - main.x - (main.width - inputWidth) / 2) < 1);
      const inset = page.viewportSize().width > 760 ? 20 : 0;
      assert.ok(Math.abs(left - composer.x - inset) < 1 && Math.abs(right - composer.x - composer.width + inset) < 1);
      assert.equal(await reply.evaluate(el => getComputedStyle(el).fontSize),
        '15px');
      for (const edge of edges) {
        assert.ok(Math.abs(edge.left - left) < 1 && Math.abs(edge.right - right) < 1, JSON.stringify(edges));
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    }
    async function collapsed(title, count = 1) {
      await body.waitFor();
      await pending.waitFor({ state: 'hidden' });
      assert.equal(await reply.locator(':scope > .activity').count(), 1);
      assert.equal(await reply.locator(':scope > .clarified').count(), 0);
      assert.equal(await record.count(), count);
      assert.equal(await summary.textContent(), title);
      assert.equal(await summary.getAttribute('aria-expanded'), 'false');
      assert.equal(await reply.locator('.activity-body').evaluate(n => n.inert && n.offsetHeight === 0), true);
      await aligned();
    }
    const chat = page.waitForRequest(r => r.url().endsWith('/chat'));
    await input.fill('请整理巡田记录。');
    await input.press('Enter');
    await pending.waitFor();
    await input.fill('@');
    assert.equal(await completions.isVisible(), false);
    assert.equal(await page.locator('#starters').isVisible(), false);
    await aligned();
    const payload = (await chat).postDataJSON();
    assert.equal(Object.hasOwn(payload, 'web'), false);
    assert.equal(payload.model, 'deepseek-v4.1-flash-1214');
    assert.equal(payload.effort, 'max');
    await submit('一号田');
    await body.getByText('叶片正常，暂时不用处理。').waitFor();
    await collapsed('已读取文件 2 次');
    await page.locator('#generation-actions').waitFor({state: 'hidden'});
    assert.equal(await input.getAttribute('placeholder'), '输入消息…');
    await input.fill('/');
    const choicesBox = await completions.boundingBox();
    assert.ok(choicesBox.y >= 0 && choicesBox.y + choicesBox.height <= (await page.locator('#form').boundingBox()).y);
    await input.press('Escape');
    await input.fill('');
    await page.reload();
    await collapsed('已读取文件 2 次');
    await summary.click();
    assert.deepEqual(await record.locator('dd').allTextContents(), [
      '你想整理哪块试验田的记录？', '一号田',
    ]);
    assert.equal(await reply.locator('.activity-step').count(), 2);
    await reply.locator('.activity-step summary').first().click();
    await reply.locator('.activity-step[open] .tool-log').waitFor();
    for (const width of [1360, 1920, 1024, 761, 760, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await aligned();
      await summary.click();
      await collapsed('已读取文件 2 次');
      await summary.click();
      await aligned();
    }
    await page.setViewportSize({ width: 1360, height: 900 });
    await toggleSidebar(false);
    await aligned();
    await toggleSidebar(true);
    await aligned();

    await start('只追问');
    await page.reload();
    await pending.waitFor();
    await pending.getByText('成本', { exact: true }).click();
    await submit('每月预算 500');
    await collapsed('已补充信息');
    await summary.click();
    assert.equal(await record.locator('dd').last().textContent(), '成本\n每月预算 500');

    await start('历史数据');
    const sampling = await reply.evaluateHandle(node => {
      const widths = new Set([node.getBoundingClientRect().width]);
      const observer = new ResizeObserver(([entry]) => widths.add(entry.contentRect.width));
      observer.observe(node);
      return { widths, observer };
    });
    await submit('ABC'.repeat(200));
    await body.locator('pre code').waitFor();
    assert.deepEqual(await sampling.evaluate(({ widths, observer }) => {
      observer.disconnect();
      return [...widths];
    }), [(await reply.boundingBox()).width]);
    await sampling.dispose();
    await page.locator('#send:visible').waitFor();
    await collapsed('已读取文件');
    await summary.click();
    await aligned();
    assert.equal(await record.locator('dd').last().textContent(), 'ABC'.repeat(200));
    assert.equal(await reply.locator(':scope > .markdown').first().innerText(), '我先核对数据。');
    assert.deepEqual(await body.locator('tbody td').allTextContents(), ['手冲咖啡','86','120','94','300']);
    assert.equal(await body.locator('a.citation').innerText(), 'example.org');
    assert.ok((await body.locator('pre code').innerText()).includes('|a|b|'));
    assert.equal(await page.locator('.data-table table').count(), 1);
    await page.reload();
    await collapsed('已读取文件');
    assert.equal(await page.locator('.assistant').count(), 3);
    assert.equal(await page.locator('table').count(), 1);
    await toggleSidebar(false);
    await aligned();
    await toggleSidebar(true);
    for (const width of [1920, 1360, 1140, 1024, 761, 760, 375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await aligned();
    }
    await page.setViewportSize({ width: 375, height: 800 });
    await aligned();

    await start('多次追问');
    await submit('东区');
    await pending.getByText('下午', { exact: true }).click();
    await page.locator('#send').click();
    await collapsed('已查看目录', 2);
    await summary.click();
    assert.deepEqual(await reply.locator('.activity-list > :not(.activity-pending)').evaluateAll(
      rows => rows.map(n => n.className)), ['activity-clarification', 'activity-step', 'activity-clarification']);
    assert.deepEqual(await record.locator('dd').allTextContents(), ['选择哪块试验田？', '东区', '选择查看时间。', '下午']);
    await page.locator('#new-mobile').click();
    await page.locator('#greeting').waitFor();
    assert.equal(await input.getAttribute('placeholder'), welcomePrompt);
    await page.locator('#new-mobile').click();
    assert.equal(createRequests, 2);
    assert.equal(await threads.count(), 2);
    await input.fill('大豆品种草稿');
    await page.locator('#image-files').setInputFiles(join(__dirname, '../docs/assets/soybean.png'));
    const draftImage = page.locator('#attachments .draft-image');
    await draftImage.waitFor();
    await page.setViewportSize({ width: 1140, height: 920 });
    const previous = page.locator('#history .thread:not(.current) .select');
    await previous.click();
    await body.waitFor();
    assert.equal(await draftImage.count(), 0);
    await newButton.click();
    await page.locator('#greeting').waitFor();
    assert.equal(await threads.count(), 2);
    assert.equal(await input.inputValue(), '大豆品种草稿');
    assert.equal(await draftImage.count(), 1);
    await previous.click();
    await body.waitFor();
    await page.reload();
    await body.waitFor();
    const selectedThread = page.locator('#history .thread.current .select');
    const oldTitle = await selectedThread.innerText();
    const countBefore = await page.locator('#conversation .message').count();
    await submit('/compact');
    await page.locator('#toast').filter({hasText: /未知命令/}).waitFor();
    assert.equal(await page.locator('#conversation .message').count(), countBefore);
    const clearRequest = page.waitForRequest(r => r.url().endsWith('/api/clear'));
    await submit('/clear');
    await page.locator('#greeting').waitFor();
    assert.equal((await clearRequest).postDataJSON().chat, payload.chat);
    assert.equal(createRequests, 3);
    assert.equal(await threads.count(), 2);
    assert.equal(await selectedThread.innerText(), oldTitle);
    assert.equal(await page.locator('#conversation .message').count(), 0);
    await page.reload();
    await selectedThread.waitFor();
    assert.equal(await selectedThread.innerText(), oldTitle);
    assert.equal(await page.locator('#conversation .message').count(), 0);
    const followUp = page.waitForRequest(r => r.url().endsWith('/chat'));
    await submit('画一张清晨大豆幼苗的水彩插画。');
    assert.equal((await followUp).postDataJSON().chat, payload.chat);
    const picture = page.locator('.generated-media img');
    const player = page.locator('.generated-media video');
    await picture.waitFor();
    await body.getByText('已生成。').waitFor();
    await summary.click();
    assert.equal(await reply.locator('.activity-list > :not(.activity-pending)').count(), 1);
    assert.doesNotMatch(await reply.textContent(), /已思考|思考不足/);
    await summary.click();
    const actualPrompts = page.locator('.activity-step .media-prompt');
    assert.match(await actualPrompts.textContent(), /水彩插画。\n逆光下的绒毛，保留原文 <豆苗>。/);
    await picture.evaluate(img => img.decode());
    await picture.click();
    await page.locator('#image-viewer[open] img').evaluate(img => img.decode());
    await page.keyboard.press('Escape');
    await submit('生成一段大豆幼苗随风摇曳的 5 秒视频。');
    await player.waitFor();
    await player.evaluate(video => video.play());
    await page.waitForFunction(() => document.querySelector('.generated-media video').currentTime > 0.1);
    await player.evaluate(video => { video.pause(); video.currentTime = 1; });
    await page.waitForFunction(() => {
      const v = document.querySelector('.generated-media video');
      return v.videoWidth > 0 && !v.seeking && v.currentTime >= 1;
    });
    assert.equal(await page.locator('.generated-media').count(), 2);
    await page.setViewportSize({width: 320, height: 640});
    assert.equal(await actualPrompts.count(), 2);
    for (const [label, ext] of [['下载图片', '.png'], ['下载视频', '.mp4']]) {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByText(label).click()]);
      assert.ok(download.suggestedFilename().endsWith(ext));
      assert.equal(await download.failure(), null);
    }
    await submit('画一张黄豆插画');
    await picture.nth(1).waitFor();
    await page.reload();
    await picture.first().evaluate(img => img.decode());
    await player.waitFor();
    await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
    assert.equal(await page.locator('.generated-media').count(), 3);
    assert.equal(await page.locator('.assistant > .activity').count(), 3);
    assert.doesNotMatch(await page.locator('#conversation').textContent(), /已思考|思考不足/);
    assert.ok(await page.locator('.generated-media').evaluateAll(cards =>
      cards.every(card => card.getBoundingClientRect().right <= innerWidth && card.scrollWidth <= card.clientWidth)));
    await checkLibrary(page);
    await page.setViewportSize({width: 1360, height: 920});
    await page.locator('#new').click();
    await page.locator('#greeting').waitFor();
    await submit('对照田间记录和网页资料，说明大豆苗期怎么查苗。');
    await summary.filter({hasText: '正在读取文件'}).waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'), 'false');
    await summary.filter({hasText: '正在搜索网页'}).waitFor();
    assert.equal(await summary.locator('[role=timer]').count(), 1);
    await summary.filter({hasText: '已搜索网页，思考中'}).waitFor();
    await summary.click();
    await reply.locator('.activity-step summary').last().click();
    const source = reply.locator('.tool-log a');
    await source.waitFor();
    assert.equal(await source.getAttribute('href'), 'https://example.org/field');
    // Collapse when the message is announced, even before the first text delta.
    await summary.filter({hasText: '已读取文件，已搜索网页'}).waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'), 'false');
    assert.equal(await reply.locator('.markdown').count(), 1);
    assert.equal(await reply.locator('[role=timer]').count(), 0);
    assert.ok(await summary.evaluate(el => document.activeElement === el));
    await summary.press('Enter');
    await source.waitFor();
    await body.getByText(/按相同行长数苗/).waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'), 'true');
    assert.doesNotMatch(await reply.textContent(), /已思考|思考不足/);
    assert.equal(await reply.locator('.activity-step').count(), 2);
    await page.setViewportSize({width: 320, height: 720});
    await aligned();
    await page.reload();
    await collapsed('已读取文件，已搜索网页', 0);
    await page.setViewportSize({width: 1360, height: 920});
    await submit('进展与宽表');
    const progress = reply.locator('.activity').first();
    await progress.locator('[role=status]').filter({hasText:'已整理 9 个模型'}).waitFor();
    assert.equal(await progress.locator('.activity-toggle').getAttribute('aria-expanded'), 'false');
    assert.ok(!await reply.locator('.progress-note').isVisible());
    await reply.getByText('核对完成。').waitFor();
    assert.equal(await progress.locator('.activity-toggle').getAttribute('aria-expanded'), 'false');
    assert.match(await progress.locator('.activity-title').innerText(), /已整理 9 个模型/);
    assert.ok(await reply.getByText('以下是核对后的数据。').isVisible());
    const wide = reply.locator('.table-scroll');
    for (const width of [1360, 390, 320, 1360]) {
      await page.setViewportSize({width, height:900});
      await aligned();
      assert.ok(await wide.evaluate(el => el.querySelector('th').offsetHeight < 66 &&
        document.documentElement.scrollWidth <= window.innerWidth &&
        (window.innerWidth < 500 ? el.scrollWidth > el.clientWidth : el.scrollWidth === el.clientWidth)));
    }
    await page.reload();
    await progress.locator('.activity-toggle').click();
    await reply.locator('.progress-note').waitFor();
    assert.doesNotMatch(await reply.textContent(), /已思考|思考不足/);
    await submit('表格示例');
    const values = reply.locator('tbody td:last-child');
    await values.first().waitFor();
    await page.getByRole('button', {name:/按单产/}).click();
    assert.deepEqual(await values.allTextContents(), ['5.2','9.5','11']);
    assert.equal(await reply.locator('tbody td').nth(2).innerText(), '<北田>');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await reply.getByRole('button', {name:'复制表格'}).click();
    await page.waitForFunction(() => navigator.clipboard.readText().then(s => s.includes('南田\t5.2\n<北田>\t9.5')));
    await page.reload();
    await values.first().waitFor();
    assert.deepEqual(await values.allTextContents(), ['9.5','5.2','11']);
    await checkCodeBlocks(page, false);
    await checkEditDialog(page);
    await checkExit(browser, page, lanUrl, errors);
    assert.deepEqual(errors, []);
    console.log('Chrome checks passed for greetings, fonts, completions, context, the toolbox, chat, code highlighting and copy, iPhone photos, media downloads, playback, library and history.');
  } finally {
    await browser?.close();
    server.kill();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
