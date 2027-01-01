import { createInputActions, type InputActions } from './InputActions';

/** Both bindings translate device input into the same single consumer contract. */
export abstract class InputBinding {
  protected state: InputActions = createInputActions();
  abstract update(): void;
  abstract setPointerLock(locked: boolean): void;
  abstract setLockSuspended(suspended: boolean): void;
  abstract forceUnlock(): void;
  abstract dispose(): void;
  setPhase(_phase: string): void {}
  resetActions():void { Object.assign(this.state,createInputActions()); }
  /** 消费视角增量（返回并清零 lookAxis） */
  consumeLook(): { x: number; y: number } {
    const v = { ...this.state.lookAxis };
    this.state.lookAxis = { x: 0, y: 0 };
    return v;
  }

  /** 消费缩放增量（返回并清零 zoomAxis；仅 Alt+滚轮产生） */
  consumeZoom(): number {
    const v = this.state.zoomAxis;
    this.state.zoomAxis = 0;
    return v;
  }

  /** ★ 消费切换武器/快捷弹药增量（裸滚轮；正=下一件，负=上一件） */
  consumeSwitchAxis(): number {
    const v = this.state.switchAxis;
    this.state.switchAxis = 0;
    return v;
  }

  /** 消费攻击键（返回是否按下并清除） */
  consumeAttack(): boolean {
    const v = this.state.pressed.attack;
    this.state.pressed.attack = false;
    return v;
  }

  /** 消费跳跃键（返回是否按下并清除） */
  consumeJump(): boolean {
    const v = this.state.pressed.jump;
    this.state.pressed.jump = false;
    return v;
  }

  /** 消费背包键（返回是否按下并清除） */
  consumeInventory(): boolean {
    const v = this.state.pressed.inventory;
    this.state.pressed.inventory = false;
    return v;
  }

  /** ★ 消费使用键（F；航行期 = 停靠） */
  consumeUseItem(): boolean {
    const v = this.state.pressed.useItem;
    this.state.pressed.useItem = false;
    return v;
  }

  /** ★ 消费弹药槽直选（数字键 1-5；0 = 没按）——用户定 2026-12-14 */
  consumeQuickSlot(): number {
    const v = this.state.quickSlot;
    this.state.quickSlot = 0;
    return v;
  }

  /** ★ 消费取消键（右键）：取消弹药槽选中，回基础子弹（MC 式） */
  consumeCancelUse(): boolean {
    const v = this.state.pressed.cancelUse;
    this.state.pressed.cancelUse = false;
    return v;
  }

  /** ★ 消费交互键（F；探索期 = 进舰/交谈）——沿触发；转场需清残留（见 WorldMode） */
  consumeInteract(): boolean {
    const v = this.state.pressed.interact;
    this.state.pressed.interact = false;
    return v;
  }

  consumeManualInteract():boolean{const v=!!this.state.pressed.manualInteract;this.state.pressed.manualInteract=false;return v;}

  /** ★ 消费世界地图键（Q；用户定 2026-09-30：M→Q） */
  consumeMap(): boolean {
    const v = this.state.pressed.map;
    this.state.pressed.map = false;
    return v;
  }

  consumeAllyRoster(): boolean {
    const v = this.state.pressed.allyRoster; this.state.pressed.allyRoster = false; return v;
  }

  get input(): InputActions {
    return this.state;
  }

}
