/// <reference path="../types/quadprog.d.ts" />
import { World } from '../core/world';
import { ControlModule } from '../core/control';
import { WEB_DEFAULTS } from '../core/webDefaults';
import { baseState, resetBaseTable } from '../core/servo/baseTable';
import type { Stage0State } from '../core/servo/pipelineTypes';
import { supportClean } from '../core/servo/supportClean';
import { standingReady } from '../core/standServo/standingReady';
import { worldAngles } from '../core/singleLegServo/singleLegFootPath';
import { ReassembleRuntime, resetActor } from '../core/reassembleRuntime';
import { SummonRuntime, type SummonKind } from '../core/summonRuntime';
import { applyHandPose, applyArmPose, palmPoint, propAnchor } from '../core/combat/handPoses';
import { ATTACK_SPECS, CombatArena, projectileTime, type BallTarget, type CombatWeapon } from '../core/combat/combatArena';
import { CombatDirector, type CombatHost } from '../core/combat/combatDirector';
import { combatArmPoses, combatTorsoPose } from '../core/combat/combatArmPoses';
import { ChaseDirector } from '../core/chase/chaseDirector';
import { HaimaoPilot, type PilotHost } from '../core/chase/haimaoPilot';
import { cycleWalk, lookupArcSegment } from '../core/walkServo/arcSegmentTable';
import { GroundSupport, canStand, needsJump, pointAt, heading, wrapYaw } from '../core/chase/groundSupport';
import { Flight } from '../core/chase/flight';
import { DashAttack } from '../core/chase/dashAttack';
import { SkillCooldowns } from '../core/chase/skills';
import { keepSwordMoving, preferredRanged } from '../core/chase/ranged';
import { ActionWatchdog } from '../core/chase/actionWatchdog';
import { TerrainWindow } from './terrain';
import { METRES_PER_GAME_UNIT as unit, HAIMAO_RANGE_M, PLAYER_RANGE_M, type CombatSignal, type Frame, type Observation, type Request, type Target } from './contract';
import { readPose } from './pose';
import { hitParts, ImpactSolver, proximityImpactGain } from './impulses';

/**
 * 海猫战斗实例。与实验室共用骨架、伺服、追击队列和招式。
 * 伺服器的历史量属于当前 JS 隔离域，必须在独占 worker 内创建一次。
 * 创建前由宿主完成 Rapier 初始化。没有定时器、DOM 或渲染器。
 */
