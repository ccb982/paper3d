// ============================================================
// ArenaSpaceBase.ts —— 可复用战场子空间底座
// ============================================================
// 负责：3D 战场场景/光照/边界/掩体碰撞、玩家自由移动与相机、统一射击/命中/
// 弹道/浮字/受击反馈、子空间 HUD 容器、输入与资源回收。
// 子类只需：注册目标/敌人（ArenaTarget）、目标逻辑、HUD 面板与胜负条件。
// 后续支线空间可以继承它快速做自己的战场。

import * as THREE from 'three';
import type { BattlefieldSpace, SpaceHost, SpaceOpenOptions } from './SpaceTypes';
import { SpaceInput } from './SpaceInput';
import {SpacePlayerView} from './SpacePlayerView';
import {CameraController} from '../../services/camera/CameraController';
import {getLookSensitivityMultiplier} from '../../platform/input/CameraPreferences';
import {PLAYER_MOVE_SPEED} from '../../modes/world/WorldConfig';
import { TrialScore, type TrialStats } from '../rabbit/TrialScore';

export interface ArenaHit {
  distance: number;
  point: THREE.Vector3;
}

export interface ArenaActorContext {
  playerPos: THREE.Vector3;
  camera: THREE.PerspectiveCamera;
  time: number;
  damagePlayer(amount: number, fromX: number, fromZ: number): void;
  isObstacle(x: number, z: number, radius: number): boolean;
  clampToArena(x: number, z: number, margin: number, out: { x: number; z: number }): void;
}

export interface ArenaTarget {
  readonly name: string;
  readonly active: boolean;
  canKnock(): boolean;
  hitTest(raycaster: THREE.Raycaster, maxDist: number): ArenaHit | null;
  onHit(amount: number, knock: boolean, point: THREE.Vector3, dir: THREE.Vector3): void;
  update(dt: number, ctx: ArenaActorContext): void;
  dispose(): void;
}

interface ArenaCollider {
  minX: number; maxX: number; minZ: number; maxZ: number; height: number;
}

interface Tracer {
  line: THREE.Line;
  age: number;
  life: number;
}

interface FloatText {
  el: HTMLDivElement;
  world: THREE.Vector3;
  age: number;
  life: number;
  rise: number;
}

export interface ArenaTheme {
  background: number;
  fog: number;
  floorA: string;
  floorB: string;
  wall: number;
  wallTrim: number;
  accent: number;
  ambient: number;
  sun: number;
}

