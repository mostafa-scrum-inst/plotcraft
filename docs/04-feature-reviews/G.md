# G: the WebGPU /gpu page (parity, ultra tier, Effects): feature review

## TL notes for the PM / CTO review (2026-11-28)

**Scope.**
- G0: the spike.
- G1: the parity page.
- G2: the ultra tier.
- G3: Effects (GTAO + night bloom).

All are TL-approved in docs/03-tasks/G1-G3/impl-review.md. The last approved commit is 023ea4f.

**Gates on 023ea4f:**
- `node tests/run-all.mjs --unit --three` is green.
- `QA_GPU=1 node tests/run-all.mjs --gpu` passes 219 checks in about 160-170 s.
- The full default run is green at 357.9 s (FS), under the 420 s gate.

**What the client checks.** Every /gpu number so far comes from SwiftShader, a software adapter, in a headed Chrome
in this container. The checks below need real hardware. A desktop or laptop Chrome or Edge with a recent integrated
GPU is the reference case; a discrete GPU and a large hi-DPI screen are a bonus. Please report the device, the
browser version, the screen size and the pixel ratio with each answer.

1. **Inside the artifact (G0 item 2, still pending).**
   - Do `gpu/index.html` and its links work in the published artifact on desktop Chrome? That covers the module
     import from cdnjs, WebGPU inside the iframe, and the "High-end 3D (WebGPU)" and "Standard version" links.
   - Does the draft resume across the two pages?
   - If the host only serves `gpu.html`, the link targets change (G1 N6).
2. **The 60 fps target (G-plan 6, unmeasured).** On ultra with Effects on, fly to a room and run the tour at 1440p
   or the laptop's native resolution. Does it feel smooth? Either way, the debug numbers say what happened:
   `PC.gfx.stats.probeMs` is the median frame time of the first 30 animation frames, `downgrades` counts tier
   downgrades, and `fxOff` counts automatic Effects-off.
3. **Frame-probe thresholds.**
   - The current rules:
     - a 24 ms median over 30 animation frames turns Effects off first, then on a second slow result downgrades
       ultra to full, once per session;
     - a 20 ms median over 10 frames drops the pixel ratio to 1.5 while the animation runs.
   - On a capable device none of these should fire: `fxOff`, `downgrades` and `lowDpr` all 0.
   - On a weak but WebGPU-capable laptop they should fire, and the switch to the lower setting should be
     unnoticeable apart from the Effects switch turning off.
   - If either behaviour is wrong, the thresholds are data in `PC.C.VIEW3D.tiers.ultra` and easy to retune.
4. **Hand orbiting never lowers quality (a change to G-plan 6).**
   - Only animations (flights, the tour) are timed. Frames drawn for drag, wheel and keys are not: their timing
     depends on how fast the user moves, not on how fast the GPU draws. Timing them caused false downgrades on fast
     machines in G2 review.
   - So orbiting by hand never drops the pixel ratio and never downgrades.
   - The client should confirm that orbiting on ultra at full resolution is acceptable on their laptop. If not, the
     fix is to time real GPU completion, which is a small follow-up.
5. **Aliasing without MSAA on large screens.**
   - With Effects on, the scene is drawn with 4x MSAA only up to about 1080p in device pixels.
   - On larger buffers, such as a 1440×900 laptop at 2x (2880×1800) or a 4K monitor, MSAA is off to save memory:
     about 170-195 MB at most, instead of about 480 MB.
   - Look at the roof edges, the window frames and the fence in the daytime with Effects on, against Effects off
     (MSAA). Is the stair-stepping acceptable? If not, add FXAA (G3 N2, small, no new URL).
6. **The bloom look at night.**
   - Strength is 0.6, radius 0.4, threshold 0.02. It covers lamp shades, glazing and glow pools only.
   - At hour 21-22, with Effects on and then off: do the windows glow pleasantly, without a hazy night sky?
   - This is a Designer/PM call. The values are data in `PC.C.VIEW3D.fx`.
7. **Ambient occlusion look.**
   - At noon, with Effects on and then off, look at where the walls meet the ground, under the eaves, and inside the
     dollhouse view (furniture corners).
   - It is designed to darken only the ambient (sky) light, so sunlit faces barely change and shaded corners darken.
   - Is it visible enough, and free of speckle on the far lawn? A faint speckle is a known limit of reconstructing
     normals from depth.
8. **Memory / stability on a hi-DPI laptop.** Keep /gpu open on stage 5 for about 10 minutes. Toggle Effects a few
   times, change hours, and run a tour. Look for no device loss: the "3D view unavailable" card, or a sudden
   rebuild. If memory pressure shows, G3 N1 (freeing the renderer's leftover frame buffer) is the next step.
9. **Fallback (CD-11).**
   - In a browser without WebGPU (for example Firefox on Linux, or an old Safari), stage 5 on /gpu should show "This
     device or browser does not support WebGPU." with the link to the standard page.
   - With the network to cdnjs blocked, it should show the "could not load" text instead.
   - The standard page should show the "High-end 3D (WebGPU)" link only where WebGPU exists.

**Known technical debt (non-blocking):**
- `renderer._animation`, `renderer._nodes` and the `_pipelines` statistics are private members of three 0.180.0.
  Upgrading three is a deliberate task; QA_GPU check (i) catches a regression of the frame loop.
- G1 N3 / G2 N2: after a real device loss, the restored build compiles without a Building card. This is cosmetic.
- QA_GPU needs Xvfb and a headed Chrome. It fails clearly when Xvfb is missing, and is capped at 300 s per file.
- The ultra gate reads `adapter.info.isFallbackAdapter`. Browsers that do not report it get ultra, and the probe
  decides.
