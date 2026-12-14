// ============================================================
// VfxStage —— 主页面右侧「大特效预览」视图
// ============================================================
// 用途：左侧处理完纹理后，点击左侧特效预览 → 右侧大区域切换到这里，
//   跟换视图一样：直接复用当前右侧的纹理数据（图层 FTX 底图 / 画布快照）。
// 支持无纹理：纹理开关关闭或没有纹理时，用形状填充色 / 程序化预设绘制。
//
// 两种模式：
//   shape  —— 程序化击中形状：多图层同时变形，纹理裁剪进形状内部
//   preset —— 环 / 条带 / 烟雾 / 火花 / 灼烧：程序化绘制 + 可选纹理贴片

import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../stores/useAppStore';
import { PRESETS, loadPresetValues, loadPresetTextures, type PresetId } from './presets';
import { PreviewRenderer } from './preview/PreviewRenderer';
import { getFtxTextures } from './texturePool';
import { getFluidCloudTexture, loadCloudParams, type CloudField } from './cloudField';
import { hslToRgb01 } from './model';
import {
  generateVariant, randomSeed, shapeSeed, tickVariant, variantDuration,
} from '../effectShape/variantGenerator';
import type { EffectShapeDef } from '../effectShape/types';

export type PreviewKind = 'shape' | PresetId;

interface VfxStageProps {
  kind: PreviewKind;
  onKindChange: (kind: PreviewKind) => void;
  onClose: () => void;
  /** 打开预览时抓取的主画布快照（没有图层纹理时的兜底） */
  snapshot?: HTMLImageElement | null;
}

const KIND_TABS: { id: PreviewKind; name: string }[] = [
  { id: 'shape', name: '击中形状' },
  ...PRESETS.map(p => ({ id: p.id as PreviewKind, name: p.name })),
];

const DEFAULT_PARAMS: EffectShapeDef['params'] = {
  distortion: { amplitude: 0.03, frequency: 8, randomRange: 0.6 },
  rotation: { min: 0, max: Math.PI * 2 },
  expand: { xMin: 1.3, xMax: 2.5, yMin: 1.3, yMax: 2.5, duration: 0.5, easing: 'easeOut' },
  spinWhileExpand: true,
  spinSpeed: 2,
};

function bboxOf(pts: { x: number; y: number }[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return isFinite(minX)
    ? { x: minX, y: minY, w: Math.max(1e-6, maxX - minX), h: Math.max(1e-6, maxY - minY) }
    : { x: 0, y: 0, w: 1, h: 1 };
}

function centroid(pts: { x: number; y: number }[]) {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p.x; cy += p.y; }
  const n = pts.length || 1;
  return { x: cx / n, y: cy / n };
}

const CHIP: React.CSSProperties = {
  padding: '4px 10px', borderRadius: '4px', border: 'none', cursor: 'pointer',
  fontSize: '12px', background: '#2d2d44', color: '#ddd',
};

