import type { TerrainKind, TerrainPoint } from '../terrain/terrainMap';

/** 路线规划只依赖这份地形查询面；解析高度场 RouteTerrain 与 60m/4m 粗地块 ChunkTerrain 都满足。 */
export interface RouteTerrain {
  readonly cell: number;
  readonly stepHeight: number;
  readonly waterLevel?: number;
  /** 特定实景高度场可提供站立容差及浮空板净空；实验室解析地形默认不变。 */
  readonly supportTolerance?:number;
  volumeClear?(x:number,z:number,bottom:number,top:number):boolean;
  wallClear?(x:number,z:number,y:number):boolean;
  bodyVolumeClear?(x:number,z:number,bottom:number,top:number):boolean;
  bodyFloor?(x:number,z:number,y:number):number;
  heightAtFor?(x:number,z:number,y:number):number;
  heightAt(x: number, z: number): number;
  kindAt(x: number, z: number): TerrainKind;
  lineOfSight(a: TerrainPoint, b: TerrainPoint, clearance?: number): { visible: boolean; hit?: TerrainPoint };
  segmentBlocked(a: { x: number; z: number }, b: { x: number; z: number }): {
    blocked: boolean; needJump?: boolean; maxRise: number; maxDrop: number;
    at?: { x: number; z: number; h: number }; blockedDir?: 'up' | 'down';
  };
}

export type MoveKind = 'walk' | 'dash' | 'jump';

export interface MoveAction {
  kind: MoveKind;
  from: TerrainPoint;
  to: TerrainPoint;
  distance: number;
  reason: string;
  /** 跳跃动作前置：必须先完成两次蹲起（蹲下→起立 ×2）。 */
  squats?: number;
  /** 走/冲刺段：地面高差 ≤stepHeight，高度随地形自动抬升；跳跃段为 false。 */
  followTerrain?: boolean;
}

export interface RoutePlan {
  start: TerrainPoint;
  goal: TerrainPoint;
  actions: MoveAction[];
  waypoints: TerrainPoint[];
  occluded: boolean;
  directBlocked: boolean;
  usedJump: boolean;
  usedDash: boolean;
  detour: boolean;
}

