import assert from 'node:assert/strict'
import test from 'node:test'
import { GUIDE_RADIUS, pixelsPerUnit, transformPose } from '../src/vfx/transformMath.ts'

test('舞台位移对应预览比例，屏幕向下时纵向坐标减小',()=>{
  assert.equal(pixelsPerUnit(800,400,2),100)
  assert.equal(pixelsPerUnit(400,800,2),100)
  assert.equal(pixelsPerUnit(400,800,1),200)
  assert.deepEqual(transformPose({x:0,y:0,scale:1},'move',50,25,100),{x:.5,y:-.25,scale:1})
})

test('缩放以特效中心为基准，横向或纵向都可以拉动',()=>{
  const pose={x:.25,y:-.1,scale:.5}
  const step=GUIDE_RADIUS*100
  for(const [x,y] of [[step,step],[2*step,0],[0,2*step]]){
    const result=transformPose(pose,'scale',x,y,100)
    assert.equal(result.x,pose.x)
    assert.equal(result.y,pose.y)
    assert.ok(Math.abs(result.scale-1.5)<1e-9)
  }
})

test('拖动后的数值仍符合工程范围',()=>{
  const pose={x:0,y:0,scale:1}
  assert.deepEqual(transformPose(pose,'move',1000,1000,100),{x:2,y:-2,scale:1})
  assert.equal(transformPose(pose,'scale',5000,1000,100).scale,3)
  assert.equal(transformPose(pose,'scale',-5000,0,100).scale,.05)
})
