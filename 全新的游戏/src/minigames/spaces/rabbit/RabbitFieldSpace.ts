// ============================================================
// RabbitFieldSpace.ts —— 兔头 · 实战检测场（真正的战场子空间）
// ============================================================
// 不是原来的白底打靶：玩家在封闭战场上自由移动（WASD+鼠标+射击），
// NPC 兔头也自由跳跃、绕行、冲撞；累计伤害/击倒达到目标或时间耗尽结算。

import * as THREE from 'three';
import {SpaceFaceMask} from '../SpaceFaceMask';
import { ArenaSpaceBase, type ArenaTarget } from '../ArenaSpaceBase';
import type { SpaceHost, SpaceOpenOptions } from '../SpaceTypes';
import { RabbitArenaActor } from './RabbitArenaActor';
import { compositeFrameToCanvas } from '../../../fx/tex/ftxComposite';
import type { FtxAsset } from '../../../vendor/player/FtxAsset';

const TARGET_DAMAGE = 640;
const TIME_LIMIT = 75;
export const RABBIT_FIELD_REWARD = { itemId: 'gummy_honey_candy', count: 1 } as const;

const RABBIT_THEME = {
  background: 0x08101a,
  fog: 0x0b1521,
  floorA: '#1b2837',
  floorB: '#15202d',
  wall: 0x1a2a3c,
  wallTrim: 0x4a8fba,
  accent: 0x64e0ff,
  ambient: 0xc0d8ee,
  sun: 0xfff0d2,
};

class RabbitFieldSpace extends ArenaSpaceBase {
  readonly id = 'rabbit_field';
  readonly title = '兔头 · 实战检测场';

  private actor!: RabbitArenaActor;
  private protagonistSprite: THREE.Mesh | null = null;
  private faceMask:SpaceFaceMask|null=null;
  private protagonistShadow: THREE.Mesh | null = null;
  private protagonistDispose: (() => void) | null = null;
  private protagonistHeight = 2.35;
  private roundEnded = false;
  private resultShown = false;

  private hpFill!: HTMLDivElement;
  private hpText!: HTMLElement;
  private targetFill!: HTMLDivElement;
  private targetText!: HTMLElement;
  private dpsAvg!: HTMLElement;
  private dpsRecent!: HTMLElement;
  private dmgTotal!: HTMLElement;
  private hitsText!: HTMLElement;
  private fallsText!: HTMLElement;
  private timeText!: HTMLElement;
  private statusText!: HTMLElement;

  constructor(opts: SpaceOpenOptions) {
    super(opts, RABBIT_THEME, 'WASD 移动 · 鼠标瞄准 · 左键射击 · Shift 冲刺 · 靠近中心准星命中');
  }

