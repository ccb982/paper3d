// ============================================================
// CharacterStatsPanel —— 角色属性栏（背包面板左栏；橘色方舟风）
// ============================================================
// 纯渲染组件：数据由调用方组装成快照（WorldUIManager 打开背包时算一次）。
//   · 属性对比：基础 → 最终（遗物加成后）；有加成时最终值橘色高亮
//   · 实时生命：updateHp(hp, maxHp) 由调用方每帧喂（仅面板打开时写 DOM）
//   · 遗物列表：图标（ItemIconRegistry）+ 件数 + 描述
// ============================================================

import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';

/** 局外条目展示（遗物 / BOSS 共用；kind 决定挂在哪个区块、什么配色） */
export interface RelicEntry {
  id: string;
  name: string;
  count: number;
  /** ★ 'boss' = 普瑞赛斯等（不进「遗物」区块，单独标 BOSS）；缺省视作遗物 */
  kind?: 'relic' | 'boss';
  /** 多帧图标帧号（RELIC_ITEM_CONFIG.iconFrame(count)） */
  iconFrame: number;
  description: string;
}

/** 角色属性快照（打开面板时组装；局内天数/死亡/遗物不变） */
export interface StatTriple {
  maxHp: number;
  attackPower: number;
  defense: number;
}

/** ★ 扩展属性行（攻速/庇护/生命回复等；perm 为永久基线，temp 为装备临时加成） */
export interface StatExtra {
  label: string;
  perm: number;
  temp: number;
  /** 数值后缀（如 '%'、'/s'） */
  suffix?: string;
}

export interface CharacterStatsSnapshot {
  /** 基础（session.player 原始） */
  base: StatTriple;
  /** 永久（基础 + 遗物加成；computeCombatStats） */
  perm: StatTriple;
  /** 局内装备临时加成（出击槽装备 stats 之和） */
  temp: StatTriple;
  /** 当前实际（perm + temp） */
  current: StatTriple;
  /** 扩展属性（攻速点数/庇护%/生命回复/s） */
  extras: StatExtra[];
  day: number;
  deaths: number;
  relics: RelicEntry[];
}

// ★ 2026-11-30 统一方舟风：黑白纯色 + 直角；主背景为白
const ACCENT = '#313131';
const LINE = '#c4c4c8';
/** BOSS 区块描边（略深一档灰，靠文字标签区分而非颜色） */
const BOSS_DIM = '#8a8a90';
/** 局内装备临时加成色（黑；靠 +N 语义与图例区分） */
const TEMP = '#313131';
const TEXT_DIM = '#5f5f66';

export class CharacterStatsPanel {
  private hpText: HTMLDivElement | null = null;
  private hpFill: HTMLDivElement | null = null;

