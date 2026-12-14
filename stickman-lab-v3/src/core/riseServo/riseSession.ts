import type { World } from '../world';

export type RisePhase = 'entry' | 'run' | 'hold' | 'failed' | 'done';

export interface RiseSession {
  id: number;
  active: boolean;
  phase: RisePhase;
  startedAt: number;
  startStepId: number;
  owned: number[];
  ownedMask: Uint8Array;
  /** 上一物理步实际 applied（H 首帧来自回执，之后来自每步回执）。 */
  lastApplied: Float64Array;
  /** R0 捕获的 H applied，作为上身承重基底固定值，不随每步刷新。 */
  entryApplied: Float64Array;
  /** 上一物理步最终提交值（stage1.final 或 stage1.hold）。 */
  lastFinal: Float64Array;
  /** stage1 valid 但没有提案时视为“合法 0”，此标记用于审计。 */
  lastPresent: Uint8Array;
  /** Stage1 本步是否可提交（由 RiseCommand 设置，control 读取）。 */
  stage1ValidThisStep: boolean;
  motionAllowed: boolean;
  entryCommitted: boolean;
  holdSince: number | null;
  lastValidAt: number;
  failedReason: string | null;
  holdLimitS: number;
  hReceiptStep: number | null;
  hReceiptOk: boolean;
}

const _sessions = new WeakMap<World, RiseSession>();
let _nextId = 1;

export function beginRiseSession(w: World, owned: number[]): RiseSession {
  const n = w.body.dofs.length;
  const ownedMask = new Uint8Array(n);
  for (const i of owned) if (i >= 0 && i < n) ownedMask[i] = 1;
  const s: RiseSession = {
    id: _nextId++,
    active: true,
    phase: 'entry',
    startedAt: w.clock,
    startStepId: w.steps,
    owned: owned.filter((i) => i >= 0 && i < n),
    ownedMask,
    lastApplied: new Float64Array(n),
    entryApplied: new Float64Array(n),
    lastFinal: new Float64Array(n),
    lastPresent: new Uint8Array(n),
    stage1ValidThisStep: false,
    motionAllowed: false,
    entryCommitted: false,
    holdSince: null,
    lastValidAt: -1,
    failedReason: null,
    holdLimitS: 0.02,
    hReceiptStep: null,
    hReceiptOk: false,
  };
  _sessions.set(w, s);
  w.executor.setOwnerMask(ownedMask);
  publishOwner(w, s);
  return s;
}

export function getRiseSession(w: World): RiseSession | null {
  return _sessions.get(w) ?? null;
}

export function endRiseSession(w: World): void {
  const s = _sessions.get(w);
  if (s) {
    s.active = false;
    publishOwner(w, s);
  }
  _sessions.delete(w);
  w.executor.setOwnerMask(null);
}

export function isRiseOwned(w: World, dof: number): boolean {
  return _sessions.get(w)?.active === true && _sessions.get(w)!.ownedMask[dof] === 1;
}

export function publishOwner(w: World, s: RiseSession | null): void {
  (globalThis as { __SQC_RISE_OWNER?: unknown }).__SQC_RISE_OWNER = s
    ? {
      session: s.id,
      active: s.active ? 1 : 0,
      phase: s.phase,
      startedAt: +s.startedAt.toFixed(4),
      step: w.steps,
      mask: s.owned.slice(),
      stage1Valid: s.stage1ValidThisStep ? 1 : 0,
      motionAllowed: s.motionAllowed ? 1 : 0,
      holdSince: s.holdSince,
      failedReason: s.failedReason,
    }
    : { session: 0, active: 0, phase: 'off', mask: [] };
}

/** 每步末用回执刷新“上一帧可信实际输出”。 */
export function updateRiseApplied(w: World, applied: Float64Array, stepId: number): void {
  const s = _sessions.get(w);
  if (!s || !s.active) return;
  if (stepId < s.startStepId) return;
  for (const i of s.owned) {
    if (i < applied.length) s.lastApplied[i] = applied[i]!;
  }
}
