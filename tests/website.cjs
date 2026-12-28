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

async function checkCover(page) {
  await page.evaluate(() => document.fonts.ready);
  const {width, height} = page.viewportSize();
  async function checkFrame(selector) {
    const frame = page.locator(selector);
    const img = frame.locator('img');
    await img.evaluate(el => el.decode());
    const image = await img.boundingBox();
    const box = await frame.boundingBox();
    assert.ok(image.width > 0 && image.x >= 0 && image.x + image.width <= width);
    assert.ok(image.y >= 0 && image.y + image.height <= height, '首屏应完整显示主界面');
    assert.ok(Math.abs(image.height - box.height) < 1, '预览框不应裁掉输入框');
    assert.match(await img.evaluate(el => el.currentSrc), /\/shots\/home/);
    return box;
  }
  const mobile = await checkFrame('.phone-home');
  if (await page.locator('.device-switch').isVisible()) {
    assert.ok(await page.locator('.desk').isHidden());
    await page.getByRole('radio', {name: '电脑端'}).check();
    await checkFrame('.desk');
    assert.ok(await page.locator('.phone-home').isHidden());
    await page.getByRole('radio', {name: '手机端'}).check();
    await checkFrame('.phone-home');
  } else {
    const desktop = await checkFrame('.desk');
    assert.ok(desktop.x + desktop.width < mobile.x, '电脑和手机主界面不应重叠');
  }
}

async function checkPetColors(page, pet, label) {
  const screenshot = await pet.screenshot();
  const colors = await page.evaluate(async encoded => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + encoded;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let green = false, yellow = false;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = pixels.slice(i, i + 3);
      green ||= g > r * 1.1 && g > b * 1.3;
      yellow ||= r > 170 && g > 120 && b < 170;
    }
    return {green, yellow};
  }, screenshot.toString('base64'));
  assert.ok(colors.green && colors.yellow, label + '应显示小豆芽原有的绿色和黄色');
}

