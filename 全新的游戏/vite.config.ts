import { defineConfig, normalizePath, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';
import { gameDevPort } from './scripts/game-dev-port.mjs';

const gamePort = 5199;
// 只暴露海猫的模块入口。Rapier 和 Three 由游戏提供，开发时也只解析一份。
const lab = fileURLToPath(new URL('../stickman-lab-v3/',import.meta.url));

// 物理和纸片共用实验室的骨架几何。主游戏按部件 key 读取 FTX，
// 不分发实验室的原图路径、生成工具信息或原图字节数。
function haimaoGeometry(): Plugin {
  const data = normalizePath(lab + 'src/data/');
  return {
    name: 'haimao-geometry',
    enforce: 'pre',
    transform(source, id) {
      const path = normalizePath(id.split('?')[0]);
      if (path !== data + 'parts.json' && path !== data + 'limbAxes.json') return;
      const geometry = JSON.parse(source);
      delete geometry.source;
      delete geometry.generator;
      delete geometry.bytesTotal;
      for (const part of geometry.parts ?? []) {
        delete part.file;
        delete part.bytes;
      }
      return {code: JSON.stringify(geometry), map: null};
    },
  };
}

export default defineConfig({
  // ★★ 独立缓存目录（2026-11-14）：默认是 `node_modules/.vite`，
  //   而 `架构重置` 下还有别的项目（stickman-lab 等）共用同一份依赖缓存。
  //   一旦同时跑两个 dev server（端口 5173 + 5174），新实例启动时会清空/重建缓存，
  //   正在运行的那一页**所有模块请求立即失效** ⇒ 控制台满屏
  //   `TypeError: Failed to fetch`（图标/按钮/抽卡覆盖层全挂，看起来像代码崩了）。
  //   设成项目内独立目录后，两个实例互不干扰。
  cacheDir: '.vite-game',
  plugins: [haimaoGeometry(), wasm(), topLevelAwait(), gameDevPort(gamePort)],
  resolve: {
    alias: {
      '@haimao': lab+'src/haimao',
      quadprog: lab+'node_modules/quadprog/index.js',
    },
    dedupe: ['three', '@dimforge/rapier3d'],
  },
  optimizeDeps:{include:['quadprog']},
  worker: {format:'es',plugins:()=>[haimaoGeometry(),wasm(),topLevelAwait()]},
  server: {
    fs: { allow: ['.', lab+'src', lab+'node_modules/quadprog'] },
    // 优先使用原存档所在的 5199。显式传入其他端口时尊重命令行选项。
    port: gamePort,
    open: true,
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1000,
    // 单独打包本地 Three.js，避免主包的顶层 await 转换在类赋值前访问 Vector2.prototype。
    rollupOptions: { output: { manualChunks: { three: ['three'] } } },
  },
});