export interface RouteOptions {
  jumpAllowed?: boolean;
  dashAllowed?: boolean;
  dashRange?: number;
  dashMin?: number;
  detourPad?: number;
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

function groundPoint(terrain: RouteTerrain, x: number, z: number): TerrainPoint {
  return { x, y: terrain.heightAt(x, z), z };
}

function eyeOf(terrain: RouteTerrain, p: TerrainPoint, eye: number): TerrainPoint {
  return { x: p.x, y: terrain.heightAt(p.x, p.z) + eye, z: p.z };
}

function clearActions(
  terrain: RouteTerrain,
  start: TerrainPoint,
  goal: TerrainPoint,
  opts: Required<Pick<RouteOptions, 'dashAllowed' | 'dashRange' | 'dashMin'>>,
): MoveAction[] {
  const actions: MoveAction[] = [];
  const total = Math.hypot(goal.x - start.x, goal.z - start.z);
  if (total < 0.6) return actions;
  const pts: TerrainPoint[] = [];
  if (!opts.dashAllowed || total < opts.dashMin) {
    pts.push(goal);
  } else {
    let u = 0;
    while (total * (1 - u) > 0.45) {
      const rem = total * (1 - u);
      if (rem >= opts.dashMin) {
        const seg = Math.min(opts.dashRange, rem);
        u += seg / total;
        pts.push(groundPoint(terrain, start.x + (goal.x - start.x) * u, start.z + (goal.z - start.z) * u));
        const rem2 = total * (1 - u);
        if (rem2 > 0.45) {
          if (rem2 > opts.dashMin * 2) {
            const w = Math.min(4, rem2);
            u += w / total;
            pts.push(groundPoint(terrain, start.x + (goal.x - start.x) * u, start.z + (goal.z - start.z) * u));
            continue;
          }
          u = 1;
          pts.push(groundPoint(terrain, goal.x, goal.z));
        }
      } else {
        u = 1;
        pts.push(groundPoint(terrain, goal.x, goal.z));
      }
    }
  }
  let prev = start;
  for (const to of pts) {
    const dist = Math.hypot(to.x - prev.x, to.z - prev.z);
    if (dist < 0.25) continue;
    const isLast = Math.abs(to.x - goal.x) < 1e-6 && Math.abs(to.z - goal.z) < 1e-6;
    // 以相邻段距判断 dash：与 dashRange 对应的长段为 dash，短段为 walk。
    const dash = opts.dashAllowed && dist >= Math.min(opts.dashMin, opts.dashRange) - 0.1 && dist >= 5.5;
    if (dash && isLast && dist < 4.5) {
      actions.push({ kind: 'walk', from: prev, to, distance: dist, reason: '步行收尾（高度自动抬升）', followTerrain: true });
    } else if (dash) {
      actions.push({ kind: 'dash', from: prev, to, distance: dist, reason: `远距离开阔直线冲刺（≤${terrain.stepHeight}m 高差自动抬升）`, followTerrain: true });
    } else {
      actions.push({ kind: 'walk', from: prev, to, distance: dist, reason: total > 8 ? '冲刺后步行衔接（高度自动抬升）' : '近距离步行（高度自动抬升）', followTerrain: true });
    }
    prev = to;
  }
  return actions;
}

/** 网格 A*（仅步行可行性；用于绕过陡坡/遮挡的兜底路线）。 */
function walkPath(
  terrain: RouteTerrain,
  start: TerrainPoint,
  goal: TerrainPoint,
  pad: number,
): TerrainPoint[] | null {
  const step = terrain.cell;
  const minX = Math.min(start.x, goal.x) - pad, maxX = Math.max(start.x, goal.x) + pad;
  const minZ = Math.min(start.z, goal.z) - pad, maxZ = Math.max(start.z, goal.z) + pad;
  const ix0 = Math.floor(minX / step), ix1 = Math.ceil(maxX / step);
  const iz0 = Math.floor(minZ / step), iz1 = Math.ceil(maxZ / step);
  const W = ix1 - ix0 + 1, H = iz1 - iz0 + 1;
  if (W <= 0 || H <= 0 || W * H > 60000) return null;
  const idx = (ix: number, iz: number): number => (iz - iz0) * W + (ix - ix0);
  const cellPoint = (ix: number, iz: number): TerrainPoint => groundPoint(terrain, (ix + 0.5) * step, (iz + 0.5) * step);
  const sx = Math.floor(start.x / step), sz = Math.floor(start.z / step);
  const gx = Math.floor(goal.x / step), gz = Math.floor(goal.z / step);
  const sI = idx(sx, sz), gI = idx(gx, gz);
  const edgeOk = (ax: number, az: number, bx: number, bz: number): boolean => {
    const pa = cellPoint(ax, az), pb = cellPoint(bx, bz);
    if (terrain.kindAt(pa.x, pa.z) === 'cliff' || terrain.kindAt(pb.x, pb.z) === 'cliff') return false;
    if (terrain.segmentBlocked(pa, pb).blocked) return false;
    return true;
  };
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
  const gScore = new Float64Array(W * H).fill(Infinity);
  const fScore = new Float64Array(W * H).fill(Infinity);
  const parent = new Int32Array(W * H).fill(-1);
  const closed = new Uint8Array(W * H);
  const heap: number[] = [];
  const push = (k: number): void => {
    heap.push(k);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (fScore[heap[p]!]! <= fScore[heap[i]!]!) break;
      const t = heap[p]!; heap[p] = heap[i]!; heap[i] = t; i = p;
    }
  };
  const pop = (): number => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < heap.length && fScore[heap[l]!]! < fScore[heap[m]!]!) m = l;
        if (r < heap.length && fScore[heap[r]!]! < fScore[heap[m]!]!) m = r;
        if (m === i) break;
        const t = heap[m]!; heap[m] = heap[i]!; heap[i] = t; i = m;
      }
    }
    return top;
  };
  const heur = (ix: number, iz: number): number => Math.hypot(ix - gx, iz - gz) * step;
  gScore[sI] = 0; fScore[sI] = heur(sx, sz); push(sI);
  while (heap.length) {
    const cur = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === gI) {
      const pts: TerrainPoint[] = [];
      let k = cur;
      while (k >= 0) {
        const ix = (k % W) + ix0, iz = Math.floor(k / W) + iz0;
        pts.push(cellPoint(ix, iz));
        k = parent[k]!;
      }
      pts.reverse();
      return pts;
    }
    const cix = (cur % W) + ix0, ciz = Math.floor(cur / W) + iz0;
    for (const [dx, dz] of dirs) {
      const nix = cix + dx, niz = ciz + dz;
      if (nix < ix0 || nix > ix1 || niz < iz0 || niz > iz1) continue;
      const ni = idx(nix, niz);
      if (closed[ni]) continue;
      if (dx !== 0 && dz !== 0) {
        if (!edgeOk(cix, ciz, cix + dx, ciz) || !edgeOk(cix, ciz, cix, ciz + dz)) continue;
      }
      if (!edgeOk(cix, ciz, nix, niz)) continue;
      const len = Math.hypot(dx, dz) * step;
      const rise = cellPoint(nix, niz).y - cellPoint(cix, ciz).y;
      const cost = gScore[cur]! + len * (1 + Math.max(0, rise) * 1.2);
      if (cost < gScore[ni]!) {
        gScore[ni] = cost;
        parent[ni] = cur;
        fScore[ni] = cost + heur(nix, niz);
        push(ni);
      }
    }
  }
  return null;
}

