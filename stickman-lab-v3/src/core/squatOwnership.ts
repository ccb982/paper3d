import { baseState } from './servo/baseTable';

export type SquatCommandOwner = 'squatDown' | 'squatHold' | 'squatRise' | null;

/** 当前是否由蹲下/蹲姿/起立专属命令层持有 PD 执行器写入权。 */
export function squatCommandOwner(): SquatCommandOwner {
  const g = globalThis as {
    __SQC_SQUAT_DOWN?: unknown;
    __SQC_RISE_ACTIVE?: unknown;
    __SQC_RISE_V2_ACTIVE?: unknown;
  };
  if (g.__SQC_RISE_ACTIVE === 1 || g.__SQC_RISE_V2_ACTIVE === 1) return 'squatRise';
  if (g.__SQC_SQUAT_DOWN === true) return 'squatDown';
  if (baseState() === 'squat') return 'squatHold';
  return null;
}

/** 专属命令层接管的关节：下肢 + 躯干脊柱；手臂/头颈不归它管。 */
export function isSquatOwnedDofName(name: string): boolean {
  return /^(hip|knee|foot|ankle)_/.test(name) || /^spine[123]$/.test(name);
}

export function squatCommandOwnsDof(name: string): boolean {
  return squatCommandOwner() !== null && isSquatOwnedDofName(name);
}
