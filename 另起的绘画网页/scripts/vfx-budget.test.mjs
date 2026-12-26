// Node 22.18+，在绘画网页目录运行 node --test scripts/vfx-budget.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { factory, resolve, track, newUnit, upgradeDemo } from '../src/vfx/presets.ts'
import { FULL, MOBILE, SPAN, activeAt, pixelRatio, planBudget } from '../src/vfx/budget.ts'
import { WARP_MODES } from '../src/vfx/runtime/warpModes.ts'
import { textureKey } from '../src/vfx/ftxStyle.ts'

const MiB = 1024 ** 2
const assets = {
  textureBytes: id => ({ a: 2 * MiB, b: MiB, big: 4 * MiB })[id] ?? null,
  stencilCost: id => ({ mask: { triangles: 6, area: 4 }, other: { triangles: 8, area: 2 }, dense: { triangles: 256, area: 1 } })[id] ?? null,
}
function row(kind, look = {}, placement = {}) {
  const unit = newUnit(kind)
  return { ...track(unit.id), kind, scale: .25, ...placement, look: { ...unit.look, ...look } }
}
const mobile = rows => planBudget(rows, true, assets)
const full = rows => planBudget(rows, false, assets)
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-9, a+' != '+b)

test('每个内置单体均能在两档独立播放，手绘贴片提供必需的素材',()=>{
  const p=factory()
  for(const u of p.units){
    const row=resolve(p,track(u.id,0,1,{overrides:u.kind==='sheet'?{texture:'b'}:{}}))
    for(const plan of [mobile,full]){
      const result=plan([row])
      assert.deepEqual(result.skipped,[],u.kind)
      assert.equal(result.peak.active,1)
    }
  }
})

test('只有未编辑且没有轨道依赖原数量的内置烟雾自动升级',()=>{
  const p=factory()
  const smoke=p.units.find(u=>u.id==='smoke')
  smoke.look.count=15
  assert.equal(upgradeDemo(p).units.find(u=>u.id==='smoke').look.count,10)
  assert.equal(smoke.look.count,15)
  p.groups[0].tracks.push(track('smoke'))
  assert.equal(upgradeDemo(p),p)
  p.groups[0].tracks.pop()
  smoke.look.color='#ffffff'
  assert.equal(upgradeDemo(p),p)
})

test('只迁移未改动的本地出厂工程，保留引用 ID 和作者改动', () => {
  const before=factory()
  const old=structuredClone(before)
  const t=old.groups[1].tracks
  t[0].scale=1
  delete t[0].overrides.count
  t[2].overrides.count=68
  t[3].overrides.count=26
  delete t[3].overrides.width
  assert.deepEqual(upgradeDemo(old),before)
  assert.equal(t[3].overrides.count,26)
  old.groups[0].tracks[0].angle=64
  assert.equal(upgradeDemo(old),old)
  assert.equal(upgradeDemo(before),before)
})

test('全部出厂组在两个固定档位下都完整通过', () => {
  const project = factory()
  for (const group of project.groups) for (const plan of [mobile, full]) {
    const rows = group.tracks.map(t => resolve(project,t))
    const result = plan(rows)
    const label = group.name + (result.lite ? ' 手机档' : ' 完整档')
    assert.deepEqual(result.skipped.map(s=>[s.row.kind,s.reason,s.requested]), [], label)
    assert.deepEqual(result.batches.flat(), rows, label)
    for (const [k, cap] of Object.entries(result.lite ? MOBILE : FULL)) {
      assert.ok(result.peak[k] <= cap, label+' '+k)
    }
  }
})

