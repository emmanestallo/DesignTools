'use strict';
// Pure math of the waveform viewer (no DOM; also loads in node for tests/wave_math_test.js):
// trace colour slots, axis ticks (linear, log, minor), engineering-notation axis labels, value lookup,
// window statistics over non-uniformly sampled data, and the per-pixel-column decimation of large traces.

const PlotMath = (() => {
  // ------------------------------------------------------------ colour slots
  // dataviz reference palette, same 8 hues stepped for each surface (validated against #141414 and #FFFFFF)
  const PALETTE = {
    dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
    light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
  };
  const NSLOT = 8;
  const DASH = { solid: [], dashed: [6, 3], dotted: [1.5, 2.5] };
  const slotColor = (slot, dark) => PALETTE[dark ? 'dark' : 'light'][((slot % NSLOT) + NSLOT) % NSLOT];
  // traces 1-8 solid, 9-16 dashed, 17-24 dotted: identity never rests on colour alone
  const slotStyle = (slot) => ['solid', 'dashed', 'dotted'][Math.floor(Math.max(0, slot) / NSLOT) % 3];
  const slotDash = (slot) => DASH[slotStyle(slot)];
  function lowestFreeSlot(used) {
    const u = used instanceof Set ? used : new Set(used);
    let s = 0;
    while (u.has(s)) s++;
    return s;
  }

  // ------------------------------------------------------------ numbers
  const PREFIX = { 12: 'T', 9: 'G', 6: 'M', 3: 'k', 0: '', '-3': 'm', '-6': 'µ', '-9': 'n', '-12': 'p', '-15': 'f', '-18': 'a' };
  const NOPREFIX = new Set(['dB', '°', '%']);
  const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
  const sup = (n) => String(n).split('').map((c) => SUP[c] || c).join('');
  const eng = (m) => Math.max(-18, Math.min(12, Math.floor(Math.log10(m) / 3) * 3));
  // 1.234e-9 -> "1.234 n" + unit (the same rule as fmtSI in shared/ui.js, which needs a window)
  function fmtSI(v, unit = '', digits = 4) {
    if (v == null || Number.isNaN(v)) return '—';
    if (!Number.isFinite(v)) return v > 0 ? '∞' : '-∞';
    if (v === 0) return '0' + (unit ? ' ' + unit : '');
    if (Math.abs(v) < 0.9999995e-18) return v.toExponential(digits - 1) + (unit ? ' ' + unit : '');   // below atto: no prefix
    let e = eng(Math.abs(v) * 1.0000005);
    let x = parseFloat((v / 10 ** e).toPrecision(digits));
    if (Math.abs(x) >= 1000 && e < 12) { e += 3; x = parseFloat((v / 10 ** e).toPrecision(digits)); }
    const p = PREFIX[e];
    return x + (p || unit ? ' ' : '') + p + unit;
  }
  // dB, degrees and %: fixed decimals by magnitude (at most 3), no prefix; |v| < 0.0005 prints as 0
  function fmtFixed(v, unit) {
    const a = Math.abs(v);
    if (a < 0.0005) return `0 ${unit}`;
    const s = v.toFixed(a >= 1000 ? 0 : a >= 100 ? 1 : a >= 10 ? 2 : 3);
    return `${s} ${unit}`;
  }
  // readouts: SI prefix with significant digits; dB and degrees as fixed decimals
  function fmtVal(v, unit = '', digits = 5) {
    if (v == null || !Number.isFinite(v)) return Number.isNaN(v) || v == null ? '—' : fmtSI(v, unit, digits);
    if (NOPREFIX.has(unit)) return fmtFixed(v, unit);
    return fmtSI(v, unit, digits);
  }
  // compact per-tick SI label of log axes: 1k 10k 100k 1M (unit goes in the axis title)
  function siTick(v) {
    if (v === 0) return '0';
    const e = eng(Math.abs(v) * 1.0000005);
    return parseFloat((v / 10 ** e).toPrecision(3)) + PREFIX[e];
  }
  // decimals needed to print multiples of step without losing digits (step = {1, 2, 2.5, 5} x 10^k)
  function decimalsFor(step) {
    if (!(step > 0) || !Number.isFinite(step)) return 0;
    for (let d = 0; d <= 15; d++) { const x = step * 10 ** d; if (Math.abs(x - Math.round(x)) < 1e-6 * Math.max(1, x)) return d; }
    return 15;
  }

  // ------------------------------------------------------------ ticks
  function niceStep(span, maxTicks) {
    const raw = span / Math.max(1, maxTicks);
    const p = 10 ** Math.floor(Math.log10(raw));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw * (1 - 1e-9)) return m * p;
    return 10 * p;
  }
  // ticks at integer multiples of a nice step (0 is exactly 0; no accumulated rounding)
  function linTicks(a, b, maxTicks = 6) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return { step: 0, ticks: [] };
    if (b < a) [a, b] = [b, a];
    if (!(b > a)) return { step: 0, ticks: [a] };
    // a finer step when the nice one leaves fewer than two ticks in view (short strips)
    let step = niceStep(b - a, maxTicks), k0, k1;
    for (let n = maxTicks; ; n++) {
      step = niceStep(b - a, n);
      k0 = Math.ceil(a / step - 1e-9); k1 = Math.floor(b / step + 1e-9);
      if (k1 > k0 || n > maxTicks + 6) break;
    }
    const ticks = [];
    for (let k = k0; k <= k1 && ticks.length < 1000; k++) ticks.push(k === 0 ? 0 : parseFloat((k * step).toPrecision(14)));
    return { step, ticks };
  }
  // minor ticks between majors: steps of 1 -> 5 parts, 2 -> 4, 2.5 -> 5, 5 -> 5
  function minorTicks(a, b, step) {
    if (!(step > 0) || !(b > a)) return [];
    const m = Math.round(step / 10 ** Math.floor(Math.log10(step) + 1e-9) * 10) / 10;
    const ms = step / (m === 2 ? 4 : 5);
    const out = [];
    const k0 = Math.ceil(a / ms - 1e-9), k1 = Math.floor(b / ms + 1e-9);
    if (k1 - k0 > 2000) return out;
    for (let k = k0; k <= k1; k++) {
      const v = k * ms;
      if (Math.abs(v / step - Math.round(v / step)) > 1e-6) out.push(v);
    }
    return out;
  }
  // log axis: decades as majors, 2..9 as minors; labels thinned to the space per decade
  function logTicks(a, b, pxPerDecade = 100) {
    const major = [], minor = [];
    if (!(a > 0) || !(b > a)) return { major, minor, labels: [] };
    const d0 = Math.floor(Math.log10(a) + 1e-9), d1 = Math.ceil(Math.log10(b) - 1e-9);
    const every = pxPerDecade >= 34 ? 1 : pxPerDecade >= 17 ? 2 : pxPerDecade >= 9 ? 5 : 10;
    const in_ = (v) => v >= a * (1 - 1e-9) && v <= b * (1 + 1e-9);
    for (let d = d0; d <= d1; d++) {
      const v = 10 ** d;
      if (in_(v)) major.push(v);
      if (pxPerDecade >= 24) for (let m = 2; m <= 9; m++) { const w = m * 10 ** d; if (in_(w)) minor.push(w); }
    }
    let labels = major.filter((v) => Math.round(Math.log10(v)) % every === 0);
    // wide decades: label 2 and 5 too; under two decades in view: label the minors that fit
    if (pxPerDecade >= 180) labels = labels.concat(minor.filter((v) => /^[25]/.test(v.toPrecision(1)))).sort((p, q) => p - q);
    if (labels.length < 2) labels = major.concat(minor).sort((p, q) => p - q).filter((v, i, arr) => pxPerDecade >= 300 || /^[125]/.test(v.toPrecision(1)) || arr.length < 4);
    return { major, minor, labels };
  }

  // ------------------------------------------------------------ axis labels
  // One SI prefix per axis, chosen from the visible range; decimals from the tick step so adjacent labels differ.
  // -> { scale, prefix, decimals, step, ticks, fmt(v), unitLabel }
  function linAxis(a, b, unit = '', maxTicks = 6) {
    const { step, ticks } = linTicks(a, b, maxTicks);
    const m = Math.max(Math.abs(a), Math.abs(b));
    const e = NOPREFIX.has(unit) || !(m > 0) || !Number.isFinite(m) ? 0 : eng(m * 1.0000005);
    const scale = 10 ** e;
    let decimals = step > 0 ? decimalsFor(parseFloat((step / scale).toPrecision(12))) : 0;
    if (!(step > 0)) {     // zero-width range: enough digits to show the value
      const v = Math.abs(a / scale);
      decimals = v > 0 ? Math.max(0, Math.min(12, 4 - Math.floor(Math.log10(v)))) : 0;
    }
    const prefix = PREFIX[e];
    const fmt = (v) => { const s = (v / scale).toFixed(decimals); return /^-0(\.0*)?$/.test(s) ? s.slice(1) : s; };
    const unitLabel = unit ? prefix + unit : (e ? '×10' + sup(e) : '');
    return { scale, prefix, decimals, step, ticks, fmt, unitLabel };
  }
  const QUANTITY = { V: 'voltage', A: 'current', dB: 'magnitude', '°': 'phase', '%': 'ratio', 'V/√Hz': 'noise', 'A/√Hz': 'noise', Hz: 'frequency', s: 'time', '°C': 'temperature',
    'Ω': 'impedance', S: 'admittance', H: 'inductance', F: 'capacitance' };
  // axis title "quantity (unit)"; units: the list of trace units on the axis
  function axisTitle(units, unitLabel, quantity = null) {
    const u = [...new Set(units.filter((x) => x != null))];
    if (u.length > 1) return 'mixed units: ' + u.map((x) => x || '—').join(', ');
    const q = quantity || QUANTITY[u[0]] || 'value';
    return unitLabel ? `${q} (${unitLabel})` : q;
  }

  // ------------------------------------------------------------ lookup
  // Monotone x in either direction: a sweep run downwards (dc v1 1.8 0 -0.01) has decreasing x. The lookups
  // below work on an ascending view, made once per array (reversed copies cached by array identity).
  const REV = new WeakMap();
  const rev = (arr) => { let r = REV.get(arr); if (!r) { r = arr.slice().reverse(); REV.set(arr, r); } return r; };
  const ascending = (x, y) => (x.length > 1 && x[0] > x[x.length - 1] ? [rev(x), y ? rev(y) : y] : [x, y]);
  // the monotonic runs of an abscissa as index ranges [a, b): one for an ordinary sweep (either direction); a nested DC
  // sweep (each value of an outer source runs the inner sweep again) restarts where x steps back against the direction of
  // its first run. Typed arrays (subarray-able)
  function sweepSegments(x) {
    const n = x.length;
    if (n < 3) return [[0, n]];
    let dir = 0;
    for (let i = 1; i < n && !dir; i++) dir = Math.sign(x[i] - x[i - 1]);
    if (!dir) return [[0, n]];
    const out = [];
    let a = 0;
    for (let i = 1; i < n; i++) if (Math.sign(x[i] - x[i - 1]) === -dir) { out.push([a, i]); a = i; }
    out.push([a, n]);
    return out;
  }
  // first index with x[i] >= v (x ascending)
  function lowerBound(x, v) { let lo = 0, hi = x.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x[m] < v) lo = m + 1; else hi = m; } return lo; }
  // first index with x[i] > v
  function upperBound(x, v) { let lo = 0, hi = x.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x[m] <= v) lo = m + 1; else hi = m; } return lo; }
  // linear interpolation at xv, O(log n); NaN outside the data (no extrapolation)
  function valueAt(x, y, xv) {
    [x, y] = ascending(x, y);
    const n = x.length;
    if (!n || !Number.isFinite(xv) || xv < x[0] || xv > x[n - 1]) return NaN;
    const i = lowerBound(x, xv);
    if (x[i] === xv) return y[i];
    const lo = i - 1, hi = i;
    return y[lo] + ((xv - x[lo]) / (x[hi] - x[lo])) * (y[hi] - y[lo]);
  }
  // samples to draw for the window [x0, x1]: one beyond each edge so lines reach the frame (indices of the
  // ascending view: use with ascending(x, y))
  function indexRange(x, x0, x1) {
    [x] = ascending(x, null);
    const n = x.length;
    if (!n) return [0, -1];
    return [Math.max(0, lowerBound(x, x0) - 1), Math.min(n - 1, upperBound(x, x1))];
  }

  // Statistics of y(x) over [x0, x1] for non-uniform samples, O(log n + k):
  // the edges are linearly interpolated; mean = (1/L)·∫y dx (trapezoid), rms = sqrt((1/L)·∫y² dx) with
  // ∫y² over a linear segment of length d and end values a, b = d·(a² + ab + b²)/3 (exact, unlike the
  // trapezoid of y²). Segments with a non-finite end are skipped (and their length too).
  // -> null (empty window) | { n, min, max, pp, mean, rms, x0, x1 }
  function windowStats(x, y, x0, x1) {
    [x, y] = ascending(x, y);
    const n = x.length;
    if (!n || !(x1 >= x0)) return null;
    const a = Math.max(x0, x[0]), b = Math.min(x1, x[n - 1]);
    if (!(b >= a)) return null;
    let min = Infinity, max = -Infinity, cnt = 0;
    let s1 = 0, s2 = 0, L = 0;
    let px = NaN, py = NaN;
    const add = (xv, yv) => {
      if (Number.isFinite(yv)) {
        cnt++;
        if (yv < min) min = yv;
        if (yv > max) max = yv;
        if (Number.isFinite(py)) { const d = xv - px; if (d > 0) { s1 += d * (py + yv) / 2; s2 += d * (py * py + py * yv + yv * yv) / 3; L += d; } }
      }
      px = xv; py = yv;
    };
    const i0 = upperBound(x, a), i1 = lowerBound(x, b);     // strictly inside (a, b)
    add(a, valueAt(x, y, a));
    for (let i = i0; i < i1; i++) add(x[i], y[i]);
    if (b > a) add(b, valueAt(x, y, b));
    if (!cnt) return null;
    let mean, rms;
    if (L > 0) { mean = s1 / L; rms = Math.sqrt(Math.max(0, s2 / L)); }
    else { mean = (min + max) / 2; rms = Math.sqrt((min * min + max * max) / 2); }    // a single point
    return { n: cnt, min, max, pp: max - min, mean, rms, x0: a, x1: b };
  }

  // ------------------------------------------------------------ decimation
  // Polyline points (px, py pairs, NaN pair = pen up) of samples i0..i1 mapped by X, Y. Above two samples per
  // pixel column it keeps, per column, the first, min, max and last sample in index order (M4): the drawn
  // envelope is exact at any zoom and the cost is O(i1 - i0). ok(i) rejects samples (non-finite, log <= 0).
  function polyline(x, y, i0, i1, X, Y, width, ok) {
    const out = [];
    const brk = () => { if (out.length && !Number.isNaN(out[out.length - 1])) out.push(NaN, NaN); };
    if (i1 - i0 + 1 <= width * 2) {
      for (let i = i0; i <= i1; i++) { if (ok(i)) out.push(X(x[i]), Y(y[i])); else brk(); }
      return out;
    }
    let col = NaN, iF = -1, iMn = -1, iMx = -1, iL = -1;
    const flush = () => {
      if (iF < 0) return;
      const idx = [iF, iMn, iMx, iL].filter((v, j, arr) => arr.indexOf(v) === j).sort((p, q) => p - q);
      for (const i of idx) out.push(X(x[i]), Y(y[i]));
      iF = -1;
    };
    for (let i = i0; i <= i1; i++) {
      if (!ok(i)) { flush(); brk(); col = NaN; continue; }
      const c = Math.floor(X(x[i]));
      if (c !== col) { flush(); col = c; iF = iMn = iMx = iL = i; }
      else { if (y[i] < y[iMn]) iMn = i; if (y[i] > y[iMx]) iMx = i; iL = i; }
    }
    flush();
    return out;
  }
  // envelope of a whole trace in w columns over [x0, x1] (navigator): per column [min, max], NaN if empty
  function envelope(x, y, w, X) {
    const mn = new Float64Array(w).fill(NaN), mx = new Float64Array(w).fill(NaN);
    const eps = 1e-9 * Math.max(1, w);
    for (let i = 0; i < x.length; i++) {
      const v = y[i];
      if (!Number.isFinite(v)) continue;
      // the closed range [0, w]: a sample on the right edge (X = w, the last point of the data) belongs to the last
      // column, not outside (a three-point sweep drew only up to its middle point)
      const p = X(x[i]);
      if (!(p >= -eps && p <= w + eps)) continue;
      const c = Math.min(w - 1, Math.max(0, Math.floor(p)));
      if (!(mn[c] <= v)) mn[c] = v;
      if (!(mx[c] >= v)) mx[c] = v;
    }
    return { mn, mx };
  }

  // ------------------------------------------------------------ X-Y curves (y against x, drawn in sample order)
  // Order-preserving screen-space reduction, O(n): a sample closer than r px to the last kept one is skipped,
  // so every skipped sample lies within r of a kept vertex (the reduced polyline stays within r of the full
  // one). When a run of skipped samples reverses direction in x (or y), its extreme samples in x (or y) are kept,
  // so turning points survive exactly. -> { pts: [px, py, ...] (NaN pair = pen up), idx: [sample index | -1] }
  function xyPolyline(x, y, X, Y, ok, r = 0.5) {
    const pts = [], idx = [];
    const n = Math.min(x.length, y.length);
    let have = false, ax = 0, ay = 0, px = 0, py = 0, dirX = 0, dirY = 0, revX = false, revY = false;
    let run = 0, iMinX = -1, iMaxX = -1, iMinY = -1, iMaxY = -1, mnX = 0, mxX = 0, mnY = 0, mxY = 0, last = -1;
    const emit = (i, sx, sy) => { pts.push(sx, sy); idx.push(i); };
    const flush = () => {
      if (!run) return;
      const keep = [];
      if (revX) keep.push(iMinX, iMaxX);
      if (revY) keep.push(iMinY, iMaxY);
      for (const i of [...new Set(keep)].sort((p, q) => p - q)) emit(i, X(x[i]), Y(y[i]));
      run = 0;
    };
    for (let i = 0; i < n; i++) {
      if (!ok(i)) {
        if (have) { flush(); if (last >= 0 && idx[idx.length - 1] !== last) emit(last, X(x[last]), Y(y[last])); pts.push(NaN, NaN); idx.push(-1); }
        have = false; continue;
      }
      const sx = X(x[i]), sy = Y(y[i]);
      last = i;
      if (!have) { emit(i, sx, sy); have = true; ax = px = sx; ay = py = sy; dirX = dirY = 0; revX = revY = false; run = 0; continue; }
      const dx = sx - px, dy = sy - py;
      if (dx) { const sg = dx > 0 ? 1 : -1; if (dirX && sg !== dirX) revX = true; dirX = sg; }
      if (dy) { const sg = dy > 0 ? 1 : -1; if (dirY && sg !== dirY) revY = true; dirY = sg; }
      px = sx; py = sy;
      if ((sx - ax) * (sx - ax) + (sy - ay) * (sy - ay) < r * r) {
        if (!run) { iMinX = iMaxX = iMinY = iMaxY = i; mnX = mxX = sx; mnY = mxY = sy; }
        else { if (sx < mnX) { mnX = sx; iMinX = i; } if (sx > mxX) { mxX = sx; iMaxX = i; } if (sy < mnY) { mnY = sy; iMinY = i; } if (sy > mxY) { mxY = sy; iMaxY = i; } }
        run++;
        continue;
      }
      flush();
      emit(i, sx, sy);
      ax = sx; ay = sy; revX = revY = false;
    }
    if (have) { flush(); if (last >= 0 && idx[idx.length - 1] !== last) emit(last, X(x[last]), Y(y[last])); }
    return { pts, idx };
  }
  // Nearest sample to the screen point (mx, my), exact, using the reduced polyline: the nearest sample lies
  // within r of a kept vertex whose distance is at most (best vertex distance + r), so only the runs after those
  // vertices are scanned (bounded by cap). pick(i) breaks near-ties (within tol px): the lowest score wins.
  // -> { i, d } (i = -1 when nothing is drawn)
  // uniform grid over the kept vertices (built once per reduced polyline, kept on it): a query visits the cells
  // around the mouse only, so the hover cost does not grow with the length of the curve
  function vertexGrid(red, cell = 12) {
    const m = new Map();
    let c0 = Infinity, c1 = -Infinity, r0 = Infinity, r1 = -Infinity;
    for (let k = 0; k < red.idx.length; k++) {
      if (red.idx[k] < 0) continue;
      const cx = Math.floor(red.pts[2 * k] / cell), cy = Math.floor(red.pts[2 * k + 1] / cell);
      const key = cx * 1048576 + cy;
      let a = m.get(key); if (!a) { a = []; m.set(key, a); } a.push(k);
      if (cx < c0) c0 = cx; if (cx > c1) c1 = cx; if (cy < r0) r0 = cy; if (cy > r1) r1 = cy;
    }
    return { cell, m, c0, c1, r0, r1 };
  }
  // vertices within distance lim of (mx, my), or all of them when there is no grid
  function verticesNear(red, mx, my) {
    const G = red.grid;
    const cx = Math.floor(mx / G.cell), cy = Math.floor(my / G.cell);
    const ring = (R, out) => {
      for (let i = cx - R; i <= cx + R; i++) for (let j = cy - R; j <= cy + R; j++) {
        if (Math.max(Math.abs(i - cx), Math.abs(j - cy)) !== R) continue;
        const a = G.m.get(i * 1048576 + j); if (a) for (const k of a) out.push(k);
      }
    };
    const maxR = Math.max(Math.abs(cx - G.c0), Math.abs(cx - G.c1), Math.abs(cy - G.r0), Math.abs(cy - G.r1)) + 1;
    return { ring, maxR, cell: G.cell };
  }
  function nearestSample(x, y, red, X, Y, mx, my, { r = 0.5, tol = 0, pick = null, cap = 20000 } = {}) {
    const { pts, idx } = red;
    if (!red.grid) red.grid = vertexGrid(red);
    const dist = (k) => Math.hypot(pts[2 * k] - mx, pts[2 * k + 1] - my);
    // nearest vertex: rings of cells outwards until no farther ring can hold a closer one
    const { ring, maxR, cell } = verticesNear(red, mx, my);
    let dv = Infinity, R = 0;
    for (; R <= maxR; R++) {
      const ks = []; ring(R, ks);
      for (const k of ks) { const d = dist(k); if (d < dv) dv = d; }
      if (dv <= R * cell) break;
    }
    if (dv === Infinity) return { i: -1, d: Infinity };
    // every vertex within dv + r (+ tol): the nearest sample sits in the run after one of them
    const lim = dv + r + tol + 1e-9, Rmax = Math.min(maxR, Math.ceil(lim / cell) + 1);
    const ks = [];
    for (let q = 0; q <= Rmax; q++) ring(q, ks);
    ks.sort((p, q) => p - q);
    const cand = [];
    let scanned = 0;
    for (const k of ks) {
      if (scanned >= cap) break;
      const i0 = idx[k];
      const vx = pts[2 * k], vy = pts[2 * k + 1];
      if (dist(k) > lim) continue;
      // the run anchored at this vertex: the following samples while they stay within r of it
      for (let i = i0; i < x.length && scanned < cap; i++, scanned++) {
        const sx = X(x[i]), sy = Y(y[i]);
        if (!Number.isFinite(sx) || !Number.isFinite(sy) || (i > i0 && (sx - vx) * (sx - vx) + (sy - vy) * (sy - vy) >= r * r)) break;
        cand.push([i, Math.hypot(sx - mx, sy - my)]);
      }
    }
    let best = cand[0];
    for (const c of cand) if (c[1] < best[1] || (c[1] === best[1] && c[0] < best[0])) best = c;
    if (pick && tol > 0) {
      let bs = Infinity;
      for (const c of cand) if (c[1] <= best[1] + tol) { const sc = pick(c[0]); if (sc < bs) { bs = sc; best = c; } }
    }
    return { i: best[0], d: best[1] };
  }
  // Side-by-side layout of intervals kept in their given order (pills of cursors A, B, hover on an axis): starts
  // as close to the desired ones as possible (least squares), touching where they would overlap, within [lo, hi]
  // (pool-adjacent-violators over blocks, O(n)). d: desired starts in display order; w: widths. -> starts
  function packIntervals(d, w, lo, hi, gap = 0) {
    const blocks = [];
    for (let i = 0; i < d.length; i++) {
      let b = { first: i, n: 1, W: w[i], sum: d[i] };
      for (;;) {
        b.pos = Math.max(lo, Math.min(hi - b.W, b.sum / b.n));
        const p = blocks[blocks.length - 1];
        if (!p || p.pos + p.W + gap <= b.pos + 1e-9) break;
        // merge: the items of b sit after p's, so their desired block starts shift back by p's width (+ gap)
        blocks.pop();
        b = { first: p.first, n: p.n + b.n, W: p.W + gap + b.W, sum: p.sum + b.sum - b.n * (p.W + gap) };
      }
      blocks.push(b);
    }
    const out = new Array(d.length);
    for (const b of blocks) { let x = b.pos; for (let i = b.first; i < b.first + b.n; i++) { out[i] = x; x += w[i] + gap; } }
    return out;
  }
  // y statistics over the samples whose x lies in [x0, x1] (X-Y curves: x is not monotonic), O(n)
  function xyStats(x, y, x0, x1) {
    let min = Infinity, max = -Infinity, n = 0;
    for (let i = 0; i < x.length; i++) { const v = y[i]; if (x[i] >= x0 && x[i] <= x1 && Number.isFinite(v)) { n++; if (v < min) min = v; if (v > max) max = v; } }
    return n ? { n, min, max, pp: max - min } : null;
  }
  // finite min/max of an array (positive only: for log axes)
  function extent(a, positive = false) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < a.length; i++) { const v = a[i]; if (Number.isFinite(v) && (!positive || v > 0)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    return hi >= lo ? [lo, hi] : null;
  }
  // "x ; y" readout of an X-Y point
  const fmtPair = (xv, xu, yv, yu, digits = 5) => (Number.isFinite(xv) && Number.isFinite(yv) ? `${fmtVal(xv, xu, digits)} ; ${fmtVal(yv, yu, digits)}` : '—');
  // unit of a chord slope dy/dx: V/V and A/A are plain ratios, A/V is S, V/A is Ω
  function slopeUnit(yu, xu) {
    if (yu === xu) return '';
    if (yu === 'A' && xu === 'V') return 'S';
    if (yu === 'V' && xu === 'A') return 'Ω';
    if (!xu) return yu;
    return `${yu || '1'}/${xu}`;
  }
  // a plain ratio (V/V) is printed without an SI prefix: 0.5446, not 544.6 m
  function fmtSlope(dy, dx, yu, xu, digits = 4) {
    const s = dy / dx, u = slopeUnit(yu, xu);
    if (!Number.isFinite(s)) return '—';
    if (u) return fmtSI(s, u, digits);
    const a = Math.abs(s);
    return a !== 0 && (a < 1e-3 || a >= 1e6) ? s.toExponential(digits - 1) : String(parseFloat(s.toPrecision(digits)));
  }

  return { PALETTE, NSLOT, DASH, slotColor, slotStyle, slotDash, lowestFreeSlot, fmtSI, fmtVal, fmtFixed, ascending, sweepSegments, siTick, decimalsFor, niceStep, linTicks,
    minorTicks, logTicks, linAxis, axisTitle, QUANTITY, NOPREFIX, lowerBound, upperBound, valueAt, indexRange, windowStats, polyline, envelope,
    xyPolyline, nearestSample, xyStats, extent, fmtPair, slopeUnit, fmtSlope, packIntervals };
})();

if (typeof module !== 'undefined') module.exports = { PlotMath };
