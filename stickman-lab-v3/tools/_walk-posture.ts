// 仅回放采样。使用实测关节锚点和接触状态，不读命令目标或 IK 角度。
import type { Stage0FootState } from '../src/core/servo/pipelineTypes';
import type { World } from '../src/core/world';
import type { WalkCycleResult } from '../src/core/walkServo/walkCycle';
import { walkPace } from '../src/walkCheck';

const degrees = 180 / Math.PI;
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const round = (v: number) => Math.round(v * 1000) / 1000;
const span = () => ({ min: Infinity, max: -Infinity });
const ranges = () => ({ lean: span(), pitch: span(), arm: span(), hipL: span(), hipR: span(), kneeL: span(), kneeR: span() });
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

type FootSample = Pick<Stage0FootState, 'footX' | 'footY' | 'footZ' | 'contact'>;

type PostureFoot = FootSample & Pick<Stage0FootState, 'fz'>;
type Sample = { feet: readonly [PostureFoot, PostureFoot]; comVX: number; comVZ: number };
const windowFrames = (dt: number) => Math.max(1, Math.round(1 / (30 * dt)));

// 固定确认落地时的身体朝向，避免把转身混进脚速。相邻 1/30 秒窗的位移差分，
// 保留物理碰撞造成的制动，避免直接用单帧加速度放大接触噪声。
export function swingMotion(foot: FootSample[], yaw: number, dt: number) {
  const w = windowFrames(dt), t = w * dt;
  if (!(dt > 0) || foot.length <= 2 * w) return null;
  const fx = Math.cos(yaw), fz = -Math.sin(yaw);
  const x = foot.map(f => f.footX * fx + f.footZ * fz);
  const v = x.slice(w).map((p, i) => (p - x[i]) / t);
  const a = v.slice(w).map((speed, i) => (speed - v[i]) / t);
  const top = foot.reduce((i, p, j) => p.footY > foot[i].footY ? j : i, 0);
  // 从抬脚最高点往后找首次真实接触，脚速在撞地之前取样，不能用确认后的静止帧。
  const hit = foot.findIndex((f, j) => j > top && f.contact);
  if (hit <= w) return null;
  // 只用首触之前的完整窗口比较水平速率。峰值取窗口中点的时间，
  // 避免把着地后的急停或脚沿弯道改变方向算作主动减速。
  let peakSpeed = 0, peakAt = 0, approachSpeed = 0;
  for (let i = w; i < hit; ++i) {
    const to = foot[i], from = foot[i - w];
    approachSpeed = Math.hypot(to.footX - from.footX, to.footZ - from.footZ) / t;
    if (approachSpeed > peakSpeed) {
      peakSpeed = approachSpeed;
      peakAt = i - w / 2;
    }
  }
  const peak = Math.max(...v);
  return {
    swingPeak: peak,
    pushAccel: Math.max(0, ...a),
    brakeAccel: Math.max(0, -Math.min(...a)),
    approachSpeed,
    preContactDropPct: peakSpeed > 0 ? 100 * (1 - approachSpeed / peakSpeed) : 0,
    peakToContactMs: peakSpeed > 0 ? 1000 * (hit - peakAt) * dt : 0,
    pullbackCm: 100 * (Math.max(...x) - x[x.length - 1]),
    reverseSpeed: Math.max(0, -Math.min(...v.slice(v.indexOf(peak)))),
  };
}

