# G2 implementation review (TL): ultra tier on /gpu

Reviewed: 5f1216a on top of 429ee51 (`git diff 429ee51..5f1216a`). Inputs: G-plan section 6, docs/03-tasks/G2/plan.md
and outcome.md (deviations 1-3), the G1 review notes (N3, N5), and the r180 source (w.js: ShadowNode, the animation
loop).

Runs here on 5f1216a:
- `node build.mjs`: the committed dist pages are rebuilt byte for byte.
- `node tests/run-all.mjs --unit --three`: green, 30.1 s.
- `QA_GPU=1 node tests/run-all.mjs --gpu`: flows 67/67, parity 47/47, ultra 68/68, 106.5 s.
- I did not repeat the full default run. The FS ran it green at 343.6 s, and the standard-page diff below gives no
  reason to.

## Findings by focus area

**1. Standard page.**
- `pickTier` with the per-tier fields gives the old full and lite values in every case:
  - full: 2048 only for a fine pointer with maxTex >= 4096, otherwise `min(2048, 1024)`;
  - lite: 1024 either way;
  - bias from VIEW3D, aniso 4.
  The new tier.test checks these against the old cases.
- `three.texture` still caps anisotropy at 4 when the tier gives none.
- `frame()` now passes `{ ts, chained, tier, view }` to the r128 `frame`, which ignores it. `S.chain` and `S.prCap`
  are inert there: `prCap` stays null because standard tiers have no `moving` record, and `VIEW` is never called.
- `info()` gains three fields.
- Behaviour is unchanged. Deviation 1 (the plumbing in shared scene.js) is accepted.

**2a. Probe, pixel-ratio timer and downgrade: safety.** These are fine.
- No idle rAF:
  - the rest timer is a `setTimeout`;
  - the frame drawn at rest is not timed, because the gap is at least 300 ms and it is not chained;
  - while busy or closed, `rest()` re-arms nothing;
  - (d) checks 0 idle rAF after the flight and after the downgrade.
- `retier` runs from the timer and never inside a frame. It cancels the requested frame first, and the rebuild's
  `S.pending` blocks `request()` until the reapply.
- The downgrade waits for rest and checks `busy()` (animation, build, compile, loss, closed). It happens once per
  page session: `P.down` is cleared and `gfx.tier = 'full'`, which also covers a later loss or re-make.
- Changing `shadow.mapSize` on a live light is safe in r180: `ShadowNode.updateShadow` calls `shadowMap.setSize`
  from `mapSize` on every update (w.js 41453).
- The selection and pose are kept, and the ui never sees a null selection.

**2b. Probe: correctness. This is a bug.**
- The probe times rAF timestamp deltas of every frame that comes within `gapMs` (250 ms) of the previous one, and
  calls such a frame "moving".
- An unchained frame is paced by input, not by rendering:
  - each wheel notch and each key auto-repeat (about 30 Hz) calls `apply()` → `invalidate()` and draws one frame
    (camera.js:61-67, `key`);
  - a slow mouse drag gives pointermoves 30-100 ms apart.
- On a fast GPU those deltas are 33-120 ms: over `moving.slowMs` (20) and `probe.slowMs` (24), and under `gapMs`.
- Reproduced with the adapter in a vm, using the same harness as tests/three/tier.test.mjs
  (`/tmp/claude-0/-home-user/5e3a6029-f0bd-5942-befd-6ead8e337094/scratchpad/probe-gap.mjs`). 40 unchained frames at
  33/50/80/120 ms gaps, each rendering in well under a vsync, give `[['dpr', 1.5, false], ['retier', 'full']]`
  (probe median 65 ms).
- So a high-end laptop loses ultra for the session after about 30 wheel notches or key-repeat frames, and drops to
  pixel ratio 1.5 after 10. That defeats the tier the feature exists for.
- The tests miss it because every timed frame in tier.test and ultra (d) is chained (a flight) or uses gaps of 1000 ms
  or more. → Required change 1.