test('火焰、光束芯、魔法子弹每轨一张平面，同类引用合批并沿用云场和 FTX 采样预算', () => {
  const project = factory()
  const pairs = ['flame','beam-core','magic-trail'].map(kind => {
    const unit = project.units.find(u => u.kind === kind)
    assert.ok(unit, kind)
    return [{}, {color:'#ff55aa', shape:0, width:1}].map(overrides =>
      resolve(project, track(unit.id, 0, 1, {scale:.5, overrides:{cloud:0, ...overrides}})))
  })
  for (const plan of [mobile, full]) {
    const {peak, batches, skipped} = plan(pairs.flat())
    assert.deepEqual(skipped, [])
    assert.deepEqual(batches, pairs)
    assert.equal(peak.calls, 3)
    assert.equal(peak.instances, 6)
    assert.equal(peak.triangles, 12)
    assert.equal(peak.reads, 0)
    for (const [item] of pairs) {
      const textured = plan([{...item, look:{...item.look, texture:'b', liveFtx:true, cloud:1}}])
      assert.deepEqual(textured.skipped, [])
      assert.ok(textured.peak.coverage > 0)
      near(textured.peak.reads, textured.peak.coverage * (textured.lite ? 3 : 4))
    }
  }
})

test('4 次绘制到顶，超限行不占位，后面的兼容行仍能合批', () => {
  const rows = ['decal','ring','decal','ring','decal','ring'].map(k=>row(k))
  rows[4].start = .25
  const original = structuredClone(rows)
  const { peak, batches, skipped } = mobile(rows)
  assert.equal(peak.calls, 4)
  assert.deepEqual(skipped, [{row:rows[4], reason:'calls', requested:5, at:.25}])
  assert.deepEqual(batches.at(-1), [rows[3],rows[5]])
  assert.equal(full(rows).peak.calls, 6)
  assert.deepEqual(rows,original)
})

test('同批两条错峰碎星只提交当前活跃的 24 个实例，重叠时仍检查上限', () => {
  const rows = [0,1].map(start=>row('spark',{count:43},{start}))
  const { peak } = mobile(rows)
  assert.equal(peak.active,1)
  assert.equal(peak.calls,1)
  assert.equal(peak.instances,24)
  assert.equal(peak.triangles,48)
  near(peak.coverage,mobile(rows.slice(0,1)).peak.coverage)
  assert.equal(full(rows).peak.instances,43)
  const extra = row('spark',{count:1},{start:.125})
  assert.equal(mobile([...rows,extra]).peak.instances,25)
  rows[1].start=.1
  const plan = mobile([...rows,extra])
  assert.deepEqual(plan.skipped,[{row:extra,reason:'instances',requested:49,at:.125}])
  assert.equal(plan.peak.instances,48)
})

test('不同批次错峰复用，半开区间在交界不重叠，短暂重叠仍计入峰值', () => {
  const a = row('spark',{count:86})
  const b = row('decal',{}, {start:1})
  assert.equal(mobile([a,b]).peak.calls,1)
  assert.equal(mobile([a,b]).skipped.length,0)
  b.start = .999
  assert.deepEqual(mobile([a,b]).skipped,[{row:b,at:.999,reason:'instances',requested:49}])
  for (const [life, end] of [[.2,.3],[.6,.7]]) {
    const first=row('decal',{}, {start:.1,life})
    const second=row('decal',{}, {start:end})
    assert.equal(activeAt(first,end),false)
    assert.equal(activeAt(second,end),true)
    assert.equal(mobile([first,second]).peak.active,1)
  }
})

test('模板的预写和复原各计一遍，过密轮廓不进入 GPU 资源列表', () => {
  const item = row('decal',{stencil:'mask',invert:true})
  const plain = mobile([row('decal')])
  const result = mobile([item])
  assert.equal(result.peak.calls,3)
  assert.equal(result.peak.triangles,2+6*2)
  near(result.peak.coverage-plain.peak.coverage, 2*4*(item.scale/(2*SPAN))**2)
  near(result.peak.reads,plain.peak.reads)
  const dense = row('decal',{stencil:'dense'})
  const rejected = mobile([dense])
  assert.deepEqual(rejected.skipped,[{row:dense,at:0,reason:'triangles',requested:514}])
  assert.equal(rejected.stencils.size,0)
  assert.equal(full([dense]).peak.triangles,514)
})

