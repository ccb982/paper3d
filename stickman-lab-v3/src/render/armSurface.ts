import * as THREE from 'three';
import type { BodyDef, Skeleton } from '../core/skeleton';
interface ArmRig {
  sk: Skeleton;
  body: { indexByKey: Map<string, number> };
  bodies: readonly { translation(): THREE.Vector3Like; rotation(): THREE.QuaternionLike }[];
}
import { BOMB_RADIUS, PALM_CENTER_FRACTION } from '../core/combat/handPoses';

const fix = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
const identity = new THREE.Quaternion();

/** 显示层只滤波朝向，沿肩 → 肘 → 腕重新定位。独立滤各骨中心会在快速转动时拉开接缝。 */
export class ArmFrames {
  readonly bones: Array<{ p: THREE.Vector3; q: THREE.Quaternion }>;
  private readonly links: Array<{ parent: number; child: number; from: THREE.Vector3; to: THREE.Vector3 }> = [];
  private readonly tmp = new THREE.Vector3();
  private initialized = false;

  constructor(sk: Skeleton) {
    this.bones = sk.bodies.map(() => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() }));
    for (const part of ['shoulder', 'elbow', 'wrist']) {
      for (const j of sk.joints) {
        if (!j.name.startsWith(part + '_')) continue;
        this.links.push({
          parent: sk.bodies.findIndex(b => b.key === j.parentKey),
          child: sk.bodies.findIndex(b => b.key === j.childKey),
          from: new THREE.Vector3(...j.parentLocal), to: new THREE.Vector3(...j.childLocal),
        });
      }
    }
  }

  sync(world: ArmRig, alpha: number, chest?: { b: { segBody: number[] }; segT: Float64Array; qS?: Float64Array }): void {
    // 与躯干蒙皮共享同一帧的肩座，避免站起和侧倾时肩部跳动。
    if (chest?.qS) {
      for (let i = 0; i < chest.b.segBody.length; i++) {
        const frame = this.bones[chest.b.segBody[i]!]!;
        frame.p.fromArray(chest.segT, i * 3);
        frame.q.fromArray(chest.qS, i * 4);
      }
    }
    for (const link of this.links) {
      const a = this.bones[link.parent]!, b = this.bones[link.child]!;
      if (!chest?.qS && world.sk.bodies[link.child]!.key.startsWith('arm_')) {
        a.p.copy(world.bodies[link.parent]!.translation());
        a.q.copy(world.bodies[link.parent]!.rotation());
      }
      b.q.slerp(this.rotation.copy(world.bodies[link.child]!.rotation()).normalize(), this.initialized ? alpha : 1);
      b.p.copy(link.from).applyQuaternion(a.q).add(a.p).sub(this.tmp.copy(link.to).applyQuaternion(b.q));
    }
    this.initialized = true;
  }

  private readonly rotation = new THREE.Quaternion();

  private palm(world: ArmRig, side: 'l' | 'r', clearance: number, out: THREE.Vector3): THREE.Vector3 {
    const i = world.body.indexByKey.get(`palm_${side}`)!;
    const { p, q } = this.bones[i]!;
    const dy = world.sk.bodies[i]!.length * (0.5 - PALM_CENTER_FRACTION);
    return out.set(clearance, dy, 0).applyQuaternion(q).add(p);
  }

  propAnchor(world: ArmRig, kind: 'knife' | 'bomb', hand: 'l' | 'r', out: THREE.Vector3): THREE.Vector3 {
    if (kind === 'bomb') return this.palm(world, hand, BOMB_RADIUS, out);
    return this.palm(world, 'l', 0, out).lerp(this.palm(world, 'r', 0, this.tmp), 0.5);
  }
}

// 与 Viewer 中的 qRestInv * qFix 相同，板内 +X 向画布右，+Y 向上。
function plateToBone(b: BodyDef): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -b.restTiltRad).multiply(fix);
}

/** 到透明轮廓的距离（纹素）。按原图计算一次，连手指之间的空隙也保留。 */
function clearance(rgba: ArrayLike<number>, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (rgba[i * 4 + 3]! < 150) continue;
      d[i] = Math.min(1 + Math.min(d[i - 1]!, d[i - w]!),
        Math.SQRT2 + Math.min(d[i - w - 1]!, d[i - w + 1]!));
    }
  }
  for (let y = h - 2; y > 0; y--) {
    for (let x = w - 2; x > 0; x--) {
      const i = y * w + x;
      d[i] = Math.min(d[i]!, 1 + Math.min(d[i + 1]!, d[i + w]!),
        Math.SQRT2 + Math.min(d[i + w - 1]!, d[i + w + 1]!));
    }
  }
  return d;
}

