// ============================================================
// PresetPanel —— 主页面「特效预设库」（环 / 条带尾气 / 火花 / 地面灼烧）
// ============================================================
// 对应文档 §26.1 / §26.2：基础页面负责维护类型预设，
// 新页面（VfxEditor）把它们当节点模板使用。
// 本面板只做参数编辑 + 2D 预览 + 本地持久化，不产出运行时资产。
// 绘制函数已抽到 previewDraw.ts，供右侧大预览复用（含纹理贴图）。

import { useEffect, useRef, useState } from 'react';
import { drawPreset } from './previewDraw';
import {
  loadPresetValues, savePresetValues, resetPresetValue,
  PRESETS,
  type PresetId, type PresetValues,
} from './presets';

const BTN: React.CSSProperties = {
  padding: '4px 10px', borderRadius: '4px', border: 'none', cursor: 'pointer',
  fontSize: '12px', background: '#6c5ce7', color: '#fff',
};

const LABEL: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
  fontSize: '12px', color: '#aaa', marginTop: '6px',
};

interface PresetPanelProps {
  embedded?: boolean;
  /** 受控选中项（不传则内部自己管理） */
  active?: PresetId;
  /** 隐藏自带的预设标签行（外层已提供） */
  hideTabs?: boolean;
  /** 点击预览时打开右侧大预览 */
  onOpenPreview?: (id: PresetId) => void;
}

export function PresetPanel({
  embedded = false, active: activeProp, hideTabs = false, onOpenPreview,
}: PresetPanelProps = {}) {
  const [showPanel, setShowPanel] = useState(true);
  const [activeState, setActiveState] = useState<PresetId>('ring');
  const active = activeProp ?? activeState;
  const [values, setValues] = useState<PresetValues>(() => loadPresetValues());
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const preset = PRESETS.find(p => p.id === active)!;
  const current = values[active] ?? preset.defaults;

  const setParam = (key: string, v: number) => {
    setValues(prev => {
      const next: PresetValues = {
        ...prev,
        [active]: { ...(prev[active] ?? preset.defaults), [key]: v },
      };
      savePresetValues(next);
      return next;
    });
  };

  const resetActive = () => {
    setValues(prev => {
      const next: PresetValues = { ...prev, [active]: resetPresetValue(active) };
      savePresetValues(next);
      return next;
    });
  };

  // 预览循环
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const time = (now - start) / 1000;
      drawPreset(ctx, canvas.width, canvas.height, active, current, time);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, current]);

  const open = embedded || showPanel;
  return (
    <div style={embedded ? undefined : { padding: '10px', borderTop: '1px solid #333' }}>
      {!embedded && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ color: '#a29bfe' }}>✦ 特效预设库</strong>
          <button style={{ ...BTN, background: '#444' }} onClick={() => setShowPanel(!showPanel)}>
            {showPanel ? '收起' : '展开'}
          </button>
        </div>
      )}
      <p style={{ fontSize: '11px', color: '#888', marginTop: '4px' }}>
        环 / 条带尾气 / 火花 / 地面灼烧；参数会保存，供新页面装配时使用
      </p>

      {open && (
        <>
          {!hideTabs && (
            <div style={{ display: 'flex', gap: '4px', marginTop: '8px', flexWrap: 'wrap' }}>
              {PRESETS.map(p => (
                <button
                  key={p.id}
                  style={{
                    ...BTN,
                    padding: '4px 8px', fontSize: '11px',
                    background: active === p.id ? '#a29bfe' : '#2d2d44',
                    color: active === p.id ? '#111' : '#ddd',
                  }}
                  onClick={() => setActiveState(p.id)}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}

          <div
            style={{ position: 'relative', marginTop: '8px' }}
            onClick={() => onOpenPreview?.(active)}
            title={onOpenPreview ? '点击在右侧大区域预览（自动复用当前纹理）' : undefined}
          >
            <canvas
              ref={canvasRef}
              width={260}
              height={180}
              style={{
                width: '100%', background: '#12121f', borderRadius: '4px',
                border: '1px solid #333',
                cursor: onOpenPreview ? 'zoom-in' : 'default',
              }}
            />
            {onOpenPreview && (
              <span style={{
                position: 'absolute', right: '6px', bottom: '6px',
                fontSize: '10px', color: '#ddd', background: 'rgba(0,0,0,0.55)',
                padding: '2px 6px', borderRadius: '3px', pointerEvents: 'none',
              }}>⤢ 点击放大</span>
            )}
          </div>

          <p style={{ fontSize: '11px', color: '#666', margin: '6px 0 0' }}>{preset.desc}</p>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }}>
            <button style={{ ...BTN, background: '#444', padding: '2px 8px', fontSize: '11px' }} onClick={resetActive}>
              重置参数
            </button>
          </div>

          {preset.params.map(def => (
            <div key={def.key} style={LABEL}>
              <span>{def.label}</span>
              <input
                type="range"
                min={def.min}
                max={def.max}
                step={def.step}
                value={current[def.key] ?? def.min}
                style={{ flex: 1, margin: '0 6px' }}
                onChange={e => setParam(def.key, parseFloat(e.target.value))}
              />
              <span style={{ width: '34px', textAlign: 'right', color: '#888' }}>
                {(current[def.key] ?? 0).toFixed(def.step >= 1 ? 0 : 2)}
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
