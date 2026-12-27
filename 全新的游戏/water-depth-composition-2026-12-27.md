# World water depth composition

## Contract

WorldMode delegates its outdoor scene color render to RenderManager.renderWorld. Neither individual VFX nor editor/offscreen renderers determine water occlusion. WaterDepthCompositor automatically adapts world materials that are transparent, depthTest=true, depthWrite=false. It uses the existing water vertex program and uniforms without duplicating wave or ripple logic. Transparent materials keep their original blend modes and never write depth merely to fix water. Explicit depth-independent overlays and authored internal layer order remain supported.

## Frame schedule

When visible water and transparent materials coexist:

1. Render visible water geometry to one shared screen-sized depth texture (nearest visible water surface, depth-only, no water lighting or color shading).
2. Render the real world normally, except hide water and explicit foreground overlays. Transparent fragments behind water are retained; all others are discarded by the shared shader adapter. Opaque and depth-writing cutouts retain the original scene depth.
3. Preserve the framebuffer color/depth. Draw water with normal blending, then transparent pixels in front of water or on dry pixels. The central comparator gives the water phase precedence; remaining materials retain authored ordering. Restore scene, renderer and material state.

No screen-visible water: normal single-pass renderer, no depth prepass or re-render. One reusable depth target (R8 + unsigned-int depth, approximately 5 bytes per pixel), one shader variant per existing program. No CPU readback. The two color phases redraw translucent instances only; opaque geometry is drawn once. Other intersecting translucent surfaces still use native sorting; the nearest-water approach does not implement arbitrary multi-layer water depth peeling.

## Verification

water-depth-check.html exercises production water shader, automatically adapted built-in and custom materials, two instances in one batch on opposing sides of the water, a quad crossing the surface, normal opaque occlusion, pooled flame templates, program stability and dry-scene fast path.
