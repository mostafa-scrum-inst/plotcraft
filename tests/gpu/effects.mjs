// QA_GPU (G3, CD-13): the Effects on /gpu: ambient occlusion (GTAO into the lit materials' hemisphere light, before
// ACES and fog) and bloom on lamp shades, glazing and glow pools; a View-tab switch, on by default on ultra.
// (s) the switch: gpu-only markup (none on the standard page); ultra -> on, full -> off; toggling rebuilds quietly
//     (no Building card, no app frame while the new build compiles, one rebuild per toggle) and the view follows
// (a) AO, noon, Effects on vs off on the same ultra page: the walls' foot (wall/ground corner) darker by >= AO_MIN; the
//     open lawn and the unlit sky and north needle unchanged (<= 1 / <= 3)
// (b) bloom: around the lit windows (mask from the night frame without Effects) brighter by >= BLOOM_MIN at night,
//     and not brighter at noon
// (i) idle with the Effects on: 0 animation frames
// (d) forced slow chained frames on ultra with the Effects on: first the Effects go off (once, the switch follows,
//     still ultra), then, still slow, the tier downgrade to full
// Cost (logged): GPU time per frame (render, then queue.onSubmittedWorkDone) with the Effects on vs off, ultra and full.
import { loadCore } from '../helpers/load.mjs';
import { sampleApproved } from '../helpers/houses.mjs';
import { suite } from '../helpers/browser.mjs';
import { serve, xvfb, launchGpu, openPage, toStage5, ready3d, fakeAdapter, slowFrames } from '../helpers/gpu.mjs';
import { regions, closeUp } from '../helpers/gpu-image.mjs';

const T = suite('gpu effects'), t0 = Date.now();
const PC = loadCore();
const SAMPLE = sampleApproved(PC);
const AO_MIN = 2.5, BLOOM_MIN = 6;   // measured in G3 (outcome.md: 4.1, and 12.6 at bloom strength 0.8, 9.7 at 0.6), then a margin

