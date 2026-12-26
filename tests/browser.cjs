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
    ['.welcome h1', '今天想聊点什么', 'Noto Sans SC'],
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
    const custom = toolbox.locator('#tools-local details').filter({ hasText: '自定义工具' });
    const operations = toolbox.locator('#tools-local details').filter({ hasText: '本地操作' });
    const mcp = page.locator('#tools-mcp');
    async function checkToolboxLayout() {
      const panel = await toolbox.boundingBox();
      const toggle = await tools.boundingBox();
      const { width, height } = page.viewportSize();
      assert.ok(panel.x >= 0 && panel.x + panel.width <= width && panel.y >= 0 && panel.y + panel.height < height);
      assert.ok(Math.abs(panel.x - toggle.x) < 1 && Math.abs(panel.width - toggle.width) < 1,
        '工具面板应与侧栏底部按钮左右对齐');
      assert.ok(panel.y + panel.height <= toggle.y);
      assert.ok(await toolbox.locator('.tools-head, .tools-scroll').evaluateAll(
        nodes => nodes.every(el => el.scrollWidth <= el.clientWidth)),
        '工具面板内容不应横向溢出');
      const wrapped = await toolbox.locator('.tool-group[open] li').evaluateAll(rows =>
        rows.filter(row => {
          const [label, code] = row.children;
          const left = label.getBoundingClientRect(), right = code.getBoundingClientRect();
          return left.right > right.left || left.bottom <= right.top ||
            [label, code].some(el => el.clientHeight > Math.ceil(parseFloat(getComputedStyle(el).lineHeight)) ||
              el.scrollWidth > el.clientWidth);
        }).map(row => row.textContent));
      assert.deepEqual(wrapped, [], '工具名称和英文标识应在同一行完整显示');
    }
    assert.equal(await page.locator('#tools-count').textContent(), '4 个工具 · 3 个 MCP');
    assert.equal(await tools.getAttribute('aria-label'), '工具与 MCP，4 个自定义工具，3 个 MCP 服务');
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
    assert.equal(await custom.locator('.tool-count').innerText(), '4');
    assert.equal(await custom.locator('.tool-status').innerText(), '可用');
    assert.equal(await operations.locator('.tool-count').count(), 0);
    assert.equal(await operations.locator('.tool-status').innerText(), '只读');
    await custom.locator('summary').click();
    assert.deepEqual(await custom.locator('li:visible code').allTextContents(),
      ['get_current_time', 'generate_image', 'generate_video', 'convert_live_photo']);
    assert.deepEqual(await custom.locator('li:visible span').allTextContents(),
      ['查询时间', '文生图', '文生视频', '实况照片转换']);
    await operations.locator('summary').click();
    assert.deepEqual(await operations.locator('li:visible code').allTextContents(),
      ['ls', 'read', 'find', 'grep', 'write', 'edit', 'bash']);
    assert.equal(await toolbox.locator('#tools-local').getByText(/查询天气|计算/).count(), 0);
    assert.deepEqual(await operations.locator('.restricted code').allTextContents(), ['write', 'edit', 'bash']);
    await mcp.getByText('高德地图').click();
    await mcp.getByText('maps_geo', {exact:true}).waitFor();
    assert.equal(await mcp.locator('li:visible').count(), 5);
    assert.ok(await mcp.getByText('maps_weather', {exact: true}).isVisible());
    assert.equal(await mcp.getByText('maps_geo', {exact:true}).count(), 1);
    await mcp.getByText('Exa', {exact: true}).click();
    await mcp.getByText('Notion', {exact: true}).click();
    assert.equal(await toolbox.locator('.tool-group[open] li').count(), 22);
    await checkToolboxLayout();
    const refreshed = page.waitForResponse(response => response.url().endsWith('/api/mcp'));
    await page.locator('#tools-refresh').click();
    assert.equal((await refreshed).status(), 200);
    await page.locator('#tools-close').click();
    assert.equal(await tools.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#web-toggle, #form [data-icon="globe"]').count(), 0);
    await tools.click();
    const exa = mcp.locator('details').filter({hasText: 'Exa'});
    await exa.getByText('已配置', {exact:true}).waitFor();
    await exa.locator('summary').click();
    assert.deepEqual(await exa.locator('li:visible code').allTextContents(), ['web_search_exa', 'web_fetch_exa']);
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
    assert.equal(await page.locator('#tools-count').textContent(), '4 个工具 · 3 个 MCP');
    assert.equal(await operations.locator('.tool-status').innerText(), '完全访问');
    await checkToolboxLayout();
    assert.equal(await toolbox.locator('.restricted').count(), 0);
    await page.locator('#prompt').click();
    assert.equal(await toolbox.isVisible(), false);
    await runCommand('/mode qa');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.locator('#expand').click();
    await tools.click();
    await operations.locator('summary').click();
    await custom.locator('summary').click();
    await mcp.getByText('高德地图').click();
    await checkToolboxLayout();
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
    const categories = ['栽培', '育种', '植保'];
    const examples = [/补种/, /多收多少斤/, /蚜虫/];
    const breeding = topics.filter({hasText: '育种'});
    async function checkTopics(buttons) {
      assert.deepEqual(await buttons.allTextContents(), categories);
      assert.ok(await buttons.evaluateAll(items => items.every(item =>
        item.offsetTop === items[0].offsetTop && item.getBoundingClientRect().right <= innerWidth
      )), '三类建议应在一行内显示');
    }
    function checkSuggestions(index, items, media = true) {
      assert.equal(items.length, 5);
      assert.equal(items.filter(text => /^画一张/.test(text)).length, media ? 1 : 0);
      assert.equal(items.filter(text => /^生成一段.*视频/.test(text)).length, media ? 1 : 0);
      assert.ok(items.slice(0, 3).every(text => !/画一张|生成一段/.test(text)));
      const expected = [
        [/播大豆/, /补种/, /浇水/, media ? /数豆苗/ : /几斤/, media ? /尺子/ : /松土/],
        [/种子袋/, /抗倒/, /多收多少斤/, media ? /排垄/ : /比产量/, media ? /试芽/ : /发芽率/],
        [/发黄.*拍/, /蚜虫/, /除草/, media ? /查虫路线/ : /卷叶/, /豆荚/],
      ];
      expected[index].forEach((pattern, i) => assert.match(items[i], pattern));
    }
    await checkTopics(topics);
    const composer = await page.locator('#form').boundingBox();
    const suggestions = new Set();
    for (const [i, label] of categories.entries()) {
      await topics.nth(i).click();
      assert.equal(await topics.nth(i).getAttribute('aria-expanded'), 'true');
      assert.equal(await panel.locator('#starter-title').innerText(), label);
      assert.deepEqual(await page.locator('#form').boundingBox(), composer);
      const items = await questions.allTextContents();
      checkSuggestions(i, items);
      for (const question of items) suggestions.add(question);
      await panel.getByRole('button', {name: '关闭建议'}).click();
      assert.equal(await panel.isVisible(), false);
      assert.equal(await topics.nth(i).getAttribute('aria-expanded'), 'false');
    }
    assert.equal(suggestions.size, categories.length * 5);
    for (const [i, pattern] of examples.entries()) {
      await topics.nth(i).click();
      const example = questions.filter({hasText: pattern}).first();
      const text = await example.innerText();
      await example.click();
      assert.equal(await input.inputValue(), text);
      assert.equal(await page.locator('#conversation .message').count(), 0);
    }
    for (const topic of await topics.all()) {
      for (const pattern of [/^画一张/, /^生成一段.*视频/]) {
        await topic.click();
        const item = questions.filter({hasText: pattern});
        assert.equal(await item.locator('svg').count(), 1);
        const prompt = await item.innerText();
        await item.click();
        assert.equal(await input.inputValue(), prompt);
        assert.equal(await page.locator('#conversation .message').count(), 0);
      }
    }
    await breeding.click();
    await questions.filter({hasText: '我们县'}).click();
    const seedLookup = await input.inputValue();
    await page.context().setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    assert.equal(await input.inputValue(), seedLookup);
    const offline = new Set();
    for (const [i, topic] of (await topics.all()).entries()) {
      await topic.click();
      const items = await questions.allTextContents();
      checkSuggestions(i, items);
      for (const question of items) {
        assert.doesNotMatch(question, /看看天气|查查|我们县/);
        offline.add(question);
      }
      await page.keyboard.press('Escape');
    }
    assert.equal(offline.size, categories.length * 5);
    await breeding.click();
    const maturity = questions.filter({hasText: '霜前熟'});
    const offlinePrompt = await maturity.innerText();
    await maturity.click();
    assert.equal(await input.inputValue(), offlinePrompt);
    await page.context().setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await breeding.click();
    await questions.filter({hasText: '我们县'}).click();
    assert.equal(await input.inputValue(), seedLookup);
    // Clients without generation tools still get five questions per topic.
    const limited = await browser.newPage({locale: 'zh-CN', reducedMotion: 'reduce'});
    limited.setDefaultTimeout(7000);
    await limited.route('**/api/index', async route => {
      const response = await route.fetch();
      await route.fulfill({response, json: { ...await response.json(), custom_tools: ['get_current_time'] }});
    });
    await limited.goto(url);
    await limited.locator('#model-toggle:enabled').waitFor();
    for (const i of categories.keys()) {
      await limited.locator('#starter-topics button').nth(i).click();
      checkSuggestions(i, await limited.locator('#starter-questions button').allTextContents(), false);
      await limited.keyboard.press('Escape');
    }
    await limited.close();
    // Use the server's LAN credential and a fresh browser session, without overriding the catalog.
    const lan = await browser.newPage({viewport: {width: 375, height: 812}, locale: 'zh-CN', reducedMotion: 'reduce'});
    lan.setDefaultTimeout(7000);
    lan.on('pageerror', error => errors.push(error.message));
    await lan.goto(lanUrl);
    await lan.locator('#model-toggle:enabled').waitFor();
    await checkFonts(lan);
    await lan.locator('#expand').click();
    await lan.locator('#tools-toggle').click();
    assert.equal(await lan.locator('#tools-local details').count(), 1);
    await lan.locator('#tools-local summary').click();
    assert.deepEqual(await lan.locator('#tools-local code').allTextContents(),
      ['get_current_time', 'generate_image', 'generate_video', 'convert_live_photo']);
    const notion = lan.locator('#tools-mcp details').filter({hasText: 'Notion'});
    await notion.locator('summary').click();
    assert.deepEqual(await notion.locator('code').allTextContents(), ['notion-search', 'notion-fetch']);
    await lan.keyboard.press('Escape');
    await lan.keyboard.press('Escape');
    const lanTopics = lan.locator('#starter-topics button');
    const lanQuestions = lan.locator('#starter-questions button');
    await checkTopics(lanTopics);
    for (const i of categories.keys()) {
      await lanTopics.nth(i).click();
      checkSuggestions(i, await lanQuestions.allTextContents());
      await lan.keyboard.press('Escape');
    }
    for (const [pattern, tag, label] of [[/^画一张/, 'img', '下载图片'], [/^生成一段/, 'video', '下载视频']]) {
      if (tag === 'video') await lan.locator('#new-mobile').click();
      await lanTopics.filter({hasText: '植保'}).click();
      await lanQuestions.filter({hasText: pattern}).click();
      assert.match(await lan.locator('#prompt').inputValue(), pattern);
      await lan.locator('#send').click();
      const output = lan.locator('.generated-media ' + tag);
      await output.waitFor();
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
    await page.setViewportSize({ width: 320, height: 568 });
    await input.fill('/');
    const popup = await completions.boundingBox();
    assert.ok(popup.x >= 0 && popup.y >= 0 && popup.x + popup.width <= 320 && popup.y + popup.height <= 568);
    await input.press('Escape');
    await input.fill('');
    await checkTopics(topics);
    for (const topic of await topics.all()) {
      await topic.click();
      const card = await panel.locator('.starter-card').boundingBox();
      assert.ok(card.x >= 0 && card.x + card.width <= 320 && card.y >= 0 && card.y + card.height <= 568);
      assert.ok(await questions.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth)));
      await page.keyboard.press('Escape');
    }
    await breeding.click();
    assert.ok(await questions.filter({hasText: '抗倒'}).isVisible());
    const suggestion = await questions.last().innerText();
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
    await page.locator('#collapse').click();
    await aligned();
    await page.locator('#expand').click();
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
    await page.locator('#collapse').click();
    await aligned();
    await page.locator('#expand').click();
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
    const picture = page.locator('.generated-media img');
    const player = page.locator('.generated-media video');
    await picture.waitFor();
    await picture.evaluate(img => img.decode());
    await picture.click();
    await page.locator('#image-viewer[open] img').evaluate(img => img.decode());
    await page.keyboard.press('Escape');
    await submit('生成一段大豆幼苗随风摇曳的 2 秒视频。');
    await player.waitFor();
    await player.evaluate(video => video.play());
    await page.waitForFunction(() => document.querySelector('.generated-media video').currentTime > 0.1);
    await player.evaluate(video => { video.pause(); video.currentTime = 1; });
    await page.waitForFunction(() => {
      const v = document.querySelector('.generated-media video');
      return v.videoWidth > 0 && !v.seeking && v.currentTime >= 1;
    });
    for (const [label, ext] of [['下载图片', '.png'], ['下载视频', '.mp4']]) {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByText(label).click()]);
      assert.ok(download.suggestedFilename().endsWith(ext));
      assert.equal(await download.failure(), null);
    }
    await page.setViewportSize({width: 320, height: 640});
    await page.reload();
    await picture.evaluate(img => img.decode());
    await player.waitFor();
    await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
    assert.equal(await page.locator('.generated-media').count(), 2);
    assert.ok(await page.locator('.generated-media').evaluateAll(cards =>
      cards.every(card => card.getBoundingClientRect().right <= innerWidth && card.scrollWidth <= card.clientWidth)));
    await page.setViewportSize({width: 1360, height: 920});
    await checkCodeBlocks(page, false);
    await checkExit(browser, page, lanUrl, errors);
    assert.deepEqual(errors, []);
    console.log('Chrome checks passed for fonts, completions, starters, the toolbox, chat, code highlighting and copy, iPhone photos, media downloads, playback and history.');
  } finally {
    await browser?.close();
    server.kill();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
