// node tools/run.mjs _probe-chase
import assert from 'node:assert/strict';
import { ChaseDirector } from '../src/core/chase/chaseDirector';
import { HaimaoPilot, type PilotHost } from '../src/core/chase/haimaoPilot';
import { DEFAULT_CHASE_CONFIG as cfg, type ChaseCapabilities, type ChaseInput } from '../src/core/chase/chaseTypes';
import { keepSwordMoving, preferredRanged, rangedIntercept } from '../src/core/chase/ranged';
import { GroundSupport, needsJump, pointAt } from '../src/core/chase/groundSupport';
import { DashMotion, DASH } from '../src/core/chase/dashMotion';
import { SkillCooldowns, dashEta } from '../src/core/chase/skills';
import { ActionWatchdog } from '../src/core/chase/actionWatchdog';
import { ChunkTerrain } from '../src/core/terrain/terrainChunks';
import { RoamingPlayer } from '../src/core/movement/roamingPlayer';
import { CombatArena, ATTACK_SPECS, type CombatWeapon } from '../src/core/combat/combatArena';
import { CombatDirector, type CombatHost } from '../src/core/combat/combatDirector';
import { FrameClock } from '../src/frameClock';

const origin = { x: 0, y: 0, z: 0, yaw: 0 };
function terrain(height = 0, first = 1, end = 130) {
  const map = new ChunkTerrain({ seed: 3009, worldScale: 0.25 });
  // 保留真实的穿格、视线与高度逻辑，只替换本次试验用的地块高度。
  for (let i = -6; i < 130; i++) for (let j = -4; j <= 4; j++) {
    const t = map.tileAt(i + 0.5, j + 0.5);
    t.chunk.heights[t.index] = i >= first && i < end ? height : 0;
  }
  return map;
}
const flat = terrain();
const caps = (weapon: CombatWeapon = 'none', ready = true): ChaseCapabilities => ({
  canAttack: true, canHop: true, canJump: true, canTurn: true, canDash: true,
  weaponReach: weapon === 'knife' ? 1.55 : weapon === 'bomb' ? 0 : 1.05,
  ranged: { preferred: 'swordWave', weapon, ready },
});
function input(x: number, map = flat, weapon: CombatWeapon = 'none', ready = true): ChaseInput {
  return { robot: { ...origin }, caps: caps(weapon, ready),
    target: { x, z: 0, groundY: map.heightAt(x, 0), vx: 0, vz: 0, speed: 0, alive: true } };
}
const weaponsOnly = (x: number, weapon: CombatWeapon = 'none', ready = true) => {
  const i = input(x,flat,weapon,ready);
  i.caps.canDash = i.caps.canJump = false;
  return i;
};
const first = (i: ChaseInput, map = flat) => new ChaseDirector(map).update(0, i).action;
const close = (x: number, y: number, margin = 1e-6) => assert.ok(Math.abs(x-y) < margin, x + ' vs ' + y);