const shown = (page, sel) => page.evaluate((sel) => { const e = document.querySelector(sel); return !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0; }, sel);
const info = (page) => page.evaluate(() => { const i = PC.debug.scene(); return { tier: i.tier.name, effects: i.effects, builds: i.builds, fxBuilds: i.fxBuilds, retiers: i.retiers, renders: i.renders, stats: Object.assign({}, PC.gfx.stats), sw: (document.querySelector('[data-pc="v3-effects"]') || {}).checked }; });
const capture = (page) => page.evaluate(() => new Promise((r) => PC.view3d.capture((c) => r(c ? { w: c.w, h: c.h, d: Array.from(c.data) } : null))));
const lum = (c, k) => 0.2126 * c.d[k] + 0.7152 * c.d[k + 1] + 0.0722 * c.d[k + 2];
// app frames drawn while a build compiles (scene.js frame() passes f; the warm-up and the capture do not)
const watchStale = (page) => page.evaluate(() => { window.__stale = 0; const o = PC.gfx.frame; PC.gfx.frame = function (r, f) { if (f && PC.debug.scene().compiling) window.__stale++; return o.apply(this, arguments); }; });
const cards = (page) => page.evaluate(() => { window.__cards = 0; const el = document.querySelector('[data-pc="v3-building"]'); new MutationObserver(() => { if (!el.hidden) window.__cards++; }).observe(el, { attributes: true, attributeFilter: ['hidden'] }); });
const toggle = async (page) => { await page.click('[data-pc="v3-effects"]'); return ready3d(page); };
// the inside corner where the house walls meet the ground, as canvas pixels the camera sees: points on the wall faces
// (0.02 m out) at heights ys, and on the ground at offsets ds out from the walls
const cornerPoints = (page, ys, ds) => page.evaluate(({ ys, ds }) => {
  const i = PC.debug.scene(), h = i.house, fp = h.footprint, cu = h.center[0], cv = h.center[1], cam = i.camera, W = i.size[0], H = i.size[1];
  i.world.updateMatrixWorld(true);
  const all = []; i.world.traverse((m) => { if (m.isMesh && m.visible && m.name !== 'sky') all.push(m); });
  const rc = new THREE.Raycaster(), out = [];
  const edges = [[fp.u, fp.v, fp.u + fp.w, fp.v, 0, -1], [fp.u, fp.v + fp.d, fp.u + fp.w, fp.v + fp.d, 0, 1], [fp.u, fp.v, fp.u, fp.v + fp.d, -1, 0], [fp.u + fp.w, fp.v, fp.u + fp.w, fp.v + fp.d, 1, 0]];
  const spots = [];
  for (const y of ys) spots.push([0.02, y]);
  for (const d of ds) spots.push([d, 0]);
  for (const [u0, v0, u1, v1, nu, nv] of edges) for (const [d, y] of spots) for (let k = 1; k < 30; k++) {
    const u = u0 + (u1 - u0) * k / 30 + nu * d, v = v0 + (v1 - v0) * k / 30 + nv * d, P = new THREE.Vector3(u - cu, y, -(v - cv));
    rc.set(cam.position, P.clone().sub(cam.position).normalize()); rc.far = cam.position.distanceTo(P) + 1;
    const first = rc.intersectObjects(all, false)[0];
    if (!first || first.point.distanceTo(P) > 0.06) continue;
    const p = first.point.clone().project(cam), px = [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H];
    if (px[0] < 4 || px[1] < 4 || px[0] > W - 4 || px[1] > H - 4) continue;
    out.push(px);
  }
  return out;
}, { ys, ds });
const meanAt = (c, pts, r = 1) => { let s = 0, n = 0; for (const [x0, y0] of pts) for (let y = Math.round(y0) - r; y <= Math.round(y0) + r; y++) for (let x = Math.round(x0) - r; x <= Math.round(x0) + r; x++) { s += lum(c, (y * c.w + x) * 4); n++; } return s / Math.max(1, n); };
// the lit windows at night (bright, warm pixels) and a ring 2-8 px around them
const glowRing = (c) => {
  const W = c.w, H = c.h, win = new Uint8Array(W * H);
  for (let k = 0; k < W * H; k++) { const r = c.d[k * 4], g = c.d[k * 4 + 1], b = c.d[k * 4 + 2]; if (lum(c, k * 4) > 150 && r > b + 30) win[k] = 1; }
  const ring = [];
  for (let y = 8; y < H - 8; y++) for (let x = 8; x < W - 8; x++) {
    if (win[y * W + x]) continue;
    let near = false, close = false;
    for (let dy = -8; dy <= 8 && !close; dy++) for (let dx = -8; dx <= 8; dx++) { if (!win[(y + dy) * W + x + dx]) continue; if (Math.abs(dx) < 2 && Math.abs(dy) < 2) { close = true; break; } near = true; }
    if (near && !close) ring.push([x, y]);
  }
  return { windows: win.reduce((a, b) => a + b, 0), ring };
};
// GPU time of one frame: render, then wait for the queue (no rAF in between)
const gpuMs = (page, n = 8) => page.evaluate(async (n) => {
  const i = PC.debug.scene(), q = i.renderer.backend.device.queue;
  i.renderNow(); await q.onSubmittedWorkDone();
  const t = performance.now();
  for (let k = 0; k < n; k++) { i.renderNow(); await q.onSubmittedWorkDone(); }
  return (performance.now() - t) / n;
}, n);

