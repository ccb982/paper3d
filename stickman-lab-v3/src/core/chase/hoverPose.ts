import RAPIER from '@dimforge/rapier3d';
import type { World } from '../world';
import { qAxisAngle, qConj, qEulerXYZ, qMul, qRel, qRotateVec, type Quat, type Vec3 } from '../quat';
import { restQuatOf } from '../skeleton';
import type { ControlModule } from '../control';
import { relocateStandHome } from '../standServo/standRighting';
import { resetJumpHome, resetSquatStanceIntent } from '../squatStance';

interface PoseFrame {
  x: number; z: number; yaw: number; elapsed: number;
  lift: number; load: number; thrust: number;
  swing?: number;
  roll?: number;
  pitch?: number;
}

const zero = { x: 0, y: 0, z: 0 };
const pitch = (a: number) => qAxisAngle(0, 0, 1, a);
const rotateY = (a: number) => qAxisAngle(0, 1, 0, a);
const tmp = new Float64Array(3);
const rotate = (q: Quat, p: Vec3) => {
  qRotateVec(q, p.x, p.y, p.z, tmp);
  return { x: tmp[0]!, y: tmp[1]!, z: tmp[2]! };
};

function mix(a: Quat, b: Quat, u: number): Quat {
  const t = a.x*b.x + a.y*b.y + a.z*b.z + a.w*b.w < 0 ? -u : u;
  const x = a.x*(1-u) + b.x*t, y = a.y*(1-u) + b.y*t;
  const z = a.z*(1-u) + b.z*t, w = a.w*(1-u) + b.w*t;
  const n = Math.hypot(x, y, z, w);
  return { x: x/n, y: y/n, z: z/n, w: w/n };
}

type Transform = { p: Vec3; q: Quat };

function relax({p,v}:{p:Vec3;v:Vec3}, dt:number, frequency:number, limit:number) {
  for(const k of ['x','y','z'] as const) {
    v[k]-=(frequency*frequency*p[k]+1.5*frequency*v[k])*dt;
    p[k]=Math.max(-limit,Math.min(limit,p[k]+dt*v[k]));
  }
}

/** 悬浮技的骨架。离地时由招式接管真实刚体，按关节锚点做正向运动学。
 * 足底净空和身体屈伸分开算，压低髋部不会把脚插进地面。结束时交回动力学。
 */
export class HoverPose {
  private readonly parts: Array<{ key: string; base: Quat; entry: Quat; mass: number; center: Vec3 }>;
  private readonly links: Array<{ parent: number; child: number; a: Vec3; b: Vec3; mids: number[] }> = [];
  private readonly pose: Transform[];
  private readonly types: RAPIER.RigidBodyType[];
  private readonly controller: World['controller'];
  private readonly driveEnabled: boolean;
  private readonly foot: number;
  private released = false;
  private recoil?: {p:Vec3;v:Vec3};
  private readonly angular = new Map<number,{p:Vec3;v:Vec3}>();

