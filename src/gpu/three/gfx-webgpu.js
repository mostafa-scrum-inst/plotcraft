/* PC.gfx for the /gpu page (G1, G-plan 3.1 and 3.3 as corrected by the G0 spike notes): three.js 0.180.0 with the
   WebGPU renderer, loaded by the bootstrap script of the page (PC.boot3d). Same shape as js/three/gfx-r128.js; the
   standard page never loads this file. THREE only inside functions, like every three-layer file.
   - make(canvas, pr, done): waits for the bootstrap, then the device gate (G-plan 5): navigator.gpu, an adapter from
     requestAdapter(), renderer.init() on the WebGPU backend (never three's WebGL2 fallback). Anything else ->
     done(error) and the stage shows the unavailable card. done is always called later (asynchronous).
   - Colour (spike items 3-5): output sRGB, colour management on, so col(hex) = new Color(hex) (one conversion) and
     look.js's raw new Color(hex) for the background and the fog colour already gives the hex on screen.
   - Tone mapping and fog as r128 does them: the renderer runs NoToneMapping; materials(mats) gives every material
     that r128 tone-maps or fogs an outputNode: ACES with the shared exposure uniform (when toneMapped), then the fog
     mixed in sRGB after it (when fog: r128 mixes fog into the encoded output), and sets material.fog = false (r180
     would fog before the outputNode). Unlit toneMapped: false materials (sky, UI marks) keep their exact colours.
   - Lights: physically based units, so hemisphere and sun intensities x PI (lightK); emissive unscaled.
   - Shadows on demand: light.shadow.autoUpdate = false + needsUpdate. Anisotropy from the renderer; max texture
     size 8192 (three asks for the default limits).
   - precompile: compileAsync with every precompile mesh shown and frustum culling off for the call (r128's compile
     ignores the frustum), then one hidden warm-up render (compileAsync does not build the shadow-pass pipelines),
     then done(true): scene.js applies visibility and look again.
   - watch: device loss (renderer.onDeviceLost replaces three's handler): the reason 'destroyed' (our own dispose,
     page teardown) is ignored; otherwise h.lost(), a new renderer, h.restored(r); at most MAX_LOSSES a session.
     A renderer is bound once: by watch() for the first one, by make() for every later one (watched.current null).
   - Frame loop (G1 round 2, TL required change 1): r180's init() starts its own requestAnimationFrame loop
     (renderer._animation) that only advances the node frame and resets info, every vsync, forever. make() stops it,
     and frame(r) does the same work before each of the app's renders (scene.js render(), the warm-up, the capture),
     so an idle view requests no frames (A-10) and per-frame uniforms and the one-shadow-per-frameId rule follow the
     app's own renders. _animation is a private member of the pinned 0.180.0.
   - capture (tests): the view drawn into a 4x MSAA render target of the renderer's colour buffer type (half float,
     or 8-bit with tiers.ultra.colorBuffer 'byte'), read back, linear -> sRGB bytes in JS (headless or not, a WebGPU
     canvas cannot be read back from a test).
   - G2 tier gate (G-plan 6), once per page session at the first make(): gfx.force (tests) or ultra when the pointer
     is fine and the adapter is not a fallback adapter (adapter.info.isFallbackAdapter), else full. scene.js reads it
     as PC.gfx.tier (pickTier's force).
   - G2 frame probe (tier.probe / tier.moving, ultra only), fed by frame(r, f) from scene.js's frame(): only
     chained frames are timed (requested by the previous frame: flights, the tour and its lead-in), as rAF timestamp
     deltas. A frame drawn for input is not: its delta includes the wait for the next input (G2 round 2, TL required
     change 1), so orbiting by hand never lowers the pixel ratio or downgrades. The first probe.frames moving
     frames: median over probe.slowMs -> the downgrade to probe.down, once per page session, at rest and never during
     an animation or a build (view.retier: a quiet rebuild). While moving: the median of the last moving.frames over
     moving.slowMs -> pixel ratio moving.dpr until rest (moving.restMs without a frame, a timer: no rAF), then one
     frame at the tier cap. */
