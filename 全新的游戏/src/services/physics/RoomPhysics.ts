// ============================================================
// RoomPhysics —— 房间（基地/舰内）的**可推家具物理**（2026-09-16）
// ============================================================
// 用户定调：「既然用了 rapier，家具就该能到处乱推」，且"小车也要有物理实体"。
//
// 设计（低风险混合式，不推翻既有的行走/边界逻辑）：
//   · 房间建好后把"家具 mesh"按**互相接触**聚成簇（union-find on AABB）——
//     一簇 = 一个 dynamic 刚体 + 多个盒碰撞体（部件各自带偏移）+ 一个 THREE.Group。
//     部件挂进 Group 后仍保持原来的相对位置 → 推动时整件家具一起走，不会散架。
//   · 每帧 `step()` 后用刚体位姿驱动 Group（mesh 跟随）；同时把每簇的
//     世界 AABB 刷回 BaseScene.solids → 角色/访客的"挡路判定"永远跟着家具走。
//   · 角色不改成物理体：走动仍走原来的逐轴拒绝逻辑；**推挤**靠
//     `pushAt()` —— 与角色圆相交的簇被施加冲量（无扭矩 → 家具平移不翻倒）。
//   · 静态围栏（地面 + 四面墙）保证家具不会被推出房间。
//   · 运动学道具（AGV 小车 / 行车吊箱）：每帧把动画位置写进 kinematic 刚体，
//     rapier 自动让它推动沿途的 dynamic 家具（"小车撞开货箱"）。
//
// 生命周期：BaseScene 建房间时 new、dispose 时释放。

import * as THREE from 'three';
import { PhysicsWorld } from './PhysicsWorld';

/** 能被物理驱动的"一簇家具" */
interface Cluster {
  id: number;
  group: THREE.Group;
  /** 各部件相对簇中心的盒半长（用于刷新世界 AABB） */
  parts: { hx: number; hy: number; hz: number; cx: number; cy: number; cz: number }[];
  /** ★ 每部件一个世界 AABB（预分配、每帧原地改 → 零 GC；门框这类"中间有洞"的簇
   *  必须按部件算，用并集盒会把门洞一起盖住，人就出不去了） */
  worldBoxes: SolidBox[];
  /** 簇的半长（并集，供 AABB 刷新） */
  half: THREE.Vector3;
  /** 初始中心 */
  center: THREE.Vector3;
  /** 初始并集盒（视觉跟随件的归属判定用一次） */
  box: THREE.Box3;
}

/** 运动学道具（动画驱动 + 推动别人） */
export interface KineticMover {
  /** 当前中心位置（房间坐标） */
  at: (t: number) => { x: number; y: number; z: number };
  hx: number;
  hy: number;
  hz: number;
}

/** Local environment airflow shared by loose bodies and the character motor. */
export interface RoomAirJet {
  /** Fan outlet in hall coordinates, blowing along +Z. */
  x: number; y: number; z: number;
  radius: number; range: number; speed: number;
  swirl: 1 | -1;
}

/** 暴露给 BaseScene 的实心盒（xz AABB + 高度；家具推动后会刷新）。
 *  ★ 带 maxY 是为了"台阶/高台"：顶面在 STEP_MAX 以内的可以迈上去（变成脚下地面），
 *    高过 STEP_MAX 的才算挡墙；minY 用来判断能不能从下面钻过去。 */
export interface SolidBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
}

/** World collider footprint, translated into the requesting room's local coordinates. */
export interface RoomLooseContact extends SolidBox {
  vy: number;
}

const _offVec = new THREE.Vector3();

const FURNITURE_DENSITY = 20;   // 轻一点（大件也不会变成几吨）
const FURNITURE_DAMPING = 3.0;  // 停下得快，不滑来滑去
/** ★ 推挤速度（m/s）：**直接给速度**而不是施冲量 ——
 *  冲量要打赢"摩擦 + 重力"（μ·m·g 动辄几千牛），小冲量根本推不动；
 *  给速度则手感稳定（角色以这个速度把家具顶走）。 */
