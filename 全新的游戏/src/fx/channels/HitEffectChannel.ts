// ============================================================
// src/fx/channels/HitEffectChannel —— 击中特效（统一运行时通道）
// ============================================================
// 从 vendor/player/hitEffect/HitEffectView 收敛而来（形状解析/烘焙/变体算法零变化），改动：
//   ① 生命周期归 FxRuntime；实例从**固定池**借出，播完归还；
//   ② **变体预烘焙成图集**（ATLAS_VARIANTS × ATLAS_FRAMES 格），播放时**零重绘、
//      零纹理上传** —— 每帧只改 4 个顶点的 uv（32 字节），也不再需要每实例 canvas；
//   ③ 材质全池共享（同一张图集），每实例只持自己的 geometry；
//   ④ 跟随语义不变：句柄实现 EntityEffect 的 update/render/dispose 三件套，
//      `dispose()` = **归还池**（EffectSlots 一行都不用改）。
//
// ★ 为什么之前贵：每个在播实例每帧 clearRect + 逐形状 drawImage + texture.needsUpdate
//   （128² RGBA = 64KB 上传/实例/帧）。8 个同时播 = 每帧 512KB。
//   现在：整张图集只在构造时上传一次；播放期每实例每生命周期最多 ATLAS_FRAMES 次
//   4 顶点 uv 更新（12 × 32B = 384B）。
// ============================================================

import * as THREE from 'three';
import {FxFrame} from '../runtime/FxFrame';
import type {FxWarmupPass} from '../runtime/FxWarmupPass';
import type { HitEffectShapeExport } from '../../vendor/player/core/types';
import type { FxChannel } from '../runtime/FxChannel';
import {HitAtlasBaker,canvasFromHitAtlas,ATLAS_VARIANTS,ATLAS_FRAMES,DEFAULT_BAKE_SIZE,type PreparedHitAtlas} from './HitAtlasBaker';

/** 同时最多几个命中特效（超出 → 抢播得最久的复用，不新建） */
const MAX_INSTANCES = 8;
const DEFAULT_WORLD_SIZE = 1.5;

interface HitInstance {
  id: number;
  active: boolean;
  elapsed: number;
  worldSize: number;
  /** 本次播放用的图集行（随机变体） */
  variantRow: number;
  /** 已应用到 geometry 的帧列（-1 = 尚未设置） */
  lastFrame: number;
  readonly group: THREE.Group;
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.PlaneGeometry;
  readonly uv: THREE.BufferAttribute;
  followOffset: { x: number; y: number; z: number };
  anchor?:()=>{x:number;y:number;z:number};
}

/** 借出的句柄：结构上满足 EntityEffect（update/render/dispose），dispose = 归还池 */
export interface FxHitHandle {
  readonly kind: 'hit';
  readonly active: boolean;
  setFollowOffset(dx: number, dy: number, dz: number): void;
  setAnchor(anchor:()=>{x:number;y:number;z:number}):void;
  update(dt: number, x: number, y: number, z: number): boolean;
  render(camera: THREE.Camera): void;
  dispose(): void;
}

export class HitEffectChannel implements FxChannel {
  private readonly bakeSize:number;
  private readonly totalDuration:number;
  private readonly shapes:HitEffectShapeExport[];
  private readonly prepareAtlas?:(shapes:HitEffectShapeExport[],size:number)=>Promise<PreparedHitAtlas>;
  private readonly uploadAtlas?:(texture:THREE.Texture)=>void;
  private readyRebake:PreparedHitAtlas|null=null;
  private baking=false;
  private disposed=false;
  /** 预烘焙图集（所有实例共享同一张纹理与材质） */
  private readonly atlas: THREE.CanvasTexture;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly instances: HitInstance[] = [];
  private nextId = 1;
  /** 待重烘焙（换日请求）：等所有实例播完再执行，避免正在播的特效突然变形状 */
  private pendingRebake = false;

