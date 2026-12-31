// Optional Chrome regression suite. Only the local fixture receives input.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { chromium } = require('playwright-core');

const fixtures = process.env.SOY_TEST_FIXTURES || join(__dirname, 'fixtures');
let serverCode;
async function visit(page, url) {
  await page.goto(url);
  const code = page.locator('#code');
  if (!await code.count()) return;
  await code.fill(serverCode);
  await code.press('Enter');
  await page.locator('#effort-toggle:enabled').waitFor();
}

async function checkContext(browser, url) {
  const page = await browser.newPage({viewport: {width: 1160, height: 790}, reducedMotion: 'reduce'});
  const errors = [];
  page.setDefaultTimeout(5500);
  page.on('pageerror', error => errors.push(error.message));
  try {
    await visit(page, url);
    const ring = page.locator('#context-ring'), tooltip = page.locator('#context-tokens');
    const picker = page.locator('#effort-toggle'), draft = page.locator('#prompt');
    await ring.waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1160, 375, 320]) {
      await page.setViewportSize({width, height: 790});
      await ring.hover();
      await tooltip.waitFor();
      const meter = await ring.boundingBox(), button = await picker.boundingBox(), tip = await tooltip.boundingBox();
      assert.ok(meter.x + meter.width <= button.x && Math.abs(meter.y - button.y) < 1);
      assert.ok(tip.x >= 0 && tip.x + tip.width <= width);
      assert.equal(await tooltip.innerText(), '0k / 1024k');
      assert.equal(await page.locator('#context-percent').innerText(), '0%');
      await picker.click();
      const menu = await page.locator('#effort-panel').boundingBox();
      assert.ok(menu.x >= 0 && menu.x + menu.width <= width && menu.y >= 0);
      assert.ok(menu.width <= 216 && menu.height <= 144);
      assert.deepEqual(await page.locator('#model-options button').allTextContents(), ['DeepSeek-V4.1-Flash-1214', 'DeepSeek-V4-Pro-0813']);
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({width: 1160, height: 790});
    await draft.fill('那价格上，速度上呢');
    await draft.press('Enter');
    await page.waitForFunction(() => document.querySelector('#context-percent').textContent === '25%');
    await ring.hover();
    assert.equal(await tooltip.innerText(), '256k / 1024k');
    const reply = page.locator('.assistant').last();
    await reply.getByText('价格和速度可以分开比较。').waitFor();
    assert.doesNotMatch(await reply.innerText(), /历史回答的来源|example.org/);
    const summary = reply.locator('.source-list summary');
    await summary.waitFor();
    assert.equal(await reply.locator('.source-page:visible').count(), 0);
    assert.equal(await reply.locator('.source-page').count(), 19);
    await summary.click();
    assert.equal(await reply.locator('.source-page').last().getAttribute('href'), 'https://example.org/article/19');
    await summary.click();
    const saved = await ring.getAttribute('aria-valuetext');
    for (const width of [1160, 375, 320]) {
      await page.setViewportSize({width, height: 790});
      const meter = await ring.boundingBox(), button = await picker.boundingBox();
      const modes = await page.locator('#mode-toggle').boundingBox();
      const form = await page.locator('#form').boundingBox();
      assert.ok(meter.y >= form.y + form.height && Math.abs(meter.y - button.y) < 1);
      assert.ok(Math.abs(modes.x - form.x - (form.x + form.width - button.x - button.width)) < 1);
      assert.ok(meter.x + meter.width <= button.x && meter.y + meter.height <= 790);
    }
    await page.reload();
    await summary.waitFor();
    assert.equal(await ring.getAttribute('aria-valuetext'), saved);
    await draft.fill('查看多来源');
    await draft.press('Enter');
    await reply.getByRole('button', {name: '查看另外 2 个来源'}).click();
    assert.equal(await reply.locator('.citation:visible').count(), 3);
    await draft.fill('/clear');
    await draft.press('Enter');
    await page.locator('#greeting').waitFor();
    assert.equal(await ring.getAttribute('aria-valuenow'), '0.000');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function checkModes(browser, url) {
  const page = await browser.newPage({viewport: {width: 1240, height: 800}, reducedMotion: 'reduce'});
  page.setDefaultTimeout(6000);
  try {
    await visit(page, url);
    const toggle = page.locator('#mode-toggle'), input = page.locator('#prompt');
    const panel = page.locator('#mode-panel'), options = panel.locator('button');
    const requests = [];
    page.on('request', request => {
      if (request.url().endsWith('/chat')) requests.push(request.postDataJSON().mode);
    });
    await page.locator('#effort-toggle:enabled').waitFor();
    await toggle.click();
    assert.deepEqual(await options.allTextContents(), ['Ask', 'Plan', 'Build']);
    const paths = await options.evaluateAll(nodes => nodes.map(n => n.querySelector('svg:first-child path').getAttribute('d')));
    assert.equal(new Set(paths).size, 3);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await toggle.innerText(), 'Plan');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await page.click('#tools-toggle');
    assert.doesNotMatch(await page.locator('#toolbox .library-head').innerText(), /Ask|Plan|Build/);
    assert.equal(await page.locator('#mode-toggle').innerText(), 'Plan');
    await page.click('[data-tab="local"]');
    await page.locator('#tools-local .tool-group').first().click();
    assert.deepEqual(await page.locator('#tools-detail .restricted').allTextContents(), ['图片生成']);
    await page.click('#tools-close');
    await page.click('#new');
    await page.locator('#greeting').waitFor();
    async function verifyTurn(label) {
      await input.fill('核对本轮权限');
      await input.press('Enter');
      await page.locator('.assistant.reply-done').getByText('服务端本轮权限为 ' + label + '。').waitFor();
    }
    await verifyTurn('Plan');
    assert.deepEqual(requests, ['plan']);
    await toggle.click();
    await options.last().click();
    assert.equal(await toggle.innerText(), 'Build');
    await verifyTurn('Build');
    await toggle.click();
    await page.keyboard.press('Escape');
    assert.equal(await toggle.innerText(), 'Build');
    await page.setViewportSize({width: 784, height: 708});
    await page.evaluate(() => {
      document.getElementById('context-percent').textContent = '99.9%';
      document.getElementById('context-tokens').textContent = '1023.4k / 1024k';
    });
    const ring = await page.locator('#context-ring').boundingBox();
    assert.ok(ring.x + ring.width <= (await page.locator('#effort-toggle').boundingBox()).x);
    await toggle.click();
    await page.setViewportSize({width: 390, height: 844});
    await page.locator('#mode-toggle:disabled').waitFor();
    assert.equal(await toggle.innerText(), 'Ask');
    assert.equal(await options.count(), 0);
    await input.fill('/mode ');
    assert.deepEqual(await page.locator('.completion-name').allTextContents(), ['Ask']);
    await input.fill('/mode Build');
    await input.press('Enter');
    assert.match(await page.locator('#toast').innerText(), /不支持/);
    await verifyTurn('Ask');
    assert.deepEqual(requests, ['plan', 'full', 'qa']);
    await page.setViewportSize({width: 1280, height: 800});
    await page.locator('#mode-toggle:enabled').waitFor();
    assert.equal(await toggle.innerText(), 'Ask');
  } finally { await page.close(); }
}

