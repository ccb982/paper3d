// ============================================================
// PresetPanel —— 主页面「特效预设库」（环 / 条带尾气 / 火花 / 地面灼烧）
// ============================================================
// 对应文档 §26.1 / §26.2：基础页面负责维护类型预设，
// 新页面（VfxEditor）把它们当节点模板使用。
// 本面板只做参数编辑 + 2D 预览 + 本地持久化，不产出运行时资产。

import { useEffect, useRef, useState } from 'react';
import { hslToRgb01 } from './model';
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

function colorOf(hue: number, alpha: number): string {
  const [r, g, b] = hslToRgb01(hue, 0.9, 0.62);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a.toFixed(3)})`;
}

/** 烟雾用低饱和 + 可调明度，避免看起来像发光球 */
function colorOfSmoke(hue: number, alpha: number, light: number): string {
  const [r, g, b] = hslToRgb01(hue, 0.35, light);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a.toFixed(3)})`;
}

/** 确定性噪声（同一 i/salt 每帧一致，避免预览闪烁） */
function hash01(i: number, salt: number): number {
  let x = Math.imul(i + 1, 374761393) + Math.imul(salt + 1, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function drawRing(ctx: CanvasRenderingContext2D, W: number, H: number, p: Record<string, number>, t: number) {
  const dur = Math.max(0.05, p.duration);
  const u = (t % dur) / dur;
  const e = 1 - Math.pow(1 - u, 3);
  const base = Math.min(W, H);
  const rad = (p.startSize + (p.endSize - p.startSize) * e) * base * 0.36;
  const cx = W / 2, cy = H / 2;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.shadowBlur = p.softness * 14;
  ctx.shadowColor = colorOf(p.hue, p.alpha * 0.8);

  // 主环：按 segments 切段，留小缺口
  const seg = Math.max(8, Math.round(p.segments));
  const step = (Math.PI * 2) / seg;
  const gap = 0.14;
  ctx.strokeStyle = colorOf(p.hue, p.alpha * (1 - u * 0.85));
  ctx.lineWidth = Math.max(1, p.width * base * (1 - u * 0.45));
  for (let i = 0; i < seg; i++) {
    ctx.beginPath();
    ctx.arc(cx, cy, rad, i * step + gap, (i + 1) * step - gap);
    ctx.stroke();
  }

  // 内缘：innerFade 越大越淡
  ctx.shadowBlur = 0;
  ctx.strokeStyle = colorOf(p.hue, p.alpha * (1 - p.innerFade) * (1 - u));
  ctx.lineWidth = Math.max(1, p.width * base * 0.35);
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(1, rad * 0.82), 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawRibbon(ctx: CanvasRenderingContext2D, W: number, H: number, p: Record<string, number>, t: number) {
  const life = Math.max(0.1, p.life);
  const u = (t % life) / life;
  const L = p.length * 100;
  const bend = (p.bend - 0.5) * 150;
  const cx = W / 2, cy = H / 2;

  const x0 = cx - L / 2, y0 = cy + 24;
  const x1 = cx + L / 2, y1 = cy - 24;
  const cxp = cx, cyp = cy - bend;
  const point = (uu: number) => {
    const m = 1 - uu;
    return {
      x: m * m * x0 + 2 * m * uu * cxp + uu * uu * x1,
      y: m * m * y0 + 2 * m * uu * cyp + uu * uu * y1,
    };
  };

  const steps = 26;
  const phase = t * p.scroll;
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < steps; i++) {
    const u0 = i / steps;
    const u1 = (i + 1) / steps;
    const a = point(u0);
    const b = point(u1);
    const wave = 0.35 + 0.65 * Math.max(0, Math.sin((u0 - phase) * Math.PI * 2));
    const fadeIn = Math.min(1, u0 * 3);
    const fadeOut = Math.max(0, 1 - u * 0.8);
    ctx.strokeStyle = colorOf(p.hue, p.alpha * fadeIn * fadeOut * wave);
    ctx.lineWidth = Math.max(1, p.width * 70 * (1 - p.taper * u0));
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSmoke(ctx: CanvasRenderingContext2D, W: number, H: number, p: Record<string, number>, t: number) {
  const life = Math.max(0.2, p.life);
  const count = Math.max(4, Math.round(6 + p.density * 10));
  const cx = W / 2, cy = H * 0.62;

  ctx.save();
  for (let i = 0; i < count; i++) {
    const age = ((t / life) + hash01(i, 3)) % 1;
    const drift = (hash01(i, 1) - 0.5) * p.spread * 80 * age;
    const sway = Math.sin(age * Math.PI * 2 + i) * p.swirl * 14 * age;
    const x = cx + drift + sway;
    const y = cy - age * p.rise * 95;
    const r = (0.3 + age * 1.1) * p.spread * 34 * (0.55 + hash01(i, 2) * 0.7);
    const a = p.alpha * p.density
      * Math.pow(1 - age, 1 + p.dissipation * 2)
      * (0.6 + 0.4 * hash01(i, 4));
    if (a <= 0.01 || r <= 0.5) continue;

    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, colorOfSmoke(p.hue, a, 0.56));
    grad.addColorStop(0.55, colorOfSmoke(p.hue, a * 0.5, 0.46));
    grad.addColorStop(1, colorOfSmoke(p.hue, 0, 0.4));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSpark(ctx: CanvasRenderingContext2D, W: number, H: number, p: Record<string, number>, t: number) {
  const life = Math.max(0.1, p.life);
  const count = Math.max(1, Math.round(p.count));
  const cx = W / 2, cy = H / 2;
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI * 2 * (p.spread / 360) + hash01(i, 1) * 0.6;
    const speed = p.speed * (0.5 + hash01(i, 2) * 0.9) * 20 * (1 - p.drag * 0.7);
    const age = (t / life + hash01(i, 3)) % 1;
    const vx = Math.cos(ang) * speed;
    const vy = Math.sin(ang) * speed;
    const x = cx + vx * age * 0.22;
    const y = cy + vy * age * 0.22 + 0.5 * p.gravity * age * age * 22 - 8;
    const a = p.alpha * (1 - age);
    if (a <= 0.01) continue;
    ctx.strokeStyle = colorOf(p.hue, a);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - vx * 0.2 * p.streak * 10, y - vy * 0.2 * p.streak * 10);
    ctx.stroke();
  }
  ctx.restore();
}

function drawDecal(ctx: CanvasRenderingContext2D, W: number, H: number, p: Record<string, number>, t: number) {
  const life = Math.max(0.2, p.life);
  const u = (t % life) / life;
  const grow = Math.min(1, u / Math.max(0.05, p.grow));
  const e = 1 - Math.pow(1 - grow, 3);
  const rx = p.radius * 62 * (0.3 + 0.7 * e);
  const ry = rx * 0.45;
  const cx = W / 2, cy = H * 0.62;
  const a = p.alpha * (1 - u * p.fade);
  if (a <= 0.01) return;

  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
  grad.addColorStop(0, colorOf(p.hue, a));
  grad.addColorStop(0.55, colorOf(p.hue, a * 0.45));
  grad.addColorStop(1, colorOf(p.hue, 0));

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  ctx.translate(-cx, -cy);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawPreset(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  id: PresetId, params: Record<string, number>, time: number,
) {
  ctx.clearRect(0, 0, W, H);
  // 地平线提示（decal 需要地面参照）
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, H * 0.62);
  ctx.lineTo(W, H * 0.62);
  ctx.stroke();

  switch (id) {
    case 'ring': drawRing(ctx, W, H, params, time); break;
    case 'ribbon': drawRibbon(ctx, W, H, params, time); break;
    case 'smoke': drawSmoke(ctx, W, H, params, time); break;
    case 'spark': drawSpark(ctx, W, H, params, time); break;
    case 'decal': drawDecal(ctx, W, H, params, time); break;
  }
}

interface PresetPanelProps {
  embedded?: boolean;
  /** 受控选中项（不传则内部自己管理） */
  active?: PresetId;
  /** 隐藏自带的预设标签行（外层已提供） */
  hideTabs?: boolean;
}

export function PresetPanel({ embedded = false, active: activeProp, hideTabs = false }: PresetPanelProps = {}) {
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

          <canvas
            ref={canvasRef}
            width={260}
            height={160}
            style={{ width: '100%', background: '#12121f', borderRadius: '4px', marginTop: '8px', border: '1px solid #333' }}
          />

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
