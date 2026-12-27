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
    ['#starter-topics button:first-child', '遗传育种', 'Noto Sans SC'],
    ['#model', 'Qwen4', 'JetBrains Mono'],
    ['#prompt', 'AI', 'JetBrains Mono'],
    ['#tools-toggle', 'MCP', 'Noto Sans SC'],
  ]) {
    const loaded = await page.locator(selector).evaluate(async (el, sample) => {
      const style = getComputedStyle(el);
      const faces = await document.fonts.load(style.fontSize + ' ' + style.fontFamily, sample);
      return faces.map(face => face.family);
    }, sample);
    assert.ok(loaded.includes(family), selector + ' 应加载 ' + family);
  }
}

async function checkWelcomeAndVoice(browser, url) {
  const page = await browser.newPage({viewport: {width: 375, height: 812}, locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce'});
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url().endsWith('/chat')) errors.push('听写不应发送消息');
  });
  await page.route('**/api/index', async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), greeting_name: '小林'}});
  });
  // No microphone or speech service is used in the regression suite.
  await page.addInitScript(() => {
    window.SpeechRecognition = undefined;
    window.webkitSpeechRecognition = class {
      start() { window.dictation = this; this.onstart(); }
      result(...words) { this.onresult({results: words.map(transcript => [{transcript}])}); }
      stop() { this.stopped = true; }
      abort() { this.aborted = true; this.onend(); }
    };
  });
  await page.clock.install({time: new Date('2026-01-01T04:00:00+08:00')});
  await page.goto(url);
  const voice = page.locator('#voice-input');
  await page.locator('#voice-input:enabled').waitFor();
  const greeting = page.locator('#greeting');
  for (const [hours, phrase] of [[0,'凌晨好'], [1,'早上好'], [4,'上午好'], [2,'中午好'],
    [2,'下午好'], [5,'晚上好'], [6,'凌晨好']]) {
    if (hours) await page.clock.fastForward(hours * 3600000);
    assert.equal(await greeting.innerText(), phrase + '，小林');
  }
  const input = page.locator('#prompt');
  const send = page.locator('#send');
  for (const width of [320, 375, 760, 1024]) {
    await page.setViewportSize({width, height: 700});
    const effort = await page.locator('#effort-toggle').boundingBox();
    const mic = await voice.boundingBox();
    const arrow = await send.boundingBox();
    assert.ok(effort.x + effort.width <= mic.x && mic.x + mic.width <= arrow.x && arrow.x + arrow.width <= width);
  }
  await input.fill('请问玉米怎么种？');
  await input.evaluate(el => el.setSelectionRange(2, 4));
  await voice.click();
  assert.ok(await page.locator('#voice-bar').isVisible());
  assert.equal(await page.evaluate(() => window.dictation.lang), 'zh-CN');
  assert.equal(await voice.getAttribute('aria-pressed'), 'true');
  assert.ok(await send.isDisabled());
  assert.ok(await input.evaluate(el => el.readOnly));
  await page.evaluate(() => window.dictation.result('夏天'));
  await page.evaluate(() => window.dictation.result('夏季', '大豆'));
  assert.equal(await input.inputValue(), '请问夏季大豆怎么种？');
  await voice.click();
  assert.ok(await page.evaluate(() => window.dictation.stopped));
  await page.evaluate(() => {
    window.dictation.result('夏季', '黄豆');
    window.dictation.onend();
  });
  const draft = '请问夏季黄豆怎么种？';
  assert.equal(await input.inputValue(), draft);
  assert.ok(await send.isEnabled());
  assert.ok(await input.isEditable());
  assert.ok(await page.locator('#voice-bar').isHidden());
  for (const method of ['escape', 'cancel', 'new', 'library']) {
    await voice.click();
    await page.evaluate(() => window.dictation.result('待取消'));
    if (method === 'escape') await page.keyboard.press('Escape');
    if (method === 'cancel') await page.locator('#voice-cancel').click();
    if (method === 'library') {
      await page.locator('#library-open').click();
      await page.locator('#library-close').click();
    }
    if (method === 'new') {
      await page.locator('#new').click();
      await page.locator('#history .thread').first().waitFor();
    }
    assert.ok(await page.evaluate(() => window.dictation.aborted));
    await page.evaluate(() => window.dictation.result('迟到的识别结果'));
    assert.equal(await input.inputValue(), draft);
  }
  for (const [error, message] of [['not-allowed', /麦克风权限/], ['network', /网络/], ['no-speech', /没有听清/]]) {
    await voice.click();
    await page.evaluate(error => window.dictation.onerror({error}), error);
    assert.match(await page.locator('#toast').innerText(), message);
    assert.equal(await input.inputValue(), draft);
    assert.ok(await input.isEditable());
  }
  await voice.click();
  await voice.click();
  await page.clock.fastForward(5100);
  assert.ok(await input.isEditable());
  assert.equal(await input.inputValue(), draft);
  await page.evaluate(() => { window.webkitSpeechRecognition = undefined; });
  await voice.click();
  assert.match(await page.locator('#toast').innerText(), /不支持语音识别/);
  assert.equal(await input.inputValue(), draft);
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkCodeBlocks(page, fallback) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#new:visible, #new-mobile:visible').first().click();
  await page.locator('#starter-topics button').first().waitFor();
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

