// ============================================================
// TurretRenderer —— 炮台贴片渲染器（洗衣机 / 吹风机 / 合体）
// ============================================================
// 素材：/fx/洗衣机+吹风机.ftx3.gz（一个包两帧：0 = 洗衣机，1 = 吹风机）
//   · 单炮台：一张贴片（各自那一帧）
//   · 合体：上下两层 —— 上 = 吹风机、下 = 洗衣机
//
// ★ 旋转语义（2026-12-14 用户两轮定调，最终版）：
//   **绕竖直轴（Y 轴）转**，不是绕贴片法线转（平面内滚转 = "把画横过来"，是错的）。
//     · 有敌人：**两层都转向敌人**，但两层的自转（趋近）速度不同 → 一层快一层慢；
//     · 没敌人：洗衣机绕轴转向玩家（莱伊看着你），吹风机持续自转（提丰自己在转）。
//   贴片是**双面**的（背面复用正面纹理），绕轴转到背面不会消失。
//   ★ 用户明确不要"十字双面片"（两张 90° 叠放）—— 那会让纹理看起来重影，
//     所以每层只有一张贴片，靠双面材质解决背面。
// ============================================================

import { simNow } from '../SimClock';
import type * as THREE from 'three';
import { FxRendererBase } from './FxRendererBase';
import { FTXQuad } from './FTXQuad';
import type { FrameAssetSource } from '../fx/AssetSource';
import type { TurretKind } from '../../entity/turret/TurretAlly';

/** 渲染器只依赖的最小帧数据接口（FtxAsset 直接满足） */
export interface TurretFrameSource {
  getFtxFrame(i: number): {
    width: number;
    height: number;
    bbox: { x: number; y: number; w: number; h: number };
  } | null;
  getFramePair(i: number): { base: THREE.Texture; residual: THREE.Texture } | null;
}

interface Layer {
  quad: FTXQuad;
  /** 相对脚点的中心高度（米） */
  offY: number;
  /** 无敌人时的行为：'spin' = 持续自转；'face' = 转向玩家 */
  idle: 'spin' | 'face';
  /** 无敌人自转速度（弧度/秒） */
  spin: number;
  /** 有敌人时的"自转速度"（弧度/秒；两层不同 ⇒ 一层先转过去一层慢半拍） */
  trackSpeed: number;
  /** 当前朝向（弧度；绕竖直轴） */
  yaw: number;
  /** 该层固定帧号（0 = 洗衣机 / 1 = 吹风机） */
  frameState: { frameIndex: number };
  /** 该层世界半宽（判据球用） */
  halfW: number;
}

/** 最短弧趋近：每秒最多转 speed 弧度 */
function approachAngle(cur: number, want: number, maxStep: number): number {
  let diff = want - cur;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  if (Math.abs(diff) <= maxStep) return want;
  return cur + Math.sign(diff) * maxStep;
}

