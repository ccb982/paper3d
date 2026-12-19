import test from 'node:test'
import assert from 'node:assert/strict'
import { measureDraws } from '../src/vfx/preview/ftxTiming.ts'
import { estimateFtx } from '../src/vfx/budget.ts'
import { newUnit, track } from '../src/vfx/presets.ts'

test('512² 同帧八套配色只驻留一张实时大图和八行调色板',()=>{
  const unit=newUnit('sheet')
  const rows=Array.from({length:8},(_,i)=>({
    ...track(unit.id),kind:unit.kind,look:{...unit.look,texture:'a',
      palette:{texture:'a',colors:{1:'#abcd0'+i}}}
  }))
  const cost=estimateFtx(rows,true,{textureBytes:()=>512*512*4})
  assert.equal(cost.cachedBytes,8*1024**2)
  assert.equal(cost.liveBytes,1024**2+8192)
  assert.equal(cost.palettes,8)
})

function mockGpu(){
  const times=[20,1,2,3,4,7,6,9,2,1]
  return {
    drawingBufferWidth:720,drawingBufferHeight:480,deleted:0,
    getExtension:()=>({}),getParameter:()=>false,
    createQuery:()=>({ns:times.shift()*1e6}),deleteQuery(){this.deleted++},
    beginQuery(){},endQuery(){}, QUERY_RESULT_AVAILABLE:1,QUERY_RESULT:2,
    getQueryParameter:(q,key)=>key===1?true:q.ns,
  }
}
test('GPU 查询排除预热、按方案取中位数、恢复原画面并释放查询',async()=>{
  const gl=mockGpu()
  let current, draws=0, restores=0
  const result=await measureDraws(gl,live=>current=live,()=>{draws++;return current?1:2},()=>restores++)
  assert.deepEqual(result,{cached:3,live:6,calls:[2,1],size:'720×480',samples:5})
  assert.deepEqual([draws,restores,gl.deleted],[12,1,10])
})

test('设备不支持、计时失效或中途失败均不输出虚假耗时',async()=>{
  let restores=0
  const run=(gl,draw=()=>1)=>measureDraws(gl,()=>{},draw,()=>restores++)
  await assert.rejects(run({getExtension:()=>null}),/不支持/)
  const gl=mockGpu()
  gl.getParameter=()=>true
  await assert.rejects(run(gl),/中断/)
  assert.equal(gl.deleted,10)
  const interrupted=mockGpu()
  let n=0
  await assert.rejects(run(interrupted,()=>{if(++n===2)throw new Error('停止')}),/停止/)
  assert.equal(interrupted.deleted,1)
  assert.equal(restores,2)
})
