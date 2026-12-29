import { dailyRelayQuota, relayRepairsOnDay, nextRelayQuotaBonus } from '../../core/Production';
import type { GameSession } from '../../core/Session';
import cfg from '../../config/manufactureQuota.json';
import {dailyResearchQuota,dailyManufactureQuota} from '../../systems/ship/ShipTech';
import './ecology.css';

export class EcologyPanel {
  private panel = document.createElement('dialog');
  constructor(private session: GameSession, private openCraft: () => void) {}
  get isOpen() { return this.panel.open; }

  show(): void {
    if (this.isOpen) return;
    const { production: p, meta } = this.session;
    const next = dailyManufactureQuota(this.session);
    const research = dailyResearchQuota(this.session.ship.techTree);
    const el = this.panel;
    el.className = 'ecology';
    el.setAttribute('aria-label', '生态舱 · 制造配额');
    el.innerHTML = `
      <header><span>生态舱</span><small>HYDROPONICS　/　DAY ${String(meta.day).padStart(2, '0')}</small>
        <button aria-label="关闭">×</button></header>
      <div class="eco-output">
        <div>制造配额余额<strong>${p.quota}<small> 点</small></strong>
          <span>今日自动入账　+${p.issued}</span></div>
        <svg aria-hidden="true" viewBox="0 0 200 130" fill="none" stroke="currentColor">
          <path opacity=".35" d="M1 64 100 8 199 64 100 122Z M42 65 100 32 158 65 100 98Z M100 0V130 M0 65H200"/>
          <path d="M52 80 100 107 148 80V90L100 117 52 90Z M52 80 100 53 148 80" stroke-width="2"/>
          <path fill="#113842" stroke-width="2" d="M98 88 79 77V24L98 13 117 24V77Z"/>
          <path fill="#65efcf" d="M88 68V34L98 40 108 34V68L98 74Z"/>
          <path d="M56 65 34 52 56 39 78 52Z M144 65 122 52 144 39 166 52Z M56 52V25 M144 52V25"/>
          <circle cx="56" cy="24" r="4" fill="currentColor"/><circle cx="144" cy="24" r="4" fill="currentColor"/>
        </svg>
        <div>每日获取上限<strong>${next}<small> 点 / 日</small></strong>
          <span>基础 ${cfg.dailyBase}　+　节点 ${dailyRelayQuota(p) - cfg.dailyBase}　+　研发 ${research}</span></div>
      </div>
      <section><h3>野外中继节点 <span>已接入 ${p.relays.length} 座</span></h3>
        <p>出舰后按 <b>Q</b> 查找橙色菱形。提前部署友军、炮台和墙体，再靠近节点按 <b>F</b> 开始维修。</p>
        <p>连续维修 <b>${cfg.relay.seconds} 秒</b>，期间无法移动、开火或部署。友军需抵挡 ${cfg.relay.waves.length} 波袭击。中断会清空全部进度。</p>
        <p>当天依次维修的节点永久增产 <b>+1 / +2 / +3 点</b>，此后每座 +3；次日重新从 +1 开始。已维修 ${relayRepairsOnDay(p,meta.day)} 座，下一座 +${nextRelayQuotaBonus(p,meta.day)} 点/日。从下个游戏日起自动入账。</p>
        <p>同一天修复越多，后续袭击和总攻新敌人越强；次日恢复基础难度。</p>
      </section><footer><span>配额仅用于加工制作，印刷不消耗配额</span><button>前往加工台　›</button></footer>`;
    el.querySelector('header button')!.addEventListener('click', () => this.hide());
    el.querySelector('footer button')!.addEventListener('click', () => { this.hide(); this.openCraft(); });
    el.oncancel = e => { e.preventDefault(); this.hide(); };
    document.body.append(el);
    el.showModal();
  }
  hide(): void {
    this.panel.close();
    this.panel.remove();
    this.panel.replaceChildren();
  }
}