**2c. Frame during compile (r180 "setPipeline ... not a GPURenderPipeline").**
- `retier` avoids it by `cancelFrame()`.
- I checked the other paths that start a build while a frame could already be requested:
  - `go()`: its build runs in a `setTimeout` after its rAF, so an earlier frame runs first, on the old build;
  - `LOSS.restored`: `LOSS.lost` cancels the frame, and `S.lost` blocks `request()` until the restore, which then
    builds before it invalidates.
- So the hazard is not live in the restore path today. N3 remains what it was: a cosmetic gap with no Building card
  while the restored build compiles.
- But each path is safe only by ordering. `frame()` itself (scene.js:79-83) has no `S.pending` guard, and G3 adds
  another rebuild path (the Effects switch).
- A one-line guard closes the whole class. It changes nothing on the standard page, where `S.pending` is always 0
  when a frame runs. → Required change 2 (cheap).

**3. Gate across browsers.**
- `pick()` reads `adapter.info.isFallbackAdapter` and the older `adapter.isFallbackAdapter`. If neither is present
  (some Firefox and Safari builds), it picks ultra and leaves the decision to the probe. That is the right default,
  but only once required change 1 makes the probe trustworthy.
- A coarse pointer, or no fine pointer, gives full.
- The tier is decided once, at the first `make()`. OK.

