// Node 22.18+，在绘画网页目录运行 node --test scripts/vfx-presets.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { ENERGY_DEFAULTS, duration, factory, findUnit, mergeOutlineOverrides, parseProject, resolve, resolveOutline, track, upgradeDemo } from '../src/vfx/presets.ts'
import { DEFAULT_WARP, WARP_MODES } from '../src/vfx/runtime/warpModes.ts'
import { BEAM_PARTS, isBeamKind } from '../src/vfx/runtime/beam.ts'

const roundTrip = project => parseProject(JSON.stringify(project))

test('爆裂黎明可独立编排，旧工程补齐一次并保留轨道参数',()=>{
  const p=factory()
  const demo=p.groups.find(g=>g.id==='dawn-burst-demo')
  assert.equal(demo.tracks.length,1)
  const t=demo.tracks[0]
  assert.equal(t.life,.72)
  assert.equal(resolve(p,t).look.blend,'normal')
  t.overrides={color:'#be133f',shape:.72,width:.37,glow:.81,shards:.93}
  const q=roundTrip(p)
  const row=resolve(q,q.groups.find(g=>g.id===demo.id).tracks[0])
  for(const [key,value] of Object.entries(t.overrides))assert.equal(row.look[key],value)
  q.groups=q.groups.filter(g=>g.id!==demo.id)
  q.units=q.units.filter(u=>u.kind!=='dawn-burst')
  q.unitGroups=q.unitGroups.filter(g=>g.kind!=='dawn-burst')
  const upgraded=upgradeDemo(upgradeDemo(q))
  assert.equal(upgraded.units.filter(u=>u.kind==='dawn-burst').length,1)
  assert.equal(upgraded.unitGroups.filter(g=>g.kind==='dawn-burst').length,1)
})

test('仅当前轮廓引用逐字段覆盖，未覆盖字段继承共享值，工程往返后可以恢复',()=>{
  const p=factory(),a=track('outline'),b=track('outline')
  p.groups[0].tracks=[a,b]
  const unit=findUnit(p,a)
  a.outlineOverrides=mergeOutlineOverrides(undefined,{expand:{xMax:3.8},spinWhileExpand:false})
  a.outlineOverrides=mergeOutlineOverrides(a.outlineOverrides,{expand:{xMin:1},spinSpeed:0})
  assert.equal(resolve(p,b).outline.params.expand.xMax,2.5)
  unit.outline=resolveOutline(unit.outline,{expand:{xMax:2.9,yMax:3.5},rotation:{min:.7}})
  const q=roundTrip(p)
  const [first,second]=q.groups[0].tracks
  const local=resolve(q,first).outline.params
  assert.deepEqual([local.expand.xMax,local.expand.xMin,local.expand.yMax,local.rotation.min],[3.8,1,3.5,.7])
  assert.equal(local.spinSpeed,0)
  assert.equal(local.spinWhileExpand,false)
  assert.equal(resolve(q,second).outline.params.expand.xMax,2.9)
  delete first.outlineOverrides
  assert.deepEqual(resolve(q,first).outline,resolve(q,second).outline)
})

test('轨道轮廓图层和顶点成对覆盖，拒绝跨类型、缺顶点、错键与数值越界',()=>{
  const p=factory(),a=track('outline')
  p.groups[0].tracks=[a]
  const geometry={sourceLayerId:'mask-a',outline:[{x:0,y:0},{x:1,y:0},{x:0,y:1}]}
  a.outlineOverrides={geometry}
  assert.deepEqual(resolve(roundTrip(p),a).outline.outline,geometry.outline)
  for (const patch of [{geometry:{}},{geometry:{...geometry,outline:[]}},{expand:{xMax:11}},
    {spinSpeed:null},{spinWhileExpand:1},{rotation:{foo:1}},{expand:null},[],null]){
    a.outlineOverrides=patch
    assert.throws(()=>roundTrip(p))
  }
  a.unit='ring'
  a.outlineOverrides={geometry}
  assert.throws(()=>roundTrip(p))
})

