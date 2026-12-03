// node tests/wave_math_test.js — checks src/wave/plotmath.js (ticks, axis labels, valueAt, window statistics,
// decimation, colour slots) against brute force and analytic values. Exit code 1 on any failure.
const { PlotMath: P } = require('../src/wave/plotmath.js');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const close = (a, b, rel, name) => ok(Math.abs(a - b) <= rel * Math.max(Math.abs(b), 1e-300), name, `got ${a}, want ${b} (rel ${rel})`);
const show = (name, v) => console.log(name.padEnd(40), typeof v === 'string' ? v : JSON.stringify(v));
// deterministic random numbers (mulberry32)
let seed = 12345;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// ---------------------------------------------------------------- ticks
for (const [a, b, n] of [[0, 20e-9, 6], [1.05e-9, 1.0504e-9, 5], [-400e-6, 50e-6, 6], [0, 1.8, 5], [-0.3, 0.7, 8], [-1e-12, 3e-12, 4], [0.1, 0.1000001, 3], [-5, -1, 4]]) {
  const { step, ticks } = P.linTicks(a, b, n);
  ok(ticks.length >= 2 && ticks.length <= n + 1, `linTicks count [${a}, ${b}] max ${n}`, ticks.length);
  ok(new Set(ticks).size === ticks.length, `linTicks no duplicates [${a}, ${b}]`);
  ok(ticks.every((t) => t >= a - step * 1e-6 && t <= b + step * 1e-6), `linTicks inside [${a}, ${b}]`);
  ok(ticks.every((t, i) => !i || Math.abs(t - ticks[i - 1] - step) < step * 1e-6), `linTicks evenly spaced [${a}, ${b}]`);
  if (a <= 0 && b >= 0) ok(ticks.includes(0) && Object.is(ticks[ticks.indexOf(0)], 0), `linTicks includes exact 0 [${a}, ${b}]`, JSON.stringify(ticks));
}
ok(P.linTicks(3, 3, 5).ticks.length === 1, 'linTicks zero-width range -> one tick');
ok(P.linTicks(-0.108, 1.908, 2).ticks.length >= 2, 'linTicks keeps two ticks on short axes', JSON.stringify(P.linTicks(-0.108, 1.908, 2).ticks));
ok(P.linTicks(NaN, 1, 5).ticks.length === 0, 'linTicks non-finite -> none');
{
  const mn = P.minorTicks(0, 10, 2);
  ok(mn.length === 15 && !mn.some((v) => Math.abs(v / 2 - Math.round(v / 2)) < 1e-9), 'minorTicks step 2 -> quarters, no majors', JSON.stringify(mn));
  ok(P.minorTicks(0, 1, 0.25).length === 16, 'minorTicks step 2.5 -> fifths');
}
{
  const lt = P.logTicks(1, 10e9, 60);
  ok(lt.major.length === 11 && lt.major[0] === 1 && Math.abs(lt.major[10] - 1e10) < 1, 'logTicks 1 Hz..10 GHz: 11 decades', lt.major.length);
  ok(lt.minor.length === 80, 'logTicks minors 2..9 per decade', lt.minor.length);
  ok(lt.labels.length === 11, 'logTicks labels every decade at 60 px/decade', lt.labels.length);
  ok(P.logTicks(1, 10e9, 12).labels.length < 11, 'logTicks labels thinned at 12 px/decade');
  const nar = P.logTicks(2e6, 8e6, 600);
  ok(nar.labels.length >= 2, 'logTicks inside one decade still labels', JSON.stringify(nar.labels));
  show('log labels 1..10G', lt.labels.map(P.siTick).join(' '));
}

