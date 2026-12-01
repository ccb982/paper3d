import * as THREE from 'three';

export interface TrainingFrame {
  t: number;
  p: number[];
  fzL: number;
  fzR: number;
  fall: number;
  reason?: string;
}

export interface TrainingTrajectory {
  time?: string;
  gen: number;
  total: number;
  score: number | null;
  candidate?: number;
  pop?: number;
  alive?: number;
  handoffT?: number;
  fallT?: number;
  reason?: string;
  keys: string[];
  frames: TrainingFrame[];
}

const LEFT = 0x2f6f9f;
const RIGHT = 0xb4331f;
const CENTER = 0x1c1f24;

const BONES: Array<[string, string, number]> = [
  ['torso', 'neck', CENTER],
  ['neck', 'head', CENTER],
  ['neck', 'shoulder_l', LEFT],
  ['shoulder_l', 'elbow_l', LEFT],
  ['elbow_l', 'hand_l', LEFT],
  ['neck', 'shoulder_r', RIGHT],
  ['shoulder_r', 'elbow_r', RIGHT],
  ['elbow_r', 'hand_r', RIGHT],
  ['torso', 'hip_l', LEFT],
  ['hip_l', 'knee_l', LEFT],
  ['knee_l', 'ankle_l', LEFT],
  ['ankle_l', 'toe_l', 0x1f9d55],
  ['torso', 'hip_r', RIGHT],
  ['hip_r', 'knee_r', RIGHT],
  ['knee_r', 'ankle_r', RIGHT],
  ['ankle_r', 'toe_r', 0xd08a1e],
];

const pointColor = (name: string): number => {
  if (name.endsWith('_l')) return LEFT;
  if (name.endsWith('_r')) return RIGHT;
  return CENTER;
};

