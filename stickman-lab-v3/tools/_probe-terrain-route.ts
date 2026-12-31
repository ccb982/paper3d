import './_boot';
import { TerrainMap } from '../src/core/terrain/terrainMap';
import { planRoute } from '../src/core/movement/routePlanner';
const t = new TerrainMap({ seed: 3009 });
const fp = (n: number) => +n.toFixed(2);
const pose = t.characterPose(0, 0, 0.98);
console.log('POSE', { groundH: fp(pose.groundH), clearance: fp(pose.clearance), kind: pose.kind });
for (const [x, z] of [[11, 0], [21, 12], [-9, 11], [17, -10], [4, 0]] as const) {
  const s = t.sample(x, z);
  console.log('SAMPLE', x, z, fp(s.h), fp(s.slope), s.kind);
}
console.log('LOS0', t.lineOfSight({ x: 0, y: 1.55, z: 0 }, { x: 24, y: 1.1, z: 0 }));
console.log('LOSafter', t.lineOfSight({ x: 14, y: 1.5, z: 0 }, { x: 24, y: 1.1, z: 0 }));
const rJump = planRoute(t, { x: 0, z: 0 }, { x: 24, z: 0 });
console.log('JUMP', JSON.stringify({ usedJump: rJump.usedJump, usedDash: rJump.usedDash, occluded: rJump.occluded, directBlocked: rJump.directBlocked, actions: rJump.actions.map(a => ({ k: a.kind, from: [fp(a.from.x), fp(a.from.y), fp(a.from.z)], to: [fp(a.to.x), fp(a.to.y), fp(a.to.z)], d: fp(a.distance), sq: a.squats, r: a.reason })) }));
const rWalk = planRoute(t, { x: 0, z: 0 }, { x: 24, z: 0 }, { jumpAllowed: false });
console.log('DETOUR', JSON.stringify({ detour: rWalk.detour, usedJump: rWalk.usedJump, usedDash: rWalk.usedDash, actions: rWalk.actions.map(a => ({ k: a.kind, to: [fp(a.to.x), fp(a.to.y), fp(a.to.z)], d: fp(a.distance), blocked: t.segmentBlocked(a.from, a.to).blocked })) }));
const rFar = planRoute(t, { x: 0, z: 0 }, { x: -24, z: 0 });
console.log('FAR', JSON.stringify({ usedDash: rFar.usedDash, usedJump: rFar.usedJump, directBlocked: rFar.directBlocked, actions: rFar.actions.map(a => ({ k: a.kind, d: fp(a.distance) })) }));
// 0.5m 地块规则验证
const ridgeTop = planRoute(t, { x: 0, z: 0 }, { x: 11, z: 0 });
console.log('RIDGE_TOP', JSON.stringify({ a: ridgeTop.actions.map(a => ({ k: a.kind, to: [fp(a.to.x), fp(a.to.y), fp(a.to.z)], sq: a.squats, ft: a.followTerrain, r: a.reason })) }));
const plateau = planRoute(t, { x: 0, z: 0 }, { x: 21, z: 12 });
console.log('PLATEAU', JSON.stringify({ db: plateau.directBlocked, oj: plateau.usedJump, a: plateau.actions.map(a => ({ k: a.kind, to: [fp(a.to.x), fp(a.to.y), fp(a.to.z)], sq: a.squats ?? 0, d: fp(a.distance) })) }));
const gentle = planRoute(t, { x: 0, z: 0 }, { x: 0, z: 20 });
console.log('GENTLE', JSON.stringify({ direct: t.segmentBlocked({ x: 0, z: 0 }, { x: 0, z: 20 }), db: gentle.directBlocked, a: gentle.actions.map(a => ({ k: a.kind, y0: fp(a.from.y), y1: fp(a.to.y), ft: a.followTerrain, d: fp(a.distance) })) }));
const gentleBlocked = gentle.actions.filter(a => t.segmentBlocked(a.from, a.to).blocked).length;
console.log('GENTLE_BLOCKED', gentleBlocked);
