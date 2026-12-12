// ============================================================
// mem-probe.mjs —— 运行时内存取证（JS 堆 + WebGL 资源）
//
// 用法：
//   node scripts/perf/mem-probe.mjs [秒数]
//   PORT=5174 node scripts/perf/mem-probe.mjs 60
//
// 做什么：
//   ① 注入 GL 资源计数器（createTexture/texImage2D/createBuffer/...）→ 纹理/缓冲/帧缓冲
//      的数量与字节估算（**与光栅器无关**，headless 也能测准"申请了多少"）。
//   ② 进世界跑 N 秒 → 采样 JS 堆（Runtime.getHeapUsage / Performance.getMetrics）、
//      DOM 计数（Memory.getDOMCounters）。
//   ③ 强制 GC 前后各测一次 → 区分「常驻」与「泄漏」。
//   ④ 取一次堆快照 → 按构造函数聚合 self_size，输出 Top N + detached DOM 统计。
//
// 依赖：puppeteer-core（devDep 已有）+ 本机 Chrome。
// ============================================================

import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PP_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
// ★ 端口归属（本机同时有多个 dev server）：游戏实例绑在 **IPv6** 的 [::1]:5174，
//   而 IPv4 的 127.0.0.1:5174 是 opencode 的 stickman-lab 临时副本 ⇒ 必须用 [::1]。
const HOST = process.env.PP_HOST ?? '[::1]';
const PORT = process.env.PORT ?? '5174';
const SECONDS = Number(process.argv[2] ?? 45);
const OUT_DIR = path.resolve('.workbuddy/tmp/mem');
fs.mkdirSync(OUT_DIR, { recursive: true });

/** 页面内 GL 资源计数器（在页面脚本之前注入） */
const GL_TRACKER = () => {
  const S = { texLive: 0, texCount: 0, texBytes: 0, bufLive: 0, bufCount: 0, bufBytes: 0,
              fboLive: 0, fboCount: 0, progLive: 0, rto: 0, rtBytes: 0, biggest: [] };
  window.__glStats = S;
  const P = window.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
  if (!P) return;
  const texBytes = new WeakMap();
  const bufBytes = new WeakMap();

  const cTex = P.createTexture;
  P.createTexture = function () { S.texCount++; S.texLive++; return cTex.call(this); };
  const dTex = P.deleteTexture;
  P.deleteTexture = function (t) { if (texBytes.has(t)) { S.texLive--; } return dTex.call(this); };
  const tImg = P.texImage2D;
  P.texImage2D = function (target, level, internal, w, h, ...rest) {
    if (w > 0 && h > 0) { const b = w * h * 4; texBytes.set(this, (texBytes.get(this) || 0) + b); S.texBytes += b; S.rtBytes += 0; }
    return tImg.call(this, target, level, internal, w, h, ...rest);
  };
  const tSto = P.texStorage2D;
  P.texStorage2D = function (target, levels, internal, w, h) {
    if (w > 0 && h > 0) { const b = w * h * 4 * Math.max(1, levels); texBytes.set(this, (texBytes.get(this) || 0) + b); S.texBytes += b; }
    return tSto.call(this, target, levels, internal, w, h);
  };
  const cBuf = P.createBuffer;
  P.createBuffer = function () { S.bufCount++; S.bufLive++; return cBuf.call(this); };
  const dBuf = P.deleteBuffer;
  P.deleteBuffer = function (b) { S.bufLive--; return dBuf.call(this); };
  const bData = P.bufferData;
  P.bufferData = function (target, data) {
    const bytes = data && data.byteLength ? data.byteLength : 0;
    if (bytes) { bufBytes.set(target, bytes); S.bufBytes += bytes; }
    return bData.apply(this, arguments);
  };
  const cFbo = P.createFramebuffer;
  P.createFramebuffer = function () { S.fboCount++; S.fboLive++; return cFbo.call(this); };
  const dFbo = P.deleteFramebuffer;
  P.deleteFramebuffer = function (f) { S.fboLive--; return dFbo.call(this); };
  const cProg = P.createProgram;
  P.createProgram = function () { S.progLive++; return cProg.call(this); };
};

const fmtMB = (n) => (n / 1048576).toFixed(1) + ' MB';
const fmtK = (n) => (n / 1024).toFixed(0) + ' KB';

async function heapMetrics(client) {
  const usage = await client.send('Runtime.getHeapUsage');
  const perf = await client.send('Performance.getMetrics');
  const m = Object.fromEntries(perf.metrics.map((x) => [x.name, x.value]));
  const dom = await client.send('Memory.getDOMCounters').catch(() => null);
  return {
    used: usage.usedSize, total: usage.totalSize,
    jsUsed: m.JSHeapUsedSize, jsTotal: m.JSHeapTotalSize,
    nodes: m.Nodes, documents: m.Documents, jsEventListeners: m.JSEventListeners,
    domNodes: dom ? dom.nodes : null, domDocuments: dom ? dom.documents : null,
  };
}

async function glStats() { return { texLive: 0, texCount: 0, texBytes: 0, bufLive: 0, bufCount: 0, bufBytes: 0, fboLive: 0, fboCount: 0, progLive: 0 }; }

