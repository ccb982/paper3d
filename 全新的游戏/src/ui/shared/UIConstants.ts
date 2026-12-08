// ============================================================
// UIConstants.ts —— 高频 UI 样式常量
// 将散落的 style.cssText 字符串抽离为 CSS 类 + 辅助函数，
// 提升可维护性，方便后续"换皮"。
// ============================================================

/**
 * ★ 方舟风调色板（2026-11-30 统一 UI）：黑白纯色 + 直角方块，主背景为白。
 *   与 ui-styles.css 的 :root 变量同值；内联样式的组件从这里取色，避免各写各的。


/** ★ 方舟风按键提示 HTML（黑键帽 + 白底文案；配 .ui-interact-prompt / .ui-dock-btn 使用） */
export function promptHTML(key: string, label: string): string {
  return `<span class="ak-key">${key.toUpperCase()}</span><span class="ak-label">${label}</span>`;
}

/** 基础 CSS 类名（通过 className 追加） */
export const CSS = {
  /** 全屏遮罩弹窗层 */
  overlay: 'ui-overlay',
  /** 底部居中交互提示 */
  interactPrompt: 'ui-interact-prompt',
  /** 浮动文字（拾取/伤害数值） */
  floatingText: 'ui-floating-text',
  /** 深色面板 */
  panel: 'ui-panel',
  /** 背包标签栏（方舟风深色筛选条） */
  tabBar: 'ui-tab-bar',
  /** 筛选条左侧小方块 */
  tabMark: 'ui-tab-mark',
  /** 筛选条标题 */
  tabLabel: 'ui-tab-label',
  /** 筛选标签组 */
  tabList: 'ui-tab-list',
  /** 标签按钮 */
  tabButton: 'ui-tab-btn',
  /** 标签按钮激活态 */
  tabButtonActive: 'ui-tab-btn-active',
  /** 物品格子 */
  slot: 'ui-slot',
  /** 物品图标 */
  slotIcon: 'ui-slot-icon',
  /** 数量角标 */
  slotCount: 'ui-slot-count',
  /** 物品详情面板 */
  detailPanel: 'ui-detail-panel',
  /** 面板标题 */
  panelTitle: 'ui-panel-title',
  /** 面板文本行 */
  panelText: 'ui-panel-text',
  /** 面板描述 */
  panelDesc: 'ui-panel-desc',
} as const;

