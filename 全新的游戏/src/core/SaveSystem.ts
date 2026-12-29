// ============================================================
// SaveSystem.ts —— 存档系统
// 触发时机：返回舰船、抽卡、科技改装与加工等安全点
// 存储介质：localStorage（Web）/ 后续可替换为 Adapter
// ============================================================

import type { GameSession, InventoryGrid } from './Session';
import { initialProduction } from './Production';
import { AMMO_SLOT_COUNT, SHIP_TECH_VERSION } from './Session';
import { RELIC_ITEM_CONFIG } from '../config/relics';
import shipTechConfig from '../config/shipTech.json';

const STORAGE_KEY = 'arknights_rogue_save';

export const SaveSystem = {
  /**
   * ★ 保存存档（仅在安全点调用）。
   *   ★ 2026-09-11 拆分职责：唯一副作用 = 刷新 `meta.lastSavedAt`（存档时间元数据）。
   *   需要"零副作用纯写入"的调用方请改用 `write()`（自行决定时间戳）。
   */
  save(session: GameSession): boolean {
    const before = session.meta.lastSavedAt;
    this.touch(session);
    if (this.write(session)) return true;
    session.meta.lastSavedAt = before;
    return false;
  },

  /** ★ 刷新存档时间戳（独立职责，不写存储；如需显式控制保存时间可单独调用） */
  touch(session: GameSession): void {
    session.meta.lastSavedAt = new Date().toISOString();
  },

  /** ★ 纯写入：不修改 session 任何字段（时间戳由调用方自行 touch） */
  write(session: GameSession): boolean {
    try {
      // Legacy ecology sandbox snapshots were accidentally persistent. The
      // current design explicitly keeps water, mud and footprints out of saves.
      const legacy=session as GameSession & {baseGarden?:unknown};
      const {baseGarden: _discard, ...persisted}=legacy;
      const json = JSON.stringify(persisted);
      localStorage.setItem(STORAGE_KEY, json);
      return true;
    } catch (e) {
      console.error('[存档] 保存失败:', e);
      return false;
    }
  },

  /**
   * 读取存档
   */
  load(): GameSession | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw) as GameSession;
      if (!data?.meta?.version || !data.inventories) {
        console.warn('[存档] 存档缺失必要字段，将丢弃');
        return null;
      }
      this.sanitize(data);
      return data;
    } catch (e) {
      console.error('[存档] 读取失败:', e);
      return null;
    }
  },

  /**
   * ★ 存档矫正（2026-09-17）：**遗物不该出现在背包里**。
   *   Session 里写明遗物是「永久生效、不入背包、拥有即全局生效」，
   *   但早期对话把遗物写成了 `kind:'item'` → 往背包网格塞了一个"遗物"格：
   *   既占格子，遗物列表（CharacterStatsPanel）里又看不见它。
   *
   *   这里在**读取时**把这类格子摘掉，件数**补进 outOfRun.owned**
   *   —— 只搬位置、不吞玩家已得到的东西（重复即叠加，语义不变）。
   *   幂等：修正后存档里不再有遗物格，下次读取无操作。
   */
  sanitize(session: GameSession): void {
    // 旧档只补结构。已存舰体数值、仓库行数和当日余额不重放升级。
    if (session.ship) {
      const ids = session.ship.techTree;
      session.ship.techTree = Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string'))] : [];
      // The previous draft bundled equipment unlocks and support bonuses.
      // Split already purchased effects once, without charging or replaying
      // any persistent ship HP/fuel/cargo/production effects.
      if((session.ship.techTreeVersion??0)<2){
        const t=new Set(session.ship.techTree);
        if(t.has('support_link')||t.has('field_workshop')||t.has('advanced_sync'))t.add('drone_workshop');
        if(t.has('field_workshop')||t.has('advanced_sync')){t.add('support_link');t.add('support_array');}
        if(t.has('advanced_sync'))t.add('support_network');
        if(t.has('assembly')){t.add('training_lab');t.add('stimulant_lab');}
        session.ship.techTree=[...t];
        session.ship.techTreeVersion=2;
      }
      if((session.ship.techTreeVersion??0)<3){
        // Previous final-tier purchases already paid for the split effect.
        const t=new Set(session.ship.techTree);
        const split:Record<string,string>={keel3:"keel_mid",shield2:"shield_mid",cargo3:"cargo_mid",tanks3:"tanks_mid",precision_foundry:"foundry_mid",support_network:"support_mid",advanced_sync:"equipment_mid",medical_workshop:"medical_mid",field_workshop:"equipment_mid"};
        for(const [old,mid] of Object.entries(split))if(t.has(old))t.add(mid);
        session.ship.techTree=[...t];session.ship.techTreeVersion=3;
      }
      if((session.ship.techTreeVersion??0)<SHIP_TECH_VERSION){
        // Preserve paid crafting permissions, without replaying material payments or daily issuance.
        const t=new Set(session.ship.techTree);
        let tier=0;
        for(const [id,level] of Object.entries(shipTechConfig.legacyResearchTier))if(t.has(id))tier=Math.max(tier,level);
        for(let k=1;k<=tier;k++)t.add('research_l'+k);
        session.ship.techTree=[...t];session.ship.techTreeVersion=SHIP_TECH_VERSION;
      }
    }
    session.production = initialProduction(session.meta.day, session.production);
    delete (session as GameSession & {baseGarden?:unknown}).baseGarden;
    // ★ 弹药栏补格（2026-12-14）：旧存档没有 player.ammoSlots → 补成 AMMO_SLOT_COUNT 个空槽
    if (session.player) {
      const p = session.player;
      if (!Array.isArray(p.ammoSlots)) p.ammoSlots = Array<null>(AMMO_SLOT_COUNT).fill(null);
      else {
        if (p.ammoSlots.length > AMMO_SLOT_COUNT) p.ammoSlots.length = AMMO_SLOT_COUNT;
        while (p.ammoSlots.length < AMMO_SLOT_COUNT) p.ammoSlots.push(null);
      }
      if (!Array.isArray(p.ammoKnown)) p.ammoKnown = [];
    }
    const grids = session.inventories as unknown as Record<string, InventoryGrid> | undefined;
    const owned = session.outOfRun?.owned;
    if (!grids || !owned) return;
    for (const layer of Object.keys(grids)) {
      const grid = grids[layer];
      if (!Array.isArray(grid)) continue;
      for (const row of grid) {
        if (!Array.isArray(row)) continue;
        for (let i = 0; i < row.length; i++) {
          const cell = row[i];
          if (!cell || !RELIC_ITEM_CONFIG[cell.itemId]) continue;
          const n = cell.stackSize || 1;
          owned[cell.itemId] = (owned[cell.itemId] ?? 0) + n;
          console.warn(
            `[存档] 背包里的遗物「${RELIC_ITEM_CONFIG[cell.itemId].name}」×${n}` +
            ` 已移出背包 → 计入遗物列表（${layer}）`,
          );
          row[i] = null;
        }
      }
    }
  },

  /**
   * 清除存档（舰船被毁 / 通关 / 手动开新局）
   */
  clear(): void {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      console.warn('[存档] 清除失败:', e);
    }
  },

  /**
   * 检查是否存在存档
   */
  hasSave(): boolean {
    return localStorage.getItem(STORAGE_KEY) !== null;
  },

  /**
   * 获取存档大小（调试用）
   */
  getSize(): number {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? raw.length : 0;
  },
};