async function checkGlass(browser, url) {
  const page = await browser.newPage({viewport:{width:1280,height:820}, reducedMotion:'no-preference'});
  const errors = [];
  page.setDefaultTimeout(5500);
  page.on('pageerror', err => errors.push(err.message));
  try {
    await visit(page, url);
    await page.waitForSelector('#effort-toggle:enabled');
    const form = page.locator('#form');
    const blur = element => getComputedStyle(element).backdropFilter;
    assert.match(await form.evaluate(blur), /blur/);
    await form.hover();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await form.evaluate(el => el.style.getPropertyValue('--shine-x')), '');
    await page.fill('#prompt', '追加问题玻璃效果');
    await page.press('#prompt', 'Enter');
    await page.locator('.assistant.reply-done').waitFor();
    const box = await form.boundingBox();
    assert.match(await form.evaluate(blur), /blur/);
    await page.mouse.move(box.x + 55, box.y + 20);
    await page.waitForFunction(() => document.querySelector('#form').style.getPropertyValue('--shine-x'));
    await page.mouse.move(box.x + 205, box.y + 20);
    await page.waitForFunction(() => parseInt(document.querySelector('#form').style.getPropertyValue('--shine-x')) > 195);
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => !document.querySelector('#form').style.getPropertyValue('--shine-x'));
    await page.click('#tools-toggle');
    const tabs = page.locator('#toolbox .plugin-filters');
    await page.waitForSelector('#toolbox .sliding');
    assert.deepEqual(await tabs.locator('button').evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label'))),
      ['连接器', '技能', '工具']);
    assert.match(await page.locator('#toolbox').evaluate(blur), /blur/);
    for (const tab of ['local', 'skills', 'mcp']) {
      await page.click('[data-tab=' + tab + ']');
      await page.waitForFunction(() => {
        const group = document.querySelector('.plugin-filters'), active = group.querySelector('[aria-pressed=true]');
        const lens = getComputedStyle(group,'::before');
        return Math.abs(new DOMMatrix(lens.transform).m41 - active.offsetLeft) < .6 &&
               Math.abs(parseFloat(lens.width) - active.offsetWidth) < .6;
      });
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await tabs.evaluate(el => getComputedStyle(el, '::before').transitionDuration), '0s');
    await page.click('#tools-close');
    await form.hover();
    assert.equal(await form.evaluate(el => el.style.getPropertyValue('--shine-x')), '');
    await page.emulateMedia({contrast:'more'});
    assert.equal(await form.evaluate(blur), 'none');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function checkPlan(browser, url) {
  const page = await browser.newPage({viewport: {width: 1280, height: 820}, reducedMotion: 'reduce'});
  const errors = [], executions = [];
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url().endsWith('/api/execute-plan')) executions.push(request.postDataJSON());
  });
  const screenshot = async name => {
    if (process.env.SOY_QA_SHOTS) {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      await page.screenshot({path: join(process.env.SOY_QA_SHOTS, name + '.png')});
    }
  };
  const toggle = page.locator('#mode-toggle');
  const card = page.locator('.plan-card').last();
  const editor = card.locator('.plan-editor');
  const confirm = card.locator('.plan-confirm');
  async function propose(prompt) {
    await page.click('#new');
    await page.locator('#greeting').waitFor();
    await toggle.click();
    await page.click('#mode-panel [data-mode=plan]');
    await page.fill('#prompt', prompt);
    await page.press('#prompt', 'Enter');
    await card.locator('.plan-confirm:enabled').waitFor();
    assert.equal(await toggle.innerText(), 'Plan');
  }
  try {
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await propose('整理春播试验记录，生成一份复查清单');
    assert.equal(await card.locator('li').count(), 3);
    await screenshot('approval');
    for (const width of [1280, 960, 785, 760, 390, 320]) {
      await page.setViewportSize({width, height: 820});
      assert.equal(await confirm.isVisible(), width > 760);
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (width <= 760) {
        await page.locator('#mode-toggle:disabled').waitFor();
        assert.equal(await toggle.innerText(), 'Ask');
      }
    }
    await page.setViewportSize({width: 1280, height: 820});
    await card.locator('.plan-edit').click();
    await editor.fill('临时修改');
    await editor.press('Escape');
    assert.equal(await card.locator('li').count(), 3);
    await card.locator('.plan-edit').click();
    await toggle.click();
    await page.click('[data-mode=plan]');
    const steps = ['核对春播记录中的地块编号和出苗数，标记缺失项。',
                   '按地块汇总出苗率，单独列出低于 85% 的地块。',
                   '导出复查清单，回读核对条目数和字段。'];
    await editor.fill(steps.join('\n'));
    await screenshot('editing');
    await editor.fill('   ');
    await card.locator('.plan-save').click();
    assert.ok(await editor.isVisible());
    await editor.fill(steps.join('\n'));
    await card.locator('.plan-save').click();
    await editor.waitFor({state: 'hidden'});
    assert.equal(executions.length, 0);
    await page.reload();
    await card.locator('.plan-confirm:enabled').waitFor();
    assert.deepEqual(await card.locator('li').allTextContents(), steps);
    await toggle.click();
    await page.click('[data-mode=plan]');
    await page.fill('#prompt', '待发送的草稿');
    await confirm.evaluate(button => {button.click(); button.click();});
    await page.locator('#todo .in_progress').waitFor();
    assert.equal(await toggle.innerText(), 'Build');
    assert.equal(await page.inputValue('#prompt'), '待发送的草稿');
    assert.equal(executions.length, 1);
    assert.equal(executions[0].version, 2);
    assert.equal(await card.locator('.plan-state').innerText(), '已确认');
    await page.locator('#todo-list s').first().waitFor();
    await screenshot('running');
    await page.locator('.assistant.reply-done .plan-result').last().waitFor();
    assert.equal(await page.locator('.plan-result').count(), 3);
    assert.ok(await page.locator('#todo').isHidden());
    await screenshot('complete');
    await page.reload();
    await page.locator('.plan-result').last().waitFor();
    assert.equal(await page.locator('.plan-result').count(), 3);
    assert.ok(await confirm.isHidden());
    await propose('先列出两个复查步骤');
    assert.equal(await page.locator('.assistant .markdown').count(), 0);
    await card.locator('.plan-decline').click();
    await card.getByText('已拒绝').waitFor();
    assert.equal(await toggle.innerText(), 'Plan');
    assert.equal(executions.length, 1);
    await propose('先列出两个复查步骤');
    await card.locator('.plan-edit').click();
    await editor.fill('只检查分区编号\n记录异常项\n核对导出结果');
    await confirm.click();
    await page.locator('#todo .in_progress').waitFor();
    assert.deepEqual(executions[1].steps, ['只检查分区编号', '记录异常项', '核对导出结果']);
    await page.click('#stop');
    await page.locator('.reply-note').getByText('已打断').waitFor();
    assert.ok(await page.locator('.reply-note button').isHidden());
    await page.locator('#todo').waitFor({state:'hidden'});
    assert.equal(await page.locator('.plan-result').count(), 0);
    await page.click('#new');
    await page.locator('#greeting').waitFor();
    for (const [width, height] of [[1280, 820], [960, 680], [780, 520], [390, 740], [320, 610]]) {
      await page.setViewportSize({width, height});
      let size;
      for (const [trigger, id] of [['library-open','library'], ['tools-toggle','toolbox'], ['providers-toggle','providers']]) {
        if (width <= 760) await page.click('#sidebar-toggle');
        await page.click('#' + trigger);
        const panel = page.locator('#' + id);
        await panel.waitFor();
        size ??= await panel.boundingBox();
        assert.deepEqual(await panel.boundingBox(), size);
        assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
        if (width === 1280) await screenshot(id);
        if (id === 'toolbox') for (const tab of ['local', 'skills', 'mcp']) {
          await page.click('[data-tab=' + tab + ']');
          assert.deepEqual(await panel.boundingBox(), size);
        }
        await page.keyboard.press('Escape');
        await panel.waitFor({state:'hidden'});
      }
    }
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function checkMeterLayout(browser,url) {
  const page=await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  try {
    await visit(page,url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await page.evaluate(()=>document.fonts.ready);
    const sizes=[320,335,360,375,390,408,439,450,475,476,480,540,575,576,590,640,760,761,767,800,996,1024,1160,1366,1600,1920];
    const overlaps=[];
    for (const state of ['welcome','answer']) {
      if(state==='answer') {
        await page.fill('#prompt','查看多来源');
        await page.press('#prompt','Enter');
        await page.locator('.assistant.reply-done').waitFor();
      }
      await page.evaluate(()=>{
        document.querySelector('#context-percent').textContent='99.9%';
        document.querySelector('#context-tokens').textContent='1023.4k / 1024k';
      });
      for(const width of sizes) {
        await page.setViewportSize({width,height:width<500?630:760});
        const problem=await page.evaluate(()=>{
          const byId=id=>document.getElementById(id);
          const rect=id=>byId(id).getBoundingClientRect();
          const mode=rect('mode-toggle'), ring=rect('context-ring'), token=rect('context-tokens'), pct=rect('context-percent');
          const model=rect('effort-toggle'),input=rect('form'),send=rect('send'), more=rect('more-toggle');
          const chat=document.body.classList.contains('talking');
          const hit=document.elementFromPoint(pct.x+pct.width/2,pct.y+pct.height/2);
          const inline=getComputedStyle(byId('context-tokens')).visibility==='visible';
          const failures=[
            !byId('context-ring').contains(hit) && 'occluded', ring.right>model.x+.5 && 'picker',
            mode.x<input.x-.1 && 'left', (mode.right>ring.x || Math.abs(mode.y-ring.y)>.5) && 'mode',
             model.right>input.right+.1 && 'right',ring.bottom>innerHeight+.1 && 'bottom',
            !chat && (mode.x<more.right-.1||model.right>send.x+.1) && 'buttons',
            byId('effort-toggle').scrollWidth>model.width+1 && 'model-overflow',
            inline && (token.height>20||Math.abs(token.y-pct.y)>2) && 'wrap',
            document.documentElement.scrollWidth>innerWidth && 'viewport'
          ].filter(Boolean);
          return failures.join(',');
        });
        if(problem)overlaps.push([state,width,problem]);
      }
    }
    assert.deepEqual(overlaps,[]);
  } finally {await page.close();}
}

async function checkLongActivity(browser, url) {
  for (const hasTouch of [false, true]) {
    const page = await browser.newPage({hasTouch, viewport: {width: hasTouch ? 390 : 1180, height: 833}});
    page.setDefaultTimeout(6500);
    try {
      await visit(page, url);
      await page.fill('#prompt', '长操作列表');
      await page.press('#prompt', 'Enter');
      await page.getByText('已核对附图。').waitFor();
      if (hasTouch) {
        assert.equal(await page.locator('.user-actions').evaluate(el => getComputedStyle(el).opacity), '1');
        await page.locator('.user-edit').tap();
        await page.locator('.user-editor').getByText('取消').tap();
      }
      await page.locator('.activity-toggle').click();
      const log = page.locator('.activity-list');
      await log.locator('.failed').scrollIntoViewIfNeeded();
      assert.match(await log.locator('.failed summary').innerText(), /附图序号超出范围/);
      const gap = await log.evaluate(node => {
        node.scrollTop = node.scrollHeight;
        const top = node.getBoundingClientRect().top;
        const rows = [...node.querySelectorAll('.activity-step')];
        return Math.min(...rows.map(row => Math.abs(row.getBoundingClientRect().top - top)));
      });
      assert.ok(gap < 2, 'Top operation row clipped by ' + gap + 'px');
    } finally { await page.close(); }
  }
}

async function checkMathAndPictures(browser, url) {
  const page = await browser.newPage({ viewport: {width: 1120, height: 840} });
  page.setDefaultTimeout(7000);
  try {
    await page.goto(url);
    assert.ok(await page.locator('#prompt').isHidden());
    assert.equal(await page.locator('main img').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 192);
    const code = page.locator('#code');
    await code.fill('0000');
    await code.press('Enter');
    await page.locator('#error').getByText(/验证码无效/).waitFor();
    await code.fill(serverCode);
    await code.press('Enter');
    await page.locator('#effort-toggle:enabled').waitFor();
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash, '/');
    await page.locator('#prompt').fill('图文与公式');
    await page.locator('#prompt').press('Enter');
    const reply = page.locator('.assistant').last();
    const pictures = reply.locator('.image-gallery img');
    const check = async () => {
      await reply.locator('pre code').waitFor();
      assert.equal(await reply.locator('math[display=block]').count(), 2);
      assert.equal(await reply.locator('math mfrac').count(), 3);
      assert.equal(await reply.locator('math msub').count(), 7);
      assert.match(await reply.innerText(), /价格 \$8 和 \$40/);
      assert.equal(await reply.locator('p code').innerText(), '\\(V_G\\)');
      assert.equal(await reply.locator('code math').count(), 0);
      assert.equal(await pictures.count(), 2);
      await pictures.evaluateAll(images => Promise.all(images.map(img => img.decode())));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await check();
    assert.equal((await pictures.nth(0).boundingBox()).y, (await pictures.nth(1).boundingBox()).y);
    await pictures.first().click();
    await page.locator('#image-viewer[open] img').evaluate(img => img.decode());
    await page.keyboard.press('Escape');
    await page.setViewportSize({width: 375, height: 812});
    // 加载公式脚本慢时仍可读正文。脚本抵达后自动排版当前回答。
    let resume;
    const waiting = new Promise(resolve => { resume = resolve; });
    await page.route('**/katex.js', async route => { await waiting; await route.continue(); });
    await page.reload({waitUntil: 'domcontentloaded'});
    await reply.locator('pre code').waitFor();
    assert.equal(await reply.locator('math').count(), 0);
    resume();
    await reply.locator('math').first().waitFor();
    await check();
    assert.ok((await pictures.first().boundingBox()).y < (await pictures.last().boundingBox()).y);
    assert.equal(await pictures.first().evaluate(img => getComputedStyle(img).objectFit), 'contain');
  } finally {
    await page.close();
  }
}

async function checkFonts(page) {
  await page.evaluate(() => document.fonts.ready);
  for (const [selector, sample, family] of [
    ['#prompt', '输入问题', 'Noto Sans SC'],
    ['#model', 'DeepSeek', 'JetBrains Mono'],
    ['#prompt', 'AI', 'Noto Sans SC'],
    ['#tools-toggle', '插件系统', 'Noto Sans SC'],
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
  await page.clock.setFixedTime(new Date('2026-12-28T09:20:00+08:00'));
  await visit(page, url);
  await page.locator('#effort-toggle:enabled').waitFor();
  const greeting = page.locator('#greeting');
  assert.equal(await greeting.innerText(), '上午好，今天研究什么？');
  const logo = page.locator('.welcome img.brand-logo');
  await logo.evaluate(img => img.decode());
  assert.equal(await page.locator('#topics, [data-topic], #topic-panel, #season-field').count(), 0);
  assert.ok(await page.locator('#chat-pet').isHidden());
  // 语音输入功能已移除，输入框不再提供麦克风按钮。
  assert.equal(await page.locator('#voice-input').count(), 0);
  assert.equal(await page.locator('#voice-bar').count(), 0);
  const send = page.locator('#send');
  for (const width of [320, 375, 760, 1024]) {
    await page.setViewportSize({width, height: 700});
    const effort = await page.locator('#effort-toggle').boundingBox();
    const arrow = await send.boundingBox();
    assert.ok(effort.x + effort.width <= arrow.x && arrow.x + arrow.width <= width);
    assert.equal((await logo.boundingBox()).width, width <= 760 ? 56 : 72);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.clock.setFixedTime(new Date('2026-12-07T14:00:00+08:00'));
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await page.reload();
  await page.locator('#effort-toggle:enabled').waitFor();
  assert.match(await greeting.innerText(), /大雪/);
  assert.equal(await page.locator('#season-field, .welcome canvas').count(), 0);
  assert.equal(await logo.evaluate(el => getComputedStyle(el).animationName), 'none');
  const terms = await page.evaluate(async () => {
    const {solarTerm} = await import('/solar.js');
    return Array.from({length: 365}, (_, i) => solarTerm(new Date(2026, 0, 1 + i))).filter(Boolean);
  });
  assert.equal(new Set(terms).size, 24);
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkHomeDrop(browser, url) {
  const page = await browser.newPage({reducedMotion: 'no-preference'});
  const input = page.locator('#prompt');
  const requests = [];
  page.on('request', req => {
    if (['/chat', '/pet.js'].includes(new URL(req.url()).pathname)) requests.push(req.url());
  });
  try {
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await input.fill('保留草稿');
    await page.locator('#form').evaluate(form => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['abc'], '田间调查.xlsx'));
      form.dispatchEvent(new DragEvent('drop', {dataTransfer, bubbles: true, cancelable: true}));
    });
    assert.equal(await input.inputValue(), '保留草稿');
    assert.match(await page.locator('#toast').innerText(), /尚未添加/);
    await page.locator('#image-files').setInputFiles(join(fixtures, 'pattern-0.png'));
    await page.locator('#attachments img').evaluate(img => img.decode());
    assert.equal(await input.inputValue(), '保留草稿');
    assert.deepEqual(requests, []);
  } finally {
    await page.close();
  }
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
    ['mcp', 'skills', 'local']);
  assert.equal(await page.locator('[data-tab=skills] span').innerText(), String(skillCount));
}

async function checkIconCenters(rows, icon, label) {
  const deltas = await rows.evaluateAll((nodes, selectors) => nodes.map(node => {
    function center(selector) {
      const box = node.querySelector(selector).getBoundingClientRect();
      return box.y + box.height / 2;
    }
    return Math.abs(center(selectors.icon) - center(selectors.label));
  }), {icon, label});
  assert.ok(deltas.length && deltas.every(delta => delta <= 0.5), JSON.stringify(deltas));
}

async function checkSettings(page) {
  const button = page.locator('#providers-toggle');
  assert.ok(await button.locator('[data-icon=layers] svg').isVisible());
  await checkIconCenters(button, '[data-icon=layers] svg', '.providers-label');
  const plugins = await page.locator('#tools-toggle').boundingBox(), box = await button.boundingBox();
  assert.equal(box.width, plugins.width);
  assert.equal(box.height, plugins.height);
  assert.equal(box.x, plugins.x);
  assert.equal(box.y, plugins.y + plugins.height + 2);
  await button.click();
  const panel = page.locator('#providers');
  await panel.getByText('DeepSeek-V4.1-Flash-1214').waitFor();
  await panel.getByText('Ming-Image-0.2-Design').waitFor();
  const logos = panel.locator('img');
  assert.equal(await logos.count(), 2);
  await logos.evaluateAll(images => Promise.all(images.map(img => img.decode())));
  const viewport = page.viewportSize();
  for (const width of [viewport.width, 375, 320]) {
    await page.setViewportSize({width, height:viewport.height});
    await checkIconCenters(panel.locator('.provider-head'), 'img', 'h3');
    await checkIconCenters(panel.locator('.provider-head'), 'img', '.tool-status');
    await checkIconCenters(panel.locator('.provider-model'), 'span', 'bdi');
    const positions = await panel.locator('.provider-model bdi').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().x));
    assert.equal(positions[0], positions[1]);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await page.setViewportSize(viewport);
  const key = panel.locator('input').first();
  assert.equal(await key.inputValue(), '');
  assert.equal(await key.getAttribute('type'), 'password');
  await panel.getByRole('heading', {name: 'DeepSeek'}).waitFor();
  assert.doesNotMatch(await panel.innerText(), /千问/);
  await panel.getByText('DeepSeek-V4-Pro-0813').waitFor();
  async function keyPage(parent, name, url) {
    const link = parent.getByRole('link', {name: '获取 ' + name + ' API Key'});
    assert.equal(await link.getAttribute('href'), url);
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
  }
  await keyPage(panel, 'DeepSeek', 'https://platform.deepseek.com/api_keys');
  await keyPage(panel, '百灵', 'https://chat.ant-ling.com/platform/api');
  await key.fill('sk-sp-test-private');
  await key.press('Enter');
  await panel.getByText(/请填写 DeepSeek 开放平台/).waitFor();
  await key.fill('sk-test-deepseek-private');
  await key.press('Enter');
  await panel.getByText(/已保存/).waitFor();
  assert.equal(await key.inputValue(), '');
  await page.keyboard.press('Escape');
  await button.click();
  await panel.locator('input').first().waitFor();
  assert.ok(await panel.locator('input').evaluateAll(fields => fields.every(input => !input.value)));
  await page.click('#providers-close');

  await page.click('#tools-toggle');
  const mcp = page.locator('#tools-mcp');
  const detail = page.locator('#tools-detail');
  assert.equal(await mcp.locator('img').count(), 3);
  await mcp.locator('img').evaluateAll(images => Promise.all(images.map(img => img.decode())));
  await checkIconCenters(mcp.locator('.tool-group'), 'img', '.tool-name');
  const service = page.locator('#search-service');
  const exa = mcp.locator('.tool-group').filter({hasText:'Exa'});
  await exa.getByText('使用中').waitFor();
  assert.equal(await service.inputValue(), 'exa');
  assert.equal(await page.getByRole('switch').count(), 0);
  async function checkWebTools() {
    assert.deepEqual(await detail.locator('li').allTextContents(), ['网页搜索', '读取网页']);
    assert.equal(await detail.locator('code, .tool-filter').count(), 0);
  }
  await checkWebTools();
  await keyPage(detail, 'Exa', 'https://dashboard.exa.ai/api-keys');
  await detail.getByLabel('Exa API Key', {exact:true}).fill('test-exa-private');
  await detail.getByRole('button', {name:'保存'}).click();
  await detail.getByText(/已保存/).waitFor();
  const tavily = mcp.locator('button').filter({hasText: 'Tavily'});
  await tavily.click();
  await checkWebTools();
  assert.ok(await service.locator('option[value=tavily]').isDisabled());
  await keyPage(detail, 'Tavily', 'https://app.tavily.com/home');
  const input = detail.getByLabel('Tavily API Key', {exact:true});
  await input.fill('bad-key-value');
  await input.press('Enter');
  await detail.getByText(/应以 tvly-/).waitFor();
  await input.fill('tvly-test-private');
  await input.press('Enter');
  await tavily.getByText('已配置').waitFor();
  assert.equal(await service.inputValue(), 'exa');
  await service.selectOption('tavily');
  await tavily.getByText('使用中').waitFor();
  await exa.getByText('已配置').waitFor();
  assert.equal(await input.inputValue(), '');
  const anysearch = mcp.locator('.tool-group').filter({hasText: 'AnySearch'});
  await anysearch.click();
  await checkWebTools();
  await keyPage(detail, 'AnySearch', 'https://www.anysearch.com/console/api-keys');
  await service.selectOption('anysearch');
  await anysearch.getByText('使用中').waitFor();
  await tavily.getByText('已配置').waitFor();
  assert.ok(!await page.evaluate(() => JSON.stringify(localStorage).includes('-private')));
  assert.doesNotMatch(await mcp.innerText(), /Notion/);
  await page.click('#tools-close');
  await page.click('#tools-toggle');
  await anysearch.getByText('使用中').waitFor();
  assert.equal(await service.inputValue(), 'anysearch');
  await service.selectOption('');
  await anysearch.getByText('免密钥').waitFor();
  assert.equal(await service.inputValue(), '');
  await service.selectOption('exa');
  await exa.getByText('使用中').waitFor();

  await page.click('[data-tab=skills]');
  await checkIconCenters(page.locator('#tools-skills .tool-group'), 'svg', '.tool-name');
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', {name:'导入技能'}).click();
  const file = {name: 'SKILL.md', mimeType: 'text/markdown',
    buffer: Buffer.from('---\nname: field-notes\ntitle: 田间笔记\ndescription: 整理调查记录\n---\n按日期排列记录。')};
  await (await choosing).setFiles(file);
  await detail.getByText('按日期排列记录。').waitFor();
  await checkPluginTabs(page, 3);
  await page.locator('.skill-import input').setInputFiles(file);
  await page.getByText(/已存在同名技能/).waitFor();
  await detail.getByText('使用此技能').click();
  assert.equal(await page.inputValue('#prompt'), '$field-notes ');
  await page.fill('#prompt','');
}

async function checkSkillCreator(page) {
  await page.locator('#new:visible, #new-mobile:visible').first().click();
  await page.locator('#greeting').waitFor();
  await page.click('#tools-toggle');
  await page.click('[data-tab=skills]');
  await page.locator('#tools-skills').getByText('创建技能', {exact: true}).click();
  const detail = page.locator('#tools-detail');
  await detail.getByText('查看技能说明').click();
  await detail.getByText(/试着说/).waitFor();
  await detail.locator('.skill-starters button').first().click();
  assert.match(await page.inputValue('#prompt'), /^\$skill-creator .*育种目标/);
  await page.fill('#prompt', '');
  await page.click('#tools-toggle');
  await page.click('[data-tab=skills]');
  await detail.getByText('使用此技能').click();
  assert.equal(await page.inputValue('#prompt'), '$skill-creator ');
  const source = '---\nname: survey-review\ntitle: 田间复核\ndescription: 复查田间调查数据\n---\n列出缺失值。\n';
  await page.fill('#prompt', '代码示例\n```skill\n' + source + '```');
  await page.click('#send');
  const actions = page.locator('.reply-done .skill-actions');
  const downloading = page.waitForEvent('download');
  await actions.getByRole('button', {name:'下载 SKILL.md'}).click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'SKILL.md');
  assert.equal(readFileSync(await download.path(), 'utf8'), source);
  await actions.getByText('导入技能').click();
  await actions.getByText('已导入').waitFor();
  await page.click('#tools-toggle');
  await page.click('[data-tab=skills]');
  await page.locator('#tools-skills').getByText('田间复核').click();
  await detail.getByText('列出缺失值。').waitFor();
  await page.click('#tools-close');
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
    await visit(page, lanUrl);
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
  await checkPluginTabs(guest, 1);
  assert.equal(await guest.locator('#tools-user').innerText(), first.user_no);
  assert.doesNotMatch(await guest.locator('#toolbox .library-head').innerText(), /Ask|Plan|Build/);
  await guest.keyboard.press('Escape');
  const leaving = guest.waitForRequest(r => r.url().endsWith('/api/leave'));
  guest.on('request', r => { if (r.url().endsWith('/api/quit')) errors.push('局域网访问请求关服'); });
  await prompt.fill('/QUIT');
  await prompt.press('Enter');
  assert.equal((await leaving).postDataJSON().page, first.page);
  assert.match(await guest.locator('#closed').innerText(), /已退出当前页面/);
  assert.equal(await guest.title(), 'SoyBuddy · 已退出');
  assert.equal(await guest.evaluate(() => localStorage.getItem('soyagent02.access')), null);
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
  assert.deepEqual(await library.locator('#library-filters button').allTextContents(), ['全部', '图片']);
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
  await library.locator('#library-filters [data-kind="image"]').click();
  assert.equal(await activeFilter.evaluate(el => getComputedStyle(el).color), accentText);
  assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.kind)), ['image', 'image']);
  await library.locator('#library-filters [data-kind="all"]').click();
  await search.fill('历史视频示例');
  assert.equal(await cards.count(), 1);
  assert.equal(await cards.first().getAttribute('data-kind'), 'video');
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