export const DEFAULT_ARENA_THEME: ArenaTheme = {
  background: 0x0a111c,
  fog: 0x0d1724,
  floorA: '#182331',
  floorB: '#121b27',
  wall: 0x1b2939,
  wallTrim: 0x3f7fa8,
  accent: 0x59d8ff,
  ambient: 0xb8d4f0,
  sun: 0xfff1d6,
};

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export abstract class ArenaSpaceBase implements BattlefieldSpace {
  abstract readonly id: string;
  abstract readonly title: string;
  readonly hint?: string;

  protected readonly opts: SpaceOpenOptions;
  protected readonly stats: () => TrialStats;
  protected readonly theme: ArenaTheme;
  protected readonly halfX: number = 18;
  protected readonly halfZ: number = 14;
  protected readonly wallHeight = 4.6;

  protected scene!: THREE.Scene;
  protected camera!: THREE.PerspectiveCamera;
  protected renderer!: THREE.WebGLRenderer;
  protected input!: SpaceInput;
  protected host!: SpaceHost;
  protected hudEl!: HTMLDivElement;

  protected playerRoot!: THREE.Group;
  protected playerMuzzle!: THREE.Object3D;
  protected readonly playerPos = new THREE.Vector3(0, 0, 10);
  protected readonly playerVel = new THREE.Vector3();
  protected playerHp = 100;
  protected playerMaxHp = 100;
  protected cameraCtrl!:CameraController;
  protected get yaw(){return -(this.cameraCtrl?.angles.yaw??0);}
  protected set yaw(v:number){this.cameraCtrl?.reset(-v,this.pitch);}
  protected get pitch(){return this.cameraCtrl?.angles.pitch??.16;}
  protected set pitch(v:number){this.cameraCtrl?.reset(-this.yaw,v);}
  private readonly cameraLastPosition=new THREE.Vector3();
  private playerView:SpacePlayerView|null=null;
  get protagonistSprite(){return this.playerView?.mesh??null;}
  protected walkPhase = 0;
  protected recoil = 0;
  protected hurtT = 0;

  protected score = new TrialScore();
  protected targets: ArenaTarget[] = [];
  protected colliders: ArenaCollider[] = [];
  protected time = 0;
  protected ended = false;
  private frameZoom=0;
  private quickBarEl: HTMLDivElement | null = null;
  private quickSlotEls: HTMLDivElement[] = [];
  protected mounted = false;

  protected readonly raycaster = new THREE.Raycaster();
  private readonly tracers: Tracer[] = [];
  private readonly floats: FloatText[] = [];
  private crosshair:HTMLDivElement|null=null;
  private vignette:HTMLDivElement|null=null;
  private hitCrossT = 0;
  private disposeResize: (() => void) | null = null;
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private readonly tmpTarget = new THREE.Vector3();

  constructor(opts: SpaceOpenOptions, theme?: Partial<ArenaTheme>, hint?: string) {
    this.opts = opts;
    this.stats = opts.stats;
    this.theme = { ...DEFAULT_ARENA_THEME, ...(theme ?? {}) };
    this.hint = hint;
  }

  // ---------- 子类接口 ----------
  protected abstract createTargets(): ArenaTarget[];
  protected buildHudPanels(_hud: HTMLElement): void {}
  protected updateObjective(_dt: number): void {}
  protected updateHud(_dt: number): void {}
  protected onTargetHit(_target: ArenaTarget, _result: { amount: number; knock: boolean }, _point: THREE.Vector3): void {}
  protected onPlayerDefeated(): void { this.endWithHost(0, '主角倒地', 'lose'); }
  protected buildObstacles(): void { this.buildDefaultObstacles(); }
  protected buildEnvironment(): void { this.buildLights(); this.buildArena(); }
  protected onPreviewSwitch(_delta:number):void {}
  protected groundHeightAt(_x: number, _z: number): number { return 0; }

  // ---------- 生命周期 ----------
  mount(root: HTMLElement, host: SpaceHost, opts: SpaceOpenOptions): void {
    this.host = host;
    this.renderer = opts.renderer;
    this.mounted = true;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(this.theme.background);
    this.scene.fog = new THREE.Fog(this.theme.fog, 20, 58);

    this.camera = new THREE.PerspectiveCamera(56, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 140);
    this.cameraCtrl=new CameraController(this.camera);
    this.cameraCtrl.characterHeight=2;
    this.cameraCtrl.reset(0,.16);this.cameraCtrl.snapTo(this.playerPos.x,this.playerPos.y,this.playerPos.z);
    this.cameraLastPosition.copy(this.playerPos);

    this.buildEnvironment();
    this.buildPlayerAvatar();
    if(opts.protagonistAsset){
      this.playerView=new SpacePlayerView(this.scene,opts.protagonistAsset,opts.session);
      this.playerRoot.visible=false;
    }
    this.buildHud(root);

    this.input = new SpaceInput(this.renderer.domElement,opts.binding);
    this.resize();
    const onResize = (): void => this.resize();
    window.addEventListener('resize', onResize);
    this.disposeResize = () => window.removeEventListener('resize', onResize);

    this.targets = this.createTargets();
    this.score = new TrialScore();
    this.playerHp = this.playerMaxHp;
    this.time = 0;
    this.ended = false;
  }

  update(dt: number): void {
    if (!this.mounted) return;
    const step = clamp(dt, 0, 0.05);
    this.input.beginFrame();
    this.handlePlayerSystems();
    if (this.opts.systems?.isModalOpen?.()||this.opts.systems?.isInventoryOpen()) {
      this.input.setBlocked(true);
      // 背包面板打开：暂停子空间战斗/移动输入（面板由主世界 UI 接管）。
      this.updateQuickBar(step);
      return;
    }
    this.input.setBlocked(this.ended);
    if(this.ended){this.updateQuickBar(step);return;}
    this.time += step;
    this.updatePlayer(step);
    this.updateCamera(step);
    this.playerView?.update(step,this.playerPos,this.camera,this.cameraCtrl.isFirstPerson);
    if(!this.playerView)this.playerRoot.visible=!this.cameraCtrl.isFirstPerson;
    this.updateCombat(step);
    const ctx: ArenaActorContext = {
      playerPos: this.playerPos,
      camera: this.camera,
      time: this.time,
      damagePlayer: (amount, fx, fz) => this.damagePlayer(amount, fx, fz),
      isObstacle: (x, z, r) => this.isObstacle(x, z, r),
      clampToArena: (x, z, margin, out) => {
        out.x = clamp(x, -this.halfX + margin, this.halfX - margin);
        out.z = clamp(z, -this.halfZ + margin, this.halfZ - margin);
      },
    };
    for (const target of this.targets) target.update(step, ctx);
    this.updateFx(step);
    if (!this.ended) this.updateObjective(step);
    this.updateHud(step);
    this.updateQuickBar(step);
  }

  render(): void {
    if (!this.mounted) return;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (!this.mounted) return;
    this.mounted = false;
    this.disposeResize?.();
    this.disposeResize = null;
    this.input?.dispose();
    this.playerView?.dispose();this.playerView=null;
    for (const t of this.targets) {
      try { t.dispose(); } catch (err) { console.warn('[子空间] target dispose:', err); }
    }
    this.targets = [];
    this.clearTracers();
    this.clearFloats();
    this.hudEl?.remove();
    const seenGeo = new Set<THREE.BufferGeometry>();
    const seenMat = new Set<THREE.Material>();
    this.scene?.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && !seenGeo.has(mesh.geometry)) {
        seenGeo.add(mesh.geometry); mesh.geometry.dispose();
      }
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (mat) {
        for (const m of Array.isArray(mat) ? mat : [mat]) {
          if (!seenMat.has(m)) {
            seenMat.add(m);
            const tex = (m as THREE.MeshStandardMaterial).map;
            tex?.dispose();
            m.dispose();
          }
        }
      }
    });
    this.scene?.clear();
    // 恢复共享 renderer 到窗口尺寸，供原世界继续渲染。
    this.renderer?.setSize(window.innerWidth, window.innerHeight, false);
  }

  /** 复用主游戏键位：Tab 背包、1-6 快捷道具、F 使用选中道具、滚轮切道具、Alt+滚轮缩放镜头。 */
  private handlePlayerSystems(): void {
    const sys=this.opts.systems;
    if(this.input.consumeInventory()&&sys)sys.toggleInventory();
    this.frameZoom=this.input.consumeZoomWheel();
    if(sys?.isInventoryOpen()||sys?.isModalOpen?.())return;
    this.input.consumeUse(); // F belongs to scenario interactions, not consumable firing.
    const slot=this.input.consumeQuickSlot();
    if(slot&&sys)sys.selectQuickSlot(slot);
    const wheel=this.input.consumeWheel();
    if(wheel){if(sys)sys.cycleQuickItem(wheel>0?1:-1);else this.onPreviewSwitch(wheel>0?1:-1);}
  }

  private updateQuickBar(dt=0): void {
    this.opts.systems?.presentHud?.(this.playerHp,this.playerMaxHp,dt);
    const sys = this.opts.systems;
    if (!sys || !this.quickBarEl) return;
    const slots = sys.getQuickSlots();
    for (let i = 0; i < this.quickSlotEls.length; i++) {
      const el = this.quickSlotEls[i]!;
      const v = slots[i];
      el.classList.toggle('selected', !!v?.selected);
      el.classList.toggle('empty', !v || !v.id || v.count <= 0);
      const name = el.querySelector('b');
      const cnt = el.querySelector('i');
      if (name) name.textContent = v && v.id ? v.name : '空';
      if (cnt) cnt.textContent = v && v.id ? `×${v.count}` : '';
    }
  }

  protected resize(): void {
    const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  // ---------- 场景 ----------
  protected buildLights(): void {
    const hemi = new THREE.HemisphereLight(0xd9ecff, 0x26384d, 1.35);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(this.theme.sun, 1.8);
    sun.position.set(9, 18, 8);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0x8fbcff, 0.65);
    fill.position.set(-10, 9, -8);
    this.scene.add(fill);
    for (const [x, z, color] of [[-this.halfX + 1.5, -this.halfZ + 1, 0x49d9ff], [this.halfX - 1.5, -this.halfZ + 1, 0xff8b55]] as const) {
      const p = new THREE.PointLight(color, 26, 26, 2);
      p.position.set(x, 3.4, z);
      this.scene.add(p);
    }
  }

  protected buildArena(): void {
    const w = this.halfX * 2, d = this.halfZ * 2;
    // 地面
    const tex = this.makeFloorTexture();
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82, metalness: 0.22 }),
    );
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);

    // 外围墙
    const wallMat = new THREE.MeshStandardMaterial({ color: this.theme.wall, roughness: 0.72, metalness: 0.35 });
    const trimMat = new THREE.MeshBasicMaterial({ color: this.theme.wallTrim, toneMapped: false });
    const wallH = this.wallHeight;
    const addWall = (x: number, z: number, sx: number, sz: number): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, wallH, sz), wallMat);
      m.position.set(x, wallH / 2, z);
      this.scene.add(m);
      const trim = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.06, 0.12, sz + 0.06), trimMat);
      trim.position.set(x, wallH - 0.16, z);
      this.scene.add(trim);
    };
    addWall(0, -this.halfZ - 0.35, w + 1.4, 0.7);
    addWall(0, this.halfZ + 0.35, w + 1.4, 0.7);
    addWall(-this.halfX - 0.35, 0, 0.7, d + 1.4);
    addWall(this.halfX + 0.35, 0, 0.7, d + 1.4);

    // 角柱/立面标记
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x263a50, roughness: 0.55, metalness: 0.45 });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(1.3, wallH + 1.1, 1.3), pillarMat);
      p.position.set(sx * (this.halfX - 0.4), (wallH + 1.1) / 2, sz * (this.halfZ - 0.4));
      this.scene.add(p);
    }

    // 场地中圈标线
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(3.1, 3.22, 48),
      new THREE.MeshBasicMaterial({ color: this.theme.accent, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.015;
    this.scene.add(ring);

    this.buildObstacles();
  }

  private makeFloorTexture(): THREE.CanvasTexture {
    const size = 512;
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d')!;
    const cell = size / 8;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      g.fillStyle = (x + y) % 2 === 0 ? this.theme.floorA : this.theme.floorB;
      g.fillRect(x * cell, y * cell, cell, cell);
    }
    g.strokeStyle = '#2c4259'; g.lineWidth = 2;
    for (let i = 0; i <= 8; i++) {
      g.beginPath(); g.moveTo(i * cell, 0); g.lineTo(i * cell, size); g.stroke();
      g.beginPath(); g.moveTo(0, i * cell); g.lineTo(size, i * cell); g.stroke();
    }
    g.strokeStyle = '#e5b64b88'; g.lineWidth = 5; g.setLineDash([12, 10]);
    g.strokeRect(10, 10, size - 20, size - 20);
    g.setLineDash([]);
    g.fillStyle = '#5fd8ff22'; g.fillRect(0, size * 0.47, size, size * 0.06);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(5, 4);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  protected addBox(x: number, z: number, w: number, h: number, d: number, color: number, accent = false): void {
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.3 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, h / 2, z);
    this.scene.add(mesh);
    if (accent) {
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.03, 0.09, 0.06),
        new THREE.MeshBasicMaterial({ color: this.theme.accent, toneMapped: false }),
      );
      strip.position.set(x, h - 0.22, z + d / 2 + 0.035);
      this.scene.add(strip);
    }
    this.colliders.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, height: h });
  }

  private buildDefaultObstacles(): void {
    // 战场掩体：中央补给箱、两翼集装箱、低矮防爆盾/岩块，形成可绕行的射击空间。
    this.addBox(0, -1.2, 2.6, 2.1, 2.2, 0x32485f, true);
    this.addBox(-8.2, 4.4, 2.8, 2.4, 2.8, 0x3b4d61, true);
    this.addBox(8.4, 3.6, 2.6, 2.0, 3.4, 0x3d4354, true);
    this.addBox(-9.0, -4.6, 2.4, 1.8, 2.4, 0x304459, true);
    this.addBox(8.8, -5.0, 3.0, 2.2, 2.2, 0x394254, true);
    this.addBox(-4.2, 2.2, 4.2, 1.05, 0.8, 0x52677b);
    this.addBox(4.4, -3.4, 4.2, 1.05, 0.8, 0x52677b);
    this.addBox(-12.5, 0.8, 2.0, 1.5, 2.0, 0x2f4254);
    this.addBox(12.4, -1.3, 2.0, 1.5, 2.0, 0x2f4254);
  }

  // ---------- 玩家 ----------
  protected buildPlayerAvatar(): void {
    const root = new THREE.Group();
    root.name = 'arena-player';
    // Live spaces always have the original FTX avatar; the logical muzzle does
    // not need a second mannequin/weapon mesh. Only an asset-less preview uses a fallback.
    if(this.opts.protagonistAsset){
      const muzzle=new THREE.Object3D();muzzle.position.set(.36,1.26,-1.49);root.add(muzzle);
      root.position.copy(this.playerPos);this.scene.add(root);this.playerRoot=root;this.playerMuzzle=muzzle;return;
    }
    const suit = new THREE.MeshStandardMaterial({ color: 0x25364b, roughness: 0.62, metalness: 0.35 });
    const armor = new THREE.MeshStandardMaterial({ color: 0xd7e2ee, roughness: 0.5, metalness: 0.25 });
    const accent = new THREE.MeshStandardMaterial({ color: 0x3fd4ff, emissive: 0x1e9fc9, emissiveIntensity: 0.85, roughness: 0.35 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1a2230, roughness: 0.7, metalness: 0.4 });

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.78, 0.42), suit);
    torso.position.set(0, 1.18, 0); root.add(torso);
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.35, 0.3), armor);
    chest.position.set(0, 1.3, -0.19); root.add(chest);
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.08), accent);
    core.position.set(0, 1.31, -0.37); root.add(core);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12), armor);
    head.position.set(0, 1.83, 0); root.add(head);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.15, 0.12), accent);
    visor.position.set(0, 1.84, -0.24); root.add(visor);

    for (const sx of [-1, 1]) {
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.25, 0.42), armor);
      pad.position.set(sx * 0.47, 1.46, 0); root.add(pad);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.62, 0.2), suit);
      arm.position.set(sx * 0.47, 1.04, -0.08); root.add(arm);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.72, 0.28), suit);
      leg.position.set(sx * 0.2, 0.42, 0.02); root.add(leg);
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.24, 0.4), dark);
      boot.position.set(sx * 0.2, 0.14, -0.05); root.add(boot);
    }
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.5, 0.24), dark);
    pack.position.set(0, 1.22, 0.32); root.add(pack);

    // 武器（默认朝 -Z，右侧）
    const gun = new THREE.Group();
    const gunBody = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 0.86), dark);
    gunBody.position.set(0, 0, -0.25); gun.add(gunBody);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.55, 10), armor);
    barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.02, -0.86); gun.add(barrel);
    const glow = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.3), accent);
    glow.position.set(0, 0.09, -0.22); gun.add(glow);
    gun.position.set(0.36, 1.26, -0.34);
    root.add(gun);
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.02, -1.15);
    gun.add(muzzle);
    this.playerMuzzle = muzzle;

    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.52, 24),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.018; root.add(shadow);

    root.position.copy(this.playerPos);
    this.scene.add(root);
    this.playerRoot = root;
  }

  protected updatePlayer(dt: number): void {
    const look=this.input.consumeLook();
    this.cameraCtrl.lookSensitivityMultiplier=getLookSensitivityMultiplier(this.input.touch?'touch':'mouse');
    this.cameraCtrl.addLook(look.x,look.y,this.input.touch);
    const {forward,right}=this.cameraCtrl.getFrame(),axis=this.input.moveAxis;
    let mx=forward.x*(-axis.y)+right.x*axis.x,mz=forward.z*(-axis.y)+right.z*axis.x;
    const mLen=Math.hypot(mx,mz);if(mLen>1){mx/=mLen;mz/=mLen;}
    const speed=this.opts.systems?.moveSpeed?.()??PLAYER_MOVE_SPEED;
    if(this.playerView){
      const dir=this.playerView.control(dt,this.input.binding.input,this.cameraCtrl.getFrame(),speed);
      mx=dir.x;mz=dir.y;
    }
    const damp = 1 - Math.exp(-dt * 14);
    this.playerVel.x += (mx * speed - this.playerVel.x) * damp;
    this.playerVel.z += (mz * speed - this.playerVel.z) * damp;
    this.playerPos.x += this.playerVel.x * dt;
    this.playerPos.z += this.playerVel.z * dt;
    this.resolveCircle(this.playerPos, 0.46);
    this.playerPos.x = clamp(this.playerPos.x, -this.halfX + 0.7, this.halfX - 0.7);
    this.playerPos.z = clamp(this.playerPos.z, -this.halfZ + 0.7, this.halfZ - 0.7);
    this.playerPos.y = this.groundHeightAt(this.playerPos.x, this.playerPos.z)+(this.playerView?.jumpHeight??0);

    const speedNow = Math.hypot(this.playerVel.x, this.playerVel.z);
    this.walkPhase += dt * (speedNow > 0.2 ? 3.6 + speedNow * 1.1 : 0);
    this.recoil = Math.max(0, this.recoil - dt * 8);
    this.playerRoot.position.set(this.playerPos.x, this.playerPos.y + Math.abs(Math.sin(this.walkPhase)) * 0.035, this.playerPos.z);
    this.playerRoot.rotation.y = -this.yaw;
    this.playerRoot.rotation.x = -this.pitch * 0.18 + this.recoil * 0.05;
    this.playerRoot.children.forEach((child, idx) => {
      if (idx >= 8 && idx <= 13) child.rotation.x = speedNow > 0.2 ? Math.sin(this.walkPhase + (idx % 2 ? Math.PI : 0)) * 0.32 : 0;
    });
  }

  protected updateCamera(dt:number):void{
    if(this.cameraLastPosition.distanceToSquared(this.playerPos)>25)this.cameraCtrl.snapTo(this.playerPos.x,this.playerPos.y,this.playerPos.z);
    this.cameraLastPosition.copy(this.playerPos);
    this.cameraCtrl.update(dt,{x:0,y:0},this.frameZoom,{x:this.playerPos.x,y:0,z:this.playerPos.z,height:this.playerPos.y-(this.playerView?.jumpHeight??0),jump:this.playerView?.jumpHeight??0},Math.hypot(this.playerVel.x,this.playerVel.z)>.2);
    this.frameZoom=0;
    this.camera.updateMatrixWorld();
  }

  protected tryUseSelectedConsumable():boolean{
    const sys=this.opts.systems;
    if(!this.input.attackHeld||!sys?.isSelectedConsumable?.())return false;
    if(this.input.attackPressed)sys.useSelectedItem();return true;
  }
  protected updateCombat(dt: number): void {
    this.score.step(dt);
    if (this.ended) return;
    if(this.input.consumePlace())this.opts.systems?.cancelQuickSlot?.();
    if(this.tryUseSelectedConsumable())return;
    if (this.input.attackHeld && this.score.ready) {
      const stats = this.stats();
      if (this.score.fire(stats)) this.castPlayerShot(stats);
    }
  }

  /** 从当前准星射线找出最近的可命中目标（子空间可复用，用于把普通子弹与方块挖掘分流）。 */
  protected findShotTarget(solidDist: number): { target: ArenaTarget; hit: ArenaHit } | null {
    let bestTarget: ArenaTarget | null = null;
    let bestHit: ArenaHit | null = null;
    for (const target of this.targets) {
      if (!target.active) continue;
      const hit = target.hitTest(this.raycaster, solidDist);
      if (hit && hit.distance < solidDist && (!bestHit || hit.distance < bestHit.distance)) {
        bestHit = hit; bestTarget = target;
      }
    }
    return bestTarget && bestHit ? { target: bestTarget, hit: bestHit } : null;
  }

  protected castPlayerShot(stats: TrialStats): void {
    this.camera.getWorldDirection(this.tmpV);
    const origin = this.tmpV2.copy(this.camera.position);
    const dir = this.tmpV.clone().normalize();
    this.raycaster.set(origin, dir);
    this.raycaster.far = 90;

    let solidDist = this.rayArenaDistance(origin, dir, 70);
    for (const c of this.colliders) {
      const t = this.rayBoxDistance(origin, dir, c);
      if (t !== null && t < solidDist) solidDist = t;
    }

    const found = this.findShotTarget(solidDist);
    const bestTarget = found?.target ?? null;
    const bestHit = found?.hit ?? null;

    const muzzle = this.playerMuzzle.getWorldPosition(new THREE.Vector3());
    if (bestTarget && bestHit) {
      const knockable = bestTarget.canKnock();
      const res = this.score.hit(stats, knockable);
      bestTarget.onHit(res.amount, res.knock, bestHit.point, dir);
      this.spawnTracer(muzzle, bestHit.point, 0xffe07a);
      this.spawnImpact(bestHit.point, 0xffe07a);
      this.setCrosshairHit();
      this.addFloat(`${res.amount}${res.knock ? ' 击倒' : ''}`, bestHit.point, res.knock ? 'knock' : '');
      this.onTargetHit(bestTarget, res, bestHit.point);
    } else {
      const end = origin.clone().addScaledVector(dir, solidDist);
      this.spawnTracer(muzzle, end, 0x8fdfff);
      if (solidDist < 69) this.spawnImpact(end, 0x9fc7e8);
    }
    this.recoil = 1;
  }

  protected rayArenaDistance(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): number {
    let best = maxDist;
    // 地面
    if (dir.y < -1e-5) {
      const t = -origin.y / dir.y;
      if (t > 0 && t < best) best = t;
    }
    const planes: Array<[number, number]> = [
      [dir.x, this.halfX - origin.x], [-dir.x, this.halfX + origin.x],
      [dir.z, this.halfZ - origin.z], [-dir.z, this.halfZ + origin.z],
    ];
    for (const [d, dist] of planes) {
      if (d > 1e-6) {
        const t = dist / d;
        if (t > 0 && t < best) best = t;
      }
    }
    return best;
  }

  protected rayBoxDistance(origin: THREE.Vector3, dir: THREE.Vector3, c: ArenaCollider): number | null {
    let tmin = 0, tmax = Infinity;
    const axes: Array<[number, number, number, number]> = [
      [origin.x, dir.x, c.minX, c.maxX],
      [origin.y, dir.y, 0, c.height],
      [origin.z, dir.z, c.minZ, c.maxZ],
    ];
    for (const [o, d, lo, hi] of axes) {
      if (Math.abs(d) < 1e-7) {
        if (o < lo || o > hi) return null;
      } else {
        let t1 = (lo - o) / d, t2 = (hi - o) / d;
        if (t1 > t2) [t1, t2] = [t2, t1];
        tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
        if (tmin > tmax) return null;
      }
    }
    return tmin >= 0 ? tmin : (tmax >= 0 ? 0 : null);
  }

  protected damagePlayer(amount: number, fromX: number, fromZ: number): void {
    if (this.ended) return;
    this.playerHp = Math.max(0, this.playerHp - amount);
    this.hurtT = 0.32;
    this.vignette?.classList.add('on');
    const dx = this.playerPos.x - fromX, dz = this.playerPos.z - fromZ;
    const len = Math.hypot(dx, dz) || 1;
    this.playerVel.x += dx / len * 3.2;
    this.playerVel.z += dz / len * 3.2;
    if (this.playerHp <= 0) {
      this.ended = true;
      this.onPlayerDefeated();
    }
  }

  protected endWithHost(score: number, detail: string, outcome: 'win' | 'lose'): void {
    this.host.finish(score, detail, outcome);
  }

  // ---------- 碰撞 ----------
  protected resolveCircle(pos: THREE.Vector3, radius: number): void {
    for (let pass = 0; pass < 2; pass++) {
      for (const c of this.colliders) {
        const cx = clamp(pos.x, c.minX, c.maxX), cz = clamp(pos.z, c.minZ, c.maxZ);
        let dx = pos.x - cx, dz = pos.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2), push = radius - d;
          pos.x += (dx / d) * push; pos.z += (dz / d) * push;
        } else {
          const l = pos.x - c.minX, r = c.maxX - pos.x, t = pos.z - c.minZ, b = c.maxZ - pos.z;
          const m = Math.min(l, r, t, b);
          if (m === l) pos.x = c.minX - radius;
          else if (m === r) pos.x = c.maxX + radius;
          else if (m === t) pos.z = c.minZ - radius;
          else pos.z = c.maxZ + radius;
        }
      }
    }
  }

  protected isObstacle(x: number, z: number, radius: number): boolean {
    for (const c of this.colliders) {
      const cx = clamp(x, c.minX, c.maxX), cz = clamp(z, c.minZ, c.maxZ);
      if ((x - cx) ** 2 + (z - cz) ** 2 < radius * radius) return true;
    }
    return x < -this.halfX + radius || x > this.halfX - radius || z < -this.halfZ + radius || z > this.halfZ - radius;
  }

  // ---------- HUD / 特效 ----------
  private buildHud(root: HTMLElement): void {
    const hud = document.createElement('div');
    hud.className = 'bf-hud';
    // Diagnostics only; real game uses its already mounted widgets.
    if(!this.opts.systems?.presentHud){
      const cross=document.createElement('div');cross.className='bf-crosshair';hud.appendChild(cross);
      const vig=document.createElement('div');vig.className='bf-hit-vignette';hud.appendChild(vig);
      this.crosshair=cross;this.vignette=vig;
    }
    this.hudEl = hud;
    this.buildHudPanels(hud);
    if (this.opts.systems&&!this.opts.systems.presentHud) {
      const bar = document.createElement('div');
      bar.className = 'bf-quickbar';
      for (let i = 0; i < 6; i++) {
        const slot = document.createElement('div');
        slot.className = 'bf-qslot empty';
        slot.innerHTML = `<small>${i + 1}</small><b>空</b><i></i>`;
        bar.appendChild(slot);
        this.quickSlotEls.push(slot);
      }
      hud.appendChild(bar);
      this.quickBarEl = bar;
    }
    root.appendChild(hud);
  }

  protected setCrosshairHit(): void {
    this.crosshair?.classList.add('hit');
    this.hitCrossT = 0.12;
  }

  protected addFloat(text: string, world: THREE.Vector3, cls: string): void {
    if(this.opts.systems?.floatingText){
      const p=world.clone().project(this.camera);
      this.opts.systems.floatingText((p.x+1)*innerWidth/2,(1-p.y)*innerHeight/2,text,cls);return;
    }
    const el = document.createElement('div');
    el.className = `bf-float ${cls}`;
    el.textContent = text;
    this.hudEl.appendChild(el);
    this.floats.push({ el, world: world.clone(), age: 0, life: 0.82, rise: 0.95 + Math.random() * 0.3 });
  }

  private clearFloats(): void {
    for (const f of this.floats) f.el.remove();
    this.floats.length = 0;
  }

  private projectToScreen(world: THREE.Vector3): { x: number; y: number; visible: boolean } {
    const v = this.tmpV.copy(world).project(this.camera);
    return {
      x: (v.x + 1) * 0.5 * window.innerWidth,
      y: (1 - v.y) * 0.5 * window.innerHeight,
      visible: v.z > -1 && v.z < 1,
    };
  }

  private clearTracers(): void {
    for (const t of this.tracers) {
      this.scene.remove(t.line);
      t.line.geometry.dispose();
      (t.line.material as THREE.Material).dispose();
    }
    this.tracers.length = 0;
  }

  protected spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color: number): void {
    const geo = new THREE.BufferGeometry().setFromPoints([from.clone(), to.clone()]);
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    this.scene.add(line);
    this.tracers.push({ line, age: 0, life: 0.085 });
  }

  protected spawnImpact(point: THREE.Vector3, color: number): void {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.08, 0.2, 16),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
    );
    ring.position.copy(point);
    ring.lookAt(this.camera.position);
    this.scene.add(ring);
    this.tracers.push({ line: ring as unknown as THREE.Line, age: 0, life: 0.14 });
  }

  private updateFx(dt: number): void {
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i]!;
      t.age += dt;
      const mat = t.line.material as THREE.Material & { opacity?: number };
      if (mat.opacity !== undefined) mat.opacity = Math.max(0, 0.95 * (1 - t.age / t.life));
      if (t.age >= t.life) {
        this.scene.remove(t.line);
        t.line.geometry.dispose();
        (t.line.material as THREE.Material).dispose();
        this.tracers.splice(i, 1);
      }
    }
    if (this.hitCrossT > 0) {
      this.hitCrossT -= dt;
      if (this.hitCrossT <= 0) this.crosshair?.classList.remove('hit');
    }
    if (this.hurtT > 0) {
      this.hurtT -= dt;
      if (this.hurtT <= 0) this.vignette?.classList.remove('on');
    }
    for (let i = this.floats.length - 1; i >= 0; i--) {
      const f = this.floats[i]!;
      f.age += dt;
      if (f.age >= f.life) {
        f.el.remove(); this.floats.splice(i, 1); continue;
      }
      const u = f.age / f.life;
      const p = this.projectToScreen(f.world);
      f.el.style.transform = `translate(${p.x}px, ${p.y - f.rise * 56 * Math.sqrt(u)}px) translate(-50%,-100%) scale(${1 + 0.28 * (1 - u)})`;
      f.el.style.opacity = String(p.visible ? Math.min(1, (1 - u) * 3) : 0);
    }
  }
}