// ---------------------------------------------------------------- axis prefix and decimals
const axis = (a, b, unit, n = 6) => { const x = P.linAxis(a, b, unit, n); return { unit: x.unitLabel, labels: x.ticks.map(x.fmt) }; };
{
  const t = axis(0, 20e-9, 's', 10); show('0..20 ns', t);
  ok(t.unit === 'ns' && t.labels.join(' ') === '0 2 4 6 8 10 12 14 16 18 20', '0..20 ns labels');
  const z = axis(1.05e-9, 1.0504e-9, 's', 5); show('1.0500..1.0504 ns', z);
  ok(z.unit === 'ns' && z.labels.join(' ') === '1.0500 1.0501 1.0502 1.0503 1.0504', 'deep zoom labels distinct');
  const i = axis(-400e-6, 50e-6, 'A', 6); show('-400 uA..50 uA', i);
  ok(i.unit === 'µA' && i.labels[0] === '-400' && i.labels.includes('0'), '-400..50 uA labels');
  const v = axis(0, 1.8, 'V', 5); show('0..1.8 V', v);
  ok(v.unit === 'V' && v.labels.join(' ') === '0.0 0.5 1.0 1.5', '0..1.8 V labels');
  const db = axis(-62, 3, 'dB', 7); show('-62..3 dB', db);
  ok(db.unit === 'dB' && db.labels.includes('-60') && db.labels.includes('0'), 'dB never prefixed');
  const kdb = axis(-2000, 3000, 'dB', 5);
  ok(kdb.unit === 'dB' && kdb.labels.includes('2000'), 'dB thousands stay unprefixed', JSON.stringify(kdb));
  const ph = axis(-90, 0, '°', 9); ok(ph.unit === '°' && ph.labels.includes('-90'), 'degrees never prefixed');
  const zc = axis(-0.03, 0.07, 'V', 6); show('-30 mV..70 mV', zc);
  ok(zc.unit === 'mV' && zc.labels.includes('0') && !zc.labels.includes('-0'), 'range crossing zero');
  const zw = P.linAxis(1.234e-3, 1.234e-3, 'V', 5); show('zero-width 1.234 mV', { unit: zw.unitLabel, labels: zw.ticks.map(zw.fmt) });
  ok(zw.ticks.length === 1 && zw.unitLabel === 'mV' && zw.fmt(zw.ticks[0]) === '1.2340', 'zero-width range');
  const z0 = P.linAxis(0, 0, 'V', 5); ok(z0.ticks.length === 1 && z0.fmt(0) === '0', 'zero-width at 0');
  const ul = P.linAxis(0, 0.002, '', 4); ok(ul.unitLabel === '×10⁻³', 'unitless prefix as power of ten', ul.unitLabel);
  show('1 Hz..10 GHz log', P.logTicks(1, 1e10, 60).labels.map(P.siTick).join(' ') + '  (title frequency (Hz))');
  ok(P.siTick(1e3) === '1k' && P.siTick(1e6) === '1M' && P.siTick(100e3) === '100k' && P.siTick(1e-12) === '1p', 'siTick');
  const titles = [P.axisTitle(['V', 'V'], 'mV'), P.axisTitle(['A'], 'mA'), P.axisTitle(['dB'], 'dB'), P.axisTitle(['°'], '°'), P.axisTitle(['V/√Hz'], 'V/√Hz'), P.axisTitle(['V', 'A'], 'mV'), P.axisTitle([''], '×10⁻³')];
  show('axis titles', titles.join(' | '));
  ok(JSON.stringify(titles) === JSON.stringify(['voltage (mV)', 'current (mA)', 'magnitude (dB)', 'phase (°)', 'noise (V/√Hz)', 'mixed units: V, A', 'value (×10⁻³)']), 'axis titles name the quantity');
  ok(P.fmtVal(1.5e-9, 's', 4) === '1.5 ns' && P.fmtVal(NaN, 'V') === '—' && P.fmtVal(-1.782e-3, 'A', 4) === '-1.782 mA', 'fmtVal SI');
  // dB and degrees: fixed decimals by magnitude (at most 3), |v| < 0.0005 -> 0, whatever the digits asked for
  const fx = [[-3.0103, 'dB', '-3.010 dB'], [-0.000042863, 'dB', '0 dB'], [0.0004999, '°', '0 °'], [0.0005, 'dB', '0.001 dB'], [-12.3456, 'dB', '-12.35 dB'],
    [-178.06, '°', '-178.1 °'], [-1234.5, 'dB', '-1235 dB'], [45, '°', '45.00 °'], [-89.818, '°', '-89.82 °'], [9.9996, 'dB', '10.000 dB']];
  for (const d of [4, 5, 6]) for (const [v, u, want] of fx) ok(P.fmtVal(v, u, d) === want, `fmtVal(${v}, ${u}, ${d}) = ${want}`, P.fmtVal(v, u, d));
  show('dB/° readouts', fx.map(([v, u]) => P.fmtVal(v, u)).join(' | '));
  ok(P.fmtSI(999.9999e-9, 's', 4) === '1 µs', 'fmtSI rounding across a prefix', P.fmtSI(999.9999e-9, 's', 4));
  ok(P.fmtSI(1.9675e-27, 'A', 5) === '1.9675e-27 A' && P.fmtSI(1.5e-18, 'A', 3) === '1.5 aA', 'fmtSI below the atto prefix', P.fmtSI(1.9675e-27, 'A', 5));
}

