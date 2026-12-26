import { createServer } from 'node:net';

// Vite 在侦听端口前已经选好了依赖缓存，不能等端口冲突后再共用目录递增端口。
function portAvailable(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', error => {
      if (error.code === 'EADDRINUSE') resolve(false);
      else reject(error);
    });
    probe.listen({ host: 'localhost', port, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

/** @param {number} gamePort @returns {import('vite').Plugin} */
export function gameDevPort(gamePort) {
  return {
    name: 'game-dev-port',
    apply: 'serve',
    async config(config, env) {
      const server = config.server;
      if (env.isPreview || server?.middlewareMode || !server?.port) return;
      let port = server.port;
      if (port === gamePort && !server.strictPort && (!server.host || server.host === 'localhost')) {
        while (port < 65535 && !(await portAvailable(port))) port++;
        if (port !== gamePort) {
          console.warn(`[游戏] ${gamePort} 已被占用，使用 http://localhost:${port}/ 。不同端口的本地存档独立。`);
        }
      }
      // 检查后禁止 Vite 再自行跳到另一个端口，否则会用错缓存目录。
      return {
        server: { port, strictPort: true },
        cacheDir: port === gamePort ? config.cacheDir : 'node_modules/.vite-game-' + port,
      };
    },
    configureServer({ config }) {
      // 热重启会先创建新服务，再关闭旧监听。沿用本实例已选的端口与缓存。
      if (config.server.middlewareMode || !config.server.port) return;
      const inline = config.inlineConfig;
      inline.server = { ...inline.server, port: config.server.port, strictPort: true };
    },
  };
}