export function observePosture(world: World, count: number, continuous: boolean) {
  const b = world.body;
  const point = (name: string) => b.dofs[b.dofByName(name, 2)].anchorWorld;
  const leg = (side: string) => ({
    hip: point('hip_' + side), knee: point('knee_' + side), ankle: point('foot_' + side),
    shoulder: point('shoulder_' + side), wrist: point('wrist_' + side),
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
  const swing: FootSample[] = [];
  const motions: NonNullable<ReturnType<typeof swingMotion>>[] = [];
  const knees: Array<{ touch: number; peak: number; loaded: number }> = [];
  const oppositeArm: number[] = [];
  const accelerations: ReturnType<typeof span>[] = [];
  const window = windowFrames(world.dt);
  const velocity: Array<{ x: number; z: number }> = [];
  let accepting = false;
  let frames = 0, samples = 0, lean = 0, pitch = 0, both = 0, flight = 0;
  return {
    sample(index: number, yaw: number, stage: Sample, landing: boolean, stepYaw: number, stance: 'l' | 'r') {
      const { feet, comVX, comVZ } = stage;
      // 先在世界系对重心速度差分，再投影到本帧前向。跨换脚保留窗口，捕捉交接时的加减速。
      const slot = frames % window;
      const past = velocity[slot];
      velocity[slot] = { x: comVX, z: comVZ };
      frames++;
      if (index >= first && index <= end && lastIndex !== index) {
        lastIndex = index;
        swing.length = 0;
        accepting = false;
        b.com(com);
        path.push({ x: com[0], z: com[2] });
      }
      if (index < first || index >= end) return;
      samples++;
      const contacts = +feet[0].contact + +feet[1].contact;
      if (contacts === 2) both++;
      if (contacts === 0) flight++;
      const s = strides[Math.floor((index - first) / 2)] ??= ranges();
      const fx = Math.cos(yaw), fz = -Math.sin(yaw);
      if (past) {
        const accel = ((comVX - past.x) * fx + (comVZ - past.z) * fz) / (window * world.dt);
        include(accelerations[index - first] ??= span(), accel);
      }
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
      // 同一帧取左右腕相对同侧肩的前后差，消掉两臂随躯干一起摆动的分量。
      const arm = (forward(l.wrist, l.shoulder) - forward(r.wrist, r.shoulder)) / 2;
      include(s.arm, arm);
      const angles = (p: typeof l, hip: Ranges['hipL'], knee: Ranges['kneeL']) => {
        const thigh = degrees * Math.atan2(forward(p.knee, p.hip), p.hip[1] - p.knee[1]);
        const shin = degrees * Math.atan2(forward(p.ankle, p.knee), p.knee[1] - p.ankle[1]);
        include(hip, thigh + tilt);
        include(knee, thigh - shin);
        return thigh - shin;
      };
      const kneeL = angles(l, s.hipL, s.kneeL), kneeR = angles(r, s.hipR, s.kneeR);
      const supportKnee = stance === 'l' ? kneeL : kneeR;
      const support = stance === 'l' ? 0 : 1;
      if (!accepting) {
        // 确认触地这一帧，控制器已把摆动脚切换为支撑脚。
        const f = feet[landing ? support : 1 - support];
        swing.push({ footX: f.footX, footY: f.footY, footZ: f.footZ, contact: f.contact });
      }
      if (landing) {
        accepting = true;
        const motion = swingMotion(swing, yaw, world.dt);
        if (motion) motions.push(motion);
        knees.push({ touch: supportKnee, peak: supportKnee, loaded: -Infinity });
        const landedSide = stance;
        // 只有落地腿对侧的手在前，才算正确的摆臂相位。两手同向摆动时该值接近零。
        oppositeArm.push(landedSide === 'l' ? -arm : arm);
        const ankle = landedSide === 'l' ? l.ankle : r.ankle;
        placements.push({
          length: (landedSide === 'l' ? 1 : -1) * forward(l.ankle, r.ankle),
          width: Math.abs(right(l.ankle, r.ankle)),
          x: ankle[0], z: ankle[2],
        });
      }
      if (accepting) {
        const load = knees[knees.length - 1];
        load.peak = Math.max(load.peak, supportKnee);
        // 另看新脚已承担至少一半实测法向力时的屈膝，排除仅在轻载下弯腿的情况。
        const foot = feet[support];
        if (foot.contact && foot.fz > 0 && foot.fz >= feet[1 - support].fz) {
          load.loaded = Math.max(load.loaded, supportKnee);
        }
      }
    },
    finish(cycles: WalkCycleResult[]) {
      if (cycles.length < end || placements.length !== end - first || path.length !== end - first + 1 || !samples) return null;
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
        leanDeg: lean / samples, pitchDeg: pitch / samples,
        ...(accelerations.filter(Boolean).length === steady.length ? {
          comPushAccel: mean(accelerations.map(a => Math.max(0, a.max))),
          comBrakeAccel: mean(accelerations.map(a => Math.max(0, -a.min))),
        } : {}),
        rollRange: mean(strides.map(s => range(s.lean))),
        pitchRange: mean(strides.map(s => range(s.pitch))),
        hipRange: mean(strides.flatMap(s => [range(s.hipL), range(s.hipR)])),
        kneeRange: mean(strides.flatMap(s => [range(s.kneeL), range(s.kneeR)])),
        armRangeCm: 100 * mean(strides.map(s => range(s.arm))),
        armLeadCm: 100 * mean(oppositeArm),
        kneeAtTouch: mean(knees.map(k => k.touch)),
        kneeOnLoad: mean(knees.map(k => k.peak)),
        ...(knees.every(k => Number.isFinite(k.loaded)) ? { kneeLoaded: mean(knees.map(k => k.loaded)) } : {}),
        motionSteps: motions.length,
        ...(motions.length ? {
          swingPeak: mean(motions.map(m => m.swingPeak)),
          approachSpeed: mean(motions.map(m => m.approachSpeed)),
          preContactDropPct: mean(motions.map(m => m.preContactDropPct)),
          peakToContactMs: mean(motions.map(m => m.peakToContactMs)),
          pushAccel: mean(motions.map(m => m.pushAccel)),
          brakeAccel: mean(motions.map(m => m.brakeAccel)),
          pullbackCm: mean(motions.map(m => m.pullbackCm)),
          reverseSpeed: mean(motions.map(m => m.reverseSpeed)),
        } : {}),
        doublePct: 100 * both / samples, flightPct: 100 * flight / samples,
      };
      if (!Object.values(result).every(Number.isFinite)) throw Error('实测姿势数据无效');
      return Object.fromEntries(Object.entries(result).map(([k, v]) => [k, round(v)]));
    },
  };
}