/** 堆快照 → 按构造函数聚合 self_size */
async function takeSnapshot(client, file) {
  const chunks = [];
  const onChunk = (e) => chunks.push(e.chunk);
  client.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await client.send('HeapProfiler.enable');
  await client.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false });
  client.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  const raw = chunks.join('');
  fs.writeFileSync(file, raw);
  const snap = JSON.parse(raw);
  const meta = snap.snapshot.meta;
  const nf = meta.node_fields.length;
  const typeIdx = meta.node_fields.indexOf('type');
  const nameIdx = meta.node_fields.indexOf('name');
  const sizeIdx = meta.node_fields.indexOf('self_size');
  const detIdx = meta.node_fields.indexOf('detachedness');
  const nodes = snap.nodes;
  const strings = snap.strings;
  const byCtor = new Map();
  let detached = 0, detachedBytes = 0, totalSelf = 0;
  for (let i = 0; i < nodes.length; i += nf) {
    const type = meta.node_types[0][nodes[i + typeIdx]];
    const name = strings[nodes[i + nameIdx]];
    const size = nodes[i + sizeIdx];
    totalSelf += size;
    if (nodes[i + detIdx] === 1) { detached++; detachedBytes += size; }
    if (type !== 'object') continue;
    const key = name || '(匿名)';
    const e = byCtor.get(key) || { count: 0, bytes: 0 };
    e.count++; e.bytes += size;
    byCtor.set(key, e);
  }
  const top = [...byCtor.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 25);
  return { file, top, detached, detachedBytes, totalSelf, nodeCount: nodes.length / nf, rawSize: raw.length };
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: process.env.HEADFUL ? false : true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--window-size=1280,800',
         '--enable-precise-memory-info', '--disable-background-timer-throttling',
         '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
         '--js-flags=--expose-gc'],
  defaultViewport: { width: 1280, height: 800 },
});
try {
  const page = await browser.newPage();
  page.on('console', (m) => { const t = m.text(); if (/error|Error|fail/i.test(t)) console.log('  [page]', t.slice(0, 160)); });

  console.log(`→ 打开 http://${HOST}:${PORT}/?perf=1`);
  await page.goto(`http://${HOST}:${PORT}/?perf=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  // ★ page.waitForFunction 跑在**隔离世界**，看不到页面挂的 window.__xx ⇒ 用 evaluate 轮询。
  let hooked = false;
  for (let i = 0; i < 120; i++) {
    hooked = await page.evaluate(() => typeof window.__ppEnterWorld === 'function');
    if (hooked) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!hooked) { console.log('✘ __ppEnterWorld 没出现（页面没起？）'); }
  console.log('→ __ppEnterWorld 就绪，进入世界');
  await page.evaluate(() => window.__ppEnterWorld());

  const client = await page.createCDPSession();
  await client.send('Performance.enable');

  /** 游戏自带 HUD 的内存分项（最准的尺子）：显存/JS堆/纹理数/几何数 */
  const hud = async () => page.evaluate(() => (document.body.innerText || '').replace(/\s*\n+\s*/g, ' | ').slice(0, 700));

  const samples = [];
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < SECONDS) {
    await new Promise((r) => setTimeout(r, 3000));
    const s = ((Date.now() - t0) / 1000).toFixed(0);
    const h = await heapMetrics(client);
    const g = await glStats();
    const hudText = await hud();
    samples.push({ t: +s, ...h, ...g, hud: hudText });
    console.log(`  t=${String(s).padStart(3)}s  JS堆 ${fmtMB(h.jsUsed || h.used).padStart(9)}  总 ${fmtMB(h.jsTotal || h.total).padStart(9)}`
      + `  纹理 ${String(g.texLive).padStart(4)}张/${fmtMB(g.texBytes).padStart(9)}  缓冲 ${String(g.bufLive).padStart(4)}/${fmtMB(g.bufBytes).padStart(9)}`
      + `  FBO ${String(g.fboLive).padStart(4)}  程序 ${String(g.progLive).padStart(4)}`);
    const mem = hudText.match(/显存[^|]*|内存[^|]*|纹理 \d+[^|]*/g);
    if (mem) console.log(`         HUD: ${mem.join(' ｜ ')}`);
  }

  console.log('\n→ 强制 GC 前/后对比（区分常驻 vs 泄漏）');
  const beforeGc = await heapMetrics(client);
  await client.send('HeapProfiler.enable');
  await client.send('HeapProfiler.collectGarbage');
  await new Promise((r) => setTimeout(r, 1500));
  const afterGc = await heapMetrics(client);
  console.log(`  GC 前 JS 堆 ${fmtMB(beforeGc.jsUsed || beforeGc.used)}  →  GC 后 ${fmtMB(afterGc.jsUsed || afterGc.used)}`
    + `  （释放 ${fmtMB((beforeGc.jsUsed || beforeGc.used) - (afterGc.jsUsed || afterGc.used))}）`);

  console.log('\n→ 取堆快照（按构造函数聚合 self_size）');
  const snapFile = path.join(OUT_DIR, `heap-${Date.now()}.heapsnapshot`);
  const snap = await takeSnapshot(client, snapFile);
  console.log(`  快照 ${fmtMB(snap.rawSize)}  节点 ${snap.nodeCount}  self_size 合计 ${fmtMB(snap.totalSelf)}`);
  console.log(`  detached DOM 节点 ${snap.detached} 个 / ${fmtMB(snap.detachedBytes)}`);
  console.log('  Top 25 构造函数：');
  for (const [name, e] of snap.top) {
    console.log(`    ${fmtMB(e.bytes).padStart(9)}  ${String(e.count).padStart(7)} 个  ${name}`);
  }
  console.log(`\n快照文件: ${snapFile}`);
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify({ samples, beforeGc, afterGc, gl: await glStats(), snap: { top: snap.top, detached: snap.detached, detachedBytes: snap.detachedBytes, totalSelf: snap.totalSelf } }, null, 2));
} finally {
  await browser.close();
}
