// 队长只决定怎样占位。攻击、射击许可和计时仍由原有战斗系统处理。
import { rearPositions, type CoverSite } from '../../../entity/CoverEntity';
import type { Pt } from '../CoverGeom';

export const HOLD_COVER = {
  SEARCH_R: 40, HIDE: 1.6, ADVANCE_S: 15, RETREAT_D: 15, RETREAT_MARGIN: 6,
  ANCHOR_R: 10, GUARD_R: 6, CHECK_S: 0.5,
} as const;

export interface HoldCoverState {
  phase: 'seek' | 'hide' | 'retreat';
  cover: CoverSite | null;
  slots: Pt[];
  at: number;
  back: Pt | null;
  checked: number;
  lastCount?: number;
  threat?: Pt;
}

export function newHoldCoverState(now: number): HoldCoverState {
  return { phase: 'seek', cover: null, at: now, back: null, slots: [], checked: -Infinity };
}

interface CoverOptions {
  player?: Pt | null;
  anchor?: Pt | null;
  /** 有部署任务的队守住阵地，不为更靠舰的墙自行下山。 */
  guard?: boolean;
  project?(x: number, z: number): Pt | null;
  shelter?(cover: CoverSite, threat: Pt, q: Pt): boolean;
  coverFrom?(tx: number, tz: number, x: number, z: number): boolean;
}
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.z - b.z);

/** 以最后实际可走到的坐标验收。战线投影、单向边或射击孔都可能使原位失效。 */
export function coveredSlots(c: CoverSite, ref: Pt, opt: CoverOptions): Pt[] {
  if ((c.hp ?? 1) <= 0) return [];
  const out: Pt[] = [];
  for (const depth of [HOLD_COVER.HIDE, HOLD_COVER.HIDE + 0.8]) {
    for (const p of rearPositions(c, ref, depth)) {
      const q = opt.project ? opt.project(p.x, p.z) : p;
      if (!q || dist(q, p) > 0.6 || out.some(s => dist(s, q) < 1.6)) continue;
      if (opt.guard && opt.anchor && dist(q, opt.anchor) > HOLD_COVER.GUARD_R) continue;
      if (opt.shelter ? !opt.shelter(c, ref, q) : opt.coverFrom && !opt.coverFrom(ref.x, ref.z, q.x, q.z)) continue;
      out.push(q);
    }
    if (out.length) break;
  }
  return out;
}

export function stepHoldCover(st: HoldCoverState, now: number, pos: Pt, ship: Pt,
  covers: readonly CoverSite[], opt: CoverOptions = {}): Pt {
  const ref = opt.player ?? ship, anchor = opt.anchor;
  const current = st.cover && covers.find(c => c.x === st.cover!.x && c.z === st.cover!.z && (c.hp ?? 1) > 0);
  if (st.cover && !current) {
    st.phase = opt.guard ? 'seek' : 'retreat'; st.cover = null; st.slots = []; st.back = null; st.at = now; st.checked = -Infinity;
  }
  // 同一位置短期复用。掩体被拆、玩家绕侧，立即恢复校核。
  const stable = st.threat && dist(st.threat, ref) < 0.8 && now - st.checked < HOLD_COVER.CHECK_S;
  if (stable && st.slots.length && current) return st.slots[0];
  if (stable && !st.cover && covers.length === st.lastCount) return st.back ?? anchor ?? pos;
  st.lastCount = covers.length;
  st.checked = now; st.threat = { x: ref.x, z: ref.z };
  if (current && now - st.at < HOLD_COVER.ADVANCE_S) {
    const slots = coveredSlots(current, ref, opt);
    if (slots.length) {
      const old = st.slots[0] ?? pos;
      slots.sort((a,b) => dist(a,old) - dist(b,old));
      st.slots = slots;
      return slots[0];
    }
  }
  st.cover = null; st.slots = [];
  if (st.phase === 'retreat' && now - st.at >= HOLD_COVER.ADVANCE_S) {
    st.phase = 'seek'; st.back = null;
  }
  const retreat = st.phase === 'retreat';
  // 驻守在岗哨附近选真正有效的墙。普通推进偏向舰侧，遇到毁墙则反向换掩体。
  const candidates: { c: CoverSite; cost: number }[] = [];
  for (const c of covers) {
    const da = anchor ? dist(c,anchor) : Infinity, walk = dist(c,pos);
    if (opt.guard && da > HOLD_COVER.ANCHOR_R) continue;
    if (retreat) {
      if (walk > 1.5 * HOLD_COVER.SEARCH_R || dist(c,ref) < dist(pos,ref) + HOLD_COVER.RETREAT_MARGIN) continue;
    } else if (da > HOLD_COVER.ANCHOR_R && (walk > HOLD_COVER.SEARCH_R || dist(c,ship) >= dist(pos,ship) - 0.5)) continue;
    const cost = retreat ? walk : da <= HOLD_COVER.ANCHOR_R ? da : HOLD_COVER.ANCHOR_R + dist(c,ship);
    candidates.push({ c, cost });
  }
  candidates.sort((a,b) => a.cost - b.cost);
  for (const { c } of candidates) {
    const slots = coveredSlots(c, ref, opt);
    if (!slots.length) continue;
    const base = opt.guard && anchor ? anchor : pos;
    slots.sort((a,b) => dist(a,base) - dist(b,base));
    st.cover = c; st.slots = slots; st.phase = 'hide'; st.at = now; st.back = null;
    return slots[0];
  }
  if (retreat) {
    if (!st.back) {
      const d = dist(pos,ref) || 1;
      st.back = { x: pos.x + (pos.x-ref.x)/d*HOLD_COVER.RETREAT_D,
        z: pos.z + (pos.z-ref.z)/d*HOLD_COVER.RETREAT_D };
    }
    return st.back;
  }
  st.phase = 'seek';
  return anchor ?? pos;
}