test('同变换的模板跨类型、混合和反选共享，两个色彩批次保留顺序', () => {
  const a=row('decal',{stencil:'mask',blend:'normal'})
  const b=row('ring',{stencil:'mask',blend:'add',invert:true})
  for(const plan of [mobile,full]){
    const withMask=plan([a,b])
    const plain=plan([a,b].map(r=>({...r,look:{...r.look,stencil:''}})))
    assert.deepEqual(withMask.batches,[[a],[b]])
    assert.deepEqual(withMask.skipped,[])
    assert.equal(withMask.peak.calls,4)
    assert.equal(withMask.peak.triangles-plain.peak.triangles,12)
    near(withMask.peak.coverage-plain.peak.coverage,2*4*(a.scale/(2*SPAN))**2)
    near(withMask.peak.reads,plain.peak.reads)
  }
})

test('模板或变换不一致时分开写入，依然受原预算上限约束', () => {
  const a=row('decal',{stencil:'mask'})
  for(const placement of [{x:.01},{y:-.01},{scale:.26},{angle:1}]){
    const b=row('decal',{stencil:'mask'},placement)
    assert.equal(full([a,b]).peak.calls,6)
    assert.deepEqual(mobile([a,b]).skipped,[{row:b,reason:'calls',at:0,requested:6}])
  }
  const b=row('decal',{stencil:'other'})
  assert.equal(full([a,b]).peak.calls,6)
  assert.equal(full([a,b]).peak.triangles,4+2*(6+8))
  // 后方与第一条匹配的模板仍能进手机档。
  const c=row('decal',{stencil:'mask'})
  assert.deepEqual(mobile([a,b,c]).batches,[[a],[c]])
})

test('无模板批次和当前不活跃的模板不会切断复用', () => {
  const a=row('decal',{stencil:'mask'})
  const c=row('decal',{stencil:'mask',invert:true})
  const plain=row('ring')
  const split=row('ring',{stencil:'other'},{start:1})
  const p=full([a,plain,split,c])
  assert.deepEqual(p.batches,[[a],[plain],[split],[c]])
  assert.deepEqual(p.skipped,[])
  assert.equal(p.peak.calls,5)
  assert.equal(p.time.calls,0)
  const overlapping={...split,start:.25}
  const mixed=full([a,overlapping,c])
  assert.deepEqual(mixed.skipped,[{row:c,reason:'calls',at:.25,requested:9}])
})

test('同模板错峰时只提交活跃色彩批次，边界无重复模板绘制', () => {
  const a=row('decal',{stencil:'mask'},{start:.1,life:.6})
  const b=row('decal',{stencil:'mask'},{start:.7})
  const plan=mobile([a,b])
  assert.equal(plan.peak.active,1)
  assert.equal(plan.peak.calls,3)
  assert.equal(plan.peak.triangles,14)
  assert.deepEqual(plan.skipped,[])
})

test('FTX 缓存按整组唯一成图驻留，同帧跨时复用，拒绝缺失和超额资源', () => {
  const rows = [
    row('sheet',{texture:'big',liveFtx:false}),
    row('sheet',{texture:'a',liveFtx:false}),
    row('decal',{texture:'a',liveFtx:false},{start:2}),
    row('sheet',{texture:'b',liveFtx:false},{start:4}),
    row('sheet'),
    row('sheet',{texture:'missing'}),
    row('ring',{stencil:'missing'}),
    row('sheet',{texture:'missing'},{muted:true}),
  ]
  const result = mobile(rows)
  assert.equal(result.peak.bytes,2*MiB)
  assert.deepEqual(result.textures,new Set([textureKey(rows[1].look)]))
  assert.deepEqual(result.batches.flat(),rows.slice(1,3))
  assert.deepEqual(result.skipped.map(e=>e.reason),['bytes','bytes','texture','texture','stencil'])
  assert.equal(result.skipped[1].requested,3*MiB)
  assert.equal(full(rows.slice(1,4)).peak.bytes,3*MiB)
})

test('覆盖、双波扭曲、FTX 加云采样分开限额', () => {
  const large = look=>row('decal',{shape:1,...look},{scale:1.5})
  assert.equal(mobile([large({}),large({})]).skipped[0].reason,'coverage')
  assert.equal(mobile([large({warp:.1})]).skipped[0].reason,'warped')
  assert.equal(mobile([large({texture:'b',liveFtx:true,cloud:1})]).skipped[0].reason,'reads')
  const value = large({texture:'a',cloud:0,liveFtx:false})
  near(mobile([value]).peak.reads,mobile([value]).peak.coverage)
  value.look.cloud=1
  near(full([value]).peak.reads,3*full([value]).peak.coverage)
  value.look.liveFtx=true
  near(full([value]).peak.reads,4*full([value]).peak.coverage)
})

