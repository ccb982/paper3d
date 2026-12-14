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

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../stores/useAppStore';
import { PreviewRenderer, setShowNoiseGlobal, type PreviewTexture } from './preview/PreviewRenderer';
import {
  getFluidCloudTexture, rebuildFluidCloudTexture, loadCloudParams, saveCloudParams,
  type CloudParams, type CloudField,
} from './cloudField';
import { ThumbnailRenderer } from './preview/ThumbnailRenderer';
import { getFtxTextures, listTextureSlots } from './texturePool';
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
  cloud: '流体云',
};

/** 云参数滑条（流体云：改完点「重新生成」） */
const CLOUD_SLIDERS: { key: keyof CloudParams; label: string; min: number; max: number; step: number }[] = [
  { key: 'density', label: '云量', min: 0.1, max: 1, step: 0.05 },
  { key: 'wind', label: '风速', min: 0, max: 2, step: 0.05 },
  { key: 'seconds', label: '时长', min: 2, max: 30, step: 1 },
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
  /** ★ 只保留流体云（不再提供 fbm / 分形杂色生成） */
  const [cloud, setCloud] = useState<CloudParams>(() => loadCloudParams());
  /** 查看密度图本身（不叠加特效调制） */
  const [showNoise, setShowNoise] = useState<boolean>(() => localStorage.getItem('vfx-show-noise-v1') === '1');
  const [fluidField, setFluidField] = useState<CloudField | null>(null);
  const [rendererReady, setRendererReady] = useState(false);
  const fluidRef = useRef<CloudField | null>(null);
  const thumbRef = useRef<HTMLCanvasElement>(null);
  const thumbGlRef = useRef<ThumbnailRenderer | null>(null);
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

  // ★ 流体云纹理（进程内缓存，三个预览共用同一份 CPU 数据）
  const cloudTex = fluidField?.texture ?? null;

  // ★ 把「查看噪声」下发到所有预览渲染器；并把缩略图改成 GPU 直出当前云纹理
  useEffect(() => {
    setShowNoiseGlobal(showNoise);
    try {
      localStorage.setItem('vfx-show-noise-v1', showNoise ? '1' : '0');
    } catch {
      // 忽略
    }
  }, [showNoise]);

  // ★ 生成/重建流体云：用预览渲染器的 WebGL 上下文 + 本仓库的 FluidSolver
  //   （游戏那份 fluid 就是这个目录搬过去的，所以这里是「同源」而不是「再搬一次」）
  const rebuildFluidCloud = useCallback(() => {
    const gl = rendererRef.current?.getRenderer();
    if (!gl) return;
    fluidRef.current = rebuildFluidCloudTexture(gl, cloud);
    setFluidField(fluidRef.current);
    setCloud(loadCloudParams());
  }, [cloud]);

  // 首次进入：等渲染器就绪后生成一次（缓存命中则直接复用）
  useEffect(() => {
    if (fluidRef.current || !rendererReady) return;
    const gl = rendererRef.current?.getRenderer() ?? null;
    const f = getFluidCloudTexture(gl, cloud);
    if (!f) return;
    fluidRef.current = f;
    setFluidField(f);
  }, [rendererReady, cloud]);

  // 卸载时不销毁进程内缓存（其它预览还要用）

  const setCloudPatch = (patch: Partial<CloudParams>) => {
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
    cloud: { tex: cloudTex, scale: 1, wind: cloud.wind },
  });
  texRef.current = {
    mode: texCfg.mode, tex: ftxTex, tile: texCfg.tile, gain: texCfg.gain,
    cloud: { tex: cloudTex, scale: 1, wind: cloud.wind },
  };

  // ★ 缩略图：GPU 直出当前流体云纹理（无需 CPU 绘制）
  useEffect(() => {
    const cv = thumbRef.current;
    if (!cv) return;
    if (!thumbGlRef.current) thumbGlRef.current = new ThumbnailRenderer(cv);
    thumbGlRef.current.render(cloudTex ?? null);
  }, [cloudTex]);

  useEffect(() => () => {
    thumbGlRef.current?.dispose();
    thumbGlRef.current = null;
  }, []);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new PreviewRenderer(canvas);
    rendererRef.current = renderer;
    setRendererReady(true);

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
      setRendererReady(false);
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
                      : m === 'cloud' ? '1 采样：流体云密度（与游戏天上的云同一套求解器），烟/尘首选'
                        : '纯几何 / 程序化，零采样'}
                >
                  {MODE_LABEL[m]}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '4px', marginTop: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '11px', color: '#888' }}>云纹理</span>
              <button
                style={{ ...CHIP, background: '#2d2d44', color: '#9ad6ff' }}
                onClick={rebuildFluidCloud}
                title="用本仓库 FluidSolver（与游戏 CloudSolver 同一套参数）重跑一次，约 20 步"
              >
                {fluidField ? `重新生成（${fluidField.steps} 步）` : '等待渲染器…'}
              </button>
              <span style={{ fontSize: '10px', color: '#666' }}>
                同一份供小预览 / 缩略图 / 大预览共用
              </span>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px', fontSize: '11px', color: '#9ad6ff' }}>
              <input type="checkbox" checked={showNoise} onChange={e => setShowNoise(e.target.checked)} />
              查看流体云本身（预览直接输出密度）
            </label>
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px', alignItems: 'center' }}>
              <canvas
                ref={thumbRef}
                width={128}
                height={128}
                style={{ width: '64px', height: '64px', border: '1px solid #333' }}
              />
              <span style={{ fontSize: '10px', color: '#666', lineHeight: 1.6 }}>
                流体云（GPU 直出，{fluidField ? fluidField.steps : 0} 步）
                <br />
                灰度 = 密度（alpha）
              </span>
            </div>

            <div style={{ marginTop: '6px', borderLeft: '2px solid #00b894', paddingLeft: '6px' }}>
              <p style={{ fontSize: '10px', color: '#777', margin: '0 0 2px', lineHeight: 1.5 }}>
                流体云：alpha = 密度，一次采样；改完点「重新生成」
              </p>
              {CLOUD_SLIDERS.map(s => (
                <div key={s.key} style={{ ...LABEL, marginTop: '3px' }}>
                  <span>{s.label}</span>
                  <input
                    type="range" min={s.min} max={s.max} step={s.step}
                    value={cloud[s.key] as number}
                    style={{ flex: 1, margin: '0 6px' }}
                    onChange={e => setCloudPatch({ [s.key]: parseFloat(e.target.value) } as Partial<CloudParams>)}
                  />
                  <span style={{ width: '34px', textAlign: 'right', color: '#888' }}>
                    {(cloud[s.key] as number).toFixed(s.step >= 1 ? 0 : 2)}
                  </span>
                </div>
              ))}
            </div>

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
                    ? `流体云：512² 求解 ${cloud.seconds}s，alpha = 密度`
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
