// ============================================================
// BattlefieldSpaceSession.ts —— 子空间挂载壳（共享画布 + 暂停世界期间的生命周期）
// ============================================================
import type {
  BattlefieldSpace, SpaceDefinition, SpaceHost, SpaceOpenOptions, SpaceResult,
} from './SpaceTypes';
import './spaces.css';

export interface BattlefieldSpaceSessionHandle {
  readonly id: string;
  readonly instance: BattlefieldSpace;
  update(dt: number): void;
  render(): void;
  dispose(): void;
  requestExit(): void;
}

/** 把子空间挂到共享 renderer 画布上；返回供 WorldMode 逐帧驱动的句柄。 */
export function openBattlefieldSpace(
  def: SpaceDefinition,
  opts: SpaceOpenOptions,
  rendererCanvas: HTMLCanvasElement,
): BattlefieldSpaceSessionHandle | null {
  const root = document.createElement('div');
  root.className = 'bf-shell';
  root.dataset.space = def.id;
  if(opts.systems?.presentHud)root.dataset.hosted='true';

  const canvas = rendererCanvas;
  const previousParent = canvas.parentNode;
  const previousNext = canvas.nextSibling;
  root.appendChild(canvas);
  document.body.appendChild(root);

  const bar = document.createElement('div');
  bar.className = 'bf-bar';
  const title = document.createElement('div');
  title.className = 'bf-title';
  title.textContent = def.title;
  const hint = document.createElement('div');
  hint.className = 'bf-hint';
  hint.textContent = def.hint ?? '';
  const exit = document.createElement('button');
  exit.className = 'bf-exit';
  exit.textContent = '退出空间 ×';
  bar.append(title, hint, exit);
  root.appendChild(bar);

  const content = document.createElement('div');
  content.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
  root.appendChild(content);

  const instance = def.factory(opts);
  let settled = false;
  let disposed = false;

  const restoreCanvas = (): void => {
    if (previousParent) {
      previousParent.insertBefore(canvas, previousNext?.parentNode === previousParent ? previousNext : null);
    } else {
      canvas.remove();
    }
  };

  const finish = (result: SpaceResult): void => {
    if (settled) return;
    settled = true;
    if (result.outcome === 'win' && def.reward) result.reward = { ...def.reward };
    if(result.outcome==='win'&&def.bonusReward&&!opts.session?.story.flags[def.id+'_bonus_claimed'])result.bonusReward={...def.bonusReward};
    session.dispose();
    opts.onClose?.(result);
  };

  const host: SpaceHost = {
    finish: (score, detail, outcome = 'win') => finish({ score, detail, outcome }),
    cancel: () => finish({ score: 0, outcome: 'exit' }),
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && !settled) {
      e.preventDefault();
      e.stopPropagation();
      if(opts.systems?.isInventoryOpen()){opts.systems.toggleInventory();return;}
      host.cancel();
    }
  };

  const session: BattlefieldSpaceSessionHandle = {
    id: def.id,
    instance,
    update(dt: number): void {
      if (settled || disposed) return;
      instance.update(dt);
    },
    render(): void {
      if (settled || disposed) return;
      instance.render();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('keydown', onKey, true);
      try {
        instance.dispose();
      } catch (err) {
        console.warn('[子空间] dispose 异常:', err);
      }
      restoreCanvas();
      root.remove();
    },
    requestExit(): void {
      host.cancel();
    },
  };

  exit.addEventListener('click', (e) => {
    e.stopPropagation();
    host.cancel();
  });
  window.addEventListener('keydown', onKey, true);

  try {
    instance.mount(content, host, opts);
  } catch (err) {
    console.warn('[子空间] mount 失败:', err instanceof Error ? err.stack : err);
    session.dispose();
    opts.onClose?.({ score: 0, outcome: 'exit', detail: '空间初始化失败' });
    return null;
  }
  return session;
}
