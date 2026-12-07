import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (String(process.env.WP_ALLOW_PROBE ?? '0') !== '1') {
  console.error('probe disabled: set WP_ALLOW_PROBE=1 to run');
  process.exit(0);
}

const CHROME = process.env.WP_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.WP_PORT ?? 5274);
const CDP = Number(process.env.WP_CDP ?? 9232);
const T_END = Number(process.env.WP_TEND ?? 4.0);
const URL = `http://localhost:${PORT}/?SQC_BROWSER_PROBE=1${process.env.WP_QUERY ?? ''}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHttp(url, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await wait(200);
  }
  throw new Error(`timeout ${url}`);
}

const profile = mkdtempSync(join(tmpdir(), 'chrome-live-'));
const headless = String(process.env.WP_HEADLESS ?? '0') === '1';
const chrome = spawn(CHROME, [
  ...(headless ? ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader'] : []), '--no-sandbox',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion',
  `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
chrome.stderr.on('data', () => {});
const kill = () => { try { chrome.kill(); } catch {} };

try {
  await waitHttp(URL);
  await waitHttp(`http://127.0.0.1:${CDP}/json/version`, 20000);
  const targets = await fetch(`http://127.0.0.1:${CDP}/json/list`).then((r) => r.json());
  const target = targets.find((t) => t.type === 'page');
  if (!target) throw new Error('no page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') console.error('PAGE_EXCEPTION', JSON.stringify(m.params));
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') console.error('PAGE_CONSOLE_ERROR', JSON.stringify(m.params.args));
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'eval error');
    return r.result?.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: URL });
  try { await send('Page.bringToFront'); } catch {}
  for (let i = 0; i < 150; i++) {
    await wait(200);
    if (await evalJs(`!!document.querySelector('[data-act="squatdown"]') && !!document.querySelector('#hud') && !!globalThis.__SQC_PROBE && ((globalThis.__SQC_FRAME_COUNT ?? 0) > 20)`)) break;
    if (i === 149) throw new Error('app not ready');
  }
  await wait(800);
  console.log('boot', JSON.stringify(await evalJs(`({ready:globalThis.__SQC_MAIN_READY??null, frameCount:globalThis.__SQC_FRAME_COUNT??0, probe:!!globalThis.__SQC_PROBE,court:globalThis.__SQC_COURT_STATE??null,href:location.href,search:location.search,env:globalThis.__ENV?.SQC_BROWSER_PROBE??null,body:(document.body?.innerText??'').slice(0,80)})`)));
  await evalJs(`document.querySelector('[data-act="squatdown"]')?.click()`);
  const realStart = Date.now();
  let lastCourt = null;
  for (let i = 0; i < 100; i++) {
    await wait(200);
    lastCourt = await evalJs(`globalThis.__SQC_COURT_STATE ?? null`);
    if (i % 5 === 0) console.log('handoff', i, JSON.stringify(await evalJs(`({ready:globalThis.__SQC_MAIN_READY??null, frameCount:globalThis.__SQC_FRAME_COUNT??0, handoff:globalThis.__SQC_HANDOFF_DEBUG??null})`)));
    if (lastCourt?.released) break;
    if (i % 5 === 0) console.log('court wait', i, JSON.stringify(lastCourt));
  }
  console.log('court state before frames', JSON.stringify(lastCourt));
  let n = 0;
  for (let i = 0; i < 200; i++) {
    await wait(200);
    n = await evalJs(`(globalThis.__SQC_PROBE?.frames?.length ?? 0)`);
    lastCourt = await evalJs(`globalThis.__SQC_COURT_STATE ?? null`);
    if (i % 5 === 0) console.log('handoff', i, JSON.stringify(await evalJs(`({ready:globalThis.__SQC_MAIN_READY??null, frameCount:globalThis.__SQC_FRAME_COUNT??0, handoff:globalThis.__SQC_HANDOFF_DEBUG??null})`)));
    if (n >= Math.round(T_END * 200)) break;
    const hud = await evalJs(`document.querySelector('#hud')?.textContent ?? ''`);
    if (hud.includes('倒下@')) break;
  }
  console.log('court state after frames', JSON.stringify(lastCourt));
  const writers = await evalJs(`(() => { const a = globalThis.__SQC_ALL_WRITERS ?? {}; const out = {}; for (const k of ['foot_l/2','foot_r/2','hip_l/2','hip_r/2','knee_l/2','knee_r/2']) out[k] = a[k] ?? []; return out; })()`);
  const allWriters = await evalJs(`globalThis.__SQC_ALL_WRITERS ?? {}`);
  const data = await evalJs(`(() => {
    const p = globalThis.__SQC_PROBE;
    if (!p) return null;
    const fr = p.frames.filter((f) => f.t <= ${T_END});
    const pick = fr.map((f) => ({
      t: f.t, fall: f.fall,
      footY: f.footWorldY, footWorldX: f.footWorldX, footVX: f.footWorldVX, footVY: f.footWorldVY, contactFxL: f.contactFxL, contactFxR: f.contactFxR, contactJtL: f.contactJtL, contactJtR: f.contactJtR, footPitch: f.footPitch, footRoll: f.footRoll, shankPitch: f.shankPitch, shankRoll: f.shankRoll,
      frameStage: f.frameStage, stage0: f.stage0, stage2: f.stage2, stage2Auth: f.stage2Auth, stage2Posture: f.stage2Posture, stage2Gains: f.stage2Gains, stage2Feas: f.stage2Feas, supportBudget: f.supportBudget, stage3Gate: f.stage3Gate, stage3Audit: f.stage3Audit, humanPosture: f.humanPosture, postureAuthority: f.postureAuthority, stage2Damping: f.stage2Damping, jointDirection: f.jointDirection, assistMagnet: f.assistMagnet, lateralHold: f.lateralHold, footGripRoll: f.footGripRoll, jointAudit: f.jointAudit, frameFoot2QRef: f.frameFoot2QRef, frameFoot2Kp: f.frameFoot2Kp, frameFoot2Kd: f.frameFoot2Kd, frameFoot2Tau: f.frameFoot2Tau, pdQ0L: f.pdQ0L, pdQ2L: f.pdQ2L, pdRef0L: f.pdRef0L, pdRef2L: f.pdRef2L, pdQ0R: f.pdQ0R, pdQ2R: f.pdQ2R, pdRef0R: f.pdRef0R, pdRef2R: f.pdRef2R, frameHip2Tau: f.frameHip2Tau, frameKnee2Tau: f.frameKnee2Tau, hip2ExecCmd: f.hip2ExecCmd, knee2ExecCmd: f.knee2ExecCmd, hip2Limit: f.hip2Limit, knee2Limit: f.knee2Limit, hip2Pair: f.hip2Pair, knee2Pair: f.knee2Pair, frameHip2Total: f.frameHip2Total, frameKnee2Total: f.frameKnee2Total, frameLowerJson: f.frameLowerJson, squatFrameLowerJson: f.squatFrameLowerJson, tsidFeasible: f.tsidFeasible, floatingBaseResidualMax: f.floatingBaseResidualMax, floatingW: f.floatingW, floatingAudit: f.floatingAudit, moduleAudit: f.moduleAudit, floatingDebug: f.floatingDebug, fullShadow: f.fullShadow, fullShadowDebug: f.fullShadowDebug, supportWbc: f.supportWbc, support6dShadow: f.support6dShadow, supportChainV2: f.supportChainV2, splitProbe: f.splitProbe, stage1Ext: f.stage1Ext, stage1Constraint: f.stage1Constraint, anklePosture: f.anklePosture, supportFirst: f.supportFirst, ankleIk: f.ankleIk, pdCommand: f.pdCommand, footGripPush: f.footGripPush, finalWriter: f.finalWriter, allWriters: f.allWriters, worldIk: f.worldIk, latRef: f.latRef, footAnchor: f.footAnchor, ikSane: f.ikSane, stage2Damp: f.stage2Damp, stage2DampAuth: f.stage2DampAuth, ikGateWorld: f.ikGateWorld, postureGate: f.postureGate, stage1Pressure: f.stage1Pressure, stage1Legacy: f.stage1Legacy, lowerCmd: f.lowerCmd, stage1Bus: f.stage1Bus, controlBus: f.controlBus, fullDebug: f.fullDebug, poseDebug: f.poseDebug, cmdAudit: f.cmdAudit, anklePos: f.anklePos, sixdTau: f.sixdTau, sixdQRef: f.sixdQRef, floatingTau: f.floatingTau, tsidMessage: f.tsidMessage, tsidBaseResidualMax: f.tsidBaseResidualMax, tsidContactResidualMax: f.tsidContactResidualMax, supportCmdFzL: f.supportCmdFzL, supportCmdFzR: f.supportCmdFzR, supportCmdCopL: f.supportCmdCopL, supportCmdCopR: f.supportCmdCopR, supportCmdTauL: f.supportCmdTauL, supportCmdTauR: f.supportCmdTauR, contactPhaseL: f.contactPhaseL, contactPhaseR: f.contactPhaseR, contactSupportL: f.contactSupportL, contactSupportR: f.contactSupportR, contactHoldL: f.contactHoldL, contactHoldR: f.contactHoldR, contactRecoverL: f.contactRecoverL, contactRecoverR: f.contactRecoverR, supportCmdActFzL: f.supportCmdActFzL, supportCmdActFzR: f.supportCmdActFzR, supportCmdActCopL: f.supportCmdActCopL, supportCmdActCopR: f.supportCmdActCopR, supportCmdGripL: f.supportCmdGripL, supportCmdGripR: f.supportCmdGripR, supportCmdCopMarginL: f.supportCmdCopMarginL, supportCmdCopMarginR: f.supportCmdCopMarginR, supportCmdTauDesL: f.supportCmdTauDesL, supportCmdTauDesR: f.supportCmdTauDesR, supportCmdTauActL: f.supportCmdTauActL, supportCmdTauActR: f.supportCmdTauActR, supportCmdTauErrL: f.supportCmdTauErrL, supportCmdTauErrR: f.supportCmdTauErrR, supportCmdFzErrL: f.supportCmdFzErrL, supportCmdFzErrR: f.supportCmdFzErrR, supportCmdCopErrL: f.supportCmdCopErrL, supportCmdCopErrR: f.supportCmdCopErrR, supportCmdSmallGripL: f.supportCmdSmallGripL, supportCmdSmallGripR: f.supportCmdSmallGripR, supportCmdDirectScaleL: f.supportCmdDirectScaleL, supportCmdDirectScaleR: f.supportCmdDirectScaleR, supportCmdAnkleTauNeedL: f.supportCmdAnkleTauNeedL, supportCmdAnkleTauNeedR: f.supportCmdAnkleTauNeedR, supportCmdAnkleFeasibleL: f.supportCmdAnkleFeasibleL, supportCmdAnkleFeasibleR: f.supportCmdAnkleFeasibleR, tsidWLFz: f.tsidWLFz, tsidWRFz: f.tsidWRFz, tsidWLCop: f.tsidWLCop, tsidWRCop: f.tsidWRCop, gripAccFootL: f.gripAccFootL, gripAccFootR: f.gripAccFootR, gripOkL: f.gripOkL, gripOkR: f.gripOkR, gripRotErrL: f.gripRotErrL, gripRotErrR: f.gripRotErrR, tsidFoot2Tau: f.tsidFoot2Tau, tsidFoot2TauR: f.tsidFoot2TauR, tsidContactFoot2L: f.tsidContactFoot2L, tsidContactFoot2R: f.tsidContactFoot2R, frameFoot2TauR: f.frameFoot2TauR, tsidHip2Tau: f.tsidHip2Tau, tsidKnee2Tau: f.tsidKnee2Tau,
      footTargetY: f.footTargetY, footTargetPitch: f.footTargetPitch, footTargetRoll: f.footTargetRoll,
      hipY: f.hipY, comY: f.comY, comVY: f.comVY,
      fzL: f.fzL, fzR: f.fzR, fzUse: f.fzUse, fzUseR: f.fzUseR,
      fzDesired: f.fzDesired, fzCmd: f.fzCmd, fzTotalDesired: f.fzTotalDesired, fzShare: f.fzShare,
      fzAbsFloor: f.fzAbsFloor, fzAbsMax: f.fzAbsMax,
      qpFeasible: f.qpFeasible, qpUse: f.qpUse, qpFzL: f.qpFzL, qpFzR: f.qpFzR, qpTotalFz: f.qpTotalFz, qpFzTotal: f.qpFzTotal, qpAY: f.qpAY, qpCopXL: f.qpCopXL, qpCopXR: f.qpCopXR, qpFzRefL: f.qpFzRefL, qpFzRefR: f.qpFzRefR,
      contact: f.contact, contactR: f.contactR, supportCount: f.supportContactCount, latch: f.contactLatch,
      knee2Applied: f.knee2Applied, hip2Applied: f.hip2Applied, idUseHip: f.idUseHip, idUseKnee: f.idUseKnee, idUseAnkle: f.idUseAnkle, floatingActive: f.floatingActive, floatingAnkleLocal: f.floatingAnkleLocal, mixUse: f.mixUse, footSafe: f.footSafe, ankleBase: f.ankleBase, ankleCmdTrim: f.ankleCmdTrim, ankleFf: f.ankleFf, hipSec: f.hipSec, kneeSec: f.kneeSec, ankleSec: f.ankleSec, projHip: f.projHip, projKnee: f.projKnee, projAnkle: f.projAnkle, foot2Applied: f.foot2Applied, foot1AppliedR: f.foot1AppliedR, foot2AppliedR: f.foot2AppliedR,
      kneeFf: f.kneeFf, hipFf: f.hipFf, idKnee: f.idKnee, idHip: f.idHip, idAnkle: f.idAnkle,
      hipX: f.hipX, kneeX: f.kneeX, kneeY: f.kneeY, footX: f.footX,
      hipLX: f.hipLX, hipLY: f.hipLY, hipLZ: f.hipLZ,
      hipRX: f.hipRX, hipRY: f.hipRY, hipRZ: f.hipRZ,
      hipSep: f.hipSep, stanceWidth: f.stanceWidth,
      pelvisX: f.pelvisX, pelvisY: f.pelvisY, pelvisZ: f.pelvisZ,
      hipTargetLX: f.hipTargetLX, hipTargetLY: f.hipTargetLY, hipTargetLZ: f.hipTargetLZ,
      hipTargetRX: f.hipTargetRX, hipTargetRY: f.hipTargetRY, hipTargetRZ: f.hipTargetRZ,
      hipTargetSep: f.hipTargetSep,
      pelvisTargetX: f.pelvisTargetX, pelvisTargetY: f.pelvisTargetY, pelvisTargetZ: f.pelvisTargetZ,
      pelvisCenterErrX: f.pelvisCenterErrX, pelvisCenterErrY: f.pelvisCenterErrY, pelvisCenterErrZ: f.pelvisCenterErrZ,
      hipSepErr: f.hipSepErr,
      hip2a: f.hip2a, knee2a: f.knee2a, foot2a: f.foot2a,
      staticGate: f.staticGate, ikGate: f.ikGate, ikDev: f.ikDev,
      hipErrFz: f.hipErrFz, hipAccDes: f.hipAccDes, hipTargetForFz: f.hipTargetForFz,
      supportCopX: f.supportCopX, supportCopZ: f.supportCopZ, supportWrenchFeasible: f.supportWrenchFeasible,
      comX: f.comX, comZ: f.comZ,
    }));
    return { n: fr.length, first: pick[0] ?? null, last: pick[pick.length - 1] ?? null, pick };
  })()`);
  mkdirSync('.tmp', { recursive: true });
  writeFileSync('.tmp/chrome-probe.json', JSON.stringify(data, null, 2));
  if (!data) throw new Error('no __SQC_PROBE frames');
  const pick = data.pick;
  const f = (v, n = 3) => (Number.isFinite(v) ? v.toFixed(n) : '-');
  const wallSec = Math.max(1e-6, (Date.now() - realStart) / 1000);
  console.log(`frames=${data.n} firstT=${f(data.first?.t, 2)} lastT=${f(data.last?.t, 2)} wall=${wallSec.toFixed(2)}s fps=${(data.n / wallSec).toFixed(1)}`);
  console.log('last writers', JSON.stringify(writers));
  console.log('all writers', JSON.stringify(allWriters));
  const every = Math.max(1, Math.round(pick.length / 40));
  console.log('t footY pitch fzL fzR fzUse fzUseR fzTotDes qpUse qpTot qpDes qpAY qpRefL qpRefR qpCopL qpCopR share contact hipY comY');
  for (let i = 0; i < pick.length; i += every) {
    const x = pick[i];
    console.log(`${f(x.t, 2)} ${f(x.footY, 4)} ${f(x.footPitch, 1)} ${f(x.fzL, 0)} ${f(x.fzR, 0)} ${f(x.fzUse, 0)} ${f(x.fzUseR, 0)} ${f(x.fzTotalDesired, 0)} ${x.qpUse} ${f(x.qpTotalFz, 0)} ${f(x.qpFzTotal, 0)} ${f(x.qpAY, 1)} ${f(x.qpFzRefL, 0)} ${f(x.qpFzRefR, 0)} ${f(x.qpCopXL, 3)} ${f(x.qpCopXR, 3)} ${f(x.fzShare, 2)} ${x.contact}/${x.contactR} ${f(x.hipY, 4)} ${f(x.comY, 4)}`);
  }
  console.log('t hipX kneeX knee2a footX hipY footY fzUseL fzUseR fzActL fzActR knee2Ap hip2Ap kneeFf idKnee');
  for (let i = 0; i < pick.length; i += every) {
    const x = pick[i];
    console.log(`${f(x.t, 2)} ${f(x.hipX, 3)} ${f(x.kneeX, 3)} ${f(x.knee2a, 1)} ${f(x.footX, 3)} ${f(x.hipY, 4)} ${f(x.footY, 4)} ${f(x.fzUse, 0)} ${f(x.fzUseR, 0)} ${f(x.fzL, 0)} ${f(x.fzR, 0)} ${f(x.knee2Applied, 0)} ${f(x.hip2Applied, 0)} ${f(x.kneeFf, 0)} ${f(x.idKnee, 0)}`);
  }
  const lifts = pick.filter((x) => x.footY > 0.09);
  const minTot = pick.reduce((m, x) => Math.min(m, x.fzL + x.fzR), Infinity);
  console.log(`liftFrames(footY>0.09)=${lifts.length} firstLiftT=${lifts[0] ? f(lifts[0].t, 2) : '-'} maxFootY=${f(Math.max(...pick.map((x) => x.footY)), 4)} minFzTotal=${f(minTot, 0)}`);
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
} finally {
  kill();
  if (String(process.env.WP_KEEP_PROFILE ?? '0') !== '1') {
    await wait(300);
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
  }
}
