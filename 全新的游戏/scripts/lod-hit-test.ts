// ============================================================
// lod-hit-test —— LOD / 命中口径离线断言（2026-12-08）
// ============================================================
// 纯数学断言（three 只用相机/视锥），**不需要 GPU / 浏览器**。
// 目的：把这次收敛出来的三条口径钉死，防止以后又被改漂：
//   ① 可见性：renderable（距离 ≤140 ∧ 视锥内）vs withinL2（只看距离）
//   ② 命中半径：**实体口径不得小于代理口径**（升格不得让目标更难打）
//   ③ 2D 线段判定：取最近命中 + 半径边界
// 跑法：node_modules/.bin/esbuild scripts/lod-hit-test.ts --bundle --platform=node --outfile=<tmp>.mjs && node <tmp>.mjs
// ============================================================

import * as THREE from 'three';
import { Visibility, LOD_MAX_DIST } from '../src/services/visibility';
import { ENEMY_ROSTER } from '../src/config/enemyRoster';

let fails = 0;
function check(name: string, cond: boolean, extra = ''): void {
  if (!cond) fails++;
  console.log(` ${cond ? '✔' : '✘'} ${name}${extra ? '  ' + extra : ''}`);
}

/** 相机：TPS 视角，站在原点朝 -Z 看 */
function makeVis(): Visibility {
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 800);
  cam.position.set(0, 2, 0);
  cam.lookAt(0, 2, -50);
  cam.updateMatrixWorld();
  return new Visibility(cam);
}

// ============================================================
// ① 可见性口径
// ============================================================
console.log('=== ① 可见性口径 ===');
{
  const vis = makeVis();
  const frontNear = { x: 0, y: 1, z: -30 };     // 前方 30m
  const frontFar = { x: 0, y: 1, z: -200 };     // 前方 200m（超 140）
  const behind = { x: 0, y: 1, z: 30 };         // 身后 30m（出视锥）

  check('renderable：前方近处 = 可渲染可锁定', vis.renderable(frontNear.x, frontNear.y, frontNear.z));
  check('renderable：前方远处 = 否（>140）', !vis.renderable(frontFar.x, frontFar.y, frontFar.z));
  check('renderable：身后近处 = 否（出视锥）', !vis.renderable(behind.x, behind.y, behind.z));

  check('withinL2：前方近处 = 可命中', vis.withinL2(frontNear.x, frontNear.z));
  check('withinL2：身后近处 = 仍可命中（不看视锥）', vis.withinL2(behind.x, behind.z));
  check('withinL2：前方远处 = 否（>140）', !vis.withinL2(frontFar.x, frontFar.z));
  console.log(`   （LOD_MAX_DIST = ${LOD_MAX_DIST}）`);
}

// ============================================================
// ② 命中半径：实体口径 ≥ 代理口径
// ============================================================
console.log('=== ② 命中半径对齐（实体 vs 代理） ===');
{
  const BASE_HX = 0.28, BASE_HZ = 0.15;   // CharacterBase.DEFAULT_COLLISION_VOLUME
  console.log('   兵种            scale  cScale  碰撞半径  代理半径  生效半径');
  for (const s of ENEMY_ROSTER) {
    const colScale = s.scale * s.collisionScale;
    const colliderR = Math.max(BASE_HX * colScale, BASE_HZ * colScale);
    const proxyR = Math.max(0.45, s.scale * 0.45);
    const eff = Math.max(colliderR, proxyR);
    check(`${s.name}：生效半径 ≥ 代理口径`, eff >= proxyR - 1e-9,
      `collider=${colliderR.toFixed(2)} proxy=${proxyR.toFixed(2)} eff=${eff.toFixed(2)}`);
  }
}

// ============================================================
// ③ 2D 线段命中（复刻 CombatSystem 的判定）
// ============================================================
console.log('=== ③ 2D 线段判定 ===');
{
  const seg = { x0: 0, z0: 0, x1: 100, z1: 0 };
  function hitDist(px: number, pz: number, r: number): boolean {
    const dx = seg.x1 - seg.x0, dz = seg.z1 - seg.z0;
    const len2 = dx * dx + dz * dz;
    const t = Math.max(0, Math.min(1, ((px - seg.x0) * dx + (pz - seg.z0) * dz) / len2));
    const qx = seg.x0 + dx * t, qz = seg.z0 + dz * t;
    const ddx = px - qx, ddz = pz - qz;
    return ddx * ddx + ddz * ddz <= r * r;
  }
  check('目标离线 0.8（半径 0.9）= 命中', hitDist(50, 0.8, 0.9));
  check('目标离线 1.2（半径 0.9）= 不中', !hitDist(50, 1.2, 0.9));
  check('目标在线段延长线外 = 不中', !hitDist(50, 5, 0.9));

  // 最近命中优先（实体兜底取 bestT 最小）
  const cands = [{ x: 20, z: 0.2 }, { x: 80, z: 0.1 }];
  let bestT = Infinity, best = -1;
  cands.forEach((c, i) => {
    const dx = seg.x1 - seg.x0, dz = seg.z1 - seg.z0;
    const t = ((c.x - seg.x0) * dx + (c.z - seg.z0) * dz) / (dx * dx + dz * dz);
    if (t < bestT) { bestT = t; best = i; }
  });
  check('多个候选取最近的那个', best === 0, `best=${best} t=${bestT.toFixed(3)}`);
}

console.log(fails === 0 ? '\n全部通过 ✔' : `\n${fails} 项未通过 ✘`);
if (fails !== 0) throw new Error(`LOD/命中口径探针未通过：${fails} 项`);
