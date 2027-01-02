// ============================================================
// SchoolRevengeSpace.ts —— 黑流树海 · 校队复仇战（寒哥支线）
// ============================================================
import * as THREE from 'three';
import { ArenaSpaceBase, type ArenaTarget } from '../ArenaSpaceBase';
import type { SpaceOpenOptions } from '../SpaceTypes';
import { JurassicMob } from '../jurassic/JurassicMob';

class SchoolRevengeSpace extends ArenaSpaceBase {
  readonly id = 'school_revenge';
  readonly title = '黑流树海 · 校队复仇战';

  private squad: JurassicMob[] = [];
  private hudLeft!: HTMLElement;
  private hudObjective!: HTMLElement;
  private ending = false;

  constructor(opts: SpaceOpenOptions) {
    super(opts, {
      background: 0x0e1a1f,
      fog: 0x13272d,
      floorA: '#1d3a36', floorB: '#182f2c',
      wall: 0x1b2b2a, wallTrim: 0x4db38e,
      accent: 0x66ffd0, ambient: 0xb9d8d0, sun: 0xd6fff0,
    }, 'WASD 移动 · 左键射击 · Tab 背包 · Alt+滚轮缩放 · 击败邪恶校队为寒哥报仇');
  }

  protected override buildEnvironment(): void {
    this.scene.background = new THREE.Color(0x0e1a1f);
    this.scene.fog = new THREE.Fog(0x13272d, 18, 54);
    this.buildLights();
    const tex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d')!;
      g.fillStyle = '#1d3a36'; g.fillRect(0, 0, 64, 64);
      for (let i = 0; i < 180; i++) { g.fillStyle = i % 3 ? '#18312e' : '#254a43'; g.fillRect((i * 7) % 64, (i * 11) % 64, 4, 4); }
      const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(18, 14); t.magFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(36, 28), new THREE.MeshLambertMaterial({ map: tex }));
    ground.rotation.x = -Math.PI / 2; this.scene.add(ground);
    for (const [x, z, h] of [[-12, 5, 5], [12, 4, 5.5], [-11, -6, 4.5], [11, -7, 5], [-5, -10, 5.5], [6, 9, 4.5]] as const) {
      this.addBox(x, z, 1.0, h, 1.0, 0x1d2b27);
      this.addBox(x, z, 3.2, 2.4, 3.2, 0x17312c);
    }
    for (const [x, z] of [[-7, 2], [7, 1], [0, -5]] as const) this.addBox(x, z, 1.8, 1.2, 1.8, 0x2d4040);
  }

  protected createTargets(): ArenaTarget[] {
    const spots: Array<[number, number, number]> = [[-5, 3, 120], [5, 3, 120], [0, -3, 160], [-7, -5, 100], [7, -6, 100]];
    this.squad = spots.map(([x, z, hp], i) => {
      const mob = new JurassicMob(this.scene, {
        kind: 'traveler', name: `邪恶校队·${i + 1}`, x, z, hp, damage: 8, speed: 3.0 + i * 0.1,
        attackRange: i % 2 === 0 ? 8 : 1.7, scale: 1.05, ranged: i % 2 === 0, startAwake: true,
      });
      return mob;
    });
    return [...this.squad];
  }

  override mount(root: HTMLElement, host: import('../SpaceTypes').SpaceHost, opts: SpaceOpenOptions): void {
    super.mount(root, host, opts);
    this.playerMaxHp = 200; this.playerHp = 200;
  }

  protected override updateObjective(_dt: number): void {
    if (this.ending) return;
    const left = this.squad.filter(m => m.active).length;
    if (this.squad.length > 0 && left === 0) {
      this.ending = true;
      this.host.finish(100, '击败了邪恶校队，为寒哥报了仇', 'win');
    }
  }

  protected override onPlayerDefeated(): void {
    if (this.ending) return;
    this.ending = true;
    this.host.finish(0, '被邪恶校队击败', 'lose');
  }

  protected override buildHudPanels(hud: HTMLElement): void {
    const panel = document.createElement('div');
    panel.className = 'bf-panel bf-top-left';
    panel.innerHTML = `
      <h4>黑流树海 · 校队复仇战</h4>
      <div class="bf-kv"><span>剩余校队</span><b data-k="left">0</b></div>
      <div class="bf-kv"><span>目标</span><b data-k="obj">击败邪恶校队</b></div>
    `;
    hud.appendChild(panel);
    const help = document.createElement('div');
    help.className = 'bf-bottom-right';
    help.innerHTML = 'WASD 移动 · 左键射击 · 空格跳跃 · Tab 背包 · Alt+滚轮缩放<br>为寒哥报仇：击败全部鹰叫网络校队';
    hud.appendChild(help);
    this.hudLeft = panel.querySelector<HTMLElement>('[data-k="left"]')!;
    this.hudObjective = panel.querySelector<HTMLElement>('[data-k="obj"]')!;
  }

  protected override updateHud(_dt: number): void {
    const left = this.squad.filter(m => m.active).length;
    this.hudLeft.textContent = `${left} / ${this.squad.length}`;
    this.hudObjective.textContent = left === 0 ? '已全部击败' : '击败邪恶校队';
  }
}

export function createSchoolRevengeSpace(opts: SpaceOpenOptions): SchoolRevengeSpace {
  return new SchoolRevengeSpace(opts);
}