/** 袖口以上在肩部衔接胸腔，肘下用整张原图绕腕心连续蒙皮。 */
export class ArmSurface {
  readonly geometry = new THREE.BufferGeometry();
  /** 手部图的第二驱动骨为手掌，袖片的第二驱动骨为肩所在的胸腔段。 */
  readonly otherIndex: number;
  readonly hasWrist: boolean;
  readonly cuff?: {
    index: number;
    pivot: THREE.Vector3;
    plate: THREE.Quaternion;
    relative: THREE.Quaternion;
  };
  private readonly rest: Float32Array;
  private readonly weights: Float32Array;
  private readonly pivot = new THREE.Vector3();
  private readonly alongPalm = new THREE.Vector3();
  private readonly acrossPalm = new THREE.Vector3();
  private readonly palmLength: number;
  private readonly basePlate: THREE.Quaternion;
  private readonly otherPlate: THREE.Quaternion;
  private readonly relative = new THREE.Quaternion();
  private readonly target = new THREE.Quaternion();
  private readonly rotation = new THREE.Quaternion();
  private readonly pos = new THREE.Vector3();
  private readonly position: THREE.BufferAttribute;
  private readonly width: number;
  private active?: Uint32Array;

  constructor(sk: Skeleton, index: number) {
    const body = sk.bodies[index]!;
    const { bw, bh, w, h } = body.part;
    this.hasWrist = body.key.startsWith('hand_');
    const joint = sk.joints.find(j => this.hasWrist
      ? j.parentKey === body.key && j.name.startsWith('wrist_')
      : j.childKey === body.key && j.name.startsWith('shoulder_'));
    if (!joint) throw new Error(`[armSurface] ${body.key} 找不到对应肩或腕关节`);
    this.otherIndex = sk.bodies.findIndex(b => b.key === (this.hasWrist ? joint.childKey : joint.parentKey));
    const other = sk.bodies[this.otherIndex]!;
    this.basePlate = plateToBone(body);
    this.otherPlate = plateToBone(other);
    this.palmLength = this.hasWrist ? other.length : 0;
    this.width = bw * sk.px2m;
    // 小指最窄处只有约 10 个纹素，4 像素网格转到侧面会把指尖压成一条线。
    const step = this.hasWrist ? 2 : 4;
    const plane = new THREE.PlaneGeometry(this.width, bh * sk.px2m, Math.ceil(w / step), Math.ceil(h / step));
    const front = plane.getAttribute('position');
    const n = front.count;
    this.rest = new Float32Array(6 * n);
    this.rest.set(front.array);
    this.rest.set(front.array, n * 3);
    this.weights = new Float32Array(n);
    const toPlate = this.basePlate.clone().invert();
    if (this.hasWrist) {
      const handToPlate = this.otherPlate.clone().invert();
      this.alongPalm.set(0, -1, 0).applyQuaternion(handToPlate);
      this.acrossPalm.set(0, 0, body.key === 'hand_l' ? 1 : -1).applyQuaternion(handToPlate);
    }
    const anchor = this.hasWrist ? joint.parentLocal : joint.childLocal;
    this.pivot.fromArray(anchor).sub(new THREE.Vector3(...body.plateOffset)).applyQuaternion(toPlate);
    const along = new THREE.Vector3(0, this.hasWrist ? -1 : 1, 0).applyQuaternion(toPlate);
    // 拇指根开始完全随掌。肩部则让袖山的尖角随胸腔，避免抬臂时向后翘出。
    const [lo, hi] = this.hasWrist ? [-55, 30] : [-126, 70];
    for (let i = 0; i < n; i++) {
      const dist = this.pos.fromBufferAttribute(front, i).sub(this.pivot).dot(along);
      this.weights[i] = THREE.MathUtils.smoothstep(dist / sk.px2m, lo, hi);
    }
    // 袖山和袖口的过渡区不相交。负号标记袖口，用肘心承接卷袖，末端随前臂活动。
    const elbow = sk.joints.find(j => j.parentKey === body.key && j.name.startsWith('elbow_'));
    if (elbow) {
      const index = sk.bodies.findIndex(b => b.key === elbow.childKey);
      const pivot = new THREE.Vector3(...elbow.parentLocal).sub(new THREE.Vector3(...body.plateOffset)).applyQuaternion(toPlate);
      this.cuff = { index, pivot, plate: plateToBone(sk.bodies[index]!), relative: new THREE.Quaternion() };
      for (let i = 0; i < n; i++) {
        const dist = this.pos.fromBufferAttribute(front, i).sub(pivot).dot(along);
        if (dist < 104 * sk.px2m) this.weights[i] = -THREE.MathUtils.smoothstep(-dist / sk.px2m, -104, 78);
      }
    }

    // 正反面共用同一轮廓和 UV，反向绕序。掌纹与手背分组使用各自的素材。
    const uv = new Float32Array(4 * n);
    uv.set(plane.getAttribute('uv').array);
    uv.set(uv.subarray(0, 2 * n), 2 * n);
    const indices = Array.from(plane.index!.array);
    if (this.hasWrist) {
      this.geometry.addGroup(0, indices.length, 0);
      this.geometry.addGroup(indices.length, indices.length, 1);
    }
    for (let i = indices.length - 1; i >= 0; i--) indices.push(n + indices[i]!);
    this.position = new THREE.BufferAttribute(this.rest.slice(), 3);
    this.position.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geometry.setIndex(indices);
    plane.dispose();
  }

