import { EffectShapePanel } from '../effectShape/EffectShapePanel';

export function EffectPanel({ onOpenPreview }: { onOpenPreview: () => void }) {
  return (
    <section style={{ padding: 10, background: '#181d2d', borderRadius: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <strong style={{ color: '#e2e8f4', fontSize: 14 }}>击中形状</strong>
        <button
          type="button"
          onClick={onOpenPreview}
          style={{
            padding: '5px 9px', color: '#96edff', background: '#163449',
            border: '1px solid #285369', borderRadius: 5, fontSize: 12, cursor: 'pointer',
          }}
        >
          放大预览
        </button>
      </div>
      <EffectShapePanel embedded onOpenPreview={onOpenPreview} />
    </section>
  );
}