const PUSH_SPEED = 1.6;
/** ★ 质量衰减：实际推速 = PUSH_SPEED × PUSH_REF_MASS / 质量（下限 PUSH_MIN）。
 *  轻件（货箱 ~百来公斤）≈全速；大件（隔墙 ~1400kg）≈每秒几厘米 → "很难拆"，
 *  但只要一直顶就推得动（用户定调：隔墙做成很难拆的）。 */
const PUSH_REF_MASS = 60;
const PUSH_MIN = 0.05;
const CLUSTER_MARGIN = 0.12;    // 部件"算接触"的间距

export class RoomPhysics {
  private world = new PhysicsWorld({ x: 0, y: -22, z: 0 });
  private clusters: Cluster[] = [];
  private readonly heldStandalone = new Set<Cluster>();
  // Only explicitly marked loose props participate. Never wake all the furniture or walls.
  private readonly airborne = new Set<Cluster>();
  private readonly airJets: RoomAirJet[] = [];
  private looseSurface?: (x:number,z:number)=>number|undefined;
  private airTime = 0;
  private readonly airSample = new THREE.Vector3();
  /** ★ 静态实体盒（建筑构件：地台 / 挂板 / 舱门柱…）：不能推，但要挡人 */
  private statics: SolidBox[] = [];
  private kinetic: { id: number; mover: KineticMover }[] = [];
  private acc = 0;
  private readonly stepDt = 1 / 60;
  private _box = new THREE.Box3();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _ext = new THREE.Vector3();