async function checkSkating(browser, url) {
  const page = await browser.newPage({viewport: {width: 1220, height: 780}, reducedMotion: 'no-preference'});
  page.setDefaultTimeout(7000);
  const pet = page.locator('#chat-pet'), input = page.locator('#prompt');
  let petRequests = 0;
  page.on('request', req => { if (new URL(req.url()).pathname === '/pet.js') petRequests++; });
  const distance = () => pet.evaluate(el =>
    el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right);
  const advance = async ms => {
    await page.clock.runFor(ms);
    return distance();
  };
  try {
    await page.clock.install();
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await input.fill('追加问题滑板');
    assert.equal(petRequests, 0);
    await page.clock.pauseAt(new Date(Date.now() + 500));
    await input.press('Enter');
    await page.locator('#chat-pet[data-skating]').waitFor();
    assert.ok(await page.locator('#pet-dock #chat-pet canvas').isVisible());
    assert.equal(petRequests, 1);

    // Compare equal intervals before foot contact, after push-off, and late in the glide.
    const before = await advance(750);
    const slow = await advance(500) - before;
    const pushed = await advance(300);
    const fast = await advance(500) - pushed;
    const coasting = await advance(1000);
    const late = await advance(500) - coasting;
    assert.ok(slow > 0 && fast > slow * 1.3 && late < fast * 0.85 && late > 0);

    await input.fill('继续');
    const returning = await advance(850);
    assert.ok(returning > 0 && returning < coasting + late, '小豆芽应滑回右侧');
    await input.fill('继续打字');
    assert.equal(await advance(1200), 0);
    assert.equal(await pet.getAttribute('data-pose'), 'listen');
    assert.equal(await input.evaluate(el => el === document.activeElement), true);
    await input.fill('');
    assert.ok(await advance(600) > 0);
    await input.fill('临时草稿');
    await advance(150);
    await input.fill('');
    assert.ok(await advance(1200) > 0, '清空草稿应取消停靠');
    await input.fill('减少动态效果');
    await page.emulateMedia({reducedMotion: 'reduce'});
    await page.locator('#chat-pet[data-pose="listen"]').waitFor();
    assert.equal(await distance(), 0);
    await input.fill('');
    assert.equal(await advance(2000), 0);
    assert.equal(await pet.getAttribute('data-pose'), 'skate');

    const pose = () => pet.getAttribute('data-pose');
    const deck = () => pet.getAttribute('data-board');
    const frame = () => pet.locator('canvas').evaluate(canvas => canvas.toDataURL());
    const tap = () => pet.evaluate(button => button.click());
    // A complete rotation includes the rare 360 flip, even in still mode.
    const tricks = new Set();
    for (let i = 0; i < 8; ++i) {
      await tap();
      tricks.add(await pose());
      const still = await frame();
      await advance(1100);
      assert.ok(await frame() === still);
      assert.equal(await distance(), 0);
    }
    for (const trick of ['ollie', 'kickflip', 'shoveIt', 'manual', 'indy', 'treFlip']) {
      assert.ok(tricks.has(trick), trick);
    }
    await advance(2500);
    assert.equal(await deck(), 'bolt');
    for (const skin of ['bean', 'sakura', 'night', 'bolt']) {
      const previous = await frame();
      await pet.press('s');
      assert.equal(await deck(), skin);
      assert.ok(await frame() !== previous);
    }
    await page.emulateMedia({reducedMotion: 'no-preference'});
    await input.fill('恢复动画');
    await input.fill('');
    await advance(250);
    const box = await pet.boundingBox();
    await page.mouse.move(box.x + 28, box.y + 28);
    const beforePress = await frame();
    await page.mouse.down();
    assert.ok(await frame() !== beforePress, '按下时立即眨眼');
    await advance(600);
    await page.mouse.up();
    assert.equal(await deck(), 'bean');
    assert.equal(await pose(), 'kickflip');
    assert.equal(await page.evaluate(() => localStorage.getItem('soyagent02.skateboard')), 'bean');
    await advance(1800);
    assert.equal(await pose(), 'skate', '长按松开后不应追加单击招式');
    // Trigger the blossom while the rear foot is planted, without interrupting the stride.
    await advance(1200);
    assert.equal(await pose(), 'skate');
    const planted = await frame();
    await tap();
    assert.ok(await frame() !== planted);
    await tap();
    await tap();
    await advance(900);
    assert.equal(await pose(), 'flowerJump');
    await advance(2500);
    await page.clock.fastForward(25000);
    await advance(5000);
    assert.equal(await pose(), 'sit');
    assert.equal(await distance(), 0);
    await page.clock.fastForward(20000);
    assert.equal(await pose(), 'nap');
    await input.fill('醒醒');
    await advance(3000);
    assert.equal(await pose(), 'listen');
    await input.fill('');
    assert.ok(await advance(600) > 0);
    await page.reload();
    await page.locator('#chat-pet[data-skating]').waitFor();
    assert.equal(await deck(), 'bean');
  } finally {
    await page.close();
  }
}

