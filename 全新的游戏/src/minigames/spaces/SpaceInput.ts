// ============================================================
// SpaceInput.ts —— 子空间内玩家输入（WASD + 鼠标视角 + 左键射击）
// ============================================================
// 独立于大世界 DesktopBinding：子空间运行期间大世界输入挂起，
// 这里直接服务子空间，dispose 时释放监听和指针锁定。

export class SpaceInput {
  private readonly keys = new Set<string>();
  private readonly pressed = new Set<string>();
  private wheelY = 0;
  private zoomWheelY = 0;
  private lookX = 0;
  private lookY = 0;
  attackHeld = false;
  private placePressed = false;
  private rightQueued = false;
  private readonly disposers: Array<() => void> = [];

  constructor(private readonly canvas: HTMLCanvasElement) {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.code === 'Tab') e.preventDefault();
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent): void => { this.keys.delete(e.code); };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      if (e.altKey) this.zoomWheelY += e.deltaY;
      else this.wheelY += e.deltaY;
    };
    const onMouseMove = (e: MouseEvent): void => {
      this.lookX += e.movementX || 0;
      this.lookY += e.movementY || 0;
    };
    const onMouseDown = (e: MouseEvent): void => {
      if (e.button === 0) this.attackHeld = true;
      if (e.button === 2) { this.rightQueued = true; this.placePressed = true; }
    };
    const onMouseUp = (e: MouseEvent): void => {
      if (e.button === 0) this.attackHeld = false;
    };
    const onBlur = (): void => {
      this.keys.clear();
      this.pressed.clear();
      this.wheelY = 0; this.zoomWheelY = 0;
      this.attackHeld = false;
      this.rightQueued = false;
      this.lookX = 0;
      this.lookY = 0;
    };
    const onContextMenu = (e: MouseEvent): void => e.preventDefault();
    const onClick = (): void => {
      if (document.pointerLockElement === this.canvas) return;
      const p = (this.canvas.requestPointerLock as unknown as (() => Promise<void>) | undefined)?.();
      p?.catch?.(() => {});
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', onBlur);
    this.canvas.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('contextmenu', onContextMenu);
    this.canvas.addEventListener('click', onClick);

    this.disposers.push(
      () => window.removeEventListener('keydown', onKeyDown, true),
      () => window.removeEventListener('keyup', onKeyUp, true),
      () => window.removeEventListener('mousemove', onMouseMove),
      () => window.removeEventListener('mousedown', onMouseDown),
      () => window.removeEventListener('mouseup', onMouseUp),
      () => window.removeEventListener('blur', onBlur),
      () => this.canvas.removeEventListener('wheel', onWheel),
      () => document.removeEventListener('contextmenu', onContextMenu),
      () => this.canvas.removeEventListener('click', onClick),
    );
  }

  consumeKey(code: string): boolean {
    const v = this.pressed.has(code);
    this.pressed.delete(code);
    return v;
  }

  consumeWheel(): number {
    const v = this.wheelY; this.wheelY = 0; return v;
  }

  consumeZoomWheel(): number {
    const v = this.zoomWheelY; this.zoomWheelY = 0; return v;
  }

  isDown(code: string): boolean {
    return this.keys.has(code);
  }

  consumePlace(): boolean {
    const v = this.placePressed;
    this.placePressed = false;
    return v;
  }

  consumeRightClick(): boolean {
    const v = this.rightQueued;
    this.rightQueued = false;
    return v;
  }

  consumeLook(): { x: number; y: number } {
    const out = { x: this.lookX, y: this.lookY };
    this.lookX = 0;
    this.lookY = 0;
    return out;
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers.length = 0;
    this.keys.clear();
    this.attackHeld = false;
    this.placePressed = false;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }
}
