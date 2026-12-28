import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';
import { gameDevPort } from './scripts/game-dev-port.mjs';

const gamePort = 5199;

export default defineConfig({
  // ★★ 独立缓存目录（2026-11-14）：默认是 `node_modules/.vite`，
  //   而 `架构重置` 下还有别的项目（stickman-lab 等）共用同一份依赖缓存。
  //   一旦同时跑两个 dev server（端口 5173 + 5174），新实例启动时会清空/重建缓存，
  //   正在运行的那一页**所有模块请求立即失效** ⇒ 控制台满屏
  //   `TypeError: Failed to fetch`（图标/按钮/抽卡覆盖层全挂，看起来像代码崩了）。
  //   设成项目内独立目录后，两个实例互不干扰。
  cacheDir: '.vite-game',
  plugins: [wasm(), topLevelAwait(), gameDevPort(gamePort)],
  server: {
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
