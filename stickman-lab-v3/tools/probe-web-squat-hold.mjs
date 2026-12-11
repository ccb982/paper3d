import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.WEB_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:5173/';
const EXTRA = process.env.WEB_EXTRA ?? '';
const SEEDS = (process.env.SEEDS ?? '101,102,103,104,105')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((s) => Number.isFinite(s));
const MAX_WAIT = Number(process.env.MAX_WAIT ?? 20000);
const HEADLESS = String(process.env.HEADLESS ?? '0') === '1';
const DUMP = String(process.env.DUMP ?? '0') === '1';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'chrome-squat-hold-'));
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: HEADLESS,
  userDataDir: profile,
  defaultViewport: { width: 1280, height: 900 },
  args: [
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion',
  ],
});

const results = [];

const readState = () => {
  const fr = globalThis.__SQC_PROBE?.frames ?? [];
  const last = fr[fr.length - 1] ?? null;
  const hud = document.getElementById('hud')?.textContent ?? '';
  return {
    n: fr.length,
    t: last?.t ?? -1,
    fall: last?.fall ?? -1,
    fzL: last?.fzL ?? 0,
    fzR: last?.fzR ?? 0,
    footY: last?.footWorldY ?? 0,
    hud,
    auto: globalThis.__SQC_AUTO_RISE ?? null,
    court: globalThis.__SQC_COURT_STATE ?? null,
    frame: globalThis.__SQC_FRAME_COUNT ?? 0,
  };
};

const parseHud = (hud) => {
  const m = hud.match(/✗倒下@([\d.]+)s\s*([^\n\r]*)/);
  return m ? { fall: Number(m[1]), reason: (m[2] ?? '').trim() } : null;
};