  bindImage(image: HTMLImageElement): void {
    const canvas = document.createElement('canvas');
    const w = canvas.width = image.naturalWidth, h = canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(image, 0, 0);
    this.bindPixels(ctx.getImageData(0, 0, w, h).data, w, h);
  }

  bindPixels(rgba: ArrayLike<number>, w: number, h: number): void {
    const d = clearance(rgba, w, h);
    const uv = this.geometry.getAttribute('uv');
    const n = this.weights.length;
    const active: number[] = [];
    const margin = this.hasWrist ? 3 : 6;
    for (let i = 0; i < n; i++) {
      const x = Math.round(uv.getX(i) * (w - 1));
      const y = Math.round((1 - uv.getY(i)) * (h - 1));
      // 三角形跨过透明区时仍须先合拢两侧，避免侧面投影出现沿骨轴的亮缝。
      const r = Math.max(0, d[y * w + x]! - margin);
      // 只更新可能覆盖不透明纹素的三角形。轮廓额外保留一圈顶点。
      if (this.weights[i] !== 0) {
        let visible = false;
        for (let row = Math.max(0, y - margin); !visible && row <= Math.min(h - 1, y + margin); row++) {
          for (let col = Math.max(0, x - margin); col <= Math.min(w - 1, x + margin); col++) {
            if (rgba[(row * w + col) * 4 + 3]! >= 100) { visible = true; break; }
          }
        }
        if (visible) active.push(i);
      }
      // 手掌比卷袖和前臂扁。厚度只沿板法线变化，不改原图比例或纹理坐标。
      const hand = this.hasWrist ? this.weights[i]! : 0;
      const depth = this.width / w * Math.min(44, Math.sqrt(r * (r + 24))) * (0.87 - 0.46 * hand);
      this.rest[3 * i + 2] = depth;
      this.rest[3 * (i + n) + 2] = -depth;
    }
    this.active = Uint32Array.from(active);
    this.position.copyArray(this.rest);
    this.position.needsUpdate = true;
    this.geometry.computeBoundingSphere();
  }

  // 仅握柄时卷起指区，沿弧长保留原纹理。拇指从掌侧向内收，不额外创建物理指骨。
  private curl(v: THREE.Vector3, direction: THREE.Vector3, start: number, radius: number): void {
    const length = v.dot(direction) - start;
    if (length <= 0) return;
    const angle = Math.min(Math.PI * 1.12, length / radius);
    const r = radius - v.z;
    v.addScaledVector(direction, r * Math.sin(angle) - length);
    v.z += r * (1 - Math.cos(angle));
  }

  /** 消除两根骨各自的静倾角。插值旋转而非位置，避免翻腕时掌根被线性混合压扁。 */
  sync(base: THREE.QuaternionLike, other: THREE.QuaternionLike, alpha = 1, grip = 0, forearm?: THREE.QuaternionLike): void {
    const q = this.target.copy(base).multiply(this.basePlate).invert();
    if (this.cuff && forearm) {
      const local = this.rotation.copy(forearm).multiply(this.cuff.plate).premultiply(q).normalize();
      this.cuff.relative.slerp(local, alpha);
    }
    this.relative.slerp(q.multiply(this.rotation.copy(other)).multiply(this.otherPlate).normalize(), alpha);
    const n = this.weights.length;
    const count = this.active?.length ?? n;
    for (let k = 0; k < count; k++) {
      const i = this.active ? this.active[k]! : k;
      const weight = this.weights[i]!;
      if (weight === 0) continue;
      const pivot = weight < 0 ? this.cuff!.pivot : this.pivot;
      const rotation = weight < 0 ? this.cuff!.relative : this.relative;
      const rot = Math.abs(weight) === 1 ? rotation
        : this.rotation.slerpQuaternions(identity, rotation, Math.abs(weight));
      for (let j = i; j < n * 2; j += n) {
        const v = this.pos.fromArray(this.rest, j * 3).sub(pivot);
        if (this.hasWrist && grip > 0 && weight === 1) {
          this.curl(v, this.alongPalm, this.palmLength * PALM_CENTER_FRACTION, 0.035 / grip);
          this.curl(v, this.acrossPalm, this.palmLength * 0.20, 0.029 / grip);
        }
        v.applyQuaternion(rot).add(pivot);
        this.position.setXYZ(j, v.x, v.y, v.z);
      }
    }
    this.position.needsUpdate = true;
  }
}