test('旧工程只补单体的实时合成默认值，保留手动关闭和轨道继承',()=>{
  const p=factory()
  const [a,b]=p.groups[0].tracks
  delete findUnit(p,a).look.liveFtx
  b.overrides.liveFtx=false
  const loaded=roundTrip(p)
  assert.equal(resolve(loaded,a).look.liveFtx,true)
  assert.equal(resolve(loaded,b).look.liveFtx,false)
  assert.ok(!Object.hasOwn(loaded.groups[0].tracks[0].overrides,'liveFtx'))
  findUnit(loaded,a).look.liveFtx=false
  assert.equal(resolve(roundTrip(loaded),a).look.liveFtx,false)
})

test('FTX 默认实时合成，实时开关、色区和零残差可覆盖和还原',()=>{
  const p=roundTrip(factory())
  const [a,b]=p.groups[0].tracks
  const u=findUnit(p,a)
  assert.ok(p.units.every(u=>u.look.liveFtx===true))
  const palette={texture:'fx',colors:{1:'#fe2323',512:'#ddeeff'}}
  Object.assign(u.look,{texture:'fx',liveFtx:true,palette,residualGain:2})
  Object.assign(b.overrides,{liveFtx:false,residualGain:0,palette:{texture:'fx',colors:{}}})
  const loaded=roundTrip(p)
  assert.deepEqual(loaded,p)
  assert.deepEqual(resolve(loaded,a).look.palette,palette)
  assert.equal(resolve(loaded,b).look.liveFtx,false)
  assert.equal(resolve(loaded,b).look.residualGain,0)
  assert.deepEqual(resolve(loaded,b).look.palette.colors,{})
  delete b.overrides.palette
  assert.deepEqual(resolve(loaded,b).look.palette,palette)
  for(const patch of [{liveFtx:1},{residualGain:-.1},{residualGain:2.01},{palette:null},
    {palette:{texture:'fx',colors:{0:'#123456'}}},{palette:{texture:'fx',colors:{1:'red'}}},
    {palette:{texture:'fx',colors:{constructor:'#123456'}}}]){
    b.overrides=patch
    assert.throws(()=>roundTrip(p))
  }
})

test('示例组跨组共用碎星单体，同组可以多次引用并分别着色', () => {
  const project = factory()
  const spark = project.units.find(u => u.kind === 'spark')
  assert.ok(spark)
  const rows = project.groups.map(g => g.tracks.filter(t => t.unit === spark.id))
  assert.ok(rows.filter(group => group.length).length >= 3)
  const pair = rows.find(group => group.length >= 2)
  assert.ok(pair)
  assert.notEqual(pair[0].id, pair[1].id)
  assert.notEqual(resolve(project, pair[0]).look.color, resolve(project, pair[1]).look.color)
  for (const row of rows.flat()) {
    assert.equal(findUnit(project, row), spark)
    assert.ok(!Object.hasOwn(row, 'look'))
  }
})

test('火焰、四个光束部件和魔法子弹跨组复用，工程往返后可局部覆盖及恢复继承', () => {
  for (const kind of ['flame', ...BEAM_PARTS, 'magic-core','magic-trail']) {
    const p = factory()
    const unit = p.units.find(u => u.kind === kind)
    assert.ok(unit, kind)
    const folder=p.unitGroups.find(g => g.id === unit.group)
    if(isBeamKind(kind))assert.equal(folder.name,'光束部件')
    else if(kind.startsWith('magic-'))assert.equal(folder.name,'魔法子弹部件')
    else assert.equal(folder.kind,kind)
    p.groups[0].tracks = [track(unit.id)]
    p.groups[1].tracks = [track(unit.id, .2, .8, { overrides: { width: 0, color: '#abcdff' } })]
    const saved = roundTrip(p)
    const [a, b] = saved.groups.map(g => g.tracks[0])
    const shared = findUnit(saved, a)
    assert.equal(findUnit(saved, b), shared)
    Object.assign(shared.look, { shape: .79, width: .37, color: '#ff6611' })
    assert.deepEqual(resolve(saved, a).look, shared.look)
    assert.deepEqual(resolve(saved, b).look, { ...shared.look, width: 0, color: '#abcdff' })
    b.overrides = {}
    assert.deepEqual(resolve(saved, b).look, shared.look)
  }
})

