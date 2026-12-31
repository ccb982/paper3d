// 弧线行走步段标定表：每个迈步周期只消费一个固定弧段；未标定的弧度不走弧线。
export interface ArcSegmentTuning {
  /** 单步弧段转角（rad，正=右转/顺时针，负=左转/逆时针），查表用绝对值。 */
  absDelta: number;
  /** FastWalkEngine 周期内时序与速度参数（对应 SQC_FAST_* env）。 */
  prepTime: number;
  prepMin: number;
  swingTime: number;
  ds: number;
  /** 周期换重 load 时长（SQC_FAST_TURN_LOAD_T），实测 0.9→0.5 稳定且前进略快。 */
  loadTime: number;
  /** 弧线换重允许的 COM 残余速度（SQC_FAST_TURN_ARC_HANDOFF_SPEED）。 */
  handoffSpeed: number;
  targetSpeed: number;
  forwardSpeed: number;
  radius: number;
  /** 单条连续命令最多串多少段。 */
  maxSegments: number;
  /** 探针验收通过才置 true。 */
  stable: boolean;
}

export const ARC_SEGMENT_TABLE: readonly ArcSegmentTuning[] = [
  {
    absDelta: 0.25,
    prepTime: 1.4,
    prepMin: 1.4,
    swingTime: 0.8,
    ds: 0.15,
    loadTime: 0.5,
    handoffSpeed: 0.18,
    targetSpeed: 0.2,
    forwardSpeed: 0.24,
    radius: 0.85,
    maxSegments: 6,
    stable: true,
  },
];

export function lookupArcSegment(delta: number): ArcSegmentTuning | null {
  const a = Math.abs(delta);
  let best: ArcSegmentTuning | null = null;
  for (const row of ARC_SEGMENT_TABLE) {
    if (!row.stable) continue;
    if (Math.abs(row.absDelta - a) > 1e-6) continue;
    if (!best || row.absDelta < best.absDelta) best = row;
  }
  return best;
}
