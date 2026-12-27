// Local GitHub Pages checks. No model service or API keys are used.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {createInterface} = require('node:readline');
const {join} = require('node:path');
const {chromium} = require('playwright-core');

const local = readFileSync(join(__dirname, '..', 'web.html'), 'utf8');
assert.ok(local.includes('<title>Soybean agent</title>'));
const version = 'v' + local.match(/name="application-version" content="(\d+\.\d+\.\d+)"/)[1];
const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8');
assert.ok(readme.includes('/releases/tag/' + version + '">' + version + '</a>'));

async function check(browser, url, width, height) {
  const page = await browser.newPage({
    viewport: {width, height}, locale: 'zh-CN', reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400) errors.push(r.url()); });
  await page.goto(url);
  const find = selector => page.locator(selector);
  async function copy(button, source) {
    await button.click();
    await page.waitForFunction(expected => navigator.clipboard.readText().then(text => text === expected),
      await source.textContent());
  }
  assert.equal(await page.title(), 'Soybean agent');
  assert.equal(await find('meta[property="og:title"]').getAttribute('content'), 'Soybean agent');
  assert.equal(await find('.versions summary').textContent(), version);
  assert.equal(await find('.versions [aria-current="page"]').textContent(), version + ' 当前版本');
  const assets = await find('meta[property="og:image"], .shot img, video track, link[rel="stylesheet"], script[src]')
    .evaluateAll(nodes => nodes.map(el => new URL(el.content || el.src || el.href, document.baseURI).searchParams.get('v')));
  assert.ok(assets.every(value => value === version.slice(1)), '官网资源版本应与本地网页同步');
  assert.match(await find('#tools').textContent(), /实况照片.*静态主图/);
  assert.match(await find('#tools').textContent(), /\/quit.*只退出当前标签页/);
  assert.match(await find('#tools').textContent(), /复制按钮.*语法高亮/);
  const links = await find('a[href*="/releases/tag/"]').evaluateAll(nodes => nodes.map(a => a.href));
  assert.ok(links.length && links.every(url => url.endsWith('/' + version)));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  assert.equal(await find('.meadow, .shot, [src*="seedling."], [src*="pods."]').count(), 0);
  await find('.downloads summary').click();
  assert.ok(await find('.downloads a[href$=".zip"]').isVisible());
  await page.keyboard.press('Escape');
  assert.ok(await find('.downloads .popover').isHidden());
  if (width <= 860) {
    await find('.menu').click();
    assert.ok(await find('#links').isVisible());
  }
  await find('nav a[href="#preview"]').click();
  const topics = ['看图提问', '语音输入', '数据分析', '3D 创作', '资料空间'];
  const choices = find('.choice');
  assert.deepEqual(await choices.allTextContents(), topics);
  for (const [i, title] of topics.entries()) {
    await choices.nth(i).click();
    assert.equal(await find('.choice[aria-pressed=true]').textContent(), title);
    assert.equal(await find('.caption').textContent(), title);
    assert.equal(await find('.app').getAttribute('data-scene'), String(i));
    assert.equal(await find('.count').textContent(), '0' + (i + 1) + ' / 05');
    assert.ok(await find('.app').evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      el.scrollHeight <= el.clientHeight + 1), title + ' 内容应完整显示');
    const article = find('.story article').nth(i);
    if (i < 4) await copy(article.locator('.copy-prompt'), article.locator('h3'));
    if (width > 960) {
      await article.evaluate(el => el.scrollIntoView({block:'center'}));
      await page.waitForFunction(i => document.querySelector('.app').dataset.scene === String(i), i);
      const frame = await find('.device').boundingBox();
      const text = await article.boundingBox();
      assert.ok(frame.x >= text.x + text.width - 1 && frame.y >= 60, title + ' 演示窗口不遮挡左侧内容');
    }
  }
  await find('.expand').click();
  await find('dialog[open] .next').click();
  assert.equal(await find('dialog .caption').textContent(), topics[0]);
  await page.keyboard.press('ArrowRight');
  assert.equal(await find('dialog .caption').textContent(), topics[1]);
  await page.keyboard.press('Escape');
  await find('.stage .prev').click();
  assert.equal(await find('.count').textContent(), '01 / 05');
  await find('.replay').click();
  await page.waitForFunction(() => document.querySelector('.app').classList.contains('typing') &&
    document.querySelector('.question').textContent.length >= 3);
  await find('.playback').click();
  const frozen = await find('.progress').getAttribute('style');
  await page.waitForTimeout(150);
  assert.equal(await find('.progress').getAttribute('style'), frozen);
  await find('.playback').click();
  await page.waitForFunction(() => document.querySelector('.answer strong').textContent.length > 4);
  await find('.playback').click();
  await find('#media').evaluate(el => el.scrollIntoView());
  const model = find('model-viewer');
  await page.waitForFunction(() => document.querySelector('model-viewer')?.loaded);
  assert.ok(await model.evaluate(m => m.getDimensions().y > 0));
  const theta = await model.evaluate(m => m.getCameraOrbit().theta);
  const box = await model.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .77, box.y + box.height / 2, {steps:8});
  await page.mouse.up();
  await page.waitForFunction(t => Math.abs(document.querySelector('model-viewer').getCameraOrbit().theta - t) > .1, theta);
  await find('.reset').click();
  await page.waitForFunction(t => Math.abs(document.querySelector('model-viewer').getCameraOrbit().theta - t) < .02, theta);
  for (const [i, id] of ['model-prompt', 'image-prompt', 'video-prompt'].entries()) {
    await find('.formats button').nth(i).click();
    await copy(find('.gallery-info article:visible .copy-prompt'), find('#' + id));
    assert.ok(await find('.work').nth(i).isVisible());
    const [download] = await Promise.all([page.waitForEvent('download'), find('.gallery-info article:visible a[download]').click()]);
    assert.equal(await download.failure(), null);
  }
  const video = find('.work video');
  await video.evaluate(v => v.play());
  await page.waitForFunction(() => document.querySelector('.work video').currentTime > .15);
  assert.ok(await video.evaluate(v => v.controls && v.videoWidth === 1280 && Math.abs(v.duration - 8) < .1));
  await find('.formats button').first().click();
  assert.ok(await video.evaluate(v => v.paused));
  for (const item of await find('.details details').all()) {
    const open = await item.evaluate(node => node.open);
    await item.locator('summary').click();
    assert.equal(await item.evaluate(node => node.open), !open);
  }
  for (const block of await find('pre').all()) await copy(block.locator('button'), block.locator('code'));
  assert.match(await find('pre code').first().textContent(), /^git clone https:/);
  assert.equal(await find('pre code').last().textContent(), 'python bot02-web.py');
  for (const pageVersion of ['v0.2.2', 'v0.1.0']) {
    await find('.versions summary').click();
    await find('.versions a[href="' + pageVersion + '/"]').click();
    await page.waitForURL('**/' + pageVersion + '/');
    assert.ok((await page.title()).includes(pageVersion));
    for (const choice of await find('.choice').all()) {
      await choice.click();
      await find('.shot img.active').evaluate(img => img.decode());
    }
    if (pageVersion === 'v0.2.2') await find('.versions summary').click();
    await find('footer a[href="../"]').click();
    await page.waitForURL(url);
  }
  assert.deepEqual(errors, []);
  await page.close();
}
async function run() {
  const server = spawn(process.env.PYTHON || 'python', ['-u', '-m', 'http.server', '0',
    '--bind', '127.0.0.1', '--directory', join(__dirname, '..', 'docs')],
    {stdio: ['ignore', 'pipe', 'ignore']});
  let browser;
  try {
    const output = createInterface({input: server.stdout});
    const {value} = await output[Symbol.asyncIterator]().next();
    const port = value.match(/port (\d+)/)[1];
    browser = await chromium.launch(process.env.CHROME_PATH ?
      {executablePath: process.env.CHROME_PATH} : {channel: 'chrome'});
    for (const [width, height] of [[1440, 900], [390, 844], [320, 568]]) {
      await check(browser, 'http://127.0.0.1:' + port + '/', width, height);
      console.log('Website checks passed at ' + width + 'px');
    }
  } finally {
    await browser?.close();
    server.kill();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