test('辉光和碎片密度保留旧工程缺省、共享编辑、零值覆盖与逐项还原', () => {
  assert.deepEqual(ENERGY_DEFAULTS, { glow: .65, shards: .72 })
  for (const kind of ['flame', ...BEAM_PARTS, 'magic-core','magic-trail']) {
    const p = factory()
    p.groups[0].tracks = [track(kind), track(kind)]
    const old = roundTrip(p)
    const [a,b] = old.groups[0].tracks
    const shared = findUnit(old,a).look
    for (const key of ['glow','shards']) {
      assert.ok(!Object.hasOwn(shared,key))
      assert.ok(!Object.hasOwn(a.overrides,key))
    }
    Object.assign(shared, { glow: 1, shards: .48 })
    b.overrides = { glow: 0, shards: 0 }
    const saved = roundTrip(old)
    assert.deepEqual(saved,old)
    const [inherited,local] = saved.groups[0].tracks
    assert.deepEqual(resolve(saved,inherited).look,shared)
    assert.deepEqual(resolve(saved,local).look,{...shared,glow:0,shards:0})
    delete local.overrides.glow
    findUnit(saved,inherited).look.glow = .31
    assert.deepEqual(resolve(saved,local).look,{...shared,glow:.31,shards:0})
    delete local.overrides.shards
    assert.deepEqual(resolve(saved,local).look,resolve(saved,inherited).look)
  }
})

test('拒绝辉光或碎片密度越界、类型错误以及不受支持的单体', () => {
  for (const key of ['glow','shards']) {
    const p = factory()
    const row = track('beam-core')
    p.groups[0].tracks.push(row)
    for (const target of [findUnit(p,row).look,row.overrides]) {
      for (const invalid of [-.01,1.01,'0',true,null]) {
        target[key]=invalid
        assert.throws(()=>roundTrip(p))
      }
      delete target[key]
    }
    p.groups[0].tracks[0].overrides[key]=.5
    assert.throws(()=>roundTrip(p))
  }
})

test('旧内置库恢复只补缺失类型，保留编辑并避开已有 ID，单纯解析不扩充单体库', () => {
  const p=factory()
  const kinds=['flame','volume-flame',...BEAM_PARTS,'magic-core','magic-trail']
  p.groups=p.groups.filter(g=>g.id!=='starfall'&&g.id!=='drone-beam'&&g.id!=='volume-fire-demo')
  p.units=p.units.filter(u=>!kinds.includes(u.kind))
  p.unitGroups=p.unitGroups.filter(g=>!kinds.includes(g.kind)&&g.id!=='unitgroup-laser'&&g.id!=='unitgroup-magicBullet')
  p.units[0].name='我的刀光'
  p.groups[0].tracks[0].angle=42
  assert.deepEqual(roundTrip(p),p)
  const next=upgradeDemo(roundTrip(p))
  assert.deepEqual(next.groups,p.groups)
  assert.deepEqual(next.units.slice(0,p.units.length),p.units)
  assert.deepEqual(next.units.slice(p.units.length).map(u=>u.kind),kinds)
  next.units.at(-1).look.width=0
  assert.deepEqual(upgradeDemo(roundTrip(next)),next)
  p.groups[0].tracks[0].id='beam-emitter'
  p.groups[1].id='unitgroup-flame'
  const safe=roundTrip(upgradeDemo(p))
  assert.deepEqual(safe.units.slice(p.units.length).map(u=>u.kind),['volume-flame','beam-core','beam-flow','beam-impact','magic-core','magic-trail'])
})

