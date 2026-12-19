import assert from 'node:assert/strict'
import test from 'node:test'
import { shiftTiming } from '../src/vfx/timeline.ts'

const expectTiming=(result,start,end)=>{
  assert.ok(Math.abs(result.start-start)<1e-9)
  assert.ok(Math.abs(result.start+result.life-end)<1e-9)
}

test('拖色条左端时尾部固定，允许向左延长和向右缩短',()=>{
  const original={start:.18,life:.93}
  expectTiming(shiftTiming(original,'trim-start',.25),.43,1.11)
  expectTiming(shiftTiming(original,'trim-start',-.13),.05,1.11)
  assert.deepEqual(original,{start:.18,life:.93})
})

test('左端裁切遵守开始时间和轨道寿命上下限',()=>{
  const original={start:.18,life:.93}
  expectTiming(shiftTiming(original,'trim-start',-4),0,1.11)
  const shortest=shiftTiming(original,'trim-start',4)
  expectTiming(shortest,1.06,1.11)
  assert.ok(shortest.life>=.05)
  const longest=shiftTiming({start:8,life:8},'trim-start',-10)
  expectTiming(longest,6,16)
  assert.equal(longest.life,10)
})

test('拖中段保持寿命，拖右端保持起点，零位移不四舍五入导入数据',()=>{
  const original={start:.234567,life:.765432}
  assert.deepEqual(shiftTiming(original,'trim-start',.004),original)
  assert.deepEqual(shiftTiming(original,'move',.21),{start:.44,life:.765432})
  assert.deepEqual(shiftTiming(original,'trim-end',-.22),{start:.234567,life:.55})
})
