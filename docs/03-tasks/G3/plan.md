# G3 plan (FS): Effects on /gpu (ambient occlusion and night bloom)

Scope: CD-13, G-plan section 7, TL G1 note N4 and the G2 review's remark 8. /gpu only; the standard page gains
neither markup nor behaviour.

## 1. Design: where AO and bloom sit (TL N4)
Today ACES and fog are applied per material, in the `outputNode` (G1). Two ways to make AO darken the lit colour
before them:
- (a) Move ACES and fog into a post chain while Effects is on, with masks for the unlit materials (sky, UI, blobs,
  the additive glow). Rejected:
  - blending would then happen before ACES, so the blobs and the glow pools would no longer match r128;
  - each unlit material needs its own mask;
  - Effects off and on would run two different colour paths.
- (b) **Chosen: keep the per-material output nodes and feed AO into the lighting.** Every lit (Lambert) material gets
  `material.aoNode = AO(screenUV)`. In r180's Phong/Lambert lighting model, `aoNode` multiplies the indirect diffuse,
  which is the hemisphere light, before the output node runs. So AO darkens the ambient part of the lit colour before
  ACES and fog, and unlit materials never sample it. They keep their exact colours: no mask needed.

The Effects-on frame (gfx-webgpu.js `render`):
1. **Depth pre-pass:** the scene into a depth-only render target, with `scene.overrideMaterial` and
   `renderer.transparent = false`.
2. **GTAO** (vendored GTAONode), at half resolution:
   - It reads that depth, and reconstructs normals from it (normalNode null): no normal attachment.
   - It renders as an `updateBefore` of the lit materials, once per node frame. This is the same nesting r180 uses
     for shadow maps.
3. **Scene pass** (`pass()` with 4x MSAA like the canvas) and an MRT `{ output, emissive }`. Per-material
   `mrtNode` sets what feeds bloom:
   - lamp shades and glazing: their emissive;
   - the glow pools: their output;
   - everything else: 0.

   So the interior "lift" and the sunlit walls never bloom, and at noon emissive is 0, so nothing blooms.
4. **Bloom** (vendored BloomNode) on the emissive attachment, added to the output. A `PostProcessing` quad then
   converts linear to sRGB on the canvas, as the renderer's own output pass does when Effects is off.

Effects off is exactly G2: no `aoNode`, no `mrtNode`, the plain `renderer.render`. Same shaders and same images.

## 2. Add-ons
- GTAONode.js and BloomNode.js from the three 0.180.0 npm package are vendored as `src/gpu/three/addon-gtao.js` and
  `addon-bloom.js`:
  - the module body is wrapped in a lazy factory (`PC.gfxAddons.gtao()` / `.bloom()`, run after the bootstrap);
  - imports become `THREE` / `THREE.TSL` destructuring, the exports become the factory's result;
  - everything else is unchanged;
  - the MIT notice sits in a trailing comment that the comment strip keeps.
- They are gpu-only `targetFiles` after the adapter. There is no new URL: the one-URL lint and the build check stand
  as they are.

## 3. Switch and state
- The View tab gets an "Effects" switch in gpu-only markup (`<!--@IF gpu-->`).
- Session state lives in scene.js: `S.effects` is null until the user sets it, and null means the tier default
  (`tiers.ultra.effects: true`; full has none, so off). It is not stored in the draft.
- `PC.gfx.effects` (gpu true, r128 absent) gates the whole feature.
- `PC.view3d.setEffects(on)` rebuilds through the same quiet path as `VIEW.retier`, generalised to `rebuild()`. That
  path cancels the requested frame, and the `S.pending` guard in `frame()` keeps frames out while it compiles.
- `setOnEffects(fn)` tells the ui when the probe turns Effects off.
- The warm-up and the capture use the same `render` path, so a capture includes the effects.
- With Effects on, the view is still rAF-silent at rest: post-processing runs only inside a requested frame.

## 4. Probe
- On ultra with Effects on, a slow probe result first turns Effects off: once, quietly, at rest, with the switch
  updated.
- The probe then starts again (30 new chained frames). Only if those are still slow does the existing downgrade to
  full follow.

## 5. Tests and measurements
- QA_GPU tests/gpu/effects.mjs, with the total QA_GPU run kept at about 180 s or less. It checks:
  - Effects off gives the G2 images (the parity and ultra files unchanged);
  - AO darkens a corner / under-eave region measurably;
  - sky and needle stay within 3;
  - bloom raises luminance around lit glazing at night but not at noon;
  - toggling gives no stale frame (no draw while compiling, one frame after it);
  - 0 idle rAF with Effects on;
  - auto-off happens before the tier downgrade under forced slow chained frames.
- Cost:
  - SwiftShader frame time with Effects on vs off, at ultra and full;
  - the memory of the extra render targets at 2880x1800, computed from their formats.
