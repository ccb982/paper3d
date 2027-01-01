import type { ArcSegmentTuning } from './arcSegmentTable';
import { clamp, smooth } from '../singleLegServo/singleLegFootPath';

/** 单支撑向落点送重。速度用三次曲线起落，位移为同一条曲线的积分。
 * ramp 是两端各占的相位比例。峰值按曲线面积归一，改变发力时间不会改变终点。
 */
export function supportProgress(t: number, row: ArcSegmentTuning) {
  const u = clamp(t / row.swingTime, 0, 1);
  const ramp = row.swingProfile.driveRamp;
  const cruise = 1 / (1 - ramp);
  if (u >= ramp && u <= 1 - ramp) {
    return { position: (u - ramp / 2) * cruise, speed: cruise / row.swingTime };
  }
  const rising = u < ramp;
  const q = (rising ? u : 1 - u) / ramp;
  const distance = ramp * q * q * q * (1 - q / 2) * cruise;
  return {
    position: rising ? distance : 1 - distance,
    speed: q * q * (3 - 2 * q) * cruise / row.swingTime,
  };
}

/** 抬脚先于送脚。两条相位在首尾重合，足端有时间伸膝、减速再接触。 */
export function swingProfile(uRaw: number, row: ArcSegmentTuning) {
  const { liftLead, reachLag, pressTime } = row.swingProfile;
  const u = clamp(uRaw, 0, 1);
  const offset = u * (1 - u);
  return {
    reach: smooth(u - reachLag * offset),
    lift: Math.sin(Math.PI * (u + liftLead * offset)) ** 2,
    // 摆动超时仍等接触。仅逐渐补足落地的下压量，不提前进入接重。
    press: smooth((uRaw - 1) * row.swingTime / pressTime),
  };
}

/** 从确认触地计时。接重屈膝与双脚分配同步起落；曲线结束也不能代替实测承重门。 */
export function loadResponse(t: number, row: ArcSegmentTuning) {
  const { reserve, preload, time } = row.loadResponse;
  const pulse = t > 0 && t < time ? Math.sin(Math.PI * (t / time)) ** 2 : 0;
  return { reserve: reserve * pulse, minShare: row.landingShare + preload * pulse };
}
