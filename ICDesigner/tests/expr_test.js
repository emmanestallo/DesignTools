// node tests/expr_test.js [<tran.raw> <vdd>] — parse a raw file and evaluate some measures with src/shared/expr.js;
// then (always) the yvsy (X-Y waveform) checks and the per-cycle (freq, period, duty), frequency and migrateV1 checks on
// synthetic data. Exit code 1 if a check fails.
const fs = require('fs');
const { Raw } = require('../src/shared/raw.js');
const { Expr } = require('../src/shared/expr.js');
const plots = process.argv[2] ? Raw.parse(new Uint8Array(fs.readFileSync(process.argv[2]))) : [];
const vdd = parseFloat(process.argv[3] || '1.8');
for (const p of plots) {
  console.log(p.plotname, Raw.kind(p), 'points', p.n, 'vars', p.vars.map((v) => v.name).filter((n) => !/[.#]/.test(n) || /branch/.test(n)).join(' '));
  const ctx = Expr.plotContext(p, { vdd });
  for (const e of ['ymax(v(out))', 'ymin(v(out))', 'cross(v(in), vdd/2, 1, "rise")', 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")',
    'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', 'falltime(v(out), 0.9*vdd, 0.1*vdd)', 'average(-i(V0))*vdd', 'frequency(v(in))', 'freq(v(in))', 'average(freq(v(in)))', 'value(v(out), 3n)', '2*(1+3)^2', '10ns*2']) {
    try {
      const r = Expr.run(e, ctx);
      console.log('  ', e.padEnd(62), Expr.isW(r) ? `waveform (${r.x.length})` : r);
    } catch (err) { console.log('  ', e.padEnd(62), 'ERROR', err.message); }
  }
}

// ---------------------------------------------------------------- yvsy: X-Y waveforms
{
  let fails = 0, n = 0;
  const ok = (c, name, d = '') => { n++; if (!c) { fails++; console.log('  FAIL', name, d); } };
  const N = 400, t = new Float64Array(N), a = new Float64Array(N), b = new Float64Array(N);
  for (let i = 0; i < N; i++) { t[i] = i * 1e-9 + (i % 3) * 1e-11; a[i] = Math.sin(2 * Math.PI * t[i] / 1e-7); b[i] = Math.cos(2 * Math.PI * t[i] / 1e-7); }
  // c lives on another, coarser grid that starts later; d does not overlap at all
  const t2 = Float64Array.from({ length: 50 }, (_, i) => 100e-9 + i * 4e-9), c = t2.map((v) => 2 * v / 1e-7);
  const t3 = Float64Array.from({ length: 10 }, (_, i) => 1e-6 + i * 1e-9), d = t3.map(() => 1);
  const plot = { vars: [{ name: 'time' }, { name: 'v(a)' }, { name: 'v(b)' }, { name: 'i(vs)' }], re: [t, a, b, b], im: null };
  const base = Expr.plotContext(plot, {});
  const ctx = { vars: {}, vector: (nm) => (nm === 'v(c)' ? { x: t2, re: c, im: null, xname: 'time', name: nm } : nm === 'v(d)' ? { x: t3, re: d, im: null, xname: 'time', name: nm } : base.vector(nm)) };
  const run = (e) => Expr.run(e, ctx);
  const err = (e) => { try { run(e); return null; } catch (x) { return x.message; } };
  const w = run('yvsy(v(b), v(a))');
  ok(w.xy === true && w.im === null && w.xname === 'v(a)' && w.xunit === 'V' && w.pname === 'time' && w.p === t && w.name === 'yvsy(v(b), v(a))', 'yvsy fields', JSON.stringify({ xy: w.xy, xname: w.xname, xunit: w.xunit, pname: w.pname, name: w.name }));
  ok(w.x.every((v, i) => v === a[i]) && w.re.every((v, i) => v === b[i]) && w.x !== a, 'yvsy values (copies, sample order kept)');
  ok(run('yvsy(v(a), i(vs))').xunit === 'A' && run('yvsy(v(a), real(v(b)))').xunit === 'V' && run('yvsy(v(a), time)').xunit === '' && run('yvsy(v(a), time)').xname === 'time', 'xunit from the x expression');
  // resampling of x onto y's sweep (overlap only), with the engine's linear interpolation
  const r = run('yvsy(v(a), v(c))');
  const inO = Array.from(t).filter((v) => v >= t2[0] && v <= t2[49]);
  const lin = (v) => { let k = 0; while (k < 48 && t2[k + 1] < v) k++; return c[k] + (v - t2[k]) / (t2[k + 1] - t2[k]) * (c[k + 1] - c[k]); };
  ok(r.p.length === inO.length && r.p.every((v, i) => v === inO[i]) && r.x.every((v, i) => Math.abs(v - lin(r.p[i])) < 1e-12) && r.re.every((v, i) => v === a[t.indexOf(r.p[i])]), 'resampled onto y\'s sweep where both exist', r.p.length + ' vs ' + inO.length);
  ok(/yvsy: the sweeps of y \(time .*\) and x \(time .*\) do not overlap/.test(err('yvsy(v(a), v(d))') || ''), 'no overlap -> clear error', err('yvsy(v(a), v(d))'));
  ok(err('yvsy(v(a))') === 'yvsy(y, x) takes two arguments' && err('yvsy(v(a), 2)') === 'yvsy(y, x): both arguments must be waveforms', 'argument errors');
  // propagation through scalar and unary operations
  const keep = (v, name) => ok(v.xy === true && v.p === t && v.xname === 'v(a)' && v.xunit === 'V' && v.pname === 'time' && v.im === null && v.x.length === N && v.x.every((q, i) => q === a[i]), name + ' stays X-Y', JSON.stringify(Object.keys(v)));
  const w2 = run('yvsy(v(b), v(a))*2'); keep(w2, '*2'); ok(w2.re.every((v, i) => v === 2 * b[i]), '*2 values');
  const wn = run('-yvsy(v(b), v(a))'); keep(wn, 'unary minus'); ok(wn.re.every((v, i) => v === -b[i]), 'unary minus values');
  const wa = run('abs(yvsy(v(b), v(a)))'); keep(wa, 'abs'); ok(wa.re.every((v, i) => v === Math.abs(b[i])), 'abs values');
  keep(run('2 + yvsy(v(b), v(a)) / 4'), 'scalar arithmetic');
  const ws = run('yvsy(v(b), v(a)) + yvsy(v(a), v(a))'); keep(ws, 'X-Y + X-Y on the same abscissa'); ok(ws.re.every((v, i) => v === b[i] + a[i]), 'X-Y sum values');
  ok(/^cannot combine a waveform on x = v\(a\) \(X-Y\) with one on x = time$/.test(err('yvsy(v(b), v(a)) + v(a)') || ''), 'X-Y with an ordinary waveform -> error naming both abscissas', err('yvsy(v(b), v(a)) + v(a)'));
  ok(/^cannot combine a waveform on x = v\(a\) \(X-Y\) with one on x = v\(b\) \(X-Y\)$/.test(err('yvsy(v(b), v(a)) - yvsy(v(a), v(b))') || ''), 'X-Y on different abscissas -> error', err('yvsy(v(b), v(a)) - yvsy(v(a), v(b))'));
  ok(err('yvsy(yvsy(v(b), v(a)), v(a))') === 'yvsy: not defined for an X-Y waveform (apply it before yvsy)', 'nested yvsy refused');
  // measures: refused where a monotonic abscissa is needed, valid otherwise
  const rejected = ['deriv(W)', 'integ(W)', 'clip(W, 0, 1)', 'average(W)', 'avg(W)', 'rms(W)', 'value(W, 0.5)', 'cross(W, 0.5)', 'risetime(W, 0.1, 0.9)', 'falltime(W, 0.9, 0.1)', 'slewrate(W, 0.1, 0.9)', 'freq(W)', 'period(W)', 'duty(W)', 'frequency(W)', 'settling(W, 1)', 'bw(W)', 'ugf(W)', 'pm(W)', 'gm(W)'];
  for (const e of rejected) { const f = e.split('(')[0], m = err(e.replace('W', 'yvsy(v(b), v(a))')); ok(m === `${f === 'avg' ? 'average' : f}: not defined for an X-Y waveform (apply it before yvsy)`, `${f} refuses X-Y`, m); }
  const accepted = { 'ymax(W)': Math.max(...b), 'ymin(W)': Math.min(...b), 'pp(W)': Math.max(...b) - Math.min(...b), 'initial(W)': b[0], 'final(W)': b[N - 1], 'xmax(W)': a[b.indexOf(Math.max(...b))], 'xmin(W)': a[b.indexOf(Math.min(...b))] };
  for (const [e, want] of Object.entries(accepted)) { const v = run(e.replace('W', 'yvsy(v(b), v(a))')); ok(v === want, `${e.split('(')[0]} accepts X-Y`, `${v} vs ${want}`); }
  ok(Number.isFinite(run('overshoot(yvsy(v(b), v(a)))')), 'overshoot accepts X-Y');
  for (const f of ['db20', 'db10', 'mag', 'ph', 'real', 'imag', 'sqrt', 'log10', 'ln', 'exp']) keep(run(`${f}(yvsy(v(b), v(a)))`), f);
  // ordinary waveforms: exactly the old fields
  // (the same field lists as before yvsy existed: signals and unary functions carry a name, arithmetic does not)
  const named = 'x,re,im,xname,name', plain = 'x,re,im,xname';
  for (const [e, want] of [['v(a)', named], ['v(a)*2', plain], ['-v(a)', plain], ['abs(v(a))', named], ['db20(v(a))', named], ['v(a) + v(c)', plain], ['deriv(v(a))', named], ['real(v(a))', named], ['clip(v(a), 1e-8, 2e-8)', plain]]) {
    const k = Object.keys(run(e)).join(',');
    ok(k === want, `${e}: no X-Y fields`, k);
  }
  // complex operands enter as magnitude (realOf); Nyquist through real()/imag()
  const zr = Float64Array.from({ length: 5 }, (_, i) => 1 / (1 + i * i)), zi = Float64Array.from({ length: 5 }, (_, i) => -i / (1 + i * i)), f = Float64Array.from({ length: 5 }, (_, i) => 10 ** i);
  const ac = Expr.plotContext({ vars: [{ name: 'frequency' }, { name: 'v(z)' }], re: [f, zr], im: [f.map(() => 0), zi] }, {});
  const ny = Expr.run('yvsy(imag(v(z)), real(v(z)))', ac);
  ok(ny.pname === 'frequency' && ny.xname === 'real(v(z))' && ny.xunit === 'V' && ny.x.every((v, i) => v === zr[i]) && ny.re.every((v, i) => v === zi[i]) && ny.re.every((v, i) => Math.abs((ny.x[i] - 0.5) ** 2 + v * v - 0.25) < 1e-12), 'Nyquist: x = Re, y = Im, on the circle');
  const mg = Expr.run('yvsy(v(z), frequency)', ac);
  ok(mg.re.every((v, i) => Math.abs(v - Math.hypot(zr[i], zi[i])) < 1e-15), 'complex operand enters as its magnitude');
  // display names: numbers as written, round trip through the parser to the same value
  const rt = [
    ['clip(v(in), 20n, 50n)', 'clip(v(in), 20n, 50n)'], ['yvsy(v(out), clip(v(in), 20n, 50n))', 'yvsy(v(out), clip(v(in), 20n, 50n))'],
    ['1.8*v(a)', '1.8 * v(a)'], ['v(a)/2.2k', 'v(a) / 2.2k'], ['1e-9 + v(a)', '1e-9 + v(a)'], ['10ns*2', '10ns * 2'], ['1.5meg', '1.5meg'],
    ['-v(a)', '-v(a)'], ['-(v(a) - v(b))', '-(v(a) - v(b))'], ['v(a) - (v(b) - 1m)', 'v(a) - (v(b) - 1m)'], ['(v(a) - v(b)) - 1m', 'v(a) - v(b) - 1m'],
    ['2*(1+3)^2', '2 * (1 + 3)^2'], ['(2^3)^2', '(2^3)^2'], ['2^3^2', '2^3^2'], ['(-2)^2', '(-2)^2'], ['-2^2', '-(2^2)'], ['v(a)*-3', 'v(a) * -3'],
    ['cross(v(out), 0.9, 1, "rise")', 'cross(v(out), 0.9, 1, "rise")'], ["cross(v(out), vdd/2, 1, 'fall')", 'cross(v(out), vdd / 2, 1, "fall")'],
    ['v(a,b)', 'v(a, b)'], ['vdb(out, in)', 'vdb(out, in)'], ['db20(v(a)/v(b))', 'db20(v(a) / v(b))'], ['value(ph(v(a)), bw(v(a), 3))', 'value(ph(v(a)), bw(v(a), 3))'],
    ['a + b * c', 'a + b * c'], ['(a + b) * c', '(a + b) * c'], ['a / (b * c)', 'a / (b * c)'], ['a * (b * c)', 'a * (b * c)'],
  ];
  const vctx = { vars: { vdd: 1.8, a: 3, b: 7, c: 11 }, vector: ctx.vector };
  for (const [src, want] of rt) {
    const got = Expr.unparse(Expr.parse(src));
    ok(got === want, `unparse(parse(${src}))`, got);
    const same = (p, q) => (Expr.isW(p) ? p.re.length === q.re.length && p.re.every((v, i) => Object.is(v, q.re[i])) : Object.is(p, q));
    let e1, e2;
    try { e1 = Expr.run(src, vctx); } catch (x) { e1 = 'ERR ' + x.message; }
    try { e2 = Expr.run(got, vctx); } catch (x) { e2 = 'ERR ' + x.message; }
    ok(typeof e1 === 'string' ? e1 === e2 : same(e1, e2), `re-parse of ${got} evaluates the same`, [e1, e2]);
  }
  ok(Expr.unparse({ k: 'num', v: 0.1 + 0.2 }) === '0.30000000000000004' && Expr.unparse({ k: 'num', v: 5e-8 }) === '5e-8', 'a number without source text: shortest round-trip form');
  ok(run('yvsy(v(b), clip(v(a), 20n, 50n))').xname === 'clip(v(a), 20n, 50n)', 'yvsy display name keeps the literals');
  // units seen through unit-keeping wrappers, and only those
  const units = { 'v(in)': 'V', 'clip(v(in), 20n, 50n)': 'V', 'real(v(out))': 'V', 'imag(v(out))': 'V', 'mag(v(out))': 'V', 'abs(i(vs))': 'A', '-v(in)': 'V', '2*v(in)': 'V',
    'v(in)/2': 'V', '-2.5*i(vs)': 'A', 'v(in)*1m': 'V', 'clip(-real(v(a)), 0, 1)': 'V', 'vdb(out)': 'dB', 'db20(v(out))': 'dB', 'vp(out)': '°', 'ph(v(out))': '°', 'i(vs)': 'A', 'im(vs)': 'A',
    'freq(v(in))': 'Hz', 'freq(clip(v(in), 1n, 9n), "fall")': 'Hz', 'period(v(in))': 's', 'duty(v(in))': '%', 'frequency(v(in))': '', 'average(freq(v(in)))': '',
    'deriv(v(in))': '', 'integ(v(in))': '', 'v(a)*v(b)': '', 'v(a)/v(b)': '', '2/v(in)': '', 'v(in) + 1': '', 'v(a) - v(b)': '', 'sqrt(v(in))': '', 'exp(v(in))': '', 'in': '', 'time': '', 'garbage((': '' };
  for (const [e, u] of Object.entries(units)) ok(Expr.nameUnit(e) === u, `nameUnit(${e}) = '${u}'`, Expr.nameUnit(e));
  ok(run('yvsy(v(b), clip(v(a), 20n, 50n))').xunit === 'V', 'yvsy xunit through clip()');
  console.log(`yvsy checks: ${n - fails} passed, ${fails} failed`);
  if (fails) process.exitCode = 1;
}

// ---------------------------------------------------------------- per-cycle functions, frequency, migrateV1
// Every expected value comes from an oracle written here (analytic times, a brute-force crossing scan, the old freq
// formula copied inline), not from the functions under test.
{
  let fails = 0, n = 0;
  const ok = (c, name, d = '') => { n++; if (!c) { fails++; console.log('  FAIL', name, typeof d === 'string' ? d : JSON.stringify(d)); } };
  const rel = (a, b) => Math.abs(a - b) / Math.abs(b);
  const ctxOf = (sig) => ({ vars: {}, vector: (nm) => (sig[nm] ? { x: sig[nm].x, re: sig[nm].y, im: null, xname: 'time', name: nm } : null) });
  const err = (e, ctx) => { try { Expr.run(e, ctx); return null; } catch (x) { return x.message; } };
  // brute force: linear-interpolated crossings of level, rising or falling (a sample exactly on the level counts once)
  const scan = (x, y, L, rise) => { const c = []; for (let i = 1; i < y.length; i++) { const a = y[i - 1] - L, b = y[i] - L; if (rise ? a < 0 && b >= 0 : a > 0 && b <= 0) c.push(x[i - 1] + (a / (a - b)) * (x[i] - x[i - 1])); } return c; };
  const mid = (y) => { let lo = Infinity, hi = -Infinity; for (const v of y) { lo = Math.min(lo, v); hi = Math.max(hi, v); } return (lo + hi) / 2; };
  // the scalar freq of version 1, copied from the old source: Math.max/Math.min over the samples, rising mid crossings
  const oldFreq = (x, y) => { const m = (Math.max(...y) + Math.min(...y)) / 2; const c = scan(x, y, m, true); return c.length > 1 ? (c.length - 1) / (c[c.length - 1] - c[0]) : NaN; };
  // a deterministic pseudo-random sequence for non-uniform time steps
  let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

  // ---- sine of f0 = 2.4 GHz, 9.3 periods, about 1000 samples per period with ±40 % jitter of the step
  const f0 = 2.4e9, T0 = 1 / f0, N = 9300, sx = new Float64Array(N), sy = new Float64Array(N);
  for (let i = 0, t = 0.13 * T0; i < N; i++) { sx[i] = t; sy[i] = Math.sin(2 * Math.PI * f0 * t); t += (T0 / 1000) * (0.6 + 0.8 * rnd()); }
  const sine = ctxOf({ 'v(s)': { x: sx, y: sy } });
  const fr = Expr.run('freq(v(s))', sine), cr = scan(sx, sy, mid(sy), true);
  // linear interpolation of a sine near its zero is exact to (ωh)³/6 ≈ 4e-8 rad: far below the 1e-6 tolerance
  ok(Expr.isW(fr) && fr.x.length === cr.length - 1 && cr.length >= 9, 'freq(sine): one point per cycle (crossings − 1)', [fr.x.length, cr.length]);
  ok(fr.re.every((v) => rel(v, f0) < 1e-6), 'freq(sine): every point within 1e-6 of f0', Math.max(...fr.re.map((v) => rel(v, f0))));
  ok(fr.x.every((v, i) => Math.abs(v - (cr[i] + cr[i + 1]) / 2) < 1e-6 * T0), 'freq(sine): x at the cycle midpoints');
  ok(fr.xname === 'time' && fr.im === null && !fr.xy, 'freq keeps the abscissa name (plots in the transient graph)', fr.xname);
  const pr = Expr.run('period(v(s))', sine);
  ok(pr.x.every((v, i) => v === fr.x[i]) && pr.re.every((v, i) => Math.abs(v * fr.re[i] - 1) < 1e-15), 'period = 1/freq pointwise, same grid');
  ok(pr.re.every((v) => rel(v, T0) < 1e-6), 'period(sine) = T0');
  // "fall" edge and an explicit level, each against its own brute-force crossings
  const ff = Expr.run('freq(v(s), "fall")', sine), cf = scan(sx, sy, mid(sy), false);
  ok(ff.x.length === cf.length - 1 && ff.re.every((v) => rel(v, f0) < 1e-6) && ff.x.every((v, i) => Math.abs(v - (cf[i] + cf[i + 1]) / 2) < 1e-6 * T0), 'freq(w, "fall"): falling crossings', [ff.x.length, cf.length]);
  const fl = Expr.run('freq(v(s), "rise", 0.5)', sine), cl = scan(sx, sy, 0.5, true);
  ok(fl.x.length === cl.length - 1 && fl.re.every((v) => rel(v, f0) < 1e-5) && fl.x.every((v, i) => Math.abs(v - (cl[i] + cl[i + 1]) / 2) < 1e-6 * T0) && Math.abs(fl.x[0] - fr.x[0]) > 0.05 * T0, 'freq(w, "rise", 0.5): explicit level', [fl.x.length, cl.length]);
  // ---- frequency: brute-force count, bit-identical to the old freq, and the average of the per-cycle points
  const fq = Expr.run('frequency(v(s))', sine);
  ok(fq === (cr.length - 1) / (cr[cr.length - 1] - cr[0]), 'frequency = (N − 1)/(t_N − t_1) over the brute-force crossings', [fq, (cr.length - 1) / (cr[cr.length - 1] - cr[0])]);
  ok(fq === oldFreq(sx, sy), 'frequency is bit-identical to the old freq', [fq, oldFreq(sx, sy)]);
  ok(rel(Expr.run('average(freq(v(s)))', sine), fq) < 1e-6, 'average(freq(w)) = frequency(w) for a steady oscillation', [Expr.run('average(freq(v(s)))', sine), fq]);
  ok(Expr.run('1/period(v(s))', sine).re.every((v, i) => rel(v, fr.re[i]) < 1e-15), '1/period(w) = freq(w)');

  // ---- linear chirp f(t) = fa + k t: y = sin 2π(fa t + k t²/2); the n-th rising zero crossing t_n solves fa t + k t²/2 = n.
  // One cycle [t_n, t_n+1] holds one full turn of phase, so its mean frequency is 1/(t_n+1 − t_n) = f(midpoint) exactly.
  {
    const fa = 1e9, k = 2e17, tEnd = 20.3e-9, M = 60000, cx = new Float64Array(M), cy = new Float64Array(M);
    for (let i = 0; i < M; i++) { const t = (i / (M - 1)) * tEnd + (i && i < M - 1 ? 0.3 * (rnd() - 0.5) * tEnd / M : 0); cx[i] = t; cy[i] = Math.sin(2 * Math.PI * (fa * t + 0.5 * k * t * t)); }
    const chirp = ctxOf({ 'v(c)': { x: cx, y: cy } });
    const w = Expr.run('freq(v(c), "rise", 0)', chirp);
    const tn = (m) => (-fa + Math.sqrt(fa * fa + 2 * k * m)) / k;
    const nCyc = Math.floor(fa * tEnd + 0.5 * k * tEnd * tEnd);   // turns of phase in [0, tEnd]: crossings at n = 1 .. nCyc
    // the first sample sits on the level (sin 0 = 0): no rising crossing there, so the points start at the cycle n = 1 → 2
    let worst = 0, worstX = 0;
    for (let i = 0; i < w.x.length; i++) {
      const a = tn(i + 1), b = tn(i + 2);
      worst = Math.max(worst, rel(w.re[i], 1 / (b - a)), rel(w.re[i], fa + k * (a + b) / 2));
      worstX = Math.max(worstX, Math.abs(w.x[i] - (a + b) / 2) * (fa + k * a));
    }
    // ≥ 600 samples per period at 9 GHz (the fastest cycle): interpolation error (ωh)³/6 ≈ 1e-9 of a period per crossing
    ok(w.x.length === nCyc - 1 && worst < 1e-6 && worstX < 1e-6, 'freq(chirp) = analytic mean frequency of each cycle (1e-6)', { points: w.x.length, cycles: nCyc - 1, worst, worstX });
  }

  // ---- 30 % trapezoidal pulse train: T = 1 ns, tr = tf = 50 ps, top pw = 0.3 T − tr. The mid-level crossings lie at the
  // middle of each linear edge, 25 ps from its corners; with a step of 7 ps (< tr/2) both samples around a crossing lie on
  // the same linear edge, so the interpolated crossings are exact and the duty cycle is (pw + tr)/T = 30 % to rounding.
  {
    const T = 1e-9, tr = 50e-12, pw = 0.3 * T - tr, dt = 7e-12, P = Math.floor(20 * T / dt);
    const px = new Float64Array(P), py = new Float64Array(P);
    const pulse = (t) => { const u = ((t % T) + T) % T; return u < tr ? u / tr : u < tr + pw ? 1 : u < 2 * tr + pw ? 1 - (u - tr - pw) / tr : 0; };
    for (let i = 0; i < P; i++) { px[i] = 0.2e-9 + i * dt; py[i] = pulse(px[i]); }
    const pc = ctxOf({ 'v(p)': { x: px, y: py } });
    const d = Expr.run('duty(v(p))', pc), rr = scan(px, py, 0.5, true);
    ok(d.x.length === rr.length - 1 && d.re.every((v) => Math.abs(v - 30) < 1e-6), 'duty(30 % pulse train) = 30 % (exact edges, 1e-6 %)', [d.x.length, rr.length, Math.min(...d.re), Math.max(...d.re)]);
    ok(d.x.every((v, i) => Math.abs(v - (rr[i] + rr[i + 1]) / 2) < 1e-18), 'duty: x at the midpoints between rising crossings');
    ok(Expr.run('freq(v(p))', pc).re.every((v) => rel(v, 1 / T) < 1e-9), 'freq(pulse train) = 1 GHz');
    // level 0.6: crossings 0.6 tr into the rising and 0.4 tr into the falling edge, 20 ps from the corners (> dt): exact
    ok(Expr.run('duty(v(p), 0.6)', pc).re.every((v) => Math.abs(v - 100 * (pw + 0.8 * tr) / T) < 1e-6), 'duty at level 0.6: high time pw + 0.8 tr', Expr.run('duty(v(p), 0.6)', pc).re[0]);
  }

  // ---- fewer than two crossings, bad arguments, X-Y
  {
    const rx = Float64Array.from({ length: 50 }, (_, i) => i * 1e-9), ry = rx.map((t) => t * 1e8);
    const ramp = ctxOf({ 'v(r)': { x: rx, y: ry } });
    ok(err('freq(v(r))', ramp) === 'freq: fewer than two rising crossings of the level', 'freq of a ramp throws', err('freq(v(r))', ramp));
    ok(err('period(v(r), "fall")', ramp) === 'period: fewer than two falling crossings of the level', 'period(w, "fall") of a ramp throws', err('period(v(r), "fall")', ramp));
    ok(err('duty(v(r))', ramp) === 'duty: fewer than two rising crossings of the level', 'duty of a ramp throws', err('duty(v(r))', ramp));
    ok(Number.isNaN(Expr.run('frequency(v(r))', ramp)), 'frequency of a ramp is NaN (as the old freq)');
    ok(err('freq(v(s), "either")', sine) === 'freq: edge must be "rise" or "fall"' && err('freq(v(s), "rise", "x")', sine) === 'freq: level must be a number' && err('duty(v(s), "rise")', sine) === 'duty: level must be a number', 'bad edge / level are refused');
    const xyc = { vars: {}, vector: (nm) => (nm === 'v(a)' ? { x: sx, re: sy, im: null, xname: 'time', name: nm } : nm === 'v(b)' ? { x: sx, re: sy.map((v) => -v), im: null, xname: 'time', name: nm } : null) };
    for (const f of ['freq', 'period', 'duty', 'frequency']) ok(err(`${f}(yvsy(v(b), v(a)))`, xyc) === `${f}: not defined for an X-Y waveform (apply it before yvsy)`, `${f} refuses an X-Y waveform`, err(`${f}(yvsy(v(b), v(a)))`, xyc));
  }

  // ---- 300 000 points: no RangeError from spreading the samples into Math.max / Math.min
  {
    const L = 300000, bx = new Float64Array(L), by = new Float64Array(L);
    for (let i = 0; i < L; i++) { bx[i] = i * 1e-13; by[i] = (i % 1000) >= 600 ? 1 : 0; }   // 40 % pulse train, T = 100 ps
    const big = ctxOf({ 'v(b)': { x: bx, y: by } });
    for (const e of ['freq(v(b))', 'period(v(b))', 'duty(v(b))', 'frequency(v(b))', 'overshoot(v(b))']) {
      let r, m = null;
      try { r = Expr.run(e, big); } catch (x) { m = x.message; }
      ok(m === null, `${e} on 300 000 points does not throw`, m);
      if (e === 'frequency(v(b))') ok(rel(r, 1e10) < 1e-9, 'frequency of the 300 000-point pulse train = 10 GHz', r);
      if (e === 'duty(v(b))') ok(r.re.every((v) => Math.abs(v - 40) < 1e-6), 'duty of the 300 000-point pulse train = 40 % (edges of one step)', [Math.min(...r.re.slice(0, 100)), Math.max(...r.re.slice(0, 100))]);
    }
  }

  // ---- one-point waveform: average = the value, rms = its magnitude
  {
    const one = ctxOf({ 'v(o)': { x: Float64Array.of(0), y: Float64Array.of(-0.75) } });
    ok(Expr.run('average(v(o))', one) === -0.75 && Expr.run('avg(v(o))', one) === -0.75 && Expr.run('rms(v(o))', one) === 0.75, 'one point: average = y0, rms = |y0|', [Expr.run('average(v(o))', one), Expr.run('rms(v(o))', one)]);
  }

  // ---- migrateV1: freq(X) -> frequency(X), period(X) -> 1/frequency(X); values kept, other texts untouched
  {
    const M = Expr.migrateV1;
    const two = ctxOf({ 'v(a,b)': null, 'v(s)': { x: sx, y: sy }, 'v(q)': { x: sx, y: sy.map((v, i) => Math.sin(2 * Math.PI * 3 * f0 * sx[i])) } });
    // the old meaning, computed independently: oldFreq(v(s)) and oldFreq(v(q))
    const Fs = oldFreq(sx, sy), Fq = oldFreq(sx, two.vector('v(q)').re);
    ok(M('freq(clip(v(a,b), 1.3e-7, 260n))') === 'frequency(clip(v(a, b), 1.3e-7, 260n))', 'migrate freq(clip(v(a,b), 1.3e-7, 260n))', M('freq(clip(v(a,b), 1.3e-7, 260n))'));
    const cases = [
      ['freq(v(s))/freq(v(q))', Fs / Fq], ['3200000000/freq(v(q))', 3200000000 / Fq], ['period(v(s))*2', (1 / Fs) * 2], ['2/period(v(s))', 2 / (1 / Fs)],
      ['period(v(s))^2', (1 / Fs) ** 2], ['-period(v(q))', -(1 / Fq)], ['freq(clip(v(s), 1n, 3n))', oldFreq(...(() => { const i = [...sx.keys()].filter((j) => sx[j] >= 1e-9 && sx[j] <= 3e-9); return [i.map((j) => sx[j]), i.map((j) => sy[j])]; })())],
    ];
    for (const [src, want] of cases) {
      const m = M(src);
      let got; try { got = Expr.run(m, two); } catch (x) { got = 'ERR ' + x.message; }
      ok(!/\bfreq\(|\bperiod\(/.test(m) && got === want, `migrateV1(${src}) = ${m} keeps the value`, [got, want]);
      ok(M(m) === m, `migrateV1 twice = once (${src})`, M(m));
    }
    ok(M('period(v(s))*2') === '1 / frequency(v(s)) * 2' && M('2/period(v(s))') === '2 / (1 / frequency(v(s)))', 'period: brackets only where precedence needs them', [M('period(v(s))*2'), M('2/period(v(s))')]);
    for (const t of ['ymax(v(out))', 'cross(v(out),  vdd/2, 1,"fall")  -  cross(v(in), vdd/2,1, \'rise\')', '  bw(v(out), 3) ', 'frequency(v(x))', 'freq(v(x), "fall")', 'average(freq(v(x), "rise", 0.6))'])
      ok(M(t) === t, `migrateV1 leaves ${JSON.stringify(t)} identical`, M(t));
    for (const t of ['freq(v(out)', 'freq((', '1 +', '"unterminated', '']) ok(M(t) === t, `migrateV1 leaves the unparsable ${JSON.stringify(t)} identical`, M(t));
    ok(M('FREQ(v(s))') === 'frequency(v(s))', 'function names are case-insensitive', M('FREQ(v(s))'));
  }
  console.log(`per-cycle / frequency / migrateV1 checks: ${n - fails} passed, ${fails} failed`);
  if (fails) process.exitCode = 1;
}
