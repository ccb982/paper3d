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
import { ATTACK_SPECS, CombatArena, type BallTarget, type CombatWeapon } from '../core/combat/combatArena';
import { CombatDirector, type CombatHost } from '../core/combat/combatDirector';
import { combatArmPoses, combatTorsoPose } from '../core/combat/combatArmPoses';
import { ChaseDirector } from '../core/chase/chaseDirector';
import { HaimaoPilot, type PilotHost } from '../core/chase/haimaoPilot';
import { cycleWalk, lookupArcSegment } from '../core/walkServo/arcSegmentTable';
import { GroundSupport, canStand, needsJump, pointAt, recoveryPoint, heading, wrapYaw } from '../core/chase/groundSupport';
import { Flight } from '../core/chase/flight';
import { DashAttack } from '../core/chase/dashAttack';
import { SkillCooldowns } from '../core/chase/skills';
import { keepSwordMoving, preferredRanged } from '../core/chase/ranged';
import { ActionWatchdog } from '../core/chase/actionWatchdog';
import { TerrainWindow } from './terrain';
import { METRES_PER_GAME_UNIT as unit, HAIMAO_RANGE_M, PLAYER_RANGE_M, type CombatSignal, type Frame, type Observation, type Request, type Target } from './contract';
import { readPose } from './pose';
import { hitParts, ImpactSolver } from './impulses';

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
  const floor = (x: number, z: number) => terrain.heightAt(x, z);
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
  resetActor(sim, control, {targetX: 0, targetZ: 0, yaw: heading(origin, initial.player)});
  const dt = sim.dt;
  const impacts = new ImpactSolver();
  let sendRig = true;
  const pilot = new HaimaoPilot();
  const director = new ChaseDirector(terrain, {
    worldScale: unit, stepHeight: terrain.stepHeight, hopMax: 5 * unit,
    farJumpDist: 50 * unit, farDashDist: 20 * unit, jumpMax: 36 * unit, jumpStandOff: 24 * unit,
    attackRange: HAIMAO_RANGE_M * unit, playerRange: PLAYER_RANGE_M * unit, dashMax: 8 * unit, dashMin: 2.5 * unit,
  });
  const watchdog = new ActionWatchdog();
  const cooldowns = new SkillCooldowns();
  const walkRow = lookupArcSegment(0.25);
  const arena = new CombatArena({groundAt: floor, autoRespawn: false, rangedLimit: director.cfg.attackRange});
  // 主游戏拥有血量、死亡与复活。这里仅保留两枚从外部驱动的碰撞目标。
  const player = arena.spawnExternalTarget({ ...origin, hp: Infinity, radius: 0.16 });
  const ship = arena.spawnExternalTarget({ ...origin, hp: Infinity, radius: 1.25 });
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
    if (jump || summon || recovery || dash) return 'action';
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
        signals.push({type:'explode', kind:e.kind, at:pointAt(terrain, e.x, e.z)});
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
      return {
        target:{x,z,vx,vz,groundY:floor(x,z),speed:Math.hypot(vx,vz),alive:target.alive},
        caps:{
          canAttack:target.alive, canJump:!follow && cooldowns.ready('jump',sim.clock),
          canHop:cooldowns.ready('hop',sim.clock), canDash:!follow && cooldowns.ready('dash',sim.clock),
          canTurn:true, weaponReach:weapon === 'bomb' ? 0 : spec.maxRange,
          ranged:{
            preferred:follow ? 'swordWave' : preferredRanged(weapon,waves,swordSteps,d,cfg),
            ready,weapon,walking:control.walkActive,walkSteps:control.walkActive ? control.walkStepsDone : 0,
            followingWave:follow && (swinging || waves > 0),
            advanceBeforeEquip:d <= cfg.playerRange &&
              ((weapon === 'none' && afterBomb !== null && afterBomb < cfg.advanceBeforeEquip)
              || (weapon === 'knife' && !waves && swordSteps < cfg.advanceBeforeEquip))
          },
          attackDuration:spec.duration, attackLead:spec.windup
        },
        robot:{x:p.x, z:p.z, y:support.standingY, yaw:yaw(), canStartAttack:ready,
          notReadyReason:recovery ? 'reassemble' : p.y < .38 ? 'fallen' : null}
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
      // 冲刺锁定发起时的目标身份，航线和最后的瞄准由技能内部实时采样。
      const victim = target;
      dash = new DashAttack(sim,control,{
        player:() => {
          if (!victim.alive) return null;
          const {x,y,z,vx,vz} = victim;
          const face = victim === player ? observed.player : {viewX:1,viewZ:0};
          return {x,y,z,vx,vz,viewX:face.viewX,viewZ:face.viewZ};
        },
        floor:p => floor(p.x,p.z), baseY:() => support.y,
        canSee:(boss,t) => terrain.lineOfSight({...t,y:victim.y + 1.57*unit},{...boss,y:support.y + .85},.04).visible,
        clear:(p,q) => !needsJump(terrain,pointAt(terrain,p.x,p.z),pointAt(terrain,q.x,q.z)),
        travel:(p,attacking) => {
          const tile = pointAt(terrain,p.x,p.z);
          if (tile.y !== support.standingY && canStand(terrain,tile)
            && (!attacking || Math.abs(tile.y - support.standingY) <= terrain.stepHeight + 1e-6)) {
            support.changeLevel(tile.y,.16);
          }
          return attacking && !!arena.resolveDashContact(victim.id, {x:p.x,y:support.y,z:p.z},terrain.stepHeight);
        }
      });
      dash.start();
      return true;
    },
    startEquip:a => equip(a.weapon),
    startAttack:a => combat.tryStartAttackOn(target.id, a.to, a.lead, a.ranged)
  };

  function reassemble(cause:'stuck'|'fall'|'impact') {
    const at = recoveryPoint(terrain,center(),support.standingY), initialYaw = yaw();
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
      return check(dash,m.phase === 'approach' ? String(Math.floor(m.travelled / 5)) : m.phase);
    }
    if (jump) return check(jump,jump.phase);
    if (control.walkActive) return check('walk/' + control.walkId + '/' + control.walkStepsDone,control.walkPhase ?? 'start');
    if (combat.active) return check(combat.active,combat.active.released ? 'release' : 'windup');
    if (summon) return check(summon,summon.phase);
    const mode = pilot.getState().mode;
    return check(waitForStand || mode === 'wait_ready' || mode === 'wait_stop' ? 'ready' : null);
  }
  function tick() {
    const before = sim.clock;
    impacts.step(sim,summon?.frame?.yaw??0);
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
    if (stalled(sim.clock > before)) reassemble('stuck');
    if (sim.clock <= before) return;
    if (!recovery && !sim.controlledFlight) {
      sim.body.com(com);
      const v = sim.body.torso().linvel();
      const down = sim.controller === null ? com[1]! < .46 && Math.hypot(v.x,v.y,v.z) < 2.2
        : com[1]! < .38 && Math.hypot(v.x,v.y,v.z) < 1.5;
      fallen = down ? fallen + dt : 0;
      if (fallen >= 1.8) reassemble('fall');
    } else fallen = 0;
    support.advance(dt);
    const feet = globals.__SQC_STAGE0?.feet;
    if (feet && !jump && !recovery && !dash && !summon) support.follow(terrain,center(),feet);
    combat.update(dt);
    if (waitForStand && !readyReason() && standingReady(sim,control)) waitForStand = false;
    if (!waitForStand) pilot.update(dt,director,host);
  }

  function warning(): Frame['warning'] {
    const from = {...center(), y:support.y + .08};
    if (dash?.motion.warning.locked) {
      const m = dash.motion;
      return {kind:'dash',from,to:{...from,x:m.x + m.warning.distance*Math.cos(m.yaw),z:m.z - m.warning.distance*Math.sin(m.yaw)}};
    }
    if (jump && jump.phase !== 'settle') return {kind:'jump',from,to:jump.action.to};
    const a = combat.active;
    if (a && !a.released && (a.kind === 'swordWave' || a.kind === 'bombThrow')) {
      const to = pointAt(terrain,a.aim.x,a.aim.z);
      to.y += a.kind === 'swordWave' ? .95 : .06;
      return {kind:a.kind,from:attacks.getHand(a.kind === 'swordWave' ? 'knife' : 'bomb'),to};
    }
    return null;
  }
  let remainder = 0;
  return {
    advance(req: Request): Frame {
      observed = req;
      const rig = sendRig ? hitParts(sim) : undefined;
      sendRig = false;
      if (!recovery && req.impulses) impacts.add(sim,req.impulses);
      terrain.patch(req.near,req.far);
      observe(player,req.player); observe(ship,req.ship);
      target = player.alive ? player : ship;
      if (Number.isFinite(req.dt) && req.dt > 0) remainder += req.dt;
      const count = Math.floor((remainder + 1e-10) / dt);
      remainder -= count*dt;
      for (let i = 0; i < count; i++) tick();
      const events = signals;
      signals = [];
      return {
        rig,time:sim.clock,steps,target:targetName(target.id),
        motion:recovery?.phase ?? dash?.motion.phase ?? jump?.action.kind ?? (summon ? 'equip' : pilot.getState().mode),
        attack:combat.active?.kind ?? null,
        pose:readPose(sim,center(),yaw(),support.y,held,summon,dash,recovery),
        warning:warning(),
        projectiles:arena.projectiles.map(p => ({
          id:p.id,kind:p.kind,x:p.x,y:p.y,z:p.z,vx:(p.tx-p.sx)/p.duration,vz:(p.tz-p.sz)/p.duration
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
