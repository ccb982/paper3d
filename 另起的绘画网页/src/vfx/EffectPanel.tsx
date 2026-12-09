// ============================================================
// EffectPanel —— 主页面统一的「特效预设」面板
// ============================================================
// 「击中形状」不再单独占一个标签，而是作为预设列表里的第一项：
//   击中形状 / 环 / 条带尾气 / 火花 / 地面灼烧
// 选中「击中形状」渲染形状编辑器，其余渲染对应预设参数与预览。

import { useState } from 'react';
import { EffectShapePanel } from '../effectShape/EffectShapePanel';
import { PresetPanel } from './PresetPanel';
import { PRESETS, type PresetId } from './presets';

const CHIP: React.CSSProperties = {
  padding: '4px 8px', borderRadius: '4px', border: 'none', cursor: 'pointer',
  fontSize: '11px', background: '#2d2d44', color: '#ddd',
};

type Tab = 'shape' | PresetId;

const TABS: { id: Tab; name: string }[] = [
  { id: 'shape', name: '击中形状' },
  ...PRESETS.map(p => ({ id: p.id as Tab, name: p.name })),
];

export function EffectPanel() {
  const [tab, setTab] = useState<Tab>('shape');

  return (
    <div style={{ padding: '10px', borderTop: '1px solid #333' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ color: '#a29bfe' }}>✦ 特效预设</strong>
        <span style={{ fontSize: '10px', color: '#666' }}>形状 / 环 / 条带 / 烟雾 / 火花 / 灼烧</span>
      </div>

      <div style={{ display: 'flex', gap: '4px', marginTop: '8px', flexWrap: 'wrap' }}>
        {TABS.map(t => (
          <button
            key={t.id}
            style={{
              ...CHIP,
              background: tab === t.id ? '#a29bfe' : '#2d2d44',
              color: tab === t.id ? '#111' : '#ddd',
            }}
            onClick={() => setTab(t.id)}
          >
            {t.name}
          </button>
        ))}
      </div>

      <div style={{ marginTop: '8px' }}>
        {tab === 'shape'
          ? <EffectShapePanel embedded />
          : <PresetPanel embedded active={tab} hideTabs />}
      </div>
    </div>
  );
}
