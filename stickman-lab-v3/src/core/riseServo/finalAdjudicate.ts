import type { DofProposal } from '../proposalBus';
import type { RiseSession } from './riseSession';

export interface RiseFinalRec {
  dof: number;
  tau: number;
  src: 'stage1.final' | 'stage1.hold' | 'stage1.zero';
  present: boolean;
  reasons: string[];
}

export interface RiseFinalResult {
  finals: Map<number, RiseFinalRec>;
  drop: Set<DofProposal>;
  missing: number[];
  invalidHold: boolean;
}

export interface RiseAxisState {
  name?: string;
  axis?: number;
  angle: number;
  vel: number;
  tauMax: number;
}

const numEnv = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** Soft axial lock cap (N·m). Never a hard joint lock: the axis may deviate,
 *  but the restoring/damping torque is bounded and reversed gradually. */
function lockCap(name: string, axis: number): number {
  if (/^hip_/.test(name)) return axis === 0 ? Math.abs(numEnv('SQR_LOCK_HIP0_CAP', 55)) : Math.abs(numEnv('SQR_LOCK_HIP1_CAP', 30));
  if (/^knee_/.test(name)) return axis === 0 ? Math.abs(numEnv('SQR_LOCK_KNEE0_CAP', 40)) : Math.abs(numEnv('SQR_LOCK_KNEE1_CAP', 25));
  if (/^foot_/.test(name)) return axis === 0 ? Math.abs(numEnv('SQR_LOCK_FOOT0_CAP', 40)) : Math.abs(numEnv('SQR_LOCK_FOOT1_CAP', 20));
  return 0;
}

const isRiseSrc = (p: DofProposal): boolean => {
  const s = p.src ?? '';
  return s.startsWith('stage1.') || s.startsWith('stage2.');
};

/**
 * 每个 rise-owned 轴只产生一个最终值：
 * - `stage1.hold` 存在时优先（R0 / 短暂无效 / 恢复过渡）；
 * - Stage1 本步有效：support + active 通道各取一个胜者后相加；
 * - Stage1 无效且没有 hold：退回上一物理步实际 applied；
 * - Stage1 有效但没有任何 ext 提案：按合法 0 提交。
 * 非 ext（angle/pd）永远不进入最终值，也不会驱动 manual/drive。
 */