export function planRoute(terrain: RouteTerrain, startPos: { x: number; z: number }, goalPos: { x: number; z: number }, opts: RouteOptions = {}): RoutePlan {
  const jumpAllowed = opts.jumpAllowed !== false;
  const dashAllowed = opts.dashAllowed !== false;
  const dashRange = opts.dashRange ?? 12;
  const dashMin = opts.dashMin ?? 8;
  const fitOpts = { dashAllowed, dashRange, dashMin };
  const start = groundPoint(terrain, startPos.x, startPos.z);
  const goal = groundPoint(terrain, goalPos.x, goalPos.z);
  const occluded = !terrain.lineOfSight(eyeOf(terrain, start, 1.55), eyeOf(terrain, goal, 1.1), 0.12).visible;
  const directCheck = terrain.segmentBlocked(start, goal);
  const directBlocked = directCheck.blocked;
  if (!directBlocked) {
    const actions = clearActions(terrain, start, goal, fitOpts);
    return {
      start, goal, actions, waypoints: [start, ...actions.map(a => a.to)],
      occluded, directBlocked: false, usedJump: false, usedDash: actions.some(a => a.kind === 'dash'), detour: false,
    };
  }
  // 直线被超限高差阻断：允许跳跃时直接跳上/跃过地块，再对剩余清晰路段做冲刺/步行。
  if (jumpAllowed) {
    let landing = goal;
    for (let u = 0.12; u < 0.98; u += 0.015) {
      const x = start.x + (goal.x - start.x) * u, z = start.z + (goal.z - start.z) * u;
      if (terrain.kindAt(x, z) === 'cliff') continue;
      const p = groundPoint(terrain, x, z);
      if (terrain.segmentBlocked(p, goal).blocked) continue;
      landing = p;
      break;
    }
    const jumpDist = Math.hypot(landing.x - start.x, landing.z - start.z);
    const actions: MoveAction[] = [];
    if (jumpDist > 0.2) {
      actions.push({
        kind: 'jump', from: start, to: landing, distance: jumpDist,
        reason: directCheck.blockedDir === 'up' || directCheck.blockedDir === 'down'
          ? `跳上/跨越高差>${terrain.stepHeight}m地块` : '跨越遮挡', squats: 2, followTerrain: false,
      });
    }
    actions.push(...clearActions(terrain, landing, goal, fitOpts));
    return {
      start, goal, actions, waypoints: [start, ...actions.map(a => a.to)],
      occluded, directBlocked: true, usedJump: actions.some(a => a.kind === 'jump'),
      usedDash: actions.some(a => a.kind === 'dash'), detour: false,
    };
  }
  const path = walkPath(terrain, start, goal, opts.detourPad ?? 14);
  if (path && path.length >= 2) {
    // 把真实起点/终点并入 A* 路径，再从起点开始贪心抽稀，避免“从格子中心起跳”漏检起点的阻挡。
    const pts: TerrainPoint[] = [start];
    for (const p of path) {
      const last = pts[pts.length - 1]!;
      if (Math.hypot(p.x - last.x, p.z - last.z) > 0.2 && Math.hypot(p.x - goal.x, p.z - goal.z) > 0.2) pts.push(p);
    }
    if (Math.hypot(pts[pts.length - 1]!.x - goal.x, pts[pts.length - 1]!.z - goal.z) > 0.2) pts.push(goal);
    const simp: TerrainPoint[] = [pts[0]!];
    let i = 0;
    while (i < pts.length - 1) {
      let j = pts.length - 1;
      while (j > i && terrain.segmentBlocked(pts[i]!, pts[j]!).blocked) j--;
      if (j <= i) break;
      simp.push(pts[j]!);
      i = j;
    }
    const actions: MoveAction[] = [];
    let prev = start;
    for (let k = 1; k < simp.length; k++) {
      const to = simp[k]!;
      const dist = Math.hypot(to.x - prev.x, to.z - prev.z);
      if (dist < 0.25) continue;
      actions.push({ kind: 'walk', from: prev, to, distance: dist, reason: `绕行 ≤${terrain.stepHeight}m 高差可走地形（高度自动抬升）`, followTerrain: true });
      prev = to;
    }
    const endOk = Math.hypot(prev.x - goal.x, prev.z - goal.z) < 0.45;
    if (endOk && actions.length > 0) {
      return {
        start, goal, actions, waypoints: [start, ...actions.map(a => a.to)],
        occluded, directBlocked: true, usedJump: false, usedDash: false, detour: true,
      };
    }
  }
  return {
    start, goal, actions: [], waypoints: [start], occluded, directBlocked: true,
    usedJump: false, usedDash: false, detour: true,
  };
}