// ---------------------------------------------------------------- valueAt vs brute force
{
  const n = 500, x = new Float64Array(n), y = new Float64Array(n);
  let t = 0;
  for (let i = 0; i < n; i++) { t += 0.001 + rnd() * rnd() * 0.5; x[i] = t; y[i] = Math.sin(t * 3) + rnd(); }
  const brute = (xv) => { if (xv < x[0] || xv > x[n - 1]) return NaN; for (let i = 0; i < n - 1; i++) if (xv >= x[i] && xv <= x[i + 1]) return x[i + 1] === x[i] ? y[i] : y[i] + (xv - x[i]) / (x[i + 1] - x[i]) * (y[i + 1] - y[i]); return y[n - 1]; };
  let worst = 0;
  for (let k = 0; k < 2000; k++) {
    const xv = x[0] - 1 + rnd() * (x[n - 1] - x[0] + 2);
    const a = P.valueAt(x, y, xv), b = brute(xv);
    if (Number.isNaN(b)) { ok(Number.isNaN(a), 'valueAt outside -> NaN'); continue; }
    worst = Math.max(worst, Math.abs(a - b));
  }
  for (let i = 0; i < n; i += 37) worst = Math.max(worst, Math.abs(P.valueAt(x, y, x[i]) - y[i]));
  ok(worst < 1e-12, 'valueAt == brute force on random monotone x', worst);
  show('valueAt worst |error| (2000 random x)', worst);
  ok(Number.isNaN(P.valueAt([], [], 1)), 'valueAt empty');
}

