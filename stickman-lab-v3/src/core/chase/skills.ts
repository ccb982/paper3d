import type { ChaseCapabilities, ChaseConfig } from './chaseTypes';
import { DASH } from './dashMotion';

/** 冷却属于这场战斗。重组会换一套骨架，时钟和已经消耗的技能仍属于同一场。 */
export const SKILL_COOLDOWNS = { dash: 10, jump: 20, hop: 3 } as const;
type Skill = keyof typeof SKILL_COOLDOWNS;

export class SkillCooldowns {
  private until = { dash: 0, jump: 0, hop: 0 };

  reset(): void { this.until = { dash: 0, jump: 0, hop: 0 }; }

  ready(skill: Skill, now: number): boolean { return now + 1e-8 >= this.until[skill]; }

  start(skill: Skill, now: number): boolean {
    if (!this.ready(skill, now)) return false;
    this.until[skill] = now + SKILL_COOLDOWNS[skill];
    return true;
  }

  remaining(now: number) {
    const left = (k: Skill) => this.ready(k, now) ? 0 : this.until[k] - now;
    return { dash: left('dash'), jump: left('jump'), hop: left('hop') };
  }
}

export function dashInRange(d: number, cfg: ChaseConfig, caps: ChaseCapabilities): boolean {
  return caps.canDash && d >= cfg.dashMin && d <= cfg.dashMax;
}

/** 仅用于估算拦截时间，技能的终止由它自己的实际命中和收招决定。 */
export function dashEta(d: number): number {
  const approach = d >= DASH.runUp ? (d - DASH.standOff) / DASH.approachSpeed + 0.2 : 0;
  return DASH.windup + approach + DASH.aim + 0.17;
}

export type JumpKind = 'jump' | 'hop';
export const JUMP = {
  hop: { crouch: 0.40, hold: 0.15, push: 0.16, speed: 7, recover: 0.46, depth: 0.58 },
  jump: { crouch: 1.05, hold: 0.43, push: 0.26, speed: 12, recover: 0.76, depth: 0.87 },
};

export function jumpTiming(kind: JumpKind, d: number, arc: number) {
  const { crouch, hold, push, speed, recover, depth } = JUMP[kind];
  const windup = crouch + hold + push;
  const air = Math.max(2 * Math.sqrt(2 * arc / 9.81), d / speed);
  return { crouch, hold, push, depth, windup, air, recover, total: windup + air + recover };
}
