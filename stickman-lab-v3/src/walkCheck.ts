// 页面验收输入。只生成指定长度的测试序列和画线采样，不参与追击或物理控制。
import type { ArcSegmentTuning, WalkCycleInput } from './core/walkServo/arcSegmentTable';
import type { WalkCycleResult } from './core/walkServo/walkCycle';

/** 只统计已闭合周期，按实测时间加权，不把横向换重或预览线长度算进前进路程。 */
export function walkPace(cycles: readonly WalkCycleResult[]) {
  let seconds = 0, travel = 0;
  for (const c of cycles) {
    seconds += c.swingTime + c.loadTime;
    travel += c.forwardTravel;
  }
  const steps = cycles.length;
  return {
    steps, seconds, travel,
    cadence: seconds > 0 ? 60 * steps / seconds : 0,
    stepLength: steps ? travel / steps : 0,
    speed: seconds > 0 ? travel / seconds : 0,
  };
}

export interface CheckSegment { steps: number; stepYaw: number }
export function walkCheck(parts: readonly CheckSegment[]) {
  if (!parts.length) throw new RangeError('测试序列不能为空');
  const yaw: number[] = [];
  const segments = parts.map(({ steps, stepYaw }, index) => {
    if (!Number.isSafeInteger(steps) || steps < 1 || !Number.isFinite(stepYaw)) throw new RangeError('无效的测试段');
    const start = yaw.length;
    for (let i = 0; i < steps; ++i) yaw.push(stepYaw);
    return { index, start, steps, stepYaw };
  });
  const input = { count: yaw.length, readYaw: (index: number) => yaw[index]! } satisfies WalkCycleInput;
  return {
    input, segments, headingDelta: yaw.reduce((sum, a) => sum + a, 0),
    segmentAt: (done: number) => segments.find(s => done < s.start + s.steps) ?? segments[segments.length - 1],
    preview(origin: { x: number; z: number }, heading: number, length: number) {
      let { x, z } = origin;
      const points = [{ x, z }];
      for (const step of yaw) {
        for (let i = 0; i < 2; i++) {
          const mid = heading + step / 4;
          x += length * Math.cos(mid) / 2;
          z -= length * Math.sin(mid) / 2;
          heading += step / 2;
          points.push({ x, z });
        }
      }
      return points;
    },
  };
}

export type WalkCheck = ReturnType<typeof walkCheck>;

export function randomWalkCheck(row: ArcSegmentTuning, random = Math.random): WalkCheck {
  return walkCheck(Array.from({ length: 7 + Math.floor(random() * 3) }, () => ({
    stepYaw: random() < 0.5 ? row.absDelta : -row.absDelta,
    steps: 3 + Math.floor(random() * 3),
  })));
}

/** 分批生成预览。只有执行层真正读到新一批的第一步才换图，批次边界没有停步含义。 */
export function randomWalkStream(row: ArcSegmentTuning, random = Math.random) {
  let current = randomWalkCheck(row, random);
  let start = 0, batch = 0;
  const input: WalkCycleInput = {
    count: null,
    readYaw(index) {
      if (index === start + current.input.count) {
        start = index;
        current = randomWalkCheck(row, random);
        ++batch;
      }
      return current.input.readYaw(index - start);
    },
  };
  return { input, get current() { return current; }, get start() { return start; }, get batch() { return batch; } };
}

export function singleArcCheck(delta: number, row: ArcSegmentTuning): WalkCheck {
  if (!Number.isFinite(delta)) throw new RangeError('无效的转角');
  const n = Math.min(row.maxSegments, Math.round(Math.abs(delta) / row.absDelta));
  return walkCheck([{ steps: n || 1, stepYaw: n ? Math.sign(delta) * row.absDelta : 0 }]);
}