  protected override decoratePlayer(root: THREE.Group): void {
    // 兔头 DPS 检测场沿用正常主角（维维美）素材立绘，只是场景换成战场空间。
    const asset = this.opts.protagonistAsset ?? null;
    if (!asset) return;
    try {
      const canvas = compositeFrameToCanvas(asset as unknown as FtxAsset, 0, { alpha: 'continuous' });
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      const h = 2.35;
      const w = h * (canvas.width / Math.max(1, canvas.height));
      this.protagonistHeight = h;
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide, toneMapped: false });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1,1), mat);
      mesh.renderOrder = 6;
      this.scene.add(mesh);
      mesh.scale.set(w,h,1);
      this.protagonistSprite = mesh;
      this.faceMask=new SpaceFaceMask(this.scene,mesh,this.opts.session);
      this.protagonistDispose = () => { tex.dispose(); mat.dispose(); mesh.geometry.dispose(); };
      root.visible = false;
      const shadow = new THREE.Mesh(
        new THREE.CircleGeometry(0.55, 20),
        new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.38, depthWrite: false }),
      );
      shadow.rotation.x = -Math.PI / 2;
      this.scene.add(shadow);
      this.protagonistShadow = shadow;
    } catch (err) {
      console.warn('[兔头战场] 主角素材贴图失败，使用占位角色', err);
    }
  }

  override update(dt: number): void {
    super.update(dt);
    if (this.protagonistSprite) {
      this.protagonistSprite.position.set(this.playerPos.x, this.playerPos.y + this.protagonistHeight * 0.5, this.playerPos.z);
      this.protagonistSprite.quaternion.copy(this.camera.quaternion);
      this.faceMask?.update(dt,this.camera);
      if (this.protagonistShadow) {
        this.protagonistShadow.position.set(this.playerPos.x, this.playerPos.y + 0.035, this.playerPos.z);
        this.protagonistShadow.visible = true;
      }
    }
  }

  override dispose(): void {
    this.protagonistDispose?.();
    this.protagonistDispose = null;
    this.faceMask?.dispose();this.faceMask=null;
    this.protagonistSprite?.removeFromParent();
    this.protagonistSprite = null;
    this.protagonistShadow?.removeFromParent();
    this.protagonistShadow = null;
    super.dispose();
  }

  protected createTargets(): ArenaTarget[] {
    this.actor = new RabbitArenaActor(this.scene, this.opts.asset ?? null, 0, -7, this.halfX, this.halfZ);
    return [this.actor];
  }

  private get rewardLabel():string {
    return this.opts.session?.story.flags.rabbit_field_bonus_claimed?'古米的蜂蜜糖 ×1':'兔头 ×1（首次）及古米的蜂蜜糖 ×1';
  }

  protected buildHudPanels(hud: HTMLElement): void {
    const targetPanel = document.createElement('div');
    targetPanel.className = 'bf-panel bf-top-left';
    targetPanel.innerHTML = `
      <h4>检测目标 · NPC 兔头</h4>
      <div class="bf-kv"><span>累计伤害</span><b data-k="total">0</b></div>
      <div class="bf-kv"><span>目标 / 击倒</span><b data-k="target">0 / ${TARGET_DAMAGE} · 0</b></div>
      <div class="bf-bar-track"><div class="bf-bar-fill rabbit" data-k="tfill" style="width:0%"></div></div>
      <div class="bf-kv" style="margin-top:6px"><span>平均 DPS · 近3秒</span><b data-k="dps">0.0 · 0.0</b></div>
      <div class="bf-kv"><span>命中 / 发射</span><b data-k="hits">0 / 0</b></div>
      <div class="bf-kv"><span>检测剩余</span><b data-k="time">${TIME_LIMIT.toFixed(1)}s</b></div>
      <div class="bf-kv"><span>达标奖励</span><b>${this.rewardLabel}</b></div>
    `;
    hud.appendChild(targetPanel);

    const playerPanel = document.createElement('div');
    playerPanel.className = 'bf-panel bf-bottom-left';
    playerPanel.innerHTML = `
      <h4>博士 · 战场状态</h4>
      <div class="bf-kv"><span>生命</span><b data-k="hp">100 / 100</b></div>
      <div class="bf-bar-track"><div class="bf-bar-fill" data-k="hpfill" style="width:100%"></div></div>
      <div class="bf-kv" style="margin-top:6px"><span>状态</span><b data-k="status">战斗中</b></div>
    `;
    hud.appendChild(playerPanel);

    const help = document.createElement('div');
    help.className = 'bf-bottom-right';
    help.innerHTML = 'WASD 自由移动 · 鼠标转动视角/瞄准<br>左键射击 · Shift 冲刺<br>兔头会自由跳跃/绕行/冲撞，累计伤害达标或撑到检测结束';
    hud.appendChild(help);

    const q = <T extends HTMLElement>(root: HTMLElement, k: string): T =>
      root.querySelector<T>(`[data-k="${k}"]`)!;
    this.targetFill = q<HTMLDivElement>(targetPanel, 'tfill');
    this.dmgTotal = q<HTMLElement>(targetPanel, 'total');
    this.targetText = q<HTMLElement>(targetPanel, 'target');
    this.dpsAvg = q<HTMLElement>(targetPanel, 'dps');
    this.hitsText = q<HTMLElement>(targetPanel, 'hits');
    this.timeText = q<HTMLElement>(targetPanel, 'time');
    this.hpFill = q<HTMLDivElement>(playerPanel, 'hpfill');
    this.hpText = q<HTMLElement>(playerPanel, 'hp');
    this.statusText = q<HTMLElement>(playerPanel, 'status');
  }

  protected updateObjective(_dt: number): void {
    if (this.roundEnded) return;
    if (this.score.total >= TARGET_DAMAGE) {
      this.endField('win', '累计伤害达标');
    } else if (this.time >= TIME_LIMIT) {
      this.endField('lose', '检测时间耗尽');
    }
  }

  protected override onPlayerDefeated(): void {
    this.endField('lose', '被兔头撞倒');
  }

  private score100(): number {
    const raw = Math.round((this.score.total / TARGET_DAMAGE) * 100);
    return Math.max(0, Math.min(100, raw));
  }

  private endField(outcome: 'win' | 'lose', detail: string): void {
    if (this.roundEnded) return;
    this.roundEnded = true;
    this.ended = true;
    this.showResult(outcome, detail);
  }

  private showResult(outcome: 'win' | 'lose', detail: string): void {
    if (this.resultShown) return;
    this.resultShown = true;
    const score = this.score100();
    const scoreLog = `${detail} · 造成 ${this.score.total} 伤害 · 命中 ${this.score.hits}/${this.score.shots} · 击倒 ${this.score.falls}`;
    const card = document.createElement('div');
    card.className = 'bf-result';
    card.innerHTML = `
      <div class="bf-result-card">
        <h3>${outcome === 'win' ? '检测完成 · 达标' : '检测结束'}</h3>
        <p>${detail}。${outcome === 'win' ? '兔头拍了拍身上的灰：“不错嘛博士，这次算你合格。”' : '“下次再来测吧，博士。”'}</p>
        <div class="bf-stats">
          <div class="bf-kv"><span>综合评分</span><b>${score} / 100</b></div>
          <div class="bf-kv"><span>累计伤害</span><b>${this.score.total}</b></div>
          <div class="bf-kv"><span>平均 DPS</span><b>${this.score.average.toFixed(1)}</b></div>
          <div class="bf-kv"><span>命中 / 发射</span><b>${this.score.hits} / ${this.score.shots}</b></div>
          <div class="bf-kv"><span>击倒次数</span><b>${this.score.falls}</b></div>
          <div class="bf-kv"><span>用时</span><b>${this.score.elapsed.toFixed(1)}s</b></div>
          ${outcome === 'win' ? `<div class="bf-kv"><span>获得道具</span><b>${this.rewardLabel}</b></div>` : ''}
        </div>
        <button type="button">离开检测场</button>
      </div>`;
    const btn = card.querySelector('button')!;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const host = (this as unknown as { host: SpaceHost }).host;
      host.finish(score, scoreLog, outcome);
    });
    this.hudEl.appendChild(card);
  }

  protected updateHud(_dt: number): void {
    const ratio = Math.max(0, Math.min(1, this.score.total / TARGET_DAMAGE));
    this.targetFill.style.width = `${(ratio * 100).toFixed(1)}%`;
    this.dmgTotal.textContent = String(this.score.total);
    this.targetText.textContent = `${Math.min(TARGET_DAMAGE, this.score.total)} / ${TARGET_DAMAGE} · ${this.score.falls}`;
    this.dpsAvg.textContent = `${this.score.average.toFixed(1)} · ${this.score.dps3.toFixed(1)}`;
    this.hitsText.textContent = `${this.score.hits} / ${this.score.shots}`;
    const remain = Math.max(0, TIME_LIMIT - this.time);
    this.timeText.textContent = `${remain.toFixed(1)}s`;

    const hpRatio = Math.max(0, this.playerHp / this.playerMaxHp);
    this.hpFill.style.width = `${(hpRatio * 100).toFixed(1)}%`;
    this.hpFill.classList.toggle('hurt', hpRatio <= 0.35);
    this.hpText.textContent = `${Math.ceil(this.playerHp)} / ${this.playerMaxHp}`;
    if (this.roundEnded) this.statusText.textContent = '检测结束';
    else if (!this.actor.canKnock()) this.statusText.textContent = '兔头翻滚中';
    else if (this.score.shots === 0) this.statusText.textContent = '寻找目标';
    else this.statusText.textContent = '战斗中';
  }
}

export function createRabbitFieldSpace(opts: SpaceOpenOptions): RabbitFieldSpace {
  return new RabbitFieldSpace(opts);
}

