import type { Stage0FootState, Stage0State } from '../servo/pipelineTypes';
import type { SingleLegSide } from './singleLegPosture';

type Side = SingleLegSide;
export type HumanGaitPhase = 'IC' | 'LR' | 'MSt' | 'TSt' | 'PSw' | 'ISw' | 'MSw' | 'TSw';
export type StepPhase = 'idle' | 'prepare' | 'shift' | 'lift' | 'single' | 'land' | 'settle' | 'hold' | 'return' | 'done';
export type LegPhases = Record<Side, HumanGaitPhase>;
export type StepLanes = Readonly<{ l: number; r: number }>;

const MIN_WIDTH = 0.12;
const MIN_LEAD = 0.06;
const FIRST_INSET = 0.27;

/** 首步只整理摆脚。两条线按物理脚保存，后续步不围绕旧中点再内收一次。 */
export function initialLanes(stance: Side, supportZ: number, swingZ: number): StepLanes {
  const sign = stance === 'l' ? 1 : -1;
  const width = sign * (supportZ - swingZ);
  const inset = width * (1 - FIRST_INSET) > MIN_WIDTH ? width * FIRST_INSET : 0;
  const z = swingZ + sign * inset;
  return stance === 'l' ? { l: supportZ, r: z } : { l: z, r: supportZ };
}

export function forwardStep(
  front: Side, foot: Pick<Stage0FootState, 'footX' | 'footZ'>, other: Pick<Stage0FootState, 'footX' | 'footZ'>,
): boolean {
  return foot.footX - other.footX > MIN_LEAD && (front === 'l' ? 1 : -1) * (foot.footZ - other.footZ) > MIN_WIDTH;
}

/** 后脚卸载时，用质心速度预测单支撑的捕获点。载荷、稳定时长和姿态仍由状态机复核。 */
export function canReleaseRear(
  st: Pick<Stage0State, 'comX' | 'comY' | 'comZ' | 'comVX' | 'comVZ'>,
  stance: Pick<Stage0FootState, 'supportMinX' | 'supportMaxX' | 'supportMinZ' | 'supportMaxZ' | 'gripLevel' | 'slip'>,
  rearLoad: number,
): boolean {
  const horizon = Math.sqrt(st.comY / 9.81);
  const x = st.comX + st.comVX * horizon;
  const z = st.comZ + st.comVZ * horizon;
  return rearLoad < 0.15 && !stance.slip && stance.gripLevel !== 'lost'
    && x >= stance.supportMinX && x <= stance.supportMaxX && z >= stance.supportMinZ && z <= stance.supportMaxZ;
}

/**
 * 同一执行状态机按两条腿的实测事件细分八相。未离地仍是预摆，初触不等同于接重。
 * 停步保持最后一次交接，绝不以独立计时器翻转脚的身份。
 */
export function legPhases(
  stance: Side, phase: StepPhase, contact: boolean, passed: boolean, extended: boolean, planted: boolean, loaded: boolean,
): LegPhases {
  let support: HumanGaitPhase, swing: HumanGaitPhase;
  if (planted) {
    support = 'PSw';
    swing = !contact ? (phase === 'land' || phase === 'settle' || phase === 'hold' ? 'TSw' : 'ISw')
      : loaded ? 'LR' : 'IC';
  } else if (contact && (phase === 'prepare' || phase === 'shift' || phase === 'lift')) {
    support = 'LR';
    swing = 'PSw';
  } else {
    support = passed ? 'TSt' : 'MSt';
    const terminal = passed && (extended || phase === 'single' || phase === 'land' || phase === 'settle' || phase === 'hold');
    swing = terminal ? 'TSw' : passed ? 'MSw' : 'ISw';
  }
  return stance === 'l' ? { l: support, r: swing } : { l: swing, r: support };
}