async function checkJumpLatest(browser, url) {
  const page = await browser.newPage({viewport: {width: 1160, height: 760}, locale: 'zh-CN'});
  page.setDefaultTimeout(6500);
  const button = page.getByRole('button', {name: '跳到最新消息'});
  const input = page.locator('#prompt');
  const atBottom = () => page.waitForFunction(() =>
    scrollY > 0 && document.documentElement.scrollHeight - innerHeight - scrollY <= 1);
  async function readEarlier() {
    await page.evaluate(() => window.scrollTo(0, 140));
    await button.waitFor();
    const arrow = await button.boundingBox(), form = await page.locator('#form').boundingBox();
    assert.ok(Math.abs(arrow.x + arrow.width / 2 - form.x - form.width / 2) < 1);
    assert.ok(arrow.width === arrow.height && arrow.y + arrow.height < form.y);
    assert.ok(await button.evaluate(el => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }));
  }
  try {
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    assert.ok(await button.isHidden());
    await input.fill('连续输出巡田记录');
    await input.press('Enter');
    await page.getByText('田间调查记录', {exact:true}).waitFor();
    await atBottom();
    assert.ok(await button.isHidden());
    await readEarlier();
    await page.waitForFunction(() => document.querySelector('#conversation').innerText.includes('第 5 组记录已整理'));
    assert.ok(Math.abs(await page.evaluate(() => scrollY) - 140) <= 1, '流式更新时保留阅读位置');
    await button.click();
    await atBottom();
    await page.getByText('巡田记录已全部整理。', {exact:true}).waitFor();
    await atBottom();
    assert.ok(await button.isHidden());
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setViewportSize({width:375, height:700});
    await atBottom();
    await readEarlier();
    await page.locator('#chat-pet[data-pose="sit"]').waitFor();
    await input.fill('保留草稿\n第二行');
    await readEarlier();
    await button.press('Enter');
    await atBottom();
    assert.ok(await button.isHidden());
    assert.equal(await input.inputValue(), '保留草稿\n第二行');
    await readEarlier();
    await page.click('#new-mobile');
    await page.locator('#greeting').waitFor();
    assert.ok(await button.isHidden());
  } finally {
    await page.close();
  }
}