// ---------------------------------------------------------------- window statistics
{
  // a sine sampled at random steps over an integer number of periods
  const off = 0.35, A = 1.2, f = 1e6, T = 1 / f, periods = 7;
  const xs = [0], ys = [];
  while (xs[xs.length - 1] < periods * T) xs.push(Math.min(periods * T, xs[xs.length - 1] + T * (0.001 + rnd() * 0.01)));
  for (const t of xs) ys.push(off + A * Math.sin(2 * Math.PI * f * t));
  const x = Float64Array.from(xs), y = Float64Array.from(ys);
  const s = P.windowStats(x, y, 0, periods * T);
  show('sine: points, mean, rms', [x.length, s.mean, s.rms]);
  close(s.mean, off, 1e-3, 'sine mean = offset');
  close(s.rms, Math.sqrt(off * off + A * A / 2), 1e-3, 'sine rms = sqrt(off² + A²/2)');
  close(s.max, off + A, 1e-3, 'sine max'); close(s.min, off - A, 1e-3, 'sine min');
  // a plain sample average is biased on this non-uniform grid (shows the test would catch it)
  // window cut mid-sample: dense resampling oracle of the linear interpolant
  const w0 = 1.37 * T + 0.3e-9, w1 = 4.81 * T - 0.7e-9;
  const st = P.windowStats(x, y, w0, w1);
  const N = 400000; let m1 = 0, m2 = 0, mn = Infinity, mx = -Infinity;
  for (let k = 0; k <= N; k++) {   // composite Simpson on the piecewise-linear interpolant (kinks make it ~O(h²))
    const t = w0 + (w1 - w0) * k / N, v = P.valueAt(x, y, t), wgt = k === 0 || k === N ? 1 : k % 2 ? 4 : 2;
    m1 += wgt * v; m2 += wgt * v * v; mn = Math.min(mn, v); mx = Math.max(mx, v);
  }
  m1 /= 3 * N; m2 /= 3 * N;
  show('mid-sample window: mean, rms vs oracle', [st.mean, m1, st.rms, Math.sqrt(m2)]);
  close(st.mean, m1, 1e-6, 'window mean vs dense oracle');
  close(st.rms, Math.sqrt(m2), 1e-6, 'window rms vs dense oracle');
  // min/max oracle: a linear scan over the samples strictly inside plus the two interpolated edges
  let bmn = Infinity, bmx = -Infinity;
  for (let i = 0; i < x.length; i++) if (x[i] > w0 && x[i] < w1) { bmn = Math.min(bmn, y[i]); bmx = Math.max(bmx, y[i]); }
  for (const t of [w0, w1]) { const v = P.valueAt(x, y, t); bmn = Math.min(bmn, v); bmx = Math.max(bmx, v); }
  ok(st.min === bmn && st.max === bmx && mn >= bmn && mx <= bmx, 'window min/max incl. interpolated edges', [st.min, bmn, st.max, bmx]);
  // two-point ramp 0 -> 1 over [0, 1]: rms = sqrt(1/3) exactly; the trapezoid of y² would give sqrt(1/2)
  const r = P.windowStats([0, 1], [0, 1], 0, 1);
  close(r.mean, 0.5, 1e-15, 'ramp mean'); close(r.rms, Math.sqrt(1 / 3), 1e-15, 'ramp rms exact (not trapezoid of y²)');
  const r2 = P.windowStats([0, 1], [0, 1], 0.25, 0.75);
  close(r2.rms, Math.sqrt((0.75 ** 3 - 0.25 ** 3) / 3 / 0.5), 1e-12, 'ramp rms over an interpolated window');
  close(r2.min, 0.25, 1e-15, 'ramp window min = interpolated edge');
  // edge and empty cases
  ok(P.windowStats([0, 1], [0, 1], 2, 3) === null, 'window outside data -> null');
  ok(P.windowStats([], [], 0, 1) === null, 'empty trace -> null');
  const one = P.windowStats([0, 1, 2], [5, 7, 9], 1, 1);
  ok(one && one.n === 1 && one.mean === 7 && one.min === 7 && one.pp === 0, 'single-point window', JSON.stringify(one));
  const single = P.windowStats([3], [4], 0, 10);
  ok(single && single.mean === 4 && single.rms === 4, 'single-sample trace');
  const gaps = P.windowStats([0, 1, 2, 3], [1, NaN, 1, 1], 0, 3);
  ok(gaps && gaps.mean === 1 && gaps.n === 3, 'non-finite samples skipped', JSON.stringify(gaps));
  ok(P.windowStats([0, 1], [NaN, NaN], 0, 1) === null, 'all non-finite -> null');
}

