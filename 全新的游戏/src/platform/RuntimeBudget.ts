/** Mobile runtime budgets are chosen once, matching TouchBinding's explicit touch override.
 * Keep this module DOM/CSS-free: shared service code can be imported by workers.
 */
export const MOBILE_RUNTIME = typeof window !== 'undefined' && (() => {
  const override = new URLSearchParams(window.location.search).get('touch');
  // Mobile browsers can request a desktop UA or report a fine primary pointer.
  // Recognize touch-capable devices with any coarse pointer as well as mobile UAs.
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile|MQQBrowser|QQBrowser|\bTBS\b/i.test(navigator.userAgent);
  const touch = navigator.maxTouchPoints > 0;
  const coarse = window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(any-pointer: coarse)').matches;
  return override === '1' || (override !== '0' && (mobileUA && touch || touch && coarse));
})();

/** Mobile GPU compatibility (all browsers): upload the authoritative local Float32 vertices
 * instead of relying on normalized U16 attributes and programmable instance
 * matrix profiles. Explicit query overrides allow an A/B diagnostic. */
export const TERRAIN_RAW_POSITIONS = typeof window !== 'undefined' && (()=>{
  const override=new URLSearchParams(window.location.search).get('terrainCompat');
  return override==='1'||(override!=='0'&&MOBILE_RUNTIME);
})();

/** CPU-only mobile budget. Keep collision fidelity and near-player gameplay. */
export const MOBILE_CPU_BUDGET = {
  nearDistance:45,
  distantThinkHz:3,
  distantMoveHz:12,
  distantWaterSampleSec:0.16,
  distantClampSec:0.25,
  physicsCatchupSteps:3,
  backgroundPrefetchMs:750,
  backgroundChunkMs:3.0,
} as const;
