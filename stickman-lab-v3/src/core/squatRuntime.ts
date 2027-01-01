import { ARM_BODY_KEYS } from './skeleton';
import type { World } from './world';
import type { ControlModule } from './control';
import { captureSquatCourt, type CourtState } from './court';
import { squatFrame } from './servo/squat';
import { supportClean } from './servo/supportClean';
import { freezeUpperStep } from './servo/rescue';
import { setHandoffTorque } from './squatHandoffContext';
import { resetFootSensor } from './servo/footContact';
import { resetFootPoseRefs } from './servo/stage0';
import { getStage0 } from './servo/stage0Frame';
import { resetFootAnchors } from './servo/footGrip';
import { resetAnklePosture } from './servo/anklePosture';
import { resetFootLateral } from './servo/supportReg';
import { resetFzBudget } from './servo/fzBudget';
import { qConj, qInvRotateVec, qMul, qOf, qRotateVec } from './quat';
import { requestStandRighting, isStandRightingSettled, getStandArmHomeTargets, getStandHomeFeet, getStandHomeFootYaw, getStandHomeFootYawOffset } from './standServo/standRighting';
import { ensureJumpHome, getJumpHome, readSquatStanceFrame } from './squatStance';
import type { StepPlan } from './walkServo/walkStepPlan';



interface ArmSnap { key: string; p: [number, number, number]; q: { x: number; y: number; z: number; w: number } }

function saveArmPose(w: World): ArmSnap[] {
  const chest = w.body.torso();
  const c = chest.translation();
  const qc = qOf(chest.rotation());
  const out: ArmSnap[] = [];
  for (const key of ARM_BODY_KEYS) {
    const bi = w.body.indexByKey.get(key);
    if (bi === undefined) continue;
    const rb = w.body.bodies[bi]!;
    const p = rb.translation();
    const qb = qOf(rb.rotation());
    const pl = new Float64Array(3);
    qInvRotateVec(qc, p.x - c.x, p.y - c.y, p.z - c.z, pl);
    out.push({ key, p: [pl[0]!, pl[1]!, pl[2]!], q: qMul(qConj(qc), qb) });
  }
  return out;
}

function restoreArmPose(w: World, snaps: ArmSnap[]): void {
  if (snaps.length === 0) return;
  const chest = w.body.torso();
  const c = chest.translation();
  const qc = qOf(chest.rotation());
  for (const s of snaps) {
    const bi = w.body.indexByKey.get(s.key);
    if (bi === undefined) continue;
    const rb = w.body.bodies[bi]!;
    const pw = new Float64Array(3);
    qRotateVec(qc, s.p[0], s.p[1], s.p[2], pw);
    rb.setTranslation({ x: c.x + pw[0]!, y: c.y + pw[1]!, z: c.z + pw[2]! }, true);
    rb.setRotation(qMul(qc, s.q), true);
    rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
    rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  w.body.updateDofState();
}


interface BodySnap { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number }
function saveAllPose(w: World): BodySnap[] {
  return w.body.allBodies.map((rb) => {
    const t = rb.translation(); const q = rb.rotation();
    return { x: t.x, y: t.y, z: t.z, qx: q.x, qy: q.y, qz: q.z, qw: q.w };
  });
}
function restoreAllPose(w: World, snaps: BodySnap[]): void {
  for (let i = 0; i < w.body.allBodies.length && i < snaps.length; i++) {
    const rb = w.body.allBodies[i]!; const s = snaps[i]!;
    rb.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
    rb.setRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw }, true);
    rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
    rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  w.body.updateDofState();
}

export interface SquatStepResult {
  court: CourtState | null;
  handoff: boolean;
  handoffT: number;
}

export class SquatRuntime {
  court: CourtState | null = null;
  finished = false;
  handoffT = -1;
  private pending = false;
  private armed = false;
  private autoRise = false;
  private squatHoldT = -1;
  private riseSupportSince = -1;
  private riseReadySince = -1;
  private awaitRighting = false;
  private rightingT = 0;
  private rightingMaxT = 2.5;
  private armStartPose: ArmSnap[] = [];
  private preSteps: Array<{ support: 'l' | 'r'; swing: 'l' | 'r'; plan: StepPlan }> = [];
  private preIndex = 0;
  private prePhase: 'idle' | 'center' | 'wait-start' | 'walking' | 'settle' = 'idle';
  private preTimer = 0;
  private preRounds = 0;
  private preAnchor: { cx: number; cz: number; fwdX: number; fwdZ: number; baseYaw: number; yawL: number; yawR: number } | null = null;
  private preCenterDur = 1.2;
  private readonly ctx: { sensors: ControlModule['sensors']; bal: ControlModule['warner']; body: World['body']; world: World };

  constructor(
    readonly world: World,
    readonly control: ControlModule,
    private readonly opts: { skipPreAlign?: boolean } = {},
  ) {
    this.ctx = { sensors: control.sensors, bal: control.warner, body: world.body, world };
  }