// ---------------------------------------------------------------- monotone DEcreasing x (a sweep run downwards)
{
  const n = 300, x = new Float64Array(n), y = new Float64Array(n);
  let t = 1.8;
  for (let i = 0; i < n; i++) { x[i] = t; y[i] = Math.exp(t) * Math.sin(5 * t) + rnd() * 0.1; t -= 0.001 + rnd() * 0.01; }
  const lo = x[n - 1], hi = x[0];
  const brute = (xv) => { for (let i = 0; i < n - 1; i++) if (xv <= x[i] && xv >= x[i + 1]) return x[i] === x[i + 1] ? y[i] : y[i] + (xv - x[i]) / (x[i + 1] - x[i]) * (y[i + 1] - y[i]); return NaN; };
  let worst = 0, nanOK = true;
  for (let k = 0; k < 1000; k++) {
    const xv = lo - 0.1 + rnd() * (hi - lo + 0.2), a = P.valueAt(x, y, xv), b = brute(xv);
    if (Number.isNaN(b)) nanOK = nanOK && Number.isNaN(a); else worst = Math.max(worst, Math.abs(a - b));
  }
  ok(worst < 1e-12 && nanOK, 'descending x: valueAt == brute force', worst);
  ok(P.valueAt(x, y, x[17]) === y[17], 'descending x: exact at a sample');
  // statistics: brute force over the samples (min/max) and a dense oracle (mean/rms) on a window cut mid-sample
  const w0 = lo + 0.13 * (hi - lo) + 1e-7, w1 = lo + 0.71 * (hi - lo) - 3e-7;
  const st = P.windowStats(x, y, w0, w1);
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i++) if (x[i] > w0 && x[i] < w1) { mn = Math.min(mn, y[i]); mx = Math.max(mx, y[i]); }
  for (const v of [brute(w0), brute(w1)]) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
  const N = 200000; let s1 = 0, s2 = 0;
  for (let k = 0; k <= N; k++) { const v = brute(w0 + (w1 - w0) * k / N), wgt = k === 0 || k === N ? 0.5 : 1; s1 += wgt * v; s2 += wgt * v * v; }
  ok(st && st.min === mn && st.max === mx, 'descending x: window min/max == brute force', st && [st.min, mn, st.max, mx]);
  close(st.mean, s1 / N, 1e-5, 'descending x: window mean vs dense oracle');
  close(st.rms, Math.sqrt(s2 / N), 1e-5, 'descending x: window rms vs dense oracle');
  const asc = P.windowStats(Float64Array.from(x).reverse(), Float64Array.from(y).reverse(), w0, w1);
  ok(asc.mean === st.mean && asc.rms === st.rms && asc.min === st.min, 'descending x: same stats as the reversed (ascending) data');
  // decimation range: indices of the ascending view
  const [xa, ya] = P.ascending(x, y);
  ok(xa[0] === lo && xa[n - 1] === hi && ya[0] === y[n - 1] && P.ascending(x, y)[0] === xa, 'ascending view (reversed once, cached)');
  const [i0, i1] = P.indexRange(x, w0, w1);
  ok(xa[i0] < w0 && xa[i0 + 1] >= w0 && xa[i1] > w1 && xa[i1 - 1] <= w1, 'descending x: indexRange brackets the window', [i0, i1]);
  const pts = P.polyline(xa, ya, i0, i1, (v) => v * 1000, (v) => v, 2000, () => true);
  ok(pts.length === 2 * (i1 - i0 + 1) && pts.every((v, k) => k % 2 || !k || v > pts[k - 2]), 'descending x: polyline in increasing x');
}

// ---------------------------------------------------------------- decimation keeps the envelope
{
  const n = 200000, x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = i * 1e-13; y[i] = Math.sin(i / 50) + (i === 123457 ? 5 : 0); }
  const W = 800, X = (v) => (v / x[n - 1]) * W, Y = (v) => -v;
  const t0 = process.hrtime.bigint();
  const pts = P.polyline(x, y, 0, n - 1, X, Y, W, () => true);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  let ymin = Infinity, ymax = -Infinity;
  for (let k = 1; k < pts.length; k += 2) { ymin = Math.min(ymin, -pts[k]); ymax = Math.max(ymax, -pts[k]); }
  ok(pts.length / 2 <= W * 4 + 8, 'decimated to <= 4 points per column', pts.length / 2);
  ok(ymax === 5 + Math.sin(123457 / 50) && Math.abs(ymin + 1) < 1e-6, 'decimation keeps the single-sample spike and the minimum', [ymin, ymax]);
  show('decimate 200k -> points, ms', [pts.length / 2, +ms.toFixed(2)]);
  const [i0, i1] = P.indexRange(x, 5e-9, 6e-9);
  ok(x[i0] < 5e-9 && x[i0 + 1] >= 5e-9 && x[i1] > 6e-9 && x[i1 - 1] <= 6e-9, 'indexRange brackets the window', [i0, i1]);
}