**4. Bias.**
- -0.0005 / 0.01 (half full's normal bias, the same offset in texels at 4096) is chosen by measurement, with both
  planted failures caught: bias 0 shows acne in (i), and the leak setting fails (s) and (i).
- ULTRA_TOL 8 for lit regions is justified, and still catches the planted mistakes. OK.

**5. Colour buffer.** Half float is kept because 8-bit bands the night sky: 18 vs 130 levels, as measured. Agreed.
The capture now uses the renderer's own buffer type. OK.

**6. N5 warm-up.**
- The two renders are separated by `gfx.frame(R)`, so the second gets a new `frameId` and its own shadow update.
  Without that, ShadowNode's one-shadow-per-frameId rule would skip it.
- The precompile meshes are hidden again before the second render, and only the second is presented.
- With the Roof off, the pipeline count does not change.
- G1 N5 is closed.

**7. Tests.**
- tier.test.mjs covers the old tier values, the pixel-ratio drop and its return, a downgrade held back while busy and
  never repeated, and full ignoring the probe.
- ultra.mjs covers the gate, mesh parity (only the canopies differ), the image check, shade/lit ground, N5, and the
  probe end to end with 0 idle rAF.
- The gap is the input-paced case above.

**8. G3 cost.**
- `VIEW.retier` (a quiet rebuild that keeps the pose, selection, level and Roof) is the right shape for the Effects
  switch, so reuse it rather than writing a second path. The `frame()` guard of required change 2 protects that path.
- The per-material output nodes are unchanged. GTAO "before ACES inside the output node" needs an AO texture from an
  earlier depth/normal pass that the lit materials sample with `screenUV`. Plan that extra scene pass, and its cost
  at ultra, in G3; a post-chain GTAO would land on tone-mapped colours.
- Half float is kept. Glow and glazing are ACES-mapped to at most 1, so night bloom works on LDR output with a
  threshold. If G3 wants HDR glow, exempt those materials from ACES in `materials()` and tone-map after bloom; the
  output-node structure allows that.
- The vendored add-ons under `src/gpu/` fit `targetFiles` and the one-URL lint unchanged.
- Nothing in G2 makes G3 costly.

## Required changes

1. **The frame probe must time render cost, not input cadence** (`src/gpu/three/gfx-webgpu.js:65-87`, `probe`).
   - An unchained frame's rAF delta includes the wait for the next input, so it must not count as frame time.
   - Either fix is acceptable:
     - (a) Time only chained frames (`f.chained`: flights, tours, the tour lead-in), for both the pixel-ratio rule and
       the downgrade. This is the simplest. Orbiting by hand then never lowers the pixel ratio; say so in outcome.md as
       a change to G-plan 6's "while orbiting".
     - (b) Also time interactive frames, but by GPU completion. Take `t0 = performance.now()` just before
       `renderer.render`, then `device.queue.onSubmittedWorkDone()` and sample `now - t0`, so input gaps never
       enter. This means a post-render hook from scene.js `render()`, or wrapping the render in `gfx.frame`.
       Re-measure the thresholds on SwiftShader with it.
   - Add a unit case to tests/three/tier.test.mjs: 40 unchained frames at 33-120 ms gaps with a fast render give no
     pixel-ratio drop and no downgrade (the probe-gap script above, as a test). Keep the existing slow-chained cases
     green.
2. **Guard `frame()` against a running compile** (`src/js/three/scene.js:83`).
   - Change the early return to `if (!S.active || S.lost || S.pending || !visible()) return;`. Keep `S.dirty` as it
     is: the reapply's `invalidate()` draws afterwards.
   - This makes "no frame during compileAsync" an invariant of `frame()`, rather than depending on each rebuild path
     cancelling or ordering correctly.
   - Keep `retier`'s `cancelFrame()`, which still drops the old build's chained state.
   - On r128 `S.pending` is always 0 when a frame runs, so the standard page is unaffected.
   - Add one QA_GPU or vm check: a frame requested just before a rebuild draws nothing while `compiling` is true.

## Non-blocking notes

- N1. The ultra gate could ask `requestAdapter({ powerPreference: 'high-performance' })` on fine-pointer devices, so
  dual-GPU laptops get the discrete GPU for ultra. Measure this on a real device first. It has no effect in this
  container.
- N2 (carried from G1 N3). After a real device loss, the restored build compiles with no Building card over a canvas
  the new device has just reconfigured, so it is likely blank for 0.1-0.3 s. The fix is cheap if wanted: call
  `onState('building')` from `LOSS.lost` while active, and pass the restore build a continuation that calls
  `onState('ready')`. It is cosmetic, so it is not required.
- N3. The 60 fps-at-1440p target and the thresholds (24 ms / 20 ms) are still unmeasured on real hardware, as
  outcome.md says. After required change 1, check them on one real laptop before G3 adds effects cost.
- N4. `stats.warmMs` and `stats.pipelinesWarm2` are useful. Keep the measurement knobs in ultra.mjs (`GPU_BIAS`,
  `GPU_CBUF`, `GPU_ACNE`) out of the default QA_GPU gate, as they are now.

VERDICT: CHANGES REQUESTED

## Round 2 (2026-11-28, TL): re-review of 6da4992..98ef7c4

Runs here on 98ef7c4:
- `node build.mjs` rebuilds the committed dist pages byte for byte.
- `node tests/run-all.mjs --unit --three` is green, 29.0 s.
- `QA_GPU=1 node tests/run-all.mjs --gpu` is green: flows 67/67, parity 47/47, ultra 68/68, 112.0 s.
- I did not repeat the full default run. The FS reports it green at 356.6 s, under the 420 s gate. The one
  standard-page line that changed is inert there; see 2 below.
- I re-ran my round-1 probe-gap reproduction: 40 unchained frames at 33-120 ms gaps now time nothing, arm no rest
  timer and log nothing.

1. **Required change 1: done.**
   - `probe()` treats a frame as moving only when `f.chained` is set, so only flights, the tour and its lead-in are
     timed. `gapMs` is removed from the record and from the test fixture.
   - The header and the const.js comment say that orbiting by hand never lowers the pixel ratio or downgrades. That is
     the accepted change to G-plan 6's "while orbiting". It should go to the CTO/PM in the G feature review.
   - The new unit case (33-120 ms unchained gaps: no pixel-ratio drop, no downgrade, nothing timed, no rest timer)
     closes the test gap.
   - The existing slow-chained cases and ultra (d) are unchanged and green.
2. **Required change 2: done.**
   - `frame()` now returns early on `S.pending` and keeps `S.dirty`, so the precompile's reapply `invalidate()` draws
     afterwards.
   - The new mock test is the right one. It makes the precompile asynchronous, requests a frame, then starts a rebuild
     through the restore path, which does not call `cancelFrame`. It asserts no render while compiling, then exactly
     one render after.
   - On r128 `S.pending` is always 0 when a frame runs, so the standard page is unchanged.

Non-blocking notes N1-N4 from round 1 stand. N3, the real-device frame-time check, is now about flights and tours
only.

No new required changes.

VERDICT: APPROVED
