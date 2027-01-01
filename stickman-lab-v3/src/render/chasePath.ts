import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { ChaseDirector } from '../core/chase/chaseDirector';
import type { ChasePoint } from '../core/chase/chaseTypes';
import type { RouteTerrain } from '../core/movement/routePlanner';
import { distance, pointAt } from '../core/chase/groundSupport';
import { jumpPoint } from '../core/chase/jumpRoute';

const CAPACITY = 320;

/** 固定屏幕线宽，暗色描边让路径在水面和浅色地块上都可读。复用顶点缓冲区。 */
class Stroke {
  private readonly geometry = new LineSegmentsGeometry().setPositions(new Float32Array(CAPACITY * 6));
  private readonly start = this.geometry.getAttribute('instanceStart');
  private readonly end = this.geometry.getAttribute('instanceEnd');
  private count = 0;

  constructor(root: THREE.Group, color: number, width: number, order: number) {
    for (const border of [true, false]) {
      const line = new LineSegments2(this.geometry, new LineMaterial({
        color: border ? 0x102333 : color, linewidth: width + (border ? 2.5 : 0),
        transparent: true, opacity: border ? 0.72 : 1, depthTest: false, depthWrite: false,
      }));
      line.renderOrder = order + (border ? 0 : 1);
      line.frustumCulled = false;
      root.add(line);
    }
    this.geometry.instanceCount = 0;
  }

  add(a: ChasePoint, b: ChasePoint): void {
    if (this.count === CAPACITY || distance(a, b) < 1e-6) return;
    this.start.setXYZ(this.count, a.x, a.y + 0.065, a.z);
    this.end.setXYZ(this.count++, b.x, b.y + 0.065, b.z);
  }

  flush(): number {
    const n = this.geometry.instanceCount = this.count;
    this.start.needsUpdate = this.end.needsUpdate = true;
    this.count = 0;
    return n;
  }
}

/** 只读已提交的一步和队尾起的待执行动作。虚线表达瞄准方向，不代表冲刺落点。 */
export class ChasePath {
  private readonly root = new THREE.Group();
  private readonly next = new Stroke(this.root, 0x28ebff, 4, 28);
  private readonly current = new Stroke(this.root, 0xffd248, 6, 30);
  private readonly aim = new Stroke(this.root, 0xff89cf, 2, 26);
  private readonly marker = new THREE.Mesh(new THREE.RingGeometry(0.15, 0.22, 32),
    new THREE.MeshBasicMaterial({ color: 0x28ebff, side: THREE.DoubleSide, transparent: true,
      depthTest: false, depthWrite: false }));
  private key = '';
  segments = 0;

  constructor(scene: THREE.Scene) {
    this.root.name = 'chase-algorithm-overlay';
    this.marker.rotation.x = -Math.PI / 2;
    this.marker.renderOrder = 32;
    this.root.add(this.marker);
    scene.add(this.root);
    this.clear();
  }

  clear(): void {
    this.root.visible = false;
    this.segments = 0;
    this.key = '';
  }

  update(terrain: RouteTerrain, snap: ReturnType<ChaseDirector['getSnapshot']>, origin: ChasePoint,
    lockedAim?: { x: number; z: number }): void {
    const d = snap.decision, target = snap.target;
    if (!d || !target || d.type === 'dash') { this.clear(); return; }
    const key = [d.actionId, d.type, snap.replanCount, snap.pending.length, lockedAim?.x, lockedAim?.z].join('/');
    if (key === this.key) return;
    this.root.visible = true;
    this.key = key;
    this.marker.visible = false;
    const orders = snap.pending.map(o => o.action).reverse();
    if (d.action) orders.unshift(d.action);
    let tip: ChasePoint | null = null;
    for (const a of orders) {
      if (a.kind === 'dash') break;
      if (a.kind === 'equip' || a.kind === 'attack') continue;
      const line = a === d.action ? this.current : this.next;
      let prev = a.from;
      if (a.kind === 'walk') {
        line.add(prev, a.to);
        tip = a.to;
      } else {
        for (let i = 1; i <= 48; i++) {
          const p = jumpPoint(a.from, a.to, a.arcHeight, i / 48);
          line.add(prev, p);
          prev = p;
        }
        tip = a.to;
      }
    }
    if (tip) {
      this.marker.visible = true;
      this.marker.position.set(tip.x, tip.y + 0.065, tip.z);
    }
    const end = lockedAim ?? d.aim ?? (snap.predicted?.ranged ? snap.predicted : target);
    const start = tip ?? origin;
    const n = Math.min(CAPACITY, Math.ceil(distance(start, end) / 0.32));
    const at = (t: number) => pointAt(terrain, start.x + (end.x - start.x) * t, start.z + (end.z - start.z) * t);
    if (distance(start, end) > 0.3) {
      for (let i = 0; i < n; i++) this.aim.add(at(i / n), at((i + 0.54) / n));
    }
    this.segments = this.current.flush() + this.next.flush() + this.aim.flush();
  }
}
