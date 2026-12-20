import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { worldAngles, DEG } from '../src/core/singleLegServo/singleLegFootPath';
import type { SingleLegState } from '../src/core/singleLegServo/singleLegReducedCommand';
import type { Stage0State } from '../src/core/servo/pipelineTypes';
import { World } from '../src/core/world';

// node tools/run.mjs probe-single-leg-regression l in 8 1.103 3009 0.8 single
// 方向为 none/in/out/forward/back。冲量在进入单支撑后指定的仿真秒数施加。
// 最后一个参数可指定预期 single/step，失败时返回非零退出码。
const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __PRED_OFF_RT?: boolean;
  __SQC_WEB_SEED?: number;
  __SQC_SLS_STATE?: SingleLegState;
  __SQC_STAGE0?: Stage0State;
};
const [side = 'l', direction = 'none', jArg = '0', delayArg = '1.4',
  seedArg = '3009', entryArg = '0.8', expected] = g.__PROBE_ARGS ?? [];
const [impulse, delay, seed, entry] = [jArg, delayArg, seedArg, entryArg].map(Number);
if ((side !== 'l' && side !== 'r') || !['none', 'in', 'out', 'forward', 'back'].includes(direction)
  || ![impulse, delay, seed, entry].every(x => Number.isFinite(x) && x >= 0)
  || delay >= 10 || (direction !== 'none' && impulse <= 0) || (direction === 'none' && impulse !== 0)
  || (expected !== undefined && expected !== 'single' && expected !== 'step')) {
  throw new Error('参数无效');
}
g.__SQC_WEB_SEED = seed;
g.__PRED_OFF_RT = true;
process.env.V3_AR_MODE ??= 'assist';
const swingSide = side === 'l' ? 'r' : 'l';
const stanceIndex = side === 'l' ? 0 : 1;
const swingIndex = 1 - stanceIndex;
const inward = side === 'l' ? -1 : 1;