async function checkExit(browser, host, lanUrl, errors) {
  const profile = await browser.newContext();
  const guest = await profile.newPage();
  const sibling = await profile.newPage();
  const other = await browser.newPage();
  async function connect(page) {
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    // Exercise browsers that do not allow a script to close a user-opened tab.
    await page.addInitScript(() => { window.close = () => {}; });
    const index = page.waitForResponse(r => r.url().endsWith('/api/index'));
    await page.goto(lanUrl);
    await page.locator('#model-toggle:enabled').waitFor();
    return (await index).json();
  }
  const first = await connect(guest);
  const second = await connect(sibling);
  const third = await connect(other);
  assert.equal(first.user_no, second.user_no);
  assert.notEqual(first.page, second.page);
  assert.notEqual(first.user_no, third.user_no);
  const prompt = guest.locator('#prompt');
  await prompt.fill('/help');
  await prompt.press('Enter');
  const help = await guest.locator('#edit[open] #edit-text').innerText();
  assert.ok(help.includes('仅退出当前标签页') && help.includes(first.user_no) && !help.includes(third.user_no));
  await guest.keyboard.press('Escape');
  const leaving = guest.waitForRequest(r => r.url().endsWith('/api/leave'));
  guest.on('request', r => { if (r.url().endsWith('/api/quit')) errors.push('局域网页面请求关服'); });
  await prompt.fill('/QUIT');
  await prompt.press('Enter');
  assert.equal((await leaving).postDataJSON().page, first.page);
  assert.match(await guest.locator('#closed').innerText(), /已退出当前页面/);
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
  }
  assert.match(await guest.locator('#closed').innerText(), /已退出当前页面/);
}

async function checkModelViewer(page) {
  const model = page.locator('.generated-model model-viewer');
  await model.scrollIntoViewIfNeeded();
  await page.locator('.model-controls').waitFor();
  assert.ok(await model.evaluate(m => m.loaded && m.getDimensions().y > 0));
  const orbit = await model.evaluate(m => ({theta: m.getCameraOrbit().theta, radius: m.getCameraOrbit().radius}));
  const box = await model.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 25, {steps: 6});
  await page.mouse.up();
  await page.waitForFunction(({theta}) =>
    Math.abs(document.querySelector('model-viewer').getCameraOrbit().theta - theta) > 0.1, orbit);
  await page.getByLabel('放大模型').click();
  await page.waitForFunction(({radius}) =>
    document.querySelector('model-viewer').getCameraOrbit().radius < radius - 0.01, orbit);
  await page.getByLabel('重置视角').click();
  await page.waitForFunction(({theta, radius}) => {
    const camera = document.querySelector('model-viewer').getCameraOrbit();
    return Math.abs(camera.theta - theta) < 0.01 && Math.abs(camera.radius - radius) < 0.01;
  }, orbit);
  if (await page.evaluate(() => document.fullscreenEnabled)) {
    await page.getByLabel('全屏查看模型').click();
    await page.locator('.model-stage:fullscreen').waitFor();
    await page.getByLabel('退出全屏').click();
    await page.waitForFunction(() => !document.fullscreenElement);
  }
}

async function checkLibrary(page) {
  const library = page.locator('#library');
  const cards = library.locator('.library-card');
  const preview = library.locator('#library-preview');
  await page.getByRole('button', {name: '打开侧栏'}).click();
  await page.locator('#library-open').click();
  await cards.nth(2).waitFor();
  assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.kind)),
    ['model', 'video', 'image']);
  assert.ok(await library.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth));
  const search = library.getByLabel('搜索资料');
  await search.fill('水彩');
  assert.equal(await cards.count(), 1);
  await cards.first().click();
  await preview.locator('img').click();
  await page.locator('#image-viewer[open] img').evaluate(img => img.decode());
  await page.keyboard.press('Escape');
  await page.locator('#library-back').click();
  await search.fill('tripo');
  await cards.first().click();
  await preview.locator('.model-controls').waitFor();
  assert.ok(await preview.locator('model-viewer').evaluate(m => m.loaded && m.getDimensions().y > 0));
  const [download] = await Promise.all([page.waitForEvent('download'), preview.locator('a[download]').click()]);
  assert.equal(await download.failure(), null);
  assert.ok(download.suggestedFilename().endsWith('.glb'));
  await page.keyboard.press('Escape');
  await search.fill('');
  await library.locator('#library-filters [data-kind="video"]').click();
  assert.equal(await cards.count(), 1);
  await cards.first().click();
  await preview.locator('video').evaluate(v => v.play());
  await page.waitForFunction(() => document.querySelector('#library-preview video').currentTime > 0);
  await page.locator('#library-remove').click();
  await page.locator('#library-cancel').click();
  await page.locator('#library-remove').click();
  await page.locator('#library-delete').click();
  await page.locator('#library-empty').waitFor();
  await page.locator('#library-close').click();
  await page.locator('#sidebar-toggle:focus').waitFor();
  await page.setViewportSize({width: 1360, height: 920});
  await page.locator('#library-open').click();
  await cards.nth(1).waitFor();
  assert.equal(await cards.count(), 2);
  await page.locator('#library-close').click();
  await page.setViewportSize({width: 320, height: 640});
}

