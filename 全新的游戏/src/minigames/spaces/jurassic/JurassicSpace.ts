// ============================================================
// JurassicSpace.ts —— 侏罗纪 · 时光机任务（岷叔支线）
// ============================================================
// 地狱传送门进入：方块丛林、成群方块恐龙、方块老头（护着U盘）。
// 目标：按 F 偷走U盘（回去找岷叔换钻石剑）；或战斗。打不过时可接受老头倒戈，
// 帮助老头击败其他穿越回侏罗纪的人 → 老头送霸王龙坐骑。

import * as THREE from 'three';
import { ArenaSpaceBase, type ArenaTarget } from '../ArenaSpaceBase';
import type { SpaceHost, SpaceOpenOptions } from '../SpaceTypes';
import { JurassicMob } from './JurassicMob';

class JurassicSpace extends ArenaSpaceBase {
  readonly id = 'jurassic';
  readonly title = '侏罗纪 · 时光机任务';

  private oldMan!: JurassicMob;
  private dinos: JurassicMob[] = [];
  private travelers: JurassicMob[] = [];
  private combatStarted = false;
  private defectMode = false;
  private defectOffered = false;
  private ending = false;
  private readonly usbPos = new THREE.Vector3(4.5, 1.05, -3.5);
  private usbMesh!: THREE.Mesh;
  private usbGlow!: THREE.PointLight;
  private promptEl!: HTMLDivElement;
  private quoteEl!: HTMLDivElement;
  private hudDinos!: HTMLElement;
  private hudOldMan!: HTMLElement;
  private hudUsb!: HTMLElement;
  private hudObjective!: HTMLElement;
  private defectOverlay: HTMLDivElement | null = null;

  constructor(opts: SpaceOpenOptions) {
    super(opts, {
      background: 0x8ec9ee,
      fog: 0xa7d4ec,
      floorA: '#4f8a3d', floorB: '#457d36',
      wall: 0x3a5a3a, wallTrim: 0x86d0a0,
      accent: 0x9b4dff, ambient: 0xdff2ff, sun: 0xfff3d0,
    }, 'WASD 移动 · 左键射击 · F 偷U盘/使用道具 · Tab 背包 · Alt+滚轮缩放 · Esc 退出');
  }

