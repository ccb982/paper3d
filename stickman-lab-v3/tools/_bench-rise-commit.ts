/**
 * P2 fault-injection bench for the single rise commit gate.
 * Pure logic, no physics: exercises adjudicateRiseFinal with invalid, stale-like
 * fallback, missing axis, non-finite, legal zero, duplicate/multi-kind proposals.
 *
 *   node tools/run.mjs _bench-rise-commit
 */
import type { DofProposal } from '../src/core/proposalBus';
import { adjudicateRiseFinal } from '../src/core/riseServo/finalAdjudicate';
import type { RiseSession } from '../src/core/riseServo/riseSession';

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, detail?: unknown): void => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${detail === undefined ? '' : JSON.stringify(detail)}`); }
};

function session(last: number[], owned = [0, 1, 2, 3]): RiseSession {
  const n = 8;
  const ownedMask = new Uint8Array(n);
  for (const i of owned) ownedMask[i] = 1;
  return {
    id: 1, active: true, phase: 'run', startedAt: 0, startStepId: 0,
    owned, ownedMask,
    lastApplied: Float64Array.from([...last, ...new Array(8 - last.length).fill(0)]),
    lastFinal: new Float64Array(n), lastPresent: new Uint8Array(n),
    stage1ValidThisStep: true, motionAllowed: true, entryCommitted: true,
    holdSince: null, lastValidAt: 0, failedReason: null, holdLimitS: 0.02,
    hReceiptStep: 0, hReceiptOk: true,
  };
}
const p = (dof: number, tau: number, src: string, channel: DofProposal['channel'] = 'support', pri = 100): DofProposal => ({
  dof, kind: 'ext', pri, channel, tau, src,
});

// 1) normal support + active sum, one final per axis
{
  const s = session([1, 2, 3, 4]);
  const r = adjudicateRiseFinal([p(0, 10, 'stage1.final'), p(0, 2, 'stage2.upperRighting', 'active')], s, 1);
  const f = r.finals.get(0)!;
  ok('normal support+active sum', f.tau === 12 && f.src === 'stage1.final' && f.present, f);
}

// 2) hold wins over candidate in the same axis
{
  const s = session([1, 2, 3, 4]);
  const r = adjudicateRiseFinal([p(0, 10, 'stage1.final'), p(0, 7, 'stage1.hold')], s, 1);
  const f = r.finals.get(0)!;
  ok('hold wins', f.tau === 7 && f.src === 'stage1.hold', f);
}

// 3) invalid one frame without hold proposal -> explicit last-applied fallback, never zero
{
  const s = session([5, 6, 7, 8]);
  s.stage1ValidThisStep = false;
  const r = adjudicateRiseFinal([], s, 1);
  const f = r.finals.get(0)!;
  ok('invalid fallback lastApplied', f.tau === 5 && f.src === 'stage1.hold' && r.invalidHold, f);
}

// 4) stale-like: old stage1 candidate exists but session marks invalid -> fallback, not candidate
{
  const s = session([5, 6, 7, 8]);
  s.stage1ValidThisStep = false;
  const r = adjudicateRiseFinal([p(0, 99, 'stage1.final')], s, 1);
  const f = r.finals.get(0)!;
  ok('stale candidate rejected', f.tau === 5 && f.src === 'stage1.hold', f);
}

// 5) missing axis while valid -> flagged, legal zero (not silent, not old writer)
{
  const s = session([1, 2, 3, 4]);
  const r = adjudicateRiseFinal([p(0, 10, 'stage1.final')], s, 1);
  const fMissing = r.finals.get(2)!;
  ok('missing axis flagged', r.missing.includes(2) && fMissing.src === 'stage1.zero' && !fMissing.present, { missing: r.missing, f: fMissing });
}

// 6) non-finite candidate -> last-applied fallback
{
  const s = session([5, 6, 7, 8]);
  const r = adjudicateRiseFinal([p(0, Number.NaN, 'stage1.final')], s, 1);
  const f = r.finals.get(0)!;
  ok('non-finite fallback', f.tau === 5 && f.src === 'stage1.hold' && f.reasons.some((x) => x.includes('nonfinite')), f);
}

// 7) same axis multiple kinds: pd/angle must never join the final
{
  const s = session([1, 2, 3, 4]);
  const pd: DofProposal = { dof: 0, kind: 'pd', pri: 100, channel: 'default', rad: 0, tau: 50, src: 'stage1.knee2' };
  const r = adjudicateRiseFinal([p(0, 10, 'stage1.final'), pd], s, 1);
  const f = r.finals.get(0)!;
  ok('pd dropped from final', f.tau === 10 && r.drop.has(pd), f);
}

// 8) duplicate same channel -> highest pri, later tie
{
  const s = session([1, 2, 3, 4]);
  const r = adjudicateRiseFinal([p(0, 10, 'stage1.final', 'support', 60), p(0, 12, 'stage1.final', 'support', 100)], s, 1);
  ok('duplicate channel arbitration', r.finals.get(0)!.tau === 12, r.finals.get(0));
}

// 9) invalid hold timeout -> explicit failed
{
  const s = session([1, 1, 1, 1]);
  s.stage1ValidThisStep = false;
  s.holdSince = 1.0;
  adjudicateRiseFinal([], s, 1.03);
  ok('invalid hold timeout failed', s.failedReason === 'stage1-invalid-hold-timeout', s.failedReason);
}

// 10) axial lock: pose proposal becomes one applied PD when there is no support ext
{
  const s = session([0, 0, 0, 0]);
  const dofs = Array.from({ length: 8 }, (_, i) => ({ angle: i === 0 ? 0.2 : 0, vel: 0.1, tauMax: 100 }));
  const lock: DofProposal = { dof: 0, kind: 'pd', pri: 60, channel: 'default', rad: 0, kp: 500, kd: 10, tau: 2, src: 'stage1.lock' };
  const r = adjudicateRiseFinal([lock], s, 1, dofs, 1);
  const f = r.finals.get(0)!;
  const want = 500 * (0 - (0.2 - 0.006)) - 10 * 0.1 + 2;
  ok('axial lock PD computed', Math.abs(f.tau - want) < 1e-9 && f.src === 'stage1.final', { f, want });
}

// 11) every owned axis always has a final, never an empty frame
{
  const s = session([1, 2, 3, 4]);
  const r = adjudicateRiseFinal([], s, 1);
  const all = [0, 1, 2, 3].every((d) => r.finals.has(d));
  ok('owned axes all present', all && r.finals.size === 4, [...r.finals.keys()]);
}

console.log(`BENCH ${fail === 0 ? 'PASS' : 'FAIL'} pass=${pass} fail=${fail}`);
if (fail > 0) process.exitCode = 1;