assert.ok(keepSwordMoving('knife',0,false,0,100,cfg));
assert.ok(keepSwordMoving('knife',4,true,5,14,cfg));
assert.ok(keepSwordMoving('knife',4,false,1,14,cfg));
assert.ok(!keepSwordMoving('knife',4,false,2,14,cfg));
assert.ok(!keepSwordMoving('knife',0,false,0,110,cfg));
assert.equal(preferredRanged('knife', 2, 8, 12, cfg), 'swordWave');
assert.equal(preferredRanged('knife', 5, cfg.swordWalkSteps-1, 14, cfg), 'swordWave');
assert.equal(preferredRanged('knife', 4, cfg.swordWalkSteps, 14, cfg), 'bombThrow');
assert.equal(preferredRanged('knife', 2, 8, 60, cfg), 'bombThrow');
assert.equal(flat.cell, 1);
assert.equal(flat.stepHeight, 0.6);
// 台阶拐角处前进方向的误差略小于半格转角。直步擦边时应查另一条可走的弧线。
{
  const map = new ChunkTerrain({ seed: 152, worldScale: 1/3 });
  const robot = { ...pointAt(map, -10.596983, 23.823436), yaw: -3.060324 };
  const b = pointAt(map, -13.782195, 23.832338);
  const a = first({ robot, target: { ...b, groundY: b.y, vx: 0, vz: 0, speed: 0 },
    caps: { canAttack: false, canTurn: true, canHop: true, canDash: false, canJump: false, weaponReach: 1.55 } }, map);
  assert.ok(a?.kind==='walk' && a.stepYaw===-0.25 && !needsJump(map,robot,a.to));
}
// 斜切窄台阶，身体进入 8 cm 层但双脚尚未一起站上，下一层距实测支撑面 67 cm。
// 提前起跳，不能到边缘再以为能直走，随后无路可走又反复取弹。
{
  const map = new ChunkTerrain({ seed: 827628348, worldScale: 1/3 });
  const robot = { x: 2.84, z: 5.0, y: 0, yaw: -0.97 };
  const goal = pointAt(map, 21.92, 30.77);
  const target = { ...goal, groundY: goal.y, vx: .41, vz: .27, speed: .5 };
  const c = caps();
  c.ranged!.advanceBeforeEquip = true;
  const action = first({ robot, target, caps: c }, map);
  assert.ok(action?.kind === 'hop' && action.distance <= cfg.hopMax && action.to.y > map.stepHeight);
  const level = pointAt(map, robot.x, robot.z);
  const next = pointAt(map, 3.3, 5.8);
  assert.ok(needsJump(map, robot, next));
  assert.ok(!needsJump(map, level, next), '双脚都站上中间层以后，相邻小台阶照常走');
}
for (const height of [0.59, 0.6, 0.61, 1.2]) {
  const map = terrain(height);
  const i = input(2.4, map);
  const direct = needsJump(map, origin, pointAt(map, 2.4, 0));
  assert.equal(direct, height > 0.6);
  const a = first(i, map);
  if (direct) {
    assert.ok(a?.kind === 'hop' && a.distance <= 5 && a.to.x >= 1.28);
    close(a.to.y, height);
    assert.equal(first(input(14, map), map)?.kind, 'hop');
  } else {
    assert.equal(a?.kind, 'equip');
    assert.equal(first(input(2.4, map, 'knife'), map)?.kind, 'walk');
  }
}
{
  const map = terrain(0.8, 1, 2);
  const a = first(input(4, map), map);
  assert.ok(a?.kind === 'hop' && a.to.x > 2.27 && a.to.y === 0);
  const i = input(4, map);
  i.caps.canHop = false;
  assert.notEqual(first(i, map)?.kind, 'hop');
  const distant = terrain(1.2, 4, 5);
  assert.notEqual(first(input(17, distant), distant)?.kind, 'hop');
}
{
  // 初始墙距 4m。取剑、移动射击和换位期间都必须能预见小跳，先走近，再整段跨过窄墙。
  const map = terrain(0.8, 4, 5);
  for (const [weapon, ready] of [['none',true], ['knife',true], ['knife',false]] as const) {
    const dir = new ChaseDirector(map), i = input(17,map,weapon,ready);
    const first = dir.update(0,i);
    const route = [first.action!, ...dir.getSnapshot().pending.map(o=>o.action).reverse()];
    const k = route.findIndex(a=>a.kind==='hop');
    assert.ok(k>1 && route[k-1]!.kind==='walk' && route[k+1]?.kind==='walk', '缺少接近、跨障、续走 '+weapon+'/'+ready);
    if (ready) assert.ok(route.some(a=>a.kind==='walk' && a.wave?.ranged==='swordWave'));
    const hop = route[k]!;
    assert.ok(hop.kind==='hop' && hop.from.x>=4-cfg.hopApproach && hop.to.x>=5.28 && hop.distance<=cfg.hopMax);
  }
  const i = input(17,map,'knife',false);
  const dir = new ChaseDirector(map);
  let current = dir.update(0, i), steps=0;
  while (current.action?.kind==='walk' && steps<50) {
    const step = current.action;
    assert.equal(dir.update(0.6,i),current);
    i.robot = { ...step.to, yaw: step.endYaw };
    assert.ok(dir.completeAction(current.actionId));
    current = dir.update(0,i);
    steps++;
  }
  assert.ok(steps>10 && current.action?.kind==='hop' && current.action.to.x>=5.28);
  assert.equal(dir.update(1.05,input(-14,map)), current, '起跳后不改落点');
  const near = terrain(1.2);
  const far = input(65,near,'knife');
  far.caps.canJump = false;
  assert.equal(first(far,near)?.kind,'hop', '短跳与玩家射程无关');
  assert.equal(first(input(1.02,near), near)?.kind, 'hop', '玩家站在台阶边缘');
  assert.equal(first(input(14,near,'bomb'), near)?.kind, 'attack', '手里的炸弹先投出去');
  const cooldown = input(14,near,'knife',false), cdDir = new ChaseDirector(near);
  cooldown.caps.canHop = false;
  cdDir.update(0,cooldown,false);
  assert.ok(!cdDir.getSnapshot().pending.some(o=>o.action.kind==='hop'));
  cooldown.caps.canHop = true;
  assert.equal(cdDir.update(0.01,cooldown).type,'hop','冷却结束立即重新查路');
  const redirect = new ChaseDirector(near);
  redirect.update(0,input(14,near),false);
  assert.notEqual(redirect.update(0.02,input(-14,near)).type,'hop','取出前玩家已转向背后');
  const high = terrain(12);
  assert.notEqual(first(input(14,high),high)?.kind,'hop', '超过净空不能硬跳');
}
{
  // 玩家正前方是两层高台的接缝。直线没有双脚支撑面，必须选侧面的安全落脚点。
  const seam = terrain(1.2);
  for (let x=1; x<=7; x++) {
    const t = seam.tileAt(x+0.5,-0.5);
    t.chunk.heights[t.index] = 2.4;
  }
  const hop = first(input(14,seam),seam);
  assert.ok(hop?.kind==='hop' && hop.distance<=5 && hop.to.z>=0.28);
  close(hop.to.y,1.2);
}
console.log('PASS 远障碍预排走跳衔接、换位与移动射击、平台边缘、侧向落点、冷却重查');
{
  const map = terrain(0.6);
  const s = new GroundSupport();
  const foot = (x: number, fz = 300) => ({ fz, contact: fz > 0,
    supportPolygon: [{x:x-0.1,z:0}, {x:x+0.1,z:0.05}, {x:x+0.1,z:-0.05}] });
  const p = {x:1.35,z:0};
  s.follow(map, p, [foot(1.09),foot(1.3)]);
  assert.equal(s.y, 0);
  s.follow(map, p, [foot(1.2),foot(1.3,0)]);
  assert.equal(s.y, 0);
  s.follow(map, p, [foot(1.2),foot(1.3)]);
  close(s.standingY, 0.6);
  close(s.y, 0);
  s.advance(0.12);
  close(s.y, 0.3);
  s.advance(0.12);
  close(s.y, 0.6);
  s.follow(map, origin, [foot(0.4),foot(0.1)]);
  close(s.y, 0.6);
  s.advance(0.24);
  assert.equal(s.y, 0);
  s.follow(terrain(0.61), p, [foot(1.2),foot(1.3)]);
  assert.equal(s.y, 0);
}
console.log('PASS 台阶边界、双脚承重、登台与跨障');
{
  const dir = new ChaseDirector(flat);
  const i = weaponsOnly(100);
  const taking = dir.update(0, i);
  assert.ok(taking.action?.kind === 'equip' && taking.action.weapon === 'knife');
  const next = dir.getSnapshot().pending.at(-1)!;
  assert.ok(next.action.kind === 'walk' && next.action.wave?.ranged === 'swordWave');
  assert.ok(Object.isFrozen(taking.action) && Object.isFrozen(next.action.wave) && Object.isFrozen(next.goal));
  const moved = weaponsOnly(80);
  assert.equal(dir.update(0.9, moved), taking);
  assert.equal(dir.getSnapshot().replanCount, 1);
  assert.equal(dir.update(0.1, moved), taking);
  assert.equal(dir.getSnapshot().replanCount, 2);
  assert.equal(dir.getSnapshot().predicted?.x, 80);
  assert.equal(taking.predicted?.x, 100);
  assert.equal(dir.completeAction(888888), false);
  assert.equal(dir.completeAction(taking.actionId), true);
  const shot = dir.update(0, weaponsOnly(80,'knife'));
  assert.ok(shot.action?.kind === 'walk' && shot.action.wave?.to.x === 80);
  const tail = dir.getSnapshot().pending.at(-1)!;
  assert.ok(dir.completeAction(shot.actionId));
  assert.equal(dir.update(0, weaponsOnly(80, 'knife', false), 'walk').action, tail.action);
  dir.reset();
  assert.ok(dir.update(0, i).actionId > shot.actionId);
  assert.equal(dir.completeAction(shot.actionId), false);
}
{
  const dir = new ChaseDirector(flat), pilot = new HaimaoPilot();
  let i = input(20), busy = false, steps = 0;
  let handoff: () => number | null = () => { throw Error('没有步行回调'); };
  const history: string[] = [];
  const host: PilotHost = {
    input: () => i, readyReason: () => null, busy: () => busy,
    startEquip: a => { history.push(a.weapon); return busy = true; },
    startWalk: (yaw, fn) => { handoff = fn; history.push('walk'); return busy = true; },
    startAttack: a => { history.push(a.ranged!); return true; },
    startDash: () => false, startJump: () => false, stopWalk: () => {},
  };
  pilot.update(0,dir,host);
  pilot.update(2,dir,host);
  assert.deepEqual(history,['knife']);
  i = input(20,flat,'knife');
  busy = false;
  pilot.update(1.6,dir,host);
  assert.deepEqual(history,['knife','walk','swordWave']);
  i = input(20,flat,'knife',false);
  for (let k=0; k<5; k++) {
    const a = dir.getSnapshot().active!.action!;
    assert.equal(a.kind,'walk');
    if (a.kind === 'walk') i.robot = { ...a.to, yaw: a.endYaw };
    pilot.update(0.54,dir,host);
    assert.equal(handoff(),0);
    assert.equal(pilot.getState().walks,++steps);
  }
  i = input(20,flat,'knife');
  i.caps.ranged!.preferred = 'bombThrow';
  pilot.update(1,dir,host);
  assert.equal(handoff(),null);
  assert.equal(dir.getSnapshot().pending.at(-1)?.action.kind, 'equip');
  assert.equal(history.length,3);
  busy = false;
  pilot.update(0.1,dir,host);
  assert.equal(history.at(-1),'bomb');
  assert.equal(first(input(4,flat,'bomb'))?.kind,'attack');
  for (const d of [0, -0.05, -4, -14, -25, -80, -100]) {
    const back = first(input(d,flat,'bomb'));
    assert.ok(back?.kind==='attack' && back.ranged==='bombThrow' && back.to.x===d,'已持弹应直接向脚下或背后投掷');
  }
  const ahead = terrain(0.9, 1, 2);
  const i2 = input(14, ahead, 'knife', false);
  i2.caps.ranged!.followingWave = i2.caps.ranged!.walking = true;
  assert.equal(first(i2, ahead)?.kind, 'walk','挥剑途中还有安全落脚空间');
  i2.robot.x=0.4;
  assert.equal(first(i2, ahead)?.kind, 'hop','真正走近台阶仍要跨过去');
}
console.log('PASS 每秒更新、执行中锁定、取物交接、逐步取队尾');
{
  const a = first(input(115));
  assert.ok(a?.kind === 'jump');
  close(a.distance,cfg.jumpMax);
  assert.equal(first(input(19.99))?.kind,'equip');
  assert.equal(first(input(20))?.kind,'equip');
  assert.equal(first(input(20.01))?.kind,'dash');
  assert.equal(first(input(30))?.kind,'dash');
  assert.equal(first(input(50))?.kind,'dash');
  assert.equal(first(input(50.01))?.kind,'jump');
  // 尚未发出的冲刺可以升级为跳跃。已开始的一步直到闭合都不能被替换。
  const priority = new ChaseDirector(flat);
  const walking = priority.update(0, input(19, flat, 'knife', false));
  assert.equal(walking.type, 'walk');
  assert.equal(priority.update(0.1, input(21, flat, 'knife', false)), walking);
  assert.equal(priority.getSnapshot().pending.at(-1)?.action.kind, 'dash');
  assert.equal(priority.update(0.1, input(51)), walking);
  assert.equal(priority.getSnapshot().pending.at(-1)?.action.kind, 'jump');
  assert.ok(priority.completeAction(walking.actionId));
  assert.equal(priority.update(0, input(51)).type, 'jump');
  const landing = first(input(55));
  assert.ok(landing?.kind === 'jump');
  close(55 - landing.to.x,24);
  const mid = input(65);
  mid.caps.canJump = false;
  assert.equal(first(mid)?.kind,'dash');
  mid.caps.canDash = false;
  assert.equal(first(mid)?.kind,'equip');
  const blocked = terrain(1.3,15,17);
  assert.notEqual(first(input(40,blocked),blocked)?.kind,'dash');
  for (const dist of [20.01, 30, 50, 86, 115]) {
    const m = new DashMotion(origin,0);
    for(let i=0; i<dashEta(dist)*480 && m.phase!=='aim'; i++) m.step(1/480,{x:dist,y:0,z:0,vx:0,vz:0,viewX:-1,viewZ:0},()=>true,()=>true,()=>0,0);
    assert.equal(m.phase,'aim');
    close(dist-m.x,DASH.standOff,0.06);
    assert.ok(m.elapsed > DASH.windup && m.speed === 0);
  }
  for (const range of [2.5, 5, 8, 22, 55, 100]) {
    for (const angle of [0, Math.PI/4, -Math.PI/2, Math.PI, 3*Math.PI/4]) {
      const m = new DashMotion(origin,Math.PI);
      const p = { x:range,y:0,z:0,vx:0,vz:0, viewX:Math.cos(angle), viewZ:Math.sin(angle) };
      let minimum = Infinity, peak=0, bank=0, side=0;
      for(let i=0;i<15*480 && m.phase!=='aim';i++) {
        m.step(1/480,p,()=>true,()=>true,()=>0,0);
        const horizontal = Math.hypot(m.x-p.x,m.z);
        minimum = Math.min(minimum,horizontal);
        peak = Math.max(peak,m.lift);
        if (m.stage==='flyover') side = Math.max(side, Math.abs(m.z));
        bank = Math.max(bank, Math.abs(m.roll));
        if (horizontal < 0.3) assert.ok(m.lift > 3.9, '头顶净空不足');
        assert.ok(!m.attacking, '飞越阶段不能撞人');
      }
      assert.equal(m.phase,'aim', '未绕至前方 '+range+'/'+angle);
      assert.ok(minimum<0.03 && peak>4 && m.visibleTime>=DASH.show-1e-6);
      if (range>=22) assert.ok(peak>5 && side>.35 && bank>.03);
      close(m.x,p.x+p.viewX*DASH.standOff,0.06);
      close(m.z,p.z+p.viewZ*DASH.standOff,0.06);
      const locked=m.yaw;
      for(let i=0; i<(DASH.aim+0.12)*480; i++) m.step(1/480,{...p,z:4},()=>true,()=>true,()=>0,0);
      assert.ok(m.attacking);
      close(m.yaw,locked);
    }
  }
  {
    const m = new DashMotion(origin,0);
    const p = { x:5,y:0,z:0,vx:0,vz:0, viewX:-1,viewZ:0 };
    for(let i=0; i<10*480; i++) {
      m.step(1/480,p,()=>true,()=>false,()=>0,0);
      assert.ok(!m.attacking && !m.warning.locked, '视线遮挡禁止冲击');
    }
    assert.equal(m.phase,'settle');
  }
  {
    // 玩家持续跑动，在正面亮招期间突然转向。必须重新出现并完整亮招，再锁定。
    const m = new DashMotion(origin,0);
    const dt = 1/480;
    const player = { x:22,y:0,z:0,vx:0.5,vz:0.8,viewX:1,viewZ:0 };
    let changed = false, pass = Infinity, visible = 0, peak = 0;
    for (let i=0; i<10*480 && !m.warning.locked; i++) {
      player.x += player.vx*dt;
      player.z += player.vz*dt;
      const {x,z,lift}=m;
      if (!changed && m.visibleTime>0.15) {
        changed = true;
        player.viewX = 0;
        player.viewZ = 1;
      }
      m.step(dt,player,()=>true,()=>true,()=>0,0);
      peak = Math.max(peak,Math.hypot(m.x-x,m.z-z,m.lift-lift)/dt);
      pass = Math.min(pass,Math.hypot(m.x-player.x,m.z-player.z));
      assert.ok(!m.attacking);
      if (changed) {
        if (m.z-player.z > DASH.standOff*Math.cos(DASH.viewAngle)) visible+=dt;
        else { visible=0; close(m.visibleTime,0); }
      }
    }
    assert.equal(m.phase,'aim');
    assert.ok(pass<0.03 && peak<26 && changed && visible>=DASH.show-1e-6);
    close(m.x,player.x);
    close(m.z,player.z+DASH.standOff);
  }
  {
    // 高空失去目标时不能跟随传送，收势期间限制下落速度。
    const m = new DashMotion(origin,0);
    const p = { x:55,y:0,z:0,vx:0,vz:0,viewX:1,viewZ:0 };
    for(let i=0;i<6*480 && m.lift<9;i++) m.step(1/480,p,()=>true,()=>true,()=>0,0);
    assert.ok(m.lift>=9);
    const {x,z} = m;
    for(let i=0;i<4*480;i++) {
      const was=m.lift;
      m.step(1/480,{...p,x:-55},()=>true,()=>true,()=>0,0);
      assert.ok(!m.attacking && Math.abs(was-m.lift)*480<8.001);
      close(m.x,x); close(m.z,z);
    }
    assert.equal(m.phase,'settle');
    close(m.roll,0); close(m.pitch,0); close(m.lift,0);
  }
  const dash = first(input(5));
  assert.ok(dash?.kind === 'dash' && !('to' in dash));
  const i = input(4);
  i.caps.canDash = false;
  assert.equal(first(i)?.kind,'equip');
  const dashMotion = new DashMotion(origin, 0);
  const ticks = (n: number) => {
    for(let i=0; i<n; i++) dashMotion.step(1/480, { x:5,y:0,z:0,vx:0,vz:0,viewX:-1,viewZ:0 }, () => true, () => true, () => 0, 0);
  };
  ticks(959);
  close(dashMotion.x,0);
  close(dashMotion.load,1);
  close(dashMotion.lift,DASH.hover);
  for(let i=0; i<2400 && dashMotion.phase !== 'aim'; i++) ticks(1);
  assert.equal(dashMotion.phase,'aim');
  close(5 - dashMotion.x,DASH.standOff,0.06);
  const cd = new SkillCooldowns();
  for (const [k,d] of [['jump',60], ['dash',30], ['hop',5]] as const) {
    assert.ok(cd.start(k,2));
    assert.ok(!cd.start(k,2+d-0.01));
    assert.ok(cd.ready(k,2+d));
  }
  assert.deepEqual(cd.remaining(3),{ dash:29, jump:59, hop:4 });
}
{
  const wd = new ActionWatchdog();
  const id = {};
  assert.equal(wd.update(4,id,'取物','蹲下'),false);
  assert.equal(wd.update(4,id,'取物','抓握'),false);
  assert.equal(wd.update(0,id,'取物','抓握'),false);
  assert.equal(wd.update(1,id,'取物','蹲下'),true);
  assert.equal(wd.update(1,{},'取物','蹲下'),false);
  const clock = new FrameClock(1/480,32);
  assert.equal(clock.steps(10,1),32);
  assert.equal(clock.steps(0,1),0);
  assert.equal(clock.steps(1,0),0);
  let total = 0;
  for(let i=0; i<120; i++) total += clock.steps(1/60,1);
  assert.equal(total,960);
  const walkSpeed = (factor?: number) => {
    const player = new RoamingPlayer(flat, () => ({minX:0,maxX:20,minZ:0,maxZ:20}), {x:0,z:0,speedFactor:factor});
    assert.ok(player.goTo(1,0));
    player.update(0.1);
    return player.getState().speed;
  };
  close(walkSpeed()*2,walkSpeed(1));
  assert.ok(walkSpeed() > 0);
}
console.log('PASS 冲刺、远跳、技能冷却、卡死重组与时间倍率');

