// ============================================================
// 操作说明：仅在设置页完整展示；战斗 HUD 仅保留对应控件的短标签。
// 按键行为仍由 DesktopBinding / BaseScene 处理，这里只表示当前绑定。
// ============================================================

export const CONTROL_LABELS = {
  inventory: { key: 'Tab', label: '背包' },
  map: { key: 'Q', label: '世界地图' },
  allies: { key: 'G', label: '友军列表' },
  interact: { key: 'F', label: '交互 / 停靠' },
} as const;

const CONTROL_GROUPS = [
  { title: '基础操作', rows: [
    ['W A S D / 方向键', '移动'],
    ['Space', '跳跃'],
    ['鼠标移动', '转动视角（战斗）'],
    ['Alt + 滚轮', '缩放视角（战斗）'],
    [CONTROL_LABELS.interact.key, CONTROL_LABELS.interact.label],
  ] },
  { title: '战斗操作', rows: [
    ['鼠标左键', '攻击、使用选中物资（长按可连续发射）'],
    ['滚轮', '切换快捷弹药'],
    ['1 — 6', '选择快捷栏物资；再次按同一键取消'],
    ['鼠标右键', '取消选中，回到基础弹药'],
    [CONTROL_LABELS.inventory.key, '打开 / 关闭背包'],
    [CONTROL_LABELS.map.key, '打开 / 关闭世界地图'],
    [CONTROL_LABELS.allies.key, '打开 / 关闭友军列表、设置关注位'],
    ['H', '打开 / 关闭节点功能说明'],
  ] },
  { title: '房屋建造', rows: [
    ['鼠标左键', '选中墙或顶板，瞄准地面、墙面或板边放置。红色表示无法放置'],
    ['R', '墙旋转 90° 或切换转角，顶板沿墙微调'],
    ['V', '顶板切换悬空，抬高或压低准星调整高度'],
    ['X × 2', '对准自己的墙或顶板，2.5 秒内再次确认拆除，返还一份材料'],
  ] },
  { title: '基地与舰内', rows: [
    ['F', '与附近设施、人物交互'],
    ['鼠标左键 / 右键', '左手 / 右手拿起或放下附近遗物（基地）'],
    ['Esc', '关闭设置或当前支持退出的界面'],
  ] },
] as const;

/** 小键帽与用途文字；纯展示，不装配新的输入监听或点击动作。 */
export function createControlHint(control: { key: string; label: string }): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = 'ak-context-control';
  const key = document.createElement('kbd');
  key.textContent = control.key;
  const label = document.createElement('span');
  label.textContent = control.label;
  el.append(key, label);
  return el;
}

export function createControlGuide(): HTMLDivElement {
  const guide = document.createElement('div');
  guide.className = 'ak-control-guide';
  const touch = document.documentElement.classList.contains('touch-mode');
  const groups = touch ? [
    {title:'触屏操作',rows:[['左下摇杆','移动 / 操船'],['右侧滑动','转动视角'],['画面双指捏合','缩放镜头'],['发射','长按连续发射'],['跳跃','点击或按住跳跃'],['交互 / 停靠','附近设施、登船、对话、停靠'],['地图','单指拖动、双指缩放、点按标记']]},
    {title:'物资与基地',rows:[['底部六格','触摸选中物资，再点取消'],['背包','点击操作，长按拖动整理、配置出击槽'],['左手 / 右手','拿起或放下附近遗物'],['＋ / －','镜头缩放'],['友军','打开友军详情与关注位'],['据点增幅旁 ?','查看节点收益与维修方式'],['建造','选中墙或顶板，可点转角、微调、悬空。瞄准自己的构件，点拆除后再次确认']]}] : CONTROL_GROUPS;
  for (const group of groups) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = group.title;
    section.appendChild(heading);
    for (const [key, label] of group.rows) {
      const row = document.createElement('div');
      row.className = 'ak-control-guide-row';
      const cap = document.createElement('kbd');
      cap.textContent = key;
      const description = document.createElement('span');
      description.textContent = label;
      row.append(cap, description);
      section.appendChild(row);
    }
    guide.appendChild(section);
  }
  return guide;
}