// ---------------------------------------------------------------- X-Y curves: order-preserving reduction, nearest sample, ranges
{
  const segDist = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy; let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };
  const polyDist = (pts, px, py) => { let d = Infinity; for (let k = 0; k + 3 < pts.length; k += 2) { if (Number.isNaN(pts[k]) || Number.isNaN(pts[k + 2])) continue; d = Math.min(d, segDist(px, py, pts[k], pts[k + 1], pts[k + 2], pts[k + 3])); } for (let k = 0; k < pts.length; k += 2) if (!Number.isNaN(pts[k])) d = Math.min(d, Math.hypot(px - pts[k], py - pts[k + 1])); return d; };
  const checkCurve = (name, x, y, X, Y, sub) => {
    const t0 = process.hrtime.bigint();
    const red = P.xyPolyline(x, y, X, Y, () => true, 0.5);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    let worst = 0;
    for (let k = 0; k < sub; k++) { const i = Math.floor(rnd() * x.length); worst = Math.max(worst, polyDist(red.pts, X(x[i]), Y(y[i]))); }
    const ext = (a, f) => { let b = 0; for (let i = 1; i < a.length; i++) if (f(a[i], a[b])) b = i; return b; };
    const extremes = [ext(x, (p, q) => p < q), ext(x, (p, q) => p > q), ext(y, (p, q) => p < q), ext(y, (p, q) => p > q)];
    const kept = new Set(red.idx);
    const ordered = red.idx.every((v, k) => k === 0 || v < 0 || red.idx[k - 1] < 0 || v > red.idx[k - 1]);
    ok(worst <= 0.5 + 1e-9, `${name}: every sample within 0.5 px of the reduced polyline (${sub} sampled)`, worst);
    ok(extremes.every((i) => kept.has(i)), `${name}: x and y extremes kept`, extremes.filter((i) => !kept.has(i)));
    ok(ordered && kept.has(0) && kept.has(x.length - 1), `${name}: sample order kept, both ends kept`);
    show(`${name}: ${x.length} -> ${red.idx.length} points, ms, worst px`, [red.idx.length, +ms.toFixed(2), +worst.toFixed(4)]);
    return red;
  };
  // Lissajous 3:2 (loops and folds), 20k samples on a 600 px square
  {
    const n = 20000, x = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { const t = (i / n) * 2 * Math.PI; x[i] = Math.sin(3 * t + 0.3); y[i] = Math.sin(2 * t); }
    checkCurve('Lissajous', x, y, (v) => 300 + 290 * v, (v) => 300 - 290 * v, 2000);
  }
  // 200k samples: a slow spiral with a small fast ripple (many tiny reversals)
  {
    const n = 200000, x = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { const t = (i / n) * 20 * Math.PI, rr = 1 - i / n * 0.8; x[i] = rr * Math.cos(t) + 0.003 * Math.sin(t * 300); y[i] = rr * Math.sin(t) + 0.003 * Math.cos(t * 410); }
    checkCurve('200k spiral', x, y, (v) => 500 + 480 * v, (v) => 500 - 480 * v, 500);
  }
  // nearest sample == brute force on random curves (random walks with folds)
  {
    let bad = 0, cases = 0, worstGap = 0;
    for (let c = 0; c < 20; c++) {
      const n = 3000 + Math.floor(rnd() * 3000), x = new Float64Array(n), y = new Float64Array(n);
      let a = 0, b = 0;
      for (let i = 0; i < n; i++) { a += (rnd() - 0.5) * (c % 2 ? 0.002 : 0.05); b += (rnd() - 0.5) * (c % 3 ? 0.001 : 0.04); x[i] = a; y[i] = b; }
      const ex = P.extent(x), ey = P.extent(y);
      const X = (v) => 20 + ((v - ex[0]) / (ex[1] - ex[0])) * 800, Y = (v) => 420 - ((v - ey[0]) / (ey[1] - ey[0])) * 400;
      const red = P.xyPolyline(x, y, X, Y, () => true, 0.5);
      for (let q = 0; q < 30; q++) {
        const mx = rnd() * 840, my = rnd() * 440;
        let bi = -1, bd = Infinity;
        for (let i = 0; i < n; i++) { const d = Math.hypot(X(x[i]) - mx, Y(y[i]) - my); if (d < bd) { bd = d; bi = i; } }
        const r = P.nearestSample(x, y, red, X, Y, mx, my);
        cases++;
        worstGap = Math.max(worstGap, r.d - bd);
        if (r.i !== bi && Math.abs(r.d - bd) > 1e-9) bad++;
      }
    }
    ok(bad === 0, `nearestSample == brute force (${cases} queries on 20 random curves)`, [bad, worstGap]);
    // ties broken by pick(): a closed loop drawn twice, prefer the second lap
    const n = 2000, x = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { const t = (i / 1000) * 2 * Math.PI; x[i] = Math.cos(t); y[i] = Math.sin(t); }
    const X = (v) => 300 + 200 * v, Y = (v) => 300 - 200 * v, red = P.xyPolyline(x, y, X, Y, () => true);
    const a = P.nearestSample(x, y, red, X, Y, 500, 300), b = P.nearestSample(x, y, red, X, Y, 500, 300, { tol: 1, pick: (i) => Math.abs(i - 1990) });
    ok(a.i < 1000 && b.i >= 1000, 'nearestSample tie-break by pick() (second lap)', [a.i, b.i]);
  }
  // ranges and readouts
  {
    const x = [3, -1, 2, 5, 0, 4], y = [1, 9, -2, 7, 3, NaN];
    const st = P.xyStats(x, y, 0, 3);
    ok(st && st.n === 3 && st.min === -2 && st.max === 3 && st.pp === 5, 'xyStats over samples with x in the window (NaN skipped)', JSON.stringify(st));
    ok(P.xyStats(x, y, 10, 20) === null, 'xyStats empty window');
    ok(JSON.stringify(P.extent(x)) === '[-1,5]' && JSON.stringify(P.extent([-1, 0, 2, 8], true)) === '[2,8]' && P.extent([NaN]) === null, 'extent (all / positive only)');
    ok(P.fmtPair(0.5, 'V', -0.5, 'V') === '500 mV ; -500 mV' && P.fmtPair(NaN, 'V', 1, 'V') === '—' && P.fmtPair(1e-3, 'V', 12.3456, 'dB') === '1 mV ; 12.35 dB', 'fmtPair', P.fmtPair(0.5, 'V', -0.5, 'V'));
    ok(P.slopeUnit('V', 'V') === '' && P.slopeUnit('A', 'V') === 'S' && P.slopeUnit('V', 'A') === 'Ω' && P.slopeUnit('dB', 'V') === 'dB/V' && P.slopeUnit('V', '') === 'V', 'slope units');
    ok(P.fmtSlope(-0.5, 0.25, 'V', 'V') === '-2' && P.fmtSlope(-0.98029, 1.8, 'V', 'V') === '-0.5446' && P.fmtSlope(1e-3, 1, 'A', 'V') === '1 mS' && P.fmtSlope(2e3, 1, 'V', 'A') === '2 kΩ' &&
      P.fmtSlope(1, 0, 'V', 'V') === '—' && P.fmtSlope(1e-5, 1, 'V', 'V') === '1.000e-5', 'fmtSlope (plain ratio for V/V, S, Ω)', [P.fmtSlope(-0.98029, 1.8, 'V', 'V'), P.fmtSlope(1e-5, 1, 'V', 'V')]);
  }
}

