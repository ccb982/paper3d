// 局内十二小时制时钟：时间来自 SunCycle，敌情来自已有战场状态。
// 原事态进度仍由战场模拟驱动；显示层不再画百分比进度条。
// WorldMode 每 0.25 秒更新一次，不建立独立计时器或渲染循环。
import { SUNRISE, SUNSET,FINAL_WAVE } from '../../core/DayLength';
import type {AllySupport} from '../../systems/ally/AllyProgression';

export interface DayClockState {
  p: number;
  posture: string;
  elapsedS: number;
  hour: number;
  day: number;
  secondsToChange: number;
  contactS: number;
  assaultS: number;
  boss: boolean;
  night?: 'battle' | 'cleared';
  wave?: number;
}

const POSTURE_CN: Record<string, string> = {
  fortify: '布防', patrol: '巡逻', advance: '推进', mass: '集结', assault: '总攻', withdraw: '撤退',
};

export function clock12(hour: number): { time: string; meridiem: string; minuteOfDay: number } {
  const wrapped = Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 0;
  const minuteOfDay = Math.floor(wrapped * 60 + 1e-8) % 1440;
  const h24 = Math.floor(minuteOfDay / 60);
  const h12 = h24 % 12 || 12;
  const mm = minuteOfDay % 60;
  return {
    time: `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    meridiem: h24 < 12 ? '上午' : '下午',
    minuteOfDay,
  };
}

function elapsed(sec: number): string {
  if (sec < 0 || !Number.isFinite(sec)) return '--:--';
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>):
SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

export class DayClockHud {
  private readonly root = document.createElement('div');
  private readonly historyRoot = document.createElement('div');
  private readonly dial = svg('svg', {viewBox: '0 0 80 80', class: 'combat-clock-dial', 'aria-hidden': 'true'});
  private readonly hourHand = svg('line', {x1:40,y1:40,x2:40,y2:22,class:'combat-clock-hour'});
  private readonly minuteHand = svg('line', {x1:40,y1:40,x2:40,y2:13,class:'combat-clock-minute'});
  private readonly meridiem = document.createElement('span');
  private readonly timeText = document.createElement('strong');
  private readonly dayText = document.createElement('span');
  private readonly status = document.createElement('div');
  private readonly postureText = document.createElement('strong');
  private readonly countdown = document.createElement('span');
  private readonly tierText = document.createElement('span');
  private readonly timeMain = document.createElement('div');
  private readonly timeEvents = document.createElement('div');
  private lastMinute = -1;
  private lastDay = -1;
  private lastElapsed = -1;
  private lastContact = -2;
  private lastAssault = -2;
  private lastPosture = '';
  private lastBoss = false;
  private lastNight?: DayClockState['night'];
  private lastWave = -1;
  private threatText = '';
  private threatColor = '#f0f0f0';

  constructor() {
    this.root.className = 'combat-day-clock';
    this.root.style.display = 'none';
    this.dial.appendChild(svg('circle', {cx:40,cy:40,r:37, class:'combat-clock-face'}));
    for (let i = 0; i < 12; i++) {
      const angle = i * Math.PI / 6;
      const sin = Math.sin(angle), cos = Math.cos(angle);
      const r1 = i % 3 === 0 ? 29 : 32;
      this.dial.appendChild(svg('line', {
        x1:40 + r1 * sin, y1:40 - r1 * cos,
        x2:40 + 35 * sin, y2:40 - 35 * cos,
        class: i % 3 === 0 ? 'combat-clock-tick combat-clock-tick-major' : 'combat-clock-tick',
      }));
    }
    for (const n of [12, 3, 6, 9]) {
      const angle = n * Math.PI / 6;
      const label = svg('text', {x:40 + 23 * Math.sin(angle),y:40 - 23 * Math.cos(angle),class:'combat-clock-digit','text-anchor':'middle','dominant-baseline':'central'});
      label.textContent = String(n);
      this.dial.appendChild(label);
    }
    this.dial.append(this.hourHand, this.minuteHand, svg('circle', {cx:40,cy:40,r:2.4,class:'combat-clock-pin'}));
    const header = document.createElement('div');
    header.className = 'combat-clock-header';
    const copy = document.createElement('div');
    copy.className = 'combat-clock-copy';
    const meta = document.createElement('div');
    meta.className = 'combat-clock-meta';
    this.meridiem.className = 'combat-clock-meridiem';
    this.dayText.className = 'combat-clock-day';
    meta.append(this.dayText, this.meridiem);
    this.timeText.className = 'combat-clock-main-time';
    this.timeText.textContent = '--:--';
    copy.append(meta, this.timeText);
    header.append(copy, this.dial);

    this.status.className = 'combat-clock-status';
    const caption = document.createElement('div');
    caption.className = 'combat-clock-caption';
    caption.textContent = '当前战况';
    this.countdown.className='combat-clock-countdown';
    caption.appendChild(this.countdown);
    const statusRow = document.createElement('div');
    statusRow.className = 'combat-clock-status-row';
    const dot = document.createElement('i');
    dot.className = 'combat-clock-status-dot';
    this.postureText.textContent = '战场待命';
    this.tierText.className = 'combat-clock-tier';
    statusRow.append(dot, this.postureText);
    this.status.append(caption, statusRow, this.tierText);

    this.historyRoot.className = 'combat-clock-history';
    this.historyRoot.append(this.timeMain, this.timeEvents);
    this.root.append(header, this.status, this.historyRoot);
    document.body.appendChild(this.root);
  }

  /** Layout uses the actual map's outer right edge; no per-frame measurement. */
  dockToMap(right: number): void {
    this.root.style.left = `${right + 10}px`;
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? 'flex' : 'none';
  }

  get element():HTMLElement{return this.root;}

  /** Existing threat classification from WorldSpawner; no duplicate UI layer. */
  setThreatLabel(text: string, color = '#ffcf9a'): void {
    if (text === this.threatText && color === this.threatColor) return;
    this.threatText = text;
    this.threatColor = color;
    this.refreshStatus();
  }

  private refreshStatus(): void {
    if (this.lastNight) {
      const active=this.lastNight==='battle';
      this.root.dataset.state=active?'assault':'cleared';
      this.postureText.textContent=active?'首领战 · 海猫':'海猫已击败';
      this.tierText.style.display='none';
      return;
    }
    const cleared = this.threatText.includes('已肃清');
    const posture = this.lastPosture;
    const state = cleared ? 'cleared' : this.lastBoss || posture === 'assault' ? 'assault' :
      posture === 'mass' || posture === 'advance' ? 'warning' :
      posture === 'withdraw' ? 'withdraw' : 'normal';
    this.root.dataset.state = state;
    this.postureText.textContent = cleared ? '敌军已肃清' :
      this.lastBoss ? '首领战 · 总攻' : this.lastWave===FINAL_WAVE ? '最终总攻' : this.lastWave>0 ? `第${this.lastWave}波攻势` : this.lastWave===0 ? '探索 · 环舰巡逻' : posture ? `敌军${POSTURE_CN[posture] ?? '行动中'}` : '战场待命';
    this.tierText.textContent = cleared ? '' : this.threatText.replace(/^敌军攻势：/, '攻势  ');
    this.tierText.style.color = this.threatColor;
    this.tierText.style.display = this.tierText.textContent ? 'block' : 'none';
  }

  update(s: DayClockState): void {
    const now = clock12(s.hour);
    const next = s.hour>=SUNRISE && s.hour<SUNSET ? '距天黑' : '距天亮';
    const countdown = s.night==='battle' ? '时间静止' : next+' '+elapsed(Math.ceil(s.secondsToChange));
    if (this.countdown.textContent!==countdown) this.countdown.textContent=countdown;
    if (now.minuteOfDay !== this.lastMinute) {
      this.lastMinute = now.minuteOfDay;
      this.meridiem.textContent = now.meridiem;
      this.timeText.textContent = now.time;
      const hAngle = (now.minuteOfDay % 720) / 2;
      const mAngle = (now.minuteOfDay % 60) * 6;
      this.hourHand.setAttribute('transform', `rotate(${hAngle} 40 40)`);
      this.minuteHand.setAttribute('transform', `rotate(${mAngle} 40 40)`);
    }
    if (s.day !== this.lastDay) {
      this.lastDay = s.day;
      this.dayText.textContent = `第${s.day + 1}天`;
    }
    const second = Math.floor(s.elapsedS);
    if (second !== this.lastElapsed) {
      this.lastElapsed = second;
      this.timeMain.textContent = `落地 +${elapsed(second)}`;
    }
    if (s.contactS !== this.lastContact || s.assaultS !== this.lastAssault) {
      this.lastContact = s.contactS;
      this.lastAssault = s.assaultS;
      const parts: string[] = [];
      if (s.contactS >= 0) parts.push(`接敌 +${elapsed(s.contactS)}`);
      if (s.assaultS >= 0) parts.push(`总攻 +${elapsed(s.assaultS)}`);
      this.timeEvents.textContent = parts.join(' · ');
    }
    if (s.night !== this.lastNight || s.posture !== this.lastPosture || s.boss !== this.lastBoss || (s.wave??-1)!==this.lastWave) {
      this.lastWave=s.wave??-1;
      this.lastPosture = s.posture;
      this.lastBoss = s.boss;
      this.lastNight = s.night;
      this.refreshStatus();
    }
  }

  dispose(): void {
    this.root.remove();
  }
}