test('换基础色和调残差仍能共享实时大图，按唯一调色板分行，缓存则按成图计费',()=>{
  const a=row('sheet',{texture:'b',cloud:0})
  const palette={texture:'b',colors:{3:'#cc3344'}}
  const b=row('sheet',{...a.look,palette})
  const c=row('sheet',{...a.look,palette,residualGain:0})
  const d=row('sheet',{...b.look,power:2,tint:1})
  const rows=[a,b,c,d]
  const rt=mobile(rows)
  assert.deepEqual(rt.skipped,[])
  assert.equal(rt.peak.bytes,MiB+2*1024)
  assert.deepEqual(rt.batches,[rows])
  near(rt.peak.reads,rt.peak.coverage*2)
  assert.equal(rt.ftx.liveBytes,rt.peak.bytes)
  assert.equal(rt.ftx.cachedBytes,3*MiB)
  near(rt.ftx.livePeak,rt.peak.coverage)
  for(const r of rows)r.look.liveFtx=false
  const baked=full(rows)
  assert.equal(baked.peak.bytes,3*MiB)
  assert.equal(baked.peak.calls,4)
  assert.equal(full([a,b,d]).peak.calls,2)
  near(baked.peak.reads,baked.peak.coverage)
  assert.equal(mobile(rows).skipped[0].reason,'bytes')
  assert.equal(mobile(rows).ftx.cachedBytes,3*MiB)
  b.look.liveFtx=true
  assert.equal(full([a,b]).peak.bytes,2*MiB+1024)
  assert.equal(full([a,b]).peak.calls,2)
  assert.equal(mobile([a,b]).peak.bytes,MiB)
})

test('FTX 配色随帧隔离，时间错开只降低峰值覆盖，不减少驻留',()=>{
  const a=row('sheet',{texture:'b',liveFtx:true})
  const b=row('sheet',{...a.look,palette:{texture:'a',colors:{1:'#ffcc22'}}},{start:1})
  const plan=mobile([a,b])
  assert.equal(plan.peak.bytes,MiB+1024)
  assert.equal(plan.ftx.cachedBytes,MiB)
  near(plan.ftx.livePeak,mobile([a]).peak.coverage)
  const plain=planBudget([a],true,{...assets,canIndex:()=>false})
  assert.equal(plain.peak.bytes,MiB)
  assert.equal(plain.batches[0][0].look.liveFtx,false)
  assert.equal(a.look.liveFtx,true)
})

test('不同 UV 样式和强度可以合批，样式不增加纹理采样预算', () => {
  const rows=Object.keys(WARP_MODES).map(warpMode=>row('decal',{warpMode,warp:.5,texture:'b'}))
  const enabled=mobile(rows)
  const disabled=mobile(rows.map(r=>({...r,look:{...r.look,warp:0}})))
  assert.deepEqual(enabled.batches,[rows])
  assert.deepEqual(enabled.skipped,[])
  assert.equal(enabled.peak.calls,1)
  assert.equal(enabled.peak.warped,enabled.peak.coverage)
  assert.equal(disabled.peak.warped,0)
  assert.deepEqual({...enabled.peak,warped:0},disabled.peak)
})