async function choose3D(page) {
  const dialog = page.locator('#media-dialog[open]');
  const confirm = dialog.locator('#media-confirm');
  const choose = (group, name) => dialog.locator('#media-' + group + ' label').filter({hasText: name}).click();
  await dialog.locator('#media-3d').waitFor();
  assert.ok(await dialog.locator('#media-back').isHidden());
  assert.ok(await confirm.isDisabled());
  await choose('texture', '4K');
  assert.ok(await confirm.isDisabled());
  for (const [geometry, base] of [['标准', 70], ['Ultra', 210]]) {
    await choose('geometry', geometry);
    for (const [texture, extra] of [['无贴图', 0], ['2K', 70], ['4K', 140], ['8K', 210]]) {
      await choose('texture', texture);
      const total = '¥' + ((base + extra) / 100).toFixed(2);
      assert.equal(await dialog.locator('#media-total').innerText(), total);
      assert.equal(await confirm.innerText(), '确认生成 · ' + total);
    }
  }
  await page.keyboard.press('Escape');
  await page.locator('#media-resume').click();
  assert.equal(await confirm.innerText(), '确认生成 · ¥4.20');
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  const submitted = page.waitForRequest(r => r.url().endsWith('/api/control'));
  await confirm.click();
  assert.equal((await submitted).postDataJSON().answer, 'Ultra · 8K 贴图');
}

