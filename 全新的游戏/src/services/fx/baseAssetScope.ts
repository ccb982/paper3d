// ============================================================
// baseAssetScope.ts —— 基地资产 GPU 释放登记
// ============================================================
// 基地 UI 资产（抽卡/加工台/主按钮）在基地退出（出击）时只释放 GPU 纹理，
// 保留 CPU 数据与资产对象：回基地再次渲染时 three 会自动重新上传，
// 不需要清理各组件自己的 Promise 缓存。
// ★ 世界模式资产（敌人/主角/特效）不登记，避免战场重复上传。

import { vramRemove } from '../debug/VramMeter';

type GpuReleasable = { releaseGpuMemory(): void };

const baseAssets = new Set<GpuReleasable>();

/** 登记一个「只在基地使用」的资产（重复登记自动去重） */
export function registerBaseAsset(asset: GpuReleasable | null | undefined): void {
  if (asset) baseAssets.add(asset);
}

/** 离开基地（出击）时调用：释放所有已登记基地资产的 GPU 纹理 */
export function releaseBaseAssets(): void {
  for (const asset of baseAssets) {
    asset.releaseGpuMemory();
    // ★ 显存 HUD：基地资产已释放，不再计入战斗占用
    vramRemove('assets', asset);
  }
  // 释放后清空：基地 UI 每次进入都会重新加载并重新登记，避免旧资产常驻 JS 堆
  baseAssets.clear();
}
