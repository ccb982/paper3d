import type { World } from './world';
import type { ControlModule } from './control';
import { captureSquatCourt, type CourtState } from './court';
import { squatFrame } from './servo/squat';
import { supportClean } from './servo/supportClean';
import { freezeUpperStep } from './servo/rescue';
import { setHandoffTorque } from './squatHandoffContext';
import { resetFootSensor } from './servo/footContact';
import { resetFootPoseRefs } from './servo/stage0';
import { resetFootAnchors } from './servo/footGrip';
import { resetAnklePosture } from './servo/anklePosture';
import { resetFootLateral } from './servo/supportReg';
import { resetFzBudget } from './servo/fzBudget';
import { qConj, qInvRotateVec, qMul, qOf, qRotateVec } from './quat';
import { requestStandRighting, isStandRightingSettled, getStandArmHomeTargets } from './standServo/standRighting';



interface ArmSnap { key: string; p: [number, number, number]; q: { x: number; y: number; z: number; w: number } }

function saveArmPose(w: World): ArmSnap[] {
  const chest = w.body.torso();
  const c = chest.translation();
  const qc = qOf(chest.rotation());
  const out: ArmSnap[] = [];
  for (const key of ['arm_l', 'arm_r', 'hand_l', 'hand_r']) {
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
  private staggered = false;
  private squatHoldT = -1;
  private riseSupportSince = -1;
  private riseReadySince = -1;
  private awaitRighting = false;
  private rightingT = 0;
  private armStartPose: ArmSnap[] = [];
  private readonly ctx: { sensors: ControlModule['sensors']; bal: ControlModule['warner']; body: World['body']; world: World };

  constructor(
    readonly world: World,
    readonly control: ControlModule,
  ) {
    this.ctx = { sensors: control.sensors, bal: control.warner, body: world.body, world };
  }

  start(): void {
    const { world: w, control: ctl } = this;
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
        '__SQC_WEB_SEED', '__SQC_IS_SEEDED',
      ]);
      for (const k of Object.keys(g2)) {
        if (!/^__(SQC|SQR)_/.test(k)) continue;
        if (keep.has(k)) continue;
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
    const fiL = w.body.indexByKey.get('foot_l'), fiR = w.body.indexByKey.get('foot_r');
    const staggered = fiL !== undefined && fiR !== undefined
      && Math.abs(w.body.bodies[fiL]!.translation().x - w.body.bodies[fiR]!.translation().x) > 0.02;
    this.staggered = staggered;
    if (staggered) {
      this.awaitRighting = false;
      ctl.actions.play('squatDown');
    } else {
      requestStandRighting(w, false, true);
    }
  }

  step(): SquatStepResult {
    const { world: w, control: ctl } = this;
    const handoffBefore = this.handoffT;
    freezeUpperStep(w.body as never, ctl.warner.manual as never);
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
      const settled = isStandRightingSettled(w);
      (globalThis as { __SQC_SQUAT_ALIGN_WAIT?: unknown }).__SQC_SQUAT_ALIGN_WAIT = {
        t: +w.clock.toFixed(2), t_wait: +this.rightingT.toFixed(2), settled: settled ? 1 : 0,
      };
      if (settled) {
        this.awaitRighting = false;
        for (const rb of w.body.allBodies) { rb.setLinvel({ x: 0, y: 0, z: 0 }, true); rb.setAngvel({ x: 0, y: 0, z: 0 }, true); }
        w.body.setFootMassScale(1);
        w.executor.pairBank.clear();
        w.perception.reset();
        w.lateral.reset();
        w.switchPoseState('stand');
        ctl.resetCourt();
        ctl.actions.play('squatDown');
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
        const fzL = w.body.footNormalForce('l', w.dt);
        const fzR = w.body.footNormalForce('r', w.dt);
        const velMax = Math.max(
          ...['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r'].map((n) => {
            const i = w.body.dofByName(n, 2);
            return i >= 0 ? Math.abs(w.body.dofs[i]!.vel) : 0;
          }),
        );
        const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ contact: boolean; gripState: string }> } }).__SQC_STAGE0;
        const feet = st0?.feet ?? [];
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
          const cop = new Float64Array(3);
          const copOkL = w.body.footCoP('l', w.dt, cop);
          const copL = copOkL ? cop[0]! : Number.NaN;
          const copZL = copOkL ? cop[1]! : Number.NaN;
          const copOkR = w.body.footCoP('r', w.dt, cop);
          const copR = copOkR ? cop[0]! : Number.NaN;
          const support: Record<string, number> = {};
          for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r']) {
            const i = w.body.dofByName(n, 2);
            support[n] = i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
          }
          const stg = (globalThis as { __SQC_STAGE1?: {
            fzL?: number; fzR?: number; copL?: number; copR?: number; copZL?: number; copZR?: number;
          } }).__SQC_STAGE1;
          const st0H = (globalThis as { __SQC_STAGE0?: {
            feet?: Array<{ fz?: number; copX?: number; copZ?: number; anchorError?: number; contact?: boolean; gripState?: string }>;
          } }).__SQC_STAGE0;
          const f0 = st0H?.feet?.[0];
          const f1 = st0H?.feet?.[1];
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
    const fzL = body.footNormalForce('l', w.dt);
    const fzR = body.footNormalForce('r', w.dt);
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
    const cop = new Float64Array(3);
    const copOkL = body.footCoP('l', w.dt, cop);
    const copL = copOkL ? cop[0]! : Number.NaN;
    const copZel = copOkL ? cop[1]! : Number.NaN;
    const copOkR = body.footCoP('r', w.dt, cop);
    const copR = copOkR ? cop[0]! : Number.NaN;
    const support: Record<string, number> = {};
    for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r']) {
      const i = body.dofByName(n, 2);
      support[n] = i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
    }
    (globalThis as { __SQC_SQUAT_HANDOFF?: unknown }).__SQC_SQUAT_HANDOFF = {
      keep: 0, qd, fzL: body.footNormalForce('l', w.dt), fzR: body.footNormalForce('r', w.dt),
      copL, copR, copZL: copZel, support, torques: holdTorques, t: w.clock,
    };
    this.court = captureSquatCourt(w, ctl);
    this.handoffT = w.clock;
    const envA = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    if (this.staggered && envA.SQC_AUTO_RISE_ENABLE !== '0') {
      // 不对称站姿不等待 court 保持；下降完成直接交给同一站姿路径的 RiseCommand。
      this.autoRise = true;
      (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE = {
        t: +w.clock.toFixed(3), handoffT: +this.handoffT.toFixed(3), holdT: 0, autoT: 0,
        fzL: +body.footNormalForce('l', w.dt).toFixed(0), fzR: +body.footNormalForce('r', w.dt).toFixed(0),
      };
      (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = 1;
    }
  }
}