  constructor(scene:THREE.Scene,shapes:HitEffectShapeExport[],options?:{bakeSize?:number;prepared?:PreparedHitAtlas;prepareAtlas?:(shapes:HitEffectShapeExport[],size:number)=>Promise<PreparedHitAtlas>;uploadAtlas?:(texture:THREE.Texture)=>void}){
    this.bakeSize=options?.bakeSize??DEFAULT_BAKE_SIZE;this.shapes=shapes;this.prepareAtlas=options?.prepareAtlas;this.uploadAtlas=options?.uploadAtlas;
    const baker=options?.prepared?null:new HitAtlasBaker(shapes,this.bakeSize,()=>document.createElement('canvas'));
    this.totalDuration=options?.prepared?.duration??baker!.totalDuration;
    const atlasCanvas=options?.prepared?canvasFromHitAtlas(options.prepared):baker!.bakeAtlas();
    this.atlas = new THREE.CanvasTexture(atlasCanvas);
    this.atlas.minFilter = THREE.LinearFilter;
    this.atlas.magFilter = THREE.LinearFilter;
    // ★ 烘焙画布是显示空间 sRGB 色，必须打标签（否则 ACES 后双重提亮）
    this.atlas.colorSpace = THREE.SRGBColorSpace;

    this.material = new THREE.MeshBasicMaterial({
      map: this.atlas,
      transparent: true,
      depthWrite: false,
    });

    // 池：固定 MAX_INSTANCES 个，全部常驻场景（idle 时隐藏）
    for (let i = 0; i < MAX_INSTANCES; i++) {
      const geometry = new THREE.PlaneGeometry(1, 1);
      const uv = geometry.attributes.uv as THREE.BufferAttribute;
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.scale.set(DEFAULT_WORLD_SIZE, DEFAULT_WORLD_SIZE, 1);
      const group = new THREE.Group();
      group.add(mesh);
      scene.add(group);

      this.instances.push({
        id: 0, active: false, elapsed: 0, worldSize: DEFAULT_WORLD_SIZE,
        variantRow: 0, lastFrame: -1,
        group, mesh, geometry, uv,
        followOffset: { x: 0, y: 0, z: 0 },
      });
    }
  }

  prewarm(pass:FxWarmupPass){
    if(this.instances.some(i=>i.active))return;
    for(const i of this.instances)i.mesh.visible=true;
    try{pass.draw(this.instances.map(i=>i.group));}
    finally{for(const i of this.instances)i.mesh.visible=false;}
  }
  /** 借一个实例并播放；返回的句柄可直接当 EntityEffect 用 */
  spawn(x: number, y: number, z: number, worldSize = DEFAULT_WORLD_SIZE): FxHitHandle {
    let inst = this.instances.find((i) => !i.active);
    if (!inst) {
      // 全在播 → 抢播得最久的（不新建、不掉帧）
      inst = this.instances[0];
      for (const i of this.instances) if (i.elapsed > inst.elapsed) inst = i;
    }

    inst.id = this.nextId++;
    inst.active = true;
    inst.elapsed = 0;inst.anchor=undefined;
    inst.worldSize = worldSize;
    inst.variantRow = Math.floor(Math.random() * ATLAS_VARIANTS);
    inst.lastFrame = -1;
    inst.followOffset.x = 0;
    inst.followOffset.y = 0;
    inst.followOffset.z = 0;

    inst.group.position.set(x, y, z);
    inst.mesh.scale.set(worldSize, worldSize, 1);
    inst.mesh.visible=false;
    this.applyUv(inst, 0);

    return this.makeHandle(inst.id);
  }

  /** EntityEffect 兼容：推进 + 跟随（x/y/z = 跟随点，位置 = 跟随点 + 偏移） */
  // Entity effect slots retain attachment/disposal ownership; the runtime alone advances time.
  updateLease(id:number,_dt:number,x:number,y:number,z:number):boolean {
    const inst=this.find(id);if(!inst)return true;
    if(!inst.anchor)inst.group.position.set(x+inst.followOffset.x,y+inst.followOffset.y,z+inst.followOffset.z);
    return false;
  }
  renderLease(_id:number,_camera:THREE.Camera):void { /* final frame presentation lives in update */ }
  setAnchor(id:number,anchor:()=>{x:number;y:number;z:number}){const inst=this.find(id);if(inst)inst.anchor=anchor;}

  setFollowOffset(id: number, dx: number, dy: number, dz: number): void {
    const inst = this.find(id);
    if (!inst) return;
    inst.followOffset.x = dx;
    inst.followOffset.y = dy;
    inst.followOffset.z = dz;
  }

  isPlaying(id: number): boolean {
    return this.find(id) !== null;
  }

  /** 提前归还（句柄 dispose 走这里；幂等） */
  release(id: number): void {
    const inst = this.find(id);
    if (inst) this.retire(inst);
  }

  clear(): void {
    for (const i of this.instances) if (i.active) this.retire(i);
  }

