import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { factory, newUnit, parseProject } from '../src/vfx/presets.ts'
import { openSharedProject } from '../src/vfx/sharedStore.ts'
import { createProjectStore, ProjectConflict } from './lib/vfxProjectStore.ts'

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vfx-store-test-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const store=createProjectStore(root)
  const project=factory()
  project.units.push(newUnit('ribbon','custom'))
  const version=store.save(JSON.stringify(project),'"'+store.read().revision+'"')
  assert.equal(store.read().revision,version)
  return {root,store,project,match:'"'+version+'"'}
}

test('共享工程损坏、缺单体或缺清单时拒绝自动覆盖，保留独立文件',t=>{
  const {root,store,project,match}=fixture(t)
  const unit=path.join(root,'units','custom.json')
  const raw=fs.readFileSync(unit,'utf8')
  const check=()=>{
    assert.throws(()=>store.read())
    assert.throws(()=>store.save(JSON.stringify(factory()),match))
  }
  for(const bad of ['{',JSON.stringify({...project.units.at(-1),look:{}})]){
    fs.writeFileSync(unit,bad)
    check()
    assert.equal(fs.readFileSync(unit,'utf8'),bad)
  }
  fs.unlinkSync(unit)
  check()
  fs.writeFileSync(unit,raw)
  const manifest=path.join(root,'project.json')
  const config=JSON.parse(fs.readFileSync(manifest,'utf8'))
  for(const unitIds of [null,undefined,[...config.unitIds,'custom']]){
    fs.writeFileSync(manifest,JSON.stringify({...config,unitIds}))
    check()
  }
  fs.unlinkSync(manifest)
  check()
  assert.equal(fs.readFileSync(unit,'utf8'),raw)
})

test('写入前校验和版本冲突保护，历史快照可直接重新导入',t=>{
  const {root,store,project,match}=fixture(t)
  const raw=JSON.stringify(project)
  assert.throws(()=>store.save('{}',match))
  assert.throws(()=>store.save(raw,undefined),ProjectConflict)
  store.save(raw,match)
  const history=path.join(root,'history')
  assert.equal(fs.existsSync(history),false)
  const next={...project,units:project.units.slice(0,-1)}
  const latest=store.save(JSON.stringify(next),match)
  assert.equal(store.read().revision,latest)
  assert.throws(()=>store.save(raw,match),ProjectConflict)
  const versions=fs.readdirSync(history)
  assert.equal(versions.length,1)
  assert.deepEqual(parseProject(fs.readFileSync(path.join(history,versions[0]),'utf8')),project)
  assert.deepEqual(parseProject(store.read().content),next)
})

test('只保留最近 20 个可导入版本，改轨道颜色不重写单体文件',t=>{
  const {root,store,project,match}=fixture(t)
  const history=path.join(root,'history')
  fs.mkdirSync(history)
  fs.writeFileSync(path.join(history,'manual.vfx-project.json'),'manual')
  const file=path.join(root,'units','custom.json')
  fs.utimesSync(file,1000000000,1000000000)
  const mtime=fs.statSync(file).mtimeMs
  let version=match
  const color=i=>'#'+i.toString(16).padStart(6,'0')
  for(let i=1;i<=22;i++){
    project.groups[0].tracks[0].overrides.color=color(i)
    version='"'+store.save(JSON.stringify(project),version)+'"'
  }
  const files=fs.readdirSync(history).filter(name=>!name.startsWith('manual'))
  assert.equal(files.length,20)
  const colors=files.map(name=>parseProject(fs.readFileSync(path.join(history,name),'utf8')).groups[0].tracks[0].overrides.color)
  assert.deepEqual(colors.sort(),Array.from({length:20},(_,i)=>color(i+2)))
  assert.equal(fs.readFileSync(path.join(history,'manual.vfx-project.json'),'utf8'),'manual')
  assert.equal(fs.statSync(file).mtimeMs,mtime)
})

test('文件名冲突在任何写入和备份前拒绝，新版与旧版单文件都可载入',t=>{
  const {root,store,project,match}=fixture(t)
  const before=store.read()
  project.units.push(newUnit('ribbon','CUSTOM'))
  assert.throws(()=>store.save(JSON.stringify(project),match),/文件名/)
  assert.deepEqual(store.read(),before)
  assert.equal(fs.existsSync(path.join(root,'history')),false)
  const legacy=path.join(root,'legacy')
  fs.mkdirSync(legacy)
  fs.writeFileSync(path.join(legacy,'project.json'),before.content)
  assert.deepEqual(createProjectStore(legacy).read(),before)
})

test('解析失败、版本缺失及 HTTP 失败都不给页面写入器',async t=>{
  for(const reply of [
    {ok:true,content:'{}',revision:'v1'}, {ok:true,content:'',revision:'v1'},
    {ok:true,content:JSON.stringify(factory())}, {ok:false,error:'有损坏的文件'},
  ]){
    const stub=t.mock.method(globalThis,'fetch',async()=>Response.json(reply,{status:reply.ok?200:422}))
    const session=await openSharedProject()
    assert.ok(session.error)
    assert.equal(session.write,undefined)
    assert.equal(stub.mock.callCount(),1)
    stub.mock.restore()
  }
})

test('共享保存串行传递版本，重复刷新不写，冲突后排队及退出保存一并停止',async t=>{
  const {store}=fixture(t)
  const sent=[]
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(init.method!=='PUT')return Response.json({ok:true,...store.read()})
    sent.push(init.body)
    if(sent.length===3)return Response.json({ok:false,error:'版本冲突'},{status:409})
    return Response.json({ok:true,revision:store.save(init.body,init.headers['If-Match'])})
  })
  const {project,write}=await openSharedProject()
  const save=name=>{
    project.groups[0].name=name
    return write(JSON.stringify(project))
  }
  await write(JSON.stringify(project))
  assert.equal(sent.length,0)
  assert.deepEqual(await Promise.all([save('a'),save('b'),save('b')]),[null,null,null])
  assert.equal(sent.length,2)
  assert.deepEqual(await Promise.all([save('c'),save('d')]),['版本冲突','版本冲突'])
  assert.equal(await save('e'),'版本冲突')
  assert.equal(sent.length,3)
  assert.equal(parseProject(store.read().content).groups[0].name,'b')
})