export class TurretRenderer extends FxRendererBase {
  private layers: Layer[] = [];
  private footX = 0;
  private footY = 0;
  private footZ = 0;
  /** 要面向的世界点（有敌人 = 敌人；无敌人 = 玩家） */
  private aimX = 0;
  private aimZ = 0;
  /** 当前是否有敌人（有敌人 → 两层都转向） */
  private hasTarget = false;
  /** 上一帧时间戳（算 dt；每帧姿态更新走这里而不是参数，保持基类调用约定） */
  private lastT = 0;
  /** 整体高 / 半宽（视锥判据球） */
  private totalH = 1;
  private maxHalfW = 0.5;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    super();
    this.scene = scene;
  }

  /** ★ 形态装配延后：AllyBase 在构造期就会 createRenderer（子类形态字段还没赋值），
   *  所以先给空壳，构造器末尾再按形态/素材装配（见 TurretAlly 构造器）。 */
  configure(asset: TurretFrameSource, kind: TurretKind): void {
    if (this.layers.length > 0) return;   // 幂等：只装配一次

    const addLayer = (
      frame: number, height: number, centerY: number,
      idle: 'spin' | 'face', spin: number, trackSpeed: number, phase: number,
    ): void => {
      const f = asset.getFtxFrame(frame);
      if (!f || !(f.width > 0) || !(f.height > 0)) return;
      const quad = new FTXQuad(this.scene, asset as unknown as FrameAssetSource);
      // ★ 中心锚点：上下叠放要自己算 y（底锚点会把两层错开半高）
      quad.setAnchorBottom(false);
      // ★ 双面：绕轴转到背面时仍显示纹理（用户定：背面复用正面无所谓）
      quad.setDoubleSide(true);
      const halfW = (height * (f.width / f.height)) / 2;
      quad.setScale(halfW * 2, height);
      quad.setFrameMapping({ width: f.width, height: f.height }, f.bbox);
      this.layers.push({
        quad, offY: centerY, idle, spin, trackSpeed, yaw: phase,
        frameState: { frameIndex: frame }, halfW,
      });
      this.maxHalfW = Math.max(this.maxHalfW, halfW);
      this.totalH = Math.max(this.totalH, centerY + height / 2);
    };

    if (kind === 'dryer') {
      // 单吹风机（提丰）：帧 1，无敌人自转
      addLayer(1, 1.9, 0.95, 'spin', 2.4, 4.2, 0);
    } else if (kind === 'washer') {
      // 单洗衣机（莱伊）：帧 0，无敌人面向玩家
      // ★ 用户定：洗衣机比吹风机更大（体积感）
      addLayer(0, 2.5, 1.25, 'face', 0, 2.6, 0);
    } else {
      // 合体：下 = 洗衣机（转向慢一点，且比上层的吹风机更大）；上 = 吹风机（转向更快，无敌人时反向自转）
      const washerH = 1.7;
      const dryerH = 1.35;
      addLayer(0, washerH, washerH / 2, 'face', 0, 2.2, 0);
      addLayer(1, dryerH, washerH + dryerH / 2, 'spin', -1.9, 4.6, 1.3);
    }
    this.layout();
  }

  override setPosition(x: number, y: number, z = 0): void {
    this.footX = x;
    this.footY = y;
    this.footZ = z;
    this.layout();
  }

  private layout(): void {
    for (const l of this.layers) l.quad.setPosition(this.footX, this.footY + l.offY, this.footZ);
  }

  /** 每帧喂朝向：hasTarget = 是否有敌人（有 → 两层都转向该点） */
  setAim(x: number, z: number, hasTarget: boolean): void {
    this.aimX = x;
    this.aimZ = z;
    this.hasTarget = hasTarget;
  }

  /** 每帧姿态（EntityBase.render 在 render 之前调用）：
   *  有敌人 = 两层各按自己的速度转向敌人；无敌人 = 洗衣机看玩家、吹风机自转。 */
  setBillboard(_camera: THREE.Camera): void {
    const now = simNow();
    const dt = this.lastT === 0 ? 0 : Math.min(0.1, Math.max(0, now - this.lastT));
    this.lastT = now;

    const dx = this.aimX - this.footX;
    const dz = this.aimZ - this.footZ;
    const wantYaw = Math.atan2(dx, dz);

    for (const l of this.layers) {
      if (this.hasTarget) {
        // ★ 都面朝敌人，但"自转速度"不同（trackSpeed）：一层紧跟、一层慢半拍
        l.yaw = approachAngle(l.yaw, wantYaw, l.trackSpeed * dt);
      } else if (l.idle === 'spin') {
        l.yaw += l.spin * dt;
      } else {
        // 无敌人：面向玩家（也带一点转速上限，避免瞬移甩头）
        l.yaw = approachAngle(l.yaw, wantYaw, 3.2 * dt);
      }
      l.quad.setYaw(l.yaw);
    }
  }

  override render(_state: { frameIndex: number }): void {
    for (const l of this.layers) l.quad.render(l.frameState);
  }

  override setVisible(visible: boolean): void {
    for (const l of this.layers) l.quad.setVisible(visible);
  }

  override setFade(fade: number): void {
    for (const l of this.layers) l.quad.setFade(fade);
  }

  override healthBarTopOffset(): number { return this.totalH; }

  override visBounds(): { centerH: number; radius: number } {
    return {
      centerH: this.totalH / 2,
      radius: Math.max(this.maxHalfW, this.totalH / 2) * 1.1,
    };
  }

  override dispose(): void {
    for (const l of this.layers) l.quad.dispose();
    this.layers = [];
    super.dispose();
  }
}
