# G3 implementation review (TL): Effects on /gpu (GTAO + night bloom)

Reviewed: 357df54 on top of cda6dca (`git diff cda6dca..357df54`), with G3 plan.md and outcome.md (deviations 1-8), CD-13, G-plan 7, TL G1 N4
and G2 remark 8, and the r180 source (w.js: PhongLightingModel, PostProcessing, `_getFrameBufferTarget`).

Runs here on 357df54:
- `node build.mjs` rebuilds the committed dist pages byte for byte.
- `node tests/run-all.mjs --unit --three` is green, 29.1 s.
- `QA_GPU=1 node tests/run-all.mjs --gpu` is green: effects 32/32, flows 67/67, parity 47/47, ultra 68/68, 148.8 s.
- I did not repeat the full default run (FS: 356.1 s green). The standard-page diff is inert:
  - `PC.gfx.render` on r128 is `r.render`;
  - `fx()` is always false without `PC.gfx.effects`;
  - there is no Effects markup on the standard page;
  - the constants change.
- I checked the vendored files against the npm tarball (three-0.180.0.tgz, sha1 b930cabf...,
  examples/jsm/tsl/display). The only differences are:
  - the two `import` lines, which became `THREE` / `THREE.TSL` destructuring with the same names;
  - the factory wrapper;
  - the two exports, now the factory result;
  - two comment URLs, rewritten as plain text.

## Rulings and findings

**(a) Memory: this needs a change (required change 1).**

The FS budget is right in substance:
- the scene pass is 76 B per device pixel (4x RGBA16F colour + 4x RGBA8 emissive + resolve + 4x float depth);
- that is about 394 MB at 2880x1800, and about 480 MB with the pre-pass, GTAO and bloom.

One correction: it does not duplicate the canvas buffer while Effects stays on.
- `PostProcessing.render` sets `NoToneMapping` and the working colour space for its quad.
- So `_getFrameBufferTarget()` returns null (w.js 54897), and the renderer's own half-float MSAA target is never
  created on an Effects-on session.
- It does stay allocated after an off-to-on toggle, because the Effects-off frames created it.

Either way, about 0.4-0.5 GB extra is not acceptable for a tier that is on by default, on exactly the hardware ultra
targets: high-DPI laptops with integrated graphics and shared memory.
- At that size a GPU allocation failure becomes a device loss, and G1 caps device losses at 3 per session.
- The aliasing cost of dropping MSAA is smallest exactly where the memory cost is largest: at pixel ratio 2, an
  aliased edge is half a CSS pixel.

So the ruling:
- 4x MSAA on the scene pass only while the session's largest drawing buffer is at most `fx.msaaMaxPx` (2.1 Mpx,
  about 1920x1080 device px).
- Above that, `samples: 0`.
- Worst case then: about 2.1 Mpx x 92 B ≈ 195 MB with MSAA, or 5.2 Mpx x (16 + 16) B ≈ 170 MB without. That is in
  the same range as the canvas buffer Effects off already uses.
- Not "ultra only": Effects are user-switchable on full too, and the rule is about pixels, not tier.
- No FXAA now (non-blocking N2).

**(b) AO via `aoNode` on Lambert: correct, and the intended look.**
- r180 Lambert uses PhongLightingModel. Its `indirect` multiplies `reflectedLight.indirectDiffuse` by the context's
  `ambientOcclusion` (w.js 21926-21930), and `aoNode` multiplies into that (w.js 17668).
- The hemisphere light is indirect irradiance in r180. So AO darkens only the ambient (hemisphere) part. Sun direct,
  emissive, and the interior lift via emissive are untouched. That is what "ambient occlusion" should do.
- It is strongest in shade and in corners, weak on sunlit faces, and nearly nothing at night. Measured: noon foot of
  the walls 4.1 darker, lawn 0.3-0.6.
- Unlit materials stay exact:
  - Basic materials never get `aoNode`;
  - the MRT `output` is the material's own final output (after the G1 outputNode);
  - the final quad does only linear to sRGB, with no second tone mapping.
- Measured: sky and needle 0.0 at noon, and the needle 0.0 at night. The night sky is +2.0, which is bloom spill,
  within the bar of 3.
- With Effects off, the shaders and images are G2's: parity and ultra run unchanged, with ultra pinned to off.

**(c) Bloom strength: recommend 0.6, not blocking.**
- At 0.8 the ring around lit windows rises 12.6 and the whole night sky 2.0. With every window and glow pool
  blooming (threshold 0.02), that reads as haze across the frame rather than a glow on the lights.
- 0.6 should give about 9.5 in the ring, still above BLOOM_MIN 6, and less spill.
- The Designer should confirm on a real screen at night. This is a look call, and the code needs no change for it.

**(d) Vendored add-ons: clean.**
- The bodies are verbatim (see above). They are lazy factories and touch THREE only inside functions.
- They are gpu-only `targetFiles`.
- The CD-10 checks are intact. `dist/gpu/index.html` has exactly one URL, the cdnjs 0.180.0 bootstrap; the build
  and lint one-URL checks are unchanged; the standard page carries neither file.
- The licence line ("three.js, MIT License, (c) 2010-2025 three.js authors"), placed in a trailing comment that the
  strip keeps, is present twice in the gpu dist.
- The edit to the gpu-build unit test (deviation 4) keeps the original intent: gpu-only three files, in a fixed
  slot, everything else shared. Accepted.