for (const seed of SEEDS) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const url = `${BASE}${BASE.includes('?') ? '&' : '?'}seed=${seed}&SQC_BROWSER_PROBE=1&SQC_AUTO_RISE_ENABLE=0${EXTRA}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!globalThis.__SQC_MAIN_READY, { timeout: 60000 });
  await wait(1500);
  await page.bringToFront();
  await page.click('[data-act="squatdown"]');
  const wallStart = Date.now();
  let state = null;
  let handoffWall = -1;
  let hudFall = null;
  const samples = [];
  for (let i = 0; i < Math.ceil(MAX_WAIT / 200); i++) {
    await wait(200);
    state = await page.evaluate(readState);
    samples.push({ wall: (Date.now() - wallStart) / 1000, n: state.n, t: state.t, fall: state.fall, fzL: state.fzL, fzR: state.fzR });
    if (handoffWall < 0 && state.n > 0) handoffWall = (Date.now() - wallStart) / 1000;
    if (!hudFall) hudFall = parseHud(state.hud);
    if (hudFall || state.fall >= 0) break;
  }
  const data = await page.evaluate((dump) => {
    const fr = globalThis.__SQC_PROBE?.frames ?? [];
    const both = fr.map((x) => (x.fzL ?? 0) > 50 && (x.fzR ?? 0) > 50);
    let firstBoth = both.findIndex(Boolean);
    let lastBoth = -1;
    for (let i = fr.length - 1; i >= 0; i--) if (both[i]) { lastBoth = i; break; }
    let lossT = -1;
    let lossSide = '';
    for (let i = 1; i < fr.length; i++) {
      const t = fr[i].t ?? 0;
      if (t < 0.6) continue;
      if ((fr[i].fzL ?? 0) < 10 && (fr[i - 1].fzL ?? 0) >= 50) { lossT = t; lossSide = 'L'; break; }
      if ((fr[i].fzR ?? 0) < 10 && (fr[i - 1].fzR ?? 0) >= 50) { lossT = t; lossSide = 'R'; break; }
    }
    const last = fr[fr.length - 1] ?? null;
    const pick = (x) => x ? {
      t: +(x.t ?? 0).toFixed(3), fzL: +(x.fzL ?? 0).toFixed(1), fzR: +(x.fzR ?? 0).toFixed(1),
      comX: +(x.comX ?? 0).toFixed(4), comZ: +(x.comZ ?? 0).toFixed(4),
      hipY: +(x.hipY ?? 0).toFixed(4), contact: x.contact ?? 0, contactR: x.contactR ?? 0,
      foot2a: +(x.foot2a ?? 0).toFixed(4), frameFoot2Tau: +(x.frameFoot2Tau ?? 0).toFixed(1),
    } : null;
    const js = (v) => {
      if (!v) return null;
      if (typeof v !== 'string') return v;
      try { return JSON.parse(v); } catch { return null; }
    };
    const num = (v, d = 4) => Number.isFinite(Number(v)) ? Number(Number(v).toFixed(d)) : 0;
    let trace = null;
    if (dump) {
      const lastT = last ? (last.t ?? 0) : 0;
      const t0 = Math.max(0, lastT - 2.2);
      trace = fr.filter((x) => (x.t ?? 0) >= t0).map((x) => {
        const st0 = js(x.stage0);
        const f0 = st0?.feet?.[0] ?? {};
        const f1 = st0?.feet?.[1] ?? {};
        const sb = js(x.supportBudget) ?? {};
        const ap = js(x.anklePosture) ?? {};
        const pdc = js(x.pdCommand) ?? {};
        const wi = js(x.worldIk) ?? {};
        const st2 = js(x.stage2) ?? {};
        const pc = (k) => pdc[k] ?? {};
        return {
          t: num(x.t, 4), fall: num(x.fall, 3),
          fzL: num(x.fzL, 1), fzR: num(x.fzR, 1),
          footYL: num(f0.footY), footYR: num(f1.footY), footXL: num(f0.footX), footXR: num(f1.footX),
          cL: f0.contact ? 1 : 0, cR: f1.contact ? 1 : 0,
          stL: f0.state ?? '-', stR: f1.state ?? '-', gL: f0.gripState ?? '-', gR: f1.gripState ?? '-',
          copXL: num(f0.copX), copXR: num(f1.copX), copZL: num(f0.copZ), copZR: num(f1.copZ),
          copMaL: num(f0.copMargin, 3), copMaR: num(f1.copMargin, 3),
          cwcL: num(f0.cwcMargin, 3), cwcR: num(f1.cwcMargin, 3),
          rollL: num(f0.footWorldRoll), rollR: num(f1.footWorldRoll),
          pitchL: num(f0.footWorldPitch), pitchR: num(f1.footWorldPitch),
          rollErrL: num(f0.footRollTargetError), rollErrR: num(f1.footRollTargetError),
          pitchErrL: num(f0.footPitchTargetError), pitchErrR: num(f1.footPitchTargetError),
          ankResL: num(f0.ankleReserve, 3), ankResR: num(f1.ankleReserve, 3),
          areaL: num(f0.supportAreaRatio, 3), areaR: num(f1.supportAreaRatio, 3),
          slipL: num(f0.slipSpeed, 3), slipR: num(f1.slipSpeed, 3),
          fricL: num(f0.frictionMargin, 3), fricR: num(f1.frictionMargin, 3),
          anchL: num(f0.anchorError), anchR: num(f1.anchorError),
          hip2: num(x.hip2a), knee2: num(x.knee2a),
          hipTau: num(x.frameHip2Tau, 1), kneeTau: num(x.frameKnee2Tau, 1),
          ankTauL: num(x.frameFoot2Tau, 1), ankTauR: num(x.frameFoot2TauR, 1),
          hipApplied: num(x.hip2, 1), kneeApplied: num(x.knee2, 1),
          ankAppliedL: num(x.foot2Applied, 1), ankAppliedR: num(x.foot2AppliedR, 1),
          hipExecCmd: num(x.hip2ExecCmd, 1), kneeExecCmd: num(x.knee2ExecCmd, 1),
          hipPdcTgt: num(pc('hip_l').target), hipPdcFf: num(pc('hip_l').ff, 1),
          hipPdcKp: num(pc('hip_l').kp, 1), hipPdcKd: num(pc('hip_l').kd, 1),
          kneePdcTgt: num(pc('knee_l').target), kneePdcFf: num(pc('knee_l').ff, 1),
          kneePdcKp: num(pc('knee_l').kp, 1), kneePdcKd: num(pc('knee_l').kd, 1),
          foot2PdcTgtL: num(pc('foot_l/2').target), foot2PdcFfL: num(pc('foot_l/2').ff, 1),
          foot2PdcTgtR: num(pc('foot_r/2').target), foot2PdcFfR: num(pc('foot_r/2').ff, 1),
          ikHipL: num(wi?.l?.qRef?.hip2), ikKneeL: num(wi?.l?.qRef?.knee2),
          ikFoot2L: num(wi?.l?.qRef?.foot2), ikHipR: num(wi?.r?.qRef?.hip2),
          ikKneeR: num(wi?.r?.qRef?.knee2), ikFoot2R: num(wi?.r?.qRef?.foot2),
          q0L: num(x.q0L), q2L: num(x.q2L), q0R: num(x.q0R), q2R: num(x.q2R),
          ref0L: num(x.pdRef0L), ref2L: num(x.pdRef2L), ref0R: num(x.pdRef0R), ref2R: num(x.pdRef2R),
          pdT0L: num(x.pdT0L, 1), pdT2L: num(x.pdT2L, 1), pdT0R: num(x.pdT0R, 1), pdT2R: num(x.pdT2R, 1),
          supFzL: num(x.supportCmdFzL, 1), supFzR: num(x.supportCmdFzR, 1),
          actFzL: num(x.supportCmdActFzL, 1), actFzR: num(x.supportCmdActFzR, 1),
          supCopL: num(x.supportCmdCopL), supCopR: num(x.supportCmdCopR),
          actCopL: num(x.supportCmdActCopL), actCopR: num(x.supportCmdActCopR),
          supGripL: x.supportCmdGripL ?? 0, supGripR: x.supportCmdGripR ?? 0,
          supCopMaL: num(x.supportCmdCopMarginL, 3), supCopMaR: num(x.supportCmdCopMarginR, 3),
          tauDesL: num(x.supportCmdTauDesL, 1), tauDesR: num(x.supportCmdTauDesR, 1),
          tauActL: num(x.supportCmdTauActL, 1), tauActR: num(x.supportCmdTauActR, 1),
          tauErrL: num(x.supportCmdTauErrL, 1), tauErrR: num(x.supportCmdTauErrR, 1),
          fzErrL: num(x.supportCmdFzErrL, 1), fzErrR: num(x.supportCmdFzErrR, 1),
          copErrL: num(x.supportCmdCopErrL), copErrR: num(x.supportCmdCopErrR),
          ankNeedL: num(x.supportCmdAnkleTauNeedL, 1), ankNeedR: num(x.supportCmdAnkleTauNeedR, 1),
          ankFeasL: x.supportCmdAnkleFeasibleL ?? 0, ankFeasR: x.supportCmdAnkleFeasibleR ?? 0,
          budScale: num(sb.supportScale, 3), budFootL: num(sb.footScaleL, 3), budFootR: num(sb.footScaleR, 3),
          budHipL: num(sb.hipScaleL, 3), budHipR: num(sb.hipScaleR, 3),
          budKneeL: num(sb.kneeScaleL, 3), budKneeR: num(sb.kneeScaleR, 3),
          ankPost0L: num(ap?.l?.ref0), ankPost2L: num(ap?.l?.ref2),
          ankPost0R: num(ap?.r?.ref0), ankPost2R: num(ap?.r?.ref2),
          hipY: num(x.hipY), pelvisY: num(x.pelvisY), comZ: num(x.comZ),
          comX: num(x.comX), comY2: num(st2.comY), trunkP: num(st2.trunkPitch), trunkR: num(st2.trunkRoll),
          xcomX: num(st2.xcomX), xcomZ: num(st2.xcomZ), dist: num(st2.disturbance, 3), trig: st2.trigger ?? '-',
          pelvisX: num(x.pelvisX), pelvisZ: num(x.pelvisZ), footXL2: num(x.footX), hipXL: num(x.hipX), kneeXL: num(x.kneeX),
          finalWriter: x.finalWriter ?? '',
        };
      });
    }
    return {
      n: fr.length,
      firstBoth, lastBoth, lossT: +lossT.toFixed(3), lossSide,
      lastT: last ? +(last.t ?? 0).toFixed(3) : -1,
      lastFall: last ? +(last.fall ?? -1).toFixed(3) : -1,
      first: pick(fr[0]), last: pick(last),
      trace,
    };
  }, DUMP);
  if (DUMP && data.trace) {
    mkdirSync('.tmp', { recursive: true });
    writeFileSync(`.tmp/web-squat-trace-${seed}.json`, JSON.stringify(data.trace));
    console.log(`seed=${seed} TRACE saved .tmp/web-squat-trace-${seed}.json frames=${data.trace.length}`);
  }
  const hold = hudFall?.fall ?? (data.lastFall >= 0 ? data.lastFall : -1);
  const reason = hudFall?.reason ?? (data.lossSide ? `lost-${data.lossSide}` : 'none');
  results.push({ seed, hold, firstLoss: data.lossT, lossSide: data.lossSide, handoffWall, reason });
  console.log(
    `seed=${seed} HANDOFF_WALL=${handoffWall >= 0 ? handoffWall.toFixed(2) : '-'}s ` +
    `WEB_HOLD=${hold >= 0 ? hold.toFixed(3) : 'none'}s FIRST_LOSS=${data.lossT >= 0 ? data.lossT.toFixed(3) : '-'}s ` +
    `reason=${reason} frames=${data.n} fz_last=${data.last?.fzL}/${data.last?.fzR} errors=${errors.length}`,
  );
  if (errors.length) console.log(`  errors: ${errors.slice(0, 3).join(' | ')}`);
  await page.close();
}

const valid = results.filter((r) => r.hold >= 0);
const avg = valid.length ? valid.reduce((s, r) => s + r.hold, 0) / valid.length : 0;
const min = valid.length ? Math.min(...valid.map((r) => r.hold)) : 0;
const max = valid.length ? Math.max(...valid.map((r) => r.hold)) : 0;
console.log(`SUMMARY n=${valid.length}/${results.length} web_hold_avg=${avg.toFixed(3)}s min=${min.toFixed(3)}s max=${max.toFixed(3)}s target=3.000s`);
console.log('RESULT ' + JSON.stringify(results));

await browser.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
