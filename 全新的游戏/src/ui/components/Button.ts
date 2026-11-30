// ============================================================
// Button.ts —— 共享 UI 组件：统一按钮样式
// ★ 2026-11-30 方舟风：直角方块 + 黑白反色（主按钮 = 白底黑字）
// ============================================================

export type ButtonStyle = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

const STYLE_MAP: Record<ButtonStyle, string> = {
  primary: 'background:#313131;color:#f9f9f9;border:1px solid #313131;',
  secondary: 'background:#f9f9f9;color:#313131;border:1px solid #c4c4c8;',
  danger: 'background:#f9f9f9;color:#d92c2c;border:1px solid #d92c2c;',
  ghost: 'background:transparent;color:#313131;border:1px solid #c4c4c8;',
};

const SIZE_MAP: Record<ButtonSize, string> = {
  sm: 'padding:4px 14px;font-size:12px;',
  md: 'padding:7px 18px;font-size:14px;',
  lg: 'padding:10px 26px;font-size:15px;',
};

export function createButton(options: {
  label: string;
  style?: ButtonStyle;
  size?: ButtonSize;
  onClick?: () => void;
  fullWidth?: boolean;
}): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.textContent = options.label;
  const styleType = options.style ?? 'primary';
  const sizeType = options.size ?? 'md';
  btn.style.cssText = [
    STYLE_MAP[styleType],
    SIZE_MAP[sizeType],
    'border-radius:0',
    'letter-spacing:2px',
    'cursor:pointer',
    'font-weight:bold',
    'font-family:"Microsoft YaHei",sans-serif',
    'transition:background 0.12s,color 0.12s,border-color 0.12s',
    options.fullWidth ? 'width:100%' : '',
  ].filter(Boolean).join(';');

  // 悬停：主按钮压灰，其余反色为黑底白字，离开时恢复
  btn.addEventListener('mouseenter', () => {
    btn.dataset.akBg = btn.style.background;
    btn.dataset.akColor = btn.style.color;
    btn.dataset.akBorder = btn.style.borderColor;
    if (styleType === 'danger') {
      btn.style.background = '#d92c2c';
      btn.style.color = '#f9f9f9';
    } else {
      btn.style.background = '#313131';
      btn.style.color = '#f9f9f9';
      btn.style.borderColor = '#313131';
    }
  });
  btn.addEventListener('mouseleave', () => {
    btn.style.background = btn.dataset.akBg ?? '';
    btn.style.color = btn.dataset.akColor ?? '';
    btn.style.borderColor = btn.dataset.akBorder ?? '';
  });

  if (options.onClick) {
    btn.addEventListener('click', options.onClick);
  }
  return btn;
}
