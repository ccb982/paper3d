// 统一行动决策层的唯一公开入口（重构过渡层）：
// 目前内部委托 ChaseDirector 完成目标预测/优先级/路线；main 只允许通过本类获取行动决策。
import type { RouteTerrain } from '../movement/routePlanner';
import { ChaseDirector, type ChaseDirectorSnapshot } from './chaseDirector';
import type { ChaseConfig, ChaseDecision, ChaseInput } from './chaseTypes';

export interface ActionCommand {
  /** 唯一命令序号（对应 ChaseDecision.actionId） */
  commandId: number;
  decision: ChaseDecision;
}

export class ActionDirector {
  private readonly core: ChaseDirector;
  constructor(terrain: RouteTerrain, cfg: Partial<ChaseConfig> = {}) {
    this.core = new ChaseDirector(terrain, cfg);
  }
  get terrain(): RouteTerrain { return this.core.terrain; }
  get cfg(): ChaseConfig { return this.core.cfg; }
  setTerrain(terrain: RouteTerrain): void { this.core.setTerrain(terrain); }
  reset(): void { this.core.reset(); }
  completeAction(): void { this.core.completeAction(); }
  abortAction(): void { this.core.abortAction(); }
  update(dt: number, input: ChaseInput): ActionCommand {
    const decision = this.core.update(dt, input);
    return { commandId: decision.actionId, decision };
  }
  snapshot(): ChaseDirectorSnapshot { return this.core.getSnapshot(); }
  getSnapshot(): ChaseDirectorSnapshot { return this.core.getSnapshot(); }
}