test('局部覆盖能保留零值、空值和 false，逐项还原后跟随共享值', () => {
  const p = factory()
  const u = p.units[0]
  Object.assign(u.look, { warp: .48, stencil: 'layer', invert: true, texture: 'ftx:100:45:0' })
  const a = track(u.id)
  const b = track(u.id, .2, .6, {
    overrides: { color: '#ff5511', warp: 0, stencil: '', invert: false },
  })
  p.groups[0].tracks.push(a)
  p.groups[1].tracks.push(b)
  u.look.color = '#aabbcc'
  assert.deepEqual(resolve(p, a).look, u.look)
  assert.deepEqual(resolve(p, b).look, {
    ...u.look, color: '#ff5511', warp: 0, stencil: '', invert: false,
  })
  delete b.overrides.color
  assert.equal(resolve(p, b).look.color, '#aabbcc')
  assert.equal(resolve(p, b).look.warp, 0)
  const snapshot = JSON.stringify(p)
  resolve(p, a).look.color = '#000000'
  resolve(p, b).look.warp = .42
  assert.equal(JSON.stringify(p), snapshot)
  b.overrides = {}
  assert.deepEqual(resolve(p, b).look, u.look)
})

test('工程往返保留 FTX 帧引用、局部模板、时序和跨组关联', () => {
  const p = factory()
  const u = p.units[0]
  u.look.texture = 'ftx:900:123:4'
  const a = track(u.id, .25, 2, { overrides: { stencil: 'mask-a', invert: true } })
  const b = track(u.id)
  p.groups[0].tracks = [a]
  p.groups[1].tracks = [b]
  const loaded = roundTrip(p)
  assert.deepEqual(loaded, p)
  assert.equal(duration(loaded.groups[0]), 2.25)
  const [first, second] = loaded.groups.map(g => g.tracks[0])
  assert.equal(findUnit(loaded, first), findUnit(loaded, second))
  assert.equal(resolve(loaded, first).look.texture, 'ftx:900:123:4')
  assert.equal(resolve(loaded, second).look.stencil, '')
})

test('扭曲样式可以共享与单独覆盖，旧工程仍使用双波', () => {
  const legacy=roundTrip(factory())
  const a=legacy.groups[0].tracks[0], b=legacy.groups[0].tracks[1]
  assert.equal(DEFAULT_WARP,'wave')
  assert.equal(resolve(legacy,a).look.warpMode??DEFAULT_WARP,'wave')
  const u=findUnit(legacy,a)
  u.look.warpMode='heat'
  for(const mode of Object.keys(WARP_MODES)){
    a.overrides.warpMode=mode
    const saved=roundTrip(legacy)
    assert.equal(resolve(saved,a).look.warpMode,mode)
    assert.equal(resolve(saved,b).look.warpMode,'heat')
  }
  delete a.overrides.warpMode
  assert.deepEqual(resolve(legacy,a).look,u.look)
})

test('允许空组与 128 条轨道，拒绝第 129 条', () => {
  const p = factory()
  p.groups[0].tracks = []
  assert.equal(duration(roundTrip(p).groups[0]), 1)
  p.groups[0].tracks = Array.from({length: 128}, () => track(p.units[0].id))
  assert.equal(roundTrip(p).groups[0].tracks.length, 128)
  p.groups[0].tracks.push(track(p.units[0].id))
  assert.throws(() => roundTrip(p))
})

test('轮廓击中单体随工程保存轮廓、来源图层和变形参数', () => {
  const p = factory()
  const u = p.units.find(u => u.kind === 'outline')
  assert.ok(u)
  assert.ok(u.outline.outline.length >= 3)
  u.outline.sourceLayerId = 'layer-a'
  u.outline.outline = [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:.25,y:.25},{x:0,y:1}]
  Object.assign(u.outline.params, {
    distortion: { amplitude: .05, frequency: 12, randomRange: .4 },
    rotation: { min: -.5, max: .8 },
    expand: { xMin: .9, xMax: 3.2, yMin: 1.1, yMax: 2.4, duration: 1.2, easing: 'linear' },
    spinWhileExpand: false, spinSpeed: 4,
  })
  p.groups[0].tracks.push(track(u.id, .4, 1.6))
  const loaded = roundTrip(p)
  assert.deepEqual(loaded, p)
  const row = resolve(loaded, loaded.groups[0].tracks.at(-1))
  assert.equal(row.kind, 'outline')
  assert.deepEqual(row.outline, u.outline)
  const spark = loaded.units.find(u => u.kind === 'spark')
  assert.equal(resolve(loaded, loaded.groups[0].tracks[0]).outline, undefined)
  assert.ok(spark)
})