async function checkPhone(browser, url) {
  // iPhone 17 的竖屏、横屏可视区域，以及浏览器工具栏收起时的完整尺寸。
  const page = await browser.newPage({isMobile:true, hasTouch:true, deviceScaleFactor:3,
    viewport:{width:402,height:681}, reducedMotion:'reduce', locale:'zh-CN'});
  await page.goto(url);
  for (const [width, height] of [[402,681], [756,352], [402,874], [874,402]]) {
    await page.setViewportSize({width, height});
    await page.evaluate(() => window.scrollTo(0,0));
    await checkCover(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.locator('.examples a[href="#movie"]').tap();
    const video = await page.locator('video').boundingBox();
    assert.ok(video.y >= 0 && video.y + video.height <= height);
    for (const selector of ['.phone-home', '.film']) {
      assert.ok(await page.locator(selector).evaluate(el => getComputedStyle(el).borderWidth === '0px' &&
        getComputedStyle(el).outlineStyle === 'none'));
    }
  }
  await page.close();
}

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
  assert.equal(await find('#head .brand img').evaluate(img => getComputedStyle(img).filter), 'none');
  await checkPetColors(page, find('#skater canvas'), '滑板动画');
  if (await find('footer .brand img').isVisible()) {
    await checkPetColors(page, find('footer .brand img'), '页脚标志');
  }
  await page.evaluate(() => window.scrollTo({top: 0, behavior: 'instant'}));
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({colorScheme});
    const colors = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const samples = [{color: root.color}, {color: root.accentColor}, {color: root.backgroundColor, background: true}];
      for (const el of document.querySelectorAll('#head, .tagline, .examples, .kicker, .actions, .device-switch label, .leading, #research, .topics button, .answers p, .source-panels figure, .pathway, footer')) {
        const style = getComputedStyle(el);
        samples.push({color: style.color}, {color: style.backgroundColor, background: true});
      }
      return samples;
    });
    colors.forEach(({color, background}) => {
      const [r, g, b] = color.match(/\d+/g)?.map(Number) || [];
      assert.ok(r != null && r === g && g === b, '官网应使用中性色 ' + color);
      if (background && color !== 'rgba(0, 0, 0, 0)') {
        assert.ok(r >= 225, '系统使用 ' + colorScheme + ' 模式时，官网仍应保持浅色背景');
      }
    });
  }
  assert.equal(await find('#head a[href="#start"], #head details').count(), 0);
  assert.equal(await find('.specs, .approval').count(), 0);
  assert.match(await find('#tools').textContent(), /排队.*插队/);
  const assets = await find('meta[property="og:image"], #preview img, video track, link[rel="stylesheet"], script[src]')
    .evaluateAll(nodes => nodes.map(el => new URL(el.content || el.src || el.href, document.baseURI).searchParams.get('v')));
  assert.ok(assets.every(value => value === version.slice(1)), '官网资源版本应与本地网页同步');
  assert.match(await find('#tools').textContent(), /实况照片.*静态主图/);
  assert.match(await find('#tools').textContent(), /试验数据/);
  assert.equal(await find('#release, .release, a[href="#release"]').count(), 0);
  assert.doesNotMatch(await find('body').textContent(), /产品更新|更新说明/);
  const repo = find('a[href^="https://github.com/"]');
  assert.equal(await repo.count(), 1);
  assert.equal(await repo.getAttribute('href'), 'https://github.com/xiasheng32/Soybean-agent');
  assert.ok(await repo.isVisible());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  await checkCover(page);
  assert.equal(await find('.meadow, .shot, [src*="orbit."], [src*="sprout."], [poster*="sprout."]').count(), 0);
  async function checkProductPage() {
    assert.equal(await find('#start, a[href="#start"], .guide, a[href*="codeload.github.com/"]').count(), 0);
    assert.doesNotMatch(await find('body').textContent(), /快速开始|安装指南|git clone|pip install|DASHSCOPE_API_KEY/);
    assert.deepEqual(await find('a[href^="#"]').evaluateAll(links =>
      links.filter(a => !document.getElementById(a.hash.slice(1))).map(a => a.hash)), []);
  }
  await checkProductPage();
  if (width <= 860) {
    await find('.menu').click();
    assert.ok(await find('#links').isVisible());
  }
  await find('nav a[href="#preview"]').click();
  assert.equal(await find('#preview .scene').count(), 3);
  assert.equal(await find('.devices img').count(), 2);
  assert.ok(await find('#illustration .atlas img[src*="shots/desktop.webp"]').isVisible());
  assert.equal(await find('.license').getAttribute('href'), 'LICENSE.txt');
  for (const img of await find('#preview img:visible').all()) {
    await img.scrollIntoViewIfNeeded();
    await img.evaluate(img => img.decode());
  }
  for (const item of await find('[data-prompt]').all()) await copy(item, await item.getAttribute('data-prompt'));
  const video = find('#movie video');
  await video.scrollIntoViewIfNeeded();
  await video.evaluate(v => {
    const poster = new Image();
    poster.src = v.poster;
    return poster.decode();
  });
  const player = await video.boundingBox();
  const film = await find('.film').boundingBox();
  assert.ok(Math.abs(player.width * 9 / 16 - player.height) < 1);
  assert.ok(player.x >= film.x && player.x + player.width <= film.x + film.width);
  if (width <= 900) {
    assert.ok(await find('.handset').isHidden());
    assert.equal(player.width, (await find('#movie .spread').boundingBox()).width);
  }
  assert.equal(await video.evaluate(v => v.paused), true);
  await find('.play-clip').click();
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0);
  assert.ok(await video.evaluate(v => v.controls));
  assert.ok(await find('.play-clip').isHidden());
  assert.ok(await video.evaluate(v => v.videoWidth > 0 && v.duration >= 5 && v.duration < 6));
  await video.evaluate(v => v.pause());
  const sort = find('#trial thead button').last();
  const firstGroup = find('#trial tbody th').first();
  await sort.click();
  assert.equal(await firstGroup.textContent(), '乙组');
  await sort.click();
  assert.equal(await firstGroup.textContent(), '丙组');
  assert.match(await find('.result').textContent(), /少 0.05/);
  await find('#oil-up').click();
  assert.match(await find('.result').textContent(), /多 0.15/);
  await find('#oil-down').click();
  assert.equal(await find('#oil').inputValue(), '21.2');
  await find('#oil').press('End');
  assert.ok(await find('#oil-up').isDisabled());
  assert.equal(await firstGroup.textContent(), '乙组');
  await find('#season').selectOption({label:'2024 年'});
  assert.equal(await find('#trial .leading td').last().textContent(), '48.00');
  await find('#copy-table').click();
  await page.waitForFunction(() => navigator.clipboard.readText().then(text =>
    text.startsWith('2024 年') && text.split('\n')[1] === '乙组\t192\t25%\t48.00'));
  await find('#copy-trial').click();
  await page.waitForFunction(() => navigator.clipboard.readText().then(text => text.includes('2024 年') && text.includes('25%')));
  await sort.click();
  assert.equal(await firstGroup.textContent(), '甲组');
  assert.equal(await find('#trial [aria-sort]').count(), 0);
  if (width <= 860) await find('.menu').click();
  await find('nav a[href="#research"]').click();
  const topics = find('.topics button');
  assert.deepEqual(await topics.allTextContents(), ['AI 估产', '高油育种', '盐碱地增产', '大豆北移']);
  for (const topic of await topics.all()) {
    await topic.click();
    const answer = find('.answers article:visible');
    assert.equal(await answer.count(), 1);
    assert.equal(await answer.getAttribute('id'), await topic.getAttribute('aria-controls'));
    assert.match(await answer.locator('a').getAttribute('href'), /^https:\/\//);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await find('#architecture summary').click();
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
    const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.search(/\S/)));
    assert.equal(await panel.locator('code').textContent(), lines.map(line => line.slice(indent)).join('\n'));
  }
  for (const item of await find('.details details').all()) {
    const open = await item.evaluate(node => node.open);
    await item.locator('summary').click();
    assert.equal(await item.evaluate(node => node.open), !open);
  }
  await find('.versions summary').click();
  await page.keyboard.press('Escape');
  assert.ok(await find('.versions .popover').isHidden());
  for (const pageVersion of ['v0.2.2', 'v0.1.0']) {
    await find('.versions summary').click();
    await find('.versions a[href="' + pageVersion + '/"]').click();
    await page.waitForURL('**/' + pageVersion + '/');
    assert.ok((await page.title()).startsWith('SoyBuddy ' + pageVersion));
    await checkShareImage();
    await checkProductPage();
    assert.equal(await find('a[href^="https://github.com/"]').count(), 1);
    assert.equal(await find('.shot, .viewer, [src*="shots/"], [href*="shots/"]').count(), 0);
    if (pageVersion === 'v0.2.2') {
      assert.equal(await find('footer .versions a[href="../"]').textContent(), version + ' 返回新版官网');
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
  const page = await browser.newPage({viewport:{width:1470,height:835}, reducedMotion:'no-preference'});
  await page.goto(url);
  await page.locator('.moving .atlas').waitFor({state:'attached'});
  await checkCover(page);
  await page.setViewportSize({width:1440,height:900});
  await checkCover(page);
  await page.locator('.examples a[href="#illustration"]').click();
  await page.waitForFunction(() => {
    const atlas = document.querySelector('.atlas').getBoundingClientRect();
    return atlas.top >= document.querySelector('#head').offsetHeight && atlas.bottom <= innerHeight &&
      document.querySelector('#illustration').style.getPropertyValue('--entry') === '1.000';
  }, null, {timeout:5000});
  await page.evaluate(() => document.querySelector('#movie').scrollIntoView({behavior:'instant',block:'center'}));
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0, null, {timeout:5000});
  await page.evaluate(() => scrollTo({top:0,behavior:'instant'}));
  await page.waitForFunction(() => document.querySelector('video').paused);
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(() => !document.querySelector('#preview').classList.contains('moving'));
  assert.equal(await page.locator('.atlas').evaluate(el => getComputedStyle(el).transform), 'none');
  await page.reload();
  await page.locator('.examples a[href="#movie"]').click();
  await page.waitForFunction(() => document.querySelector('video').getBoundingClientRect().bottom <= innerHeight);
  assert.ok(await page.locator('video').evaluate(v => v.paused && v.preload === 'none'));
  assert.ok(await page.locator('.play-clip').isVisible());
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
    await checkPhone(browser, 'http://127.0.0.1:' + port + '/');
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
