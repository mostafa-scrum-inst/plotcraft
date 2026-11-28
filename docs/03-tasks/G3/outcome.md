# G3 outcome (FS): Effects on /gpu

The plan is plan.md. What was built, what was measured, and where the build departs from the plan.

## Built
- **Design (b), as planned.** The per-material output nodes (ACES + fog, G1) are unchanged. With Effects on:
  - every Lambert material gets `aoNode = GTAO(screenUV).r`. r180's lighting model multiplies the indirect diffuse
    (the hemisphere light) by it, so AO darkens the lit colour before ACES and fog;
  - unlit materials (sky, needle/UI, blobs, glow) never sample AO;
  - with Effects off there is no `aoNode`, no `mrtNode` and the plain `renderer.render`. These are G2's shaders, and the
    G2 images are unchanged (parity.mjs and ultra.mjs pass with no expectation edits).
- **Effects frame** (`gfx-webgpu.js` `fxDraw`):
  1. a depth pre-pass (one MeshBasicNodeMaterial override, opaque only);
  2. GTAO at 0.5 resolution with normals rebuilt from depth;
  3. the scene pass with 4x MSAA and an MRT `{output, emissive}`. The `mrtNode` feeds bloom from lamp shades and
     glazing (their emissive) and from the glow pools (their output), and 0 everywhere else;
  4. bloom (strength 0.8, radius 0.4, threshold 0.02; 0.6 from round 2);
  5. a PostProcessing quad, sRGB to the canvas or linear into the capture target.

  Parameters are in `PC.C.VIEW3D.fx`.
- **Add-ons:** `src/gpu/three/addon-gtao.js` and `addon-bloom.js` are vendored from the three@0.180.0 npm tarball
  (tsl/display/GTAONode.js, BloomNode.js; neither imports anything other than three/webgpu and three/tsl).
  - They are lazy factories `PC.gfxAddons.gtao()/.bloom()`, reading their imports from THREE / THREE.TSL.
  - They are gpu-only targetFiles, placed right after the adapter. There is no new URL.
- **Switch:**
  - It is View tab "Effects", in `<!--@IF gpu-->` markup, so the standard page has no element.
  - It is session state in scene.js (`S.effects`, null = the tier default: ultra on, full off), not in the draft.
  - `setEffects` rebuilds through `quietRebuild()`, the G2 retier path factored out: cancelFrame, the same-house
    rebuild keeping the selection, the `S.pending` guard. There is no Building card and no app frame while compiling.
  - The warm-up, `render()` and the capture all go through `PC.gfx.render`, so captures include the effects.
  - The view stays rAF-silent at rest.
- **Probe:** with Effects on (and not tried yet), the first slow chained-frame result sets `down = 'fx'`. At rest:
  - Effects turn off quietly, `onEffects` unchecks the switch, `stats.fxOff++`, and the probe restarts;
  - a second slow result then gives G2's tier downgrade.
  - Unit case in tier.test.mjs; QA case in effects.mjs (d).

## Measurements (SwiftShader, headed Chrome on Xvfb, 640x480 viewport)
**GPU time per frame** (renderNow, then `queue.onSubmittedWorkDone`, mean of 8). SwiftShader numbers are noisy run to
run; on real GPUs the passes are cheap.

| tier | canvas | Effects off | Effects on | ratio |
|------|--------|-------------|------------|-------|
| full | 368x382 | 57–80 ms | 122–153 ms | x1.5–2.7 |
| ultra | 368x382 | 83–99 ms | 140–150 ms | x1.4–1.8 |

**Memory of the extra targets** (computed from their formats; updated in round 2, TL ruling a). The scene pass has
4x MSAA only while screen x min(dpr, tier maxDpr)^2 <= `fx.msaaMaxPx` (2.1 Mpx), else `samples: 0`:

| target | B/px, 4x MSAA | B/px, samples 0 |
|--------|---------------|-----------------|
| scene pass colour RGBA16F + emissive RGBA8: samples | 48 | – |
| scene pass colour + emissive: resolve / single sample | 12 | 12 |
| scene pass depth (float) | 16 (MSAA) | 4 |
| depth pre-pass: RGBA8 colour + float depth | 8 | 8 |
| GTAO target: RGBA8 at half resolution | 1 | 1 |
| bloom: bright target + 5 mips x (H + V), RGBA16F, from half resolution down | ≈ 7.3 | ≈ 7.3 |
| **total** | **≈ 92** | **≈ 32** |

| drawing buffer | MSAA | extra memory |
|----------------|------|--------------|
| 2880x1800 (5.18 Mpx), e.g. 1440x900 at dpr 2 | samples 0 | ≈ 168 MB (was ≈ 480 MB with 4x in round 1) |
| 1920x1080 (2.07 Mpx), the largest with 4x | 4x | ≈ 191 MB |

