// Local GitHub Pages checks. No model service or API keys are used.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {createInterface} = require('node:readline');
const {join} = require('node:path');
const {chromium} = require('playwright-core');

const local = readFileSync(join(__dirname, '..', 'ui', 'web.html'), 'utf8');
assert.ok(local.includes('<title>SoyBuddy</title>'));
const version = 'v' + local.match(/name="application-version" content="(\d+\.\d+\.\d+)"/)[1];
const license = readFileSync(join(__dirname, '..', 'LICENSE'), 'utf8');
assert.equal(readFileSync(join(__dirname, '..', 'docs/LICENSE.txt'), 'utf8'), license);
assert.ok(license.startsWith('MIT License'));
const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8');
assert.ok(readme.includes('/releases/tag/' + version + '">' + version + '</a>'));

async function check(browser, url) {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}, reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write']});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400) errors.push(r.url()); });
  await page.goto(url, {waitUntil: 'networkidle'});
  const find = selector => page.locator(selector);
  assert.ok((await find('.release').getAttribute('href')).endsWith('/releases/tag/' + version));
  assert.ok((await find('.versions summary').textContent()).includes(version));
  assert.ok((await find('.actions .plain').getAttribute('href')).endsWith('/' + version + '.zip'));
  assert.equal((await find('#install').textContent()).split('\n')[0], readme.match(/^git clone .+$/m)[0]);
  assert.doesNotMatch(await page.content(), /移动端|手机端|手机演示|id="phone"|field-guide|emergence|v0\.4\.2|<video/);
  assert.ok(await page.evaluate(() => Array.from(document.querySelectorAll('a[href^="#"]')).every(
    a => document.getElementById(a.hash.slice(1)))));
  assert.deepEqual(await find('tbody tr').allTextContents(), ['甲组22020.0%44.00', '乙组20021.5%43.00', '丙组19222.0%42.24']);
  for (const width of [320, 375, 390, 600, 680, 681, 768, 850, 851, 960, 1040, 1041, 1280, 1440, 1920]) {
    await page.setViewportSize({width, height: 900});
    const overflow = await page.evaluate(() => ['html', 'header', '.intro', 'h1', '.segmented',
      '.shot', '.board', 'table', '#install', 'footer'].flatMap(q => [...document.querySelectorAll(q)]
      .filter(item => item.scrollWidth > item.clientWidth + 1 || item.getBoundingClientRect().right > innerWidth + 1)
      .map(() => q)));
    assert.deepEqual(overflow, [], 'overflow at ' + width + 'px ' + overflow.join(', '));
    assert.equal(await find('.shot').count(), 1);
    assert.ok(await find('.shot').evaluate(el => el.clientWidth > el.clientHeight));
  }
  await page.setViewportSize({width: 1440, height: 900});
  for (const view of ['home', 'network', 'tools', 'picture', 'pro']) {
    const button = find('[data-view="' + view + '"]');
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await find('.gallery [aria-pressed=true]').count(), 1);
    assert.ok(await find('.shot img').evaluate(async img => {
      await img.decode();
      return img.naturalWidth === 1860 && img.naturalHeight === 1200 && img.alt.length > 6;
    }));
    assert.equal(await find('.shot img').getAttribute('src'), 'shots/' + view + '-050.webp');
    await find('.shot').click();
    assert.ok(await find('dialog').isVisible());
    assert.equal(await find('dialog img').getAttribute('alt'), await find('.shot img').getAttribute('alt'));
    if (view === 'home') await page.keyboard.press('Escape');
    else await find('dialog button').click();
    assert.ok(await find('dialog').isHidden());
  }
  await find('nav [href="#trial"]').click();
  const download = page.waitForEvent('download');
  await find('#trial [download]').click();
  const saved = await download;
  assert.equal(saved.suggestedFilename(), '豆田试验.csv');
  const data = readFileSync(await saved.path(), 'utf8').trim().split(/\r?\n/);
  assert.equal(data.length, 7);
  for (const year of [2025, 2026]) {
    await find('[data-year="' + year + '"]').click();
    const actual = await find('tbody tr').evaluateAll(rows => rows.map(row =>
      Array.from(row.cells, cell => Number.parseFloat(cell.textContent) || cell.textContent)));
    const expected = data.slice(1).map(line => line.split(',')).filter(row => +row[0] === year)
      .map(([,group, amount, rate]) => [group, +amount, +rate, Number((amount * rate / 100).toFixed(2))]);
    assert.deepEqual(actual, expected);
    await find('#oil').fill(year === 2025 ? '21.6' : '22');
    assert.match(await find('#result').innerText(), /追平/);
    await find('#oil').press('ArrowRight');
    assert.match(await find('#result').innerText(), /多 0\.20/);
    await find('.reset').click();
    assert.equal(await find('#oil').inputValue(), '21.5');
  }
  for (const [dir, group] of [['ascending', '丙组'], ['descending', '甲组'], ['none', '甲组']]) {
    await find('[data-sort="3"]').click();
    assert.equal(await find('th').last().getAttribute('aria-sort'), dir);
    assert.equal(await find('tbody td').first().textContent(), group);
  }
  for (const [key, pattern] of [['table', /2026\t乙组\t200\t21\.5%\t43\.00/],
    ['install', /python bot02-web.py --local-only/], ['question', /@豆田试验\.csv/]]) {
    await find('[data-copy="' + key + '"]').click();
    await page.waitForFunction(key =>
      document.querySelector('[data-copy="' + key + '"]').innerText.includes('已复制'), key);
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), pattern);
  }
  await find('.questions summary').last().click();
  assert.ok(await find('.questions details').last().evaluate(node => node.open));
  await find('.versions summary').click();
  assert.ok(await find('.popover').isVisible());
  const archives = ['v0.2.2/', 'v0.1.0/'];
  for (const path of archives) {
    assert.ok(await find('.popover [href="' + path + '"]').isVisible());
  }
  await page.keyboard.press('Escape');
  assert.ok(await find('.popover').isHidden());
  await find('.motion').click();
  await find('#skater canvas').waitFor({state:'attached'});
  assert.equal(await find('.motion').getAttribute('aria-label'), '暂停小豆芽动画');
  await find('.motion').click();
  assert.equal(await find('.motion').getAttribute('aria-label'), '播放小豆芽动画');
  for (const path of archives) {
    for (const width of [1440, 375]) {
      await page.setViewportSize({width, height: 900});
      await page.goto(url + path);
      await find('#sprout canvas').waitFor({state: 'attached'});
      await find('.meadow img').evaluate(img => img.decode());
    }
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
    await check(browser, 'http://127.0.0.1:' + port + '/');
    console.log('Website checks passed for 15 widths, five desktop views, CSV, calculations, sorting, clipboard, controls and versions.');
  } finally {
    await browser?.close();
    server.kill();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
