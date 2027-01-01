import { SUNRISE } from '../../core/DayLength';

/** 月亮 19:00 升起，20:00 完全显现；首领钟停在此后，独立于 18:00 日落。 */
export const HAIMAO_START_HOUR=20;

export function isNight(hour: number) {
  return hour >= HAIMAO_START_HOUR-1e-8 || hour < SUNRISE;
}

/** 水平距离，按主地图世界米。恰好在边界仍属内圈。 */
export function speedFactor(distance: number): number {
  return distance > 150 ? .2 : distance > 100 ? .5 : distance > 50 ? .8 : 1;
}

export type EncounterState = 'day' | 'battle' | 'cleared';

/** 一次探索会话内以首领时刻和日出为边沿，跨午夜、进出船舱不能重置首领。 */
export class NightRules {
  private phase: EncounterState = 'day';
  get active() { return this.phase === 'battle'; }
  get exclusive() { return this.phase !== 'day'; }
  get state() { return this.phase; }

  updateDaylight(hour:number) {
    if (isNight(hour) || this.phase !== 'cleared') return false;
    this.phase = 'day';
    return true;
  }

  update(hour:number): 'enter' | 'leave' | null {
    if (isNight(hour) && !this.exclusive) {
      this.phase = 'battle';
      return 'enter';
    }
    if (this.updateDaylight(hour)) return 'leave';
    return null;
  }

  defeat() {
    if (this.active) this.phase = 'cleared';
  }
}
