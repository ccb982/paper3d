// WEB_URL=http://127.0.0.1:5274/ node tools/_probe-web-walk-cycle.mjs 3009 2
// 省略 WEB_URL 则从 npm run build 产物启动本地预览。可用 WEB_CHROME 指定 Chrome。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';

const seed = Number(process.argv[2] ?? 1);
const batches = Number(process.argv[3] ?? 2);
if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(batches) || batches < 1) throw Error('需要整数种子和正整数批数');
const chrome = process.env.WEB_CHROME || [
  join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(p => existsSync(p));
if (!chrome) throw Error('请设置 WEB_CHROME');
const server = process.env.WEB_URL ? null : await preview({ preview: { host: '127.0.0.1', port: 5374, open: false }, logLevel: 'error' });
let browser;
try {
  const url = new URL(process.env.WEB_URL ?? server.resolvedUrls.local[0]);
  url.searchParams.set('seed', String(seed));
  url.searchParams.set('terrainSeed', '3009');
  url.searchParams.set('chase', '0');
  const errors = [];
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 600000 * batches,
    defaultViewport: { width: 720, height: 540 },
    args: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.bringToFront();
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => globalThis.__FREE_ARC_STATE?.().active, { timeout: 90000 });
  const result = await page.evaluate(async (batches) => {
    const g = globalThis, sim = g.__SQC_RISE_WORLD;
    const state = () => g.__FREE_ARC_STATE();
    const next = () => new Promise(resolve => requestAnimationFrame(resolve));
    const click = selector => document.querySelector(selector).click();
    const check = (v, msg) => {
      if (!v) throw Error(msg + ' t=' + sim.clock.toFixed(3) + ' ' + JSON.stringify(state()).slice(0, 360));
    };
    const wait = async (test, limit) => {
      const t = sim.clock;
      while (!test()) {
        check(state().y >= .82 && sim.clock - t < limit, '动作未完成');
        await next();
      }
    };
    const initial = state();
    const plans = [], rows = [], commands = [];
    // 每次抬脚时将两次重心位置之差投影到身体前方，排除左右换重造成的路程虚增。
    let position = initial, travel = 0;
    const advance = x => {
      travel += (x.x - position.x) * Math.cos(x.yaw) - (x.z - position.z) * Math.sin(x.yaw);
      position = x;
    };
    const summaryText = () => document.querySelector('#walk-summary').textContent;
    let lastMode, preps = 0, swings = 0, low = 2, t0 = sim.clock;
    let sawTransfer = false;
    check(initial.continuous && !g.__CHASE_API.state().enabled, '启动模式错误');
    while (state().batch < batches) {
      const x = state(), mode = g.__SQC_FAST_WALK?.mode;
      check(x.id === initial.id && x.active && x.y >= .82, '中断或失衡');
      check(sim.clock - t0 < 185 * batches, '超时');
      if (x.batch === plans.length) plans.push(x.planSteps);
      if (mode !== lastMode) {
        if (mode === 'prep') preps++;
        if (mode === 'swing') {
          check(x.totalCompleted === swings && x.segmentRemaining > 0, '抬脚前一步尚未闭合或已跳段');
          commands.push(x.stepDelta);
          advance(x);
          swings++;
        }
        check(mode !== 'hold', '批次内意外停步');
        lastMode = mode;
      }
      const c = g.__SQC_TURN_CYCLE?.last;
      if (c && c.index === rows.length) rows.push(c);
      low = Math.min(low, x.y);
      check(x.totalCompleted === rows.length && x.planSteps - x.completed === x.remainSteps, '计数异常');
      if (g.__SQC_TURN_CYCLE) {
        const { contacts, cycles } = g.__SQC_TURN_CYCLE;
        check(g.__SQC_WALK_STATE.stepCount === rows.length && cycles === rows.length
          && (contacts === cycles || contacts === cycles + 1), '触地数与闭合数混用');
        if (contacts > cycles && !sawTransfer) {
          check(summaryText().includes('已落地') && summaryText().includes(`累计 ${cycles} 步`), '接重期间面板提前记步');
          sawTransfer = true;
        }
      }
      await next();
    }
    const last = g.__SQC_TURN_CYCLE.last;
    if (last.index === rows.length) rows.push(last);
    const count = plans.reduce((a, b) => a + b, 0);
    check(preps === 1 && swings === count && count === rows.length && state().totalCompleted === count, '跨批次重启或跳步');
    check(rows.every((r, i) => r.index === i && r.stance !== rows[i - 1]?.stance && !r.stopped
      && r.stepYaw === commands[i] && r.swingTime > 0 && r.loadTime > 0
      && r.landingError <= .10 && Math.abs(r.yawError) <= .22 && r.xcomMargin >= 0), '闭合残差异常');
    const window = rows.slice(-10);
    const seconds = window.reduce((t, c) => t + c.swingTime + c.loadTime, 0);
    const recentSpeed = window.reduce((d, c) => d + c.forwardTravel, 0) / seconds;
    const recentLength = recentSpeed * seconds / window.length;
    const stepLength = rows.reduce((d, c) => d + c.forwardTravel, 0) / count;
    const cadence = 60 * count / rows.reduce((t, c) => t + c.swingTime + c.loadTime, 0);
    check(Math.abs(state().pace.cadence - 600 / seconds) < 1e-8, '最近十步步频累计错误');
    check(state().pace.steps === 10 && Math.abs(state().pace.speed - recentSpeed) < 1e-8, '最近十步速度累计错误');
    check(Math.abs(state().pace.stepLength - recentLength) < 1e-8, '最近十步步距累计错误');
    const elapsed = sim.clock - t0;
    advance(state());
    check(travel > .04 * count, '前向位移不足');
    click('#pb-pause');
    await next();
    const paused = sim.clock, targetX = g.__SQC_TERRAIN.roamer.x;
    const visible = selector => document.querySelector(selector).getBoundingClientRect().height > 0;
    const summary = summaryText();
    check(sawTransfer, '未观察到接重阶段');
    check(visible('#walk-summary') && !visible('#hud-details') && visible('#walk-details')
      && summary.includes(`第 ${batches + 1} 批`) && summary.includes(`种子 ${initial.seed}`)
      && summary.includes(`已闭合 0/${state().planSteps} 步`) && summary.includes(`累计 ${count} 步`)
      && summary.includes('支撑余量') && summary.includes(`近10步 · ${Math.round(600 / seconds)} 步/分`)
      && summary.includes(`${Math.round(100 * recentLength)} cm/步 · ${recentSpeed.toFixed(2)} m/s`), '随机行走摘要与闭合数不符');
    click('#walk-details');
    await next();
    check(visible('#hud-details') && document.querySelector('#hud-details').textContent.includes('动作: 行走'), '完整行走数据');
    click('#hud-toggle');
    await next();
    check(!visible('#hud') && !visible('#walk-details'), '未隐藏行走面板');
    click('#hud-toggle');
    await next();
    check(visible('#hud-details') && visible('#walk-details'), '未恢复完整数据');
    click('#walk-details');
    await next();
    check(visible('#walk-summary') && !visible('#hud-details'), '未恢复精简数据');
    check(sim.clock === paused && targetX === g.__SQC_TERRAIN.roamer.x && state().totalCompleted === count, '暂停漂移');
    check(!g.__FREE_ARC_API.step(1), '忙碌时抢占');
    click('#pb-norm');
    await wait(() => g.__SQC_FAST_WALK?.mode === 'swing', 4);
    click('[data-act=walkstop]');
    await wait(() => !state().busy, 9);
    const stopped = state();
    const t = sim.clock;
    await wait(() => sim.clock >= t + 3, 4);
    check(!state().enabled && !state().active && !state().failure && stopped.totalCompleted === count + 1
      && g.__SQC_TURN_CYCLE.last?.stopped && g.__SQC_WALK_RESULT?.steps === stopped.totalCompleted
      && state().y > .86 && g.__SQC_WALK_RESULT?.status === 'completed', '停步或站立异常');
    check(!visible('#walk-details') && visible('#hud-details') && !document.body.classList.contains('walk-check'),
      '停步后未恢复常规面板');
    // 同一个世界中从真实站姿再次起步，检查停步没有留下旧批次、错误步数或无法接重的脚位。
    const delta = -Math.sign(g.__SQC_TURN_CYCLE.last.stepYaw);
    check(g.__FREE_ARC_API.step(delta), '站稳后无法再起步');
    const restart = state();
    check(restart.active && !restart.continuous && restart.id !== initial.id
      && restart.totalCompleted === 0 && restart.planSteps === 4, '新命令沿用了上个周期');
    await next();
    check(visible('#walk-summary') && summaryText().includes('手动行走')
      && summaryText().includes('等待首步闭合'), '手动行走沿用了上条命令的残差');
    await wait(() => !state().busy, 22);
    const resumed = state();
    const resting = sim.clock;
    await wait(() => sim.clock >= resting + 3, 4);
    check(!resumed.failure && resumed.totalCompleted === 4 && g.__SQC_TURN_CYCLE.last?.stopped
      && g.__SQC_WALK_RESULT?.status === 'completed' && !state().busy && state().y > .86, '再次起步后停步异常');
    return { plans, count, elapsed, travel, cadence, stepLength, speed: travel / elapsed, low, preps, swings, stopped: stopped.totalCompleted,
      restarted: resumed.totalCompleted,
      minMargin: Math.min(...rows.map(s => s.xcomMargin)),
      maxLandingError: Math.max(...rows.map(s => s.landingError)),
      maxYawError: Math.max(...rows.map(s => Math.abs(s.yawError))) };
  }, batches);
  console.log(JSON.stringify({ seed, ...result, errors }));
  if (errors.length) process.exitCode = 1;
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
}
