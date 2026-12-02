// 临时：直接用 CDP 协议重载用户那个标签页 + 截图（不用 puppeteer 的重初始化）
import { writeFileSync } from 'node:fs';

const PORTS = [9223, 9224];
let target = null;
for (const port of PORTS) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const t = list.find((x) => x.type === 'page' && x.url.includes('5173'));
    if (t) { target = t; console.log(`found on ${port}: ${t.url} | ${t.title}`); break; }
  } catch (e) { console.log(`port ${port} unavailable: ${e.message}`); }
}
if (!target) { console.log('NO TARGET'); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res) => {
  const msgId = ++id;
  pending.set(msgId, res);
  ws.send(JSON.stringify({ id: msgId, method, params }));
});

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
});

await new Promise((r) => ws.addEventListener('open', r));
console.log('ws connected');

// 1) 硬重载（忽略缓存）
await send('Page.enable');
await send('Network.enable');
await send('Page.reload', { ignoreCache: true });
console.log('reload sent, waiting 12s for the game to boot...');
await new Promise((r) => setTimeout(r, 12000));

// 2) 截图
const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot?.data) {
  writeFileSync('scripts/tmp/live-1.png', Buffer.from(shot.data, 'base64'));
  console.log('saved scripts/tmp/live-1.png');
}

// 3) 抓页面里的按钮 + 当前 tab 状态（看看是不是新代码）
const evalRes = await send('Runtime.evaluate', {
  expression: `JSON.stringify({
    url: location.href,
    tabs: Array.from(document.querySelectorAll('.ui-tab-btn')).map(b => ({
      txt: b.textContent, cls: b.className,
      bg: getComputedStyle(b).backgroundColor
    })),
    hasUpdateTabState: !!(window.__akDebug),
  })`,
  returnByValue: true,
});
console.log('page state:', evalRes?.result?.value);
ws.close();
process.exit(0);