export function VfxStage({ kind, onKindChange, onClose, snapshot }: VfxStageProps) {
  const layers = useAppStore(s => s.layers);
  const regionEntities = useAppStore(s => s.regionEntities);
  const frameDataMap = useAppStore(s => s.frameDataMap);
  const effectShapes = useAppStore(s => s.effectShapes);
  const imageState = useAppStore(s => s.imageState);
  const canvasWidth = useAppStore(s => s.canvasWidth);
  const canvasHeight = useAppStore(s => s.canvasHeight);
  const activeLayerId = useAppStore(s => s.activeLayerId);

  const [playing, setPlaying] = useState(true);
  const [loop, setLoop] = useState(true);
  const [useTexture, setUseTexture] = useState(true);
  const [bg, setBg] = useState<'dark' | 'checker'>('dark');
  const [seed, setSeed] = useState(() => randomSeed());
  const [restartKey, setRestartKey] = useState(0);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const glRendererRef = useRef<PreviewRenderer | null>(null);
  const texCache = useRef(new Map<ImageData, HTMLCanvasElement>());
  const elapsedRef = useRef(0);
  const presetValuesRef = useRef(loadPresetValues());
  const presetTexRef = useRef(loadPresetTextures());
  const cloudParamsRef = useRef(loadCloudParams());
  /** ★ 流体云纹理（进程内缓存，与小预览/缩略图共用同一份回读数据） */
  const cloudFieldRef = useRef<CloudField | null>(null);
  const lastReadRef = useRef(0);

  /** ImageData → canvas（带缓存，避免每帧 putImageData） */
  const toCanvas = (img: ImageData): HTMLCanvasElement => {
    const hit = texCache.current.get(img);
    if (hit) return hit;
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d')!.putImageData(img, 0, 0);
    texCache.current.set(img, c);
    return c;
  };

  /** 图层纹理：残差合成图优先（已含基础色），否则底图 */
  const textureOf = (layerId: string): HTMLCanvasElement | null => {
    if (!useTexture) return null;
    const fd = frameDataMap[layerId];
    if (!fd) return null;
    const img = fd.boundResidualTexture ?? fd.boundBaseTexture ?? fd.residualTexture ?? fd.baseTexture;
    return img ? toCanvas(img) : null;
  };

  const layerShapes = useMemo(() => {
    return layers
      .filter(l => l.id !== imageState.imageLayerId)
      .map(l => {
        const outer = regionEntities[l.id]?.[0]?.boundary?.[0];
        if (!outer || outer.length < 3) return null;
        const bbox = regionEntities[l.id]?.[0]?.worldBbox ?? bboxOf(outer);
        return {
          layerId: l.id,
          name: l.name,
          outline: outer.map(p => ({ x: p.x, y: p.y })),
          bbox,
        };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
  }, [layers, regionEntities, imageState.imageLayerId]);

  /** 与 EffectShapePanel 同口径：轮廓匹配才复用已存配置 */
  const defs: EffectShapeDef[] = useMemo(() => {
    return layerShapes.map((s, i) => {
      const prev = effectShapes[s.layerId];
      const base = prev && prev.outline && prev.outline.length === s.outline.length ? prev : undefined;
      return {
        id: i,
        name: s.name,
        outline: s.outline,
        fill: base?.fill ?? { h: 0.55, s: 0.8, l: 0.6, a: 1 },
        residualTex: base?.residualTex,
        visible: base?.visible ?? true,
        params: base?.params ?? DEFAULT_PARAMS,
      };
    });
  }, [layerShapes, effectShapes]);

  const variants = useMemo(
    () => defs.map((d, i) => generateVariant(d, shapeSeed(seed, i))),
    [defs, seed],
  );

  const shapeTextureSource = useTexture
    ? (layerShapes.some(s => textureOf(s.layerId)) ? '图层纹理' : (snapshot ? '画布快照' : '无纹理'))
    : '无纹理';

  // 重置播放进度
  useEffect(() => {
    elapsedRef.current = 0;
  }, [kind, restartKey]);

  // 绘制循环
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let cssW = 1, cssH = 1;
    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      cssW = Math.max(1, Math.floor(rect.width));
      cssH = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    const totalShapeTime = defs.length > 0
      ? Math.max(...defs.map(d => variantDuration(d))) + 0.6
      : 1;

    const drawShapes = (time: number) => {
      if (defs.length === 0) return;
      ctx.clearRect(0, 0, cssW, cssH);
      // 全局世界范围（保留图层相对位置），等比适配画布
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const s of layerShapes) {
        const b = s.bbox;
        minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
      }
      const bw = Math.max(1e-6, maxX - minX);
      const bh = Math.max(1e-6, maxY - minY);
      const pad = 48;
      const s = Math.min((cssW - pad * 2) / bw, (cssH - pad * 2) / bh);
      const ox = cssW / 2 - (minX + bw / 2) * s;
      const oy = cssH / 2 - (minY + bh / 2) * s;

      for (let i = 0; i < defs.length; i++) {
        const def = defs[i];
        if (!(def.visible ?? true)) continue;
        const v = variants[i];
        if (!v) continue;
        const pose = tickVariant(v, time, def);
        const c = centroid(def.outline);
        const csx = ox + c.x * s;
        const csy = oy + c.y * s;

        ctx.save();
        ctx.translate(csx, csy);
        ctx.rotate(pose.angle);
        ctx.scale(pose.scaleX, pose.scaleY);
        ctx.translate(-csx, -csy);

        // 形状路径
        ctx.beginPath();
        for (let j = 0; j < v.vertices.length; j++) {
          const px = ox + v.vertices[j].x * s;
          const py = oy + v.vertices[j].y * s;
          if (j === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();

        const layerTex = textureOf(layerShapes[i].layerId);
        const tex = useTexture ? (layerTex ?? snapshot ?? null) : null;
        const [r, g, b] = hslToRgb01(def.fill.h, def.fill.s, def.fill.l);
        const fillA = def.fill.a * (tex ? 0.35 : 1);
        ctx.fillStyle = `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${fillA.toFixed(3)})`;
        ctx.fill();

        // 纹理裁剪进形状：优先区域纹理（对齐区域 bbox），否则整张画布快照
        if (tex) {
          ctx.save();
          ctx.clip();
          const bb = layerShapes[i].bbox;
          if (layerTex) {
            ctx.drawImage(tex, ox + bb.x * s, oy + bb.y * s, bb.w * s, bb.h * s);
          } else {
            ctx.drawImage(tex, ox, oy, canvasWidth * s, canvasHeight * s);
          }
          ctx.restore();
        }

        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    };

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;

      // 预设参数 / 纹理绑定：边改边看（低频读 localStorage）
      if (now - lastReadRef.current > 400) {
        presetValuesRef.current = loadPresetValues();
        presetTexRef.current = loadPresetTextures();
        const cp = loadCloudParams();
        cloudParamsRef.current = cp;
        // ★ 云纹理唯一来源：流体云（命中缓存时零成本；参数改了才会重跑求解器）
        const f = getFluidCloudTexture(glRendererRef.current?.getRenderer() ?? null, cp);
        if (f) cloudFieldRef.current = f;
        lastReadRef.current = now;
      }

      if (playing) elapsedRef.current += dt;

      if (kind === 'shape') {
        const t = loop
          ? elapsedRef.current % totalShapeTime
          : Math.min(elapsedRef.current, totalShapeTime);
        drawShapes(t);
      } else {
        // 预设走 GPU 预览（renderer.render），这里只准备参数与纹理槽
        const pid = kind as PresetId;
        const params = presetValuesRef.current[pid]
          ?? PRESETS.find(p => p.id === pid)?.defaults
          ?? {};
        const cfg = presetTexRef.current[pid];
        const firstSlot = Object.keys(frameDataMap).find(k => !!frameDataMap[k]);
        const slotId = !useTexture || !cfg || cfg.mode === 'none'
          ? null
          : cfg.slot === 'auto'
            ? (activeLayerId && frameDataMap[activeLayerId] ? activeLayerId : (firstSlot ?? null))
            : cfg.slot;
        const tex = slotId ? getFtxTextures(slotId, frameDataMap[slotId]) : null;
        const cp = cloudParamsRef.current;
        const cf = cloudFieldRef.current;
        const time = loop ? elapsedRef.current : Math.min(elapsedRef.current, 4);
        glRendererRef.current?.render(pid, params, time, {
          mode: cfg?.mode ?? 'none',
          tex,
          tile: cfg?.tile ?? 1,
          gain: cfg?.gain ?? 1,
          // ★ 云纹理恒定绑定（流体云是唯一噪声来源），纹理模式只决定可见颜色
          cloud: cf ? { tex: cf.texture, scale: 1, wind: cp.wind } : null,
        });
      }
      raf = requestAnimationFrame(tick);
    };

    // 首帧先清屏，保证暂停时也有画面（形状预览走 2D；预设由 GPU 渲染器自身出图）
    if (kind === 'shape') drawShapes(elapsedRef.current);

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, playing, loop, useTexture, seed, defs, variants, layerShapes, snapshot, canvasWidth, canvasHeight, frameDataMap, activeLayerId]);

  // GPU 预览渲染器（预设用；与 2D 形状预览并存，只切显隐）
  useEffect(() => {
    const canvas = glCanvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const renderer = new PreviewRenderer(canvas);
    glRendererRef.current = renderer;
    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      renderer.setSize(Math.max(1, rect.width), Math.max(1, rect.height));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
      renderer.dispose();
      glRendererRef.current = null;
    };
  }, []);

  const restart = () => {
    elapsedRef.current = 0;
    setRestartKey(k => k + 1);
  };

  const reroll = () => {
    setSeed(randomSeed());
    elapsedRef.current = 0;
  };

  const textureLabel = kind === 'shape'
    ? shapeTextureSource
    : (useTexture ? 'GPU 预览（纹理在左侧「纹理」小节绑定）' : '纹理已关闭');

  return (
    <div
      ref={wrapRef}
      style={{
        position: 'absolute', inset: 0, zIndex: 20,
        background: bg === 'checker'
          ? 'repeating-conic-gradient(#1b1b28 0% 25%, #14141d 0% 50%) 50% / 28px 28px'
          : '#0d0d15',
        overflow: 'hidden',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ position: 'absolute', inset: 0, display: 'block' }}
      />
      <canvas
        ref={glCanvasRef}
        style={{
          position: 'absolute', inset: 0, display: kind === 'shape' ? 'none' : 'block',
          width: '100%', height: '100%', pointerEvents: 'none',
        }}
      />

      {/* 顶部工具条 */}
      <div style={{
        position: 'absolute', top: 0, left: 0, right: 0,
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px',
        padding: '8px 12px',
        background: 'linear-gradient(to bottom, rgba(10,10,18,0.92), rgba(10,10,18,0.65))',
        borderBottom: '1px solid rgba(255,255,255,0.08)',
      }}>
        <button
          onClick={onClose}
          style={{ ...CHIP, background: '#e94560', color: '#fff', fontWeight: 600 }}
          title="返回纹理编辑视图"
        >
          ← 返回纹理
        </button>

        <strong style={{ color: '#a29bfe', fontSize: '13px' }}>✦ 特效预览</strong>

        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
          {KIND_TABS.map(t => (
            <button
              key={t.id}
              onClick={() => onKindChange(t.id)}
              style={{
                ...CHIP,
                background: kind === t.id ? '#a29bfe' : '#2d2d44',
                color: kind === t.id ? '#111' : '#ddd',
              }}
            >
              {t.name}
            </button>
          ))}
        </div>

        <div style={{ flex: 1 }} />

        <button
          onClick={() => setPlaying(p => !p)}
          style={{ ...CHIP, background: playing ? '#e17055' : '#52c41a', color: '#fff' }}
        >
          {playing ? '⏸ 暂停' : '▶ 播放'}
        </button>
        <button onClick={restart} style={CHIP}>⟲ 重放</button>
        {kind === 'shape' && (
          <button onClick={reroll} style={CHIP} title="换一组随机旋转 / 扭曲 / 外扩">🎲 随机</button>
        )}
        <button onClick={() => setLoop(l => !l)} style={{ ...CHIP, background: loop ? '#6c5ce7' : '#2d2d44', color: '#fff' }}>
          {loop ? '循环 ON' : '循环 OFF'}
        </button>
        <button
          onClick={() => setUseTexture(v => !v)}
          style={{ ...CHIP, background: useTexture ? '#00b894' : '#2d2d44', color: useTexture ? '#fff' : '#aaa' }}
          title="关闭后不读取纹理，纯填充色 / 程序化绘制"
        >
          {useTexture ? '纹理 ON' : '无纹理'}
        </button>
        <button onClick={() => setBg(b => (b === 'dark' ? 'checker' : 'dark'))} style={CHIP}>
          {bg === 'dark' ? '背景：深色' : '背景：棋盘'}
        </button>
        <span style={{ fontSize: '11px', color: '#888' }}>纹理：{textureLabel}</span>
      </div>

      {/* 无形状提示 */}
      {kind === 'shape' && defs.length === 0 && (
        <div style={{
          position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: '#888', fontSize: '13px', pointerEvents: 'none', textAlign: 'center', lineHeight: 1.8,
        }}>
          暂无可预览的形状<br />
          <span style={{ fontSize: '11px', color: '#666' }}>
            先在左侧图层画好区域，点「🔄 刷新图层」生成区域实体
          </span>
        </div>
      )}
    </div>
  );
}
