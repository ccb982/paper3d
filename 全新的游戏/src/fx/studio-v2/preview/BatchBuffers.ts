import * as THREE from 'three'
import { FULL } from '../budget'

// 一个槽位服务一个批次。网格切换只写入新顶点和索引，保留所有 BufferAttribute 的身份。
// 单环轮廓上界由预算中的 n-2 决定。最细的环带也在此范围内。
const VERTICES = FULL.triangles + 2
const ATTRS = ['aPose','aColor','aStyle','aTime','aPowerWarp','aRig','aRig2'] as const
type AttributeName = typeof ATTRS[number]

function changed(attr: THREE.BufferAttribute, length: number) {
  attr.clearUpdateRanges()
  attr.addUpdateRange(0,length)
  attr.needsUpdate = true
}

export class BatchBuffers {
  readonly geometry = new THREE.InstancedBufferGeometry()
  private readonly positions = new THREE.BufferAttribute(new Float32Array(VERTICES*3),3)
  private readonly uv = new THREE.BufferAttribute(new Float32Array(VERTICES*2),2)
  private readonly indices = new THREE.BufferAttribute(new Uint16Array(FULL.triangles*3),1)
  private readonly rows = {} as Record<AttributeName,THREE.BufferAttribute>
  private mask = -1
  private particles = 1
  private particleVariants = false
  private readonly particleCounts = new Int32Array(FULL.rows)

  constructor() {
    const geo = this.geometry
    geo.setAttribute('position',this.positions.setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('uv',this.uv.setUsage(THREE.DynamicDrawUsage))
    geo.setIndex(this.indices.setUsage(THREE.DynamicDrawUsage))
    geo.instanceCount = 0
    for (const name of ATTRS) {
      this.rows[name] = new THREE.BufferAttribute(new Float32Array(FULL.rows*4),4)
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(FULL.instances*4),4)
      geo.setAttribute(name,attr.setUsage(THREE.DynamicDrawUsage))
    }
  }

  setTopology(positions:ArrayLike<number>,indices:ArrayLike<number>,uv?:ArrayLike<number>) {
    this.positions.array.set(positions)
    this.indices.array.set(indices)
    const uvLength = positions.length / 3 * 2
    if (uv) this.uv.array.set(uv)
    else this.uv.array.fill(0,0,uvLength)
    changed(this.positions,positions.length)
    changed(this.uv,uvLength)
    changed(this.indices,indices.length)
    this.geometry.setDrawRange(0,indices.length)
  }

  // 编辑时只暂存每条轨道的一份数据。实例属性的 divisor 固定为 1，切换粒子数量不重建 VAO。
  begin(particles:number,particleVariants=false) {
    this.particles = particles
    this.particleVariants = particleVariants
    if(particleVariants)this.particleCounts.fill(particles)
    this.mask = -1
  }

  setParticleVariant(row:number, count:number, seed:number) {
    if(!this.particleVariants)return
    const n=Math.max(1,Math.min(this.particles,count|0))
    const value=Math.fround(seed)
    if(this.particleCounts[row]===n && this.rows.aTime.getW(row)===value)return
    this.particleCounts[row]=n
    this.rows.aTime.setW(row,value)
    this.mask=-1
  }

  getAttribute(name:AttributeName) { return this.rows[name] }

  // 最多 24 条轨道。仅当编辑或活跃集合变化时压紧实例，保留原绘制顺序。
  submit(mask:number) {
    if (this.mask === mask) return
    this.mask = mask
    const geo = this.geometry
    geo.instanceCount = 0
    if (!mask) return
    for (const name of ATTRS) {
      const src = this.rows[name].array
      const attr = geo.getAttribute(name) as THREE.InstancedBufferAttribute
      const dst = attr.array
      let offset = 0, dirty = false
      for (let bits=mask, i=0; bits; bits>>>=1, i+=4) {
        if (!(bits & 1)) continue
        const count=this.particleVariants?this.particleCounts[i/4]:this.particles
        for (let n=0; n<count; n++) {
          for (let c=0; c<4; c++, offset++) {
            // aRig.w is otherwise unused by procedural smoke/spark: local particle index survives variable row compaction.
            const value = this.particleVariants&&name==='aRig'&&c===3?n:src[i+c]
            if (dst[offset] !== value) {
              dst[offset] = value
              dirty = true
            }
          }
        }
      }
      if (dirty) changed(attr,offset)
      geo.instanceCount = offset/4
    }
  }
}
