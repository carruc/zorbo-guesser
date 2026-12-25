/* Where Were We? — deterministic photo masking & reveal.
 * Plain script: attaches window.PhotoMask in the browser,
 * and module.exports when required in Node (the pure helpers
 * hashStringToSeed / mulberry32 / generateMaskRects need no DOM). */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.PhotoMask = api;
  }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  var DEFAULT_MASK_COLOR = '#090a0d';

  /* FNV-1a 32-bit string hash -> uint32 seed. */
  function hashStringToSeed(str) {
    str = String(str == null ? '' : str);
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /* mulberry32 PRNG: small, fast, deterministic. Returns function -> [0, 1). */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  /* Generate opaque rectangular mask patches covering ~maskPercent% of a
   * w x h area. Deterministic for a given seedStr.
   * Returns { rects: [{x, y, w, h}] (px), coverage: 0..1 }.
   * maskPercent is clamped to [1, 99] when > 0, so a masked photo is never
   * accidentally 0% or 100% covered. */
  function generateMaskRects(width, height, maskPercent, seedStr) {
    var W = Math.max(1, Number(width) || 1);
    var H = Math.max(1, Number(height) || 1);
    var pct = Number(maskPercent);
    if (!isFinite(pct) || pct <= 0) return { rects: [], coverage: 0 };
    var eff = clamp(pct, 1, 99);
    var area = W * H;
    var target = (eff / 100) * area;
    var rng = mulberry32(hashStringToSeed(seedStr));

    function rand(lo, hi) { return lo + rng() * (hi - lo); }

    // Coarse occupancy grid so measured coverage stays accurate despite overlap.
    var GX = 48, GY = 48;
    var occ = new Uint8Array(GX * GY);
    var cellArea = (W / GX) * (H / GY);
    var covered = 0;
    var rects = [];

    function addRect(x, y, w, h) {
      if (x < 0) { w += x; x = 0; }
      if (y < 0) { h += y; y = 0; }
      if (x + w > W) w = W - x;
      if (y + h > H) h = H - y;
      if (w <= 0 || h <= 0) return;
      // Never let a single patch blow past the remaining coverage budget,
      // so the total stays close to the requested percentage.
      var remaining = target - covered;
      if (remaining <= 0) return;
      var area0 = w * h;
      if (area0 > remaining) {
        var f = Math.sqrt(remaining / area0);
        w *= f;
        h *= f;
      }
      rects.push({ x: x, y: y, w: w, h: h });
      var gx0 = clamp(Math.floor((x / W) * GX), 0, GX);
      var gx1 = clamp(Math.ceil(((x + w) / W) * GX), 0, GX);
      var gy0 = clamp(Math.floor((y / H) * GY), 0, GY);
      var gy1 = clamp(Math.ceil(((y + h) / H) * GY), 0, GY);
      for (var gy = gy0; gy < gy1; gy++) {
        for (var gx = gx0; gx < gx1; gx++) {
          var idx = gy * GX + gx;
          if (!occ[idx]) {
            occ[idx] = 1;
            covered += cellArea;
          }
        }
      }
    }

    var t = eff / 100; // 0..1 progress through the mask progression

    // Organic clustered patches (bigger clusters early, small windows late).
    var nClusters = clamp(Math.round(2 + eff / 14), 2, 9);
    var baseWFrac = 0.34 - 0.22 * t; // fraction of W, shrinks as pct grows
    var baseHFrac = 0.30 - 0.20 * t; // fraction of H
    for (var c = 0; c < nClusters; c++) {
      var cx = rand(0, W);
      var cy = rand(0, H);
      var nRects = 1 + Math.floor(rng() * 3);
      for (var j = 0; j < nRects; j++) {
        var w = W * rand(0.05, baseWFrac);
        var h = H * rand(0.05, baseHFrac);
        var x = cx + rand(-0.15, 0.15) * W - w / 2;
        var y = cy + rand(-0.15, 0.15) * H - h / 2;
        addRect(x, y, w, h);
      }
    }

    // Top-up with small random patches until the target coverage is reached.
    var maxWFrac = Math.max(0.03, 0.10 - 0.06 * t);
    var maxHFrac = Math.max(0.03, 0.09 - 0.05 * t);
    var attempts = 0;
    while (covered < target && attempts < 800) {
      attempts++;
      addRect(
        rand(0, W),
        rand(0, H),
        W * rand(0.02, maxWFrac),
        H * rand(0.02, maxHFrac)
      );
    }

    // Safety net: fill any remaining uncovered grid cells (in random order)
    // so the requested percentage is always reached when maskPercent > 0.
    if (covered < target) {
      var cells = [];
      for (var idx = 0; idx < GX * GY; idx++) {
        if (!occ[idx]) cells.push(idx);
      }
      for (var s = cells.length - 1; s > 0; s--) {
        var q = Math.floor(rng() * (s + 1));
        var tmpCell = cells[s];
        cells[s] = cells[q];
        cells[q] = tmpCell;
      }
      for (var ci = 0; ci < cells.length && covered < target; ci++) {
        var idxx = cells[ci];
        var gy = Math.floor(idxx / GX);
        var gx = idxx % GX;
        addRect((gx / GX) * W, (gy / GY) * H, W / GX, H / GY);
      }
    }

    return { rects: rects, coverage: covered / area };
  }

  function imageNaturalSize(img) {
    var w = (img && (img.naturalWidth || img.width)) || 0;
    var h = (img && (img.naturalHeight || img.height)) || 0;
    if (!w || !h) { w = 800; h = 600; } // e.g. SVG without intrinsic size
    return { w: w, h: h };
  }

  /* Draw img "cover"-style (aspect preserved, centered, overflow cropped). */
  function drawImageCover(ctx, img, w, h) {
    var n = imageNaturalSize(img);
    var scale = Math.max(w / n.w, h / n.h);
    var dw = n.w * scale;
    var dh = n.h * scale;
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  function getDisplaySize(canvas, img) {
    var w = canvas.clientWidth;
    var h = canvas.clientHeight;
    if (!w || !h) {
      // Hidden canvas: fall back to the image's natural size (capped).
      var n = imageNaturalSize(img);
      w = Math.min(n.w, 1200);
      h = Math.min(n.h, 900);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
    }
    return { w: w, h: h };
  }

  /* Draw the photo onto the canvas (HiDPI-aware) and paint opaque mask
   * rectangles covering ~maskPercent% of the area. The base image and mask
   * are kept as offscreen layers so revealPhoto() can animate the reveal. */
  function drawMaskedPhoto(canvas, img, maskPercent, seedStr, options) {
    if (!canvas || !canvas.getContext) throw new Error('drawMaskedPhoto: canvas required');
    if (!img) throw new Error('drawMaskedPhoto: img required');
    options = options || {};
    var maskColor = options.maskColor || DEFAULT_MASK_COLOR;
    var dpr = options.dpr || (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    var size = getDisplaySize(canvas, img);
    var w = size.w;
    var h = size.h;

    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));

    // Base layer: the full photo at device resolution.
    var base = document.createElement('canvas');
    base.width = canvas.width;
    base.height = canvas.height;
    var bctx = base.getContext('2d');
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawImageCover(bctx, img, w, h);

    // Mask layer: transparent, with opaque patches aligned to device pixels
    // so edges stay perfectly crisp on HiDPI displays.
    var mask = document.createElement('canvas');
    mask.width = canvas.width;
    mask.height = canvas.height;
    var mctx = mask.getContext('2d');
    mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mctx.fillStyle = maskColor;
    var gen = generateMaskRects(w, h, maskPercent, seedStr);
    for (var i = 0; i < gen.rects.length; i++) {
      var r = gen.rects[i];
      var x1 = Math.round(r.x * dpr) / dpr;
      var y1 = Math.round(r.y * dpr) / dpr;
      var x2 = Math.round((r.x + r.w) * dpr) / dpr;
      var y2 = Math.round((r.y + r.h) * dpr) / dpr;
      mctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    }

    // Composite onto the visible canvas.
    var ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);
    ctx.drawImage(mask, 0, 0);

    canvas.__photoMaskState = { base: base, mask: mask, dpr: dpr, w: w, h: h };
    return canvas;
  }

  function nowMs() {
    return (typeof performance !== 'undefined' && performance.now)
      ? performance.now()
      : Date.now();
  }

  /* Smoothly fade the black mask out to reveal the full photo.
   * Returns a Promise that resolves when the animation finishes. */
  function revealPhoto(canvas, img, durationMs) {
    if (typeof durationMs !== 'number' || !isFinite(durationMs)) durationMs = 900;
    var state = canvas.__photoMaskState;
    if (!state) {
      // Nothing masked here — just draw the plain photo.
      drawMaskedPhoto(canvas, img, 0, 'reveal');
      return Promise.resolve();
    }
    return new Promise(function (resolve) {
      function finish() {
        var ctx = canvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(state.base, 0, 0);
        canvas.__photoMaskState = null;
        resolve();
      }
      if (durationMs <= 0 || typeof requestAnimationFrame === 'undefined') {
        finish();
        return;
      }
      var start = null;
      function frame(ts) {
        // Abort if the canvas was redrawn (new mask state) mid-animation.
        if (canvas.__photoMaskState !== state) { resolve(); return; }
        if (start === null) start = ts;
        var t = clamp((ts - start) / durationMs, 0, 1);
        var e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // easeInOutCubic
        var ctx = canvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(state.base, 0, 0);
        if (e < 1) {
          ctx.globalAlpha = 1 - e;
          ctx.drawImage(state.mask, 0, 0);
          ctx.globalAlpha = 1;
        }
        if (t < 1) {
          requestAnimationFrame(frame);
        } else {
          finish();
        }
      }
      requestAnimationFrame(frame);
    });
  }

  return {
    hashStringToSeed: hashStringToSeed,
    mulberry32: mulberry32,
    generateMaskRects: generateMaskRects,
    drawMaskedPhoto: drawMaskedPhoto,
    revealPhoto: revealPhoto,
    DEFAULT_MASK_COLOR: DEFAULT_MASK_COLOR
  };
});