(function (PC) {
  'use strict';
  var PRE = /^(glow-|textured-|furniture$)/, MAX_LOSSES = 3;
  var U = null, losses = 0, watched = null, picked = false;
  // the G2 probe state for the page session
  var P = { last: null, recent: [], samples: [], done: false, low: false, down: null, rest: 0, fxTried: false };
  // G3 Effects (one set per renderer and scene; see effects below)
  var FX = null, _v2 = null;

  function median(a) { var b = a.slice().sort(function (x, y) { return x - y; }); return b.length ? (b[(b.length - 1) >> 1] + b[b.length >> 1]) / 2 : 0; }
  function pick(ad) {
    if (gfx.force) return gfx.force;
    var info = ad.info || {}, fallback = info.isFallbackAdapter === true || ad.isFallbackAdapter === true;
    var fine = typeof matchMedia === 'function' && !!matchMedia('(pointer: fine)').matches;
    return fine && !fallback ? 'ultra' : 'full';
  }
  // the downgrade first (its rebuild resets the pixel ratio and draws once compiled); else one frame at the tier cap
  // G3: with Effects on, a slow probe first turns Effects off (once, quietly) and probes again; the tier downgrade only
  // follows a second slow result
  function rest(view) {
    P.rest = 0; P.recent = [];
    if (P.down === 'fx' && !view.busy()) {
      P.down = null; P.low = false; P.fxTried = true; P.done = false; P.samples = []; gfx.stats.fxOff++;
      view.effects(false);
      return;
    }
    if (P.down && P.down !== 'fx' && !view.busy()) {
      var d = P.down;
      P.down = null; P.low = false; gfx.tier = d; gfx.stats.downgrades++;
      view.retier(d);
      return;
    }
    if (P.low) { P.low = false; gfx.stats.rests++; view.dpr(null, true); }
  }
  function probe(f) {
    var t = f.tier, m = t.moving, pr = t.probe, last = P.last;
    P.last = f.ts;
    if (last === null) return;
    var dt = f.ts - last, moving = !!f.chained;            // an unchained delta includes the wait for input
    if (moving) {
      P.recent.push(dt);
      if (P.recent.length > m.frames) P.recent.shift();
      if (!P.low && P.recent.length >= m.frames && median(P.recent) > m.slowMs) { P.low = true; gfx.stats.lowDpr++; f.view.dpr(m.dpr, false); }
      if (pr && !P.done) {
        P.samples.push(dt);
        if (P.samples.length >= pr.frames) {
          P.done = true; gfx.stats.probeMs = median(P.samples);
          if (gfx.stats.probeMs > pr.slowMs) P.down = f.view.fx() && !P.fxTried ? 'fx' : pr.down;
        }
      }
    }
    if (moving || P.down) {
      if (P.rest) clearTimeout(P.rest);
      var view = f.view;
      P.rest = setTimeout(function () { rest(view); }, m.restMs);
    }
  }

  // G3 Effects (G3 plan section 1): a depth pre-pass -> GTAO (half resolution, normals from depth) sampled by every lit
  // material's aoNode (the hemisphere light, before the output node's ACES and fog); the scene pass with an MRT
  // { output, emissive } -> bloom on the emissive attachment (lamp shades, glazing, glow pools only) added to the
  // output; a PostProcessing quad to the canvas (sRGB) or, for the capture, linear into its render target.
  // G3 round 2 (TL ruling a): the scene pass has 4x MSAA only while the session's largest drawing buffer (the screen at
  // the tier's pixel-ratio cap) is at most fx.msaaMaxPx; above that samples 0 (memory: outcome.md). Decided once here.
  function fxSamples(maxDpr) {
    var s = window.screen || {}, d = Math.min(window.devicePixelRatio || 1, maxDpr || 1);
    return (s.width || 0) * (s.height || 0) * d * d <= PC.C.VIEW3D.fx.msaaMaxPx ? 4 : 0;
  }
  function fxMake(r, scene, camera, maxDpr) {
    var samples = fxSamples(maxDpr);
    if (FX && FX.r === r && FX.scene === scene && FX.camera === camera && FX.samples === samples) return FX;
    fxDispose();
    var t = THREE.TSL, C = PC.C.VIEW3D.fx, A = PC.gfxAddons.gtao(), B = PC.gfxAddons.bloom();
    var depthRT = new THREE.RenderTarget(1, 1);
    depthRT.depthTexture = new THREE.DepthTexture(1, 1);
    var aoNode = A.ao(t.texture(depthRT.depthTexture), null, camera);
    aoNode.resolutionScale = C.aoScale;
    aoNode.radius.value = C.aoRadius; aoNode.thickness.value = C.aoThickness; aoNode.samples.value = C.aoSamples;
    var scenePass = t.pass(scene, camera, { samples: samples });   // 4x MSAA like the canvas, unless the screen is large
    scenePass.setMRT(t.mrt({ output: t.output, emissive: t.vec3(0) }));
    scenePass.getTexture('emissive').type = THREE.UnsignedByteType;   // bloom input only: 8 bits are enough
    var bl = B.bloom(scenePass.getTextureNode('emissive'), C.bloomStrength, C.bloomRadius, C.bloomThreshold);
    var out = t.vec4(scenePass.getTextureNode('output').rgb.add(bl.rgb), 1);
    var post = new THREE.PostProcessing(r, out), linear = new THREE.PostProcessing(r, out);
    linear.outputColorTransform = false;
    // GTAO runs on its own, before the scene pass: a quad that reads the AO into a 1x1 target triggers it (measured: as
    // an updateBefore inside the scene pass's MRT render the lit pipelines lost their emissive output). The lit
    // materials then sample its texture as a plain texture.
    var aoPost = new THREE.PostProcessing(r, aoNode.getTextureNode());
    aoPost.outputColorTransform = false;
    FX = { r: r, scene: scene, camera: camera, samples: samples, depthRT: depthRT, aoNode: aoNode, scenePass: scenePass, bloom: bl, post: post, linear: linear,
      aoPost: aoPost, aoRT: new THREE.RenderTarget(1, 1, { depthBuffer: false }), preMat: new THREE.MeshBasicNodeMaterial(),
      ao: t.texture(aoNode.getTextureNode().value).sample(t.screenUV).r,
      none: t.mrt({ emissive: t.vec3(0) }), own: t.mrt({ emissive: t.materialEmissive }), out: t.mrt({ emissive: t.output.rgb }) };
    return FX;
  }
  function fxDispose() {
    if (!FX) return;
    [FX.depthRT, FX.aoNode, FX.scenePass, FX.bloom, FX.post, FX.linear, FX.aoPost, FX.aoRT, FX.preMat].forEach(function (x) { try { x.dispose(); } catch (e) { /* already gone */ } });
    FX = null;
  }
  // One Effects frame into the current render target: the depth pre-pass (opaque objects only, one plain material),
  // then the post chain (its scene pass renders the scene; the lit materials' aoNode runs GTAO first, once per frame).
  function fxDraw(r, scene, camera, linear) {
    var size = r.getDrawingBufferSize(_v2 || (_v2 = new THREE.Vector2()));
    FX.depthRT.setSize(size.x, size.y);
    var rt = r.getRenderTarget(), om = scene.overrideMaterial, tr = r.transparent;
    scene.overrideMaterial = FX.preMat; r.transparent = false;
    r.setRenderTarget(FX.depthRT);
    r.render(scene, camera);
    scene.overrideMaterial = om; r.transparent = tr;
    r.setRenderTarget(FX.aoRT);
    FX.aoPost.render();
    r.setRenderTarget(rt);
    (linear ? FX.linear : FX.post).render();
  }

  function uniforms() {
    if (U) return U;
    var t = THREE.TSL;
    U = { exposure: t.uniform(1), fog: t.uniform(new THREE.Vector3(1, 1, 1)), near: t.uniform(1), far: t.uniform(2), fogOn: t.uniform(0) };
    return U;
  }
  // Calls done outside the promise chain, so an error in it surfaces instead of becoming a silent rejection.
  function later(done, err, r) { setTimeout(function () { done(err, r); }, 0); }
  function ready(cb) {
    var b = PC.boot3d;
    if (!b) { cb('missing'); return; }
    if (b.state !== 'loading') cb(b.state); else b.waiting.push(cb);
  }
  function bind(r) {
    r.onDeviceLost = function (info) {
      if (info && info.reason === 'destroyed') return;            // our own dispose / page teardown (spike item 11)
      if (!watched || r !== watched.current) return;               // an old renderer
      watched.current = null;
      var h = watched.h, canvas = watched.canvas;
      h.lost();
      if (++losses > MAX_LOSSES) { h.failed(); return; }
      gfx.make(canvas, h.pr(), function (err, r2) {
        if (err || !watched) { h.failed(); return; }
        h.restored(r2);                                              // make() bound r2 (watched.current was null)
      });
    };
  }

  var gfx = PC.gfx = {
    name: 'webgpu',
    tier: 'full',                       // until the first make() picks it (G2: ultra or full; see the header)
    force: null,                        // tests: 'full' | 'ultra' set before stage 5 opens
    effects: true,                      // G3: this adapter draws the Effects (r128's has no such member)
    fxDebug: function () { return FX; },   // tests: the Effects objects (render targets, nodes) or null
    fxOn: false,
    adapter: null,
    available: function () { return !!PC.boot3d && PC.boot3d.state !== 'failed' && PC.boot3d.state !== 'timeout'; },
    make: function (canvas, pr, done) {
      ready(function (state) {
        if (state !== 'ready' || typeof THREE === 'undefined') { later(done, new Error('three.js did not load: ' + state)); return; }
        var gpu = typeof navigator !== 'undefined' ? navigator.gpu : null;
        if (!gpu || typeof gpu.requestAdapter !== 'function') { later(done, new Error('no navigator.gpu')); return; }
        var r = null;
        gpu.requestAdapter().then(function (ad) {
          if (!ad) throw new Error('no WebGPU adapter');
          // The device comes from this adapter, kept on PC.gfx: when the adapter three requests itself is collected,
          // Chrome fails every later buffer map ("A valid external Instance reference no longer exists"), which
          // breaks render-target readback. Same features as three would ask for (all the adapter has).
          gfx.adapter = ad;
          if (!picked) { picked = true; gfx.tier = pick(ad); }
          return ad.requestDevice({ requiredFeatures: Array.from(ad.features) });
        }).then(function (device) {
          // G2: the colour buffer per tier (half float by default; 'byte' measured in G2, see outcome.md)
          var tr = PC.C.VIEW3D.tiers[gfx.tier] || {};
          r = new THREE.WebGPURenderer({ canvas: canvas, antialias: true, device: device,
            colorBufferType: tr.colorBuffer === 'byte' ? THREE.UnsignedByteType : THREE.HalfFloatType });
          r.onDeviceLost = function () {};                          // until watch() or the adoption below binds it
          return r.init();
        }).then(function () {
          if (r._animation) r._animation.stop();                    // three's own rAF loop: see the header (frame)
          if (!r.backend || !r.backend.isWebGPUBackend) throw new Error('not the WebGPU backend');
          r.setPixelRatio(pr);
          r.shadowMap.enabled = true;
          r.shadowMap.type = THREE.PCFSoftShadowMap;
          r.outputColorSpace = THREE.SRGBColorSpace;
          r.toneMapping = THREE.NoToneMapping;
          uniforms();
          // a renderer made after a loss (restore) or after a failure (adopted by scene.js made()): the only bind
          // for it, watch() binds the first one
          if (watched && !watched.current) { watched.current = r; bind(r); }
          later(done, null, r);
        }).catch(function (e) {
          if (r) { try { r.dispose(); } catch (x) { /* nothing to free */ } }
          later(done, e || new Error('WebGPU start failed'));
        });
      });
    },
    // What one tick of three's own loop (Animation.start, stopped in make) does, once per app render; f (scene.js
    // frame(), null for other renders): the G2 probe on a tier that has one.
    frame: function (r, f) {
      var n = r._nodes && r._nodes.nodeFrame;
      if (r.info.autoReset) r.info.reset();
      if (n) { n.update(); r.info.frame = n.frameId; }
      if (f && f.tier && f.tier.moving) probe(f);
    },
    watch: function (canvas, h, r) { watched = { canvas: canvas, h: h, current: r }; bind(r); },
    col: function (hex) { return new THREE.Color(hex); },
    texSpace: function (t, srgb) { t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; },
    maxTex: function () { return 8192; },
    maxAniso: function (r) { return r.getMaxAnisotropy(); },
    exposure: function (r, k) { uniforms().exposure.value = k; },
    lightK: Math.PI,
    shadowsDirty: function (r, sun) { if (sun) { sun.shadow.autoUpdate = false; sun.shadow.needsUpdate = true; } },
    // opt (G3): { fx, renderer, camera, maxDpr }: with fx the Effects nodes (aoNode on the lit materials, mrtNode: what feeds
    // bloom); without, exactly G2 (and the Effects targets are freed)
    materials: function (mats, scene, opt) {
      var t = THREE.TSL, u = uniforms(), fogged = !!(scene && scene.fog), fx = !!(opt && opt.fx);
      var F = fx ? fxMake(opt.renderer, scene, opt.camera, opt.maxDpr) : null;
      if (!fx) fxDispose();
      gfx.fxOn = fx;
      Object.keys(mats).forEach(function (k) {
        var m = mats[k], tone = m.toneMapped !== false, fog = fogged && m.fog !== false;
        if (F) {
          if (m.isMeshLambertMaterial) m.aoNode = F.ao;
          m.mrtNode = k === 'lamp' || k === 'glazing' ? F.own : k === 'glow' ? F.out : F.none;
        }
        if (!tone && !fog) return;
        var rgb = t.output.rgb;
        if (tone) rgb = t.toneMapping(THREE.ACESFilmicToneMapping, u.exposure, rgb);
        if (fog) rgb = t.sRGBTransferEOTF(t.mix(t.sRGBTransferOETF(rgb), u.fog, t.rangeFogFactor(u.near, u.far).mul(u.fogOn)));
        m.outputNode = t.vec4(rgb, t.output.a);
        m.fog = false;
      });
    },
    look: function (ctx) {
      var u = uniforms(), f = ctx.scene.fog;
      u.fogOn.value = f ? 1 : 0;
      if (!f) return;
      var c = f.color.clone().convertLinearToSRGB();
      u.fog.value.set(c.r, c.g, c.b); u.near.value = f.near; u.far.value = f.far;
    },
    // ctx = { renderer, scene, camera, world, mats, place }
    precompile: function (ctx, done) {
      var R = ctx.renderer, gs = [], fc = [], p = null;
      ctx.world.traverse(function (o) {
        if (PRE.test(o.name)) { gs.push([o, o.visible]); o.visible = true; }
        if (o.frustumCulled) { fc.push(o); o.frustumCulled = false; }
        // r180 asks every mesh's geometry for a normal attribute (else a THREE warning per pipeline): the unlit sky
        // dome has none, so it gets a zero one (never read by an unlit material)
        var g = o.isMesh && o.geometry, at = g && g.attributes;
        if (at && at.position && !at.normal) g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(at.position.count * 3), 3));
      });
      ctx.place();
      // G3: with the Effects on, compile for the scene pass's target and MRT (measured: a compile for the canvas
      // leaves the materials' node state without the MRT outputs, and the scene pass then draws nothing)
      var fxc = gfx.fxOn && FX && FX.r === R, prt = R.getRenderTarget(), pmrt = R.getMRT();
      if (fxc) { R.setRenderTarget(FX.scenePass.renderTarget); R.setMRT(FX.scenePass.getMRT()); }
      try { p = R.compileAsync(ctx.scene, ctx.camera); } catch (e) { p = Promise.reject(e); }
      if (fxc) { R.setRenderTarget(prt); R.setMRT(pmrt); }
      // compileAsync collects its render list synchronously, so the flags go back at once
      gs.forEach(function (e) { e[0].visible = e[1]; });
      fc.forEach(function (o) { o.frustumCulled = true; });
      var t0 = typeof performance !== 'undefined' ? performance.now() : 0;
      Promise.resolve(p).then(function () {
        gfx.stats.compileMs = (typeof performance !== 'undefined' ? performance.now() : 0) - t0;
        gfx.stats.pipelinesCompiled = R._pipelines ? R._pipelines.caches.size : -1;
        if (ctx.live()) {
          // warm-up (the shadow pass and the uploads), under the Building card. G2 (TL N5): the first render has the
          // precompile meshes shown, so the furniture's and the textured parts' shadow-pass pipelines are built too;
          // the second has the real visibility. Both run in this one task, so only the second is ever presented.
          var t1 = typeof performance !== 'undefined' ? performance.now() : 0, sun = ctx.scene.getObjectByName('sun'), shown = [];
          ctx.world.traverse(function (o) { if (PRE.test(o.name) && !o.visible) { shown.push(o); o.visible = true; } });
          ctx.place();
          if (sun) sun.shadow.needsUpdate = true;
          gfx.frame(R);
          gfx.render(R, ctx.scene, ctx.camera);
          shown.forEach(function (o) { o.visible = false; });
          gfx.stats.pipelinesWarm = R._pipelines ? R._pipelines.caches.size : -1;
          if (sun) sun.shadow.needsUpdate = true;
          gfx.frame(R);
          gfx.render(R, ctx.scene, ctx.camera);
          gfx.stats.pipelinesWarm2 = R._pipelines ? R._pipelines.caches.size : -1;
          gfx.stats.warmMs = (typeof performance !== 'undefined' ? performance.now() : 0) - t1;
        }
      }).catch(function () { /* a failed compile is not fatal: the first frame compiles what is missing */ }).then(function () {
        setTimeout(function () { done(true); }, 0);
      });
    },
    stats: { compileMs: 0, pipelinesCompiled: 0, pipelinesWarm: 0, pipelinesWarm2: 0, warmMs: 0, probeMs: 0, downgrades: 0, lowDpr: 0, rests: 0, fxOff: 0 },
    // G3: the app's one draw call (scene.js render(), the warm-up, the capture): the Effects chain when on, else as G2
    render: function (r, scene, camera) { if (gfx.fxOn && FX && FX.r === r) fxDraw(r, scene, camera, false); else r.render(scene, camera); },
    // r180 refreshes per-frame uniforms (the light directions among them) once per node frame: the capture is a
    // frame of its own (frame(r)), so it never reuses the canvas frame's uniforms or shadow.
    capture: function (r, scene, camera, size, done) {
      var w = Math.max(1, size[0] | 0), h = Math.max(1, size[1] | 0);
      var type = r.getColorBufferType ? r.getColorBufferType() : THREE.HalfFloatType;   // the canvas's own colour buffer type (G2)
      var rt = new THREE.RenderTarget(w, h, { type: type, samples: 4 }), sun = scene.getObjectByName('sun');   // 4x MSAA like the canvas
      // r180 keeps a shadow map per render context: the canvas frame used up needsUpdate, so the render target's own
      // shadow map is drawn here (test hook only; the page itself only ever renders to its canvas)
      if (sun) sun.shadow.needsUpdate = true;
      gfx.frame(r);
      r.setRenderTarget(rt);
      if (gfx.fxOn && FX && FX.r === r) fxDraw(r, scene, camera, true); else r.render(scene, camera);   // G3: with the Effects
      r.setRenderTarget(null);
      r.readRenderTargetPixelsAsync(rt, 0, 0, w, h).then(function (px) {
        // rows come padded to WebGPU's 256-byte copy alignment (all but the last row)
        var B = px.BYTES_PER_ELEMENT, stride = Math.ceil(w * 4 * B / 256) * 256 / B;
        var out = new Uint8ClampedArray(w * h * 4), half = type === THREE.HalfFloatType ? THREE.DataUtils.fromHalfFloat : function (v) { return v / 255; };
        var enc = function (v) { v = v <= 0 ? 0 : v >= 1 ? 1 : v; return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); };
        for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
          var i = y * stride + x * 4, o = (y * w + x) * 4;
          out[o] = enc(half(px[i])); out[o + 1] = enc(half(px[i + 1])); out[o + 2] = enc(half(px[i + 2]));
          out[o + 3] = 255 * Math.min(1, half(px[i + 3]));
        }
        rt.dispose();
        done({ w: w, h: h, data: out });
      }, function (e) { rt.dispose(); gfx.stats.captureError = String(e && e.message || e); done(null); });
    }
  };
})(globalThis.PC = globalThis.PC || {});
