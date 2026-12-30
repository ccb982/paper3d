import { dailyRelayQuota, relayRepairsOnDay, nextRelayQuotaBonus } from '../../core/Production';
import type { GameSession } from '../../core/Session';
import cfg from '../../config/manufactureQuota.json';
import {dailyResearchQuota,dailyManufactureQuota} from '../../systems/ship/ShipTech';
import {relayBenefitsHTML,relayCurrentSupportHTML,relayRepairHTML} from '../shared/RelayGuide';
import {sessionAllySupport} from '../../systems/ally/AllyProgression';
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
          <span>${meta.day===1&&p.issued===cfg.initialQuota?'开局配额':'今日自动入账'}　+${p.issued}</span></div>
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
      <section><h3>为什么要修节点？ <span>已接入 ${p.relays.length} 座</span></h3>
        ${relayBenefitsHTML()}
        ${relayCurrentSupportHTML(sessionAllySupport(this.session))}
        <h3>野外中继节点 · 维修方式</h3>
        ${relayRepairHTML()}
        <p>今日已维修 ${relayRepairsOnDay(p,meta.day)} 座，下一座 <b>+${nextRelayQuotaBonus(p,meta.day)} 点/日</b>。从下个游戏日起自动入账。</p>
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