const X = await xvfb(), srv = await serve(), browser = await launchGpu({ display: X.display });
try {
  // ---- (s) defaults and the switch
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 480 }, deviceScaleFactor: 1 });
    const S = await openPage(browser, srv.url, { page: 'standard', ctx });
    T.eq(await S.page.evaluate(() => !!document.querySelector('[data-pc="v3-effects"]')), false, '(s) the standard page has no Effects switch');
    const F = await openPage(browser, srv.url, { page: 'gpu', ctx });
    await toStage5(F.page, SAMPLE);
    T.eq(await ready3d(F.page), 'ready', '(s) full: ready');
    const f = await info(F.page);
    T.eq([f.tier, f.effects, f.sw, await shown(F.page, '[data-pc="v3-effects"]')], ['full', false, false, true], '(s) full: the Effects off by default, the switch shown and off');
    const fOff = await gpuMs(F.page);
    await F.page.evaluate(() => PC.view3d.setEffects(true)); await ready3d(F.page);
    const fOn = await gpuMs(F.page);
    console.log(`  cost, full 640x480 (canvas ${(await F.page.evaluate(() => PC.debug.scene().size)).join('x')}): ${fOff.toFixed(1)} ms off, ${fOn.toFixed(1)} ms on (x${(fOn / fOff).toFixed(2)})`);
    T.none(F.problems(), '(s) full: no errors');
    T.none(S.problems(), '(s) standard: no errors');
    await ctx.close();
  }

  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 480 }, deviceScaleFactor: 1 });
    const U = await openPage(browser, srv.url, { page: 'gpu', ctx, init: [fakeAdapter(), slowFrames] });
    await cards(U.page);
    await toStage5(U.page, SAMPLE);
    T.eq(await ready3d(U.page), 'ready', '(s) ultra: ready');
    let u = await info(U.page);
    T.eq([u.tier, u.effects, u.sw], ['ultra', true, true], '(s) ultra: the Effects on by default, the switch on');
    T.eq(await U.page.evaluate(() => [screen.width * screen.height * devicePixelRatio ** 2 <= PC.C.VIEW3D.fx.msaaMaxPx, PC.gfx.fxDebug().samples]), [true, 4], '(m) this screen at dpr 1: the scene pass keeps 4x MSAA');
    const uOn = await gpuMs(U.page);
    // toggles: off, on, off (clicks on the switch)
    await watchStale(U.page);
    const c0 = await U.page.evaluate(() => window.__cards);
    for (const want of [false, true, false]) {
      const b = (await info(U.page)).builds;
      T.eq(await toggle(U.page), 'ready', `(s) toggled to ${want ? 'on' : 'off'}: ready`);
      u = await info(U.page);
      T.eq([u.effects, u.sw, u.builds, u.tier], [want, want, b + 1, 'ultra'], `(s) toggled to ${want ? 'on' : 'off'}: one quiet rebuild, the switch follows`);
      if (!want && u.fxBuilds === 1) var uOff = await gpuMs(U.page);
    }
    console.log(`  cost, ultra 640x480: ${uOff.toFixed(1)} ms off, ${uOn.toFixed(1)} ms on (x${(uOn / uOff).toFixed(2)})`);
    T.eq(await U.page.evaluate(() => [window.__stale, window.__cards]), [0, c0], '(s) no app frame while a toggle compiles, no Building card');
    T.eq(await U.page.evaluate(() => PC.gfx.fxDebug()), null, '(s) Effects off: their render targets freed');

    // ---- (a) and (b): Effects on vs off on this page (same pose), noon and night
    const shots = {};
    for (const [hour, name] of [[12, 'noon'], [22, 'night']]) {
      await U.page.evaluate((h) => PC.view3d.setLook({ hour: h, season: 'summer' }), hour);
      for (const on of [false, true]) {
        await U.page.evaluate((on) => PC.view3d.setEffects(on), on);
        await ready3d(U.page);
        shots[name + (on ? 'On' : 'Off')] = { c: await capture(U.page), r: await regions(U.page, 'gpu', false) };
        await closeUp(U.page, true);
        await U.page.waitForFunction(() => !PC.view3d.animation() && !PC.debug.scene().frame);
        Object.assign(shots[name + (on ? 'On' : 'Off')].r, await regions(U.page, 'gpu', true));
        await closeUp(U.page, false); await ready3d(U.page);
      }
    }
    await U.page.evaluate(() => PC.view3d.setLook({ hour: 12, season: 'summer' })); await ready3d(U.page);
    const foot = await cornerPoints(U.page, [0.1, 0.25], []), lawn = await cornerPoints(U.page, [], [1]);
    T.ok(foot.length >= 10 && lawn.length >= 10, `(a) visible points: ${foot.length} on the walls' foot, ${lawn.length} on the ground 1 m out`);
    const aoD = meanAt(shots.noonOff.c, foot) - meanAt(shots.noonOn.c, foot), aoL = meanAt(shots.noonOff.c, lawn) - meanAt(shots.noonOn.c, lawn);
    console.log(`  AO, noon: the walls' foot (0.1-0.25 m) darker by ${aoD.toFixed(1)} (off ${meanAt(shots.noonOff.c, foot).toFixed(1)}), the ground 1 m out by ${aoL.toFixed(1)}`);
    T.ok(aoD >= AO_MIN, `(a) noon: the walls' foot (the wall/ground corner) darker with the Effects by ${aoD.toFixed(1)} >= ${AO_MIN}`);
    T.ok(aoL <= 1, `(a) noon: the open ground 1 m out barely changes (${aoL.toFixed(1)} <= 1)`);
    for (const [name, reg, tol] of [['noon', 'ground', 1], ['noon', 'sky', 3], ['noon', 'needle', 3], ['night', 'sky', 3], ['night', 'needle', 3]]) {
      const a = shots[name + 'On'].r[reg], b = shots[name + 'Off'].r[reg], d = Math.max(...a.map((v, c) => Math.abs(v - b[c])));
      console.log(`  ${name} ${reg}: on ${a} off ${b} max |d| ${d.toFixed(1)}`);
      T.ok(d <= tol, `(a) ${name} ${reg}${reg === 'ground' ? ' (open lawn)' : ' (unlit)'}: Effects on vs off ${d.toFixed(1)} <= ${tol}`);
    }
    const g = glowRing(shots.nightOff.c);
    T.ok(g.windows >= 20 && g.ring.length >= 100, `(b) ${g.windows} lit window pixels at night, ring ${g.ring.length} px`);
    const bn = meanAt(shots.nightOn.c, g.ring, 0) - meanAt(shots.nightOff.c, g.ring, 0), bd = meanAt(shots.noonOn.c, g.ring, 0) - meanAt(shots.noonOff.c, g.ring, 0);
    console.log(`  bloom around the lit windows: night +${bn.toFixed(1)}, noon ${bd >= 0 ? '+' : ''}${bd.toFixed(1)}`);
    T.ok(bn >= BLOOM_MIN, `(b) night: brighter around the lit windows by ${bn.toFixed(1)} >= ${BLOOM_MIN}`);
    T.ok(bd <= 0.5, `(b) noon: not brighter around the windows (${bd.toFixed(1)})`);

    // ---- (i) idle with the Effects on
    await U.page.evaluate(() => PC.view3d.setEffects(true)); await ready3d(U.page);
    const idle = await U.page.evaluate(() => new Promise((r) => setTimeout(() => { const a = window.__raf; setTimeout(() => r(window.__raf - a), 1500); }, 300)));
    T.eq(idle, 0, '(i) idle with the Effects on: 0 animation frames');
    T.none(U.problems(), '(a)(b)(s) ultra: no errors');
    await ctx.close();
  }

  // ---- (m) a large screen (1440x900 at pixel ratio 2 = 5.2 Mpx > fx.msaaMaxPx): the scene pass without MSAA, still drawn
  {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 240 }, deviceScaleFactor: 2, screen: { width: 1440, height: 900 } });
    const M = await openPage(browser, srv.url, { page: 'gpu', ctx, init: [fakeAdapter(), slowFrames] });
    await toStage5(M.page, SAMPLE);
    T.eq(await ready3d(M.page), 'ready', '(m) large screen: ready');
    const m = await M.page.evaluate(() => [screen.width, screen.height, devicePixelRatio, PC.view3d.effects(), PC.gfx.fxDebug().samples]);
    T.eq(m, [1440, 900, 2, true, 0], '(m) large screen at dpr 2: the Effects on, the scene pass with samples 0');
    const c = await capture(M.page);
    let lit = 0, sd = 0, mu = 0; const n = c.w * c.h;
    for (let k = 0; k < n; k++) mu += lum(c, k * 4) / n;
    for (let k = 0; k < n; k++) { const v = lum(c, k * 4); if (v > 20) lit++; sd += (v - mu) * (v - mu) / n; }
    T.ok(lit > n * 0.5 && Math.sqrt(sd) > 10, `(m) large screen: a drawn view (${(100 * lit / n).toFixed(0)}% lit, sd ${Math.sqrt(sd).toFixed(1)})`);
    T.none(M.problems(), '(m) no errors');
    await ctx.close();
  }

  // ---- (d) slow chained frames: the Effects off first, then the downgrade
  {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 240 }, deviceScaleFactor: 1 });
    const D = await openPage(browser, srv.url, { page: 'gpu', ctx, init: [fakeAdapter(), slowFrames] });
    await toStage5(D.page, SAMPLE);
    T.eq(await ready3d(D.page), 'ready', '(d) ready');
    await D.page.evaluate(() => { window.__slow = 45; window.__slowN = 1e9; });
    const fly = (k) => D.page.evaluate((k) => { const p = PC.view3d.pose(); PC.view3d.flyTo({ target: p.target, radius: p.radius * (k % 2 ? 1.25 : 0.8), theta: p.theta + (k % 2 ? -60 : 60), phi: p.phi }, 1500); }, k);
    const rested = () => D.page.waitForFunction(() => !PC.view3d.animation() && !PC.debug.scene().frame && !PC.debug.scene().compiling, null, { timeout: 60000, polling: 50 });
    let k = 0;
    for (; k < 6 && (await info(D.page)).stats.fxOff === 0; k++) { await fly(k); await rested(); await D.page.waitForTimeout(400); }
    const d1 = await info(D.page);
    T.eq([d1.stats.fxOff, d1.effects, d1.sw, d1.tier, d1.retiers, d1.stats.downgrades], [1, false, false, 'ultra', 0, 0], '(d) first slow result: the Effects off (the switch follows), still ultra');
    for (; k < 12 && (await info(D.page)).stats.downgrades === 0; k++) { await fly(k); await rested(); await D.page.waitForTimeout(400); }
    await rested();
    const d2 = await info(D.page);
    T.eq([d2.stats.fxOff, d2.stats.downgrades, d2.tier, d2.effects], [1, 1, 'full', false], '(d) still slow: then the downgrade to full');
    await D.page.evaluate(() => { window.__slow = 0; });
    T.none(D.problems(), '(d) no errors');
    await ctx.close();
  }
} finally { await browser.close(); await srv.close(); X.stop(); }
console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(T.done() ? 1 : 0);