  /** 组装属性栏（挂到 root；调用方可每帧 updateHp 刷实时血） */
  render(root: HTMLElement, snapshot: CharacterStatsSnapshot, iconRegistry: ItemIconRegistry): void {
    const previousScroll = root.scrollTop;
    root.innerHTML = '';
    root.classList.add('ak-inventory-stats');
    root.style.cssText = '';

    // ---- 标题 ----
    const title = document.createElement('div');
    title.className = 'ak-inventory-stats-title';
    title.innerHTML = '<small>PERSONNEL / STATUS</small><strong>角色状态</strong>';
    root.appendChild(title);

    // ---- 生命（实时）----
    const hpRow = this.statRow('生命');
    hpRow.el.classList.add('ak-inventory-hp');
    const hpValue = document.createElement('div');
    hpValue.style.cssText = `color:${ACCENT};font-weight:bold;`;
    this.hpText = hpValue;
    hpRow.value.appendChild(hpValue);
    root.appendChild(hpRow.el);
    const bar = document.createElement('div');
    bar.className = 'ak-inventory-hpbar';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:100%;background:#167f8f;';
    bar.appendChild(fill);
    this.hpFill = fill;
    root.appendChild(bar);
    this.updateHp(snapshot.current.maxHp, snapshot.current.maxHp);

    // ---- 数值属性（直接显示叠加遗物后的永久值；局内装备临时用青色 +N 标注）----
    root.appendChild(this.statRowComp('生命上限', snapshot.perm.maxHp, snapshot.current.maxHp).el);
    root.appendChild(this.statRowComp('攻击力', snapshot.perm.attackPower, snapshot.current.attackPower).el);
    root.appendChild(this.statRowComp('防御', snapshot.perm.defense, snapshot.current.defense).el);
    for (const ex of snapshot.extras ?? []) {
      root.appendChild(this.statRowComp(ex.label, ex.perm, ex.perm + ex.temp, ex.suffix).el);
    }
    // 图例：白色 +N = 局内装备临时（会随穿脱消失）
    const legend = document.createElement('div');
    legend.style.cssText = `color:${TEXT_DIM};font-size:10px;`;
    legend.innerHTML = `已含遗物永久加成；<span style="color:${TEMP}">+N</span> 为局内加成（装备/限时增益，实时）`;
    root.appendChild(legend);

    // ---- 局内进度 ----
    const sep = document.createElement('div');
    sep.style.cssText = `border-top:1px solid ${LINE};margin:2px 0;`;
    root.appendChild(sep);
    root.appendChild(this.plainRow('天数', String(snapshot.day)));
    root.appendChild(this.plainRow('累计死亡', String(snapshot.deaths)));

    // ---- 遗物（★ BOSS 不算遗物：普瑞赛斯走下面单独的 BOSS 区块）----
    const relicEntries = snapshot.relics.filter((r) => r.kind !== 'boss');
    const bossEntries = snapshot.relics.filter((r) => r.kind === 'boss');

    // 遗物和 BOSS 自然展开：只由左侧属性栏滚动，避免嵌套小滚动窗。
    const total = relicEntries.length + bossEntries.length;
    if (total === 0) {
      root.appendChild(this.sectionTitle('遗物', ACCENT, LINE));
      const empty = document.createElement('div');
      empty.textContent = '尚未拥有遗物';
      empty.style.cssText = `color:${TEXT_DIM};`;
      root.appendChild(empty);
    } else {
      const list = document.createElement('div');
      list.className = 'ak-relic-list';
      if (relicEntries.length > 0) {
        list.appendChild(this.sectionTitle(`遗物 · ${relicEntries.length}`, ACCENT, LINE));
        for (const r of relicEntries) list.appendChild(this.relicRow(r, iconRegistry));
      }
      // ---- BOSS（唯一 6★；牌子是「BOSS」不是「遗物」）----
      if (bossEntries.length > 0) {
        list.appendChild(this.sectionTitle('BOSS', ACCENT, BOSS_DIM));
        for (const r of bossEntries) list.appendChild(this.relicRow(r, iconRegistry));
      }
      root.appendChild(list);
    }
    root.scrollTop = previousScroll;
  }

  /** 分区标题（遗物 / BOSS 共用样式，仅配色不同） */
  private sectionTitle(text: string, bright: string, dim: string): HTMLDivElement {
    const title = document.createElement('div');
    title.textContent = text;
    title.style.cssText = [
      `color:${bright}`, 'font-weight:bold', 'font-style:italic', 'letter-spacing:2px',
      `border-bottom:1px solid ${dim}`, 'padding-bottom:4px', 'margin-top:2px',
    ].join(';');
    return title;
  }

  /** 实时生命刷新（面板打开时每帧调用；无 DOM 写入时也零分配） */
  updateHp(hp: number, maxHp: number): void {
    const h = Math.max(0, Math.min(maxHp, hp));
    if (this.hpText) this.hpText.textContent = `${Math.ceil(h)} / ${Math.ceil(maxHp)}`;
    if (this.hpFill) this.hpFill.style.width = `${maxHp > 0 ? (h / maxHp) * 100 : 0}%`;
  }

