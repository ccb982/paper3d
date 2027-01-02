import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const shader = fs.readFileSync(path.join(root, 'src/vfx/preview/studioShader.ts'), 'utf8')
const renderer = fs.readFileSync(path.join(root, 'src/vfx/preview/PreviewRenderer.ts'), 'utf8')

test('全部单体共用一份 shader 源码且写明编译契约', () => {
  assert.match(shader, /所有单体共用这一份源码，只编译一次/)
  assert.match(shader, /禁止按单体、轨道或实例拼接 GLSL/)
  assert.match(shader, /UV 与采样层不属于单体/)
  for (const kind of [0, 1, 2, 3, 4, 5, 6]) {
    assert.ok(shader.includes(`uKind==${kind}`), `缺少 uKind==${kind} 的单体分支说明/实现`)
  }
  assert.match(shader, /attribute vec4 aRig;/)
  assert.match(shader, /attribute vec4 aRig2;/)
})

test('火焰、激光、魔法子弹的类型编号与共享程序的顶点和片元分支一致', () => {
  const [vertex, fragment] = shader.split('export const fragmentShader')
  for (const [kind, id] of Object.entries({flame:7, 'beam-emitter':8, 'beam-core':8, 'beam-flow':8, 'beam-impact':8, 'magic-core':9, 'magic-trail':9, 'volume-flame':10, 'dawn-burst':11, eclipse:22})) {
    assert.match(renderer, new RegExp('\\b' + kind + "'?\\s*:\\s*" + id + '\\b'))
    const branch = new RegExp('if\\s*\\(\\s*uKind\\s*==\\s*' + id + '\\s*\\)')
    assert.match(vertex, branch, kind + ' 缺少顶点分支')
    assert.match(fragment, branch, kind + ' 缺少片元分支')
  }
})

test('预览渲染器只保留一个 ShaderMaterial 入口，不再为轮廓单体另建程序', () => {
  const materials = renderer.match(/new THREE\.ShaderMaterial\(/g) ?? []
  assert.equal(materials.length, 1)
  assert.doesNotMatch(renderer, /outlineVertex|outlineFragment|createOutline|releaseOutline/)
  assert.match(renderer, /isOutline\?null/)
  assert.match(renderer, /aRig2/)
})

test('颜色和形态均由实例属性驱动，不在片元分支里写死颜色', () => {
  assert.match(shader, /vColor=aColor/)
  assert.match(renderer, /setXYZW\(k,q\.shape,q\.width,q\.warp,q\.cloud\)/)
  assert.match(renderer, /setXYZW\(k,base\.variant\.scaleY,base\.extent/)
  assert.doesNotMatch(shader, /uColor|uOpacity/)
})

test('shared cloud material and ghost fill use existing samples with no extra texture fetch',()=>{
  const shared=fs.readFileSync(path.join(root,'src/vfx/runtime/cloudMaterialGlsl.ts'),'utf8')
  assert.match(shader,/\$\{CLOUD_MATERIAL_GLSL\}/)
  assert.match(shader,/ghostDensity=cloudFill\(material,materialStrength\)/)
  assert.match(shader,/cloudTail=plume\*ghostDensity/)
  assert.match(shader,/echoBand=.*echoRadius/)
  assert.doesNotMatch(shared,/sampler|texture2D\(|texelFetch\(/)
})

test('cloud ghost has a separate alpha and composites in the original fragment',()=>{
  assert.match(shader,/float auxiliary=0\./)
  assert.match(shader,/float auxAlpha=coverage\*sat\(auxiliary\)/)
  assert.match(shader,/cloudComposite\(col\*vPower,mainAlpha,auxiliaryTint\*vPower,auxAlpha\)/)
})

test('procedural particle radiance uses a separate alpha composition and existing instance slot',()=>{
  assert.match(shader,/if\(uKind==2 && !uFtx\)\{[\s\S]*?vec3 radiance=/)
  assert.match(shader,/float opacity=pow\(energy,mix\(\.5,1\.\/3\.,vOutline\.x\)\)/)
  assert.match(renderer,/r\.kind==='spark'\)\{[\s\S]*?aRig2'\)\.setXYZW\(k,0,0,q\.blend==='add'\?1:0,q\.particleMotion==='ember'\?1:0\)/)
})

test('live volume fire integrates emission and absorption with bounded tier steps and no atlas',()=>{
  const volume=fs.readFileSync(path.join(root,'src/vfx/runtime/volumeFire.ts'),'utf8')
  assert.match(shader,/VOLUME_FIRE_GLSL/)
  assert.match(shader,/fireVolume\(uv0,a,fract\(seed\+uMaterialSeed\)/)
  assert.match(volume,/FIRE_STEPS = Object.freeze\(\{ lite:6, full:12 \}\)/)
  assert.match(volume,/emission\+=trans\*opacity/)
  assert.match(volume,/trans\*=1\.-opacity/)
  assert.doesNotMatch(shader,/uFireAtlas/)
  assert.doesNotMatch(renderer,/syncFireAtlas/)
})


test('volume fire integrates direct local coordinates with no extra UV or root remapping',()=>{
  const volume=fs.readFileSync(path.join(root,'src/vfx/runtime/volumeFire.ts'),'utf8')
  assert.match(volume,/vec3 v=vec3\(p\.x,y,z\)/)
  assert.doesNotMatch(volume,/sourceExpansion|invSourceExpansion|v\.xz=turn/)
  assert.doesNotMatch(shader,/rootMask/)
})
