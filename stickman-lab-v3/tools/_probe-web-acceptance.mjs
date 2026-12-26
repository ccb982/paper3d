/**
 * 可见网页验收主循环：蹲起×2 → 20步行走 → 蹲起×2 → 20步行走。
 * 必须用真实可见 Chrome（headless=false），回读页面全局与 HUD，不读无头结果。
 * 用法：node tools/_probe-web-acceptance.mjs
 * 环境变量：SEQ=full|walk|squat（默认 full）；SEED 默认 3009；WEB_URL 默认 http://127.0.0.1:5274/
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:5274/';
const SEED = Number(process.env.SEED ?? 3009);
const SEQ = String(process.env.SEQ ?? 'full');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (ms) => Number(process.env[ms] ?? 0) || undefined;
const SQUAT_TIMEOUT = T('SQUAT_TIMEOUT') ?? 120000;
const WALK_TIMEOUT = T('WALK_TIMEOUT') ?? 120000;
const STAND_HOLD_MS = T('STAND_HOLD_MS') ?? 2000;

const profile = mkdtempSync(join(tmpdir(), 'chrome-accept-'));
const log = (...a) => console.log(...a);
const report = { seed: SEED, seq: SEQ, startedAt: new Date().toISOString(), phases: [], errors: [] };

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: false,
  userDataDir: profile,
  protocolTimeout: Math.max(180000, Number(process.env.PROTOCOL_TIMEOUT ?? 600000) || 600000),
  defaultViewport: { width: 1280, height: 900 },
  args: [
    '--no-first-run', '--no-default-browser-check', '--window-size=1280,900',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion',
  ],
});
const page = await browser.newPage();
page.on('pageerror', (e) => { report.errors.push(String(e)); log('PAGEERROR', String(e)); });
page.on('console', (m) => { if (m.type() === 'error') { report.errors.push(m.text()); log('CONSOLEERR', m.text()); } });
const envPatch = {};
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('SQC_') || k.startsWith('IAP')) envPatch[k] = v;
await page.evaluateOnNewDocument((patch) => {
  const g = globalThis;
  const p = g.process || (g.process = { env: {} });
  p.env = p.env || {};
  Object.assign(p.env, patch);
}, envPatch);

const q = new URLSearchParams({ SQC_BROWSER_PROBE: '1', SQC_AUTO_RISE_ENABLE: '0', seed: String(SEED) });
await page.goto(`${BASE}?${q.toString()}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
await wait(1500);
await page.bringToFront();

const pick = () => {
  const g = globalThis;
  const w = g.__SQC_RISE_WORLD;
  if (!w) return { err: 'no-world' };
  const buf = new Float64Array(3);
  w.body.com(buf);
  const st0 = g.__SQC_STAGE0 ?? null;
  const yawOf = (key) => {
    const bi = w.body.indexByKey.get(key);
    if (bi === undefined) return null;
    const q = w.body.bodies[bi].rotation();
    return +(Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z)) * 57.2958).toFixed(1);
  };
  const feet = st0?.feet?.map((f) => ({
    c: f.contact ? 1 : 0, fz: +Number(f.fz || 0).toFixed(1),
    x: +Number(f.footX ?? 0).toFixed(3), z: +Number(f.footZ ?? 0).toFixed(3),
    yaw: yawOf('foot_' + f.side),
    tilt: +Number(f.footTilt ?? 0).toFixed(3), slip: +Number(f.slipSpeed ?? 0).toFixed(3), grip: f.gripLevel,
  })) ?? null;
  const hud = (document.getElementById('hud')?.textContent ?? '');
  const ws = g.__SQC_WALK_STATE ?? null;
  const wr = g.__SQC_WALK_RESULT ?? null;
  const fw = g.__SQC_FAST_WALK ?? null;
  const cp = g.__SQC_CMD_PD ?? null;
  return {
    t: +w.clock.toFixed(3),
    com: [+buf[0].toFixed(4), +buf[1].toFixed(4), +buf[2].toFixed(4)],
    feet,
    yaw: { footL: yawOf('foot_l'), footR: yawOf('foot_r'), pelvis: yawOf('torso') },
    cmd: cp?.cmd ?? null,
    mode: cp?.mode ?? null,
    base: /伺服: (\w+)/.exec(hud)?.[1] ?? null,
    stage: /阶段: ([^\s|]+)/.exec(hud)?.[1] ?? null,
    fps: +( /FPS (\d+)/.exec(hud)?.[1] ?? 0 ),
    fall: /倒下@([\d.]+)/.exec(hud)?.[1] ?? null,
    riseActive: g.__SQC_RISE_V2_ACTIVE ?? 0,
    riseCmd: g.__SQC_RISE_CMD ? { p: g.__SQC_RISE_CMD.p ?? null, done: g.__SQC_RISE_CMD.done ?? null } : null,
    aw: g.__SQC_SQUAT_ALIGN_WAIT ? { w: g.__SQC_SQUAT_ALIGN_WAIT.t_wait ?? null, s: g.__SQC_SQUAT_ALIGN_WAIT.settled ?? null } : null,
    rt: g.__SQC_STAND_RIGHTING ? { a: g.__SQC_STAND_RIGHTING.active ?? null, b: g.__SQC_STAND_RIGHTING.blend ?? null, al: g.__SQC_STAND_RIGHTING.align ?? null, force: g.__SQC_STAND_RIGHTING.force ?? null } : null,
    walk: ws ? {
      active: ws.active, phase: ws.phase ?? null, stepCount: ws.stepCount ?? null,
      stopping: ws.stopping ?? null, result: ws.result ?? null,
    } : null,
    walkResult: wr ? { status: wr.status ?? null, reason: wr.reason ?? null, steps: wr.steps ?? null } : null,
    fast: fw ? {
      mode: fw.mode ?? null, phase: fw.phase ?? null, completed: fw.completed ?? null,
      stance: fw.stance ?? null, swing: fw.swing ?? null, fz: fw.fz ?? null,
      com: fw.com ?? null, swingU: fw.swingU ?? null,
      stop: fw.stop ?? null,
      foothold: fw.foothold ? {
        source: fw.foothold.source ?? null, kind: fw.foothold.kind ?? null,
        target: fw.foothold.target ?? null,
        feasible: fw.foothold.prediction?.feasible ?? null,
        reasons: fw.foothold.prediction?.reasons ?? null,
      } : null,
    } : null,
    handoff: g.__SQC_WALK_HANDOFF ?? null,
    preAlign: g.__SQC_PRE_SQUAT_ALIGN ?? null,
    hud: hud.replace(/\n/g, ' | ').slice(0, 200),
  };
};

let lastFocusAt = 0;
async function heartbeat() {
  if (Date.now() - lastFocusAt < 5000) return;
  lastFocusAt = Date.now();
  try { await page.bringToFront(); } catch {}
}

const isStanding = (s) => !!s && !s.err && !s.fall
  && s.cmd === 'stand' && s.mode === 'standV2' && s.base === 'stand'
  && !s.riseCmd && !s.aw && !(s.rt && (s.rt.al || s.rt.force))
  && !(s.walk && s.walk.active);

async function waitCalm(label, timeout = 30000) {
  const t0 = Date.now();
  let prev = null, stable = 0, last = null;
  for (;;) {
    if (Date.now() - t0 > timeout) {
      log(`[${label}] calm timeout`, JSON.stringify(last ? { com: last.com, feet: last.feet, cmd: last.cmd, mode: last.mode, rt: last.rt } : null));
      return false;
    }
    await wait(100);
    const s = await page.evaluate(pick);
    if (s.err) continue;
    last = s;
    if (s.fall) { log(`[${label}] calm fall`, s.fall); return false; }
    const v = prev ? Math.hypot(s.com[0] - prev.com[0], s.com[2] - prev.com[2]) / Math.max(0.01, s.t - prev.t) : 9;
    const f = s.feet;
    const loadAsym = f ? Math.abs(f[0].fz - f[1].fz) / Math.max(1, f[0].fz + f[1].fz) : 1;
    const both = !!f && f.every((x) => x.c === 1);
    const calm = isStanding(s) && both && v < 0.08 && loadAsym < 0.25;
    stable = calm ? stable + 1 : 0;
    prev = s;
    if (stable >= 4) {
      log(`[${label}] calm wall=${((Date.now() - t0) / 1000).toFixed(2)}s simT=${s.t} com=(${s.com[0]},${s.com[2]}) v=${v.toFixed(3)} loadAsym=${loadAsym.toFixed(2)} feetZ=${f.map(x => x.z).join('/')}`);
      return true;
    }
  }
}

async function runSquatCycle(tag) {
  if (!(await waitCalm(tag + '-pre', 8000))) return { tag, ok: false, reason: 'pre-not-calm' };
  const start = await page.evaluate(pick);
  if (!isStanding(start)) {
    log(`[${tag}] skip: not standing`, JSON.stringify({ cmd: start.cmd, mode: start.mode, base: start.base, aw: start.aw, rt: start.rt, riseCmd: start.riseCmd, walk: start.walk }));
    return { tag, ok: false, reason: 'not-standing-before' };
  }
  const feetBefore = start.feet;
  await page.click('[data-act="squat"]');
  const t0 = Date.now();
  let sawLeave = false, sawSquat = false, sawRise = false, last = start, stable = 0;
  let minComY = start.com[1];
  const trail = [];
  let lastPre = '';
  let lastTrailAt = 0;
  for (;;) {
    if (Date.now() - t0 > SQUAT_TIMEOUT) {
      log(`[${tag}] TIMEOUT`, JSON.stringify({ cmd: last.cmd, mode: last.mode, base: last.base, stage: last.stage, rise: last.riseActive, rt: last.rt, aw: last.aw, com: last.com, preAlign: last.preAlign, t: last.t, fps: last.fps }));
      return { tag, ok: false, reason: 'timeout', last, trail };
    }
    await wait(100);
    await heartbeat();
    const s = await page.evaluate(pick);
    if (s.err) continue;
    last = s;
    if (s.fall) {
      log(`[${tag}] FALL`, s.fall);
      return { tag, ok: false, reason: 'fall', fall: s.fall, last: s, trail };
    }
    if (s.com[1] < minComY) minComY = s.com[1];
    const pa = s.preAlign || null;
    const preKey = pa ? JSON.stringify({ a: pa.active, i: pa.index, p: pa.phase, d: pa.done, r: pa.reason, x: pa.timeout }) : 'null';
    if (preKey !== lastPre) {
      lastPre = preKey;
      log(`[${tag}] preAlign ${JSON.stringify(pa)}`);
    }
    const wallNow = Date.now() - t0;
    if (wallNow - lastTrailAt >= 250) {
      lastTrailAt = wallNow;
      trail.push({
        w: +(wallNow / 1000).toFixed(2), t: s.t, cmd: s.cmd, mode: s.mode, base: s.base,
        com: s.com, feet: s.feet, preAlign: s.preAlign, rise: s.riseActive, riseCmd: s.riseCmd,
        rt: s.rt, aw: s.aw, fall: s.fall, fast: s.fast,
      });
      if (trail.length > 400) trail.shift();
    }
    if (!sawLeave) {
      if (s.cmd !== 'stand' || s.base !== 'stand' || s.riseActive === 1 || (s.rt && (s.rt.al || s.rt.force))) {
        sawLeave = true;
      } else continue;
    }
    if (s.base === 'squat' || s.stage?.includes('蹲') || s.cmd === 'squat') sawSquat = true;
    if (s.riseActive === 1 || s.riseCmd) sawRise = true;
    if (sawLeave && sawRise && isStanding(s)) {
      stable++;
      if (stable >= 3) {
        log(`[${tag}] OK wall=${((Date.now() - t0) / 1000).toFixed(2)}s simT=${s.t} com=(${s.com[0]},${s.com[1]},${s.com[2]}) fz=${(s.feet ?? []).map(f => f.fz).join('/')} pre=${JSON.stringify(s.preAlign)}`);
        return { tag, ok: true, sawSquat, sawRise, wallS: +((Date.now() - t0) / 1000).toFixed(2), simStart: start.t, simEnd: s.t, minComY, feetBefore, feetAfter: s.feet, com: s.com, preAlign: s.preAlign, trail };
      }
    } else stable = 0;
  }
}

async function walk20(tag) {
  const before = await page.evaluate(pick);
  if (!isStanding(before)) {
    log(`[${tag}] skip: not standing`, JSON.stringify({ cmd: before.cmd, mode: before.mode, base: before.base, aw: before.aw, rt: before.rt, walk: before.walk }));
    return { tag, ok: false, reason: 'not-standing-before' };
  }
  await page.click('[data-act="walkapp"]');
  const t0 = Date.now();
  let maxSteps = 0, minComY = before.com[1], fall = null, result = null, last = before;
  let stepsTimeline = [], trail = [], resultAt = 0, sawStarted = false, lastTrailAt = 0;
  let sawStartTarget = null;
  let standStart = null, standDrift = 0, standGap = 0, standMaxGap = 0, standFeetOk = true, standingTicks = 0;
  for (;;) {
    if (Date.now() - t0 > WALK_TIMEOUT + STAND_HOLD_MS + 2000) {
      log(`[${tag}] TIMEOUT`, JSON.stringify({ result, last: { walk: last.walk, fast: last.fast, cmd: last.cmd, mode: last.mode, base: last.base, com: last.com, feet: last.feet } }));
      return { tag, ok: false, reason: 'timeout', maxSteps, result, stepsTimeline, trail, before, last };
    }
    await wait(100);
    await heartbeat();
    const s = await page.evaluate(pick);
    if (s.err) continue;
    last = s;
    if (s.fall) { fall = s.fall; break; }
    if (s.walk && s.walk.active) sawStarted = true;
    const wallNow = Date.now() - t0;
    if (wallNow - lastTrailAt >= 250) {
      lastTrailAt = wallNow;
      trail.push({
        w: +(wallNow / 1000).toFixed(2), t: s.t,
        walk: s.walk, fast: s.fast ? {
          mode: s.fast.mode, phase: s.fast.phase, completed: s.fast.completed,
          stance: s.fast.stance, swing: s.fast.swing, swingU: s.fast.swingU,
          fz: s.fast.fz, com: s.fast.com, stop: s.fast.stop, foothold: s.fast.foothold,
        } : null,
        com: s.com, feet: s.feet, cmd: s.cmd, mode2: s.mode, base: s.base, fall: s.fall,
      });
      if (trail.length > 400) trail.shift();
    }
    if (s.fast && s.fast.com && s.fast.com[1] < minComY) minComY = s.fast.com[1];
    if (s.com[1] < minComY) minComY = s.com[1];
    const comp = s.fast?.completed ?? s.walk?.stepCount ?? 0;
    if (comp > maxSteps) {
      maxSteps = comp;
      stepsTimeline.push({
        wallS: +((Date.now() - t0) / 1000).toFixed(2), t: s.t, completed: comp,
        fz: s.fast?.fz ?? null, stance: s.fast?.stance ?? null,
        foot: s.fast?.foothold ?? null,
        feet: s.feet ? s.feet.map(f => ({ c: f.c, z: f.z, x: f.x, fz: f.fz })) : null,
      });
    }
    if (s.walkResult) { result = s.walkResult; if (!resultAt) resultAt = Date.now(); }
    // 20 步完成并已把控制权交回站立后，观察 STAND_HOLD_MS
    if (result && (result.steps ?? 0) >= 20 && result.status === 'completed' && !(s.walk && s.walk.active)
      && isStanding(s) && (s.fast?.mode === 'hold' || !s.fast)) {
      if (!standStart) {
        standStart = { t: s.t, com: s.com, wallS: +((Date.now() - t0) / 1000).toFixed(2) };
        log(`[${tag}] stand handoff wall=${standStart.wallS}s simT=${s.t} steps=${result.steps}`);
      }
      const both = !!s.feet && s.feet[0].c === 1 && s.feet[1].c === 1;
      if (!both) { standGap += 100; standMaxGap = Math.max(standMaxGap, standGap); } else standGap = 0;
      standDrift = Math.max(standDrift, Math.hypot(s.com[0] - standStart.com[0], s.com[2] - standStart.com[2]));
      standingTicks++;
      if (Date.now() - resultAt >= STAND_HOLD_MS && standingTicks >= 5) break;
    }
  }
  const ok = !fall && !!result && result.status === 'completed' && result.steps === 20
    && standDrift <= 0.05 && standMaxGap <= 150;
  log(`[${tag}] ${ok ? 'OK' : 'FAIL'} completed=${maxSteps} result=${JSON.stringify(result)} fall=${fall ?? '-'} minComY=${minComY.toFixed(3)} standDrift=${(standDrift * 1000).toFixed(1)}mm gap=${standMaxGap}ms`);
  return {
    tag, ok, fall, result, maxSteps, minComY,
    standDrift: +standDrift.toFixed(4), standMaxGap, standFeetOk,
    wallS: +((Date.now() - t0) / 1000).toFixed(2),
    stepsTimeline, trail, lastFeet: last.feet, lastCom: last.com,
  };
}

let ok = true;
try {
  if (SEQ === 'squat') {
    const r = await runSquatCycle('squat-1');
    report.phases.push(r); ok = ok && r.ok;
  } else if (SEQ === 'quickalign') {
    const okStart = await page.evaluate(() => {
      const g = globalThis;
      const c = g.__SQC_RISE_WORLD?.controller;
      if (!c || typeof c.startWalk !== 'function') return 'no-control';
      return c.startWalk('r', true, { targetSpeed: 0.2, stage2: true, app: true, maxSteps: 2 });
    });
    log('[quickalign] start', okStart);
    const t0q = Date.now();
    while (Date.now() - t0q < 25000) {
      await wait(100);
      const s = await page.evaluate(pick);
      if (s.err) continue;
      if (!s.walk?.active && s.walkResult && isStanding(s)) break;
    }
    const after = await page.evaluate(pick);
    log('[quickalign] after walk', JSON.stringify({ t: after.t, com: after.com, feet: after.feet, res: after.walkResult }));
    await wait(500);
    await waitCalm('quick->squat');
    for (let k = 1; k <= 2; k++) {
      const r = await runSquatCycle(`quick-squat-${k}`);
      report.phases.push(r); ok = ok && r.ok;
      if (!r.ok) throw new Error(`quick squat ${k} failed`);
      await wait(600);
      if (k === 1) await waitCalm('quick-squat1->squat2');
    }
  } else if (SEQ === 'shortalign') {
    // 快速调试：走几步→停步→等稳→蹲下（触发蹲前微抬挪脚）
    await page.click('[data-act="walkapp"]');
    const t0s = Date.now();
    let stoppedReq = false;
    while (Date.now() - t0s < 30000) {
      await wait(100);
      const s = await page.evaluate(pick);
      if (s.err) continue;
      const c = s.fast?.completed ?? s.walk?.stepCount ?? 0;
      if (!stoppedReq && c >= 3) { await page.click('[data-act="walkstop"]'); stoppedReq = true; }
      if (stoppedReq && !s.walk?.active && isStanding(s)) break;
    }
    await wait(600);
    await waitCalm('short->squat', 8000);
    const r = await runSquatCycle('short-squat');
    report.phases.push(r); ok = ok && r.ok;
  } else if (SEQ === 'walksquat') {
    const w = await walk20('walk20');
    report.phases.push(w); ok = ok && w.ok;
    if (w.ok) {
      await wait(800);
      await waitCalm('walk->squat');
      for (let k = 1; k <= 2; k++) {
        const r = await runSquatCycle(`postwalk-squat-${k}`);
        report.phases.push(r); ok = ok && r.ok;
        if (!r.ok) throw new Error(`postwalk squat ${k} failed`);
        await wait(600);
      }
    }
  } else if (SEQ === 'squatwalk') {
    for (let k = 1; k <= 2; k++) {
      const r = await runSquatCycle(`squat-${k}`);
      report.phases.push(r); ok = ok && r.ok;
      if (!r.ok) throw new Error(`squat ${k} failed`);
      await wait(600);
    }
    await waitCalm('sq->walk');
    const w = await walk20('walk20');
    report.phases.push(w); ok = ok && w.ok;
  } else if (SEQ === 'walk') {
    const r = await walk20('walk-1');
    report.phases.push(r); ok = ok && r.ok;
  } else {
    for (let cycle = 1; cycle <= 2; cycle++) {
      log(`\n=== CYCLE ${cycle}: 蹲起×2 ===`);
      for (let k = 1; k <= 2; k++) {
        const r = await runSquatCycle(`c${cycle}-squat-${k}`);
        report.phases.push(r); ok = ok && r.ok;
        if (!r.ok) throw new Error(`squat cycle ${cycle}.${k} failed`);
        await wait(600);
        if (k === 1) await waitCalm(`c${cycle}-squat1->squat2`);
      }
      await waitCalm(`c${cycle}-sq->walk`);
      log(`\n=== CYCLE ${cycle}: 20步行走 ===`);
      const w = await walk20(`c${cycle}-walk20`);
      report.phases.push(w); ok = ok && w.ok;
      if (!w.ok) throw new Error(`walk20 cycle ${cycle} failed`);
      await wait(800);
      await waitCalm(`c${cycle}-walk->squat`);
    }
  }
} catch (e) {
  ok = false;
  report.fatal = String(e);
  log('FATAL', String(e));
}
report.ok = ok;
report.finishedAt = new Date().toISOString();
mkdirSync('.tmp', { recursive: true });
const out = `.tmp/web-acceptance-${SEED}-${SEQ}.json`;
writeFileSync(out, JSON.stringify(report, null, 2));
log(`\nACCEPTANCE ${ok ? 'PASS' : 'FAIL'} report=${out}`);
await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
process.exitCode = ok ? 0 : 1;