export function createHaimao(initial: Request) {
  const env = { ...WEB_DEFAULTS, V3_AR_MODE: 'assist' };
  const globals = globalThis as {
    __SQC_RISE_WORLD?: World; __SQC_STAGE0?: Stage0State; __SQC_STAND_V2_ACTIVE?: number;
  };
  // 浏览器 worker 没有 process。命令行探针保留 Node 自己的进程对象。
  const hostEnv = globalThis as {process?: {env:Record<string,string>}};
  if (hostEnv.process) Object.assign(hostEnv.process.env,env);
  else hostEnv.process = {env};
  Object.assign(globals, { __ENV: hostEnv.process.env, __PRED_OFF_RT: true });
  const terrain = new TerrainWindow();
  terrain.patch(initial.near, initial.far);
  const support = new GroundSupport();
  const origin = {x: 0, z: 0};
  support.reset(terrain, origin);
  const floor = (x:number,z:number,referenceY?:number) => referenceY===undefined?terrain.heightAt(x,z):terrain.heightAtFor(x,z,referenceY);
  const createBody = () => {
    resetBaseTable();
    const sim = new World({headless:true});
    const control = new ControlModule(sim, {postureTone: 8});
    control.actions.idleEnabled = false;
    sim.controller = control;
    sim.reset();
    globals.__SQC_RISE_WORLD = sim;
    return { sim, control, context: {sensors: control.sensors, bal: control.warner, body: sim.body, world: sim} };
  };
  let {sim, control, context} = createBody();
  let lastSafe=terrain.nearestSafe(0,0,support.standingY)??terrain.nearestSafe(0,0,support.standingY,12);
  if(!lastSafe)throw Error('No safe Haimao spawn clear of sidewalls');
  if(lastSafe)support.reset(terrain,lastSafe);
  resetActor(sim, control, {targetX:lastSafe?.x??0,targetZ:lastSafe?.z??0, yaw: heading(origin, initial.player.available ? initial.player : initial.ship)});
  const dt = sim.dt;
  const impacts = new ImpactSolver();
  let sendRig = true;
  const pilot = new HaimaoPilot();
  const director = new ChaseDirector(terrain, {
    worldScale: unit, stepHeight: terrain.stepHeight, hopMax: 18 * unit,
     // 5m 高墙停步带 + 身体占地 + 上层落点需要比旧5m小跳更长的安全行程。
     hopApproach: 14 * unit, hopWhileSwinging: 8 * unit,
    // 人物放大三倍后，投射物保留原来的地图速度和爆炸范围。
    projectileScale: 3 * unit, aimLockTime: .24,
    farJumpDist: 50 * unit, farDashDist: 20 * unit, jumpMax: 36 * unit, jumpStandOff: 24 * unit,
    attackRange: HAIMAO_RANGE_M * unit, playerRange: PLAYER_RANGE_M * unit, dashMax: 8 * unit, dashMin: 2.5 * unit,
    // 视觉放大后，原本 1.55m 的挥砍触及达 13.95 地图米。主动靠近到约 6m，避免大半时间原地挥刀。
    meleeWalkDistance: 6 * unit, advanceBeforeEquip: 4, swordFollowSteps: 4,
  });
  const watchdog = new ActionWatchdog();
  const cooldowns = new SkillCooldowns();
  const walkRow = lookupArcSegment(0.25);
  const arena = new CombatArena({groundAt: floor, autoRespawn: false, rangedLimit: director.cfg.attackRange,
    projectileScale: director.cfg.projectileScale});
  // 主游戏拥有血量、死亡与复活。这里仅保留两枚从外部驱动的碰撞目标。
  const player = arena.spawnExternalTarget({ ...origin, hp: Infinity, radius: .48*unit });
  const ship = arena.spawnExternalTarget({ ...origin, hp: Infinity, radius: 3.75*unit });
  player.height=2*unit;
  ship.height=5*unit;
  let observed = initial;
  let target = player;
  const targetName = (id: number): Target => id === player.id ? 'player' : 'ship';
  function observe(b: BallTarget, sample: Observation) {
    b.x = sample.x; b.y = sample.y; b.z = sample.z;
    b.vx = sample.vx; b.vz = sample.vz; b.alive = sample.available;
  }

  let signals: CombatSignal[] = [];
  let summon: SummonRuntime | null = null, jump: Flight | null = null;
  let dash: DashAttack | null = null, recovery: ReassembleRuntime | null = null;
  let held: {kind: SummonKind; hand: 'l' | 'r'} | null = null;
  let attackHand: 'l' | 'r' = 'r';
  let waves = 0, swordSteps = 0, atWaveEnd = 0, afterBomb: number | null = null;
  let waitForStand = true, meleeEnd = -99, fallen = 0, steps = 0;
  const DOWN_SECONDS = 10;
  let downUntil: number | null = null;
  const com = new Float64Array(3);
  function center() {
    sim.body.com(com);
    const frame = summon?.frame;
    const x = com[0]!, y = com[1]!, z = com[2]!;
    if (!frame) return {x, y, z};
    const c = Math.cos(frame.yaw), s = Math.sin(frame.yaw);
    return { x: frame.x + c*x + s*z, y, z: frame.z - s*x + c*z };
  }
  function yaw() {
    return wrapYaw(worldAngles(sim.body.torso().rotation())[1] + (summon?.frame?.yaw ?? 0));
  }
  function readyReason() {
    if (downUntil !== null || jump || summon || recovery || dash) return 'action';
    if (control.walkActive || control.singleLegActive || control.standTurnBusy) return 'lower_busy';
    if (baseState() !== 'stand' || globals.__SQC_STAND_V2_ACTIVE !== 1) return 'stand';
    return null;
  }
  function drop() {
    held = null;
    sim.heldLoad = null;
  }
  function equip(kind: SummonKind) {
    if (summon || recovery || dash || jump || combat.active || sim.controller !== control || center().y < .82) return false;
    drop();
    waves = swordSteps = atWaveEnd = 0;
    afterBomb = null;
    summon = new SummonRuntime(sim, control, {
      kind, hand:'r', inPlace:true, crouchP:.7, descentT:.7, conjureT:.4, grabT:.16, riseT:.95, holdT:.25
    });
    held = {kind, hand: summon.hand};
    summon.start();
    return true;
  }
  function driveUpperBody() {
    if (held && !summon) {
      const {kind, hand} = held;
      for (const side of ['l', 'r'] as const) {
        applyHandPose(control.manual, kind, hand, side, kind === 'knife' || side === hand ? 'hold' : 'guard');
      }
      if (kind === 'bomb') for (const key of ['spine1','spine2','spine3']) control.manual.setAngle(key, 1, 0, 140, 12);
      const [x,y,z] = propAnchor(sim, kind, hand);
      sim.heldLoad = {kind, hand, mass: kind === 'knife' ? 1.2 : 6, x,y,z};
    }
    const a = combat.active;
    if (!a) return;
    sim.combatArmsActive = true;
    const angle = a.kind === 'bombThrow' ? wrapYaw(heading(a.origin, a.aim) - a.origin.yaw) : 0;
    const arms = combatArmPoses(a.kind, a.t, a.spec, attackHand, angle);
    applyArmPose(control.manual, 'l', arms.l);
    applyArmPose(control.manual, 'r', arms.r);
    control.setCombatTorsoTwist(control.walkActive ? 0 : combatTorsoPose(a.kind, a.t, a.spec, angle).twist);
  }
  const attacks: CombatHost = {
    getPose: () => ({...center(), yaw: yaw()}),
    getHand(kind) {
      const [x,y,z] = kind === 'none' || !held ? palmPoint(sim,'r') : propAnchor(sim, kind, held.hand);
      return {x, y: y + support.y, z};
    },
    getWeapon: (): CombatWeapon => summon ? 'none' : held?.kind ?? 'none',
    consumeBomb: drop,
    trackWindup(a) {
      // 换人只刷新待执行队列。已经起手的攻击保留原目标与最后瞄点，失去目标时自然挥空。
      if (!target.alive || a.targetId !== target.id || (a.kind !== 'swordWave' && a.kind !== 'bombThrow')) return;
      const left = a.spec.windup - a.t;
      if (left < director.cfg.aimLockTime) return;
      const p=center(),dist=Math.hypot(p.x-target.x,p.z-target.z);
      const lead=Math.max(0,left)+projectileTime(a.kind,dist,director.cfg.projectileScale);
      const x=target.x+target.vx*lead-p.x,z=target.z+target.vz*lead-p.z;
      const scale=Math.min(1,director.cfg.attackRange/Math.max(1e-6,Math.hypot(x,z)));
      // 玩家从身边绕到背后时，剑气不能从手上反向射出。
      if (a.kind === 'swordWave' && Math.abs(wrapYaw(Math.atan2(-z,x) - yaw())) > Math.PI / 2) return;
      a.aim={x:p.x+x*scale,z:p.z+z*scale};
      a.origin={...p,yaw:yaw()};
      a.predictedT=lead;
    },
    canAct: () => !readyReason(),
    canFireWalking: () => control.walkActive && !control.standTurnBusy && !summon && !dash && !recovery && !jump,
    isTurning: () => control.walkActive || control.standTurnBusy,
    // 移动与转向权只交给追击队列。
    isApproaching: () => false, startApproach() {}, stopApproach() {}, turnTo() {},
    onAttackStart() { attackHand = held?.hand ?? 'r'; },
    onAttackRelease(kind, _spec, _aim, at) {
      if (kind === 'swordWave') waves++;
      signals.push({type:'release', kind, at});
    },
    onAttackEnd(kind) {
      if (kind === 'swordWave') atWaveEnd = swordSteps;
      else if (kind === 'bombThrow') afterBomb = 0;
      else meleeEnd = sim.clock;
      sim.combatArmsActive = false;
      control.setCombatTorsoTwist(0);
      if (!held) control.manual.clear();
    },
    onCombatEvent(e) {
      if (e.type === 'hit') {
        const {targetId, kind, damage, x, z} = e.hit;
        const y = targetId === player.id ? player.y : ship.y;
        signals.push({type:'hit', target:targetName(targetId), kind, damage, at:{x,y,z}});
      } else if (e.type === 'explode') {
        signals.push({type:'explode', kind:e.kind, radius:e.radius, at:{x:e.x,z:e.z,y:e.y??terrain.heightAtFor(e.x,e.z,target.y)}});
      }
    }
  };
  const combat = new CombatDirector(attacks, arena);

  const host: PilotHost = {
    input() {
      const p = center(), weapon = attacks.getWeapon(), cfg = director.cfg;
      const d = Math.hypot(p.x - target.x, p.z - target.z);
      const swinging = combat.active?.kind === 'swordWave';
      const follow = keepSwordMoving(weapon, waves, swinging, swordSteps - atWaveEnd, d, cfg);
      const spec = weapon === 'knife' ? ATTACK_SPECS.swordSlash : ATTACK_SPECS.punch;
      const ready = !combat.active && combat.cooldown <= 0;
      const {x,z,vx,vz} = target;
      // 快速绕身时，转弯追不上玩家就用可侧投的炸弹，避免无限走圈。
      const circling = control.walkActive && control.walkStepsDone >= cfg.advanceBeforeEquip &&
        ready && !swinging && (!waves || swordSteps - atWaveEnd >= cfg.swordFollowSteps) &&
        Math.abs(wrapYaw(heading(p,target) - yaw())) > cfg.faceTol;
      return {
        target:{x,z,vx,vz,groundY:terrain.heightAtFor(x,z,target.y),aimHeight:target.height!*.52,speed:Math.hypot(vx,vz),alive:target.alive},
        caps:{
          canAttack:target.alive, canJump:!follow && cooldowns.ready('jump',sim.clock),
          canHop:cooldowns.ready('hop',sim.clock), canDash:!follow && cooldowns.ready('dash',sim.clock),
          canTurn:true, weaponReach:weapon === 'bomb' ? 0 : spec.maxRange,
          ranged:{
            preferred:circling ? 'bombThrow' : follow ? 'swordWave' : preferredRanged(weapon,waves,swordSteps,d,cfg),
            ready,weapon,walking:control.walkActive,walkSteps:control.walkActive ? control.walkStepsDone : 0,
            followingWave:follow && (swinging || waves > 0),
            advanceBeforeEquip:d <= cfg.playerRange &&
              ((weapon === 'none' && (steps < cfg.advanceBeforeEquip || afterBomb !== null && afterBomb < cfg.advanceBeforeEquip))
              || (weapon === 'knife' && !waves && swordSteps < cfg.advanceBeforeEquip))
          },
          attackDuration:spec.duration, attackLead:spec.windup
        },
        robot:{x:p.x, z:p.z, y:support.standingY, yaw:yaw(), canStartAttack:ready,
          notReadyReason:recovery ? 'reassemble' : p.y < .46 ? 'fallen' : null}
      };
    },
    readyReason,
    busy:() => control.walkActive || control.singleLegActive || control.standTurnBusy ||
      !!dash || !!jump || !!recovery || !!summon || !!combat.active,
    startWalk(firstYaw, handoff) {
      if (!walkRow) return false;
      let stepYaw = firstYaw;
      const turn = cycleWalk({
        count:null, preload:sim.clock - meleeEnd < walkRow.prepTime, readYaw:() => stepYaw,
        onHandoff() {
          steps++;
          if (held?.kind === 'knife') swordSteps++;
          else if (afterBomb !== null) afterBomb++;
          const next = handoff();
          if (next === null) return false;
          stepYaw = next;
          return true;
        }
      },walkRow);
      const stance = held?.kind === 'knife' ? held.hand : afterBomb === 0 ? attackHand : firstYaw < 0 ? 'l' : 'r';
      return control.startWalk(stance,true,{app:true,stage2:true,targetSpeed:walkRow.targetSpeed,turn});
    },
    stopWalk:() => control.stopWalk(),
    startJump(action) {
      if (jump || dash || !cooldowns.start(action.kind,sim.clock)) return false;
      if (action.kind !== 'hop' || held?.kind !== 'knife') drop();
      jump = new Flight(sim,control,action,support);
      return true;
    },
    startDash() {
      if (dash || jump || !cooldowns.start('dash',sim.clock)) return false;
      drop();
      // 起手及飞越期由技能读取实时目标。最后冲击方向一经预警仍不再改变。
      const victim = target;
      dash = new DashAttack(sim,control,{
        player:() => {
          if (!victim.alive || target !== victim) return null;
          const {x,y,z,vx,vz} = target;
          const face = target === player ? observed.player : {viewX:1,viewZ:0};
          return {x,y,z,vx,vz,viewX:face.viewX,viewZ:face.viewZ};
        },
        floor:p => terrain.bodyFloor(p.x,p.z,support.standingY), baseY:() => support.y,
        canSee:(boss,t) => terrain.lineOfSight({...t,y:target.y + 1.57*unit},{...boss,y:support.y + .85},.04).visible,
        clear:(p,q) => !needsJump(terrain,pointAt(terrain,p.x,p.z),pointAt(terrain,q.x,q.z)),
        travel:(p,attacking) => {
          const tile = pointAt(terrain,p.x,p.z);
          if (tile.y !== support.standingY && canStand(terrain,tile)
            && (!attacking || Math.abs(tile.y - support.standingY) <= terrain.stepHeight + 1e-6)) {
            support.changeLevel(tile.y,.16);
          }
          return attacking && target === victim && !!arena.resolveDashContact(victim.id, {x:p.x,y:support.y,z:p.z},terrain.stepHeight);
        }
      },true);
      dash.start();
      return true;
    },
    startEquip:a => equip(a.weapon),
    startAttack:a => combat.tryStartAttackOn(target.id, a.to, a.lead, a.ranged)
  };

  // Retain the live ragdoll and all collision parts throughout the damage window.
  function enterDown() {
    summon?.dispose(); dash?.dispose(); jump?.dispose();
    summon = dash = jump = null;
    combat.reset();
    drop();
    director.reset(); pilot.reset(); watchdog.reset();
    sim.controller = null;
    sim.driveEnabled = false;
    waitForStand = true;
    downUntil = sim.clock + DOWN_SECONDS;
  }

  function reassemble(cause:'stuck'|'fall'|'impact') {
    const p=center(), at=terrain.nearestSafe(p.x,p.z,support.standingY)
      ??(lastSafe&&terrain.groundedClear(lastSafe.x,lastSafe.z,lastSafe.y)?lastSafe:null)
      ??terrain.nearestSafe(p.x,p.z,support.standingY,12), initialYaw = yaw();
    if(!at)throw Error('No safe Haimao recovery clear of sidewalls');
    lastSafe=at;
    signals.push({type:'reassemble',cause,at});
    summon?.dispose(); dash?.dispose(); jump?.dispose(); recovery?.dispose();
    summon = dash = jump = recovery = null;
    drop();
    impacts.clear();
    combat.reset();
    director.reset();
    pilot.reset();
    watchdog.reset();
    swordSteps = waves = atWaveEnd = fallen = 0;
    downUntil = null;
    afterBomb = null;
    attackHand = 'r';
    meleeEnd = -99;
    waitForStand = true;
    const old = sim;
    ({sim,control,context} = createBody());
    sim.clock = old.clock;
    sim.steps = old.steps;
    old.world.free();
    support.reset(terrain,at);
    recovery = new ReassembleRuntime(sim,control,{
      targetX:at.x,targetZ:at.z,yaw:initialYaw,face:() => target,cause
    });
    recovery.start();
  }

  function stalled(advanced: boolean) {
    const check = (owner: object | string | null, stage = '') => watchdog.update(dt, owner, '', stage);
    if (!advanced) return check('clock');
    if (recovery) return check(recovery,recovery.phase);
    if (dash) {
      const m = dash.motion;
      return check(dash,m.phase === 'approach' ? 'approach/'+Math.floor(m.time) : m.phase);
    }
    if (jump) return check(jump,jump.phase);
    if (combat.active) return check(combat.active,combat.active.released ? 'release' : 'windup');
    if (summon) return check(summon,summon.phase);
    // 起步失败会创建新的行走命令并重走准备阶段。只有真正交接一步才重置这五秒。
    // 正常挥剑、投弹、起跳和重组由上面的招式进度负责。
    const mode = pilot.getState().mode;
    const pursuing = waitForStand || control.walkActive || mode === 'walk' ||
      mode === 'wait_ready' || mode === 'wait_stop' ||
      (mode === 'idle' && target.alive && combat.cooldown <= 0);
    return check(pursuing ? 'pursue/' + steps : null);
  }
  function constrainDown() {
    const p=center();
    if(terrain.groundedClear(p.x,p.z,support.standingY))return;
    const at=terrain.nearestSafe(p.x,p.z,support.standingY)
      ??(lastSafe&&terrain.groundedClear(lastSafe.x,lastSafe.z,lastSafe.y)?lastSafe:null)
      ??terrain.nearestSafe(p.x,p.z,support.standingY,12);
    if(!at)throw Error('No safe Haimao ragdoll position clear of sidewalls');
    const dx=at.x-p.x,dz=at.z-p.z;
    for(const rb of sim.body.allBodies){
      const q=rb.translation(),v=rb.linvel();
      rb.setTranslation({x:q.x+dx,y:q.y,z:q.z+dz},true);
      rb.setLinvel({x:0,y:v.y,z:0},true);
    }
    support.reset(terrain,at);lastSafe=at;
  }
  function tick() {
    const before = sim.clock;
    impacts.step(sim,summon?.frame?.yaw??0);
    if (downUntil !== null) {
      // Physics and already released projectiles continue. No AI, attacks or watchdog recovery.
      sim.advance(1);
      constrainDown();
      combat.update(dt);
      support.advance(dt);
      if (sim.clock + 1e-8 >= downUntil) reassemble('fall');
      return;
    }
    driveUpperBody();
    if (summon) {
      summon.step();
      if (summon.finished) { summon.dispose(); summon = null; }
    } else if (recovery) {
      recovery.step();
      if (recovery.finished) { recovery.dispose(); recovery = null; }
    } else if (dash) {
      dash.step();
      if (dash.finished) {
        const end = dash.end;
        dash.dispose(); dash = null;
        if (end === 'impact') reassemble('impact');
      }
    } else if (jump) {
      jump.step();
      if (jump.finished) { jump.dispose(); jump = null; }
    } else {
      if (sim.controller && globals.__SQC_STAND_V2_ACTIVE !== 1) {
        supportClean(context,'r'); supportClean(context,'l');
      }
      sim.advance(1);
    }
    if (sim.clock <= before) { if (stalled(false)) reassemble('stuck'); return; }
    if (!recovery && !sim.controlledFlight) {
      const p=center();
      // Actual gait/impact drift is authoritative. Replan from a safe standing point rather
      // than relying solely on the predicted footstep or falling through the terrain proxy.
      if(!terrain.groundedClear(p.x,p.z,support.standingY)){
        reassemble('stuck');return;
      }
      lastSafe={x:p.x,z:p.z,y:support.standingY};
      sim.body.com(com);
      // 身体已落到接近地面时，立即终止还在执行的上身招式。保留实际跌倒/重组，
      // 已发射的投射物继续由 arena 推进，不强行改任何骨骼姿态或血量。
      if (combat.active && com[1]! < .46) combat.reset();
      const v = sim.body.torso().linvel();
      const down = sim.controller === null ? com[1]! < .46 && Math.hypot(v.x,v.y,v.z) < 2.2
        : com[1]! < .38 && Math.hypot(v.x,v.y,v.z) < 1.5;
      fallen = down ? fallen + dt : 0;
      if (fallen >= .15) { enterDown(); return; }
    } else fallen = 0;
    // A newly opened wall or unsafe low flight is checked before publishing the pose.
    if(!recovery&&sim.controlledFlight&&(jump?.phase==='air'||dash?.motion.phase==='approach'||dash?.motion.phase==='strike')){
      const p=center(),bottom=support.y+Math.max(0,p.y-.94);
      if(!terrain.bodyVolumeClear(p.x,p.z,bottom,bottom+1.8)){reassemble('stuck');return;}
    }
    if (fallen === 0 && stalled(true)) reassemble('stuck');
    terrain.setReference(support.standingY);
    support.advance(dt);
    const feet = globals.__SQC_STAGE0?.feet;
    if (feet && !jump && !recovery && !dash && !summon) support.follow(terrain,center(),feet);
    terrain.setReference(support.standingY);
    combat.update(dt);
    if (waitForStand && !readyReason() && standingReady(sim,control)) waitForStand = false;
    if (!waitForStand) pilot.update(dt,director,host);
  }

  function warning(): Frame['warning'] {
    const from = {...center(), y:support.y + .08};
    if (dash?.motion.warning.locked) {
      const m = dash.motion;
      const w=m.warning;
      return {kind:'dash',from,to:{...from,x:m.x+w.distance*Math.cos(m.yaw),z:m.z-w.distance*Math.sin(m.yaw)},
        progress:w.progress,locked:w.locked,radius:ATTACK_SPECS.dashImpact.areaRadius};
    }
    if (jump && jump.phase !== 'settle' && jump.phase !== 'land') {
      return {kind:'jump',from,to:jump.action.to,locked:true,
        progress:Math.min(1,jump.elapsed/(jump.timing.windup+jump.timing.air))};
    }
    const a = combat.active;
    if (a && a.targetId === target.id && !a.released && (a.kind === 'swordWave' || a.kind === 'bombThrow')) {
      const to = pointAt(terrain,a.aim.x,a.aim.z);
      to.y=terrain.heightAtFor(to.x,to.z,target.y);
      if(a.kind==='swordWave')to.y=Math.max(to.y,target.y)+target.height!*.52;
      else to.y+=.16*director.cfg.projectileScale;
      return {kind:a.kind,from:attacks.getHand(a.kind === 'swordWave' ? 'knife' : 'bomb'),to,
        progress:a.t/a.spec.windup,locked:a.spec.windup-a.t<director.cfg.aimLockTime,
        radius:(a.spec.bombRadius??a.spec.areaRadius)*director.cfg.projectileScale};
    }
    return null;
  }
  let remainder = 0;
  return {
    advance(req: Request): Frame {
      observed = req;
      const rig = sendRig ? hitParts(sim) : undefined;
      sendRig = false;
      if (!recovery && req.impulses) {
        // 真正的承重由足底传感器判定；静止站立不走单支撑增益。
        const [left,right]=control.sensors.feet;
        const load=left!.fz+right!.fz;
        const walking=control.walkActive||control.singleLegActive;
        const stance=walking&&load>80
          ? left!.fz/load>.82?'l':right!.fz/load>.82?'r':'both'
          : 'both';
        const p=center();
        const distance=req.player.available?Math.hypot(req.player.x-p.x,req.player.y-support.y,req.player.z-p.z)/unit:Infinity;
        impacts.add(sim,req.impulses,downUntil!==null?'none':stance,proximityImpactGain(distance));
      }
      terrain.patch(req.near,req.far);
      observe(player,req.player); observe(ship,req.ship);
      // 排他锁定。玩家存活时，船即使更近或挡在中间也不是合法攻击目标。
      ship.alive=ship.alive&&!player.alive;
      const current=player.alive?player:ship;
      if(target!==current) {
        target=current;
        director.changeTarget();
      }
      if (Number.isFinite(req.dt) && req.dt > 0) remainder += req.dt;
      const count = Math.floor((remainder + 1e-10) / dt);
      remainder -= count*dt;
      for (let i = 0; i < count; i++) tick();
      const events = signals;
      signals = [];
      return {
        rig,time:sim.clock,steps,target:targetName(target.id),
        stage:(downUntil!==null?'down':null)??recovery?.phase??dash?.motion.phase??jump?.phase??summon?.kind??
          (combat.active?(combat.active.released?'recover':'windup'):
           control.walkActive?'walk':waitForStand?'stand':combat.cooldown>0?'cooldown':pilot.getState().mode),
        motion:(downUntil!==null?'down':null) ?? recovery?.phase ?? dash?.motion.phase ?? jump?.action.kind ?? (summon ? 'equip' : pilot.getState().mode),
        attack:combat.active?.kind ?? null,
        pose:readPose(sim,center(),yaw(),support.y,held,summon,dash,recovery),
        warning:warning(),
        projectiles:arena.projectiles.map(p => ({
          id:p.id,kind:p.kind,x:p.x,y:p.y,z:p.z,vx:(p.tx-p.sx)/p.duration,vz:(p.tz-p.sz)/p.duration,
          vy:(p.ty-p.sy+4*p.arcHeight*(1-2*p.t/p.duration))/p.duration,
          to:{x:p.tx,y:p.ty,z:p.tz},radius:p.areaRadius,progress:p.t/p.duration,spin:p.spin,
          target:p.target?targetName(p.target.id):targetName(target.id)
        })),
        signals:events
      };
    },
    dispose() {
      summon?.dispose(); dash?.dispose(); jump?.dispose(); recovery?.dispose();
      sim.world.free();
      delete globals.__SQC_RISE_WORLD;
    }
  };
}
