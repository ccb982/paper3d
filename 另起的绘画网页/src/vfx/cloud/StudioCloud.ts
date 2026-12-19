import type { WebGLRenderer } from 'three'
import { CloudSolver } from './CloudSolver'

/** 工作台和游戏运行时共享的一份天空云场基线。 */
export const STUDIO_CLOUD_BASELINE = Object.freeze({
  width: 512,
  height: 512,
  transitionBuffers: 2,
  shared: true,
})

/** 一座舞台只运行一份天气场，直接共享 GPU 纹理。 */
export class StudioCloud {
  private solver: CloudSolver

  constructor(renderer: WebGLRenderer) {
    this.solver = new CloudSolver(renderer)
    this.solver.reset()
    this.solver.setHour(12)
    this.solver.setWind(75, 8)
    this.solver.update(.5)
  }

  update(dt: number) { this.solver.update(Math.min(dt, .1)) }
  get cur() { return this.solver.getCurrentTexture() }
  get prev() { return this.solver.getPrevTexture() }
  get blend() { return this.solver.getBlend() }
  dispose() { this.solver.dispose() }
}