  constructor(private readonly world: World, private readonly control: ControlModule, yaw: number) {
    const { body, sk } = world;
    control.actions.abort();
    control.stopStandTurn();
    control.manual.clear();
    control.actions.idleEnabled = false;
    resetSquatStanceIntent(world);
    resetJumpHome(world);
    const inv = qConj(rotateY(yaw));
    this.controller = world.controller;
    this.driveEnabled = world.driveEnabled;
    this.parts = sk.bodies.map((def, i) => {
      const [x, y, z, w] = restQuatOf(def.restTiltRad, def.restYawRad);
      const rb = body.bodies[i]!;
      return { key: def.key, base: { x, y, z, w }, entry: qMul(inv, rb.rotation()), mass: rb.mass(), center: rb.localCom() };
    });
    this.foot = body.indexByKey.get('foot_l')!;
    this.pose = body.allBodies.map(rb => ({ p: rb.translation(), q: rb.rotation() }));
    // 骨架定义不保证父关节在前，提前排好从骨盆往四肢的顺序。
    const collect = (parent: number) => {
      sk.joints.forEach((j, i) => {
        if (body.jointBodies[i*2] !== parent) return;
        const child = body.jointBodies[i*2+1]!;
        const mids = body.dofs.filter(d => d.joint === i && d.b2 >= this.parts.length).map(d => d.b2);
        const [ax, ay, az] = j.parentLocal, [bx, by, bz] = j.childLocal;
        this.links.push({ parent, child, a: { x: ax, y: ay, z: az }, b: { x: bx, y: by, z: bz }, mids });
        collect(child);
      });
    };
    collect(body.indexByKey.get('torso')!);
    this.types = body.allBodies.map(rb => rb.bodyType());
    world.controlledFlight = true;
    world.hoverImpulse = (i,at,j) => {
      // 航线由技能控制，有限刚度的悬浮推力吸收净冲量，关节吸收偏心力矩。
      const {v} = this.recoil ??= {p:{...zero},v:{...zero}};
      v.x+=j.x/sk.massTotal; v.y+=j.y/sk.massTotal; v.z+=j.z/sk.massTotal;
      const rb=body.bodies[i]!, local=rotate(qConj(rb.rotation()),j);
      const joint=this.links.find(link=>link.child===i)?.b??this.parts[i]!.center;
      const dx=at.x-joint.x,dy=at.y-joint.y,dz=at.z-joint.z;
      const moment=Math.max(.025,this.parts[i]!.mass*(dx*dx+dy*dy+dz*dz+.01));
      let kick=this.angular.get(i);
      if (!kick) this.angular.set(i,kick={p:{...zero},v:{...zero}});
      kick.v.x+=(dy*local.z-dz*local.y)/moment;
      kick.v.y+=(dz*local.x-dx*local.z)/moment;
      kick.v.z+=(dx*local.y-dy*local.x)/moment;
    };
    world.controller = null;
    world.driveEnabled = false;
    for (const rb of body.allBodies) rb.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
  }