export function adjudicateRiseFinal(
  proposals: DofProposal[],
  session: RiseSession,
  now: number,
  dofs?: ReadonlyArray<RiseAxisState>,
  dt = 1 / 480,
): RiseFinalResult {
  const drop = new Set<DofProposal>();
  const finals = new Map<number, RiseFinalRec>();
  const missing: number[] = [];
  const byDof = new Map<number, DofProposal[]>();
  for (const p of proposals) {
    if (session.ownedMask[p.dof] !== 1) continue;
    drop.add(p);
    if (!isRiseSrc(p)) continue;
    const arr = byDof.get(p.dof);
    if (arr) arr.push(p); else byDof.set(p.dof, [p]);
  }
  let invalidHold = false;
  for (const dof of session.owned) {
    const props = byDof.get(dof) ?? [];
    const hold = props.filter((p) => p.src === 'stage1.hold' && p.kind === 'ext');
    if (hold.length > 0) {
      const h = hold[hold.length - 1]!;
      finals.set(dof, {
        dof, tau: Number.isFinite(h.tau) ? h.tau! : 0, src: 'stage1.hold',
        present: true, reasons: ['hold-proposal'],
      });
      continue;
    }
    if (session.stage1ValidThisStep) {
      // 同 kind/channel 仍按 pri 最高、同 pri 后者胜；不同 channel 相加。
      const winners = new Map<string, DofProposal>();
      for (const p of props) {
        if (p.kind !== 'ext') continue;
        const ch = p.channel ?? 'default';
        if (ch === 'passive' || ch === 'external') continue;
        if (ch !== 'support' && ch !== 'active' && ch !== 'default') continue;
        const key = `${p.kind}|${ch}`;
        const cur = winners.get(key);
        if (!cur || p.pri >= cur.pri) winners.set(key, p);
      }
      let tau = 0;
      let present = false;
      let sawNonfinite = false;
      const reasons: string[] = [];
      for (const w of winners.values()) {
        if (!Number.isFinite(w.tau)) {
          sawNonfinite = true;
          reasons.push(`nonfinite:${w.src}`);
          continue;
        }
        tau += w.tau ?? 0;
        present = true;
      }
      if (!present && !sawNonfinite) {
        // Axial lock / righting axes have no support ext; they are Stage1/2 PD
        // targets. Turn the selected pose proposal into the one applied PD.
        const pose = props.filter((p) => p.kind === 'angle' || p.kind === 'pd');
        let bestPose: DofProposal | null = null;
        for (const p of pose) if (!bestPose || p.pri >= bestPose.pri) bestPose = p;
        if (bestPose && dofs && dofs[dof]) {
          const d = dofs[dof]!;
          const rad = Number.isFinite(bestPose.rad) ? bestPose.rad! : d.angle;
          const kp = Number.isFinite(bestPose.kp) ? bestPose.kp! : 0;
          const kd = Number.isFinite(bestPose.kd) ? bestPose.kd! : 0;
          const ff = bestPose.kind === 'pd' && Number.isFinite(bestPose.tau) ? bestPose.tau! : 0;
          // Soft lock: deadband around the reference, then a bounded PD. This
          // lets the axial axis comply and re-center instead of hard-locking.
          const dead = Math.abs(numEnv('SQR_LOCK_DEAD', 0.006));
          const err = rad - d.angle;
          const errSoft = Math.sign(err) * Math.max(0, Math.abs(err) - dead);
          let lockTau = kp * errSoft - kd * d.vel + ff;
          const cap = lockCap(d.name ?? '', d.axis ?? -1);
          if (cap > 0) lockTau = Math.max(-cap, Math.min(cap, lockTau));
          if (Number.isFinite(d.tauMax) && d.tauMax > 0) {
            lockTau = Math.max(-d.tauMax, Math.min(d.tauMax, lockTau));
          }
          // Rate-limit the soft axial lock against the last committed actual, so
          // a sensor spike cannot become a large sudden lateral disturbance.
          const prev = session.lastApplied[dof];
          const maxStep = Math.abs(numEnv('SQR_LOCK_SLEW', 4000)) * Math.max(1e-4, dt);
          if (maxStep <= 0) { /* no explicit slew; caps still bound the torque */ } else
          if (Number.isFinite(prev) && Number.isFinite(lockTau)) {
            lockTau = prev! + Math.max(-maxStep, Math.min(maxStep, lockTau - prev!));
          }
          if (Number.isFinite(lockTau)) {
            finals.set(dof, {
              dof, tau: lockTau, src: 'stage1.final', present: true,
              reasons: ['lock-pd', bestPose.src],
            });
            continue;
          }
          sawNonfinite = true;
          reasons.push(`nonfinite:${bestPose.src}`);
        }
      }
      if (sawNonfinite || !Number.isFinite(tau)) {
        // A bad candidate never becomes a zero command; keep the last applied
        // value and let the step record the rejection reason.
        const fallback = session.lastApplied[dof] ?? 0;
        finals.set(dof, {
          dof, tau: fallback, src: 'stage1.hold', present: false,
          reasons: sawNonfinite ? reasons : ['nonfinite-final-fallback'],
        });
        continue;
      }
      // Foot-anchor wrench is a Stage1 support term; the soft axial lock is the
      // motion PD. On hip/knee lateral axes both are additive, still one final.
      if (present && dofs && dofs[dof] && /^(hip|knee)_/.test(dofs[dof]!.name ?? '')
        && (dofs[dof]!.axis === 0 || dofs[dof]!.axis === 1)
        && props.some((p) => p.src === 'stage1.anchor' && p.kind === 'ext')) {
        const pose = props.filter((p) => p.kind === 'angle' || p.kind === 'pd');
        let bestPose: DofProposal | null = null;
        for (const p of pose) if (!bestPose || p.pri >= bestPose.pri) bestPose = p;
        if (bestPose) {
          const d = dofs[dof]!;
          const rad = Number.isFinite(bestPose.rad) ? bestPose.rad! : d.angle;
          const kp = Number.isFinite(bestPose.kp) ? bestPose.kp! : 0;
          const kd = Number.isFinite(bestPose.kd) ? bestPose.kd! : 0;
          const ff = bestPose.kind === 'pd' && Number.isFinite(bestPose.tau) ? bestPose.tau! : 0;
          const dead = Math.abs(numEnv('SQR_LOCK_DEAD', 0.006));
          const err = rad - d.angle;
          const errSoft = Math.sign(err) * Math.max(0, Math.abs(err) - dead);
          let lockTau = kp * errSoft - kd * d.vel + ff;
          const cap = lockCap(d.name ?? '', d.axis ?? -1);
          if (cap > 0) lockTau = Math.max(-cap, Math.min(cap, lockTau));
          tau += lockTau;
          reasons.push('anchor+lock');
        }
      }
      if (present && dofs && dofs[dof]) {
        const d = dofs[dof]!;
        const prev = session.lastApplied[dof];
        if (/^(spine|neck)/.test(d.name ?? '')) {
          // Upper support transitions from the handoff applied torque with a
          // bounded rate. A 96 Nm one-step spine jump at R1 is a real disturbance.
          const maxStep = Math.abs(numEnv('SQR_RISE_UPPER_SLEW', 3000)) * Math.max(1e-4, dt);
          if (Number.isFinite(prev)) tau = prev! + Math.max(-maxStep, Math.min(maxStep, tau - prev!));
        } else if (/^(hip|knee)_/.test(d.name ?? '') && d.axis === 2) {
          // Sagittal support is also rate-limited at the single commit gate.
          // The per-leg support slew can otherwise drop 112 Nm in one step when
          // a foot unloads, which is the visible leg "jump".
          const maxStep = Math.abs(numEnv('SQR_RISE_FINAL_SLEW', 4000)) * Math.max(1e-4, dt);
          if (Number.isFinite(prev)) tau = prev! + Math.max(-maxStep, Math.min(maxStep, tau - prev!));
        } else if (/^foot_/.test(d.name ?? '') && d.axis === 2) {
          const maxStep = Math.abs(numEnv('SQR_RISE_FOOT2_FINAL_SLEW', 8000)) * Math.max(1e-4, dt);
          if (Number.isFinite(prev)) tau = prev! + Math.max(-maxStep, Math.min(maxStep, tau - prev!));
        }
      }
      finals.set(dof, {
        dof, tau, src: present ? 'stage1.final' : 'stage1.zero',
        present, reasons: present ? reasons : ['legal-zero'],
      });
      if (!present) missing.push(dof);
      continue;
    }
    // invalid without an explicit hold proposal: explicit fallback, never zero.
    const tau = session.lastApplied[dof] ?? 0;
    finals.set(dof, { dof, tau, src: 'stage1.hold', present: true, reasons: ['fallback-last-applied'] });
    invalidHold = true;
  }
  const holdSince = session.holdSince;
  if (holdSince !== null && now - holdSince > session.holdLimitS) {
    session.failedReason = 'stage1-invalid-hold-timeout';
  }
  void invalidHold;
  return { finals, drop, missing, invalidHold };
}