test('单体组随工程保存，旧工程无分组字段仍可读取', () => {
  const p = factory()
  assert.ok(p.unitGroups.length >= 2)
  const outline = p.units.find(u => u.kind === 'outline')
  const sheet = p.units.find(u => u.kind === 'sheet')
  assert.ok(outline.group && sheet.group && outline.group !== sheet.group)
  assert.equal(p.unitGroups.find(g => g.id === outline.group).kind, 'outline')
  assert.equal(p.unitGroups.find(g => g.id === sheet.group).kind, 'sheet')
  const custom = { id: 'ug-custom', name: '我的特效' }
  const child = { id: 'ug-child', name: '子分组', parent: custom.id }
  p.unitGroups.push(custom, child)
  outline.group = custom.id
  sheet.group = child.id
  p.groups[0].tracks.push(track(outline.id))
  const loaded = roundTrip(p)
  assert.deepEqual(loaded, p)
  assert.equal(loaded.units.find(u => u.kind === 'outline').group, custom.id)
  assert.equal(loaded.units.find(u => u.kind === 'sheet').group, child.id)
  assert.equal(loaded.unitGroups.find(g => g.id === child.id).parent, custom.id)
  const legacy = factory()
  delete legacy.unitGroups
  for (const u of legacy.units) delete u.group
  const old = roundTrip(legacy)
  assert.equal(old.unitGroups, undefined)
  assert.equal(old.units[0].group, undefined)
})

test('拒绝损坏的单体组与悬空分组引用', () => {
  const cases = {
    '单体组不是数组': p => { p.unitGroups = {} },
    '单体组缺少名称': p => { p.unitGroups.push({ id: 'ug-x' }) },
    '单体组重复 ID': p => { p.unitGroups.push({ ...p.unitGroups[0] }) },
    '单体引用不存在的组': p => { p.units[0].group = 'missing' },
    '单体组字段类型错误': p => { p.units[0].group = 2 },
    '文件夹默认类型未知': p => { p.unitGroups[0].kind = 'unknown' },
    '文件夹默认类型非字符串': p => { p.unitGroups[0].kind = 3 },
    '父分组不存在': p => { p.unitGroups[0].parent = 'missing' },
    '父分组类型错误': p => { p.unitGroups[0].parent = 1 },
    '分组自引用': p => { p.unitGroups[0].parent = p.unitGroups[0].id },
    '分组循环引用': p => { p.unitGroups[0].parent = p.unitGroups[1].id; p.unitGroups[1].parent = p.unitGroups[0].id },
  }
  for (const [message, mutate] of Object.entries(cases)) {
    const p = factory()
    mutate(p)
    assert.throws(() => roundTrip(p), Error, message)
  }
})

test('拒绝损坏的轮廓单体数据', () => {
  const cases = {
    '缺少轮廓': u => { delete u.outline },
    '轮廓点过少': u => { u.outline.outline = [{x:0,y:0},{x:1,y:0}] },
    '轮廓点非有限': u => { u.outline.outline[0].x = NaN },
    '来源图层类型错误': u => { u.outline.sourceLayerId = 3 },
    '缓动类型错误': u => { u.outline.params.expand.easing = 'bounce' },
    '扩张时长越界': u => { u.outline.params.expand.duration = 0 },
    '旋转外扩开关类型错误': u => { u.outline.params.spinWhileExpand = 1 },
    '非轮廓单体带轮廓': (u, p) => { p.units.find(x => x.kind !== 'outline').outline = u.outline },
  }
  for (const [message, mutate] of Object.entries(cases)) {
    const p = factory()
    const u = p.units.find(u => u.kind === 'outline')
    mutate(u, p)
    assert.throws(() => roundTrip(p), Error, message)
  }
})