// ---------------------------------------------------------------- side-by-side pills (packIntervals)
{
  const pk = (d, w, lo, hi) => P.packIntervals(d, w, lo, hi);
  const a = pk([100, 104], [60, 60], 0, 1000);
  ok(a[0] + 60 === a[1] && a[0] === 72, 'overlapping pills: the left ends where the right begins, centred on their lines', a);
  ok(JSON.stringify(pk([0, 300], [50, 50], 0, 1000)) === '[0,300]', 'separate pills stay where they are');
  ok(JSON.stringify(pk([-20, -10], [50, 50], 0, 1000)) === '[0,50]' && JSON.stringify(pk([970, 975], [50, 50], 0, 1000)) === '[900,950]', 'clamped to the axis at both ends');
  const t = pk([100, 104, 110], [60, 40, 60], 0, 1000);
  ok(t[0] + 60 === t[1] && t[1] + 40 === t[2], 'three pills chain in order', t);
  // brute force: the packed starts minimise the squared displacement among order-preserving, non-overlapping layouts
  let worst = 0;
  for (let c = 0; c < 200; c++) {
    const n = 2 + Math.floor(rnd() * 3), w = Array.from({ length: n }, () => 20 + Math.floor(rnd() * 60)), d = Array.from({ length: n }, () => Math.floor(rnd() * 300)).sort((p, q) => p - q);
    const got = pk(d, w, 0, 400);
    const cost = (x) => x.reduce((acc, v, i) => acc + (v - d[i]) ** 2, 0);
    const okLay = got.every((v, i) => v >= -1e-9 && v + w[i] <= 400 + 1e-9 && (!i || v >= got[i - 1] + w[i - 1] - 1e-9));
    let best = Infinity;     // grid search over the first start, the rest greedily as close as allowed (exact for n <= 4 on a 1 px grid within 1 px)
    const rec = (i, prevEnd, acc, xs) => { if (acc >= best) return; if (i === n) { best = acc; return; } for (let x = Math.max(prevEnd, 0); x + w[i] <= 400; x++) { const c2 = acc + (x - d[i]) ** 2; if (x > d[i] + 2 && x > prevEnd) break; rec(i + 1, x + w[i], c2, xs); } };
    rec(0, 0, 0, []);
    if (!okLay) worst = Infinity; else worst = Math.max(worst, cost(got) - best);
  }
  ok(worst <= 1e-9, 'packIntervals is optimal against a brute-force search (200 random cases)', worst);
}