The TL notes that while Effects stay on, the renderer's own half-float MSAA canvas target is never created (the post
quad renders with NoToneMapping in the working colour space). So the scene pass does not duplicate it, except after
an off-to-on toggle.

**Effect sizes** (effects.mjs, ultra, same pose):
- AO, noon, at the walls' foot (wall/ground corner, 0.1–0.25 m up): darker by 4.1 (on ~107);
- open ground 1 m out: 0.6; lawn region: 0.3;
- sky and needle: 0.0 at noon; night sky 2.0 (bloom spill), needle 0.0;
- bloom in a 2–8 px ring around the lit windows: night +12.6, noon −2.3 (AO in the window reveals, no bloom).

Thresholds: AO ≥ 2.5, lawn ≤ 1, sky/needle ≤ 3, bloom ≥ 6 at night and ≤ 0.5 at noon.

## Tests
- `--unit --three`: green, 30.4 s. tier.test gains the G3 case: Effects off first, then the downgrade; fast after
  Effects off keeps ultra.
- QA_GPU: 4 files green, 158.2 s (under 180). effects.mjs 32/32 in 43 s; ultra.mjs 68/68.
- Full default suite: green, 356.1 s.

## Deviations
1. **compileAsync with the MRT.** r180 caches a material's node-builder output per render context. A compileAsync for
   the canvas (no MRT) left the materials without the emissive output, and the scene pass then drew nothing ("Color
   target has no corresponding fragment stage output").
   - Fix: when Effects is on, the precompile sets the scene pass's render target and MRT around compileAsync.
2. **GTAO runs in its own PostProcessing quad (`aoPost`, 1x1 target) before the scene pass,** not as an `updateBefore`
   nested in the lit materials as plan.md said. Same result, a simpler order, and easier to debug.
3. **Normals are reconstructed from depth** (no normal attachment), as planned. This is noted because it gives the
   faint grazing-angle speckle on the far lawn (≤ 1 level).
4. **tests/unit/gpu-build.test.mjs (G1):** "everything else shared" now allows exactly the two add-ons right after the
   adapter. The assertion was edited in spirit: still only gpu-only three files, in a fixed place.
5. **tests/gpu/ultra.mjs (G2)** pins Effects off (`noFx`, and `knobs.effects = false`) so its G2 image checks
   compare the same images as before. No thresholds changed. tests/helpers/gpu.mjs now exports `fakeAdapter` and
   `slowFrames` (moved from ultra.mjs).
6. **The standard page's dist changed only inertly:**
   - `PC.gfx.render` (r128: `r.render`);
   - `setEffects` / `quietRebuild` (fx() is always false without `PC.gfx.effects`);
   - `tiers.ultra.effects` and `VIEW3D.fx` constants.

   No markup, and its tests are unchanged.
7. **Vendored files:** their two comment URLs are now plain text (the lint forbids URLs). The MIT notice sits in a
   trailing comment on the IIFE line, which the build's whole-line comment strip keeps. The dist licence-banner check
   is unchanged.
8. The depth pre-pass material has no `colorWrite: false`, which made an invalid pipeline in r180 WebGPU.

## Round 2 (TL impl review, changes requested)
1. **MSAA by screen size (required).**
   - `PC.C.VIEW3D.fx.msaaMaxPx = 2100000`.
   - `fxMake` gives the scene pass 4x MSAA only while
     `screen.width * screen.height * min(devicePixelRatio, tier maxDpr)^2 <= msaaMaxPx`, and `samples: 0` otherwise.
   - This is decided once per fxMake (scene.js passes the tier's maxDpr) and exposed as `PC.gfx.fxDebug().samples`.
   - The memory table above is updated: a 2880x1800 buffer now costs ≈ 168 MB extra, and the worst case with 4x is
     ≈ 191 MB.
   - effects.mjs (m): a faked 1440x900 screen at dpr 2 gives samples 0 and a drawn view (over half the pixels lit, luminance
     sd > 10). The default test page (dpr 1) keeps 4x.
2. **Bloom strength 0.6** (orchestrator decision on the Designer call).
   - Ring around the lit windows at night: +9.7, was +12.6 at 0.8; the bar of 6 still clears.
   - Noon: −2.3, unchanged. The night sky's +2.0 spill rounds the same.
3. **N4:** the r128 `frame` comment is back on its own line in gfx-r128.js; `render` has its own comment.

Tests:
- `--unit --three`: green in 29.8 s.
- QA_GPU: green in 158.1 s. effects 37/37, flows 67/67, parity 47/47, ultra 68/68.
- Full default suite: green, 357.9 s (const.js and scene.js are shared, so it was run).
