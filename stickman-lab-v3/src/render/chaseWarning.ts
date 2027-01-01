import * as THREE from 'three';
import type { DashMotion } from '../core/chase/dashMotion';
import type { Flight } from '../core/chase/flight';
import { ATTACK_SPECS } from '../core/combat/combatArena';

const segments = 80;
const material = (color: number, opacity: number) => new THREE.MeshBasicMaterial({
  color, opacity, transparent: true, side: THREE.DoubleSide, depthWrite: false,
});
function circle(inner: number, outer: number, color: number, opacity: number) {
  const mesh = new THREE.Mesh(new THREE.RingGeometry(inner, outer, segments), material(color, opacity));
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 24;
  return mesh;
}

/** 蓄力环与技能使用同一时钟。红色走廊只在冲刺锁定之后出现，不随玩家移动。 */
export class ChaseWarning {
  private readonly root = new THREE.Group();
  private readonly base = circle(0, 0.67, 0x172338, 0.18);
  private readonly track = circle(0.60, 0.67, 0xfff7dd, 0.38);
  private readonly fill = circle(0.60, 0.67, 0xffad30, 0.95);
  private readonly landing = circle(0.46, 0.55, 0xff9933, 0.96);
  private readonly lane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material(0xfe4128, 0.32));
  private readonly arrow = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.36, 3), material(0xffcf50, 0.95));

  constructor(scene: THREE.Scene) {
    this.root.name = 'chase-warning';
    this.root.visible = this.landing.visible = false;
    this.fill.position.y = 0.006;
    this.fill.renderOrder = 25;
    this.arrow.rotation.z = -Math.PI / 2;
    this.arrow.scale.set(1, 1, 0.025);
    this.arrow.renderOrder = 26;
    this.lane.rotation.x = -Math.PI / 2;
    this.lane.renderOrder = 23;
    this.root.add(this.base, this.track, this.fill, this.lane, this.arrow);
    scene.add(this.root, this.landing);
  }

  update(dash: DashMotion | null, jump: Flight | null, floor: number): void {
    const leap = jump && jump.action.kind !== 'turn' ? jump : null;
    this.landing.visible = !!leap && leap.phase !== 'land' && leap.phase !== 'settle';
    if (leap) {
      const p = leap.to;
      this.landing.position.set(p.x, p.y + 0.038, p.z);
      this.landing.scale.setScalar(1 + 0.08 * Math.cos(10 * leap.elapsed));
    }
    const charging = !!leap && leap.elapsed < leap.timing.windup;
    const active = dash && !['brake', 'settle', 'ended'].includes(dash.phase) ? dash : null;
    this.root.visible = !!active || charging;
    if (!this.root.visible) return;
    const warning = active?.warning;
    const locked = !!warning?.locked;
    const at = active ?? leap!.from;
    const color = locked ? 0xff4122 : active ? 0xffad30 : 0xff8c20;
    this.root.position.set(at.x, floor + 0.029, at.z);
    this.root.rotation.y = active?.yaw ?? leap!.action.endYaw;
    const progress = warning?.progress ?? leap!.elapsed / leap!.timing.windup;
    this.fill.geometry.setDrawRange(0, 6 * Math.round(progress * segments));
    this.fill.material.color.setHex(color);
    this.arrow.material.color.setHex(color);
    this.arrow.position.set(0.84, 0.015, 0);
    this.lane.visible = locked;
    if (locked) {
      const length = warning!.distance;
      this.lane.scale.set(length, ATTACK_SPECS.dashImpact.areaRadius * 2, 1);
      this.lane.position.set(length * 0.5, 0, 0);
      this.lane.material.opacity = 0.22 + 0.28 * progress;
    }
  }
}
