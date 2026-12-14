// ============================================================
// PresetPanel —— 主页面「特效预设库」（环 / 条带尾气 / 烟雾 / 火花 / 地面灼烧）
// ============================================================
// 对应文档 §26.1 / §26.2 / §27.8：基础页面维护类型预设，
// 新页面（VfxEditor）把它们当节点模板使用。
//
// v0.9 变更：
//   · 预览从 Canvas2D 换成 GPU（preview/PreviewRenderer）：真的跑 FTX 双通道解算；
//   · 新增「纹理」小节：mode（无 / 解码色 / FTX 双通道）+ 来源图层 + 平铺 + 增益，
//     解决"不知道怎么给我的 ftx 纹理"——选来源图层即可，UV 由 type 决定。

import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../stores/useAppStore';
import { PreviewRenderer, setShowNoiseGlobal, type PreviewTexture } from './preview/PreviewRenderer';
import { getFtxTextures, listTextureSlots } from './texturePool';
import {
  getCloudTexture, loadCloudParams, saveCloudParams, type CloudNoiseParams,
} from './cloudNoise';
import type { NodeTexture, TexMode } from './model';
import {
  loadPresetValues, savePresetValues, resetPresetValue,
  loadPresetTextures, savePresetTextures, resetPresetTexture,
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

const CHIP: React.CSSProperties = {
  padding: '3px 8px', borderRadius: '4px', border: 'none', cursor: 'pointer',
  fontSize: '11px', background: '#2d2d44', color: '#ddd',
};

const MODE_LABEL: Record<TexMode, string> = {
  none: '无纹理',
  rgba: '解码色',
  ftx: 'FTX 双通道',
  cloud: '云噪声',
};

/** 云参数滑条定义（与游戏 CloudSolver / cloudNoise 同口径） */
const CLOUD_SLIDERS: { key: keyof CloudNoiseParams; label: string; min: number; max: number; step: number }[] = [
  { key: 'scale', label: '频率', min: 0.5, max: 10, step: 0.1 },
  { key: 'octaves', label: '层数', min: 1, max: 6, step: 1 },
  { key: 'persistence', label: '衰减', min: 0.2, max: 0.8, step: 0.05 },
  { key: 'warp', label: '翻卷', min: 0, max: 3, step: 0.05 },
  { key: 'coverage', label: '云缝', min: 0, max: 0.8, step: 0.02 },
  { key: 'contrast', label: '对比', min: 0.5, max: 4, step: 0.1 },
  { key: 'density', label: '密度', min: 0.1, max: 1, step: 0.05 },
  { key: 'wind', label: '风速', min: 0, max: 2, step: 0.05 },
];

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
  const [textures, setTextures] = useState<Record<PresetId, NodeTexture>>(() => loadPresetTextures());
  const [cloud, setCloud] = useState<CloudNoiseParams>(() => loadCloudParams());
  /** ★ 查看分形杂色本身（不叠加任何特效调制） */
  const [showNoise, setShowNoise] = useState<boolean>(() => localStorage.getItem('vfx-show-noise-v1') === '1');
  const thumbRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<PreviewRenderer | null>(null);

  const frameDataMap = useAppStore(s => s.frameDataMap);
  const layers = useAppStore(s => s.layers);
  const activeLayerId = useAppStore(s => s.activeLayerId);

  const preset = PRESETS.find(p => p.id === active)!;
  const current = values[active] ?? preset.defaults;
  const texCfg = textures[active] ?? preset.texture;

  const slots = useMemo(
    () => listTextureSlots(frameDataMap, layers.map(l => ({ id: l.id, name: l.name }))),
    [frameDataMap, layers],
  );

  /** 解析纹理槽：'auto' = 当前激活图层 → 退化为第一个有纹理的图层 */
  const resolvedSlot = useMemo(() => {
    if (texCfg.slot === null) return null;
    if (texCfg.slot !== 'auto') return texCfg.slot;
    if (activeLayerId && frameDataMap[activeLayerId]) return activeLayerId;
    return slots[0]?.id ?? null;
  }, [texCfg.slot, activeLayerId, frameDataMap, slots]);

  const ftxTex = useMemo(
    () => (resolvedSlot ? getFtxTextures(resolvedSlot, frameDataMap[resolvedSlot]) : null),
    [resolvedSlot, frameDataMap],
  );

  // 云噪声纹理：参数一变就重建（CPU 生成，几毫秒），动画靠 shader 滚动 UV
  const cloudTex = useMemo(() => getCloudTexture(cloud), [cloud]);

  // ★ 把「查看噪声」下发到所有预览渲染器；并把密度画成缩略图，让用户直接看到噪声形状
  useEffect(() => {
    setShowNoiseGlobal(showNoise);
    try {
      localStorage.setItem('vfx-show-noise-v1', showNoise ? '1' : '0');
    } catch {
      // 忽略
    }
    const cv = thumbRef.current;
    if (!cv) return;
    const img = cloudTex.image as { data?: Uint8Array; width?: number } | undefined;
    const src = img?.data;
    if (!src) return;
    const w = img?.width ?? 256;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const out = ctx.createImageData(w, w);
    for (let i = 0; i < w * w; i++) {
      const v = src[i * 4];          // rgb 都是密度
      out.data[i * 4] = v;
      out.data[i * 4 + 1] = v;
      out.data[i * 4 + 2] = v;
      out.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
  }, [showNoise, cloudTex]);

  const setCloudPatch = (patch: Partial<CloudNoiseParams>) => {
    setCloud(prev => {
      const next = { ...prev, ...patch };
      saveCloudParams(next);
      return next;
    });
  };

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

  const setTex = (patch: Partial<NodeTexture>) => {
    setTextures(prev => {
      const next = { ...prev, [active]: { ...(prev[active] ?? preset.texture), ...patch } };
      savePresetTextures(next);
      return next;
    });
  };

  const resetActive = () => {
    setValues(prev => {
      const next: PresetValues = { ...prev, [active]: resetPresetValue(active) };
      savePresetValues(next);
      return next;
    });
    setTextures(prev => {
      const next = { ...prev, [active]: resetPresetTexture(active) };
      savePresetTextures(next);
      return next;
    });
  };

  // 渲染循环（参数/纹理走 ref，改滑块不重建渲染器）
  const currentRef = useRef(current);
  currentRef.current = current;
  const texRef = useRef<PreviewTexture>({
    mode: texCfg.mode, tex: ftxTex, tile: texCfg.tile, gain: texCfg.gain,
    cloud: { tex: cloudTex, scale: cloud.scale, wind: cloud.wind },
  });
  texRef.current = {
    mode: texCfg.mode, tex: ftxTex, tile: texCfg.tile, gain: texCfg.gain,
    cloud: { tex: cloudTex, scale: cloud.scale, wind: cloud.wind },
  };
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new PreviewRenderer(canvas);
    rendererRef.current = renderer;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      renderer.setSize(Math.max(1, rect.width), Math.max(1, rect.height));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const time = (now - start) / 1000;
      renderer.render(activeRef.current, currentRef.current, time, texRef.current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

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
        环 / 条带尾气 / 烟雾 / 火花 / 地面灼烧；参数与纹理绑定会保存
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
            title={onOpenPreview ? '点击在右侧大区域预览' : undefined}
          >
            <canvas
              ref={canvasRef}
              style={{
                width: '100%', height: '150px', display: 'block',
                background: '#12121f', borderRadius: '4px',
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

          {/* ---------- 纹理通道 ---------- */}
          <div style={{ marginTop: '8px', borderTop: '1px solid #333', paddingTop: '6px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '12px', color: '#8fd6ff' }}>纹理</strong>
              <span style={{ fontSize: '10px', color: '#666' }}>UV 由类型决定：{texCfg.uv}</span>
            </div>

            <div style={{ display: 'flex', gap: '4px', marginTop: '6px', flexWrap: 'wrap' }}>
              {(['none', 'rgba', 'ftx', 'cloud'] as TexMode[]).map(m => (
                <button
                  key={m}
                  style={{
                    ...CHIP,
                    background: texCfg.mode === m ? '#00b894' : '#2d2d44',
                    color: texCfg.mode === m ? '#111' : '#ddd',
                  }}
                  onClick={() => setTex({ mode: m })}
                  title={m === 'ftx'
                    ? 'base(HSL) + residual 两采样，与游戏 FTXQuad 同一段 GLSL 解算'
                    : m === 'rgba' ? '1 采样：用已解码的显示色，不再解算残差'
                      : m === 'cloud' ? '1 采样：分形杂色密度（与游戏天上的云同参数），烟/尘首选'
                        : '纯几何 / 程序化，零采样'}
                >
                  {MODE_LABEL[m]}
                </button>
              ))}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px', fontSize: '11px', color: '#9ad6ff' }}>
              <input type="checkbox" checked={showNoise} onChange={e => setShowNoise(e.target.checked)} />
              查看分形杂色本身（预览直接输出噪声）
            </label>
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px', alignItems: 'center' }}>
              <canvas
                ref={thumbRef}
                width={cloud.size}
                height={cloud.size}
                style={{ width: '64px', height: '64px', border: '1px solid #333', imageRendering: 'pixelated' }}
              />
              <span style={{ fontSize: '10px', color: '#666', lineHeight: 1.6 }}>
                周期 fbm，四边无缝可平铺<br />
                {cloud.size}² × {cloud.octaves} 层
              </span>
            </div>

            {texCfg.mode === 'cloud' && (
              <div style={{ marginTop: '6px', borderLeft: '2px solid #00b894', paddingLeft: '6px' }}>
                <p style={{ fontSize: '10px', color: '#777', margin: '0 0 2px', lineHeight: 1.5 }}>
                  fbm + 域扭曲 → 阈值侵蚀；rgb/a 都是密度，消费方一次采样
                </p>
                {CLOUD_SLIDERS.map(s => (
                  <div key={s.key} style={{ ...LABEL, marginTop: '3px' }}>
                    <span>{s.label}</span>
                    <input
                      type="range" min={s.min} max={s.max} step={s.step}
                      value={cloud[s.key] as number}
                      style={{ flex: 1, margin: '0 6px' }}
                      onChange={e => setCloudPatch({ [s.key]: parseFloat(e.target.value) } as Partial<CloudNoiseParams>)}
                    />
                    <span style={{ width: '34px', textAlign: 'right', color: '#888' }}>
                      {(cloud[s.key] as number).toFixed(s.step >= 1 ? 0 : 2)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {texCfg.mode !== 'cloud' && (
              <div style={{ ...LABEL, marginTop: '8px' }}>
                <span>来源图层</span>
                <select
                  value={texCfg.slot ?? ''}
                  onChange={e => setTex({ slot: e.target.value === '' ? null : e.target.value })}
                  style={{
                    flex: 1, marginLeft: '8px', background: '#1c1c2a', color: '#ddd',
                    border: '1px solid #333', borderRadius: '3px', fontSize: '11px', padding: '2px 4px',
                  }}
                >
                  <option value="auto">自动（当前图层）</option>
                  <option value="">不绑定</option>
                  {slots.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name}{s.hasFtx ? '' : '（无残差）'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {texCfg.mode !== 'cloud' && slots.length === 0 && (
              <p style={{ fontSize: '10px', color: '#e17055', margin: '6px 0 0', lineHeight: 1.6 }}>
                还没有可用的帧纹理：先在图层里导入/绘制并完成区域绑定，
                面板会自动列出可选图层。
              </p>
            )}

            <div style={LABEL}>
              <span>平铺</span>
              <input
                type="range" min={1} max={4} step={0.5}
                value={texCfg.tile}
                style={{ flex: 1, margin: '0 6px' }}
                onChange={e => setTex({ tile: parseFloat(e.target.value) })}
              />
              <span style={{ width: '30px', textAlign: 'right', color: '#888' }}>{texCfg.tile}</span>
            </div>

            <div style={LABEL}>
              <span>增益</span>
              <input
                type="range" min={0} max={2} step={0.05}
                value={texCfg.gain}
                style={{ flex: 1, margin: '0 6px' }}
                onChange={e => setTex({ gain: parseFloat(e.target.value) })}
              />
              <span style={{ width: '30px', textAlign: 'right', color: '#888' }}>{texCfg.gain.toFixed(2)}</span>
            </div>

            <p style={{ fontSize: '10px', color: '#666', margin: '6px 0 0', lineHeight: 1.5 }}>
              {texCfg.mode === 'ftx'
                ? `FTX：base HSL + 残差合成（${ftxTex?.frame?.base ? '已就绪' : '缺 base'} / ${ftxTex?.frame?.residual ? '残差就绪' : '缺残差'}）`
                : texCfg.mode === 'rgba'
                  ? `解码色：1 采样（${ftxTex?.color ? '已就绪' : '该图层无显示色'}）`
                  : texCfg.mode === 'cloud'
                    ? `云噪声：fbm 密度 ${cloud.size}²·${cloud.octaves} 层（与游戏云同参数）`
                    : '纯几何：环/灼烧为片元 SDF，烟/火花为程序化着色'}
            </p>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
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