  protected override buildEnvironment(): void {
    this.scene.background = new THREE.Color(0x8ec9ee);
    this.scene.fog = new THREE.Fog(0xa7d4ec, 24, 68);
    this.buildLights();
    // 方块草地
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d')!;
    g.fillStyle = '#4f8a3d'; g.fillRect(0, 0, 64, 64);
    for (let i = 0; i < 200; i++) { g.fillStyle = i % 3 ? '#467d36' : '#5b9a48'; g.fillRect((i * 7) % 64, (i * 13) % 64, 4, 4); }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(18, 14);
    tex.magFilter = THREE.NearestFilter; tex.colorSpace = THREE.SRGBColorSpace;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(36, 28), new THREE.MeshLambertMaterial({ map: tex }));
    ground.rotation.x = -Math.PI / 2; this.scene.add(ground);
    // 四周方块丛林墙
    const wallMat = new THREE.MeshLambertMaterial({ color: 0x355c34 });
    const edge = (x: number, z: number, sx: number, sz: number): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, 5.5, sz), wallMat);
      m.position.set(x, 2.75, z); this.scene.add(m);
    };
    edge(0, -14.4, 37, 1.2); edge(0, 14.4, 37, 1.2); edge(-18.4, 0, 1.2, 29); edge(18.4, 0, 1.2, 29);
    // 方块树/岩石（带碰撞）
    const treeSpots: Array<[number, number, number]> = [[-12, 6, 5], [12, 5, 5], [-11, -5, 4.5], [11, -7, 5.5], [-6, -10, 4], [6, 10, 4.5], [-14, 0, 4], [14, -1, 4.5]];
    for (const [x, z, h] of treeSpots) {
      this.addBox(x, z, 0.9, h, 0.9, 0x5c4128);
      this.addBox(x, z, 3.4, 2.6, 3.4, 0x3f7a38);
    }
    for (const [x, z] of [[-8, 2], [8, 0], [-3, 4], [7, -9]] as const) this.addBox(x, z, 1.6, 1.1, 1.6, 0x6b7078);
    // 中央祭坛 + U盘
    this.addBox(this.usbPos.x, this.usbPos.z, 1.8, 0.85, 1.8, 0x4e565e);
    const usbMat = new THREE.MeshStandardMaterial({ color: 0x1d2f4f, emissive: 0x49b8ff, emissiveIntensity: 1.4, roughness: 0.35 });
    this.usbMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.72), usbMat);
    this.usbMesh.position.set(this.usbPos.x, this.usbPos.y + 0.35, this.usbPos.z);
    this.scene.add(this.usbMesh);
    const usbTip = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.26), new THREE.MeshStandardMaterial({ color: 0xd9dde2, metalness: 0.8, roughness: 0.3 }));
    usbTip.position.set(0, 0, 0.46); this.usbMesh.add(usbTip);
    this.usbGlow = new THREE.PointLight(0x49b8ff, 10, 8, 2);
    this.usbGlow.position.set(this.usbPos.x, 2.0, this.usbPos.z);
    this.scene.add(this.usbGlow);
  }

  protected createTargets(): ArenaTarget[] {
    this.oldMan = new JurassicMob(this.scene, {
      kind: 'oldman', name: '方块老头', x: 0, z: -8.5, hp: 420, damage: 9, speed: 1.9, attackRange: 9, scale: 1.12, ranged: true, boss: true,
    });
    this.oldMan.onDefeated = (m) => this.onMobDefeated(m);
    const defs: Array<[string, 'raptor' | 'rex' | 'trike', number, number, number, number, number]> = [
      ['迅猛龙·甲', 'raptor', -8, 0, 70, 6, 3.4],
      ['迅猛龙·乙', 'raptor', 8, 2, 70, 6, 3.4],
      ['迅猛龙·丙', 'raptor', -6, -8, 70, 6, 3.4],
      ['迅猛龙·丁', 'raptor', 9, -6, 70, 6, 3.4],
      ['暴龙', 'rex', -3, -11, 180, 12, 2.35],
      ['三角龙', 'trike', 7, -11, 140, 10, 2.0],
    ];
    this.dinos = defs.map(([name, kind, x, z, hp, damage, speed]) => {
      const mob = new JurassicMob(this.scene, {
        kind, name, x, z, hp, damage, speed, attackRange: kind === 'rex' ? 2.2 : 1.7,
        scale: kind === 'rex' ? 1.15 : kind === 'trike' ? 1.05 : 1.0,
      });
      mob.onDefeated = (m) => this.onMobDefeated(m);
      return mob;
    });
    return [this.oldMan, ...this.dinos];
  }

  override mount(root: HTMLElement, host: SpaceHost, opts: SpaceOpenOptions): void {
    super.mount(root, host, opts);
    this.playerMaxHp = 180; this.playerHp = 180;
    this.playerPos.set(0, 0, 10);
  }

  private startCombat(): void {
    if (this.combatStarted) return;
    this.combatStarted = true;
    this.oldMan.wake();
    for (const d of this.dinos) d.wake();
  }

  private nearUsb(): boolean {
    return Math.hypot(this.playerPos.x - this.usbPos.x, this.playerPos.z - this.usbPos.z) < 2.3;
  }

  protected override onUse(): void {
    // F：靠近祭坛时偷U盘。
    if (this.nearUsb() && !this.ending) {
      this.ending = true;
      this.host.finish(100, '偷到了老头子的U盘', 'steal');
    }
  }

  protected override onTargetHit(_target: ArenaTarget, _result: { amount: number; knock: boolean }, _point: THREE.Vector3): void {
    this.startCombat();
  }

  private onMobDefeated(mob: JurassicMob): void {
    if (mob === this.oldMan && !this.defectMode) this.startCombat();
    this.addFloat(`${mob.name} 倒下了`, new THREE.Vector3(mob.x, 2.2, mob.z), 'knock');
  }

  protected override updateObjective(dt: number): void {
    if (this.ending) return;
    this.usbMesh.rotation.y += dt * 1.4;
    this.usbGlow.intensity = 8 + 4 * (0.5 + 0.5 * Math.sin(this.time * 5));
    if (!this.combatStarted) {
      const pd = Math.hypot(this.playerPos.x - this.oldMan.x, this.playerPos.z - this.oldMan.z);
      if (pd < 6.2) this.startCombat();
    }
    if (this.defectMode) {
      const alive = this.travelers.filter(t => t.active).length;
      if (this.travelers.length > 0 && alive === 0) {
        this.ending = true;
        this.host.finish(100, '击败其他穿越者，老头子把霸王龙坐骑交给了你', 'defect');
      }
    }
  }

  protected override onPlayerDefeated(): void {
    if (this.defectMode) {
      this.ending = true;
      this.host.finish(0, '倒戈后仍被击败', 'lose');
      return;
    }
    if (this.defectOffered) {
      this.ending = true;
      this.host.finish(0, '拒绝倒戈', 'lose');
      return;
    }
    this.defectOffered = true;
    this.ended = true;
    this.showDefectOverlay();
  }

  private showDefectOverlay(): void {
    if (this.defectOverlay) return;
    const card = document.createElement('div');
    card.className = 'bf-result';
    card.innerHTML = `
      <div class="bf-result-card">
        <h3>老头：要不要倒戈？</h3>
        <p>“打不过我们了吧？U盘的秘密必将传承下去，这是历史的必然。要不要倒戈加入我们？去把其他穿越回侏罗纪的人击败。”</p>
        <button type="button" data-act="defect">同意倒戈，去击败其他穿越者</button>
        <button type="button" data-act="refuse" style="margin-left:10px;background:#3a1d24;border-color:#8a4050">拒绝，回到我的世界</button>
      </div>`;
    card.querySelector<HTMLButtonElement>('[data-act="defect"]')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.acceptDefect();
    });
    card.querySelector<HTMLButtonElement>('[data-act="refuse"]')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ending = true;
      this.host.finish(0, '拒绝倒戈', 'lose');
    });
    this.hudEl.appendChild(card);
    this.defectOverlay = card;
  }

  private acceptDefect(): void {
    this.defectOverlay?.remove();
    this.defectOverlay = null;
    if (this.ending) return;
    this.defectMode = true;
    this.ended = false;
    this.playerHp = Math.max(90, this.playerMaxHp * 0.75);
    this.oldMan.standDown();
    for (const d of this.dinos) if (d.active) d.standDown();
    const spots: Array<[number, number]> = [[-7, -5], [7, -5], [-4, -9], [5, -9]];
    for (let i = 0; i < spots.length; i++) {
      const [x, z] = spots[i]!;
      const mob = new JurassicMob(this.scene, {
        kind: 'traveler', name: `其他穿越者·${i + 1}`, x, z, hp: 90, damage: 8, speed: 3.0, attackRange: 8,
        scale: 1.05, ranged: i % 2 === 0,
      });
      mob.wake();
      mob.onDefeated = (m) => this.onMobDefeated(m);
      this.travelers.push(mob);
      this.targets.push(mob);
    }
    this.addFloat('老头：去击败其他穿越回侏罗纪的人！', new THREE.Vector3(this.playerPos.x, 2.4, this.playerPos.z), 'small');
  }

  protected override buildHudPanels(hud: HTMLElement): void {
    const panel = document.createElement('div');
    panel.className = 'bf-panel bf-top-left';
    panel.innerHTML = `
      <h4>侏罗纪 · 时光机任务</h4>
      <div class="bf-kv"><span>恐龙</span><b data-k="dinos">0</b></div>
      <div class="bf-kv"><span>方块老头</span><b data-k="oldman">守备中</b></div>
      <div class="bf-kv"><span>U盘</span><b data-k="usb">祭坛上</b></div>
      <div class="bf-kv"><span>目标</span><b data-k="obj">偷取U盘</b></div>
    `;
    hud.appendChild(panel);
    const quote = document.createElement('div');
    quote.className = 'bf-panel';
    quote.style.cssText = 'left:50%;top:58px;transform:translateX(-50%);max-width:min(680px,78vw);text-align:center;font-size:13px;color:#f0f7ff';
    quote.textContent = '方块老头：U盘的秘密必将传承下去，这是历史的必然。';
    hud.appendChild(quote);
    const help = document.createElement('div');
    help.className = 'bf-bottom-right';
    help.innerHTML = 'WASD 移动 · 左键射击 · F 偷取U盘/使用道具<br>Tab 背包 · 1-6 快捷栏 · Alt+滚轮缩放 · Esc 退出<br>打不过时会触发老头劝降：倒戈 → 击败其他穿越者 → 获得霸王龙坐骑';
    hud.appendChild(help);
    const prompt = document.createElement('div');
    prompt.className = 'bf-panel';
    prompt.style.cssText = 'left:50%;bottom:150px;transform:translateX(-50%);border-color:#7cdcff;color:#dff6ff;display:none';
    prompt.textContent = '按 F 偷取 U 盘';
    hud.appendChild(prompt);
    const q = (k: string): HTMLElement => panel.querySelector<HTMLElement>(`[data-k="${k}"]`)!;
    this.hudDinos = q('dinos');
    this.hudOldMan = q('oldman');
    this.hudUsb = q('usb');
    this.hudObjective = q('obj');
    this.promptEl = prompt;
    this.quoteEl = quote;
  }

  protected override updateHud(_dt: number): void {
    const aliveDinos = this.dinos.filter(d => d.active).length;
    const aliveTrav = this.travelers.filter(t => t.active).length;
    this.hudDinos.textContent = this.defectMode ? '已停战' : `${aliveDinos} / ${this.dinos.length}`;
    this.hudOldMan.textContent = this.defectOffered && !this.defectMode ? '劝降中' : this.oldMan.friendly ? '盟友' : this.oldMan.active ? (this.combatStarted ? '战斗中' : '守备中') : '已倒地';
    this.hudUsb.textContent = '祭坛上（靠近按 F）';
    this.hudObjective.textContent = this.defectMode ? `击败其他穿越者 ${this.travelers.length - aliveTrav}/${this.travelers.length}` : '偷取U盘 / 或战斗';
    this.promptEl.style.display = this.nearUsb() && !this.ending ? 'block' : 'none';
    if (this.combatStarted && !this.defectMode) this.quoteEl.textContent = '方块老头：U盘的秘密必将传承下去，这是历史的必然！恐龙们，拿下他！';
    else if (this.defectMode) this.quoteEl.textContent = '方块老头：好！把其他穿越者解决了，霸王龙坐骑归你！';
  }
}

export function createJurassicSpace(opts: SpaceOpenOptions): JurassicSpace {
  return new JurassicSpace(opts);
}
