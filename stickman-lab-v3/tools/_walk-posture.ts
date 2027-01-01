// 仅回放采样。使用实测关节锚点和接触状态，不读命令目标或 IK 角度。
import type { World } from '../src/core/world';
import type { WalkCycleResult } from '../src/core/walkServo/walkCycle';
import { walkPace } from '../src/walkCheck';

const degrees = 180 / Math.PI;
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const round = (v: number) => Math.round(v * 1000) / 1000;
const span = () => ({ min: Infinity, max: -Infinity });
const ranges = () => ({ lean: span(), pitch: span(), hipL: span(), hipR: span(), kneeL: span(), kneeR: span() });
type Ranges = ReturnType<typeof ranges>;
const range = (r: ReturnType<typeof span>) => r.max - r.min;
const include = (r: ReturnType<typeof span>, value: number) => {
  r.min = Math.min(r.min, value);
  r.max = Math.max(r.max, value);
};

// 在连续同向转弯的闭合点上拟合圆。先平移到均值附近，避免大世界坐标放大舍入误差。
export function turnRadius(points: readonly { x: number; z: number }[]): number | undefined {
  if (points.length < 3) return undefined;
  const mx = mean(points.map(p => p.x)), mz = mean(points.map(p => p.z));
  let xx = 0, zz = 0, xz = 0, xd = 0, zd = 0;
  for (const p of points) {
    const x = p.x - mx, z = p.z - mz, d = (x * x + z * z) / 2;
    xx += x * x; zz += z * z; xz += x * z;
    xd += x * d; zd += z * d;
  }
  const det = xx * zz - xz * xz;
  if (!(det > 1e-8 * (xx + zz) ** 2)) return undefined;
  const cx = mx + (zz * xd - xz * zd) / det;
  const cz = mz + (xx * zd - xz * xd) / det;
  return mean(points.map(p => Math.hypot(p.x - cx, p.z - cz)));
}

export function observePosture(world: World, count: number, continuous: boolean) {
  const b = world.body;
  const point = (name: string) => b.dofs[b.dofByName(name, 2)].anchorWorld;
  const leg = (side: string) => ({
    hip: point('hip_' + side), knee: point('knee_' + side), ankle: point('foot_' + side),
    shoulder: point('shoulder_' + side),
  });
  const l = leg('l'), r = leg('r');
  // 略去起步两步，定步命令也去掉最后两步。每两个完整交替步构成一个同脚周期。
  const first = 2, end = first + 2 * Math.floor((count - first - (continuous ? 0 : 2)) / 2);
  if (end <= first) throw Error('姿势采样需要更长路线');
  const strides: Ranges[] = [];
  const path: { x: number; z: number }[] = [];
  const com = new Float64Array(3);
  let lastIndex = -1;
  const placements: { length: number; width: number; x: number; z: number }[] = [];
  let frames = 0, lean = 0, pitch = 0, both = 0, flight = 0;
  return {
    sample(index: number, yaw: number, contacts: number, landing: boolean, stepYaw: number, landedSide: 'l' | 'r') {
      if (index >= first && index <= end && lastIndex !== index) {
        lastIndex = index;
        b.com(com);
        path.push({ x: com[0], z: com[2] });
      }
      if (index < first || index >= end) return;
      frames++;
      if (contacts === 2) both++;
      if (contacts === 0) flight++;
      const s = strides[Math.floor((index - first) / 2)] ??= ranges();
      const fx = Math.cos(yaw), fz = -Math.sin(yaw);
      const forward = (a: Float64Array, b: Float64Array) => (a[0] - b[0]) * fx + (a[2] - b[2]) * fz;
      const right = (a: Float64Array, b: Float64Array) => (a[0] - b[0]) * fz - (a[2] - b[2]) * fx;
      // 两肩中点到两髋中点的轴线，右倾为正。转弯时换算为向弯内倾斜为正。
      const height = l.shoulder[1] + r.shoulder[1] - l.hip[1] - r.hip[1];
      const roll = degrees * Math.atan2(right(l.shoulder, l.hip) + right(r.shoulder, r.hip), height);
      const tilt = degrees * Math.atan2(forward(l.shoulder, l.hip) + forward(r.shoulder, r.hip), height);
      lean += roll * (Math.sign(stepYaw) || 1);
      pitch += tilt;
      include(s.lean, roll);
      include(s.pitch, tilt);
      const angles = (p: typeof l, hip: Ranges['hipL'], knee: Ranges['kneeL']) => {
        const thigh = degrees * Math.atan2(forward(p.knee, p.hip), p.hip[1] - p.knee[1]);
        const shin = degrees * Math.atan2(forward(p.ankle, p.knee), p.knee[1] - p.ankle[1]);
        include(hip, thigh + tilt);
        include(knee, thigh - shin);
      };
      angles(l, s.hipL, s.kneeL);
      angles(r, s.hipR, s.kneeR);
      if (landing) {
        const ankle = landedSide === 'l' ? l.ankle : r.ankle;
        placements.push({
          length: (landedSide === 'l' ? 1 : -1) * forward(l.ankle, r.ankle),
          width: Math.abs(right(l.ankle, r.ankle)),
          x: ankle[0], z: ankle[2],
        });
      }
    },
    finish(cycles: WalkCycleResult[]) {
      if (cycles.length < end || placements.length !== end - first || path.length !== end - first + 1 || !frames) return null;
      const steady = cycles.slice(first, end);
      const pace = walkPace(steady);
      const radius = steady.every(c => c.stepYaw !== 0 && c.stepYaw === steady[0].stepYaw)
        ? turnRadius(path) : undefined;
      // 连续两次同脚着地的水平距离。转弯时是弦长，只和真人直行跨步长作比较。
      const strideLengths = placements.slice(2).map((p, i) => Math.hypot(p.x - placements[i]!.x, p.z - placements[i]!.z));
      const result = {
        steps: pace.steps, seconds: pace.seconds, cadence: pace.cadence, speed: pace.speed,
        netCm: 100 * pace.stepLength,
        ...(radius !== undefined ? { turnRadiusM: radius } : {}),
        ankleStepCm: 100 * mean(placements.map(p => p.length)),
        ...(strideLengths.length ? { strideCm: 100 * mean(strideLengths) } : {}),
        widthCm: 100 * mean(placements.map(p => p.width)),
        leanDeg: lean / frames, pitchDeg: pitch / frames,
        rollRange: mean(strides.map(s => range(s.lean))),
        pitchRange: mean(strides.map(s => range(s.pitch))),
        hipRange: mean(strides.flatMap(s => [range(s.hipL), range(s.hipR)])),
        kneeRange: mean(strides.flatMap(s => [range(s.kneeL), range(s.kneeR)])),
        doublePct: 100 * both / frames, flightPct: 100 * flight / frames,
      };
      if (!Object.values(result).every(Number.isFinite)) throw Error('实测姿势数据无效');
      return Object.fromEntries(Object.entries(result).map(([k, v]) => [k, round(v)]));
    },
  };
}
