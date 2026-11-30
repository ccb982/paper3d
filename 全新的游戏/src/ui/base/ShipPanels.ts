// ============================================================
// ship/ShipPanels.ts —— 舰船侧边面板（迁移到 Panel 基类）
// ============================================================
// 行动面板，继承 SidePanel（Panel 基类子类），
// 仍渲染进 panelContainer 固定容器，但获得统一标题栏与生命周期。
// ★ 2026-11-30 用户定：干员按钮改为「角色档案页」（ShipUIManager），
//   原遗物面板（OperatorPanel）整体删除，不再保留遗物查看入口。
// ============================================================

import { SidePanel } from '../panel/SidePanel';
import type { GameSession } from '../../core/Session';
import { countItemsInGrid } from '../../core/Session';
import { createButton } from '../components/Button';
import { ownedRelicIds } from '../../config/relics';

// ------------------------------------------------------------
// 行动面板
// ------------------------------------------------------------
export interface ActionPanelProps {
  session: GameSession;
  onDepart?: (() => void) | null;
}

export class ActionPanel extends SidePanel<ActionPanelProps> {
  protected title(): string {
    return '行动准备';
  }

  protected body(): HTMLElement {
    const s = this.props.session;
    const ship = s.ship;
    const inv = s.inventories;

    const div = document.createElement('div');
    // ★ 方舟风：白底黑字 + 浅灰卡片 + 细灰边 + 直角
    const cardStyle = 'margin-bottom:10px;padding:9px 10px;background:#f5f5f6;'
      + 'border:1px solid #d4d4d8;border-radius:0;line-height:1.8;color:#2b2b2f;';
    div.innerHTML = `
      <div style="${cardStyle}">
        <div>📅 第 ${s.meta.day} 天</div>
        <div>🚢 舰船: HP ${ship.hp}/${ship.maxHp} | 护盾 ${ship.shield} | 装甲 ${ship.armor} | 油量 ${Math.ceil(ship.fuel ?? 0)}/${ship.fuelMax ?? 60}</div>
        <div>🛡 炮塔: ${ship.turrets.length} 座</div>
      </div>
      <div style="${cardStyle}">
        <div>🎒 背包状态:</div>
        <div>  基地仓库: ${countItemsInGrid(inv.base)} 件</div>
        <div>  飞船仓库: ${countItemsInGrid(inv.ship)} 件</div>
        <div>  玩家背包: ${countItemsInGrid(inv.player)} 件</div>
      </div>
      <div style="${cardStyle}">
        <div>💠 遗物: ${ownedRelicIds(s.outOfRun?.owned).length} 种 | 💀 累计死亡: ${s.meta?.deaths ?? 0} 次</div>
        <div>🎰 抽卡保底: ${s.gacha.pityCounter} 抽</div>
      </div>
    `;

    if (s.dayProgress.hasDepartedToday) {
      const msg = document.createElement('div');
      msg.style.cssText = 'color:#141416;padding:8px 10px;background:#f5f5f6;'
        + 'border:1px solid #d4d4d8;border-radius:0;margin-bottom:12px;';
      msg.textContent = '今日已出击，休息等明天吧';
      div.appendChild(msg);
    } else {
      const departBtn = createButton({
        label: '🚀 出击', size: 'lg', fullWidth: true,
        onClick: () => this.props.onDepart?.(),
      });
      div.appendChild(departBtn);
    }
    return div;
  }
}

// ------------------------------------------------------------
// （编队面板已废弃：2026-09-12 用户定调——点击"编队"直接打开完整背包页，
//   出击槽在背包页内；原侧边面板与合成台入口一并移除）
// ------------------------------------------------------------