let rng = (seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let x = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
const report = console.log;
console.log = () => {};
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
w.controller = ctl;
w.reset();
const bodyIndex = (key: string) => w.body.indexByKey.get(key)!;
const part = (key: string) => w.body.bodies[bodyIndex(key)]!;
const stanceFoot = part('foot_' + side), swingFoot = part('foot_' + swingSide);
const torso = part('torso'), chest = part('spine4');
const p = w.perception;
const weight = w.sk.massTotal * 9.81;
const sole = ['foot_', 'arch_', 'mfoot_'].flatMap(key => w.body.collidersByBody[bodyIndex(key + swingSide)] ?? []);
if (!sole.length) throw new Error('找不到摆脚碰撞体');
const soleY = (): number => Math.min(...sole.map(c => {
  const { x, y, z, w } = c.rotation();
  const yx = 2 * (x * y + w * z), yy = 1 - 2 * (x * x + z * z), yz = 2 * (y * z - w * x);
  const half = c.halfExtents();
  const radiusY = half ? Math.abs(yx) * half.x + Math.abs(yy) * half.y + Math.abs(yz) * half.z
    : c.radius() + Math.abs(yy) * c.halfHeight();
  return c.translation().y - radiusY;
}));
const distance = (a: ArrayLike<number>, b: ArrayLike<number>): number =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
while (w.clock < entry) w.advance(1);
if (!ctl.startSingleLeg(side)) throw new Error('单腿命令未启动');
const started = w.clock;
const entryFoot = swingFoot.translation();
const entrySoleY = soleY();
let singleAt: number | null = null, leftSingleAt: number | null = null, pushedAt: number | null = null;
let endedAt: number | null = null, landed = false, fell = false, emergency = false;
let singleLost = false, singleRecoveredIn: number | null = null, goodSince: number | null = null;
let minComHeight = Infinity, minSoleRise = Infinity, minForward = Infinity, maxRoll = 0;
let maxStanceSlide = 0, peakStanceSlip = 0, maxPostDrift = 0, postDoubleGap = 0, maxPostDoubleGap = 0;
let maxCopJump = 0, maxLoadJump = 0;
let holdAt: number | null = null, holdDrift = 0, holdCom0: [number, number] | null = null;
let holdGap = 0, maxHoldGap = 0, holdPassed = false, exitedHold = false, resultAtHold: string | null = null;
let holdEndAt: number | null = null;
let prePushCom = [0, 0], prePushFoot = stanceFoot.translation(), endCom = [0, 0];
let prevCop: { x: number; z: number } | undefined, prevLandingLoad: number | undefined;
let s: SingleLegState | undefined;
const phases: Array<{ phase: string; t: number }> = [];
while (w.clock - started < 32) {
  if (singleAt !== null && leftSingleAt === null && impulse > 0 && pushedAt === null
    && w.clock - singleAt >= delay) {
    pushedAt = w.clock;
    prePushCom = [p.com[0]!, p.com[2]!];
    prePushFoot = stanceFoot.translation();
    torso.applyImpulse({
      x: direction === 'forward' ? impulse : direction === 'back' ? -impulse : 0, y: 0,
      z: direction === 'in' ? inward * impulse : direction === 'out' ? -inward * impulse : 0,
    }, true);
  }
  w.advance(1);
  const now = w.clock;
  const sNow = g.__SQC_SLS_STATE;
  if (!sNow) {
    if (!ctl.singleLegActive) {
      if (endedAt === null) { endedAt = now; endCom = [p.com[0]!, p.com[2]!]; }
      maxPostDrift = Math.max(maxPostDrift, distance([p.com[0]!, p.com[2]!], endCom));
      postDoubleGap = p.feet[stanceIndex]!.contact && p.feet[swingIndex]!.contact ? 0 : postDoubleGap + w.dt;
      maxPostDoubleGap = Math.max(maxPostDoubleGap, postDoubleGap);
      if (now - endedAt >= 2) break;
    }
    if (p.com[1]! < 0.55) { fell = true; break; }
    continue;
  }
  s = sNow;
  if (phases.at(-1)?.phase !== s.phase) phases.push({ phase: s.phase, t: now - started });
  minComHeight = Math.min(minComHeight, p.com[1]!);
  const roll = Math.abs(worldAngles(chest.rotation())[0] / DEG);
  const foot = p.feet[swingIndex]!, support = p.feet[stanceIndex]!;
  const pos = swingFoot.translation();
  const stancePos = stanceFoot.translation();
  emergency ||= s.emergencyLand === true;
  if (s.phase === 'hold') {
    if (holdAt === null) { holdAt = now; holdCom0 = [p.com[0]!, p.com[2]!]; }
    holdGap = support.contact && foot.contact ? 0 : holdGap + w.dt;
    maxHoldGap = Math.max(maxHoldGap, holdGap);
    holdDrift = Math.max(holdDrift, distance([p.com[0]!, p.com[2]!], holdCom0!));
    if (!exitedHold && now - holdAt >= 2.0) {
      holdPassed = holdDrift <= 0.05 && maxHoldGap <= 0.10;
      resultAtHold = s.result ?? null;
      holdEndAt = now;
      exitedHold = true;
      ctl.stopSingleLeg();
    }
  }
  if (s.phase === 'single') {
    if (singleAt === null) {
      singleAt = now;
      if (!impulse) prePushFoot = stancePos;
    }
    const airborne = !foot.contact && support.contact;
    singleLost ||= !airborne;
    if (now - singleAt >= 0.8) {
      minForward = Math.min(minForward, pos.x - entryFoot.x);
      minSoleRise = Math.min(minSoleRise, soleY() - entrySoleY);
      maxRoll = Math.max(maxRoll, roll);
    }
    if (pushedAt !== null && !singleLost && singleRecoveredIn === null) {
      const good = s.legal && roll <= 3 && distance([p.com[0]!, p.com[2]!], prePushCom) <= 0.015
        && Math.hypot(p.comVel[0]!, p.comVel[2]!) <= 0.03;
      goodSince = good ? goodSince ?? now : null;
      if (goodSince !== null && now - goodSince >= 0.25) singleRecoveredIn = goodSince - pushedAt;
    }
    if (!impulse || pushedAt !== null) {
      maxStanceSlide = Math.max(maxStanceSlide, Math.hypot(stancePos.x - prePushFoot.x, stancePos.z - prePushFoot.z));
      peakStanceSlip = Math.max(peakStanceSlip, g.__SQC_STAGE0?.feet[stanceIndex]?.slipSpeed ?? 0);
    }
  } else if (singleAt !== null) {
    leftSingleAt ??= now;
  }
  if (s.phase === 'land' || s.phase === 'settle' || s.phase === 'return') {
    landed ||= foot.contact;
    if (s.copRef && prevCop) maxCopJump = Math.max(maxCopJump, distance([s.copRef.x, s.copRef.z], [prevCop.x, prevCop.z]));
    const share = foot.fz / weight;
    if (prevLandingLoad !== undefined) maxLoadJump = Math.max(maxLoadJump, Math.abs(share - prevLandingLoad));
    prevLandingLoad = share;
  } else {
    prevLandingLoad = undefined;
  }
  prevCop = s.copRef;
  if (!ctl.singleLegActive) {
    if (endedAt === null) {
      endedAt = now;
      endCom = [p.com[0]!, p.com[2]!];
    }
    maxPostDrift = Math.max(maxPostDrift, distance([p.com[0]!, p.com[2]!], endCom));
    postDoubleGap = support.contact && foot.contact ? 0 : postDoubleGap + w.dt;
    maxPostDoubleGap = Math.max(maxPostDoubleGap, postDoubleGap);
    if (now - endedAt >= 2) break;
  }
  if (p.com[1]! < 0.55) {
    fell = true;
    break;
  }
}
const singleSeconds = singleAt !== null ? (leftSingleAt ?? w.clock) - singleAt : 0;
const handedOff = !fell && endedAt !== null && w.clock - endedAt >= 2
  && maxPostDrift <= 0.05 && maxPostDoubleGap <= 0.10;
const maintained = !singleLost && singleSeconds >= 10 && (!impulse || singleRecoveredIn !== null);
const finalResult = resultAtHold ?? s?.result ?? null;
const mode = !fell && maintained && finalResult === 'held-step' && holdPassed && minForward >= 0.13
  && minSoleRise >= 0.02 ? 'single'
  : !fell && finalResult === 'recovered-step' && holdPassed
    && (emergency || singleRecoveredIn !== null || maintained) ? 'step' : 'failed';
report(JSON.stringify({
  side, direction, impulse, delay, seed, entry, mode, result: finalResult, fell, handedOff, landed,
  emergency, singleSeconds, singleLost, singleRecoveredIn,
  holdSeconds: holdAt !== null ? Math.max(0, (holdEndAt ?? w.clock) - holdAt) : 0, holdPassed, holdDrift, maxHoldGap,
  minForward, minSoleRise, maxRoll, minComHeight, maxStanceSlide, peakStanceSlip,
  maxPostDrift, maxPostDoubleGap, maxCopJump, maxLoadJump, phases,
}, (_, value) => typeof value === 'number' && Number.isFinite(value) ? +value.toFixed(5) : value));
if (expected && mode !== expected) process.exitCode = 1;
