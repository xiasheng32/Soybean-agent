// Local GitHub Pages checks. No model service or API keys are used.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {createInterface} = require('node:readline');
const {join} = require('node:path');
const {chromium} = require('playwright-core');

const local = readFileSync(join(__dirname, '..', 'web.html'), 'utf8');
const [, version] = local.match(/<title>Soybean agent (v\d+\.\d+\.\d+)<\/title>/);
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
  assert.equal(await page.title(), 'Soybean agent ' + version);
  assert.ok((await find('meta[property="og:title"]').getAttribute('content')).includes(version));
  assert.equal(await find('.versions summary').textContent(), version);
  assert.equal(await find('.versions [aria-current="page"]').textContent(), version + ' 当前版本');
  const assets = await find('meta[property="og:image"], .shot img, video track, link[rel="stylesheet"], script[src]')
    .evaluateAll(nodes => nodes.map(el => new URL(el.content || el.src || el.href, document.baseURI).searchParams.get('v')));
  assert.ok(assets.every(value => value === version.slice(1)), '官网资源版本应与本地网页同步');
  assert.match(await find('#tools').textContent(), /实况照片.*静态主图/);
  assert.match(await find('#tools').textContent(), /\/quit.*只退出当前标签页/);
  assert.match(await find('#tools').textContent(), /复制按钮.*语法高亮/);
  assert.doesNotMatch(await find('body').textContent(), /终端|Ghostty|命令行/);
  assert.match(await find('.meadow img').evaluate(img => img.currentSrc), /meadow(-mobile)?\.webp$/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  assert.equal(await find('.version, a[href*="/releases/tag/"]').count(), 0);
  assert.doesNotMatch(await find('body').innerText(), /v\d+\.\d+\.\d+ 已发布/);
  await find('#sprout').click();
  await find('.hero .motion').click();
  await find('.hero .motion[aria-label="暂停动效"]').click();
  if (width < 861) {
    await find('.menu').click();
    assert.ok(await find('#links').isVisible());
  }
  await find('nav a[href="#preview"]').click();
  const topics = ['大豆选种', '播种出苗', '田间管理', '病虫防治', '科研前沿'];
  const choices = find('.choice');
  assert.deepEqual(await choices.allTextContents(), topics);
  for (const [i, title] of topics.entries()) {
    await choices.nth(i).click();
    assert.equal(await find('.choice[aria-pressed=true]').textContent(), title);
    assert.equal(await find('.count').textContent(), '0' + (i + 1) + ' / 05');
    await find('.shot img.active').evaluate(img => img.decode());
    await copy(find('.story .copy-prompt'), find('.story article:visible h3'));
  }
  await find('.shot').click();
  await page.keyboard.press('ArrowRight');
  assert.equal(await find('dialog[open] .caption').textContent(), topics[0]);
  await find('.zoom img').evaluate(img => img.decode());
  await page.keyboard.press('Escape');
  await find('.screen .prev').click();
  assert.equal(await find('.count').textContent(), '05 / 05');

  assert.match(await find('#video-prompt').innerText(), /有鸟鸣和树叶沙沙声/);
  assert.doesNotMatch(await find('#video-prompt').innerText(), /无/);
  for (const id of ['image-prompt', 'video-prompt']) {
    await copy(find('[data-copy="#' + id + '"]'), find('#' + id));
  }
  for (const link of await find('[download]').all()) {
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    assert.equal(await download.failure(), null);
  }
  const video = find('video');
  await find('.watch').click();
  await video.evaluate(v => { v.textTracks[0].mode = 'hidden'; });
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.15);
  await page.waitForFunction(() => document.querySelector('video').textTracks[0].cues?.length);
  assert.match(await video.evaluate(v => v.textTracks[0].cues[0].text), /鸟鸣和树叶沙沙声/);
  assert.ok(await video.evaluate(v => v.controls && !v.muted && v.volume > 0 &&
    v.webkitAudioDecodedByteCount > 0 && v.videoWidth === 1280 && Math.abs(v.duration - 5) < 0.1));
  await video.evaluate(v => v.pause());

  for (const item of await find('.details details').all()) {
    const open = await item.evaluate(node => node.open);
    await item.locator('summary').click();
    assert.equal(await item.evaluate(node => node.open), !open);
  }
  for (const block of await find('pre').all()) {
    await copy(block.locator('button'), block.locator('code'));
  }
  assert.match(await find('pre code').first().textContent(), /^git clone https:/);
  assert.equal(await find('pre code').last().textContent(), 'python bot02-web.py');
  await find('.versions summary').click();
  await find('.versions a[href="v0.1.0/"]').click();
  await page.waitForURL('**/v0.1.0/');
  assert.match(await page.title(), /v0\.1\.0/);
  for (const choice of await find('.choice').all()) {
    await choice.click();
    await find('.shot img.active').evaluate(img => img.decode());
  }
  await find('footer a[href="../"]').click();
  await page.waitForURL(url);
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
