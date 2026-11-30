// node tests/expr_test.js [<tran.raw> <vdd>] — parse a raw file and evaluate some measures with src/shared/expr.js;
// then (always) the yvsy (X-Y waveform) checks on synthetic data. Exit code 1 if a yvsy check fails.
const fs = require('fs');
const { Raw } = require('../src/shared/raw.js');
const { Expr } = require('../src/shared/expr.js');
const plots = process.argv[2] ? Raw.parse(new Uint8Array(fs.readFileSync(process.argv[2]))) : [];
const vdd = parseFloat(process.argv[3] || '1.8');
for (const p of plots) {
  console.log(p.plotname, Raw.kind(p), 'points', p.n, 'vars', p.vars.map((v) => v.name).filter((n) => !/[.#]/.test(n) || /branch/.test(n)).join(' '));
  const ctx = Expr.plotContext(p, { vdd });
  for (const e of ['ymax(v(out))', 'ymin(v(out))', 'cross(v(in), vdd/2, 1, "rise")', 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")',
    'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', 'falltime(v(out), 0.9*vdd, 0.1*vdd)', 'average(-i(V0))*vdd', 'freq(v(in))', 'value(v(out), 3n)', '2*(1+3)^2', '10ns*2']) {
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
  const rejected = ['deriv(W)', 'integ(W)', 'clip(W, 0, 1)', 'average(W)', 'avg(W)', 'rms(W)', 'value(W, 0.5)', 'cross(W, 0.5)', 'risetime(W, 0.1, 0.9)', 'falltime(W, 0.9, 0.1)', 'slewrate(W, 0.1, 0.9)', 'freq(W)', 'period(W)', 'settling(W, 1)', 'bw(W)', 'ugf(W)', 'pm(W)', 'gm(W)'];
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
    'deriv(v(in))': '', 'integ(v(in))': '', 'v(a)*v(b)': '', 'v(a)/v(b)': '', '2/v(in)': '', 'v(in) + 1': '', 'v(a) - v(b)': '', 'sqrt(v(in))': '', 'exp(v(in))': '', 'in': '', 'time': '', 'garbage((': '' };
  for (const [e, u] of Object.entries(units)) ok(Expr.nameUnit(e) === u, `nameUnit(${e}) = '${u}'`, Expr.nameUnit(e));
  ok(run('yvsy(v(b), clip(v(a), 20n, 50n))').xunit === 'V', 'yvsy xunit through clip()');
  console.log(`yvsy checks: ${n - fails} passed, ${fails} failed`);
  if (fails) process.exitCode = 1;
}
