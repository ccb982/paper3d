import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import * as THREE from 'three'

const require = createRequire(import.meta.url)
const compiled = buildSync({
  entryPoints:[fileURLToPath(new URL('../src/vfx/cloud/CloudSolver.ts',import.meta.url))],
  bundle:true,platform:'node',format:'cjs',write:false,
  external:['three','../../fluid/FluidSolver'],
})
class SolverStub {
  constructor(renderer,config){this.config=config;this.texture=new THREE.Texture();this.steps=[]}
  getCompositeTexture(){return this.texture}
  queueInjection(){}
  applyVelocityImpulse(){}
  step(dt){this.steps.push({dt,retention:this.config.velocityScale})}
  composite(){}
  dispose(){this.texture.dispose()}
}
const mod={exports:{}}
new Function('require','module','exports',compiled.outputFiles[0].text)(
  name=>name==='../../fluid/FluidSolver'?{FluidSolver:SolverStub}:require(name),mod,mod.exports)
const {CloudSolver}=mod.exports
const renderer = {getRenderTarget:()=>null,setRenderTarget(){},clear(){},render(){}}
function run(flight){
  const cloud = new CloudSolver(renderer)
  cloud.setFlightBoost(flight)
  cloud.update(1)
  const steps=cloud.solver.steps
  cloud.dispose()
  return steps
}
test('云场阻尼按实际时间计算，地面和飞行模式每秒衰减一致',()=>{
  const ground=run(false),flight=run(true)
  assert.equal(ground.length,2)
  assert.equal(flight.length,8)
  for(const step of [...ground,...flight]){
    assert.ok(step.retention>0 && step.retention<1)
    assert.ok(Math.abs(step.retention-Math.pow(.5,step.dt/.4))<1e-12)
  }
  const retention=steps=>steps.reduce((p,s)=>p*s.retention,1)
  assert.ok(Math.abs(retention(ground)-retention(flight))<1e-12)
})
test('飞行模式切回地面后恢复实际步长对应的阻尼，不修改密度和限速',()=>{
  const cloud=new CloudSolver(renderer)
  try{
    cloud.setFlightBoost(true)
    cloud.update(.125)
    cloud.setFlightBoost(false)
    cloud.update(.5)
    const [flight,ground]=cloud.solver.steps
    assert.equal(flight.dt,.125)
    assert.equal(ground.dt,.5)
    assert.ok(ground.retention<flight.retention)
    assert.equal(cloud.solver.config.maxVelocity,600)
    assert.equal(cloud.solver.config.viscosity,0)
    assert.equal(cloud.solver.config.scalarConfig.decayRate,0)
  }finally{cloud.dispose()}
})