  start(): void {
    const { world: w, control: ctl } = this;
    if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_JUMP_MODE ?? '') === '1') {
      ensureJumpHome(w);
    }
    this.court = null;
    this.finished = false;
    this.handoffT = -1;
    this.pending = true;
    this.armed = false;
    this.autoRise = false;
    this.squatHoldT = -1;
    this.riseSupportSince = -1;
    this.riseReadySince = -1;
    this.riseSupportSince = -1;
    this.awaitRighting = true;
    this.rightingT = 0;
    this.preSteps = [];
    this.preIndex = 0;
    this.prePhase = 'idle';
    this.preTimer = 0;
    this.armStartPose = saveArmPose(w);
    // 起立专属状态跨局清空，避免上一局 handoff/trail 让新命令用旧相位启动。
    {
      const g = globalThis as { __SQC_RISE_HANDOFF?: unknown; __SQC_RISE_CMD?: unknown; __SQC_RISE_TRAIL?: unknown[] };
      delete g.__SQC_RISE_HANDOFF;
      delete g.__SQC_RISE_CMD;
      if (Array.isArray(g.__SQC_RISE_TRAIL)) g.__SQC_RISE_TRAIL.length = 0;
      delete (globalThis as { __SQC_CMD_PD?: unknown }).__SQC_CMD_PD;
      (globalThis as unknown as { __SQC_CMD_PD_TRAIL?: unknown[] }).__SQC_CMD_PD_TRAIL = [];
      delete (globalThis as { __SQC_RISE_SUPPORT?: unknown }).__SQC_RISE_SUPPORT;
      delete (globalThis as { __SQC_STAGE1_DYNAMIC?: unknown }).__SQC_STAGE1_DYNAMIC;
      delete (globalThis as { __SQC_STAGE1_DYNAMIC_PHASE?: unknown }).__SQC_STAGE1_DYNAMIC_PHASE;
      delete (globalThis as { __SQC_RISE_STAGE0?: unknown }).__SQC_RISE_STAGE0;
      delete (globalThis as { __SQC_RISE_STAGE1?: unknown }).__SQC_RISE_STAGE1;
      (globalThis as unknown as { __SQC_RISE_SUPPORT_TRAIL?: unknown[] }).__SQC_RISE_SUPPORT_TRAIL = [];
      (globalThis as unknown as { __SQC_RISE_STAGE0_TRAIL?: unknown[] }).__SQC_RISE_STAGE0_TRAIL = [];
      // Clear every rise/Stage1-owned global. Without this a completed rise leaves
      // RISE_CMD/RISE_HANDOFF/AUTO_RISE/USE_STAGE1/stale Stage1 state behind and the
      // next squat is polluted until a full page refresh.
      const g2 = globalThis as Record<string, unknown>;
      const keep = new Set([
        '__SQC_PROBE', '__SQC_MAIN_READY', '__SQC_FRAME_COUNT', '__SQC_LAST_FRAME_AT',
        '__SQC_WEB_SEED', '__SQC_IS_SEEDED', '__SQC_REASSEMBLE_STATE',
      ]);
      for (const k of Object.keys(g2)) {
        if (!/^__(SQC|SQR)_/.test(k)) continue;
        if (keep.has(k) || typeof g2[k] === 'function') continue;
        delete g2[k];
      }
    }
    const envS = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
    if (envS) envS.SQC_RISE_HOLD_T = '999';
    ctl.actions.abort();
    ctl.actions.idleEnabled = false;
    ctl.manual.clear();
    w.controller = ctl;
    w.driveEnabled = true;
    (globalThis as { __SQC_RISE_WORLD?: unknown }).__SQC_RISE_WORLD = w;
    w.switchPoseState('stand');
    ctl.resetCourt();
    {
      const envR = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
      if (!this.opts.skipPreAlign && String(envR.SQC_PRE_SQUAT_RIGHTING ?? '0') === '1') {
        this.awaitRighting = true;
        this.rightingT = 0;
        this.rightingMaxT = Math.max(0.5, Number(envR.SQC_PRE_SQUAT_RIGHTING_T ?? 2.5) || 2.5);
        this.preSteps = [];
        this.preIndex = 0;
        this.preTimer = 0;
        this.preRounds = 0;
        this.preAnchor = null;
        this.prePhase = 'idle';
        this.pending = false;
        requestStandRighting(w, false, true);
        (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
          active: true, total: 0, phase: 'righting', t: +w.clock.toFixed(2), timer: 0,
        };
        return;
      }
    }
    // 行走末步已对齐并已由 StandCommand 稳定站立：不再用 world-home StandRighting 预对齐
    // （它会把行走后不在世界原点的 COM 往旧 home 拉，造成侧移/冲击后再交给蹲下）。
    // 蹲下前先做站姿归一：脚距/脚位偏离标准站姿时，用低净空微抬步把脚挪回。
    this.awaitRighting = false;
    this.preAnchor = null;
    const skipPreAlign = !!this.opts.skipPreAlign;
    const envNow = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
    const jumpPreHome = String(envNow.SQC_PRE_SQUAT_HOME ?? '0') === '1';
    // 跳前先横向回中到固定 home：正常站立伺服会保留一点 COM 横偏，直接蹲下会被放大。
    if (!skipPreAlign && jumpPreHome) {
      const home = getJumpHome(w);
      const comNow = new Float64Array(3);
      w.body.com(comNow);
      if (home) {
        const dz = home.midZ - comNow[2]!;
        if (Math.abs(dz) > 0.004) {
          const dur = Math.max(0.3, Math.min(2.0, Number(envNow.SQC_PRE_CENTER_DUR ?? 1.2) || 1.2));
          const cGain = Math.max(0.2, Math.min(1.5, Number(envNow.SQC_PRE_CENTER_GAIN ?? 0.56) || 0.56));
          const started = ctl.startStandTurn({
            hipYaw: 0, duration: dur, ankleYawShare: 0, ankleRollComp: 0,
            comShiftZ: Math.max(-0.05, Math.min(0.05, dz * cGain)),
          });
          if (started) {
            this.preCenterDur = dur;
            this.prePhase = 'center';
            this.preSteps = [];
            this.preIndex = 0;
            this.preTimer = 0;
            this.pending = false;
            (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
              active: true, total: 0, phase: 'center', t: +w.clock.toFixed(2), timer: 0, dz: +dz.toFixed(4),
            };
            return;
          }
        }
      }
    }
    this.preSteps = skipPreAlign ? [] : this.computePreSquatAlign();
    this.preIndex = 0;
    this.preTimer = 0;
    if (this.preSteps.length > 0) {
      this.prePhase = 'wait-start';
      this.pending = false;
      (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
        active: true, total: this.preSteps.length, index: 1,
        phase: 'wait-start', t: +w.clock.toFixed(2), timer: 0,
        step: {
          support: this.preSteps[0]!.support, swing: this.preSteps[0]!.swing,
          targetX: this.preSteps[0]!.plan.targetX, targetZ: this.preSteps[0]!.plan.targetZ,
          clearance: this.preSteps[0]!.plan.clearance,
        },
      };
    } else {
      this.prePhase = 'idle';
      (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
        active: false, done: true, total: 0, reason: skipPreAlign ? 'skip-jump' : 'already-aligned', t: +w.clock.toFixed(2),
      };
      ctl.actions.play('squatDown');
    }
  }

  private capturePreAlignAnchor(): void {
    const { world: w } = this;
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
    const numE = (k: string, d: number): number => {
      const v = Number(env[k]);
      return Number.isFinite(v) ? v : d;
    };
    const com = new Float64Array(3);
    w.body.com(com);
    const stF = readSquatStanceFrame(w);
    const fwdX = stF.footFwdX, fwdZ = stF.footFwdZ;
    const baseYaw = Math.atan2(-fwdZ, fwdX);
    const off = getStandHomeFootYawOffset(w);
    const homeYawOff = off ?? { l: 0, r: 0 };
    // 允许无 reset 时按当前朝向建立局部标准轴；不依赖世界原点。
    void numE;
    this.preAnchor = {
      cx: com[0]!, cz: com[2]!, fwdX, fwdZ, baseYaw,
      yawL: baseYaw + homeYawOff.l, yawR: baseYaw + homeYawOff.r,
    };
  }

  /** 蹲下前站姿归一：目标为当前 COM 正下方、朝向对齐、默认 30cm 站距；3cm 容差内不挪脚。 */
  private computePreSquatAlign(): Array<{ support: 'l' | 'r'; swing: 'l' | 'r'; plan: StepPlan }> {
    const { world: w, control: ctl } = this;
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
    const num = (k: string, d: number): number => {
      const v = Number(env[k]);
      return Number.isFinite(v) ? v : d;
    };
    if (String(env.SQC_PRE_SQUAT_SPACING_ONLY ?? '0') === '1' && !this.preAnchor) this.capturePreAlignAnchor();
    // 注意：start() 刚调用 resetCourt() 清过 sensors；这里必须从 body 读实时 COM，
    // 不能用 ctl.sensors.com（否则会得到 0，把脚目标算到世界原点）。
    const comBuf = new Float64Array(3);
    w.body.com(comBuf);
    let cx = comBuf[0]!;
    let cz = comBuf[2]!;
    const homeForTarget = String(env.SQC_PRE_SQUAT_HOME ?? '0') === '1' ? getJumpHome(w) : null;
    if (homeForTarget) { cx = homeForTarget.midX; cz = homeForTarget.midZ; }
    const st = getStage0(w, ctl);
    const fL = st.feet[0]!;
    const fR = st.feet[1]!;
    if (!fL.contact || !fR.contact) return [];
    const footBody = (side: 'l' | 'r'): { x: number; z: number } => {
      const bi = w.body.indexByKey.get(`foot_${side}`);
      if (bi === undefined) return { x: 0, z: 0 };
      const p = w.body.bodies[bi]!.translation();
      return { x: p.x, z: p.z };
    };
    const pL = footBody('l');
    const pR = footBody('r');
    if (String(env.SQC_JUMP_MODE ?? '0') === '1') {
      // 跳跃只检查两件简单事：双脚间距在可用范围、COM 在双脚中点附近。
      // 都合适就直接蹲（不再为了几毫米/yaw 微调去走碎步）；只有明显不合格才挪一只脚。
      const anchor = this.preAnchor!;
      const stF = readSquatStanceFrame(w);
      const fwdX = stF.footFwdX, fwdZ = stF.footFwdZ;
      const latX = -fwdZ, latZ = fwdX;
      const midX = 0.5 * (pL.x + pR.x), midZ = 0.5 * (pL.z + pR.z);
      const span = Math.abs((pL.x - pR.x) * latX + (pL.z - pR.z) * latZ);
      const comOff = Math.hypot(comBuf[0]! - midX, comBuf[2]! - midZ);
      const widthOk = span >= Math.max(0.20, num('SQC_PRE_SQUAT_WIDTH_MIN', 0.285))
        && span <= Math.min(0.44, num('SQC_PRE_SQUAT_WIDTH_MAX', 0.38));
      const centerOk = comOff <= Math.max(0.02, num('SQC_PRE_SQUAT_CENTER_TOL', 0.045));
      if (widthOk && centerOk) return [];
      const spW = Math.max(0.20, Math.min(0.44, num('SQC_PRE_SQUAT_WIDTH', 0.32)));
      const spTol = Math.max(0.008, num('SQC_PRE_SQUAT_TOL', 0.015));
      const maxStep = Math.max(0.02, num('SQC_PRE_SQUAT_MAX_STEP', 0.075));
      const tLx = anchor.cx + latX * spW * 0.5, tLz = anchor.cz + latZ * spW * 0.5;
      const tRx = anchor.cx - latX * spW * 0.5, tRz = anchor.cz - latZ * spW * 0.5;
      const eLx = tLx - pL.x, eLz = tLz - pL.z;
      const eRx = tRx - pR.x, eRz = tRz - pR.z;
      const eL = Math.hypot(eLx, eLz), eR = Math.hypot(eRx, eRz);
      const needL = eL > spTol, needR = eR > spTol;
      if (!needL && !needR) return [];
      let swing: 'l' | 'r';
      if (needL && needR) swing = eL >= eR ? 'l' : 'r';
      else swing = needL ? 'l' : 'r';
      const support: 'l' | 'r' = swing === 'l' ? 'r' : 'l';
      const ex = swing === 'l' ? eLx : eRx;
      const ez = swing === 'l' ? eLz : eRz;
      const len = Math.hypot(ex, ez);
      const scale = len > maxStep ? maxStep / len : 1;
      const base = swing === 'l' ? pL : pR;
      const clearance = Math.max(0.012, Math.min(0.028, 0.012 + 0.18 * Math.min(len, maxStep)));
      return [{
        support, swing,
        plan: {
          side: swing, kind: 'align', forward: 0, lateral: 0, yaw: 0,
          targetX: base.x + ex * scale, targetZ: base.z + ez * scale,
          clearance, maxFeedback: 0.02,
        },
      }];
    }
    if (String(env.SQC_PRE_SQUAT_SPACING_ONLY ?? '0') === '1') {
      // 相对局部标准站姿：起始时冻结标准轴/中心（当前 COM + 双脚平均朝向），
      // 目标双脚并排对称于该中心，脚朝向恢复标准外展角。每步后对照同一目标重规划，
      // 不再把目标绑在实时 COM 上（否则脚动导致 COM 动、目标跟着跑，越挪越偏）。
      const anchor = this.preAnchor!;
      const spW = Math.max(0.20, Math.min(0.44, num('SQC_PRE_SQUAT_WIDTH', 0.32)));
      const spTol = Math.max(0.006, num('SQC_PRE_SQUAT_TOL', 0.015));
      const yawTol = Math.max(0.02, num('SQC_PRE_SQUAT_YAW_TOL', 0.08));
      const maxStep = Math.max(0.02, num('SQC_PRE_SQUAT_MAX_STEP', 0.075));
      const fwdX = anchor.fwdX, fwdZ = anchor.fwdZ;
      const latX = -fwdZ, latZ = fwdX;
      const yawNow = (side: 'l' | 'r'): number => {
        const bi = w.body.indexByKey.get(`foot_${side}`);
        if (bi === undefined) return 0;
        const q = w.body.bodies[bi]!.rotation();
        const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
        const x = q.x / n, y = q.y / n, z = q.z / n, ww = q.w / n;
        const fx = 1 - 2 * (y * y + z * z);
        const fz = 2 * (x * z - y * ww);
        return Math.atan2(-fz, fx);
      };
      const wrapA = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
      const tLx = anchor.cx + latX * spW * 0.5, tLz = anchor.cz + latZ * spW * 0.5;
      const tRx = anchor.cx - latX * spW * 0.5, tRz = anchor.cz - latZ * spW * 0.5;
      const eLx = tLx - pL.x, eLz = tLz - pL.z;
      const eRx = tRx - pR.x, eRz = tRz - pR.z;
      const eL = Math.hypot(eLx, eLz), eR = Math.hypot(eRx, eRz);
      const dYawL = wrapA(anchor.yawL - yawNow('l'));
      const dYawR = wrapA(anchor.yawR - yawNow('r'));
      const needL = eL > spTol || Math.abs(dYawL) > yawTol;
      const needR = eR > spTol || Math.abs(dYawR) > yawTol;
      if (!needL && !needR) return [];
      let swing: 'l' | 'r';
      if (needL && needR) swing = fL.fz <= fR.fz ? 'l' : 'r';
      else swing = needL ? 'l' : 'r';
      const support: 'l' | 'r' = swing === 'l' ? 'r' : 'l';
      const ex = swing === 'l' ? eLx : eRx;
      const ez = swing === 'l' ? eLz : eRz;
      const len = Math.hypot(ex, ez);
      const scale = len > maxStep ? maxStep / len : 1;
      const base = swing === 'l' ? pL : pR;
      const dyaw = Math.max(-0.35, Math.min(0.35, swing === 'l' ? dYawL : dYawR));
      const clearance = Math.max(0.012, Math.min(0.028, 0.012 + 0.18 * Math.min(len, maxStep)));
      return [{
        support, swing,
        plan: {
          side: swing, kind: 'align', forward: 0, lateral: 0, yaw: dyaw,
          targetX: base.x + ex * scale, targetZ: base.z + ez * scale,
          clearance, maxFeedback: 0.02,
        },
      }];
    }
    const footYaw = (side: 'l' | 'r'): number => {
      const bi = w.body.indexByKey.get(`foot_${side}`);
      if (bi === undefined) return 0;
      const q = w.body.bodies[bi]!.rotation();
      return Math.atan2(2 * (q.y * q.w - q.z * q.x), 1 - 2 * (q.y * q.y + q.z * q.z));
    };
    const yL = footYaw('l'), yR = footYaw('r');
    const homeYaw = getStandHomeFootYaw(w);
    const yawErr = (now: number, ref: number): number => Math.abs(Math.atan2(Math.sin(now - ref), Math.cos(now - ref)));
    const yawTol = Math.max(0.02, num('SQC_PRE_SQUAT_YAW_TOL', 0.08));
    const yErrL = homeYaw ? yawErr(yL, homeYaw.l) : 0;
    const yErrR = homeYaw ? yawErr(yR, homeYaw.r) : 0;
    // 用 Stage0 同一拍滤波载荷决定先后：先挪轻载脚（支撑重载脚），避免压向未承重脚。
    const fzL = fL.fz;
    const fzR = fR.fz;
    const frame = readSquatStanceFrame(w);
    const fx = homeForTarget ? homeForTarget.fwdX : frame.fwdX;
    const fz = homeForTarget ? homeForTarget.fwdZ : frame.fwdZ;
    const lx = -fz, lz = fx;
    // 蹲起支撑脚距：30cm 左右（可调）；不再沿用行走/站立的 0.31~0.32m 实测值硬夹，
    // 也不拉到过宽。SQC_PRE_SQUAT_WIDTH 可覆盖，允许范围 [0.26, 0.40]。
    const widthMin = num('SQC_PRE_SQUAT_WIDTH_MIN', 0.26);
    const widthMax = num('SQC_PRE_SQUAT_WIDTH_MAX', 0.40);
    const width = Math.max(widthMin, Math.min(widthMax, num('SQC_PRE_SQUAT_WIDTH', 0.30)));
    // 脚距在 30cm 左右且中点在 COM 附近（<=3cm）时不折腾脚，避免只挪一只脚造成不对称站姿。
    const tol = Math.max(0.006, num('SQC_PRE_SQUAT_TOL', 0.03));
    const tL = { x: cx + lx * width * 0.5, z: cz + lz * width * 0.5 };
    const tR = { x: cx - lx * width * 0.5, z: cz - lz * width * 0.5 };
    const eL = Math.hypot(pL.x - tL.x, pL.z - tL.z);
    const eR = Math.hypot(pR.x - tR.x, pR.z - tR.z);
    // 行走后脚体可能被扭歪 5~10°；只按位置容差会漏掉偏航的脚，蹲起时左右受力/滚动不对称。
    const needL = eL > tol || yErrL > yawTol, needR = eR > tol || yErrR > yawTol;
    if (!needL && !needR) return [];
    const order: Array<'l' | 'r'> = needL && needR
      ? (fzL <= fzR ? ['l', 'r'] : ['r', 'l'])
      : needL ? ['l'] : ['r'];
    const steps: Array<{ support: 'l' | 'r'; swing: 'l' | 'r'; plan: StepPlan }> = [];
    for (const swing of order) {
      const target = swing === 'l' ? tL : tR;
      const err = swing === 'l' ? eL : eR;
      const yawNow = swing === 'l' ? yL : yR;
      const yawRef = homeYaw ? (swing === 'l' ? homeYaw.l : homeYaw.r) : yawNow;
      const dyaw = Math.atan2(Math.sin(yawRef - yawNow), Math.cos(yawRef - yawNow));
      const support: 'l' | 'r' = swing === 'l' ? 'r' : 'l';
      const clearance = Math.max(0.010, Math.min(0.026, 0.010 + 0.25 * err));
      steps.push({
        support, swing,
        plan: {
          side: swing, kind: 'align', forward: 0, lateral: 0, yaw: dyaw,
          targetX: target.x, targetZ: target.z,
          clearance, maxFeedback: 0.02,
        },
      });
    }
    return steps;
  }

  private finishPreAlign(): SquatStepResult {
    const { world: w, control: ctl } = this;
    this.prePhase = 'idle';
    this.preSteps = [];
    this.preIndex = 0;
    this.preRounds = 0;
    this.preAnchor = null;
    (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
      active: false, done: true, t: +w.clock.toFixed(2),
    };
    this.court = null;
    this.finished = false;
    this.handoffT = -1;
    this.pending = true;
    this.armed = false;
    this.autoRise = false;
    this.squatHoldT = -1;
    this.riseSupportSince = -1;
    this.riseReadySince = -1;
    this.awaitRighting = false;
    ctl.actions.idleEnabled = false;
    ctl.manual.clear();
    w.controller = ctl;
    w.driveEnabled = true;
    w.switchPoseState('stand');
    ctl.resetCourt();
    ctl.actions.play('squatDown');
    return { court: null, handoff: false, handoffT: this.handoffT };
  }

  private stepPreAlign(): SquatStepResult {
    const { world: w, control: ctl } = this;
    const g = globalThis as {
      __SQC_PRE_SQUAT_ALIGN?: Record<string, unknown>;
      __SQC_WALK_RESULT?: { status?: string; steps?: number };
    };
    const step = this.preSteps[this.preIndex] ?? null;
    const dbg: Record<string, unknown> = {
      active: true, total: this.preSteps.length, index: this.preIndex + 1,
      phase: this.prePhase, t: +w.clock.toFixed(2), timer: +this.preTimer.toFixed(2),
      step: step ? {
        support: step.support, swing: step.swing,
        targetX: step.plan.targetX, targetZ: step.plan.targetZ, clearance: step.plan.clearance,
      } : null,
    };
    g.__SQC_PRE_SQUAT_ALIGN = dbg;
    if (this.prePhase === 'center') {
      w.advance(1);
      this.preTimer += w.dt;
      const home = getJumpHome(w);
      const comNow = new Float64Array(3);
      w.body.com(comNow);
      const err = home ? Math.abs(comNow[2]! - home.midZ) : 0;
      const done = this.preTimer >= this.preCenterDur || (this.preTimer >= 0.35 && err <= 0.004);
      if (!done) {
        (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
          active: true, total: 0, phase: 'center', t: +w.clock.toFixed(2), timer: +this.preTimer.toFixed(2),
          dz: +(home ? home.midZ - comNow[2]! : 0).toFixed(4),
        };
        return { court: null, handoff: false, handoffT: this.handoffT };
      }
      ctl.stopStandTurn();
      this.prePhase = 'idle';
      this.preAnchor = null;
      this.preSteps = this.computePreSquatAlign();
      this.preIndex = 0;
      this.preTimer = 0;
      if (this.preSteps.length > 0) {
        this.prePhase = 'wait-start';
        (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
          active: true, total: this.preSteps.length, index: 1,
          phase: 'wait-start', t: +w.clock.toFixed(2), timer: 0,
          step: {
            support: this.preSteps[0]!.support, swing: this.preSteps[0]!.swing,
            targetX: this.preSteps[0]!.plan.targetX, targetZ: this.preSteps[0]!.plan.targetZ,
            clearance: this.preSteps[0]!.plan.clearance,
          },
        };
        return { court: null, handoff: false, handoffT: this.handoffT };
      }
      return this.finishPreAlign();
    }
    if (!step) return this.finishPreAlign();
    if (this.prePhase === 'wait-start') {
      w.advance(1);
      this.preTimer += w.dt;
      const st = getStage0(w, ctl);
      const feetOk = st.feet.every((f) => f.contact && f.footTilt < 8 * Math.PI / 180);
      if (this.preTimer >= 0.15 && feetOk) {
        const ok = ctl.startWalk(step.support, false, {
          targetSpeed: 0, stage2: true, app: true, maxSteps: 1, align: true, plan: step.plan,
        });
        if (ok) {
          this.prePhase = 'walking';
          this.preTimer = 0;
          dbg.started = true;
        }
      }
      if (this.preTimer > 8) {
        dbg.timeout = 'start';
        return this.replanPreAlign();
      }
      g.__SQC_PRE_SQUAT_ALIGN = dbg;
      return { court: null, handoff: false, handoffT: this.handoffT };
    }
    if (this.prePhase === 'walking') {
      w.advance(1);
      this.preTimer += w.dt;
      if (!ctl.walkActive && this.preTimer > 0.08) {
        dbg.result = g.__SQC_WALK_RESULT ?? null;
        if (ctl.singleLegActive) ctl.cancelSingleLeg();
        this.prePhase = 'settle';
        this.preTimer = 0;
      } else if (this.preTimer > 25) {
        dbg.timeout = 'walk';
        ctl.stopWalk();
        if (ctl.singleLegActive) ctl.cancelSingleLeg();
        this.prePhase = 'settle';
        this.preTimer = 0;
      }
      g.__SQC_PRE_SQUAT_ALIGN = dbg;
      return { court: null, handoff: false, handoffT: this.handoffT };
    }
    // settle: 让脚重新踩实、COM 收敛后再进入下一个挪脚或蹲下。
    w.advance(1);
    this.preTimer += w.dt;
    const st = getStage0(w, ctl);
    const calm = st.feet.every((f) => f.contact) && Math.hypot(st.comVX, st.comVZ) < 0.25;
    if ((this.preTimer >= 0.55 && calm) || this.preTimer >= 6) return this.replanPreAlign();
    g.__SQC_PRE_SQUAT_ALIGN = dbg;
    return { court: null, handoff: false, handoffT: this.handoffT };
  }

  private replanPreAlign(): SquatStepResult {
    const { world: w } = this;
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
    const maxRounds = Math.max(1, Number(env.SQC_PRE_SQUAT_ROUNDS ?? 8) || 8);
    this.preRounds++;
    if (this.preRounds >= maxRounds) {
      (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
        active: false, done: true, maxRounds: this.preRounds, t: +w.clock.toFixed(2),
      };
      return this.finishPreAlign();
    }
    this.preSteps = this.computePreSquatAlign();
    this.preIndex = 0;
    this.preTimer = 0;
    if (this.preSteps.length === 0) return this.finishPreAlign();
    this.prePhase = 'wait-start';
    const step = this.preSteps[0]!;
    (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
      active: true, total: this.preSteps.length, index: 1, round: this.preRounds + 1,
      phase: 'wait-start', t: +w.clock.toFixed(2), timer: 0,
      step: {
        support: step.support, swing: step.swing,
        targetX: step.plan.targetX, targetZ: step.plan.targetZ, clearance: step.plan.clearance,
      },
    };
    return { court: null, handoff: false, handoffT: this.handoffT };
  }

  private advancePreAlign(): SquatStepResult {
    this.preIndex++;
    this.preTimer = 0;
    if (this.preIndex >= this.preSteps.length) return this.finishPreAlign();
    this.prePhase = 'wait-start';
    const g = globalThis as { __SQC_PRE_SQUAT_ALIGN?: Record<string, unknown> };
    if (g.__SQC_PRE_SQUAT_ALIGN) {
      const step = this.preSteps[this.preIndex]!;
      g.__SQC_PRE_SQUAT_ALIGN = {
        active: true, total: this.preSteps.length, index: this.preIndex + 1,
        phase: 'wait-start', timer: 0,
        t: g.__SQC_PRE_SQUAT_ALIGN.t,
        step: {
          support: step.support, swing: step.swing,
          targetX: step.plan.targetX, targetZ: step.plan.targetZ, clearance: step.plan.clearance,
        },
      };
    }
    return { court: null, handoff: false, handoffT: this.handoffT };
  }

  step(): SquatStepResult {
    const { world: w, control: ctl } = this;
    const handoffBefore = this.handoffT;
    freezeUpperStep(w.body as never, ctl.warner.manual as never);
    if (this.prePhase !== 'idle') return this.stepPreAlign();
    if (this.awaitRighting) {
      // Pre-squat align owns the body: cancel any action/idle takeover and drive arms
      // back to the canonical symmetric stand pose while righting centers COM/loads.
      if (ctl.actions.status.active) {
        ctl.actions.abort();
        ctl.manual.clear();
      }
      ctl.actions.idleEnabled = false;
      const arms = getStandArmHomeTargets(w);
      if (arms) {
        for (const t of arms) {
          const d = w.body.dofs[t.dof];
          if (!d || d.engineMotor) continue;
          const lim = Math.max(Math.abs(d.min), Math.abs(d.max), 0.3);
          const kp = Math.max(30, Math.min(90, 0.8 * d.tauMax / lim));
          ctl.manual.setAngle(t.name, t.axis, t.angle, kp);
        }
      }
      w.advance(1);
      this.rightingT += w.dt;
      const settled = isStandRightingSettled(w) || this.rightingT >= this.rightingMaxT;
      (globalThis as { __SQC_SQUAT_ALIGN_WAIT?: unknown }).__SQC_SQUAT_ALIGN_WAIT = {
        t: +w.clock.toFixed(2), t_wait: +this.rightingT.toFixed(2), settled: settled ? 1 : 0,
        timeout: this.rightingT >= this.rightingMaxT ? 1 : 0,
      };
      (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
        active: true, total: 0, phase: 'righting', t: +w.clock.toFixed(2), timer: +this.rightingT.toFixed(2),
        settled: settled ? 1 : 0,
      };
      if (settled) {
        const pre = this.computePreSquatAlign();
        this.awaitRighting = false;
        for (const rb of w.body.allBodies) { rb.setLinvel({ x: 0, y: 0, z: 0 }, true); rb.setAngvel({ x: 0, y: 0, z: 0 }, true); }
        w.body.setFootMassScale(1);
        w.executor.pairBank.clear();
        w.perception.reset();
        w.lateral.reset();
        w.switchPoseState('stand');
        ctl.resetCourt();
        this.preSteps = pre;
        this.preIndex = 0;
        this.preTimer = 0;
        this.preRounds = 0;
        if (this.preSteps.length > 0) {
          this.prePhase = 'wait-start';
          this.pending = false;
          (globalThis as { __SQC_PRE_SQUAT_ALIGN?: unknown }).__SQC_PRE_SQUAT_ALIGN = {
            active: true, total: this.preSteps.length, index: 1,
            phase: 'wait-start', t: +w.clock.toFixed(2), timer: 0,
            step: {
              support: this.preSteps[0]!.support, swing: this.preSteps[0]!.swing,
              targetX: this.preSteps[0]!.plan.targetX, targetZ: this.preSteps[0]!.plan.targetZ,
              clearance: this.preSteps[0]!.plan.clearance,
            },
          };
        } else {
          return this.finishPreAlign();
        }
      }
      this.court = null;
      return { court: null, handoff: false, handoffT: this.handoffT };
    }
    const bouncePre = (globalThis as { __SQC_BOUNCE_ACTIVE?: unknown }).__SQC_BOUNCE_ACTIVE === 1;
    if (bouncePre) {
      w.advance(1);
      if ((globalThis as { __SQC_FORCE_STAND?: unknown }).__SQC_FORCE_STAND === 1) {
        this.court = null;
        this.autoRise = false;
        this.finished = true;
        delete (globalThis as { __SQC_FORCE_STAND?: unknown }).__SQC_FORCE_STAND;
      }
      return { court: null, handoff: false, handoffT: this.handoffT };
    }
    // 起立初期就是蹲下伺服：supportClean 全程继续托住。
    {
      const riseCmd = (globalThis as { __SQC_RISE_CMD?: { done?: number } }).__SQC_RISE_CMD;
      const lowerV2Active = (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE === 1;
      if (!(this.autoRise && riseCmd?.done === 1) && !lowerV2Active && (this.ctx.sensors.com[1] ?? 0) > 0.3) {
        supportClean(this.ctx, 'r');
        supportClean(this.ctx, 'l');
      }
    }
    w.advance(1);
    if ((globalThis as { __SQC_FORCE_STAND?: unknown }).__SQC_FORCE_STAND === 1) {
      this.court = null;
      this.autoRise = false;
      this.finished = true;
      delete (globalThis as { __SQC_FORCE_STAND?: unknown }).__SQC_FORCE_STAND;
    }
    const bounceNow = (globalThis as { __SQC_BOUNCE_ACTIVE?: unknown }).__SQC_BOUNCE_ACTIVE === 1;
    if (!bounceNow && this.autoRise && this.court) {
      const riseCmd = (globalThis as { __SQC_RISE_CMD?: { done?: number } }).__SQC_RISE_CMD;
      // 起立完成前 court 不释放：初期起立就是蹲下伺服。
      if (riseCmd?.done === 1) {
        this.court = null;
        this.finished = true;
      }
    }
    this.maybeHandoff();
    if (this.court?.released && this.squatHoldT < 0) this.squatHoldT = w.clock;
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    if (this.court && !this.autoRise && this.squatHoldT >= 0 && env.SQC_AUTO_RISE_ENABLE !== '0') {
      const autoT = Math.max(0.1, Number(env.SQC_AUTO_RISE_T ?? 0.2));
      if (w.clock - this.squatHoldT >= autoT) {
        // 交接只看抓地/稳定是否成立：双脚有载荷、下肢速度收敛，不按时间硬切进起立。
        const minFz = Math.max(5, Number(env.SQR_RISE_MIN_FZ ?? 30));
        const vMax = Math.max(0.2, Number(env.SQR_RISE_MAX_VEL ?? 3));
        const st0 = getStage0(w, ctl);
        const feet = st0.feet;
        const fzL = feet[0]?.fz ?? 0;
        const fzR = feet[1]?.fz ?? 0;
        const velMax = Math.max(
          ...['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r'].map((n) => {
            const i = w.body.dofByName(n, 2);
            return i >= 0 ? Math.abs(w.body.dofs[i]!.vel) : 0;
          }),
        );
        const gripOk = feet.length >= 2 && feet.every((f) => f.contact && (f.gripState === 'stable' || f.gripState === 'partial'));
        const gripGate = String(env.SQR_READY_GRIP ?? '1') !== '0';
        const ready = fzL >= minFz && fzR >= minFz && velMax <= vMax && (!gripGate || gripOk);
        if (ready) { if (this.riseReadySince < 0) this.riseReadySince = w.clock; }
        else this.riseReadySince = -1;
        const readyHold = Math.max(0.02, Number(env.SQR_RISE_READY_HOLD ?? 0.10));
        const readyNow = ready && this.riseReadySince >= 0 && w.clock - this.riseReadySince >= readyHold;
        (globalThis as { __SQC_RISE_WAIT?: unknown }).__SQC_RISE_WAIT = {
          t: +w.clock.toFixed(3), fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
          velMax: +velMax.toFixed(2), gripOk: gripOk ? 1 : 0, gripL: feet[0]?.gripState ?? '-', gripR: feet[1]?.gripState ?? '-',
          ready: readyNow ? 1 : 0, hold: +Math.max(0, w.clock - this.riseReadySince).toFixed(2),
          comVy: +(ctl.sensors.comVel?.[1] ?? 0).toFixed(3), comY: +(ctl.sensors.com?.[1] ?? 0).toFixed(3),
        };
        if (readyNow) {
          this.autoRise = true;
          const hand: Record<string, number> = {};
          for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r']) {
            const i = w.body.dofByName(n, 2);
            hand[n] = i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
          }
          const handAngles = new Array<number>(w.body.dofs.length);
          const handQd = new Float64Array(w.body.dofs.length);
          for (let i = 0; i < handAngles.length; i++) {
            handAngles[i] = w.body.dofs[i]!.angle;
            handQd[i] = w.body.dofs[i]!.vel;
          }
          const copOkL = st0.feet[0]!.copValid;
          const copL = copOkL ? st0.feet[0]!.copX : Number.NaN;
          const copZL = copOkL ? st0.feet[0]!.copZ : Number.NaN;
          const copOkR = st0.feet[1]!.copValid;
          const copR = copOkR ? st0.feet[1]!.copX : Number.NaN;
          const support: Record<string, number> = {};
          for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r']) {
            const i = w.body.dofByName(n, 2);
            support[n] = i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
          }
          const stg = (globalThis as { __SQC_STAGE1?: {
            fzL?: number; fzR?: number; copL?: number; copR?: number; copZL?: number; copZR?: number;
          } }).__SQC_STAGE1;
          const f0 = st0.feet[0];
          const f1 = st0.feet[1];
          const stFzL = Number(f0?.fz ?? 0);
          const stFzR = Number(f1?.fz ?? 0);
          const stSum = stFzL + stFzR;
          const sgSum = Number(stg?.fzL ?? 0) + Number(stg?.fzR ?? 0);
          const rawSum = Number(fzL ?? 0) + Number(fzR ?? 0);
          const seedSum = sgSum > 1 ? sgSum : stSum > 1 ? stSum : rawSum;
          const seedShareL = sgSum > 1 && Number.isFinite(Number(stg?.fzL)) ? Number(stg!.fzL!) / sgSum
            : stSum > 1 ? stFzL / stSum
              : rawSum > 1 ? Number(fzL) / rawSum : 0.5;
          const seedFzL = seedSum * seedShareL;
          const seedFzR = seedSum - seedFzL;
          const seedCopL = Number.isFinite(Number(stg?.copL)) ? Number(stg!.copL) : copL;
          const seedCopR = Number.isFinite(Number(stg?.copR)) ? Number(stg!.copR) : copR;
          const seedCopZL = Number.isFinite(Number(stg?.copZL)) ? Number(stg!.copZL) : copZL;
          const seedCopZR = Number.isFinite(Number(stg?.copZR)) ? Number(stg!.copZR) : Number.NaN;
          const apd = (globalThis as { __SQC_ANKLE_PD?: Record<string, { ref0?: number; ref2?: number; kp?: number; kd?: number }> }).__SQC_ANKLE_PD;
          const snapAnkle = (side: 'l' | 'r'): { ref0?: number; ref2?: number; kp?: number; kd?: number } | null => {
            const a = apd?.[side];
            if (!a) return null;
            return {
              ref0: Number.isFinite(Number(a.ref0)) ? Number(a.ref0) : undefined,
              ref2: Number.isFinite(Number(a.ref2)) ? Number(a.ref2) : undefined,
              kp: Number.isFinite(Number(a.kp)) ? Number(a.kp) : undefined,
              kd: Number.isFinite(Number(a.kd)) ? Number(a.kd) : undefined,
            };
          };
          const snapFoot = (f: typeof f0): Record<string, number | boolean | string | undefined> | null => f ? {
            fz: Number.isFinite(Number(f.fz)) ? Number(f.fz) : undefined,
            copX: Number.isFinite(Number(f.copX)) ? Number(f.copX) : undefined,
            copZ: Number.isFinite(Number(f.copZ)) ? Number(f.copZ) : undefined,
            anchorError: Number.isFinite(Number(f.anchorError)) ? Number(f.anchorError) : undefined,
            contact: !!f.contact,
            gripState: f.gripState,
          } : null;
          (globalThis as { __SQC_RISE_HANDOFF?: unknown }).__SQC_RISE_HANDOFF = {
            torques: hand, angles: handAngles, qd: handQd,
            fzL: seedFzL, fzR: seedFzR, copL: seedCopL, copR: seedCopR, copZL: seedCopZL, copZR: seedCopZR,
            support, t: w.clock,
            stage1: {
              fzL: seedFzL, fzR: seedFzR, copL: seedCopL, copR: seedCopR, copZL: seedCopZL, copZR: seedCopZR,
              source: sgSum > 1 ? 'stage1' : stSum > 1 ? 'stage0' : 'raw',
            },
            feet: [snapFoot(f0), snapFoot(f1)],
            anklePd: { l: snapAnkle('l'), r: snapAnkle('r') },
          };
          // H1：交接后 court/supportClean 继续托住，等 Stage2 真正开始再释放。
          // 这里不置空 court；释放条件见下方 riseSupportSince 段。
          (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE = {
            t: +w.clock.toFixed(3), handoffT: +this.handoffT.toFixed(3), holdT: +this.squatHoldT.toFixed(3), autoT,
            fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0), velMax: +velMax.toFixed(2),
          };
        }
      }
    }
    // Single-writer architecture: once rise starts, RiseCommand/riseServo owns
    // squatFrame. The pre-handoff pure squat path remains unchanged.
    const riseActive = (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE === 1
      || !!((globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD)
      || !!((globalThis as { __SQC_RISE_HANDOFF?: unknown }).__SQC_RISE_HANDOFF);
    if (this.court && !riseActive && !bounceNow) squatFrame(w, ctl, this.court);
    (globalThis as { __SQC_RUNTIME_SERVO_GATE?: unknown }).__SQC_RUNTIME_SERVO_GATE = {
      t: +w.clock.toFixed(3), riseActive: riseActive ? 1 : 0,
    };
    (globalThis as { __SQC_COURT_STATE?: { exists: boolean; released: boolean } }).__SQC_COURT_STATE = {
      exists: !!this.court,
      released: !!this.court?.released,
    };
    return { court: this.court, handoff: this.handoffT >= 0 && handoffBefore < 0, handoffT: this.handoffT };
  }

  private maybeHandoff(): void {
    if (!this.pending) return;
    const { world: w, control: ctl } = this;
    if (ctl.actions.status.id === 'squatDown' && ctl.actions.status.active) this.armed = true;
    if (!this.armed) return;
    const body = w.body;
    const ang = (n: string, ax: number): number => {
      const i = body.dofByName(n, ax);
      return i >= 0 ? body.dofs[i]!.angle : Number.NaN;
    };
    const jt = 5 / 57.29578;
    const tgtHip = 103.1 / 57.29578;
    const tgtKnee = -102.1 / 57.29578;
    const st0H = getStage0(w, ctl);
    const fzL = st0H.feet[0]!.sensor.fz;
    const fzR = st0H.feet[1]!.sensor.fz;
    const minFz = Math.max(5, Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_HANDOFF_MIN_FZ ?? 20));
    const poseOk = Number.isFinite(ang('hip_l', 2)) && Number.isFinite(ang('knee_l', 2))
      && Math.abs(ang('hip_l', 2) - tgtHip) < jt
      && Math.abs(ang('knee_l', 2) - tgtKnee) < jt
      && fzL > 50 && fzR > 50;
    const forced = ctl.actions.status.phase === '交接' && ang('knee_l', 2) < -60 / 57.29578
      && fzL > minFz && fzR > minFz;
    if (!poseOk && !forced) return;
    this.pending = false;
    this.armed = false;
    this.autoRise = false;
    this.squatHoldT = -1;
    const envS = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
    if (envS) envS.SQC_RISE_HOLD_T = '999';
    ctl.actions.abort();
    ctl.manual.clear();
    const holdTorques: Record<string, number> = {};
    for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r']) {
      const i = body.dofByName(n, 2);
      holdTorques[n] = i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
    }
    setHandoffTorque(w, holdTorques);
    const qd = new Float64Array(body.dofs.length);
    for (let i = 0; i < qd.length; i++) qd[i] = body.dofs[i]!.vel;
    const copOkL = st0H.feet[0]!.copValid;
    const copL = copOkL ? st0H.feet[0]!.copX : Number.NaN;
    const copZel = copOkL ? st0H.feet[0]!.copZ : Number.NaN;
    const copOkR = st0H.feet[1]!.copValid;
    const copR = copOkR ? st0H.feet[1]!.copX : Number.NaN;
    const support: Record<string, number> = {};
    for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r']) {
      const i = body.dofByName(n, 2);
      support[n] = i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
    }
    (globalThis as { __SQC_SQUAT_HANDOFF?: unknown }).__SQC_SQUAT_HANDOFF = {
      keep: 0, qd, fzL: st0H.feet[0]!.sensor.fz, fzR: st0H.feet[1]!.sensor.fz,
      copL, copR, copZL: copZel, support, torques: holdTorques, t: w.clock,
    };
    this.court = captureSquatCourt(w, ctl);
    this.handoffT = w.clock;
    const envA = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    if (envA.SQC_AUTO_RISE_ENABLE !== '0') {
      // 下降完成直接交给同一站姿路径的 RiseCommand，避免 court 保持/就绪门控之间出现无支撑死区。
      this.autoRise = true;
      (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE = {
        t: +w.clock.toFixed(3), handoffT: +this.handoffT.toFixed(3), holdT: 0, autoT: 0,
        fzL: +st0H.feet[0]!.sensor.fz.toFixed(0), fzR: +st0H.feet[1]!.sensor.fz.toFixed(0),
      };
      (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = 1;
    }
  }
}