  /** 单行基础结构：左标签 + 右值容器 */
  private statRow(label: string): { el: HTMLDivElement; value: HTMLDivElement } {
    const el = document.createElement('div');
    el.className = 'ak-stat-row';
    const l = document.createElement('span');
    l.textContent = label;
    l.style.cssText = `color:${TEXT_DIM};`;
    const value = document.createElement('div');
    el.appendChild(l);
    el.appendChild(value);
    return { el, value };
  }

  /** 直接显示叠加遗物后的永久值；局内装备临时追加白色 `+N = 当前`（可带后缀如 % / /s） */
  private statRowComp(label: string, perm: number, current: number, suffix = ''): { el: HTMLDivElement } {
    const row = this.statRow(label);
    const p = document.createElement('span');
    p.textContent = `${perm}${suffix}`;
    p.style.cssText = 'color:#5f5f66;font-weight:bold;';
    row.value.appendChild(p);
    const temp = current - perm;
    if (temp > 0) {
      const t = document.createElement('span');
      t.textContent = ` +${+temp.toFixed(2)}${suffix}`;
      t.style.cssText = `color:${TEMP};font-weight:bold;`;
      row.value.appendChild(t);
      const c = document.createElement('span');
      c.textContent = ` = ${+current.toFixed(2)}${suffix}`;
      c.style.cssText = 'color:#313131;font-weight:bold;';
      row.value.appendChild(c);
    }
    return { el: row.el };
  }

  private plainRow(label: string, value: string): HTMLDivElement {
    const row = this.statRow(label);
    const v = document.createElement('span');
    v.textContent = value;
    v.style.cssText = `color:${ACCENT};font-weight:bold;`;
    row.value.appendChild(v);
    return row.el;
  }

  /** 局外条目行：图标 + 名称×件数 + 描述（遗物 / BOSS 共用，方舟风直角细边） */
  private relicRow(r: RelicEntry, iconRegistry: ItemIconRegistry): HTMLDivElement {
    const isBoss = r.kind === 'boss';
    const bright = ACCENT;
    const dim = isBoss ? BOSS_DIM : LINE;
    const row = document.createElement('div');
    row.className = 'ak-relic-card';
    row.style.cssText = [
      'display:flex', 'align-items:center', 'gap:8px',
      'padding:9px 8px',
      `border:1px solid ${dim}`, 'border-radius:0',
    ].join(';');
    const iconBox = document.createElement('div');
    iconBox.className = 'ak-relic-icon-well';
    iconBox.style.cssText = [
      'width:38px', 'height:38px', 'flex:none', 'display:flex',
      'align-items:center', 'justify-content:center',
      `border:1px solid ${dim}`,
      'border-radius:0', 'overflow:hidden',
    ].join(';');
    try {
      const icon = iconRegistry.createIconElement(r.id, r.iconFrame);
      icon.style.width = '100%';
      icon.style.height = '100%';
      icon.style.objectFit = 'contain';
      iconBox.appendChild(icon);
    } catch {
      iconBox.textContent = r.name.slice(0, 2);
    }
    row.appendChild(iconBox);
    const text = document.createElement('div');
    text.style.cssText = 'flex:1;min-width:0;';
    const name = document.createElement('div');
    const tag = isBoss
      ? '<span style="font-size:10px;padding:0 4px;border:1px solid #313131;border-radius:0;margin-right:5px;vertical-align:1px;color:#313131;">BOSS</span>'
      : '';
    name.innerHTML = `${tag}${r.name} ×${r.count}`;
    name.style.cssText = `color:${bright};font-weight:bold;`;
    const desc = document.createElement('div');
    desc.textContent = r.description;
    desc.style.cssText = `color:${TEXT_DIM};font-size:12px;margin-top:4px;line-height:1.5;overflow-wrap:anywhere;`;
    text.appendChild(name);
    text.appendChild(desc);
    row.appendChild(text);
    return row;
  }
}