export class TrainingReplay {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.05, 30);
  private readonly root = new THREE.Group();
  private readonly lines: THREE.LineSegments;
  private readonly boneMeshes: Array<{ mesh: THREE.Mesh; a: string; b: string }> = [];
  private readonly yAxis = new THREE.Vector3(0, 1, 0);
  private readonly points: THREE.Points;
  private readonly headDot: THREE.Mesh;
  private readonly linePos: Float32Array;
  private readonly lineCol: Float32Array;
  private pointPos: Float32Array;
  private pointCol: Float32Array;
  private keys: string[] = [];
  private frames: TrainingFrame[] = [];
  private started = 0;
  private duration = 0;
  private yaw = 0.62;
  private pitch = 0.18;
  private target = new THREE.Vector3(0, 0.85, 0);
  private readonly onPointerDown = (e: PointerEvent): void => {
    this.dragX = e.clientX;
    this.dragY = e.clientY;
    this.dragging = e.button === 0;
    this.canvas.setPointerCapture?.(e.pointerId);
  };
  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.yaw -= (e.clientX - this.dragX) * 0.008;
    this.pitch = Math.max(-0.45, Math.min(0.9, this.pitch + (e.clientY - this.dragY) * 0.006));
    this.dragX = e.clientX;
    this.dragY = e.clientY;
    this.updateCamera();
  };
  private readonly onPointerUp = (e: PointerEvent): void => {
    this.dragging = false;
    this.canvas.releasePointerCapture?.(e.pointerId);
  };
  private dragging = false;
  private dragX = 0;
  private dragY = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0xf8fafc, 0);
    this.scene.add(this.root);

    const grid = new THREE.GridHelper(3.2, 16, 0xb8c2cc, 0xd6dbe1);
    grid.position.y = 0;
    this.scene.add(grid);

    const axis = new THREE.AxesHelper(0.35);
    axis.position.set(-0.65, 0.002, 0.65);
    this.scene.add(axis);

    const lineGeo = new THREE.BufferGeometry();
    this.linePos = new Float32Array(BONES.length * 2 * 3);
    this.lineCol = new Float32Array(BONES.length * 2 * 3);
    lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3));
    lineGeo.setAttribute('color', new THREE.BufferAttribute(this.lineCol, 3));
    this.lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ vertexColors: true }));
    this.lines.visible = false;
    this.root.add(this.lines);

    const boneGeo = new THREE.CylinderGeometry(0.018, 0.018, 1, 8);
    for (const [a, b, color] of BONES) {
      const mesh = new THREE.Mesh(boneGeo, new THREE.MeshBasicMaterial({ color }));
      mesh.visible = false;
      this.root.add(mesh);
      this.boneMeshes.push({ mesh, a, b });
    }

    const pointGeo = new THREE.BufferGeometry();
    this.pointPos = new Float32Array(0);
    this.pointCol = new Float32Array(0);
    this.points = new THREE.Points(pointGeo, new THREE.PointsMaterial({ size: 0.035, vertexColors: true, sizeAttenuation: true }));
    this.root.add(this.points);

    this.headDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x1c1f24 }),
    );
    this.headDot.visible = false;
    this.root.add(this.headDot);

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    this.updateCamera();
    this.resize();
  }

  setTrajectory(traj: TrainingTrajectory | null): void {
    this.keys = traj?.keys ?? [];
    this.frames = traj?.frames ?? [];
    this.started = performance.now();
    this.duration = this.frames.length > 1
      ? Math.max(0.001, this.frames[this.frames.length - 1]!.t - this.frames[0]!.t)
      : 0;
    this.rebuildPoints();
    this.fitCamera();
  }

  current(now: number): { t: number; duration: number; fall: number; reason: string } {
    if (!this.frames.length) return { t: 0, duration: 0, fall: -1, reason: '' };
    const phase = ((now - this.started) / 1000) % (this.duration + 0.75);
    const t = this.frames[0]!.t + Math.min(this.duration, phase);
    let f = this.frames[0]!;
    for (const fr of this.frames) { if (fr.t > t) break; f = fr; }
    return { t, duration: this.duration, fall: f.fall, reason: f.reason ?? '' };
  }

  progress(now: number): number {
    if (!this.frames.length || this.duration <= 0) return 0;
    return Math.max(0, Math.min(1, (this.current(now).t - this.frames[0]!.t) / this.duration));
  }

  render(now: number): void {
    this.resize();
    if (!this.frames.length || !this.keys.length) {
      this.headDot.visible = false;
      this.lines.visible = false;
      this.points.visible = false;
      for (const b of this.boneMeshes) b.mesh.visible = false;
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.lines.visible = false;
    this.points.visible = true;
    const phase = ((now - this.started) / 1000) % (this.duration + 0.75);
    const t = this.frames[0]!.t + Math.min(this.duration, phase);
    let fi = 0;
    while (fi + 1 < this.frames.length && this.frames[fi + 1]!.t <= t) fi++;
    const f0 = this.frames[fi]!;
    const f1 = this.frames[Math.min(fi + 1, this.frames.length - 1)]!;
    const span = Math.max(1e-9, f1.t - f0.t);
    const a = Math.max(0, Math.min(1, (t - f0.t) / span));
    this.updateFrame(f0, f1, a);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.renderer.dispose();
  }

  private updateFrame(f0: TrainingFrame, f1: TrainingFrame, a: number): void {
    const stride0 = f0.p.length >= this.keys.length * 3 ? 3 : 2;
    const stride1 = f1.p.length >= this.keys.length * 3 ? 3 : 2;
    const get = (f: TrainingFrame, stride: number, i: number): [number, number, number] => {
      const o = i * stride;
      return [f.p[o] ?? 0, f.p[o + 1] ?? 0, stride === 3 ? (f.p[o + 2] ?? 0) : 0];
    };
    const pos = new Map<string, [number, number, number]>();
    this.keys.forEach((k, i) => {
      const p0 = get(f0, stride0, i);
      const p1 = get(f1, stride1, i);
      pos.set(k, [
        p0[0] + (p1[0] - p0[0]) * a,
        p0[1] + (p1[1] - p0[1]) * a,
        p0[2] + (p1[2] - p0[2]) * a,
      ]);
    });
    const dir = new THREE.Vector3();
    const mid = new THREE.Vector3();
    for (const bone of this.boneMeshes) {
      const pa = pos.get(bone.a);
      const pb = pos.get(bone.b);
      if (!pa || !pb) { bone.mesh.visible = false; continue; }
      dir.set(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
      const len = dir.length();
      if (len < 1e-5) { bone.mesh.visible = false; continue; }
      mid.set((pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2);
      bone.mesh.position.copy(mid);
      bone.mesh.quaternion.setFromUnitVectors(this.yAxis, dir.multiplyScalar(1 / len));
      bone.mesh.scale.set(1, len, 1);
      bone.mesh.visible = true;
    }
    let w = 0;
    for (const [aName, bName, color] of BONES) {
      const pa = pos.get(aName);
      const pb = pos.get(bName);
      if (!pa || !pb) { w += 6; continue; }
      this.linePos[w++] = pa[0]; this.linePos[w++] = pa[1]; this.linePos[w++] = pa[2];
      this.linePos[w++] = pb[0]; this.linePos[w++] = pb[1]; this.linePos[w++] = pb[2];
      const c = new THREE.Color(color);
      for (let k = 0; k < 2; k++) {
        this.lineCol[w - 6 + k * 3] = c.r;
        this.lineCol[w - 5 + k * 3] = c.g;
        this.lineCol[w - 4 + k * 3] = c.b;
      }
    }
    const lineGeo = this.lines.geometry;
    lineGeo.attributes.position!.needsUpdate = true;
    lineGeo.attributes.color!.needsUpdate = true;

    this.keys.forEach((k, i) => {
      const p = pos.get(k);
      if (!p) return;
      this.pointPos[i * 3] = p[0];
      this.pointPos[i * 3 + 1] = p[1];
      this.pointPos[i * 3 + 2] = p[2];
      const c = new THREE.Color(pointColor(k));
      this.pointCol[i * 3] = c.r;
      this.pointCol[i * 3 + 1] = c.g;
      this.pointCol[i * 3 + 2] = c.b;
    });
    const pointGeo = this.points.geometry;
    pointGeo.attributes.position!.needsUpdate = true;
    pointGeo.attributes.color!.needsUpdate = true;

    const head = pos.get('head');
    this.headDot.visible = !!head;
    if (head) this.headDot.position.set(head[0], head[1], head[2]);
  }

  private rebuildPoints(): void {
    const count = Math.max(1, this.keys.length);
    const geo = this.points.geometry;
    this.pointPos = new Float32Array(count * 3);
    this.pointCol = new Float32Array(count * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pointPos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.pointCol, 3));
  }

  private fitCamera(): void {
    if (!this.frames.length || !this.keys.length) {
      this.target.set(0, 0.85, 0);
      this.updateCamera();
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const f of this.frames) {
      const stride = f.p.length >= this.keys.length * 3 ? 3 : 2;
      for (let i = 0; i < this.keys.length; i++) {
        const x = f.p[i * stride] ?? 0;
        const y = f.p[i * stride + 1] ?? 0;
        const z = stride === 3 ? (f.p[i * stride + 2] ?? 0) : 0;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
    }
    if (!Number.isFinite(minX)) return;
    this.target.set((minX + maxX) / 2, Math.max(0.45, (minY + maxY) / 2), (minZ + maxZ) / 2);
    this.updateCamera(Math.max(2.6, (maxY - minY) * 2.4));
  }

  private updateCamera(distance = 3.1): void {
    const d = distance;
    const x = this.target.x + d * Math.cos(this.pitch) * Math.sin(this.yaw);
    const z = this.target.z + d * Math.cos(this.pitch) * Math.cos(this.yaw);
    const y = this.target.y + d * Math.sin(this.pitch);
    this.camera.position.set(x, y, z);
    this.camera.lookAt(this.target);
  }

  private resize(): void {
    const w = this.canvas.clientWidth || 560;
    const h = this.canvas.clientHeight || 220;
    if (this.canvas.width !== Math.round(w * this.renderer.getPixelRatio()) || this.canvas.height !== Math.round(h * this.renderer.getPixelRatio())) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
    }
  }
}
