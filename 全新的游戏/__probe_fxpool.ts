// 离屏验收：编辑器空爆组池化 + CharacterFxManager 全局并发闸门（后者使用 ?bakeDeath=0 的实时模式）
import * as THREE from 'three';
import { FxRuntime } from './src/fx';
import { CharacterFxManager } from './src/services/fx/CharacterFxManager';
import { DeathAnimEffect } from './src/services/fx/DeathAnimEffect';
import { packAlphaChannel, type DeathClip } from './src/services/fx/DeathClip';

let fails = 0;
const ok = (cond: boolean, label: string, extra = '') => {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + label + (extra ? '  ' + extra : ''));
  if (!cond) fails++;
};

// ---------- ① 编辑器空爆组 ----------
{
  const scene = new THREE.Scene();
  const fx = new FxRuntime({scene});
  const spawn=()=>fx.spawn({kind:'explosion', x:1, y:2, z:3, radius:3});
  const groups=()=>scene.children.filter(g=>g instanceof THREE.Group);
  const stale=spawn();
  for(let i=1;i<12;i++)spawn();
  fx.update(.1);
  ok(groups().length===12,'空爆组最多同时保留 12 个');
  const meshes=new Set<THREE.Object3D>();
  scene.traverse(o=>{if(o instanceof THREE.Mesh)meshes.add(o)});
  for(let i=0;i<30;i++)spawn();
  stale.dispose();fx.update(.1);
  ok(groups().filter(g=>g.visible).length===12,'连续开火复用槽位，旧句柄不会清掉新爆炸');
  let added=0;
  scene.traverse(o=>{if(o instanceof THREE.Mesh&&!meshes.has(o))added++});
  ok(added===0,'复用材质与几何缓冲区');
  fx.update(1.5);
  ok(groups().every(g=>!g.visible),'播完隐藏');
  fx.dispose();
  ok(scene.children.length === 0, 'dispose 后 scene 干净');
}

// ---------- ③ 烘焙：alpha 通道打包 + 图集播放 ----------
{
  // 2×2 源，alpha = 10/20/30/40（行 0 = 底）
  const src = new Uint8Array(2 * 2 * 4);
  src[3] = 10; src[7] = 20; src[11] = 30; src[15] = 40;
  const dst = new Uint8Array(2 * 2 * 4);
  packAlphaChannel(src, 2, 2, 2, 2, dst, 1);
  ok(dst[0 * 4 + 1] === 10 && dst[1 * 4 + 1] === 20 && dst[2 * 4 + 1] === 30 && dst[3 * 4 + 1] === 40,
    '打包：2×2 同尺寸 → 写入 g 通道逐像素相等');
  ok(dst[0] === 0 && dst[0 * 4 + 0] === 0 && dst[0 * 4 + 2] === 0, '打包：其它通道保持 0');

  // 4×1 源降采样到 2×1（最近邻取 x=0,2）
  const s2 = new Uint8Array(4 * 4);
  s2[3] = 5; s2[7] = 6; s2[11] = 7; s2[15] = 8;
  const d2 = new Uint8Array(2 * 4);
  packAlphaChannel(s2, 4, 1, 2, 1, d2, 3);
  ok(d2[3] === 5 && d2[7] === 7, '打包：4→2 最近邻取 x=0,2 的 alpha', `${d2[3]},${d2[7]}`);

  // 图集播放：5 帧 @10fps，2 张纹理，帧→(tex,channel)
  const tex0 = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const tex1 = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const clip: DeathClip = {
    width: 1, height: 1, frameCount: 5, fps: 10,
    textures: [tex0, tex1], dispose() { /* noop */ },
  };
  const scene = new THREE.Scene();
  const fakeAsset = {
    createDeathFluidEffect: () => { throw new Error('baked 模式不应创建流体'); },
    getFtxFrame: () => ({ bbox: { w: 100, h: 100 } }),
  };
  const inst = new DeathAnimEffect(scene, fakeAsset as never, 0, {} as never, undefined, clip);
  ok(inst.isBaked && !inst.hasFluid, '烘焙实例：isBaked=true / 未建流体');
  ok(inst.fluidBytes === 0, '烘焙实例：流体显存 0');

  const u = (inst as unknown as { material: THREE.ShaderMaterial }).material.uniforms;
  const cam = new THREE.PerspectiveCamera();
  inst.update(0.1, cam); // elapsed 0.1 → frame 1 → tex0 / ch1
  ok(u.uUseClip.value === 1, '烘焙：uUseClip=1');
  ok(u.uClipChannel.value === 1, '烘焙：0.1s → 通道 1', String(u.uClipChannel.value));
  ok(u.uClipTex.value === tex0, '烘焙：0.1s → 纹理 0');
  ok(Math.abs(u.uOpacity.value - 1) < 1e-6, '烘焙：未到 fadeStart，透明度 1');

  for (let i = 0; i < 3; i++) inst.update(0.1, cam); // elapsed 0.4 → frame 4 → tex1 / ch0
  ok(u.uClipTex.value === tex1 && u.uClipChannel.value === 0, '烘焙：0.4s → 纹理 1 / 通道 0');
  for (let i = 0; i < 3; i++) inst.update(0.1, cam); // elapsed 0.7 → frame 6 钳到 4
  ok(u.uClipTex.value === tex1 && u.uClipChannel.value === 0, '烘焙：越界帧钳到最后一帧');
}

// ---------- ② CharacterFxManager 全局闸门 ----------
{
  const scene = new THREE.Scene();
  const fakeRenderer = {} as unknown as THREE.WebGLRenderer;
  CharacterFxManager.init(scene, fakeRenderer);

  const mkAsset = () => ({
    createDeathFluidEffect: () => null,
    getFluidFrame: () => null,
    getFramePair: () => ({ base: null }),
    getFtxFrame: () => ({ bbox: { w: 100, h: 100 } }),
  });
  const assets = Array.from({ length: 11 }, mkAsset);
  const built = CharacterFxManager.prewarmDeathPools(assets, 0);
  ok(built === 33, '预建 11 类 × 3 档 = 33 个实例', `实际 ${built}`);
  ok(CharacterFxManager.dbg().active === 0, '预建后全部休眠（在播 0）');

  // 11 类各死一次 → 只允许 6 个在播，其余丢弃
  for (const a of assets) CharacterFxManager.spawnDeathAnim(a as never, 0, 0, 0, 0);
  const d = CharacterFxManager.dbg();
  ok(d.active === 6, '闸门：在播恒 ≤ 6', `active=${d.active}`);
  ok(d.dropped === 5, '剩余 5 个被丢弃', `dropped=${d.dropped}`);

  // 已满时再让"同类"死：抢已在播实例，不增加在播、不丢弃
  const before = CharacterFxManager.dbg();
  CharacterFxManager.spawnDeathAnim(assets[0] as never, 0, 0, 0, 0);
  const after = CharacterFxManager.dbg();
  ok(after.active === before.active, '在播满时同类死 → 不增加在播', `${before.active}->${after.active}`);
  ok(after.dropped === before.dropped, '同类抢复用不增加丢弃数');

  CharacterFxManager.dispose();
  ok(scene.children.length === 0, 'dispose 后 scene 干净');
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
if (fails > 0) process.exit(1);