  /** 请求重烘焙一组新变体（换日）。真正烘焙延迟到**没有任何实例在播**的帧。
   *  ★ 为什么要等：图集是所有实例共享的，播到一半换图 → 正播的特效会突然变形状。 */
  requestRebake(): void {
    this.pendingRebake = true;
    if(this.prepareAtlas&&!this.baking){
      this.baking=true;this.readyRebake=null;
      this.prepareAtlas(this.shapes,this.bakeSize).then(data=>{if(!this.disposed)this.readyRebake=data;}).catch(err=>{console.warn('[fx] atlas worker rebake failed',err);this.pendingRebake=false;}).finally(()=>this.baking=false);
    }
  }

  update(dt:number,camera?:THREE.Camera,frame=new FxFrame(camera)):void {
    for(const inst of this.instances){
      if(!inst.active)continue;
      inst.elapsed+=dt;
      if(inst.elapsed>=this.totalDuration){this.retire(inst);continue;}
      const anchor=inst.anchor?.();
      if(anchor)inst.group.position.set(anchor.x+inst.followOffset.x,anchor.y+inst.followOffset.y,anchor.z+inst.followOffset.z);
      const p=inst.group.position,r=inst.worldSize*.75;
      const pixels=frame.pixels(p.x,p.y,p.z,r);
      inst.mesh.visible=frame.visible(p.x,p.y,p.z,r)&&frame.simple(1,1,pixels,1,frame.near(p.x,p.y,p.z,r));
      if(!inst.mesh.visible)continue;
      if(frame.view)inst.group.quaternion.copy(frame.view.cameraQuaternion);
      const index=Math.min(ATLAS_FRAMES-1,Math.floor(inst.elapsed/this.totalDuration*ATLAS_FRAMES));
      if(index!==inst.lastFrame)this.applyUv(inst,index);
    }
    if(!this.pendingRebake||this.instances.some(i=>i.active))return;
    if(this.prepareAtlas&&!this.readyRebake)return;
    this.pendingRebake=false;
    const canvas=this.readyRebake?canvasFromHitAtlas(this.readyRebake):new HitAtlasBaker(this.shapes,this.bakeSize,()=>document.createElement('canvas')).bakeAtlas();
    this.readyRebake=null;this.atlas.image=canvas;this.atlas.needsUpdate=true;this.uploadAtlas?.(this.atlas);
  }

  dispose(): void {
    for (const inst of this.instances) {
      inst.group.removeFromParent();
      inst.geometry.dispose();
    }
    this.instances.length = 0;
    this.material.dispose();
    this.atlas.dispose();
    this.disposed=true;this.readyRebake=null;
  }

  private makeHandle(id: number): FxHitHandle {
    const self = this;
    return {
      kind: 'hit',
      get active() { return self.isPlaying(id); },
      setFollowOffset(dx, dy, dz) { self.setFollowOffset(id, dx, dy, dz); },
      setAnchor(anchor){self.setAnchor(id,anchor);},
      update(dt, x, y, z) { return self.updateLease(id, dt, x, y, z); },
      render(camera) { self.renderLease(id, camera); },
      dispose() { self.release(id); },
    };
  }

  private find(id: number): HitInstance | null {
    if (id <= 0) return null;
    for (const i of this.instances) if (i.active && i.id === id) return i;
    return null;
  }

  private retire(inst: HitInstance): void {
    inst.active = false;inst.anchor=undefined;
    inst.elapsed = 0;
    inst.lastFrame = -1;
    inst.mesh.visible = false;
  }

  /** 图集格子 UV（PlaneGeometry 顶点序：(0,1) (1,1) (0,0) (1,0)）
   *  CanvasTexture 默认 flipY=true ⇒ canvas 顶部行对应纹理 v=1，行号要反过来算。
   *  ★ 四边各内缩半个像素：LinearFilter 在格子边界会混邻格（轮廓 stroke 会溢到边界）。 */
  private applyUv(inst: HitInstance, frame: number): void {
    const cw = 1 / ATLAS_FRAMES;
    const ch = 1 / ATLAS_VARIANTS;
    const insetX = 0.5 / (this.bakeSize * ATLAS_FRAMES);
    const insetY = 0.5 / (this.bakeSize * ATLAS_VARIANTS);
    const x0 = frame * cw + insetX;
    const x1 = (frame + 1) * cw - insetX;
    const yTop = 1 - inst.variantRow * ch - insetY;
    const yBot = 1 - (inst.variantRow + 1) * ch + insetY;
    const uv = inst.uv;
    uv.setXY(0, x0, yTop);
    uv.setXY(1, x1, yTop);
    uv.setXY(2, x0, yBot);
    uv.setXY(3, x1, yBot);
    uv.needsUpdate = true;
    inst.lastFrame = frame;
  }

}