async function chooseScale(page, label, price, seconds, model) {
  const panel = page.locator('#clarify.paid');
  await panel.waitFor();
  if (model) {
    const models = page.locator('#media-dialog[open] #media-models');
    await models.waitFor();
    assert.equal(await models.locator('button').count(), 2);
    assert.ok(await panel.locator('#media-confirm').isHidden());
    await models.locator('button').filter({hasText: model}).click();
    if (model === 'qwen-image-3.0-pro') {
      await panel.locator('#media-ratio').selectOption('9:16');
      await panel.locator('#media-enhance').selectOption('off');
      assert.match(await panel.locator('.clarify-list').innerText(), /1440 × 2560/);
    } else if (model === 'HappyWan') {
      await panel.locator('#media-audio').selectOption('off');
      await panel.locator('#media-ratio').selectOption('adaptive');
    } else if (seconds) {
      assert.ok(await panel.locator('#media-fixed').isVisible());
      assert.equal(await panel.locator('#media-seconds').getAttribute('min'), '3');
    }
  }
  const button = panel.locator('#media-confirm');
  assert.ok(await button.isDisabled());
  await panel.locator('.clarify-list button').filter({hasText: label}).click();
  if (seconds) {
    const time = panel.locator('#media-seconds');
    assert.equal(await time.inputValue(), '5');
    await time.fill('46');
    assert.ok(await button.isDisabled());
    await time.fill(seconds);
  }
  assert.equal(await button.innerText(), '确认生成 · ¥' + price);
  if (model === 'HappyWan') {
    await page.keyboard.press('Escape');
    await page.locator('#media-resume').click();
    assert.equal(await panel.locator('#media-audio').inputValue(), 'off');
    assert.equal(await button.innerText(), '确认生成 · ¥' + price);
  }
  assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth));
  await button.click();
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
    await checkWelcomeAndVoice(browser, lanUrl);
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 }, locale: 'zh-CN', reducedMotion: 'reduce' });
    const errors = [];
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https:|\/api\/openui-|\/openui[.-]/, route => {
      errors.push(route.request().url());
      return route.abort();
    });
    // A preference saved by the removed composer switch must not silently disable Exa.
    await page.addInitScript(() => localStorage.setItem('soyagent02.web', 'off'));
    await page.goto(url);
    await page.locator('#model-toggle:enabled').waitFor();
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
    assert.equal(await sidebar.locator('.brand .home-link').innerText(), 'Soybean agent');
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
      assert.ok(await toolbox.isVisible());
      const toggle = await tools.boundingBox(), panel = await toolbox.boundingBox();
      assert.equal(panel.x, toggle.x);
      assert.ok(panel.x + panel.width <= page.viewportSize().width);
      assert.ok(await toolbox.locator('.tools-head, .tools-scroll, li, code').evaluateAll(
        nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
      await page.mouse.up();
      assert.equal(await page.locator('.resizing-sidebar').count(), 0);
    }
    async function checkToolboxLayout() {
      const panel = await toolbox.boundingBox();
      const toggle = await tools.boundingBox();
      const { width, height } = page.viewportSize();
      assert.ok(panel.x >= 0 && panel.x + panel.width <= width && panel.y >= 0 && panel.y + panel.height < height);
      assert.ok(Math.abs(panel.x - toggle.x) < 1, '工具面板应与侧栏底部按钮左对齐');
      assert.ok(panel.y + panel.height <= toggle.y);
      assert.ok(await toolbox.locator('.tools-head, .tools-scroll').evaluateAll(
        nodes => nodes.every(el => el.scrollWidth <= el.clientWidth)),
        '工具面板内容不应横向溢出');
      const flyout = await detail.boundingBox();
      if (!flyout) return;
      assert.ok(flyout.x >= 0 && flyout.y >= 0 && flyout.x + flyout.width <= width);
      assert.ok(Math.abs(panel.y + panel.height - flyout.y - flyout.height) < 1);
      if (width > 630) {
        assert.ok(Math.abs(flyout.x - panel.x - panel.width) < 1, '详情紧邻一级菜单右侧');
        assert.ok(await toolbox.locator('.tools-menu').isVisible());
      } else {
        assert.ok(await toolbox.locator('.tools-menu').isHidden());
        assert.equal(flyout.x, panel.x);
        assert.ok(await page.locator('#tools-back').isVisible());
      }
      const wrapped = await detail.locator('li').evaluateAll(rows =>
        rows.filter(row => {
          const [label, code] = row.children;
          const left = label.getBoundingClientRect(), right = code.getBoundingClientRect();
          return left.right > right.left || left.bottom <= right.top ||
            [label, code].some(el => el.clientHeight > Math.ceil(parseFloat(getComputedStyle(el).lineHeight)) ||
              el.scrollWidth > el.clientWidth);
        }).map(row => row.textContent));
      assert.deepEqual(wrapped, [], '工具名称和英文标识应在同一行完整显示');
    }
    assert.equal(await page.locator('#tools-count').textContent(), '5 个工具 · 3 个 MCP');
    assert.equal(await tools.getAttribute('aria-label'), '工具与 MCP，5 个自定义工具，3 个 MCP 服务');
    assert.equal(await page.getByText('保存在服务端').count(), 0);
    assert.ok(await tools.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await tools.click();
    await mcp.getByText('待授权', {exact: true}).waitFor();
    for (const node of [tools, toolbox]) {
      assert.ok(await node.evaluate(el => {
        const style = getComputedStyle(el);
        return style.animationName === 'none' && style.transform === 'none' && !style.transitionProperty.includes('transform');
      }));
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await tools.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await mcp.locator('.tool-name').allTextContents(), ['Exa', '高德地图', 'Notion']);
    assert.deepEqual(await mcp.locator('.tool-count').allTextContents(), ['2', '5', '4']);
    assert.equal(await custom.locator('.tool-count').innerText(), '5');
    assert.equal(await custom.locator('.tool-status').innerText(), '可用');
    assert.equal(await operations.locator('.tool-count').count(), 0);
    assert.equal(await operations.locator('.tool-status').innerText(), '只读');
    await custom.click();
    assert.deepEqual(await detail.locator('li:visible code').allTextContents(),
      ['get_current_time', 'generate_image', 'generate_video', 'generate_3d', 'convert_live_photo']);
    assert.deepEqual(await detail.locator('li:visible span').allTextContents(),
      ['查询时间', '文生图', '文生视频', '文生3D', '实况照片转换']);
    await operations.click();
    assert.deepEqual(await detail.locator('li:visible code').allTextContents(),
      ['ls', 'read', 'find', 'grep', 'write', 'edit', 'bash']);
    assert.equal(await detail.getByText(/查询天气|计算/).count(), 0);
    assert.equal(await custom.getAttribute('aria-expanded'), 'false');
    assert.equal(await operations.getAttribute('aria-expanded'), 'true');
    assert.match(await detail.locator('.tool-hint').innerText(), /Full Access/);
    assert.deepEqual(await detail.locator('.restricted code').allTextContents(), ['write', 'edit', 'bash']);
    await mcp.getByText('高德地图').hover();
    await detail.getByText('maps_geo', {exact:true}).waitFor();
    await detail.hover();
    assert.equal(await detail.locator('#tools-title').innerText(), '高德地图');
    assert.equal(await detail.locator('li:visible').count(), 5);
    assert.ok(await detail.getByText('maps_weather', {exact: true}).isVisible());
    assert.equal(await detail.getByText('maps_geo', {exact:true}).count(), 1);
    await checkToolboxLayout();
    await mcp.getByText('Exa', {exact: true}).click();
    assert.equal(await detail.locator('li').count(), 2);
    await mcp.getByText('Notion', {exact: true}).click();
    assert.equal(await toolbox.locator('.tool-group[aria-expanded="true"]').count(), 1);
    assert.equal(await detail.locator('li').count(), 4);
    await checkToolboxLayout();
    assert.equal((await sidebar.boundingBox()).width, 272);
    await dragSidebar(-120, 224);
    await dragSidebar(280, 420);
    assert.equal(await detail.locator('li').count(), 4);
    await checkToolboxLayout();
    await grip.press('ArrowLeft');
    assert.equal((await sidebar.boundingBox()).width, 412);
    await page.setViewportSize({width: 800, height: 800});
    await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth === 350);
    await checkToolboxLayout();
    await page.setViewportSize({width: 1360, height: 920});
    await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth === 412);
    const refreshed = page.waitForResponse(response => response.url().endsWith('/api/mcp'));
    await page.locator('#tools-refresh').click();
    assert.equal((await refreshed).status(), 200);
    await page.locator('#tools-close').click();
    assert.equal(await tools.getAttribute('aria-expanded'), 'false');
    await toggleSidebar(false);
    assert.ok(await grip.isHidden());
    await toggleSidebar(true);
    assert.equal((await sidebar.boundingBox()).width, 412);
    await page.reload();
    await page.locator('#tools-toggle:enabled').waitFor();
    assert.equal((await sidebar.boundingBox()).width, 412);
    await grip.dblclick();
    assert.equal((await sidebar.boundingBox()).width, 272);
    assert.equal(await page.locator('#web-toggle, #form [data-icon="globe"]').count(), 0);
    await tools.click();
    const exa = mcp.locator('.tool-group').filter({hasText: 'Exa'});
    await exa.getByText('已配置', {exact:true}).waitFor();
    await exa.press('ArrowRight');
    assert.deepEqual(await detail.locator('li:visible code').allTextContents(), ['web_search_exa', 'web_fetch_exa']);
    await page.keyboard.press('ArrowLeft');
    assert.ok(await detail.isHidden());
    assert.ok(await exa.evaluate(el => document.activeElement === el));
    await exa.press('Enter');
    await page.keyboard.press('Escape');
    assert.ok(await detail.isHidden());
    assert.ok(await toolbox.isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await toolbox.isVisible(), false);
    async function runCommand(value) {
      await page.locator('#prompt').fill(value);
      await page.locator('#prompt').press('Enter');
    }
    await runCommand('/mode full');
    await runCommand('/tools');
    await toolbox.waitFor();
    assert.equal(await page.locator('#tools-mode').innerText(), 'Full Access');
    assert.equal(await page.locator('#tools-count').textContent(), '5 个工具 · 3 个 MCP');
    assert.equal(await operations.locator('.tool-status').innerText(), '完全访问');
    await operations.click();
    await checkToolboxLayout();
    assert.equal(await toolbox.locator('.restricted').count(), 0);
    await page.locator('#prompt').click();
    assert.equal(await toolbox.isVisible(), false);
    await runCommand('/mode qa');
    await page.setViewportSize({ width: 320, height: 568 });
    await toggleSidebar(true);
    await toggleSidebar(false);
    await toggleSidebar(true);
    await tools.click();
    await operations.click();
    await checkToolboxLayout();
    await page.locator('#tools-back').click();
    await custom.click();
    await page.keyboard.press('Escape');
    await mcp.getByText('高德地图').click();
    await checkToolboxLayout();
    await page.setViewportSize({ width: 660, height: 350 });
    await page.locator('#tools-back').waitFor({state: 'hidden'});
    await checkToolboxLayout();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.locator('#tools-back').waitFor();
    await checkToolboxLayout();
    await dragSidebar(-40, 232);
    await dragSidebar(80, 288);
    await grip.press('Enter');
    assert.equal((await sidebar.boundingBox()).width, 272);
    await page.keyboard.press('Escape');
    assert.ok(await detail.isHidden());
    assert.ok(await toolbox.isVisible());
    await page.keyboard.press('Escape');
    assert.ok(await tools.isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await tools.isVisible(), false);
    await page.setViewportSize({ width: 1360, height: 920 });
    const model = page.locator('#model'), effort = page.locator('#effort');
    const modelToggle = page.locator('#model-toggle'), menu = page.locator('#model-panel button');
    const names = ['Qwen4-35B-A3B', 'DeepSeek-V4.1-Flash'];
    assert.deepEqual(await menu.allTextContents(), names);
    assert.equal(await model.textContent(), names[0]);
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
    await checkEfforts(['Off', 'Low', 'High', 'XHigh']);
    await modelToggle.click();
    await menu.nth(1).click();
    assert.equal(await page.locator('#effort-value').textContent(), 'High');
    await checkEfforts(['Low', 'High', 'Max']);
    await page.reload();
    await page.locator('#model-toggle:enabled').waitFor();
    assert.equal(await model.textContent(), names[1]);
    assert.equal(await page.locator('#effort-value').textContent(), 'Max');
    await page.setViewportSize({ width: 375, height: 800 });
    await modelToggle.click();
    const box = await page.locator('#model-panel').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 375);
    assert.ok(await model.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    await menu.first().click();
    assert.equal(await page.locator('#effort-value').textContent(), 'XHigh');
    await page.setViewportSize({ width: 1140, height: 920 });
    await page.locator('#prompt').fill('/model DeepSeek-V4.1-Flash');
    await page.locator('#prompt').press('Enter');
    assert.equal(await model.textContent(), names[1]);
    assert.equal(await modelToggle.getAttribute('title'), '选择下条消息使用的模型 · ' + names[1]);

    const input = page.locator('#prompt');
    const completions = page.locator('#completions');
    const options = completions.getByRole('option');
    await input.fill('/');
    await completions.waitFor();
    assert.deepEqual(await options.locator('.completion-name').allTextContents(),
      ['/help', '/tools', '/mode', '/image', '/clear', '/quit']);
    assert.ok(await options.first().getByText('查看命令帮助').isVisible());
    assert.ok(await options.getByText('清空当前对话记录').isVisible());
    assert.ok(await options.getByText('关闭服务并退出所有页面').isVisible());
    await input.press('ArrowDown');
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/tools');
    assert.equal(await toolbox.isVisible(), false);
    await input.fill('/he');
    await input.press('Enter');
    assert.equal(await input.inputValue(), '/help');
    await input.press('Enter');
    await page.locator('#edit[open]').waitFor();
    assert.ok((await page.locator('#edit-text').innerText()).includes('@文件'));
    await page.keyboard.press('Escape');
    await input.fill('/m');
    await options.first().click();
    assert.equal(await input.inputValue(), '/mode ');
    assert.deepEqual(await options.locator('.completion-name').allTextContents(), ['qa', 'full']);
    await input.press('ArrowUp');
    await input.press('Enter');
    assert.equal(await input.inputValue(), '/mode full');
    await input.fill('/q');
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/quit');
    await input.fill('/effort');
    assert.equal(await completions.isVisible(), false);
    await input.fill('/model');
    assert.equal(await completions.isVisible(), false);
    await input.fill('/工具');
    assert.deepEqual(await options.locator('.completion-name').allTextContents(), ['/tools']);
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
    await input.press('Tab');
    await options.filter({hasText: '苗期.png'}).waitFor();
    assert.equal(await options.count(), 2);
    await options.filter({hasText: '苗期.png'}).click();
    assert.equal(await input.inputValue(), '/image 苗期.png ');
    await input.fill('/image @苗期.png');
    await options.first().waitFor();
    await input.press('Enter');
    assert.equal(await input.inputValue(), '/image 苗期.png ');
    await input.fill('@');
    await input.press('Escape');
    assert.equal(await completions.isVisible(), false);
    await input.fill('');
    const topics = page.locator('#starter-topics button');
    const panel = page.locator('#starter-panel');
    const questions = panel.locator('#starter-questions button');
    const welcomePrompt = '今天有什么可以帮您？';
    assert.equal(await input.getAttribute('placeholder'), welcomePrompt);
    const categories = ['遗传育种', '耕作栽培', '植物保护', '食品加工', '智慧农业'];
    const examples = [/亲本/, /播种|播大豆/, /蚜虫/, /豆腐/, /墒情传感器/];
    const breeding = topics.filter({hasText: '遗传育种'});
    assert.equal(await panel.locator('#starter-next, #starter-progress').count(), 0);
    async function checkTopics(buttons, narrow = false) {
      assert.deepEqual(await buttons.allTextContents(), categories);
      const layout = await buttons.evaluateAll(items => items.map(item => {
        const art = item.querySelector('svg');
        const box = item.getBoundingClientRect();
        return {
          row: item.offsetTop, color: getComputedStyle(item).color,
          fits: box.left >= 0 && box.right <= innerWidth && item.scrollWidth <= item.clientWidth &&
            box.height <= 44 && art.getBBox().width > 0 && art.clientWidth <= 24 &&
            getComputedStyle(item).flexDirection === 'row',
        };
      }));
      assert.ok(layout.every(item => item.fits), '每个入口应显示小图标和完整名称');
      assert.equal(new Set(layout.map(item => item.color)).size, 1);
      const rows = [...new Set(layout.map(item => item.row))];
      assert.deepEqual(rows.map(row => layout.filter(item => item.row === row).length), narrow ? [3, 2] : [5]);
    }
    async function checkSuggestions(list, expectedMedia) {
      const items = await list.locator('.starter-prompt').allTextContents();
      assert.equal(items.length, 5);
      assert.ok(items.every(Boolean));
      assert.ok(items.slice(0, 4).every(text => !/^(画一张|生成)/.test(text)));
      assert.deepEqual(await list.locator('.starter-media').allTextContents(), expectedMedia ? [expectedMedia] : []);
      if (expectedMedia) {
        assert.equal(await list.last().locator('.starter-media svg').count(), 1);
        assert.match(items[4], {'绘图': /^画一张/, '视频': /^生成一段.*视频/, '3D': /^生成.*3D/}[expectedMedia]);
      } else {
        assert.doesNotMatch(items[4], /^(画一张|生成)/);
      }
      return items;
    }
    const firstMedia = ['绘图', '视频', '绘图', '视频', '3D'];
    await checkTopics(topics);
    const composer = await page.locator('#form').boundingBox();
    const suggestions = new Set();
    for (const [i, label] of categories.entries()) {
      await topics.nth(i).click();
      assert.equal(await topics.nth(i).getAttribute('aria-expanded'), 'true');
      assert.equal(await panel.locator('#starter-title').innerText(), label);
      assert.deepEqual(await page.locator('#form').boundingBox(), composer);
      const items = await checkSuggestions(questions, firstMedia[i]);
      assert.match(items.join(' '), examples[i]);
      for (const item of items) suggestions.add(item);
      await panel.getByRole('button', {name: '关闭建议'}).click();
      assert.equal(await panel.isVisible(), false);
      assert.equal(await topics.nth(i).getAttribute('aria-expanded'), 'false');
    }
    assert.equal(suggestions.size, categories.length * 5);
    for (const [i, pattern] of examples.entries()) {
      for (const item of [questions.filter({hasText: pattern}).first(), questions.last()]) {
        await topics.nth(i).click();
        const text = await item.locator('.starter-prompt').innerText();
        await item.click();
        assert.equal(await input.inputValue(), text);
        assert.equal(await page.locator('#conversation .message').count(), 0);
      }
    }
    await breeding.click();
    await questions.filter({hasText: '近三年'}).click();
    const researchLookup = await input.inputValue();
    await page.context().setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    assert.equal(await input.inputValue(), researchLookup);
    const offline = new Set();
    for (const [i, topic] of (await topics.all()).entries()) {
      await topic.click();
      const items = await checkSuggestions(questions, firstMedia[i]);
      for (const question of items) {
        assert.doesNotMatch(question, /看看天气|查查|我们县/);
        offline.add(question);
      }
      await page.keyboard.press('Escape');
    }
    assert.equal(offline.size, categories.length * 5);
    await breeding.click();
    const saltScreening = questions.filter({hasText: '苗期和成株期'});
    const offlinePrompt = await saltScreening.innerText();
    await saltScreening.click();
    assert.equal(await input.inputValue(), offlinePrompt);
    await page.context().setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await breeding.click();
    await questions.filter({hasText: '近三年'}).click();
    assert.equal(await input.inputValue(), researchLookup);
    // With partial or no media tools every category still offers five usable prompts.
    for (const [tools, media] of [[[], null], [['generate_image'], '绘图']]) {
      const limited = await browser.newPage({locale: 'zh-CN', reducedMotion: 'reduce'});
      limited.setDefaultTimeout(7000);
      await limited.route('**/api/index', async route => {
        const response = await route.fetch();
        await route.fulfill({response, json: {...await response.json(), custom_tools: tools}});
      }, {times: 1});
      await limited.goto(url);
      await limited.locator('#model-toggle:enabled').waitFor();
      const samples = new Set();
      for (const i of categories.keys()) {
        await limited.locator('#starter-topics button').nth(i).click();
        const items = await checkSuggestions(limited.locator('#starter-questions button'), media);
        for (const item of items) samples.add(item);
        await limited.keyboard.press('Escape');
      }
      assert.equal(samples.size, categories.length * 5);
      await limited.close();
    }
    // Use the server's LAN credential and a fresh browser session, without overriding the catalog.
    const lan = await browser.newPage({viewport: {width: 375, height: 812}, locale: 'zh-CN', reducedMotion: 'reduce'});
    lan.setDefaultTimeout(7000);
    lan.on('pageerror', error => errors.push(error.message));
    await lan.goto(lanUrl);
    await lan.locator('#model-toggle:enabled').waitFor();
    await checkFonts(lan);
    await lan.getByRole('button', {name: '打开侧栏'}).click();
    await lan.locator('#tools-toggle').click();
    assert.equal(await lan.locator('#tools-local .tool-group').count(), 1);
    await lan.locator('#tools-local .tool-group').click();
    assert.deepEqual(await lan.locator('#tools-detail code').allTextContents(),
      ['get_current_time', 'generate_image', 'generate_video', 'generate_3d', 'convert_live_photo']);
    await lan.locator('#tools-back').click();
    await lan.locator('#tools-mcp .tool-group').filter({hasText: 'Notion'}).click();
    assert.deepEqual(await lan.locator('#tools-detail code').allTextContents(), ['notion-search', 'notion-fetch']);
    await lan.keyboard.press('Escape');
    await lan.keyboard.press('Escape');
    await lan.keyboard.press('Escape');
    const lanTopics = lan.locator('#starter-topics button');
    const lanQuestions = lan.locator('#starter-questions button');
    await checkTopics(lanTopics, true);
    for (const i of categories.keys()) {
      await lanTopics.nth(i).click();
      await checkSuggestions(lanQuestions, firstMedia[i]);
      await lan.keyboard.press('Escape');
    }
    for (const [pattern, tag, label] of [[/^画一张/, 'img', '下载图片'], [/^生成一段/, 'video', '下载视频']]) {
      if (tag === 'video') await lan.locator('#new-mobile').click();
      await lanTopics.filter({hasText: tag === 'img' ? '植物保护' : '食品加工'}).click();
      await lanQuestions.last().click();
      assert.match(await lan.locator('#prompt').inputValue(), pattern);
      await lan.locator('#send').click();
      if (tag === 'img') await chooseScale(lan, '2K', '0.50', null, 'qwen-image-3.0-pro');
      else await chooseScale(lan, '720P', '1.20', '2', 'HappyWan');
      const output = lan.locator('.generated-media ' + tag);
      await output.waitFor();
      assert.equal(await lan.locator('.generated-media figcaption span').innerText(),
        tag === 'img' ? 'qwen-image-3.0-pro' : 'HappyWan');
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
    await lanTopics.first().waitFor();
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
    await topics.first().press('Enter');
    await page.keyboard.press('Escape');
    assert.ok(await topics.first().evaluate(button => button === document.activeElement));
    await topics.first().click();
    await input.click();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await input.inputValue(), '');
    await page.setViewportSize({ width: 525, height: 760 });
    await checkTopics(topics, true);
    await page.setViewportSize({ width: 320, height: 568 });
    await input.fill('/');
    const popup = await completions.boundingBox();
    assert.ok(popup.x >= 0 && popup.y >= 0 && popup.x + popup.width <= 320 && popup.y + popup.height <= 568);
    await input.press('Escape');
    await input.fill('');
    await checkTopics(topics, true);
    for (const topic of await topics.all()) {
      await topic.click();
      const card = await panel.locator('.starter-card').boundingBox();
      assert.ok(card.x >= 0 && card.x + card.width <= 320 && card.y >= 0 && card.y + card.height <= 568);
      assert.ok(await questions.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth)));
      await page.keyboard.press('Escape');
    }
    await breeding.click();
    assert.ok(await questions.filter({hasText: '抗倒'}).isVisible());
    const suggestion = await questions.last().locator('.starter-prompt').innerText();
    await questions.last().click();
    assert.equal(await input.inputValue(), suggestion);
    assert.ok(await input.evaluate(field => field === document.activeElement));
    assert.equal(await panel.isVisible(), false);
    assert.equal(await page.locator('#conversation .message').count(), 0);
    await input.fill('我在黑龙江。');
    await topics.first().click();
    const fieldPrompt = await questions.first().innerText();
    await questions.first().click();
    assert.equal(await input.inputValue(), '我在黑龙江。\n' + fieldPrompt);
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
    const body = reply.locator(':scope > .markdown');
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
      assert.ok(right - left <= 702);
      if (page.viewportSize().width >= 1024) assert.equal(right - left, 702);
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
    await input.fill('请查询今天的天气，给我一些出行建议。');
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
    await submit('小店区');
    await body.getByText('留意路面。').waitFor();
    await collapsed('已查询天气 2 次');
    assert.equal(await input.getAttribute('placeholder'), '继续提问…');
    await input.fill('/');
    const choicesBox = await completions.boundingBox();
    assert.ok(choicesBox.y >= 0 && choicesBox.y + choicesBox.height <= (await page.locator('#form').boundingBox()).y);
    await input.press('Escape');
    await input.fill('');
    await page.reload();
    await collapsed('已查询天气 2 次');
    await summary.click();
    assert.deepEqual(await record.locator('dd').allTextContents(), [
      '你想查询哪个城市的天气？（告诉我城市名即可，例如“北京”“上海”）', '小店区',
    ]);
    assert.equal(await reply.locator('.activity-step').count(), 2);
    await reply.locator('.activity-step summary').first().click();
    await reply.locator('.activity-step[open] .tool-log').waitFor();
    for (const width of [1360, 1920, 1024, 761, 760, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await aligned();
      await summary.click();
      await collapsed('已查询天气 2 次');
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
    }), [702]);
    await sampling.dispose();
    await page.locator('#send:visible').waitFor();
    await collapsed('已读取文件');
    await summary.click();
    await aligned();
    assert.equal(await record.locator('dd').last().textContent(), 'ABC'.repeat(200));
    assert.equal(await reply.locator('.activity-note .markdown').innerText(), '我先核对数据。');
    assert.equal(await body.locator('li').innerText(), '手冲咖啡 · 86 · 120 · 94 · 300');
    assert.equal(await body.locator('a.citation').innerText(), 'example.org');
    assert.ok((await body.locator('pre code').innerText()).includes('|a|b|'));
    assert.equal(await page.locator('table, .table-wrap, .table-viewer').count(), 0);
    await page.reload();
    await collapsed('已读取文件');
    assert.equal(await page.locator('.assistant').count(), 3);
    assert.equal(await page.locator('table').count(), 0);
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
    await submit('太原');
    await pending.getByText('下午', { exact: true }).click();
    await page.locator('#send').click();
    await collapsed('已查询地址', 2);
    await summary.click();
    assert.deepEqual(await reply.locator('.activity-list > :not(.activity-pending)').evaluateAll(
      rows => rows.map(n => n.className)), ['activity-clarification', 'activity-step', 'activity-clarification']);
    assert.deepEqual(await record.locator('dd').allTextContents(), ['出发地点？', '太原', '选择出发时间。', '下午']);
    await page.locator('#new-mobile').click();
    await topics.first().waitFor();
    assert.equal(await panel.isVisible(), false);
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
    await topics.first().waitFor();
    assert.equal(await threads.count(), 2);
    assert.equal(await input.inputValue(), '大豆品种草稿');
    assert.equal(await draftImage.count(), 1);
    await previous.click();
    await body.waitFor();
    await page.reload();
    await body.waitFor();
    const selectedThread = page.locator('#history .thread.current .select');
    const oldTitle = await selectedThread.innerText();
    const clearRequest = page.waitForRequest(r => r.url().endsWith('/api/clear'));
    await submit('/clear');
    await topics.first().waitFor();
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
    const picture = page.locator('.generated-media:not(.generated-model) img');
    const player = page.locator('.generated-media video');
    await page.locator('#media-models button').filter({hasText: 'qwen-image-3.0-pro'}).click();
    await page.locator('.clarify-list button').filter({hasText: '2K'}).click();
    await page.locator('#media-back').click();
    await chooseScale(page, '4K', '0.60', null, 'Kling Image 4.0');
    await picture.waitFor();
    await picture.evaluate(img => img.decode());
    await picture.click();
    await page.locator('#image-viewer[open] img').evaluate(img => img.decode());
    await page.keyboard.press('Escape');
    await submit('生成一段大豆幼苗随风摇曳的 5 秒视频。');
    await chooseScale(page, '1080P', '7.50', '5', 'Kling 4.5 Preview');
    await player.waitFor();
    await player.evaluate(video => video.play());
    await page.waitForFunction(() => document.querySelector('.generated-media video').currentTime > 0.1);
    await player.evaluate(video => { video.pause(); video.currentTime = 1; });
    await page.waitForFunction(() => {
      const v = document.querySelector('.generated-media video');
      return v.videoWidth > 0 && !v.seeking && v.currentTime >= 1;
    });
    for (const prompt of ['生成一段视频', '生成 3D 模型']) {
      await submit(prompt);
      await page.locator('#media-dialog[open] #media-cancel').click();
      // The send button can already be visible behind an open confirmation dialog.
      await page.locator('#media-dialog').waitFor({state: 'hidden'});
      await page.locator('#generation-actions').waitFor({state: 'hidden'});
      await page.locator('#send:visible').waitFor();
    }
    assert.equal(await page.locator('.generated-media').count(), 2);
    await page.setViewportSize({width: 320, height: 640});
    await submit('生成 3D 豆荚');
    await page.locator('#clarify.paid').waitFor();
    await page.reload();
    await choose3D(page);
    await checkModelViewer(page);
    for (const [label, ext] of [['下载图片', '.png'], ['下载视频', '.mp4'], ['下载 3D 模型', '.glb']]) {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByText(label).click()]);
      assert.ok(download.suggestedFilename().endsWith(ext));
      assert.equal(await download.failure(), null);
    }
    await page.setViewportSize({width: 320, height: 640});
    await page.reload();
    await picture.evaluate(img => img.decode());
    await player.waitFor();
    await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
    assert.equal(await page.locator('.generated-media').count(), 3);
    await page.locator('.generated-model model-viewer').scrollIntoViewIfNeeded();
    await page.locator('.model-controls').waitFor();
    assert.ok(await page.locator('.generated-media').evaluateAll(cards =>
      cards.every(card => card.getBoundingClientRect().right <= innerWidth && card.scrollWidth <= card.clientWidth)));
    await checkLibrary(page);
    await page.route('**/model-viewer.min.js', route => route.abort(), {times: 1});
    await page.reload();
    await page.locator('.model-stage.unavailable').waitFor();
    await page.locator('.model-stage .image-thumb img').evaluate(img => img.decode());
    const [glb] = await Promise.all([page.waitForEvent('download'), page.getByText('下载 3D 模型').click()]);
    assert.equal(await glb.failure(), null);
    assert.ok(glb.suggestedFilename().endsWith('.glb'));
    await page.setViewportSize({width: 1360, height: 920});
    await checkCodeBlocks(page, false);
    await checkExit(browser, page, lanUrl, errors);
    assert.deepEqual(errors, []);
    console.log('Chrome checks passed for greetings, dictation, fonts, completions, starters, the toolbox, chat, code highlighting and copy, iPhone photos, media downloads, playback, 3D interaction and history.');
  } finally {
    await browser?.close();
    server.kill();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