{
  const i = input(35);
  i.target!.vz = 0.5;
  const aim = rangedIntercept(flat, origin, i.target!, 'swordWave')!;
  assert.ok(aim.z > 1 && aim.lead > 2.4);
  close(aim.z,0.5*aim.lead,0.001);
  assert.equal(rangedIntercept(flat, origin, input(100.01).target!, 'bombThrow'),null);
  const wall = terrain(2,7,10);
  assert.equal(rangedIntercept(wall, origin, i.target!, 'swordWave'),null);
  assert.ok(rangedIntercept(wall, origin, i.target!, 'bombThrow'));
  const take = first(input(35,wall),wall);
  assert.ok(take?.kind === 'equip' && take.weapon === 'bomb');
  const nearWall = terrain(1.6,3,4);
  const closeRoute = new ChaseDirector(nearWall);
  assert.equal(closeRoute.update(0,input(14,nearWall)).type,'walk');
  assert.ok(closeRoute.getSnapshot().pending.some(o=>o.action.kind==='hop'));
  const following = input(35,wall,'none',false);
  assert.equal(first(following,wall)?.kind,'walk');
  following.caps.ranged!.walking = following.caps.ranged!.ready = true;
  assert.equal(first(following,wall)?.kind,'walk');
  following.caps.ranged!.walkSteps = cfg.approachSteps;
  const pressure = first(following,wall);
  assert.ok(pressure?.kind === 'equip' && pressure.weapon === 'bomb', '远墙不能无限期压住投弹');
  assert.equal(first(following,nearWall)?.kind,'walk', '即将小跳先走完接近路线');
  // 玩家在另一侧高台，已经开始接近的空手走步不能被重复取弹打断。
  const after = input(14,flat,'none');
  after.caps.ranged!.advanceBeforeEquip = true;
  assert.equal(first(after)?.kind,'walk');
  after.caps.ranged!.advanceBeforeEquip = false;
  assert.equal(first(after)?.kind,'equip');
  const distant = input(35,wall,'knife');
  distant.caps.ranged!.walking = true;
  assert.equal(first(distant,wall)?.kind,'equip','远墙挡住剑气时保留抛射');
  const protectedZone = first(weaponsOnly(cfg.playerRange+0.2, 'knife'));
  assert.ok(protectedZone?.kind === 'attack' && protectedZone.ranged === 'swordWave');
}
{
  const arena = new CombatArena({autoRespawn:true, groundAt: () => 0});
  const player = arena.spawnExternalTarget({x:4,z:0});
  const ball = arena.spawnBall({x:4,z:0});
  player.vx = 0.5;
  arena.resolveArea('swordWave',4,0,1,100);
  assert.ok(player.alive && !ball.alive && player.hp===0);
  assert.equal(arena.events.filter(e=>e.type==='kill').length,1);
  arena.update(0.6);
  assert.ok(player.alive && player.hp===0 && player.vx===0.5 && !ball.alive);
  arena.update(0.6);
  assert.equal(player.hp,100);
  assert.ok(player.alive && player.x===4 && player.vx===0.5 && ball.alive);
}
{
  const arena = new CombatArena({autoRespawn:false, groundAt: () => 0});
  const other = arena.spawnBall({x:1.2,z:0});
  other.frozen = true;
  const p = arena.spawnExternalTarget({x:100,z:0});
  let weapon: CombatWeapon = 'none';
  let bombs = 0, shots = 0;
  const host: CombatHost = {
    getPose: () => origin, getHand: () => ({ x:0.25,y:1,z:0 }),
    getWeapon: () => weapon, canAct: () => true, canFireWalking: () => true,
    consumeBomb: id => {
      assert.equal(weapon,'bomb');
      assert.ok(arena.projectiles.some(b => b.id === id && b.kind === 'bomb'));
      weapon = 'none';
      bombs++;
    },
    isTurning: () => false, turnTo() {}, isApproaching: () => false, startApproach() {}, stopApproach() {},
    onAttackStart() {}, onAttackRelease() { shots++; }, onAttackEnd() {},
  };
  const fight = new CombatDirector(host, arena);
  const advance = (s: number) => { for (let k=0;k<Math.round(s*240);k++) fight.update(1/240); };
  const fire = (kind: 'swordWave' | 'bombThrow') => fight.tryStartAttackOn(p.id,p,0,kind);
  assert.equal(fire('swordWave'),false);
  assert.equal(fire('bombThrow'),false);
  weapon = 'knife';
  assert.equal(fire('bombThrow'),false);
  assert.ok(fire('swordWave'));
  assert.equal(fire('swordWave'),false);
  advance(6);
  assert.equal(p.hp,78);
  assert.equal(weapon,'knife');
  assert.ok(fire('swordWave'));
  advance(6);
  assert.equal(p.hp,56);
  assert.equal(other.hp,100);
  weapon = 'bomb';
  assert.ok(fire('bombThrow'));
  advance(ATTACK_SPECS.bombThrow.windup - 0.02);
  assert.equal(weapon,'bomb');
  advance(0.05);
  assert.equal(weapon,'none');
  assert.equal(bombs,1);
  advance(6.5);
  assert.equal(p.hp,8);
  assert.equal(shots,3);
  assert.ok(!fire('bombThrow'));
  weapon = 'knife';
  p.x = 100.01;
  assert.equal(fire('swordWave'),false);
  p.x = 100;
  assert.ok(fire('swordWave'));
  p.x = 100.1;
  advance(6);
  assert.equal(p.hp,8);
  assert.equal(arena.projectiles.length,0);
  p.x = 5;
  assert.equal(arena.resolveDashContact(p.id, {x:4,y:0,z:0},0.6),null);
  assert.equal(arena.resolveDashContact(p.id, {x:4.5,y:0,z:0},0.6)?.damage,32);
  p.alive=true; p.hp=100; p.x=-14;
  assert.ok(!fire('swordWave'),'剑气仍需面朝玩家');
  weapon='bomb';
  assert.ok(fire('bombThrow'),'背后抛射不应被近战朝向限制');
  advance(0.7);
  assert.equal(bombs,2);
  assert.ok(arena.projectiles.some(a=>a.kind==='bomb' && a.tx===-14));
  advance(2);
  assert.equal(p.hp,52);
}
console.log('PASS 取武器约束、移动预瞄、遮挡、百米伤害、炸弹消耗与冲刺接触');
