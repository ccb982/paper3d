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
    const plans = [], rows = [];
    let lastMode, preps = 0, swings = 0, low = 2, t0 = sim.clock;
    check(initial.continuous && !g.__CHASE_API.state().enabled, '启动模式错误');
    while (state().batch < batches) {
      const x = state(), mode = g.__SQC_FAST_WALK?.mode;
      check(x.id === initial.id && x.active && x.y >= .82, '中断或失衡');
      check(sim.clock - t0 < 185 * batches, '超时');
      if (x.batch === plans.length) plans.push(x.planSteps);
      if (mode !== lastMode) {
        if (mode === 'prep') preps++;
        if (mode === 'swing') swings++;
        check(mode !== 'hold', '批次内意外停步');
        lastMode = mode;
      }
      const c = g.__SQC_TURN_CYCLE?.last;
      if (c && c.index === rows.length) rows.push(c);
      low = Math.min(low, x.y);
      check(x.totalCompleted === rows.length && x.planSteps - x.completed === x.remainSteps, '计数异常');
      await next();
    }
    const last = g.__SQC_TURN_CYCLE.last;
    if (last.index === rows.length) rows.push(last);
    const count = plans.reduce((a, b) => a + b, 0);
    check(preps === 1 && swings === count && count === rows.length && state().totalCompleted === count, '跨批次重启或跳步');
    check(rows.every((r, i) => r.index === i && r.stance !== rows[i - 1]?.stance && !r.stopped
      && r.landingError <= .10 && Math.abs(r.yawError) <= .22 && r.xcomMargin >= 0), '闭合残差异常');
    const elapsed = sim.clock - t0;
    click('#pb-pause');
    await next();
    const paused = sim.clock, targetX = g.__SQC_TERRAIN.roamer.x;
    for (let i = 0; i < 6; i++) await next();
    check(sim.clock === paused && targetX === g.__SQC_TERRAIN.roamer.x && state().totalCompleted === count, '暂停漂移');
    check(!g.__FREE_ARC_API.step(1), '忙碌时抢占');
    click('#pb-norm');
    await wait(() => g.__SQC_FAST_WALK?.mode === 'swing', 4);
    click('[data-act=walkstop]');
    await wait(() => !state().busy, 9);
    const stopped = state();
    const t = sim.clock;
    await wait(() => sim.clock >= t + 3, 4);
    check(!state().enabled && !state().active && stopped.totalCompleted === count + 1
      && state().y > .86 && g.__SQC_WALK_RESULT?.status === 'completed', '停步或站立异常');
    return { plans, count, elapsed, low, preps, swings, stopped: stopped.totalCompleted,
      maxLandingError: Math.max(...rows.map(s => s.landingError)),
      maxYawError: Math.max(...rows.map(s => Math.abs(s.yawError))) };
  }, batches);
  console.log(JSON.stringify({ seed, ...result, errors }));
  if (errors.length) process.exitCode = 1;
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
}
