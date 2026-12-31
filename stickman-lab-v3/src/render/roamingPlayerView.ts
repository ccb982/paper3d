import * as THREE from 'three';

export interface ActorAnimState {
  x: number; z: number; groundY: number; lift: number; facing: number;
  kind: 'idle' | 'squat' | 'walk' | 'dash' | 'jump'; squatAmount: number;
}
export interface ActorViewOptions {
  label?: string; modelScale?: number;
  primary?: number; secondary?: number; accent?: number; skin?: number; shoe?: number; cap?: number; labelBorder?: number;
}

/** 橙色巡游玩家可视模型（worldScale 后约 0.6m 高；标签保持可读）。 */
export class RoamingPlayerView {
  readonly group = new THREE.Group();
  private readonly rig = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly shadow: THREE.Mesh;
  private readonly label: THREE.Sprite;
  private readonly mats: THREE.Material[] = [];
  private readonly texes: THREE.Texture[] = [];
  private readonly modelScale: number;
  private time = 0;

  constructor(opts: ActorViewOptions = {}) {
    this.modelScale = Math.max(0.05, opts.modelScale ?? 1);
    this.group.name = 'roaming-player';
    this.group.userData.modelScale = this.modelScale;
    const mat = (color: number): THREE.MeshLambertMaterial => {
      const m = new THREE.MeshLambertMaterial({ color }); this.mats.push(m); return m;
    };
    const primary = mat(opts.primary ?? 0xff7a1a), secondary = mat(opts.secondary ?? 0x1e3a8a);
    const skin = mat(opts.skin ?? 0xf3c99b), shoe = mat(opts.shoe ?? 0xf8fafc);
    const accent = mat(opts.accent ?? 0x22d3ee), cap = mat(opts.cap ?? 0x0f172a);

    this.shadow = new THREE.Mesh(new THREE.CircleGeometry(0.34, 20), new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.28, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2; this.shadow.position.y = 0.04;
    this.group.add(this.shadow, this.rig);

    for (const [pivot, sx] of [[this.legL, -0.14], [this.legR, 0.14]] as const) {
      pivot.position.set(sx, 0.82, 0);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.075, 0.7, 10), secondary);
      leg.position.y = -0.35; pivot.add(leg);
      const s = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.11, 0.3), shoe);
      s.position.set(0, -0.74, 0.07); pivot.add(s);
      this.rig.add(pivot);
    }
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.4, 4, 10), primary);
    torso.position.y = 1.12; this.rig.add(torso);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.12, 0.05), accent);
    stripe.position.set(0, 1.19, 0.21); this.rig.add(stripe);
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.38, 0.16), cap);
    pack.position.set(0, 1.12, -0.25); this.rig.add(pack);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), skin);
    head.position.y = 1.57; this.rig.add(head);
    const hat = new THREE.Mesh(new THREE.SphereGeometry(0.185, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), primary);
    hat.position.y = 1.61; this.rig.add(hat);
    for (const [pivot, sx] of [[this.armL, -0.29], [this.armR, 0.29]] as const) {
      pivot.position.set(sx, 1.32, 0);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.06, 0.56, 8), primary);
      arm.position.y = -0.28; pivot.add(arm);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), skin);
      hand.position.y = -0.59; pivot.add(hand);
      this.rig.add(pivot);
    }

    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 72;
    const g = cv.getContext('2d')!;
    g.fillStyle = 'rgba(15,23,42,0.84)';
    g.beginPath(); g.roundRect(8, 8, 240, 56, 16); g.fill();
    g.strokeStyle = '#' + (opts.labelBorder ?? 0xfb923c).toString(16).padStart(6, '0');
    g.lineWidth = 5; g.stroke();
    g.fillStyle = '#fff7ed'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 30px system-ui, "Segoe UI", sans-serif';
    g.fillText(opts.label ?? '巡游玩家', 128, 37);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; this.texes.push(tex);
    const sm = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    this.mats.push(sm);
    const label = new THREE.Sprite(sm);
    const pop = Math.max(0.55, Math.min(1.3, this.modelScale * 1.6));
    label.position.set(0, 2.08 * this.modelScale + 0.22, 0);
    label.scale.set(1.1 * pop, 0.31 * pop, 1);
    label.renderOrder = 996;
    this.label = label;
    this.group.add(label);
  }

  sync(s: ActorAnimState, dt: number): void {
    this.time += Math.min(0.05, Math.max(0, dt));
    this.group.position.set(s.x, s.groundY, s.z);
    this.group.rotation.y = s.facing;
    const t = this.time;
    let bob = 0, lean = 0, legL = 0, legR = 0, armL = 0, armR = 0, scaleY = 1, drop = 0;
    if (s.kind === 'walk') {
      const ph = t * 9.5;
      legL = Math.sin(ph) * 0.68; legR = -legL;
      armL = -Math.sin(ph) * 0.55; armR = -armL;
      bob = Math.abs(Math.sin(ph)) * 0.045; lean = 0.08;
    } else if (s.kind === 'dash') {
      legL = 0.55; legR = -0.5; armL = 0.95; armR = 0.95; lean = 0.42; drop = 0.06; bob = 0.02 * Math.sin(t * 26);
    } else if (s.kind === 'squat') {
      const q = s.squatAmount;
      legL = -0.5 * q; legR = 0.5 * q; armL = -0.9 * q; armR = -0.9 * q;
      scaleY = 1 - 0.2 * q; drop = -0.06 * q;
    } else if (s.kind === 'jump') {
      legL = s.lift > 0.1 ? 0.5 : -0.35; legR = s.lift > 0.1 ? -0.3 : 0.35;
      armL = -1.95; armR = -1.95; lean = s.lift > 0.1 ? -0.08 : 0.18;
    } else {
      bob = Math.sin(t * 2.2) * 0.012;
      armL = Math.sin(t * 2.2) * 0.05; armR = -armL;
    }
    this.legL.rotation.x = legL; this.legR.rotation.x = legR;
    this.armL.rotation.x = armL; this.armR.rotation.x = armR;
    const ms = this.modelScale;
    this.rig.position.y = s.lift + (bob + drop) * ms;
    this.rig.rotation.x = lean;
    this.rig.scale.set(ms, ms * scaleY, ms);
    this.label.position.y = 2.08 * ms + 0.22 + s.lift;
    const k = 1 / (1 + s.lift * 0.55);
    this.shadow.scale.setScalar(ms * Math.max(0.35, k));
    (this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.28 * Math.max(0.25, k);
  }

  dispose(): void {
    this.group.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    for (const m of this.mats) m.dispose();
    for (const t of this.texes) t.dispose();
    this.group.removeFromParent();
  }
}