  /** ★ 把一批家具 mesh 聚簇 → 建 dynamic 刚体 + Group（成员原样保留相对位置）。
   *  @param parent    簇 Group 的挂载点（房间 root）
   *  @param followers 纯视觉跟随件（接触阴影等）：不进碰撞体，但跟着所在簇一起走 */
  addFurniture(meshes: THREE.Mesh[], parent: THREE.Object3D, followers: THREE.Mesh[] = []): void {
    // ---- ① 收集每个 mesh 的世界 AABB（房间坐标 = root 局部坐标） ----
    const items = meshes.map((mesh) => {
      const geo = mesh.geometry as THREE.BufferGeometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      mesh.updateWorldMatrix(true, false);
      const box = (geo.boundingBox as THREE.Box3).clone().applyMatrix4(mesh.matrixWorld);
      mesh.getWorldPosition(this._v);
      const pos = this._v.clone();
      mesh.getWorldQuaternion(this._q);
      return { mesh, box, pos, quat: this._q.clone() };
    });

    // ---- ② union-find：AABB 互相接触（留 CLUSTER_MARGIN 容差）→ 同簇 ----
    const uf = items.map((_, i) => i);          // union-find（别和参数 parent 重名）
    const find = (i: number): number => {
      while (uf[i] !== i) {
        uf[i] = uf[uf[i]];
        i = uf[i];
      }
      return i;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) uf[rb] = ra;
    };
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i].box;
        const b = items[j].box;
        if (
          a.min.x - CLUSTER_MARGIN < b.max.x && a.max.x + CLUSTER_MARGIN > b.min.x
          && a.min.y - CLUSTER_MARGIN < b.max.y && a.max.y + CLUSTER_MARGIN > b.min.y
          && a.min.z - CLUSTER_MARGIN < b.max.z && a.max.z + CLUSTER_MARGIN > b.min.z
        ) {
          union(i, j);
        }
      }
    }
    const groups = new Map<number, number[]>();
    for (let i = 0; i < items.length; i++) {
      const r = find(i);
      const list = groups.get(r);
      if (list) list.push(i);
      else groups.set(r, [i]);
    }

    // ---- ③ 每簇：算并集中心/半长 → 建 Group（成员烘焙进 Group 局部坐标）→ 建刚体 ----
    for (const idxs of groups.values()) {
      const unionBox = new THREE.Box3();
      for (const i of idxs) unionBox.union(items[i].box);
      const center = unionBox.getCenter(new THREE.Vector3());
      const half = unionBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);

      const group = new THREE.Group();
      group.position.copy(center);
      parent.add(group);
      const parts: Cluster['parts'] = [];
      for (const i of idxs) {
        const it = items[i];
        // 成员原样搬进 Group：位置/姿态换算到 Group 局部（Group 初始无旋转）
        it.mesh.parent?.remove(it.mesh);
        it.mesh.position.copy(it.pos).sub(center);
        it.mesh.quaternion.copy(it.quat);
        group.add(it.mesh);
        const c = it.box.getCenter(new THREE.Vector3()).sub(center);
        const s = it.box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
        parts.push({ hx: s.x, hy: s.y, hz: s.z, cx: c.x, cy: c.y, cz: c.z });
      }
      // 刚体：主碰撞体取并集盒，其余部件作为附加碰撞体（避免大空盒互相打架）
      const first = parts[0];
      const airborne = idxs.length === 1 && items[idxs[0]].mesh.userData.roomAirborne === true;
      // 主碰撞体 = 部件 0（带偏移），其余部件作为附加碰撞体 —— 全部相对簇中心。
      // 这样"一簇家具"是真正的复合刚体：推动时整体平移/旋转，部件之间不会互相挤开。
      const id = this.world.addDynamic(
        { x: center.x, y: center.y, z: center.z },
        {
          shape: { type: 'cuboid', hx: first.hx, hy: first.hy, hz: first.hz },
          shapeOffset: { x: first.cx, y: first.cy, z: first.cz },
          extraColliders: parts.slice(1).map((p) => ({
            shape: { type: 'cuboid', hx: p.hx, hy: p.hy, hz: p.hz },
            offset: { x: p.cx, y: p.cy, z: p.cz },
          })),
          density: FURNITURE_DENSITY,
          linearDamping: airborne ? 0.55 : FURNITURE_DAMPING,
          angularDamping: airborne ? 1.5 : 0,
          ccd: airborne,
          canSleep: true,
        },
      );
      const cluster: Cluster = {
        id,
        group,
        parts,
        worldBoxes: parts.map(() => ({
          minX: 0, maxX: 0, minZ: 0, maxZ: 0, minY: 0, maxY: 0,
        })),
        half,
        center: center.clone(),
        box: unionBox.clone(),
      };
      this.clusters.push(cluster);
      if (airborne) this.airborne.add(cluster);

      // ---- ★ 视觉跟随件：初始位置落在本簇并集盒内的（接触阴影等）→ 挂进 Group ----
      for (let k = followers.length - 1; k >= 0; k--) {
        const f = followers[k];
        f.updateWorldMatrix(true, false);
        f.getWorldPosition(this._v);
        const fx = this._v.x;
        const fz = this._v.z;
        const fy = this._v.y;
        if (fx < unionBox.min.x || fx > unionBox.max.x || fz < unionBox.min.z || fz > unionBox.max.z) continue;
        if (fy > unionBox.max.y + 0.2 || fy < unionBox.min.y) continue;
        followers.splice(k, 1);
        f.parent?.remove(f);
        f.position.set(fx - center.x, fy - center.y, fz - center.z);
        group.add(f);
      }
    }
  }

  /** ★ 静态实体（建筑构件）：挡人但不参与推动（地台、墙上的挂板、舱门柱等）。
   *  这些构件的材质是 wall / floor / ceil —— 不做可推家具，但必须有体积。 */
  /** Remove only an explicitly independent decorative prop. */
  removeStandaloneFurniture(mesh: THREE.Mesh): boolean {
    const i = this.clusters.findIndex(c => c.group.children.length === 1 && c.group.children[0] === mesh);
    if (i < 0) return false;
    const c = this.clusters[i];
    this.heldStandalone.delete(c);
    this.airborne.delete(c);
    this.world.removeBody(c.id);
    c.group.parent?.remove(c.group);
    this.clusters.splice(i, 1);
    return true;
  }

  /** Each hand can carry one independent prop. Bodies are disabled, never rebuilt. */
  beginStandaloneCarry(mesh: THREE.Mesh): boolean {
    if (this.heldStandalone.size>=2) return false;
    const c = this.clusters.find(c => c.group.children.length === 1 && c.group.children[0] === mesh);
    if (!c || this.heldStandalone.has(c)) return false;
    this.heldStandalone.add(c);
    this.world.setBodyEnabled(c.id, false);
    return true;
  }

  private findCarried(mesh: THREE.Mesh): Cluster | undefined {
    for(const c of this.heldStandalone)if(c.group.children[0]===mesh)return c;
    return undefined;
  }

  moveStandaloneCarry(mesh: THREE.Mesh, x: number, y: number, z: number): boolean {
    const c=this.findCarried(mesh);
    if (!c || c.group.children[0] !== mesh) return false;
    c.group.position.set(x,y,z);
    c.group.quaternion.identity();
    c.center.set(x,y,z);
    return true;
  }

  /** Test proposed upright box against real room furniture/architectural volumes. */
  canPlaceStandaloneCarry(mesh: THREE.Mesh, x: number, y: number, z: number): boolean {
    const c=this.findCarried(mesh);
    if (!c || c.group.children[0] !== mesh) return false;
    const h=c.half;
    const overlap=(b: SolidBox): boolean =>
      x-h.x < b.maxX-.01 && x+h.x > b.minX+.01 &&
      y-h.y < b.maxY-.01 && y+h.y > b.minY+.01 &&
      z-h.z < b.maxZ-.01 && z+h.z > b.minZ+.01;
    if (this.statics.some(overlap)) return false;
    for (const other of this.clusters) {
      if(other===c)continue;
      if(this.heldStandalone.has(other)){
        // The other hand is suspended and does not have valid worldBoxes.
        const p=other.group.position,h=other.half;
        if(overlap({minX:p.x-h.x,maxX:p.x+h.x,minY:p.y-h.y,maxY:p.y+h.y,minZ:p.z-h.z,maxZ:p.z+h.z}))return false;
      }else if(other.worldBoxes.some(overlap))return false;
    }
    return true;
  }

  /** Restore the same rigid body and let normal gravity/contact take over. */
  endStandaloneCarry(mesh: THREE.Mesh, x: number, y: number, z: number): boolean {
    const c=this.findCarried(mesh);
    if (!c || c.group.children[0]!==mesh || !this.canPlaceStandaloneCarry(mesh,x,y,z)) return false;
    this.moveStandaloneCarry(mesh,x,y,z);
    this.world.setBodyEnabled(c.id,true);
    this.world.setPosition(c.id,x,y,z);
    this.world.setRotation(c.id,{x:0,y:0,z:0,w:1});
    this.world.setLinearVelocity(c.id,0,0,0);
    this.world.setAngularVelocity(c.id,0,0,0);
    this.world.wake(c.id);
    this.heldStandalone.delete(c);
    return true;
  }

  /** Reach through open space, not through a dividing wall/large piece of furniture. */
  canReachStandalone(mesh: THREE.Mesh, origin: THREE.Vector3, target: THREE.Vector3): boolean {
    const dir=new THREE.Vector3().subVectors(target,origin);
    const distance=dir.length();
    if(distance<.001)return true;
    const ray=new THREE.Ray(origin,dir.multiplyScalar(1/distance));
    const hit=new THREE.Vector3();
    const box=new THREE.Box3();
    const obstructs=(b: SolidBox):boolean=>{
      box.min.set(b.minX,b.minY,b.minZ);box.max.set(b.maxX,b.maxY,b.maxZ);
      if(box.containsPoint(origin))return false;
      const p=ray.intersectBox(box,hit);
      return !!p && p.distanceTo(origin)<distance-.06;
    };
    if(this.statics.some(obstructs))return false;
    for(const c of this.clusters){
      if(this.heldStandalone.has(c) || c.group.children[0]===mesh)continue;
      if(c.worldBoxes.some(obstructs))return false;
    }
    return true;
  }

  addStaticBoxes(boxes: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }[]): void {
    for (const b of boxes) {
      const hx = (b.maxX - b.minX) / 2;
      const hy = (b.maxY - b.minY) / 2;
      const hz = (b.maxZ - b.minZ) / 2;
      if (hx < 0.01 || hy < 0.01 || hz < 0.01) continue;
      this.world.addFixed(
        { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2 },
        { type: 'cuboid', hx, hy, hz },
      );
      this.statics.push({ minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ, minY: b.minY, maxY: b.maxY });
    }
  }

  /** ★ 静态围栏：地面 + 四面墙（家具不会被推出房间） */
  addRoomBounds(halfW: number, halfD: number, height = 6): void {
    this.world.addFixed({ x: 0, y: -0.5, z: 0 }, { type: 'cuboid', hx: halfW + 6, hy: 0.5, hz: halfD + 6 });
    const t = 0.6;
    const h = height;
    this.world.addFixed({ x: 0, y: h + t / 2, z: 0 }, { type: 'cuboid', hx: halfW + 6, hy: t / 2, hz: halfD + 6 });
    this.world.addFixed({ x: 0, y: h / 2, z: -halfD - t / 2 }, { type: 'cuboid', hx: halfW + 6, hy: h / 2, hz: t / 2 });
    this.world.addFixed({ x: 0, y: h / 2, z: halfD + t / 2 }, { type: 'cuboid', hx: halfW + 6, hy: h / 2, hz: t / 2 });
    this.world.addFixed({ x: -halfW - t / 2, y: h / 2, z: 0 }, { type: 'cuboid', hx: t / 2, hy: h / 2, hz: halfD + 6 });
    this.world.addFixed({ x: halfW + t / 2, y: h / 2, z: 0 }, { type: 'cuboid', hx: t / 2, hy: h / 2, hz: halfD + 6 });
  }

  /** Reuse the loose-body registry and synchronized collider bounds; no extra sensors.
   *  Held bodies are intentionally excluded until released. Only nearby bodies are sampled. */
  collectLooseContacts(roomX: number, halfWidth: number, out: RoomLooseContact[]): void {
    let n=0;
    for(const c of this.airborne){
      if(this.heldStandalone.has(c))continue;
      const b=c.worldBoxes[0];
      if(!b || b.maxX<roomX-halfWidth || b.minX>roomX+halfWidth)continue;
      if(b.minY>5 || b.maxY<.6)continue;
      const v=this.world.getLinearVelocity(c.id);
      const sample=out[n] ?? {minX:0,maxX:0,minY:0,maxY:0,minZ:0,maxZ:0,vy:0};
      sample.minX=b.minX-roomX;sample.maxX=b.maxX-roomX;
      sample.minY=b.minY;sample.maxY=b.maxY;sample.minZ=b.minZ;sample.maxZ=b.maxZ;
      sample.vy=v.y;
      out[n++]=sample;
    }
    out.length=n;
  }

  /** Existing kinematic movers and held props stay collidable for flexible fibers. */
  collectFlexibleContacts(t:number,out:SolidBox[]):void {
    let i=0;
    const put=(x:number,y:number,z:number,hx:number,hy:number,hz:number)=>{
      const b=out[i]??{minX:0,maxX:0,minY:0,maxY:0,minZ:0,maxZ:0};
      b.minX=x-hx;b.maxX=x+hx;b.minY=y-hy;b.maxY=y+hy;b.minZ=z-hz;b.maxZ=z+hz;out[i++]=b;
    };
    for(const c of this.heldStandalone){const p=c.group.position,h=c.half;put(p.x,p.y,p.z,h.x,h.y,h.z);}
    for(const k of this.kinetic){const p=k.mover.at(t);put(p.x,p.y,p.z,k.mover.hx,k.mover.hy,k.mover.hz);}
    out.length=i;
  }
  setLooseSurface(sample:(x:number,z:number)=>number|undefined):void {this.looseSurface=sample;}

  /** Compliant particle-surface contact on loose props; Rapier's solid planter
   *  remains the fail-safe support. Pressure from the actual collider compacts soil. */
  private applyLooseSurface(dt:number):void{
    if(!this.looseSurface)return;
    for(const c of this.airborne){
      if(this.heldStandalone.has(c))continue;
      const p=this.world.getPosition(c.id),h=this.looseSurface(p.x,p.z);
      if(h===undefined)continue;
      const box=c.worldBoxes[0],half=box&&box.maxY>box.minY?Math.max(.1,c.center.y-box.minY):c.half.y;
      const depth=h-(p.y-half);if(depth<=0||depth>.65)continue;
      const v=this.world.getLinearVelocity(c.id),m=this.world.getMass(c.id);
      const a=THREE.MathUtils.clamp(depth*205-v.y*13,0,65);
      this.world.applyImpulseAtCenter(c.id,-v.x*m*dt*3,a*m*dt,-v.z*m*dt*3);
    }
  }

  addAirJet(jet: RoomAirJet): void {
    this.airJets.push({ ...jet });
  }

  /** Sample the same local wind for loose rigid bodies and the character motor.
   *  The result is mean air velocity; the returned strength controls drag.
   *  Analytic entraining jet approximation, not a full CFD grid. */
  sampleAirflow(x: number, y: number, z: number, out: THREE.Vector3): number {
    let wx = 0, wy = 0, wz = 0, weight = 0;
    for (const jet of this.airJets) {
      const d = z - jet.z;
      if (d < 0 || d >= jet.range) continue;
      const dx = x - jet.x, dy = y - jet.y;
      // Broadening jet plus near-floor recirculation covers upright and fallen props.
      const radius = jet.radius + d * .35;
      const radial = (dx * dx + dy * dy * .20) / (radius * radius);
      if (radial >= 1) continue;
      const w = (1 - radial) ** 2 * (1 - d / jet.range);
      const phase = this.airTime * 4.1 - d * .8 + dx * 1.3 + jet.swirl;
      const pulse = .88 + .12 * Math.sin(phase);
      const lift = THREE.MathUtils.clamp((3.9 - y) / 2.8, -.4, 1);
      wx += w * (jet.swirl * -dy * .7 + 3.8 * Math.sin(phase));
      wy += w * (jet.speed * .78 * lift + 2.7 * Math.sin(phase * 1.3));
      wz += w * jet.speed * pulse;
      weight += w;
    }
    if (weight < .015) { out.set(0, 0, 0); return 0; }
    out.set(wx / weight, wy / weight, wz / weight);
    return weight;
  }

  /** Relative air speed drives impulses at the pressure centre of loose bodies.
   *  Gravity and contacts remain exclusively in Rapier. No camera dependency. */
  private applyAirflow(dt: number): void {
    this.airTime += dt;
    if (this.airJets.length === 0 || this.airborne.size === 0) return;
    const time = this.airTime;
    for (const c of this.airborne) {
      if (this.heldStandalone.has(c)) continue;
      const p = this.world.getPosition(c.id);
      const air = this.airSample;
      const weight = this.sampleAirflow(p.x, p.y, p.z, air);
      if (!weight) continue;
      const v = this.world.getLinearVelocity(c.id);
      const mass = this.world.getMass(c.id);
      if (mass <= 0) continue;
      const response = 8 * Math.min(weight, 1.25) * Math.min(1.6, 44 / mass);
      const ax = (air.x - v.x) * response;
      const ay = (air.y - v.y) * response;
      const az = (air.z - v.z) * response;
      const accel = Math.hypot(ax, ay, az);
      const scale = accel > 72 ? 72 / accel : 1;
      const impulse = mass * dt * scale;
      const phase = time * 5 + c.id * 2.399 + p.z;
      // Fluctuating pressure centre on the surface creates actual tumbling torque.
      this.world.applyImpulseAtPoint(c.id, ax * impulse, ay * impulse, az * impulse,
        p.x + c.half.x * .28 * Math.sin(phase),
        p.y + c.half.y * .28 * Math.cos(phase * .79), p.z);
    }
  }

  /** ★ 运动学道具（小车 / 行车吊箱）：位置由动画给，rapier 负责推挤沿路家具 */
  addKinetic(mover: KineticMover): void {
    const p = mover.at(0);
    const id = this.world.addKinematic({ x: p.x, y: p.y, z: p.z }, {
      type: 'cuboid', hx: mover.hx, hy: mover.hy, hz: mover.hz,
    });
    this.kinetic.push({ id, mover });
  }

  /** ★ 角色推挤：与圆相交的簇"给速度"（无扭矩 → 家具平移不翻倒）。
   *  只加速不减速：家具已经在沿同方向更快移动时不干预（避免把飞出去的货箱拽住）。 */
  pushAt(x: number, z: number, r: number, dirX: number, dirZ: number): void {
    for (const c of this.clusters) {
      if (this.heldStandalone.has(c)) continue;
      const cx = Math.max(c.center.x - c.half.x, Math.min(x, c.center.x + c.half.x));
      const cz = Math.max(c.center.z - c.half.z, Math.min(z, c.center.z + c.half.z));
      const dx = x - cx;
      const dz = z - cz;
      if (dx * dx + dz * dz > r * r) continue;
      this.world.wake(c.id);
      // ★ 目标速度按质量衰减：大件（隔墙）只有几厘米/秒 → 很难拆
      const mass = Math.max(this.world.getMass(c.id), 0.001);
      const target = Math.max(PUSH_MIN, Math.min(PUSH_SPEED, (PUSH_SPEED * PUSH_REF_MASS) / mass));
      const v = this.world.getLinearVelocity(c.id);
      const along = v.x * dirX + v.z * dirZ;      // 当前沿推动方向的速度分量
      if (along >= target) continue;              // 已经在跑 → 别压速度
      // v_new = d·target + (v − (v·d)d)：沿推动方向补到目标速度，横向分量原样保留
      this.world.setLinearVelocity(
        c.id,
        v.x + (target - along) * dirX,
        0,
        v.z + (target - along) * dirZ,
      );
    }
  }

  /** 每帧：步进 + 同步 Group + 把每簇的世界 AABB 刷进 solids（挡路判定跟着家具走） */
  step(dt: number, t: number, solids: SolidBox[]): void {
    // 运动学道具先写位置（rapier 在 step 里处理推挤）
    for (const k of this.kinetic) {
      const p = k.mover.at(t);
      this.world.setKinematicPosition(k.id, p.x, p.y, p.z);
    }
    // 固定步长累加（最多补 3 步，防卡顿后爆炸）
    this.acc = Math.min(this.acc + dt, this.stepDt * 3);
    while (this.acc >= this.stepDt) {
      this.applyAirflow(this.stepDt);
      this.applyLooseSurface(this.stepDt);
      this.world.step();
      this.acc -= this.stepDt;
    }
    // 同步 mesh + AABB（先静态建筑，再可推家具；家具**按部件**出盒，见 worldBoxes 注释）
    solids.length = 0;
    for (const st of this.statics) solids.push(st);
    for (const c of this.clusters) {
      if (this.heldStandalone.has(c)) continue;
      const p = this.world.getPosition(c.id);
      const q = this.world.getRotation(c.id);
      c.group.position.set(p.x, p.y, p.z);
      c.group.quaternion.set(q.x, q.y, q.z, q.w);
      this._q.set(q.x, q.y, q.z, q.w);
      const off = _offVec.set(1, 0, 0);
      for (let i = 0; i < c.parts.length; i++) {
        const part = c.parts[i];
        // 部件的世界中心 = 刚体中心 + R·局部偏移
        off.set(part.cx, part.cy, part.cz).applyQuaternion(this._q);
        const wcx = p.x + off.x;
        const wcy = p.y + off.y;
        const wcz = p.z + off.z;
        // 部件半长按姿态展开（用 |R| 的等效做法：三分量分别取旋转后的绝对值）
        this._v.set(part.hx, 0, 0).applyQuaternion(this._q);
        this._ext.set(Math.abs(this._v.x), Math.abs(this._v.y), Math.abs(this._v.z));
        this._v.set(0, part.hy, 0).applyQuaternion(this._q);
        this._ext.x += Math.abs(this._v.x);
        this._ext.y += Math.abs(this._v.y);
        this._ext.z += Math.abs(this._v.z);
        this._v.set(0, 0, part.hz).applyQuaternion(this._q);
        this._ext.x += Math.abs(this._v.x);
        this._ext.y += Math.abs(this._v.y);
        this._ext.z += Math.abs(this._v.z);
        const b = c.worldBoxes[i];
        b.minX = wcx - this._ext.x;
        b.maxX = wcx + this._ext.x;
        b.minY = wcy - this._ext.y;
        b.maxY = wcy + this._ext.y;
        b.minZ = wcz - this._ext.z;
        b.maxZ = wcz + this._ext.z;
        solids.push(b);
      }
      // 记录当前中心（pushAt 用）
      c.center.set(p.x, p.y, p.z);
    }
  }

  /** 释放（刚体 + Group 归还场景） */
  dispose(): void {
    for (const c of this.clusters) {
      this.world.removeBody(c.id);
      c.group.parent?.remove(c.group);
    }
    this.clusters.length = 0;
    this.heldStandalone.clear();
    this.airborne.clear();
    this.airJets.length = 0;
    this.looseSurface=undefined;
    for (const k of this.kinetic) this.world.removeBody(k.id);
    this.kinetic.length = 0;
    this._box.makeEmpty();
  }
}