  step(m: PoseFrame): void {
    const { body, sk } = this.world;
    const s = m.load, thrust = m.thrust;
    // 以竖直方向为基准。髋后坐到膝下，大腿上翘 16°，小腿前倾 27°，靴底放平。
    const pelvis = -0.335 * s;
    const thigh = 1.85 * s;
    const shin = -0.47 * s;
    const upper = -0.052 - 0.665 * s - 0.105 * thrust;
    // 双肘向两侧打开，转动前臂，双手像握住横把，掌心 +X 朝下，指根 -Y 朝前下方。
    const grip = Math.min(1, s * 1.28);
    const entry = Math.min(1, m.elapsed / 0.18);
    // 持剑小跳沿用起手时的双手握姿。两侧绕同一肩轴抬起，避免空手摆臂把剑柄拉开。
    const guard = this.world.heldLoad?.kind === 'knife' ? pitch(0.18 * s) : null;
    for (const [i, part] of this.parts.entries()) {
      const key = part.key;
      const side = key.endsWith('_l') ? 1 : -1;
      if (guard && (key.startsWith('arm_') || key.startsWith('hand_') || key.startsWith('palm_'))) {
        this.pose[i]!.q = qMul(guard, part.entry);
        continue;
      }
      let angle = 0;
      if (key === 'torso') angle = pelvis;
      else if (key === 'spine2') angle = -0.07 + 0.36 * (upper + 0.052);
      else if (key === 'spine3') angle = 0.03 + 0.72 * (upper + 0.052);
      else if (key === 'spine4') angle = upper;
      else if (key === 'head') angle = -0.012 - 0.15 * s;
      else if (key.startsWith('thigh_')) angle = thigh;
      else if (key.startsWith('shin_')) angle = shin;
      else if (key.startsWith('arm_')) angle = m.swing ?? (0.72 * grip + 0.24 * thrust);
      else if (m.swing !== undefined && (key.startsWith('hand_') || key.startsWith('palm_'))) {
        angle = m.swing + 0.4 * s + 0.3 * Math.max(0, m.swing);
      }
      let target = qMul(pitch(angle), part.base);
      if (m.swing === undefined && (key.startsWith('hand_') || key.startsWith('palm_'))) {
        const palm = key.startsWith('palm_');
        const forward = pitch(palm ? 1.33 : 1.79 - 0.12 * thrust);
        const twist = rotateY(side * (palm ? Math.PI : 2.14));
        const hold = qMul(rotateY(side * 0.22), qMul(forward, twist));
        target = mix(part.base, hold, grip);
      }
      this.pose[i]!.q = entry < 1 ? mix(part.entry, target, entry*entry*(3-2*entry)) : target;
    }
    if(this.recoil) relax(this.recoil, this.world.dt, 10, .12);
    for(const [i,kick] of this.angular) {
      relax(kick, this.world.dt, 16, .24);
      const {x,y,z}=kick.p,theta=Math.hypot(x,y,z);
      if(theta>1e-6) this.pose[i]!.q=qMul(this.pose[i]!.q,qAxisAngle(x/theta,y/theta,z/theta,theta));
    }
    this.pose[body.indexByKey.get('torso')!]!.p = zero;
    for (const { parent, child, a, b, mids } of this.links) {
      const p = this.pose[parent]!, c = this.pose[child]!;
      const u = rotate(p.q, a), v = rotate(c.q, b);
      const anchor = { x: p.p.x + u.x, y: p.p.y + u.y, z: p.p.z + u.z };
      c.p = { x: anchor.x - v.x, y: anchor.y - v.y, z: anchor.z - v.z };
      if (mids.length === 2) {
        const [rx, ry] = qEulerXYZ(qRel(p.q, c.q));
        const q = qMul(p.q, qAxisAngle(1, 0, 0, rx));
        this.pose[mids[0]!] = { p: anchor, q };
        this.pose[mids[1]!] = { p: anchor, q: qMul(q, rotateY(ry)) };
      }
    }
    // 两只脚的隐形吸振块随脚移动，防止落地时弹簧还在起点。
    if (body.opt.tmdMass > 0) {
      const n = this.pose.length;
      this.pose[n-2] = this.pose[this.foot]!;
      this.pose[n-1] = this.pose[body.indexByKey.get('foot_r')!]!;
    }
    let mx = 0, mz = 0, mass = 0;
    this.parts.forEach((part, i) => {
      const { p, q } = this.pose[i]!;
      const offset = rotate(q, part.center);
      mx += (p.x + offset.x) * part.mass;
      mz += (p.z + offset.z) * part.mass;
      mass += part.mass;
    });
    // 跳跃前后以双足为基准，蓄力和缓冲时鞋底留在原处。悬浮冲刺以重心为基准。
    const left = this.pose[this.foot]!.p, right = this.pose[body.indexByKey.get('foot_r')!]!.p;
    const ox = m.swing === undefined ? mx / mass : 0.5 * (left.x + right.x);
    const oz = m.swing === undefined ? mz / mass : 0.5 * (left.z + right.z);
    const y = m.lift + sk.bodies[this.foot]!.cy - Math.min(left.y, right.y);
    let yaw = rotateY(m.yaw);
    if (m.roll || m.pitch) {
      // 随轨迹倾侧和俯仰，骨盆与其余刚体一起转动，局部深蹲、双手握把姿势保持不变。
      yaw = qMul(yaw, qMul(qAxisAngle(1, 0, 0, m.roll ?? 0), pitch(m.pitch ?? 0)));
    }
    body.allBodies.forEach((rb, i) => {
      const { p, q } = this.pose[i]!;
      const r = rotate(yaw, { x: p.x - ox, y: p.y, z: p.z - oz });
      const dp=this.recoil?.p??zero;
      rb.setNextKinematicTranslation({ x: m.x + r.x + dp.x, y: y + r.y + Math.max(-m.lift,dp.y), z: m.z + r.z + dp.z });
      rb.setNextKinematicRotation(qMul(yaw, q));
    });
    this.world.advance(1);
  }

  land(x: number, z: number, yaw: number): void {
    this.dispose();
    this.control.resetToDefaultStand();
    relocateStandHome(this.world, x, z, yaw);
  }

  dispose(): void {
    if (this.released) return;
    this.released = true;
    const w = this.world;
    w.body.allBodies.forEach((rb, i) => {
      rb.setBodyType(this.types[i]!, true);
      // 切回动力学时同步质心，否则第一拍的站立反馈和重组位置仍然取自冲刺起点。
      rb.recomputeMassPropertiesFromColliders();
      rb.setLinvel(zero, true);
      rb.setAngvel(zero, true);
      rb.resetForces(true);
      rb.resetTorques(true);
    });
    w.controlledFlight = false;
    w.hoverImpulse = undefined;
    w.driveEnabled = this.driveEnabled;
    w.controller = this.controller;
    w.body.updateDofState();
  }
}