test('拒绝损坏或无法正确解析的工程', () => {
  assert.throws(() => parseProject('{'), SyntaxError)
  const cases = {
    '未知版本': p => { p.version = 42 },
    '重复 ID': p => { p.groups[0].id = p.units[0].id },
    '未知单体类型': p => { p.units[0].kind = 'unknown' },
    '缺少默认属性': p => { delete p.units[0].look.power },
    '悬空单体引用': (_, t) => { t.unit = 'missing' },
    '无效寿命': (_, t) => { t.life = 0 },
    '无效颜色': (_, t) => { t.overrides.color = '#fff' },
    '未知覆盖字段': (_, t) => { t.overrides.unknown = .3 },
    '非整数粒子数': (_, t) => { t.overrides.count = 1.1 },
    '扭曲超限': (_, t) => { t.overrides.warp = 1.1 },
    '未知扭曲样式': (_, t) => { t.overrides.warpMode = 'constructor' },
    '错误扭曲样式类型': (p) => { p.units[0].look.warpMode = 2 },
    '模板反选类型错误': (_, t) => { t.overrides.invert = 0 },
  }
  for (const [message, mutate] of Object.entries(cases)) {
    const p = factory()
    mutate(p, p.groups[0].tracks[0])
    assert.throws(() => roundTrip(p), Error, message)
  }
})

test('legacy magic projectile migrates into two reusable definitions preserving original pose and references',()=>{
  const p=factory()
  const base=p.units.find(u=>u.kind==='magic-core')
  p.units=p.units.filter(u=>!u.kind.startsWith('magic-'))
  p.unitGroups=p.unitGroups.map(g=>g.id==='unitgroup-magicBullet'?{...g,name:'魔法子弹',kind:'magicBullet'}:g)
  p.units.push({...base,id:'magicBullet',kind:'magicBullet',name:'魔法子弹'})
  p.groups=p.groups.filter(g=>g.id!=='starfall')
  const a=track('magicBullet',.22,.8,{x:.3,y:-.1,angle:27,overrides:{color:'#ff8855',width:.9}})
  const b=track('magicBullet',.3,.7,{x:-.3,y:.1,muted:true})
  p.groups[0].tracks=[a,b]
  const migrated=roundTrip(p)
  assert.equal(migrated.units.some(u=>u.kind==='magicBullet'),false)
  const rows=migrated.groups[0].tracks
  assert.deepEqual(rows.map(r=>r.unit),['magic-trail','magic-core','magic-trail','magic-core'])
  assert.equal(rows[1].id,a.id); assert.equal(rows[3].id,b.id)
  assert.equal(rows[0].x,a.x); assert.equal(rows[0].angle,a.angle)
  assert.deepEqual(rows[0].overrides,a.overrides)
  assert.equal(rows[2].muted,true)
  assert.deepEqual(roundTrip(migrated),migrated)
})

test('fire group reuses ember motion and optical smoke density as independent reference overrides',()=>{
  const p=factory(),g=p.groups.find(g=>g.id==='volume-fire-demo')
  const q=roundTrip(p),tracks=q.groups.find(g=>g.id==='volume-fire-demo').tracks
  assert.equal(resolve(q,tracks[2]).look.particleMotion,'ember')
  assert.equal(resolve(q,tracks[0]).look.smokeDensity,2.4)
  assert.equal(resolve(q,tracks[0]).look.smokeRise,2.6)
  assert.ok(tracks[0].y<-.7)
  assert.equal(p.units.find(u=>u.id==='spark').look.particleMotion,undefined)
  assert.equal(p.units.find(u=>u.id==='smoke').look.smokeDensity,undefined)
  assert.equal(resolve(p,g.tracks[2]).look.particleMotion,'ember')
})