// ---------------------------------------------------------------- colour slots
{
  ok(P.lowestFreeSlot(new Set([0, 1, 3])) === 2 && P.lowestFreeSlot([]) === 0, 'lowest free slot');
  ok(P.slotStyle(0) === 'solid' && P.slotStyle(8) === 'dashed' && P.slotStyle(16) === 'dotted' && P.slotStyle(7) === 'solid', 'slot styles');
  ok(P.slotColor(9, true) === P.PALETTE.dark[1] && P.slotColor(2, false) === '#00b894', 'slot colours by theme');
}

// ---------------------------------------------------------------- navigator envelope: the closed x range
{
  // a three-point sweep (noise against temperature -40, 27, 125) over 300 columns: the last point maps to x = 300
  // exactly and must land in the last column (it was dropped, so the navigator drew the curve only up to 27)
  const x = [-40, 27, 125], y = [1, 2, 3], w = 300;
  const X = (v) => ((v - -40) / (125 - -40)) * w;
  const env = P.envelope(x, y, w, X);
  const cols = [...env.mx.keys()].filter((i) => !Number.isNaN(env.mx[i]));
  ok(JSON.stringify(cols) === JSON.stringify([0, Math.floor(X(27)), w - 1]), 'envelope: first, middle and last point of a 3-point sweep in columns 0, mid, w-1', JSON.stringify(cols));
  ok(env.mx[w - 1] === 3 && env.mn[w - 1] === 3 && env.mx[0] === 1, 'envelope: end-point values kept');
  // brute force on random data: every sample inside [0, w] is in its column (the right edge in w - 1), others dropped
  for (let rep = 0; rep < 20; rep++) {
    const n = 1 + Math.floor(rnd() * 50), xs = Array.from({ length: n }, () => rnd() * 1.2 - 0.1).sort((a, b) => a - b), ys = xs.map(() => rnd());
    const W = 1 + Math.floor(rnd() * 40), M = (v) => v * W;
    xs.push(1); ys.push(0.5);
    const e = P.envelope(xs, ys, W, M);
    const mn = new Array(W).fill(Infinity), mx = new Array(W).fill(-Infinity);
    xs.forEach((v, i) => { const p = M(v); if (p < 0 || p > W) return; const c = Math.min(W - 1, Math.floor(p)); mn[c] = Math.min(mn[c], ys[i]); mx[c] = Math.max(mx[c], ys[i]); });
    ok([...Array(W).keys()].every((c) => (mx[c] === -Infinity ? Number.isNaN(e.mx[c]) : e.mx[c] === mx[c] && e.mn[c] === mn[c])), `envelope = brute force (n ${n}, w ${W})`);
  }
}

console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
