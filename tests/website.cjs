// Local GitHub Pages checks. No model service or API keys are used.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {createInterface} = require('node:readline');
const {join} = require('node:path');
const {chromium} = require('playwright-core');

const local = readFileSync(join(__dirname, '..', 'web.html'), 'utf8');
assert.ok(local.includes('<title>SoyBuddy</title>'));
const version = 'v' + local.match(/name="application-version" content="(\d+\.\d+\.\d+)"/)[1];
const license = readFileSync(join(__dirname, '..', 'LICENSE'), 'utf8');
assert.equal(readFileSync(join(__dirname, '..', 'docs/LICENSE.txt'), 'utf8'), license);
assert.ok(license.startsWith('MIT License'));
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
      typeof source === 'string' ? source : await source.textContent());
  }
  assert.equal(await page.title(), 'SoyBuddy');
  assert.equal(await find('meta[property="og:title"]').getAttribute('content'), 'SoyBuddy');
  assert.equal(await find('h1').innerText(), 'SoyBuddy');
  const root = await find('link[rel="canonical"]').getAttribute('href');
  async function checkShareImage() {
    const image = await find('meta[property="og:image"]').getAttribute('content');
    assert.ok(image.startsWith(root));
    const response = await page.request.get(new URL(image.slice(root.length), url).href);
    assert.ok(response.ok(), '官网分享图片应存在');
    assert.match(response.headers()['content-type'], /^image\//);
  }
  await checkShareImage();
  assert.equal(await find('.versions summary').textContent(), version);
  assert.equal(await find('.versions [aria-current="page"]').textContent(), version + ' 当前版本');
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).accentColor);
  assert.notEqual(accent, 'auto');
  assert.equal(await find('.launch').evaluate(el => getComputedStyle(el).backgroundColor), accent);
  assert.equal(await find('.specs, .approval').count(), 0);
  assert.match(await find('#tools').textContent(), /排队.*插队/);
  const assets = await find('meta[property="og:image"], #preview img, video track, link[rel="stylesheet"], script[src]')
    .evaluateAll(nodes => nodes.map(el => new URL(el.content || el.src || el.href, document.baseURI).searchParams.get('v')));
  assert.ok(assets.every(value => value === version.slice(1)), '官网资源版本应与本地网页同步');
  assert.match(await find('#tools').textContent(), /实况照片.*静态主图/);
  assert.match(await find('#tools').textContent(), /\/quit.*只退出当前标签页/);
  assert.match(await find('#tools').textContent(), /复制按钮.*语法高亮/);
  const repo = find('a[href^="https://github.com/"]');
  assert.equal(await repo.count(), 1);
  assert.equal(await repo.getAttribute('href'), 'https://github.com/xiasheng32/Soybean-agent');
  assert.ok(await repo.isVisible());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  assert.equal(await find('.meadow, .shot, [src*="orbit."], [src*="sprout."], [poster*="sprout."]').count(), 0);
  await find('.downloads summary').click();
  assert.ok(await find('.downloads a[href*="codeload.github.com/"]').isVisible());
  await page.keyboard.press('Escape');
  assert.ok(await find('.downloads .popover').isHidden());
  if (width <= 860) {
    await find('.menu').click();
    assert.ok(await find('#links').isVisible());
  }
  await find('nav a[href="#preview"]').click();
  assert.equal(await find('#preview .scene').count(), 3);
  assert.equal(await find('#preview .desk img, #preview .handset img').count(), 2);
  assert.equal(await find('.license').getAttribute('href'), 'LICENSE.txt');
  assert.equal(await find('.release').innerText(), version);
  assert.ok(await find('#preview .desk').isVisible());
  for (const img of await find('#preview img').all()) {
    await img.scrollIntoViewIfNeeded();
    await img.evaluate(img => img.decode());
  }
  for (const item of await find('[data-prompt]').all()) await copy(item, await item.getAttribute('data-prompt'));
  const video = find('#movie video');
  await video.scrollIntoViewIfNeeded();
  assert.equal(await video.evaluate(v => v.paused), true);
  await video.evaluate(v => v.play());
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0);
  assert.ok(await video.evaluate(v => v.videoWidth > 0 && v.duration >= 5 && v.duration < 6));
  await video.evaluate(v => v.pause());
  const sort = find('#trial thead button').last();
  for (const expected of ['丙组', '甲组', '甲组']) {
    await sort.click();
    assert.equal(await find('#trial tbody th').first().textContent(), expected);
  }
  assert.equal(await find('#trial [aria-sort]').count(), 0);
  await find('#copy-table').click();
  await page.waitForFunction(() => navigator.clipboard.readText().then(text => text.includes('甲组\t185\t208\t+23')));
  assert.deepEqual(await find('.connections h3').evaluateAll(nodes => nodes.map(n => n.firstChild.textContent.trim())),
    ['MCP','Skills','Tools']);
  if (width <= 860) await find('.menu').click();
  await find('nav a[href="#architecture"]').click();
  assert.ok(await find('#architecture').evaluate(el => el.open));
  assert.match(await find('#architecture').textContent(), /OpenAI Agents SDK/);
  const buttons = find('.chapters button');
  assert.equal(await buttons.count(), 5);
  for (let i = 0; i < 5; i++) {
    await buttons.nth(i).click();
    await page.waitForFunction(i => document.querySelectorAll('.chapters button')[i].getAttribute('aria-pressed') === 'true', i);
    assert.equal(await find('.source-panels figure:visible').count(), 1);
    const panel = find('.source-panels figure').nth(i);
    const label = await panel.locator('figcaption').textContent();
    const [, file, start, end] = label.match(/^(.+) · L(\d+)–(\d+)$/);
    const lines = readFileSync(join(__dirname, '..', file), 'utf8').split('\n').slice(start-1, Number(end));
    const indent = Math.min(...lines.map(line => line.search(/\S/)));
    assert.equal(await panel.locator('code').textContent(), lines.map(line => line.slice(indent)).join('\n'));
  }
  for (const item of await find('.details details').all()) {
    const open = await item.evaluate(node => node.open);
    await item.locator('summary').click();
    assert.equal(await item.evaluate(node => node.open), !open);
  }
  for (const block of await find('.guide pre').all()) await copy(block.locator('button'), block.locator('code'));
  assert.match(await find('.guide pre code').first().textContent(), /^git clone --branch v0\.4\.0 https:/);
  assert.equal(await find('.guide pre code').last().textContent(), 'python bot02-web.py');
  for (const pageVersion of ['v0.2.2', 'v0.1.0']) {
    await find('.versions summary').click();
    await find('.versions a[href="' + pageVersion + '/"]').click();
    await page.waitForURL('**/' + pageVersion + '/');
    assert.ok((await page.title()).startsWith('SoyBuddy ' + pageVersion));
    await checkShareImage();
    assert.equal(await find('a[href^="https://github.com/"]').count(), 1);
    assert.equal(await find('.shot, .viewer, [src*="shots/"], [href*="shots/"]').count(), 0);
    if (pageVersion === 'v0.2.2') {
      const choices = await find('.choice').all();
      assert.equal(choices.length, 5);
      for (const [index, choice] of choices.entries()) {
        await choice.click();
        assert.equal(await choice.getAttribute('aria-pressed'), 'true');
        assert.equal(await find('.story article:visible').count(), 1);
        assert.ok(await find('.story article').nth(index).isVisible());
      }
      await copy(find('.story .copy-prompt'), find('.story article:visible h3'));
      await find('.versions summary').click();
    } else {
      assert.equal(await find('.features article:visible').count(), 3);
    }
    await find('footer a[href="../"]').click();
    await page.waitForURL(url);
  }
  assert.deepEqual(errors, []);
  await page.close();
}
async function checkMotion(browser, url) {
  const page = await browser.newPage({viewport:{width:1440,height:900}, reducedMotion:'no-preference'});
  await page.goto(url);
  await page.locator('.moving .destination').waitFor({state:'attached'});
  const rect = () => page.locator('.desk').boundingBox();
  const start = await rect();
  await page.locator('.sentence a').first().click();
  await page.waitForFunction(() => {
    const desk = document.querySelector('.desk').getBoundingClientRect();
    const target = document.querySelector('.destination').getBoundingClientRect();
    return Math.abs(desk.left-target.left) < 1 && Math.abs(desk.top-target.top) < 1;
  }, null, {timeout:5000});
  const end = await rect();
  assert.ok(end.x > start.x && end.width < start.width);
  await page.evaluate(() => document.querySelector('#movie').scrollIntoView({behavior:'instant',block:'center'}));
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0, null, {timeout:5000});
  await page.evaluate(() => scrollTo({top:0,behavior:'instant'}));
  await page.waitForFunction(() => document.querySelector('video').paused);
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(() => !document.querySelector('#preview').classList.contains('moving'));
  assert.equal(await page.locator('.desk').evaluate(el => el.style.transform), '');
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
    await checkMotion(browser, 'http://127.0.0.1:' + port + '/');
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
