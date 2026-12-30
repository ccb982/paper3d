// Shared player-facing node guide. Values follow gameplay configuration.
import quota from '../../config/manufactureQuota.json';
import tech from '../../config/shipTech.json';
import type {AllySupport} from '../../systems/ally/AllyProgression';

export const relayPct=(n:number)=>Number((n*100).toFixed(2))+'%';
const thresholds=[...new Set(tech.relayThresholdsByTier.filter(n=>n>0))].join(' / ');
const steps=Array.from({length:quota.maxPerRelay-quota.perRelay+1},(_,i)=>'+'+(quota.perRelay+i)).join(' / ');

export function relayBenefitsHTML():string {
  return `<div class="relay-guide-benefits">
    <p><b>永久增产</b>：每修好一座中继节点，次日起自动增加制造配额。许多道具除了材料还需要消耗配额，因此修节点能让你每天制造更多装备。当天依次维修的收益为 ${steps} 点/日，之后每座 +${quota.maxPerRelay}；次日重新计序。修好的节点全局唯一、永久保存，不必重复维修。</p>
    <p><b>据点支援</b>：已修节点在半径 ${tech.relaySupportRadius}m 内，舰船在自身支援范围内，向友军额外提供玩家属性。初始继承 ${relayPct(tech.allySupportBase.bonus)} 攻击及 ${relayPct(tech.allySupportBase.health)} 生命等属性；每修一座，全网络增幅永久上涨，未研发时每项增加 ${tech.allySupportPerRelay.bonus*100} 个百分点。舰船科技强化每座节点的成长系数。范围边缘逐渐衰减，重叠不叠加。</p>
    <p><b>科技解锁</b>：累计维修 ${thresholds} 座节点是舰船高级科技与制造研发的解锁门槛，帮助获得更强装备。</p>
    <p><b>风险与探索</b>：白天搜寻节点、部署友军、维修，夜晚回防。当天修得越多，后续袭击与总攻越强；次日重置额外难度，永久收益保留。</p>
  </div>`;
}
export function relayRepairHTML():string {
  return `<p><b>怎么修？</b> 按 Q 打开地图寻找橙色菱形，提前部署友军和墙体。靠近后按 F：有可露希尔无人机时由其维修 ${quota.relay.droneSeconds} 秒，玩家可战斗，但不能离节点超过 ${quota.relay.droneRange}m；没有无人机时亲自维修 ${quota.relay.seconds} 秒，期间站定停火。Shift+F 强制亲修；手机点击相应交互按钮。抵挡 ${quota.relay.waves.length} 波袭击，维修中断进度清零。</p>`;
}
export function relayCurrentSupportHTML(s:AllySupport):string {
  return `<p><b>当前核心区继承</b>：攻击 ${relayPct(s.bonus)} · 生命 ${relayPct(s.health)} · 防御 ${relayPct(s.defense)} · 攻速 ${relayPct(s.tempo)} · 回血 ${relayPct(s.recovery)} · 暴击 ${relayPct(s.critical)} · 闪避 ${relayPct(s.avoidance)}（舰船半径 ${s.radius}m / 节点 ${tech.relaySupportRadius}m）</p>`;
}