test('轮廓击中按真实三角数计费，不和其他单体合批，可受模板裁剪约束', () => {
  const project = factory()
  const unit = project.units.find(u => u.kind === 'outline')
  assert.ok(unit)
  unit.outline.outline = [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:.25,y:.25},{x:0,y:1}]
  const outline = resolve(project, track(unit.id, 0, 1, {scale: .25}))
  const plan = mobile([outline])
  assert.deepEqual(plan.skipped, [])
  assert.deepEqual(plan.batches, [[outline]])
  assert.equal(plan.peak.calls, 1)
  assert.equal(plan.peak.triangles, 3)
  near(plan.peak.coverage, 2.5 * 2.5 * (.25/(2*SPAN))**2)
  outline.look.stencil = 'mask'
  const clipped = mobile([outline])
  assert.deepEqual(clipped.skipped, [])
  assert.equal(clipped.peak.calls, 3)
  assert.equal(clipped.peak.triangles, 3 + 6 * 2)
  assert.deepEqual(clipped.stencils, new Set(['mask']))
  outline.look.stencil = ''
  const ring = resolve(project, track(project.units.find(u => u.kind === 'ring').id, 0, 1, {scale: .25}))
  assert.equal(mobile([outline, ring]).batches.length, 2)
})

test('固定 CPU 轨道数和活跃数，静音行不消耗额度', () => {
  const rows = Array.from({length:17},(_,i)=>row('decal',{}, {start:i/2,life:.5}))
  assert.equal(mobile(rows).skipped[0].reason,'rows')
  rows[0].muted=true
  assert.equal(mobile(rows).peak.rows,16)
  assert.equal(mobile(rows).skipped.length,0)
  const simultaneous = Array.from({length:9},()=>row('decal'))
  assert.equal(mobile(simultaneous).skipped[0].reason,'active')
  assert.equal(full(simultaneous).peak.active,9)
})

test('高 DPR、超宽屏、竖屏、放大预览都服从缓冲与投影像素预算', () => {
  for (const lite of [true,false]) {
    const side = lite ? 720 : 1080
    const dpr = lite ? 1 : 1.6
    near(pixelRatio(320,480,1,3,lite),dpr)
    near(pixelRatio(320,480,1,.75,lite),.75)
    for (const [w,h] of [[4096,512],[1440,2560],[1024,1024]]) for (const zoom of [.5,1,2]) {
      const ratio = pixelRatio(w,h,zoom,4,lite)
      assert.ok(ratio>0 && ratio<=dpr)
      assert.ok(w*h*ratio**2 <= side**2*16/9+1e-6)
      assert.ok(Math.min(w,h)*zoom*ratio <= side+1e-6)
    }
  }
})

test('magic core and trail batch together with independent appearance; complete demo reuses shared effects',()=>{
  const p=factory(),g=p.groups.find(g=>g.id==='starfall')
  assert.deepEqual(g.tracks.map(t=>t.unit),['decal','magic-trail','magic-core','ring','spark'])
  const rows=g.tracks.slice(1,3).map(t=>resolve(p,t))
  assert.equal(rows[0].start,rows[1].start)
  assert.equal(rows[0].life,rows[1].life)
  for(const plan of [mobile,full]){
    const result=plan(rows)
    assert.equal(result.skipped.length,0)
    assert.equal(result.peak.calls,1)
    assert.equal(result.peak.instances,2)
    assert.deepEqual(result.batches,[rows])
    assert.equal(plan(g.tracks.map(t=>resolve(p,t))).skipped.length,0)
  }
})

test('live volume fire charges bounded ray steps, without extra texture memory or reads',()=>{
  const p=factory(),g=p.groups.find(g=>g.id==='volume-fire-demo')
  assert.deepEqual(g.tracks.map(t=>t.unit),['smoke','volume-flame','spark'])
  const fire=resolve(p,track('volume-flame',0,1,{scale:.4,overrides:{cloud:0,warp:0}}))
  const other={...fire,id:'other-fire',look:{...fire.look,color:'#4477ff'}}
  for(const plan of [mobile,full]){
    const result=plan([fire,other])
    assert.equal(result.skipped.length,0)
    assert.equal(result.peak.bytes,0)
    assert.equal(result.peak.calls,1)
    assert.equal(result.peak.reads,0)
    near(result.peak.volume,result.peak.coverage*(result.lite?6:12))
    assert.equal(plan(g.tracks.map(t=>resolve(p,t))).skipped.length,0)
    const big={...fire,scale:1.5}
    assert.ok(plan([big,{...big,id:'large2'}]).skipped.some(x=>x.reason==='volume'||x.reason==='coverage'))
  }
})