async function checkTaskPanel(browser, url) {
  const page = await browser.newPage({viewport: {width: 1200, height: 820}, locale: 'zh-CN', reducedMotion: 'reduce'});
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const send = async text => { await page.fill('#prompt', text); await page.press('#prompt', 'Enter'); };
  const toggle = page.locator('#todo-toggle'), plan = page.locator('#todo');
  const timer = page.locator('.thinking-time');
  const change = async () => { await page.click('#more-toggle'); await page.click('#pause'); };
  try {
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    assert.deepEqual(await page.evaluate(async () => {
      const {duration} = await import('/tasks.js');
      return [0, 59999, 60000, 61000, 3599999, 3600000, 3660000, 7200000].map(duration);
    }), ['0 秒', '59 秒', '1 分钟', '1 分钟 1 秒', '59 分钟 59 秒', '1 小时', '1 小时 1 分钟', '2 小时']);
    await send('核对三块试验田的记录，整理复查建议。');
    await plan.waitFor();
    assert.equal(await page.locator('#todo-count').textContent(), '1 / 3');
    assert.equal(await plan.locator('s').evaluate(n => getComputedStyle(n).textDecorationLine), 'line-through');
    assert.match(await plan.locator('.in_progress').innerText(), /出苗率/);
    assert.equal(await page.locator('.agent-panel,.work-pulse').count(), 0);
    assert.ok(await page.evaluate(() => {
      const style = selector => getComputedStyle(document.querySelector(selector));
      const accent = style(':root').accentColor;
      const done = style('#todo .completed .todo-marker');
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.fillStyle = style('#todo').backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const alpha = ctx.getImageData(0, 0, 1, 1).data[3] / 255;
      return done.backgroundColor === accent && done.borderTopColor === accent &&
        done.color === style(':root').backgroundColor &&
        style('#todo-track span').backgroundColor === accent &&
        style('#todo .in_progress .todo-marker').borderTopColor === accent &&
        style('#todo .pending .todo-marker').borderTopColor === style('#todo-count').color &&
        Math.abs(alpha - .6) < .005 && style('#todo').opacity === '1' &&
        style('#todo-list').opacity === '1' && style('.input-area').backgroundColor === 'rgba(0, 0, 0, 0)';
    }), '清单图标、进度条和浮窗应跟随聊天主题');
    await toggle.click();
    assert.ok(await page.locator('#todo-list').isHidden());
    await toggle.click();
    for (const width of [1200, 390, 320, 1200]) {
      await page.setViewportSize({width, height: width === 320 ? 690 : 820});
      assert.ok(await page.evaluate(() => {
        const rect = sel => document.querySelector(sel).getBoundingClientRect();
        return document.documentElement.scrollWidth <= innerWidth &&
          rect('#todo').bottom <= rect('#form').top && rect('#form').bottom <= innerHeight &&
          [...document.querySelectorAll('#todo-list, #form')].every(n => n.scrollWidth <= n.clientWidth + 1);
      }), '任务面板错位，宽度 ' + width);
    }
    await page.click('#new');
    await plan.waitFor({state:'hidden'});
    await page.locator('#history button').filter({hasText:'核对三块'}).first().click();
    await plan.waitFor();
    await change();
    const pause = page.locator('.reply-note').filter({hasText:'已暂停'});
    await pause.waitFor();
    const paused = await timer.innerText();
    await page.reload();
    await plan.waitFor();
    await pause.waitFor();
    assert.equal(await timer.innerText(), paused);
    await change();
    await page.locator('.phase-status').filter({hasText:'思考中'}).waitFor();
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 3600000;
    });
    await page.locator('.thinking-time').filter({hasText: '1 小时'}).waitFor();
    assert.equal(await page.locator('.agent-panel,.work-pulse').count(), 0);
    await page.click('#stop');
    await plan.waitFor({state:'hidden'});
    await page.click('#new');
    await page.locator('#greeting').waitFor();
    await send('更新任务清单');
    await page.locator('#todo-count').filter({hasText:'2 / 3'}).waitFor();
    assert.equal(await plan.locator('s').count(), 2);
    await plan.waitFor({state:'hidden'});
    await page.getByText('已复查三块试验田。').waitFor();
    await page.reload();
    await page.getByText('已复查三块试验田。').waitFor();
    assert.ok(await plan.isHidden());
    await page.click('#new');
    await page.locator('#greeting').waitFor();
    await page.setViewportSize({width: 320, height: 690});
    await send('长清单');
    await plan.waitFor();
    await page.reload();
    await plan.waitFor();
    const list = page.locator('#todo-list');
    assert.equal(await list.locator('s').count(), 20);
    assert.equal(await list.locator('.todo-text span').count(), 0);
    assert.ok(await list.evaluate(n => n.scrollTop > 0 && n.scrollWidth <= n.clientWidth + 1));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await list.evaluate(n => n.scrollTop = 0);
    await page.waitForResponse('**/api/open');
    await page.waitForTimeout(100);
    assert.equal(await list.evaluate(n => n.scrollTop), 0);
    await page.click('#stop');
    await plan.waitFor({state:'hidden'});
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function checkQuestionQueue(browser, url) {
  const page = await browser.newPage({viewport: {width: 1150, height: 860}, locale: 'zh-CN', reducedMotion: 'reduce'});
  page.setDefaultTimeout(7000);
  const input = page.locator('#prompt'), rows = page.locator('.queued-question');
  const send = async text => { await input.fill(text); await input.press('Enter'); };
  try {
    await visit(page, url);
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
    for (const width of [1150, 761, 541, 540, 390, 320]) {
      await page.setViewportSize({width, height: 860});
      const metrics = await page.locator('#send').evaluate(button => {
        const box = button.getBoundingClientRect(), label = button.querySelector('#queue-label').getBoundingClientRect();
        const style = getComputedStyle(button);
        return {radius: style.borderTopLeftRadius, height: box.height, width: box.width,
          centered: Math.abs(label.y + label.height / 2 - box.y - box.height / 2) < 1,
          inset: box.right - label.right, fits: button.scrollWidth <= button.clientWidth};
      });
      assert.equal(metrics.radius, metrics.height / 2 + 'px');
      assert.ok(metrics.width > metrics.height && metrics.centered && metrics.inset >= 10 && metrics.fits);
    }
    await page.setViewportSize({width: 1150, height: 860});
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

async function checkPredictionSpace(browser, url) {
  const prediction = '请详细说明。';
  for (const mobile of [true, false]) {
    const page = await browser.newPage({
      viewport: {width: mobile ? 390 : 1200, height: 800}, isMobile: mobile, hasTouch: mobile,
    });
    page.setDefaultTimeout(5000);
    const input = page.locator('#prompt');
    let posts = 0;
    page.on('request', r => { if (r.url().endsWith('/chat')) posts++; });
    await page.route('**/api/predict', route => route.fulfill({json: {message: prediction}}));
    async function suggest() {
      await input.fill('表格示例');
      await input.press('Enter');
      await page.locator('#prompt.predicting').waitFor();
      await input.focus();
    }
    try {
      await visit(page, url);
      await page.locator('#effort-toggle:enabled').waitFor();
      await suggest();
      if (!mobile) {
        assert.equal(await input.getAttribute('aria-keyshortcuts'), 'Tab');
        await page.setViewportSize({width: 600, height: 800});
        await input.press('Space');
        assert.equal(await input.inputValue(), ' ');
        await input.fill('');
        await input.press('Tab');
        assert.equal(await input.inputValue(), prediction);
        continue;
      }
      assert.equal(await page.locator('#fill-prediction').count(), 0);
      assert.match(await input.getAttribute('aria-keyshortcuts'), /Space/);
      await input.dispatchEvent('compositionstart');
      await page.keyboard.insertText(' ');
      assert.equal(await input.inputValue(), ' ');
      await input.dispatchEvent('compositionend');
      await input.fill('已有草稿');
      await input.press('Space');
      assert.equal(await input.inputValue(), '已有草稿 ');
      await input.fill('');
      await input.press('Space');
      assert.equal(await input.inputValue(), prediction);
      assert.equal(posts, 1);
      await suggest();
      // Text insertion without a keydown, as on a software keyboard.
      await page.keyboard.insertText(' ');
      assert.equal(await input.inputValue(), prediction);
      assert.ok(await input.evaluate(el => el.selectionStart === el.value.length));
      assert.equal(posts, 2);
      await suggest();
      await input.evaluate(el => {
        const init = {inputType:'insertText', data:' ', bubbles:true, cancelable:false};
        el.dispatchEvent(new InputEvent('beforeinput', init));
        el.value = ' ';
        el.dispatchEvent(new InputEvent('input', init));
      });
      assert.equal(await input.inputValue(), prediction);
      assert.equal(posts, 3);
      await input.fill('');
      await input.press('Space');
      assert.equal(await input.inputValue(), ' ');
    } finally {
      await page.close();
    }
  }
}

async function checkPredictions(browser, url) {
  const page = await browser.newPage({viewport: {width: 375, height: 750}, isMobile: true, hasTouch: true, reducedMotion: 'reduce'});
  page.setDefaultTimeout(5000);
  const errors = [], submissions = [], requests = [];
  const prediction = '请解释上表中各地块的单产差异，并列出下一次巡田应该重点观察的项目。';
  const followup = '可以再详细解释一下吗？';
  const input = page.locator('#prompt'), ghost = page.locator('#prompt.predicting');
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', r => { if (r.url().endsWith('/chat')) submissions.push(r.postDataJSON()); });
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route('**/api/predict', async route => {
    const count = requests.push(route.request().postDataJSON());
    if (count === 3) await delayed;
    await route.fulfill({json: {message: count === 2 ? followup : prediction}});
  });
  async function send(prompt) {
    await input.fill(prompt);
    await input.press('Enter');
  }
  try {
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await input.fill('表格示例');
    assert.equal(requests.length, 0);
    assert.equal(await ghost.count(), 0);
    await input.press('Enter');
    await ghost.waitFor();
    assert.equal(await input.getAttribute('placeholder'), prediction);
    assert.deepEqual(await page.locator('.reply-controls button:visible').evaluateAll(buttons => buttons.map(b => b.id)), ['send']);
    assert.equal(await input.inputValue(), '');
    assert.ok(await page.locator('#send').isDisabled());
    assert.equal(requests.length, 1);
    assert.deepEqual(Object.keys(requests[0]).sort(), ['chat', 'message']);
    assert.equal(requests[0].chat, submissions[0].chat);
    assert.equal(await input.evaluate(el => getComputedStyle(el, '::placeholder').color), 'rgb(170, 169, 164)');
    assert.ok(await input.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
    await input.tap();
    await input.press('Enter');
    await input.press('Shift+Tab');
    assert.equal(await input.inputValue(), '');
    assert.equal(submissions.length, 1);
    await input.tap();
    await input.press('Space');
    assert.ok(await input.evaluate(el => el === document.activeElement && el.selectionStart === el.value.length));
    assert.equal(await input.inputValue(), prediction);
    assert.equal(submissions.length, 1);
    assert.ok(await page.locator('#send').isEnabled());
    assert.equal(await ghost.count(), 0);
    await input.fill('');
    assert.equal(await ghost.count(), 0, '采纳后清空不再显示');
    await send('画一张豆苗插画');
    await page.locator('.assistant.reply-done .generated-media').waitFor();
    assert.equal(requests.length, 1);
    assert.equal(await ghost.count(), 0);
    await send('表格示例');
    await ghost.waitFor();
    assert.equal(await input.getAttribute('placeholder'), followup);
    assert.equal(await input.inputValue(), '');
    await input.press('Escape');
    assert.equal(await input.getAttribute('placeholder'), '输入消息…');
    const next = page.waitForRequest('**/api/predict');
    await send('表格示例');
    await next;
    await input.fill('我自己的草稿');
    release();
    await input.press('Tab');
    assert.equal(await input.inputValue(), '我自己的草稿');
    assert.equal(await ghost.count(), 0);
    await input.fill('');
    await ghost.waitFor();
    assert.equal(await input.getAttribute('placeholder'), prediction);
    assert.equal(requests.length, 3);
    await send('表格示例');
    await ghost.waitFor();
    await input.fill('直接打字');
    assert.equal(await input.inputValue(), '直接打字');
    assert.equal(await ghost.count(), 0);
    await input.fill('');
    await ghost.waitFor();
    await input.dispatchEvent('compositionstart');
    assert.equal(await ghost.count(), 0);
    await input.dispatchEvent('compositionend');
    await ghost.waitFor();
    assert.equal(await input.getAttribute('placeholder'), prediction);
    assert.equal(await input.inputValue(), '');
    assert.ok(await page.locator('#send').isDisabled());
    await input.press('Tab');
    assert.equal(await input.inputValue(), prediction);
    assert.equal(requests.length, 4);
    assert.equal(submissions.length, 5);
    await send('表格示例');
    await ghost.waitFor();
    await page.locator('#image-files').setInputFiles(join(fixtures, 'pattern-0.png'));
    assert.equal(await ghost.count(), 0);
    await input.press('Tab');
    assert.equal(await input.inputValue(), '');
    await page.click('#new-mobile');
    await page.locator('#greeting').waitFor();
    assert.equal(await ghost.count(), 0);
    await send('只追问');
    await page.locator('#clarify:not([inert])').waitFor();
    assert.equal(await ghost.count(), 0);
    assert.equal(requests.length, 5);
    await send('成本');
    await ghost.waitFor();
    assert.equal(requests.length, 6);
    await page.setViewportSize({width: 320, height: 640});
    await input.fill('/mo');
    await page.locator('.completion-row').first().tap();
    assert.equal(await input.inputValue(), '/mode ');
    const draft = '画一张清晨的豆苗插画';
    await input.fill(draft);
    await page.waitForTimeout(900);
    await input.press('Space');
    assert.equal(await input.inputValue(), draft + ' ');
    assert.ok(await page.locator('#completions').isHidden());
    assert.deepEqual(errors, []);
  } finally {
    release();
    await page.close();
  }
}

async function checkMessageActions(browser, url) {
  const page = await browser.newPage({viewport: {width: 1180, height: 820}, reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write']});
  page.setDefaultTimeout(6500);
  const errors = [], posts = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', r => {
    if (r.url().endsWith('/chat')) posts.push(r.postDataJSON());
    if (r.url().endsWith('/api/image-prompt')) errors.push('草稿不应上传');
  });
  const input = page.locator('#prompt');
  const draft = '画一张水彩豆苗\n保留原文 <春耕>';
  const cards = page.locator('#library-grid .library-card');
  const send = async text => {
    const count = await page.locator('.assistant').count();
    await input.fill(text);
    await input.press('Enter');
    await page.locator('.assistant.reply-done').nth(count).waitFor();
  };
  const openLibrary = async () => {
    await page.click('#more-toggle');
    await page.click('#add-library');
    await page.locator('#library[open]').waitFor();
  };
  try {
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    await openLibrary();
    await page.getByText('还没有生成的资料').waitFor();
    await page.keyboard.press('Escape');
    await input.fill(draft);
    await page.waitForTimeout(900);
    await input.press('Tab');
    assert.equal(await input.inputValue(), draft);
    assert.equal(posts.length, 0);
    assert.deepEqual(errors, []);
    await send(draft);
    await send('画一张黄豆');
    await send('历史视频示例');
    await input.fill('用图二的配色改图一');
    await openLibrary();
    await cards.nth(2).waitFor();
    await cards.nth(2).click();
    await page.fill('#library-search', '黄豆');
    await cards.first().click();
    await page.fill('#library-search', '');
    assert.deepEqual(await cards.locator('.library-order').allTextContents(), ['2', '1']);
    const order = (await cards.evaluateAll(els => els.map(el => el.dataset.file))).slice(1).reverse();
    await page.click('#library-attach');
    await page.locator('#prompt:focus').waitFor();
    assert.equal(await input.inputValue(), '用图二的配色改图一');
    const tray = page.locator('#attachments img');
    assert.equal(await tray.count(), 2);
    await tray.first().click();
    await page.locator('#image-viewer[open] img').evaluate(img => img.decode());
    await page.keyboard.press('Escape');
    await input.press('Enter');
    await page.locator('.assistant.reply-done').nth(3).waitFor();
    assert.deepEqual(posts.at(-1).images, order.map(library => ({library})));
    assert.equal(await page.locator('.message-images img').count(), 2);
    await page.setViewportSize({width: 375, height: 744});
    await openLibrary();
    await cards.first().click();
    const player = page.locator('#library-preview video');
    await player.evaluate(v => v.play());
    await page.waitForFunction(() => document.querySelector('#library-preview video').currentTime > 0);
    await page.click('#library-use');
    await tray.first().evaluate(img => img.decode());
    await page.click('#attachments .icon');
    await input.fill('待发草稿');
    const user = page.locator('.user').last();
    const actions = user.locator('.user-actions');
    const actionsVisible = () => actions.evaluate(el => getComputedStyle(el).opacity === '1');
    await page.mouse.move(4, 4);
    await user.scrollIntoViewIfNeeded();
    const resting = await user.boundingBox();
    assert.equal(await actionsVisible(), false);
    await user.locator('.user-bubble').hover();
    assert.equal(await actionsVisible(), true);
    assert.deepEqual(await user.boundingBox(), resting);
    await user.getByLabel('复制消息').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '用图二的配色改图一');
    assert.ok(await user.evaluate(el => {
      const [bubble, copy, edit] = [...el.querySelectorAll('.user-bubble, .user-actions button')].map(b => b.getBoundingClientRect());
      return copy.y >= bubble.bottom && copy.right <= edit.left && Math.abs(edit.right - bubble.right) < 1;
    }));
    await page.mouse.move(4, 4);
    assert.equal(await actionsVisible(), false);
    await user.locator('.user-bubble').hover();
    const field = user.getByLabel('编辑消息内容');
    await user.getByLabel('编辑消息', {exact: true}).click();
    await field.fill('不保存');
    await field.press('Escape');
    assert.equal(await input.inputValue(), '待发草稿');
    assert.equal(posts.length, 4);
    await user.locator('.user-bubble').hover();
    await user.getByLabel('编辑消息', {exact: true}).click();
    assert.equal(await field.inputValue(), '用图二的配色改图一');
    await field.fill('只分析图一');
    await user.getByText('重新发送').click();
    await user.getByText('只分析图一').waitFor();
    assert.ok(posts.at(-1).edit);
    assert.equal(await page.locator('.user').count(), 4);
    await page.setViewportSize({width: 1150, height: 810});
    await page.click('.thread:not(.current) .select');
    await user.getByText('用图二的配色改图一').waitFor();
    assert.equal(await input.inputValue(), '待发草稿');
    await page.click('.thread:not(.current) .select');
    await user.getByText('只分析图一').waitFor();
    await page.reload();
    await user.getByText('只分析图一').waitFor();
    await page.locator('.message-images img').last().evaluate(img => img.decode());
    await page.locator('.generated-media img').first().evaluate(img => img.decode());
    await page.locator('#image-files').setInputFiles(join(fixtures, 'pattern-0.png'));
    await send('');
    await user.locator('.user-bubble').hover();
    await user.getByLabel('复制消息').click();
    await page.waitForFunction(async () => (await navigator.clipboard.read())[0]?.types.includes('image/png'));
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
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
    assert.ok(lanUrl?.startsWith('http://localhost:') && !lanUrl.includes('#'));
    serverCode = (await links.next()).value;
    assert.match(serverCode, /^[1-9][0-9]{3}$/);
    browser = await chromium.launch(process.env.CHROME_PATH ?
      { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
    await checkGlass(browser, lanUrl);
    await checkContext(browser, lanUrl);
    await checkMeterLayout(browser, lanUrl);
    await checkTaskPanel(browser, lanUrl);
    await checkLongActivity(browser, lanUrl);
    await checkMathAndPictures(browser, lanUrl);
    await checkPredictionSpace(browser, lanUrl);
    await checkPredictions(browser, lanUrl);
    await checkMessageActions(browser, lanUrl);
    await checkJumpLatest(browser, lanUrl);
    await checkWelcome(browser, lanUrl);
    await checkHomeDrop(browser, url);
    await checkSkating(browser, lanUrl);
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
    await visit(page, url);
    await page.locator('#effort-toggle:enabled').waitFor();
    const reopened = await browser.newPage({storageState: await page.context().storageState()});
    await reopened.goto(new URL(url).origin);
    await reopened.locator('#effort-toggle:enabled').waitFor({timeout: 5000});
    await reopened.close();
    await checkFonts(page);
    const tools = page.locator('#tools-toggle');
    const toolbox = page.locator('#toolbox');
    const detail = toolbox.locator('#tools-detail');
    const custom = toolbox.locator('#tools-local .tool-group').filter({ hasText: '自定义工具' });
    const operations = toolbox.locator('#tools-local .tool-group').filter({ hasText: '本地操作' });
    const mcp = page.locator('#tools-mcp');
    const sidebar = page.locator('#sidebar');
    const grip = page.getByRole('separator', { name: '调整侧栏宽度' });
    assert.ok(await sidebar.evaluate(el => {
      const style = getComputedStyle(el);
      return style.backdropFilter.includes('blur') && style.backgroundColor.startsWith('rgba(');
    }));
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
    assert.ok(await page.locator('.welcome img.brand-logo').isVisible());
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
    assert.equal(await tools.innerText(), '插件系统');
    assert.equal(await sidebar.getByRole('button', {name: '插件系统', exact: true}).getAttribute('id'), 'tools-toggle');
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
    await mcp.getByText('使用中', {exact: true}).waitFor();
    await checkToolboxLayout();
    assert.equal(await tools.getAttribute('aria-expanded'), 'true');
    assert.doesNotMatch(await page.locator('#toolbox .library-head').innerText(), /Ask|Plan|Build/);
    assert.equal(await page.locator('#mode-toggle').innerText(), 'Ask');
    await checkPluginTabs(page, 2);
    assert.deepEqual(await mcp.locator('.tool-name').allTextContents(), ['Exa', 'Tavily', 'AnySearch']);
    assert.deepEqual(await mcp.locator('.tool-count').allTextContents(), ['2', '2', '2']);
    assert.equal(await detail.locator('li').count(), 2);
    assert.equal(await detail.locator('[role=switch], code').count(), 0);
    assert.deepEqual(await detail.locator('li').allTextContents(), ['网页搜索', '读取网页']);
    const refreshed = page.waitForResponse(response => response.url().endsWith('/api/mcp'));
    await page.locator('#tools-refresh').click();
    assert.equal((await refreshed).status(), 200);
    assert.ok(!('online' in await (await refreshed).json()));
    assert.doesNotMatch(await mcp.innerText(), /在线\s*\d+\s*人/);
    await tab('local');
    assert.equal(await custom.locator('.tool-count').innerText(), '5');
    assert.equal(await custom.locator('.tool-status').count(), 0);
    assert.match(await detail.locator('.media-presets h4').innerText(), /图片生成预设/);
    assert.equal(await operations.locator('.tool-status').count(), 0);
    assert.deepEqual(await detail.locator('li:visible').allTextContents(),
      ['图片生成', '图片展示', '表格展示', '任务清单', '实况照片转换']);
    assert.match(await detail.innerText(), /任务清单/);
    assert.doesNotMatch(await detail.innerText(), /子智能体|subagent/);
    assert.equal(await detail.locator('#preset-video, #preset-duration').count(), 0);
    assert.equal(await detail.locator('#preset-image :checked').inputValue(), '2K');
    assert.equal(await detail.locator('#preset-ratio :checked').inputValue(), 'auto');
    assert.equal(await detail.locator('#preset-ratio input').count(), 8);
    assert.equal(await detail.locator('#preset-style, .preset-styles').count(), 0);
    await detail.locator('#preset-image [value="1K"]').check();
    await detail.locator('#preset-ratio [value="9:16"]').check();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('soyagent02.ming'))),
      {image: '1K', ratio: '9:16'});
    // An older browser may still have a saved style. Keep only the dimensions on reload.
    await page.evaluate(() => localStorage.setItem('soyagent02.ming',
      JSON.stringify({image: '1K', ratio: '9:16', style: '手绘科普'})));
    await operations.click();
    assert.deepEqual(await detail.locator('li:visible').allTextContents(),
      ['查看目录', '读取文件', '查找文件', '搜索文件', '写入文件', '编辑文件', '执行命令']);
    assert.equal(await detail.getByText(/查询天气|计算/).count(), 0);
    assert.equal(await custom.getAttribute('aria-expanded'), 'false');
    assert.doesNotMatch(await detail.innerText(), /Ask|Plan|Build|只读|可读写/);
    assert.equal(await detail.locator('[aria-disabled=true]').count(), 3);
    assert.deepEqual(await detail.locator('.restricted').allTextContents(), ['写入文件', '编辑文件', '执行命令']);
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
    assert.deepEqual(await page.locator('#more-panel button:visible').allTextContents(), ['添加图片', '引用资料空间', '引用本地文件']);
    assert.equal(await page.locator('#media-settings').count(), 0);
    await page.click('#more-toggle');
    await tools.click();
    await tab('local');
    assert.equal(await detail.locator('#preset-image :checked').inputValue(), '1K');
    assert.equal(await detail.locator('#preset-ratio :checked').inputValue(), '9:16');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('soyagent02.ming'))),
      {image: '1K', ratio: '9:16'});
    await detail.locator('#preset-image [value="2K"]').check();
    await detail.locator('#preset-ratio [value="auto"]').check();
    await page.click('#tools-close');
    assert.equal(await page.locator('#web-toggle, #form [data-icon="globe"]').count(), 0);
    await tools.click();
    const exa = mcp.locator('.tool-group').filter({hasText: 'Exa'});
    await exa.getByText('使用中', {exact:true}).waitFor();
    await exa.press('ArrowRight');
    assert.deepEqual(await detail.locator('li:visible').allTextContents(), ['网页搜索', '读取网页']);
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
    assert.doesNotMatch(await page.locator('#toolbox .library-head').innerText(), /Ask|Plan|Build/);
    assert.equal(await page.locator('#mode-toggle').innerText(), 'Build');
    await tab('local');
    assert.equal(await operations.locator('.tool-status').count(), 0);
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
    await checkPluginTabs(page, 2);
    await tab('local');
    await operations.click();
    await checkToolboxLayout();
    await page.locator('#tools-back').click();
    await custom.click();
    await page.keyboard.press('Escape');
    await tab('mcp');
    await mcp.locator('.tool-name').filter({hasText:'Exa'}).click();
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
    await checkSettings(page);
    const model = page.locator('#model'), effort = page.locator('#effort');
    assert.equal(await page.locator('#model-toggle, #model-panel').count(), 0);
    assert.equal(await model.textContent(), 'DeepSeek-V4.1-Flash-1214');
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
    await page.click('#effort-toggle');
    await page.click('[data-model=deepseek-v4-pro]');
    assert.equal(await model.textContent(), 'DeepSeek-V4-Pro-0813');
    assert.equal(await page.locator('#effort-value').textContent(), 'High');
    await runCommand('/effort low');
    await page.reload();
    await page.locator('#effort-toggle:enabled').waitFor();
    assert.equal(await model.textContent(), 'DeepSeek-V4-Pro-0813');
    assert.equal(await page.locator('#effort-value').textContent(), 'Low');
    await runCommand('/model DeepSeek-V4.1-Flash-1214');
    assert.equal(await model.textContent(), 'DeepSeek-V4.1-Flash-1214');
    assert.equal(await page.locator('#effort-value').textContent(), 'Max');
    await page.evaluate(() => localStorage.setItem('soyagent02.model', 'qwen4-35b-a3b'));
    await page.reload();
    await page.locator('#effort-toggle:enabled').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('soyagent02.model')), 'deepseek-flash');
    await page.setViewportSize({ width: 375, height: 800 });
    assert.equal(await page.locator('#model-short').innerText(), 'V4.1 Flash');
    await page.setViewportSize({ width: 1140, height: 920 });
    await runCommand('/model unavailable');
    assert.equal(await model.textContent(), 'DeepSeek-V4.1-Flash-1214');
    assert.match(await page.locator('#toast').innerText(), /可选值为 DeepSeek-V4.1-Flash-1214 \| DeepSeek-V4-Pro-0813/);

    const input = page.locator('#prompt');
    const completions = page.locator('#completions');
    const options = completions.getByRole('option');
    await input.fill('/');
    await completions.waitFor();
    assert.deepEqual(await options.locator('.completion-name').allTextContents(),
      ['/mode', '/model', '/effort', '/clear', '/quit']);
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
    assert.deepEqual(await options.locator('.completion-name').allTextContents(), ['Ask', 'Plan', 'Build']);
    await input.press('ArrowUp');
    await input.press('Enter');
    assert.equal(await input.inputValue(), '/mode Build');
    await input.press('Enter');
    assert.equal(await page.locator('#toast').innerText(), '当前权限模式 Build');
    await input.fill('/mode as');
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/mode Ask');
    await input.press('Enter');
    assert.equal(await page.locator('#toast').innerText(), '当前权限模式 Ask');
    await input.fill('/q');
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/quit');
    await input.fill('/effort ');
    assert.deepEqual(await options.locator('.completion-name').allTextContents(), ['off','low','high','max']);
    await input.fill('/model ');
    assert.deepEqual(await options.locator('.completion-name').allTextContents(), ['DeepSeek-V4.1-Flash-1214','DeepSeek-V4-Pro-0813']);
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
    await page.locator('#context-ring').hover();
    assert.equal(await page.locator('#context-percent').innerText(), '2.1%');
    assert.match(await page.locator('#context-tokens').innerText(), /21\.7k \/ 1024k/);
    await input.fill('');
    // 通过服务器终端下发的四位验证码进入访客会话。
    const lan = await browser.newPage({viewport: {width: 375, height: 812}, locale: 'zh-CN', reducedMotion: 'reduce'});
    lan.setDefaultTimeout(7000);
    lan.on('pageerror', error => errors.push(error.stack || error.message));
    await visit(lan, lanUrl);
    await lan.locator('#effort-toggle:enabled').waitFor();
    await checkFonts(lan);
    assert.equal(await lan.locator('#mode-toggle:disabled').innerText(), 'Ask');
    assert.equal(await lan.locator('#mode-panel button').count(), 0);
    await lan.click('#more-toggle');
    assert.deepEqual(await lan.locator('#more-panel button:visible').allTextContents(), ['添加图片', '引用资料空间']);
    await lan.click('#more-toggle');
    await lan.evaluate(() => localStorage.setItem('soyagent02.kling', JSON.stringify({image:'8K', video:'480P', duration:5})));
    await lan.reload();
    await lan.locator('#effort-toggle:enabled').waitFor();
    await lan.getByRole('button', {name: '打开侧栏'}).click();
    await lan.locator('#tools-toggle').click();
    await checkPluginTabs(lan, 1);
    assert.ok(await lan.locator('#providers-toggle').isHidden());
    await lan.click('[data-tab=skills]');
    assert.equal(await lan.locator('#tools-skills .tool-name').innerText(), '创建技能');
    assert.equal(await lan.locator('.skill-import').count(), 0);
    await lan.click('[data-tab=mcp]');
    await lan.locator('#tools-mcp .tool-group').first().click();
    assert.equal(await lan.locator('.key-editor').count(), 0);
    await lan.click('#tools-back');
    assert.ok(await lan.locator('#tools-detail').isHidden());
    await lan.click('[data-tab=local]');
    assert.equal(await lan.locator('#tools-local .tool-group').count(), 1);
    await lan.locator('#tools-local .tool-group').click();
    assert.deepEqual(await lan.locator('#tools-detail li').allTextContents(),
      ['图片生成', '图片展示', '表格展示', '任务清单', '实况照片转换']);
    assert.equal(await lan.locator('#preset-image :checked').inputValue(), '2K');
    assert.equal(await lan.locator('#preset-style, .preset-styles').count(), 0);
    assert.ok(await lan.locator('#tools-detail .tools-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await lan.locator('#tools-back').click();
    await lan.click('[data-tab=mcp]');
    assert.deepEqual(await lan.locator('#tools-mcp .tool-name').allTextContents(), ['Exa', 'Tavily', 'AnySearch']);
    await lan.locator('#tools-mcp .tool-group').filter({hasText: 'Exa'}).click();
    assert.equal(await lan.locator('.notion-login').count(), 0);
    assert.equal(await lan.getByRole('switch').count(), 0);
    assert.deepEqual(await lan.locator('#tools-detail li').allTextContents(), ['网页搜索', '读取网页']);
    await lan.keyboard.press('Escape');
    await lan.keyboard.press('Escape');
    await lan.keyboard.press('Escape');
    assert.equal(await lan.locator('#starters, #media-dialog').count(), 0);
    for (const [prompt, tag, label] of [['画一张豆荚', 'img', '下载图片'], ['历史视频示例', 'video', '下载视频']]) {
      if (tag === 'video') {
        await lan.locator('#new-mobile').click();
        await lan.locator('#greeting').waitFor();
      }
      await lan.locator('#prompt').fill(prompt);
      await lan.locator('#send').click();
      const output = lan.locator('.generated-media ' + tag);
      await output.waitFor();
      assert.equal(await lan.locator('.generated-media figcaption span').innerText(),
        tag === 'img' ? 'Ming-Image-0.2-Design' : 'Kling 4.5 Preview');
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
    const photo = readFileSync(join(fixtures, 'photo.heic'));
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
    assert.ok(await page.locator('#greeting').isHidden());
    await aligned();
    const payload = (await chat).postDataJSON();
    assert.equal(Object.hasOwn(payload, 'web'), false);
    assert.equal(payload.model, 'deepseek-flash');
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
    await page.locator('#image-files').setInputFiles(join(fixtures, 'pattern-0.png'));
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
    assert.deepEqual((await followUp).postDataJSON().preset, {image:'2K', ratio:'auto'});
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
    await submit('历史视频示例');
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
    await page.locator('.activity-title[role=status]').filter({hasText:'百灵服务繁忙，自动重试 1 次'}).waitFor();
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
    await checkSkillCreator(page);
    await checkModes(browser, url);
    await checkPlan(browser, url);
    await checkExit(browser, page, lanUrl, errors);
    assert.deepEqual(errors, []);
    console.log('Chrome checks passed for greetings, fonts, completions, permissions, context, the toolbox, chat, code highlighting and copy, iPhone photos, media downloads, playback, library and history.');
  } finally {
    await browser?.close();
    server.kill();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
