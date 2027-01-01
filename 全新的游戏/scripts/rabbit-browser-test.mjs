// 兼容旧入口：兔头已从白底打靶升级为战场子空间。
// 默认跑兔头战场子空间验收；--world 追加真实 WorldMode 联调。
if(process.argv.includes('--world')) await import('./rabbit-world-space-test.mjs');
else await import('./rabbit-space-test.mjs');
