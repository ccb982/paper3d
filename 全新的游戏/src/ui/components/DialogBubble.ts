// ============================================================
// DialogBubble.ts —— 共享 UI 组件：对话气泡
// 舰船和世界共用，样式统一。
// ============================================================

export interface DialogBubbleOptions {
  speaker: string;
  text: string;
  onClose?: () => void;
  autoCloseMs?: number;
}

export function renderDialogBubble(options: DialogBubbleOptions): HTMLElement {
  const container = document.createElement('div');
  container.style.cssText = [
    'position:fixed',
    'bottom:200px',
    'left:50%',
    'transform:translateX(-50%)',
    'background:rgba(255,255,255,0.96)',
    'color:#313131',
    'padding:14px 22px',
    'border-radius:0',
    'max-width:400px',
    'z-index:150',
    'border:1px solid #c4c4c8',
    'border-left:3px solid #313131',
    'box-shadow:0 12px 40px rgba(0,0,0,0.3)',
  ].join(';');

  const speakerEl = document.createElement('div');
  speakerEl.style.cssText = 'font-weight:bold;color:#313131;margin-bottom:6px;font-size:13px;letter-spacing:2px;';
  speakerEl.textContent = options.speaker;
  container.appendChild(speakerEl);

  const textEl = document.createElement('div');
  textEl.style.cssText = 'font-size:14px;line-height:1.6;color:#313131;';
  textEl.textContent = options.text;
  container.appendChild(textEl);

  if (options.onClose) {
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '关闭';
    closeBtn.style.cssText = 'margin-top:10px;padding:4px 14px;background:#f9f9f9;color:#313131;'
      + 'border:1px solid #c4c4c8;border-radius:0;cursor:pointer;font-size:12px;letter-spacing:2px;';
    closeBtn.addEventListener('click', () => {
      container.remove();
      options.onClose?.();
    });
    container.appendChild(closeBtn);
  }

  if (options.autoCloseMs && options.autoCloseMs > 0) {
    setTimeout(() => {
      if (container.parentNode) {
        container.remove();
        options.onClose?.();
      }
    }, options.autoCloseMs);
  }

  return container;
}