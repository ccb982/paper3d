/** 一次出击使用本局实际累计抽数。单抽与十连按抽出的物品数同等计时。 */
export const CYCLE_SECONDS = 30 * 60;
export const SUNRISE = 6;
export const SUNSET = 18;
const FIRST_DAYLIGHT = 20 * 60;
const LAST_DAYLIGHT = 15 * 60;
const PULL_LIMIT = 50;

export function daylightSeconds(totalPulls: number): number {
  const pulls = Number.isFinite(totalPulls) ? Math.max(0, Math.min(PULL_LIMIT, Math.floor(totalPulls))) : 0;
  return FIRST_DAYLIGHT - (FIRST_DAYLIGHT - LAST_DAYLIGHT) * pulls / PULL_LIMIT;
}

/** 同一条日出起算的时间轴。日出、正午、日落和午夜仍分别对应 6、12、18 和 0 点。 */
export function secondsFromDawn(hour: number, daylight: number): number {
  const h = ((hour - SUNRISE) % 24 + 24) % 24;
  return h < 12 ? h * daylight / 12 : daylight + (h-12) * (CYCLE_SECONDS-daylight) / 12;
}

export function hourFromDawn(seconds: number, daylight: number): number {
  if (seconds < daylight) return SUNRISE + 12 * seconds / daylight;
  return (SUNSET + 12 * (seconds-daylight) / (CYCLE_SECONDS-daylight)) % 24;
}

/** 计时、发兵、UI 使用同一真实秒数日程。第 0 段为探索，1–3 为三波攻势。 */
export const ASSAULT_INTERVAL_SECONDS = 5 * 60;
export const FINAL_WAVE = 3;
/** 50抽前每抽前移总攻6秒，三波按相同系数缩短准备时间。 */
export function assaultIntervalSeconds(totalPulls:number):number {
  const pulls=Number.isFinite(totalPulls)?Math.max(0,Math.min(PULL_LIMIT,Math.floor(totalPulls))):0;
  return ASSAULT_INTERVAL_SECONDS-2*pulls;
}
export function waveIndexAt(progress:number):number {
  return Math.max(0,Math.min(FINAL_WAVE,Math.floor((Math.max(0,progress)*CYCLE_SECONDS+1e-7)/ASSAULT_INTERVAL_SECONDS)));
}
export function waveAgeSeconds(progress:number,interval=ASSAULT_INTERVAL_SECONDS):number {
  return Math.max(0,(Math.min(CYCLE_SECONDS,progress*CYCLE_SECONDS)/ASSAULT_INTERVAL_SECONDS-waveIndexAt(progress))*interval);
}
