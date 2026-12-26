/**
 * 纯命令层回归。用明确的传感事件检查调度、计数与拒绝条件。它不替代 Rapier 落脚试验。
 * node tools/run.mjs test-walk-requests
 */
import { canReleaseRear, forwardStep, initialLanes, legPhases } from '../src/core/singleLegServo/alternatingStep';
import { WalkServoCommand } from '../src/core/walkServo/walkCommand';
import type { LowerBodyContext, LowerBodyOutput } from '../src/core/command/lowerBody';
import type { SingleLegSide as Side } from '../src/core/singleLegServo/singleLegPosture';
import type { SingleLegState, StepRequestStatus } from '../src/core/singleLegServo/singleLegReducedCommand';

let checks = 0;
function check(ok: boolean, name: string) {
  if (!ok) throw new Error(name);
  ++checks;
}
const other = (s: Side): Side => s === 'l' ? 'r' : 'l';
const output = { support: 'both' } as LowerBodyOutput;
const ctx = {} as LowerBodyContext;
const debug = globalThis as { __SQC_WALK_RESULT?: { status: string; steps: number } };

class RecordedEvents {
  pendingSide: Side | null = null;
  side: Side = 'l';
  completed = 0;
  calls = 0;
  starts = 0;
  phase: SingleLegState['phase'] = 'prepare';
  result: SingleLegState['result'] = null;
  start(side: Side) { this.side = side; this.starts++; }
  state() {
    return { active: true, phase: this.phase, result: this.result, stanceSide: this.side,
      completedSteps: this.completed, pendingSupport: this.pendingSide,
      frontFootSide: this.phase === 'hold' ? other(this.side) : null } as SingleLegState;
  }
  cancelPending() { this.pendingSide = null; }
  requestStepPlan(_plan: unknown) {}
  requestStopAlign(_align: boolean) { this.pendingSide = null; }
  requestStep(side: Side): StepRequestStatus {
    check(!this.pendingSide && this.phase === 'hold' && this.result === 'held-step'
      && side === other(this.side), '预约只能来自已接稳的前脚');
    this.pendingSide = side;
    return 'started';
  }
  step(_ctx: LowerBodyContext, walking?: boolean) {
    this.calls++;
    check(walking === true, '自动行走进入共用迈步命令');
    if (this.pendingSide) {
      this.side = this.pendingSide;
      this.pendingSide = null;
      this.phase = 'prepare';
      this.result = null;
    }
    return output;
  }
  land(ok = true) {
    if (ok) this.completed++;
    this.phase = 'hold';
    this.result = ok ? 'held-step' : 'recovered-step';
  }
}

for (const side of ['l', 'r'] as const) {
  const sign = side === 'l' ? 1 : -1;
  const lanes = initialLanes(side, sign * 0.163, -sign * 0.162);
  check(lanes[side] === sign * 0.163 && Math.abs(lanes.l - lanes.r - 0.23725) < 1e-8, '仅首步摆脚内收');
  const front = { footX: 0.12, footZ: lanes[side] }, back = { footX: 0, footZ: lanes[other(side)] };
  check(forwardStep(side, front, back) && !forwardStep(other(side), front, back)
    && !forwardStep(side, back, front), '拒绝交叉、后退和错误前脚');
  const s = new RecordedEvents();
  const walk = new WalkServoCommand(s);
  check(walk.start(side, true, false), '可从任意一侧起步');
  for (let i = 0; i < 12; i++) {
    check(walk.step(ctx) === output && s.side === (i % 2 ? other(side) : side), '单一输出与左右交替');
    check(!walk.complete && !s.pendingSide, '准备时不提前翻转');
    s.land();
    walk.step(ctx);
    check(s.pendingSide === other(s.side) && !walk.complete, '接稳后仅预约下一步');
  }
  walk.requestStop();
  walk.step(ctx);
  check(!s.pendingSide && s.calls === 25 && s.starts === 1 && walk.complete
    && debug.__SQC_WALK_RESULT?.steps === 12, '停步清空预约且不多走一步');
  check(walk.start(side, false, true), '保持状态可以接单步');
  walk.step(ctx);
  check(s.starts === 1 && s.side === side && !walk.complete, '单步按实测前脚继续');
  s.land();
  walk.step(ctx);
  check(walk.complete && debug.__SQC_WALK_RESULT?.steps === 1, '单步计数独立于会话计数');
  check(walk.start(side, true, true), '从手动双支撑切入持续行走');
  walk.step(ctx);
  s.phase = 'lift';
  walk.requestStop();
  walk.step(ctx);
  check(!walk.complete && !s.pendingSide, '空中停步仍等待接重');
  s.land();
  walk.step(ctx);
  check(walk.complete && !s.pendingSide, '落稳后停止');
  walk.start(side, true, true);
  walk.step(ctx);
  s.land(false);
  walk.step(ctx);
  check(walk.complete && !s.pendingSide && debug.__SQC_WALK_RESULT?.status === 'failed'
    && debug.__SQC_WALK_RESULT.steps === 0, '应急落脚不计步不续走');
  const phases = [
    legPhases(side, 'shift', true, false, false, false, false),
    legPhases(side, 'lift', false, false, false, false, false),
    legPhases(side, 'lift', false, true, false, false, false),
    legPhases(side, 'land', false, true, true, false, false),
    legPhases(side, 'land', true, true, true, true, false),
    legPhases(side, 'settle', true, true, true, true, true),
  ];
  check(phases.map(p => p[side]).join() === 'LR,MSt,TSt,TSt,PSw,PSw'
    && phases.map(p => p[other(side)]).join() === 'PSw,ISw,MSw,TSw,IC,LR', '两腿的八相事件顺序');
}
const foot = { supportMinX: -0.08, supportMaxX: 0.08, supportMinZ: -0.04, supportMaxZ: 0.04,
  gripLevel: 'ok' as const, slip: false };
const com = { comX: 0, comY: 0.94, comZ: 0, comVX: 0, comVZ: 0 };
check(canReleaseRear(com, foot, 0.08), '单脚支撑可行');
check(!canReleaseRear(com, foot, 0.22) && !canReleaseRear(com, { ...foot, slip: true }, 0.05), '后腿带载或前脚在滑');
check(!canReleaseRear({ ...com, comVZ: 0.2 }, foot, 0.06)
  && !canReleaseRear({ ...com, comVX: -0.4 }, foot, 0.04), '预测质心越界');
console.log(JSON.stringify({ pass: true, checks }));
