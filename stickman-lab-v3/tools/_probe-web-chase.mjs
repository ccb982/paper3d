// npm run build && node tools/_probe-web-chase.mjs [stuck dash jump hop walk dodge reset random]
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';

const chrome = process.env.WEB_CHROME || [
  join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(p => existsSync(p));
if (!chrome) throw Error('请设置 WEB_CHROME');
const server = process.env.WEB_URL ? null : await preview({ preview: { host: '127.0.0.1', port: 5390, open: false }, logLevel: 'error' });
const targets = { stuck: [1.7, 0], dash: [5, 0], jump: [0, 14], hop: [4, 0], walk: [-1.7, 0], dodge: [5, 0], reset: [-6, 0], random: null };
let browser;
try {
  const url = new URL(process.env.WEB_URL ?? server.resolvedUrls.local[0]);
  url.searchParams.set('seed', '3009');
  url.searchParams.set('terrainSeed', '3009');
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300000,
    defaultViewport: { width: 960, height: 640 },
    args: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--enable-unsafe-swiftshader'] });
  for (const kind of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(targets)) {
    if (!(kind in targets)) throw Error(kind);
    const errors = [];
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument((kind, target) => {
      const original = window.requestAnimationFrame.bind(window);
      const before = fn => original(now => {
        if (window.__CHASE_API && window.requestAnimationFrame === before) {
          window.requestAnimationFrame = original;
          if (kind === 'hop') {
            const terrain = window.__TERRAIN_API.map;
            for (let i = 1; i < 10; i++) for (let j = -2; j <= 2; j++) {
              const tile = terrain.tileAt((i + 0.5) * terrain.cell, (j + 0.5) * terrain.cell);
              tile.chunk.heights[tile.index] = 1.2;
            }
          }
          if (target) {
            window.__ROAM_API.enable(false);
            window.__ROAM_API.teleport(...target);
          }
        }
        fn(now);
      });
      window.requestAnimationFrame = before;
    }, kind, targets[kind]);
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => globalThis.__CHASE_API?.state().decision, { timeout: 90000 });
    const report = await page.evaluate(async kind => {
      const g = globalThis;
      const state = () => g.__CHASE_API.state(), clock = () => state().clock;
      const pos = () => g.__SQC_TERRAIN.character;
      const check = (ok, message) => { if (!ok) throw Error(kind + ' ' + message + ' t=' + clock().toFixed(3)); };
      const raf = () => new Promise(resolve => requestAnimationFrame(resolve));
      const until = async (test, seconds) => {
        const t = clock(), real = performance.now();
        while (!test()) {
          check(clock() - t < seconds && performance.now() - real < 150000, '超时 ' + String(test));
          await raf();
        }
      };
      const hp = () => g.__SQC_COMBAT.balls[g.__SQC_COMBAT.balls.length - 1].hp;
      const dash = () => g.__SQC_DASH_STATE;
      const re = () => g.__SQC_REASSEMBLE_STATE;
      const click = selector => document.querySelector(selector).click();
      const initial = state().decision;
      check(state().enabled && initial.committed, '默认追击未取招');
      if (kind === 'stuck') {
        check(initial.type === 'walk', '未进入行走');
        // 模拟执行器仍推进时间但脚步没有任何进展。仅修改当前测试页的旧世界。
        const old = g.__SQC_RISE_WORLD, start = clock() - state().watchdog.seconds;
        old.advance = () => { old.clock += old.dt; old.steps++; };
        await until(() => state().watchdog.seconds > 1.2, 2);
        click('#pb-pause');
        const frozen = state();
        await new Promise(r => setTimeout(r, 420));
        check(clock() === frozen.clock && state().watchdog.seconds === frozen.watchdog.seconds, '暂停仍计时');
        click('#pb-norm');
        await until(() => re()?.cause === 'stuck', 5);
        const elapsed = clock() - start - re().t;
        check(Math.abs(elapsed - 5) < 0.01, '卡死检测应在 5s 触发');
        check(old !== g.__SQC_RISE_WORLD && !state().snapshot.pending.length && !state().snapshot.committed, '未清理动作');
        await until(() => re()?.finished && state().decision?.type === 'walk', 3);
        return { elapsed, hp: hp(), resumed: true };
      }
      if (kind === 'walk') {
        check(initial.type === 'turn', '背对目标需要转身');
        await until(() => state().decision?.type === 'attack', 11);
        check(state().pilot.turns === 1 && state().pilot.walks >= 5 && !re(), '转身或逐步交接失败');
        return { steps: state().pilot.walks, turns: state().pilot.turns };
      }
      if (kind === 'jump' || kind === 'hop') {
        check(initial.type === kind, '跳跃种类错误');
        const cd = state().cooldowns[kind] + clock();
        check(Math.abs(cd - (kind === 'hop' ? 3 : 20)) < 0.06, '冷却起点错误');
        await until(() => g.__SQC_JUMP_STATE?.phase === 'air', 3);
        await until(() => state().decision?.type === (kind === 'jump' ? 'dash' : 'attack'), 5);
        const c = pos();
        check(kind === 'hop' ? Math.abs(c.supportY - 1.2) < 0.01 : Math.abs(c.z - 8.5) < 0.1, '实际跳跃落点错误');
        return { cd, y: c.supportY, next: state().decision.type };
      }
      if (kind === 'random') {
        let last = -1;
        const cast = { dash: [], jump: [], hop: [] };
        while (clock() < 30) {
          const q = state().decision;
          if (q?.committed && q.actionId !== last && cast[q.type]) {
            const times = cast[q.type];
            if (times.length) check(clock() - times[times.length - 1] >= ({dash:10,jump:20,hop:3})[q.type] - 0.08, '重复释放过早');
            last = q.actionId;
            times.push(clock());
          }
          check(re()?.cause !== 'stuck' && re()?.cause !== 'fall', '随机追击中意外重组');
          await raf();
        }
        check(cast.dash.length && cast.hop.length, '随机追击未换招');
        return { cast, hp: hp() };
      }
      check(initial.type === 'dash' && !('to' in initial.action), '冲刺仍有规划落点');
      if (kind === 'reset') {
        await until(() => dash()?.t > 1, 2);
        g.__SQC_START_REASSEMBLE();
        await until(() => re()?.cause === 'manual', 1);
        check(!dash() && state().cooldowns.dash > 8 && hp() === 100, '手动重组残留或重置冷却');
        return { remaining: state().cooldowns.dash };
      }
      await until(() => dash()?.t >= 0.35, 1);
      const t0 = dash().t, real = performance.now();
      await until(() => dash()?.phase === 'charge', 2);
      check(state().decision.actionId === initial.actionId && state().snapshot.replanCount >= 2, '刷新覆盖了当前冲刺');
      await until(() => dash()?.phase === 'approach', 1);
      const wall = (performance.now() - real) / 1000 + t0;
      check(wall >= 1.9 && Math.abs(dash().t - 2) < 0.08, '前摇快进');
      await until(() => dash()?.phase === 'aim', 1.6);
      const stop = 5 - dash().x;
      check(Math.abs(stop - 1.95) < 0.07, '未在玩家面前停顿');
      if (kind === 'dodge') {
        g.__ROAM_API.teleport(5, 3);
        await until(() => state().decision?.type === 'hop', 2);
        check(hp() === 100 && !re() && Math.abs(pos().z) < 0.15, '锁定后仍追踪或误命中');
        return { stop, wall, hp: hp() };
      }
      await until(() => re()?.cause === 'impact', 1);
      const x = re().targetX;
      check(x > 4.3 && x < 4.6 && hp() === 68, '撞击位置或伤害错误');
      g.__ROAM_API.teleport(10, 0);
      await until(() => state().decision?.type === 'hop', 3);
      check(state().cooldowns.dash > 5 && hp() === 68, '重组重置血量或冷却');
      return { stop, wall, impact: x, hp: hp(), cooldowns: state().cooldowns };
    }, kind);
    if (errors.length) throw Error(errors.join('\n'));
    console.log('PASS', kind, JSON.stringify(report));
    await page.close();
  }
} finally {
  await browser?.close();
  server?.httpServer.close();
}