**(e) Safety: OK.**
- The rebuild goes through `quietRebuild()`, G2's retier path factored out: cancelFrame, the selection kept, and
  frames blocked by the G2 `S.pending` guard. effects.mjs (s) counts no stale app frame and no Building card, and
  shows the Effects targets freed when off.
- `setEffects` during `S.building` lets the pending `go()` build pick the state up. During a quiet compile it
  starts a newer build, and `S.seq` makes the old one a no-op.
- After a device loss, `FX.r !== r` makes `fxMake` dispose the old set and build a new one.
- At rest the view is rAF-silent with Effects on: (i) measured 0.
- Probe order:
  - with Effects on, the first slow result sets `down = 'fx'`;
  - at rest that turns Effects off (`P.fxTried`), and the switch follows via `onEffects`;
  - a fresh 30-frame probe follows, and only a second slow result gives G2's downgrade.
  Covered by both the unit test and QA (d).
- Deviation 1: compiling with the scene pass's render target and MRT set around `compileAsync` is right. r180 keys
  node-builder state per render context.
- Deviation 2: AO in its own quad before the scene pass is accepted.
- Deviation 8: no `colorWrite: false` on the pre-pass, accepted.

**Cost.** SwiftShader x1.4-2.7 per frame with Effects on. The real-device check carries over from G2 N3. The probe's
Effects-off step is the safety valve.

## Required changes

1. **Bound the Effects scene-pass memory by a pixel budget**
   (`src/gpu/three/gfx-webgpu.js:112`, `fxMake`; constant in `src/js/core/const.js:117`).
   - Add `fx.msaaMaxPx: 2100000`.
   - In `fxMake`, compute the session's largest drawing buffer:
     `screen.width * screen.height * Math.pow(Math.min(devicePixelRatio || 1, S.tier.maxDpr), 2)`. Pass the tier cap
     through `opt`, or read `PC.C.VIEW3D.tiers[gfx.tier].maxDpr`.
   - Use `samples: px <= C.msaaMaxPx ? 4 : 0` for the `pass()`. Decide once per `fxMake`; the pixel-ratio drop only
     lowers the buffer size, so the decision stays valid.
   - Expose the choice on `fxDebug()`, e.g. `FX.samples`.
   - Add a QA_GPU check in effects.mjs: an init script that fakes `screen` at 1440x900 with dpr 2 gives
     `samples === 0` and a ready, drawn view; the default 1280x800 dpr 1 page keeps 4.
   - Update the outcome.md memory table with both cases.

## Non-blocking notes

- N1. After an off-to-on toggle, the renderer's own half-float MSAA frame-buffer target from the Effects-off frames
  stays allocated, about 290 MB at 2880x1800, although no Effects-on frame uses it. Freeing it on toggle would need
  the private `r._frameBufferTarget` (dispose, then null; r180 recreates it when needed). Worth it only if the
  real-device measurement shows pressure.
  - Also with Effects on, the canvas render pass still has 4x MSAA colour and depth for one fullscreen quad. Measure
    it in the same real-device pass, then decide.
- N2. If the Designer finds aliasing above the budget unacceptable on a real hi-DPI screen, three r180 ships
  `tsl/display/FXAANode.js`. It is vendored the same way, with no new URL. Not now.
- N3. Bloom strength: 0.6 is recommended over 0.8; see (c). It is the Designer's call.
- N4. `src/js/three/gfx-r128.js:50-51`: `frame`'s comment was moved to the end of the new `render` line (two
  comments on one line). Put it back on `frame`.
- N5. The vendor scan's 0.180 banner pattern ("Copyright 2010-2025 Three.js Authors") does not match the add-ons'
  own licence line. That is intended, and the 700 kB size tripwire still guards against an inlined build. If the
  banner check is ever tightened, keep it keyed to the minified build's `@license` banner, so the add-ons' notice
  does not trip it.

VERDICT: CHANGES REQUESTED

## Round 2 (2026-11-28, TL): re-review of f9a64e2..023ea4f

Runs here on 023ea4f:
- `node build.mjs` rebuilds the committed dist pages byte for byte.
- `node tests/run-all.mjs --unit --three` is green, 31.3 s.
- `QA_GPU=1 node tests/run-all.mjs --gpu` is green, 219 checks, 167.9 s: effects 37/37, flows 67/67, parity 47/47,
  ultra 68/68.
- I did not repeat the full default run (FS: 357.9 s green). The standard-page change is a comment move, a constant
  and one extra field in the `materials` options, and r128 ignores that field.

**Required change 1: done.**
- `fxSamples(maxDpr)` computes screen × min(dpr, tier cap)² against `fx.msaaMaxPx` (2 100 000). The choice is made
  in `fxMake` and stored on `FX.samples`.
- `fxMake` also rebuilds the set if the choice changes, which is harmless.
- The tier cap now reaches `fxMake` from scene.js through `opt.maxDpr`.
- effects.mjs (m) covers both sides:
  - the default 1280×800 at dpr 1 keeps 4x;
  - a 1440×900 screen at dpr 2 (5.2 Mpx) gets `samples: 0` with Effects on, and still draws a real view (lit share
    and contrast checked) with no errors.
- The outcome.md memory table now has both cases.

The other changes:
- Bloom strength is 0.6 (the orchestrator's call, my recommendation). The ring measures 9.7, still above BLOOM_MIN
  6.
- The N4 comment is fixed.

N1 (the leftover frame buffer after a toggle, and the canvas pass MSAA), N2 (FXAA if needed) and N5 stand as
non-blocking notes, to be decided after the real-device check (docs/04-feature-reviews/G.md, TL section).

No new required changes.

VERDICT: APPROVED
