// 局内十二小时制时钟：时间来自 SunCycle，敌情来自已有战场状态。
// 原事态进度仍由战场模拟驱动；显示层不再画百分比进度条。
// WorldMode 每 0.25 秒更新一次，不建立独立计时器或渲染循环。
export interface DayClockState {
  p: number;
  posture: string;
  elapsedS: number;
  hour: number;
  day: number;
  contactS: number;
  assaultS: number;
  boss: boolean;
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
    const copy = document.createElement('div');
    copy.className = 'combat-clock-copy';
    const timeRow = document.createElement('div');
    timeRow.className = 'combat-clock-time-row';
    this.meridiem.className = 'combat-clock-meridiem';
    this.timeText.className = 'combat-clock-main-time';
    this.timeText.textContent = '--:--';
    this.dayText.className = 'combat-clock-day';
    timeRow.append(this.meridiem, this.timeText, this.dayText);
    this.status.className = 'combat-clock-status';
    const dot = document.createElement('i');
    dot.className = 'combat-clock-status-dot';
    this.postureText.textContent = '战场待命';
    this.tierText.className = 'combat-clock-tier';
    this.status.append(dot, this.postureText, this.tierText);
    copy.append(timeRow, this.status);
    this.root.append(this.dial, copy);
    this.historyRoot.className = 'combat-clock-history';
    this.historyRoot.style.display = 'none';
    this.historyRoot.append(this.timeMain, this.timeEvents);
    document.body.append(this.root, this.historyRoot);
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? 'flex' : 'none';
    this.historyRoot.style.display = v ? 'block' : 'none';
  }

  /** Existing threat classification from WorldSpawner; no duplicate UI layer. */
  setThreatLabel(text: string, color = '#ffcf9a'): void {
    if (text === this.threatText && color === this.threatColor) return;
    this.threatText = text;
    this.threatColor = color;
    this.refreshStatus();
  }

  private refreshStatus(): void {
    const cleared = this.threatText.includes('已肃清');
    const posture = this.lastPosture;
    const state = cleared ? 'cleared' : this.lastBoss || posture === 'assault' ? 'assault' :
      posture === 'mass' || posture === 'advance' ? 'warning' :
      posture === 'withdraw' ? 'withdraw' : 'normal';
    this.root.dataset.state = state;
    this.postureText.textContent = cleared ? '敌军已肃清' :
      this.lastBoss ? '首领战 · 总攻锁定' : posture ? `敌军${POSTURE_CN[posture] ?? '行动中'}` : '战场待命';
    this.tierText.textContent = cleared ? '' : this.threatText.replace(/^敌军攻势：/, '攻势：');
    this.tierText.style.color = this.threatColor;
    this.tierText.style.display = this.tierText.textContent ? 'inline' : 'none';
  }

  update(s: DayClockState): void {
    const now = clock12(s.hour);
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
    if (s.posture !== this.lastPosture || s.boss !== this.lastBoss) {
      this.lastPosture = s.posture;
      this.lastBoss = s.boss;
      this.refreshStatus();
    }
  }

  dispose(): void {
    this.root.remove();
    this.historyRoot.remove();
  }
}
