// node tests/touchstone_test.js — checks src/shared/touchstone.js (Touchstone v1 parser, S -> Z/Y, derived vectors)
// against values computed here independently: S from an analytic Y with the closed-form 2×2 formula, cofactor
// inverses for N <= 4, analytic inductor quantities of a π network and of 1-port R-L / R-C. Exit code 1 on any failure.
// Tolerances (relative): S and Y 1e-9 (17-digit text, DB/MA round trip), derived L/Q 1e-6 (Z of the π network is
// ill-conditioned at low frequency: z11 - z12 - z21 + z22 cancels about four digits).
const { Touchstone: T } = require('../src/shared/touchstone.js');
const { Raw } = require('../src/shared/raw.js');
const { Expr } = require('../src/shared/expr.js');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const show = (name, v) => console.log(name.padEnd(48), typeof v === 'string' ? v : JSON.stringify(v));
let seed = 4242;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// ---------------------------------------------------------------- complex helpers (independent of the module)
const C = (re, im = 0) => ({ re, im });
const add = (a, b) => C(a.re + b.re, a.im + b.im), sub = (a, b) => C(a.re - b.re, a.im - b.im);
const mul = (a, b) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a, b) => { const d = b.re * b.re + b.im * b.im; return C((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d); };
const sc = (a, k) => C(a.re * k, a.im * k);
const abs = (a) => Math.hypot(a.re, a.im);
const cerr = (a, b) => abs(sub(a, b)) / Math.max(abs(b), 1e-300);
// S of a 2-port from its Y (closed form): A = z0·Y, S = (I − A)(I + A)⁻¹
function sFromY2(Y, z0) {
  const a = Y.map((r) => r.map((y) => sc(y, z0)));
  const p11 = add(C(1), a[0][0]), p22 = add(C(1), a[1][1]), p12 = a[0][1], p21 = a[1][0];
  const det = sub(mul(p11, p22), mul(p12, p21));
  const inv = [[div(p22, det), div(sc(p12, -1), det)], [div(sc(p21, -1), det), div(p11, det)]];
  const m = [[sub(C(1), a[0][0]), sc(a[0][1], -1)], [sc(a[1][0], -1), sub(C(1), a[1][1])]];
  return [0, 1].map((i) => [0, 1].map((j) => add(mul(m[i][0], inv[0][j]), mul(m[i][1], inv[1][j]))));
}
// determinant by Laplace expansion and inverse by cofactors (brute force, N <= 4)
function det(M) {
  const n = M.length;
  if (n === 1) return M[0][0];
  let s = C(0);
  for (let j = 0; j < n; j++) {
    const minor = M.slice(1).map((r) => r.filter((_, k) => k !== j));
    const t = mul(M[0][j], det(minor));
    s = j % 2 ? sub(s, t) : add(s, t);
  }
  return s;
}
function inv(M) {
  const n = M.length, d = det(M);
  return M.map((_, i) => M.map((__, j) => {
    const minor = M.filter((___, r) => r !== j).map((r) => r.filter((____, k) => k !== i));
    const c = n === 1 ? C(1) : det(minor);
    return div((i + j) % 2 ? sc(c, -1) : c, d);
  }));
}
const matmul = (A, B) => A.map((r, i) => B[0].map((_, j) => r.reduce((s, a, k) => add(s, mul(a, B[k][j])), C(0))));
const eye = (n) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => C(i === j ? 1 : 0)));
const at = (M, k) => M.map((r) => r.map((e) => C(e.re[k], e.im[k])));     // module layout -> matrix at frequency k

// ---------------------------------------------------------------- writing Touchstone text in the three formats
const num = (v) => v.toPrecision(17);
function pair(z, fmt) {
  if (fmt === 'RI') return `${num(z.re)} ${num(z.im)}`;
  const m = abs(z), a = (Math.atan2(z.im, z.re) * 180) / Math.PI;
  return fmt === 'MA' ? `${num(m)} ${num(a)}` : `${num(20 * Math.log10(m))} ${num(a)}`;
}
// file order: 2-port S11 S21 S12 S22 on one line; else row-major, each row on a new line, wrapped after `wrap` pairs
function writeTS(freqs, Sk, { fmt = 'RI', unit = 'GHz', z0 = 50, wrap = 4 } = {}) {
  const U = { Hz: 1, kHz: 1e3, MHz: 1e6, GHz: 1e9 }[unit];
  const N = Sk[0].length, out = [`! written by touchstone_test.js`, `# ${unit} S ${fmt} R ${z0}`];
  freqs.forEach((f, k) => {
    const S = Sk[k];
    if (N === 2) { out.push(`${num(f / U)} ${[S[0][0], S[1][0], S[0][1], S[1][1]].map((z) => pair(z, fmt)).join(' ')}`); return; }
    for (let i = 0; i < N; i++) {
      for (let j0 = 0; j0 < N; j0 += wrap) {
        const ps = S[i].slice(j0, j0 + wrap).map((z) => pair(z, fmt)).join('  ');
        out.push(i === 0 && j0 === 0 ? `${num(f / U)} ${ps}` : `    ${ps}`);
      }
    }
  });
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- π network: series R + jωL, shunt C1 / C2
{
  const R = 2, L = 1e-9, C1 = 100e-15, C2 = 150e-15, z0 = 50;
  const freqs = Array.from({ length: 301 }, (_, k) => k * 0.1e9);
  const Yof = (f) => {
    const w = 2 * Math.PI * f, ys = div(C(1), C(R, w * L));
    return [[add(ys, C(0, w * C1)), sc(ys, -1)], [sc(ys, -1), add(ys, C(0, w * C2))]];
  };
  const Sk = freqs.map((f) => sFromY2(Yof(f), z0));
  // analytic: 1/y11 = Zs ∥ C1 ; zdiff = Zs ∥ (C1 in series with C2)
  const zpar = (f, Ceq) => { const w = 2 * Math.PI * f; return div(C(1), add(div(C(1), C(R, w * L)), C(0, w * Ceq))); };
  const ana = (f) => {
    const w = 2 * Math.PI * f, a = zpar(f, C1), d = zpar(f, (C1 * C2) / (C1 + C2));
    return { l11: a.im / w, q11: a.im / a.re, r11: a.re, ldiff: d.im / w, qdiff: d.im / d.re, rdiff: d.re };
  };
  for (const [fmt, unit] of [['RI', 'GHz'], ['MA', 'Hz'], ['DB', 'GHz'], ['RI', 'MHz'], ['DB', 'kHz']]) {
    const net = T.parse(writeTS(freqs, Sk, { fmt, unit, z0 }), { name: 'pi.s2p' });
    ok(net.nports === 2 && net.z0 === 50 && net.freq.length === 301, `π ${fmt}/${unit}: header`, [net.nports, net.z0, net.freq.length]);
    let fe = 0, se = 0, ye = 0;
    const Y = T.toY(net);
    for (let k = 0; k < freqs.length; k++) {
      fe = Math.max(fe, Math.abs(net.freq[k] - freqs[k]) / Math.max(freqs[k], 1));
      const Sp = at(net.s, k), Yp = at(Y, k), Ya = Yof(freqs[k]);
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) { se = Math.max(se, cerr(Sp[i][j], Sk[k][i][j])); ye = Math.max(ye, cerr(Yp[i][j], Ya[i][j])); }
    }
    ok(fe < 1e-12, `π ${fmt}/${unit}: frequencies in Hz`, fe);
    ok(se < 1e-9, `π ${fmt}/${unit}: S`, se);
    ok(ye < 1e-9, `π ${fmt}/${unit}: toY = analytic Y`, ye);
    const p = T.toPlot(net);
    const col = (nm) => p.vars.findIndex((v) => v.name === nm);
    const de = { l11: 0, q11: 0, r11: 0, ldiff: 0, qdiff: 0, rdiff: 0 };
    for (let k = 1; k < freqs.length; k++) {
      const a = ana(freqs[k]);
      for (const nm of Object.keys(de)) de[nm] = Math.max(de[nm], Math.abs(p.re[col(nm)][k] - a[nm]) / Math.abs(a[nm]));
    }
    for (const nm of Object.keys(de)) ok(de[nm] < 1e-6, `π ${fmt}/${unit}: ${nm} = analytic`, de[nm]);
    if (fmt === 'RI' && unit === 'GHz') {
      show('π max rel. error l11 q11 ldiff qdiff', [de.l11, de.q11, de.ldiff, de.qdiff].map((v) => v.toExponential(2)).join(' '));
      const k = 150, a = ana(freqs[k]);
      show('π at 15 GHz: ldiff (analytic, parsed)', `${a.ldiff.toExponential(9)} ${p.re[col('ldiff')][k].toExponential(9)}`);
      show('π at 15 GHz: l11 (analytic, parsed)', `${a.l11.toExponential(9)} ${p.re[col('l11')][k].toExponential(9)}`);
      ok(Number.isNaN(p.re[col('ldiff')][0]) && Number.isNaN(p.re[col('l11')][0]), 'π: l at f = 0 is NaN');
      ok(Number.isNaN(p.re[col('z11')][0]), 'π: Z at f = 0 is NaN (Y singular at DC: the series branch only)');
      // plot shape and order
      const names = p.vars.map((v) => v.name).join(' ');
      ok(names === 'frequency s11 s12 s21 s22 z11 z12 z21 z22 y11 y12 y21 y22 zdiff ldiff qdiff rdiff l11 q11 r11', 'π: vector order', names);
      ok(p.complex && p.plotname === 'S-Parameter Analysis' && Raw.kind(p) === 'sp' && p.n === 301 && p.re.length === p.vars.length && p.im.length === p.vars.length, 'π: plot shape, kind sp');
      ok(p.vars.find((v) => v.name === 'ldiff').type === 'inductance' && Raw.unitOf('inductance') === 'H' && Raw.unitOf('impedance') === 'Ω' && Raw.unitOf('admittance') === 'S' && Raw.unitOf('capacitance') === 'F' && Raw.unitOf('sparam') === '', 'π: types and units');
      ok(p.im[col('ldiff')].every((v) => v === 0), 'π: derived real quantity has im = 0');
      // through the calculator: real vectors, NaN skipped by the measures
      const ctx = Expr.plotContext(p);
      const lw = Expr.run('ldiff', ctx);
      ok(lw.im === null, 'calculator: ldiff evaluates as a real vector');
      const v15 = Expr.run('value(ldiff, 15G)', ctx);
      ok(Math.abs(v15 - a.ldiff) / a.ldiff < 1e-6, 'calculator: value(ldiff, 15G)', [v15, a.ldiff]);
      const mx = Expr.run('ymax(ldiff)', ctx), mn = Expr.run('ymin(l11)', ctx), xm = Expr.run('xmax(qdiff)', ctx), av = Expr.run('average(ldiff)', ctx);
      ok(Number.isFinite(mx) && Number.isFinite(mn) && Number.isFinite(xm) && xm > 0 && Number.isFinite(av), 'calculator: measures skip the NaN at f = 0', [mx, mn, xm, av]);
      const d21 = Expr.run('db20(s21)', ctx);
      ok(Math.abs(d21.re[100] - 20 * Math.log10(abs(Sk[100][1][0]))) < 1e-9, 'calculator: db20(s21)');
    }
  }
}

// ---------------------------------------------------------------- asymmetric (non-reciprocal) 2-port: ordering
{
  const z0 = 50, freqs = [1e9, 2e9, 5e9];
  // a transconductor-like Y: y21 = 40 mS, y12 = -0.5 mS
  const Yk = freqs.map((f, k) => [[C(2e-3, 1e-3 * (k + 1)), C(-0.5e-3, 0.1e-3)], [C(40e-3, -5e-3 * k), C(1e-3, 2e-3)]]);
  const Sk = Yk.map((Y) => sFromY2(Y, z0));
  ok(cerr(Sk[0][1][0], Sk[0][0][1]) > 1, 'asymmetric: S21 differs from S12 (test premise)');
  for (const fmt of ['RI', 'MA', 'DB']) {
    const net = T.parse(writeTS(freqs, Sk, { fmt }), { name: 'amp.S2P' });
    let e = 0, ye = 0;
    const Y = T.toY(net);
    for (let k = 0; k < freqs.length; k++) for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      e = Math.max(e, cerr(at(net.s, k)[i][j], Sk[k][i][j]));
      ye = Math.max(ye, cerr(at(Y, k)[i][j], Yk[k][i][j]));
    }
    ok(e < 1e-9, `asymmetric ${fmt}: s[i][j] in file order S11 S21 S12 S22`, e);
    ok(ye < 1e-9, `asymmetric ${fmt}: toY = Y`, ye);
  }
  // literal check of the order: 4 distinct values
  const net = T.parse('# GHz S RI R 50\n1 0.11 0 0.21 0 0.12 0 0.22 0\n', { name: 'x.s2p' });
  ok(net.s[0][0].re[0] === 0.11 && net.s[1][0].re[0] === 0.21 && net.s[0][1].re[0] === 0.12 && net.s[1][1].re[0] === 0.22, '2-port literal order S11 S21 S12 S22');
}

// ---------------------------------------------------------------- 1-port series R-L and R-C
{
  const R = 3, L = 2e-9, Cc = 0.5e-12, freqs = [0, 0.5e9, 1e9, 3e9, 10e9];
  for (const z0 of [50, 75]) {
    const sOf = (Z) => div(sub(Z, C(z0)), add(Z, C(z0)));
    const rl = T.toPlot(T.parse(writeTS(freqs, freqs.map((f) => [[sOf(C(R, 2 * Math.PI * f * L))]]), { fmt: 'MA', z0 }), { name: 'rl.s1p' }));
    const names = rl.vars.map((v) => v.name).join(' ');
    ok(names === 'frequency s11 z11 y11 l q r c', `1-port vector order (z0 ${z0})`, names);
    const col = (p, nm) => p.re[p.vars.findIndex((v) => v.name === nm)];
    let e = 0;
    for (let k = 1; k < freqs.length; k++) {
      const w = 2 * Math.PI * freqs[k];
      e = Math.max(e, Math.abs(col(rl, 'l')[k] - L) / L, Math.abs(col(rl, 'r')[k] - R) / R, Math.abs(col(rl, 'q')[k] - w * L / R) / (w * L / R),
        Math.abs(col(rl, 'c')[k] + 1 / (w * w * L)) / (1 / (w * w * L)));
    }
    ok(e < 1e-9, `1-port R-L (z0 ${z0}): l = L, r = R, q = ωL/R, c = -1/(ω²L)`, e);
    ok(Number.isNaN(col(rl, 'l')[0]) && Number.isNaN(col(rl, 'c')[0]) && Math.abs(col(rl, 'r')[0] - R) < 1e-9 && Math.abs(col(rl, 'q')[0]) < 1e-12, `1-port R-L (z0 ${z0}): f = 0: l, c NaN; r = R, q = 0 (1e-12: angle text)`,
      [col(rl, 'l')[0], col(rl, 'c')[0], col(rl, 'r')[0], col(rl, 'q')[0]]);
    const f2 = freqs.slice(1);
    const rc = T.toPlot(T.parse(writeTS(f2, f2.map((f) => [[sOf(C(R, -1 / (2 * Math.PI * f * Cc)))]]), { fmt: 'DB', unit: 'MHz', z0 }), { name: 'rc.s1p' }));
    e = 0;
    for (let k = 0; k < f2.length; k++) {
      const w = 2 * Math.PI * f2[k];
      e = Math.max(e, Math.abs(col(rc, 'c')[k] - Cc) / Cc, Math.abs(col(rc, 'r')[k] - R) / R, Math.abs(col(rc, 'q')[k] + 1 / (w * R * Cc)) * (w * R * Cc),
        Math.abs(col(rc, 'l')[k] + 1 / (w * w * Cc)) * (w * w * Cc));
    }
    ok(e < 1e-9, `1-port R-C (z0 ${z0}): c = C, r = R, q = -1/(ωRC), l = -1/(ω²C)`, e);
  }
}

// ---------------------------------------------------------------- random 3- and 4-port: row-major order, wrapping, identities
for (const N of [3, 4]) {
  const z0 = N === 3 ? 50 : 25, freqs = [1e9, 1.5e9, 4e9, 7e9];
  const Sk = freqs.map(() => Array.from({ length: N }, () => Array.from({ length: N }, () => C((rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6))));
  for (const wrap of [4, 2]) {
    const text = writeTS(freqs, Sk, { fmt: 'RI', z0, wrap });
    const net = T.parse(text, { name: `r.s${N}p` });
    let e = 0;
    for (let k = 0; k < freqs.length; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) e = Math.max(e, cerr(at(net.s, k)[i][j], Sk[k][i][j]));
    ok(e < 1e-15, `${N}-port wrap ${wrap}: row-major s[i][j]`, e);
    const Z = T.toZ(net), Y = T.toY(net);
    let ie = 0, rt = 0, ze = 0;
    for (let k = 0; k < freqs.length; k++) {
      const Zk = at(Z, k), Yk = at(Y, k), P = matmul(Zk, Yk), I = eye(N);
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) ie = Math.max(ie, abs(sub(P[i][j], I[i][j])));
      // S -> Z (module) -> S (brute force): S = (Z − z0 I)(Z + z0 I)⁻¹
      const zi = Zk.map((r, i) => r.map((z, j) => sub(z, C(i === j ? z0 : 0)))), zp = Zk.map((r, i) => r.map((z, j) => add(z, C(i === j ? z0 : 0))));
      const S2 = matmul(zi, inv(zp));
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) rt = Math.max(rt, abs(sub(S2[i][j], Sk[k][i][j])));
      // Z against the brute-force z0 (I + S)(I − S)⁻¹
      const Sm = Sk[k], Ip = Sm.map((r, i) => r.map((s, j) => add(s, C(i === j ? 1 : 0)))), Im = Sm.map((r, i) => r.map((s, j) => sub(C(i === j ? 1 : 0), s)));
      const Zb = matmul(Ip, inv(Im)).map((r) => r.map((z) => sc(z, z0)));
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) ze = Math.max(ze, cerr(Zk[i][j], Zb[i][j]));
    }
    ok(ie < 1e-12, `${N}-port wrap ${wrap}: toZ·toY = I`, ie);
    ok(rt < 1e-12, `${N}-port wrap ${wrap}: S -> Z -> S round trip`, rt);
    ok(ze < 1e-12, `${N}-port wrap ${wrap}: toZ = z0(I+S)(I-S)^-1 (cofactor inverse)`, ze);
    if (wrap === 4 && N === 4) show('4-port max |ZY - I|, |S - S(Z(S))|', `${ie.toExponential(2)} ${rt.toExponential(2)}`);
  }
  const p = T.toPlot(T.parse(writeTS(freqs, Sk, { z0 }), { name: `r.s${N}p` }));
  ok(p.vars.length === 1 + 3 * N * N && !p.vars.some((v) => /^[lqrc]/.test(v.name)), `${N}-port: S, Z, Y only (no inductor quantities)`);
}

// ---------------------------------------------------------------- 10-port names and placement
{
  const N = 10, S = Array.from({ length: N }, (_, i) => Array.from({ length: N }, (_, j) => C((i + 1) / 100, (j + 1) / 1000)));
  const p = T.toPlot(T.parse(writeTS([1e9], [S], { wrap: 4 }), { name: 'big.s10p' }));
  const v = (nm) => { const i = p.vars.findIndex((x) => x.name === nm); return i < 0 ? null : C(p.re[i][0], p.im[i][0]); };
  ok(v('s1_10') && Math.abs(v('s1_10').re - 0.01) < 1e-15 && Math.abs(v('s1_10').im - 0.01) < 1e-15, '10-port: s1_10 = S[0][9]');
  ok(v('s10_1') && Math.abs(v('s10_1').re - 0.1) < 1e-15 && Math.abs(v('s10_1').im - 0.001) < 1e-15, '10-port: s10_1 = S[9][0]');
  ok(v('s110') === null && v('z10_10') !== null, '10-port: underscore names only');
}

// ---------------------------------------------------------------- singular cases
{
  const z0 = 50, Zs = C(5, 10), Zsh = C(20, -30);
  // pure series element: no Z matrix; Y = [[1/Zs, -1/Zs], [-1/Zs, 1/Zs]]
  const d = add(Zs, C(2 * z0)), s11 = div(Zs, d), s21 = div(C(2 * z0), d);
  const ser = T.parse(writeTS([1e9, 2e9], [[[s11, s21], [s21, s11]], [[s11, s21], [s21, s11]]]), { name: 'ser.s2p' });
  const Zser = T.toZ(ser), Yser = T.toY(ser);
  ok(Zser.flat().every((e) => Number.isNaN(e.re[0]) && Number.isNaN(e.im[1])), 'series element: toZ is NaN (singular), no exception');
  ok(cerr(at(Yser, 0)[0][0], div(C(1), Zs)) < 1e-12 && cerr(at(Yser, 0)[0][1], div(C(-1), Zs)) < 1e-12, 'series element: toY = ±1/Zs');
  // ideal shunt element: no Y matrix; Z = Zsh in every entry
  const e = add(sc(Zsh, 2), C(z0)), t11 = div(C(-z0), e), t21 = div(sc(Zsh, 2), e);
  const sh = T.parse(writeTS([1e9], [[[t11, t21], [t21, t11]]]), { name: 'sh.s2p' });
  ok(T.toY(sh).flat().every((x) => Number.isNaN(x.re[0])), 'shunt element: toY is NaN (singular)');
  ok(T.toZ(sh).flat().every((x) => cerr(C(x.re[0], x.im[0]), Zsh) < 1e-12), 'shunt element: toZ = Zsh everywhere');
  const p = T.toPlot(sh);
  ok(Number.isNaN(p.re[p.vars.findIndex((x) => x.name === 'l11')][0]), 'shunt element: l11 NaN (Y singular)');
}

// ---------------------------------------------------------------- defaults, comments, options, noise section
{
  // no option line: GHz S MA R 50
  const a = T.parse('! no option line\n1 0.5 30\n2 0.25 -90\n', { name: 'a.s1p' });
  ok(a.z0 === 50 && a.freq[0] === 1e9 && a.freq[1] === 2e9, 'defaults: GHz, R 50');
  ok(Math.abs(a.s[0][0].re[0] - 0.5 * Math.cos(Math.PI / 6)) < 1e-15 && Math.abs(a.s[0][0].im[0] - 0.25) < 1e-15 && Math.abs(a.s[0][0].im[1] + 0.25) < 1e-15, 'defaults: MA with angles in degrees');
  // option tokens in any order and case, comments everywhere, CRLF, blank lines, later option lines ignored
  const b = T.parse('!header\r\n\r\n# r 75 db mhz s   ! trailing comment\r\n# GHz RI R 50\r\n100 -6.0205999132796239 0 ! -6.02 dB = 0.5\r\n\r\n  200 0 180\r\n', { name: 'B.S1P' });
  ok(b.z0 === 75 && b.freq[0] === 100e6 && b.freq[1] === 200e6, 'options any order/case; first option line wins', [b.z0, b.freq[0]]);
  ok(Math.abs(b.s[0][0].re[0] - 0.5) < 1e-12 && Math.abs(b.s[0][0].re[1] + 1) < 1e-12 && Math.abs(b.s[0][0].im[1]) < 1e-12, 'DB: 20·log10|S|', [b.s[0][0].re[0], b.s[0][0].re[1]]);
  // nports option overrides the name
  ok(T.parse('# hz s ri r 50\n1 0.1 0\n', { nports: 1 }).nports === 1, 'nports option without a name');
  // 2-port with a noise section (frequency drops back) and records wrapped over lines
  const c = T.parse([
    '# GHz S MA R 50', '! network data', '1 0.5 -30 3.0 120', '  0.01 40 0.6 -20', '2 0.4 -60 2.5 100 0.02 30 0.5 -40',
    '! noise parameters', '1 1.2 0.3 45 0.2', '2 1.5 0.35 60 0.25'].join('\n'), { name: 'lna.s2p' });
  ok(c.freq.length === 2 && c.freq[1] === 2e9, 'noise section ignored, wrapped record joined', c.freq.length);
  ok(Math.abs(c.s[1][0].re[0] - 3 * Math.cos((120 * Math.PI) / 180)) < 1e-12 && Math.abs(c.s[0][1].re[1] - 0.02 * Math.cos(Math.PI / 6)) < 1e-12, 'noise file: S21 / S12 placement');
}

// ---------------------------------------------------------------- malformed inputs: the error names the line
{
  const bad = [
    ['too many numbers on a line', '# GHz S RI R 50\n1 0.1 0 0.2 0 0.3 0 0.4 0 0.5\n', 's2p', /line 2/],
    ['incomplete record at end of file', '# GHz S RI R 50\n1 0.1 0\n2 0.1\n', 's1p', /line 3.*incomplete/],
    ['non-numeric token', '! x\n# GHz S RI R 50\n1 0.1 abc\n', 's1p', /line 3.*'abc'/],
    ['no data', '! only a comment\n# GHz S RI R 50\n', 's1p', /line \d+.*without network data/],
    ['frequencies not increasing (1-port)', '# GHz S RI R 50\n1 0.1 0\n2 0.1 0\n1.5 0.1 0\n', 's1p', /line 4.*increase/],
    ['frequency drops back without a noise line (2-port)', '# GHz S RI R 50\n2 0.1 0 0.2 0 0.3 0 0.4 0\n1 0.1 0 0.2 0 0.3 0 0.4 0\n', 's2p', /line 3/],
    ['bad noise line', '# GHz S RI R 50\n2 0.1 0 0.2 0 0.3 0 0.4 0\n1 1 0.3 45 0.2\n1.5 1 0.3\n', 's2p', /line 4.*noise/],
    ['Y-parameters', '# GHz Y RI R 50\n1 0.1 0\n', 's1p', /line 1.*Y-parameter.*not supported/],
    ['Z-parameters', '# MHz Z MA R 50\n1 0.1 0\n', 's1p', /Z-parameter/],
    ['unknown option', '# GHz S XY R 50\n1 0.1 0\n', 's1p', /line 1.*unknown option/],
    ['missing R value', '# GHz S RI R\n1 0.1 0\n', 's1p', /line 1.*reference resistance/],
    ['Touchstone 2 keyword', '[Version] 2.0\n# GHz S RI R 50\n', 's1p', /line 1.*version 1/],
    ['wrong count for a 3-port (row short)', '# GHz S RI R 50\n1 1 0 2 0 3 0\n 4 0 5 0 6 0\n 7 0 8 0\n2 1 0 2 0 3 0\n', 's3p', /line \d/],
  ];
  for (const [what, text, ext, re] of bad) {
    let msg = null;
    try { T.parse(text, { name: 'bad.' + ext }); } catch (e) { msg = e.message; }
    ok(msg != null && re.test(msg), `malformed: ${what}`, msg);
    if (msg) show(`  ${what}`, msg);
  }
  let m = null;
  try { T.parse('1 0.1 0\n', { name: 'noext.txt' }); } catch (e) { m = e.message; }
  ok(m && /ports/.test(m), 'no port count: error', m);
}

// ---------------------------------------------------------------- write: round trip through parse, file layout
{
  const mkNet = (N, freqs, z0) => {
    const n = freqs.length, s = [];
    for (let i = 0; i < N; i++) { s.push([]); for (let j = 0; j < N; j++) s[i].push({ re: new Float64Array(n), im: new Float64Array(n) }); }
    for (let k = 0; k < n; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      // distinct entries (non-reciprocal) so a swapped S12/S21 shows; magnitudes 1e-4 .. 0.9
      const m = 0.9 * Math.pow(10, -4 * rnd()), a = 2 * Math.PI * (rnd() - 0.5);
      s[i][j].re[k] = m * Math.cos(a); s[i][j].im[k] = m * Math.sin(a);
    }
    return { nports: N, z0, freq: Float64Array.from(freqs), s };
  };
  const maxErr = (a, b) => {
    let e = 0;
    for (let i = 0; i < a.nports; i++) for (let j = 0; j < a.nports; j++) for (let k = 0; k < a.freq.length; k++) {
      e = Math.max(e, Math.hypot(a.s[i][j].re[k] - b.s[i][j].re[k], a.s[i][j].im[k] - b.s[i][j].im[k]) / Math.hypot(b.s[i][j].re[k], b.s[i][j].im[k]));
    }
    return e;
  };
  const freqs = [0, 75e6, 1e9, 2.5e9, 30e9];
  for (const N of [1, 2, 3, 4, 5]) {
    const net = mkNet(N, freqs, N === 3 ? 75 : 50);
    for (const [format, unit] of [['RI', 'Hz'], ['MA', 'GHz'], ['DB', 'MHz'], ['ri', 'khz']]) {
      const text = T.write(net, { format, unit, comment: 'line one\nline two' });
      const back = T.parse(text, { name: `w.s${N}p` });
      const fe = Math.max(...freqs.map((f, k) => Math.abs(back.freq[k] - f) / Math.max(f, 1)));
      const tol = format.toUpperCase() === 'RI' ? 1e-11 : 1e-10;      // MA/DB: the polar conversion rounds twice
      ok(back.nports === N && back.z0 === net.z0 && back.freq.length === freqs.length && fe < 1e-11, `write ${N}-port ${format}/${unit}: header and frequencies`, [back.z0, fe]);
      ok(maxErr(back, net) < tol, `write ${N}-port ${format}/${unit}: S round trip`, maxErr(back, net));
      const lines = text.split('\n');
      ok(lines[1] === '! line one' && lines[2] === '! line two', `write ${N}-port ${format}: comment lines`, lines.slice(0, 3));
      ok(lines[3] === `# ${{ hz: 'Hz', ghz: 'GHz', mhz: 'MHz', khz: 'kHz' }[unit.toLowerCase()]} S ${format.toUpperCase()} R ${net.z0}`, `write ${N}-port ${format}: option line`, lines[3]);
      // data lines: 1 + ceil(N/4)·N - (N <= 2 ? N - 1 : 0) lines per frequency, at most 4 pairs on each
      const data = lines.slice(4).filter((l) => l.trim());
      const per = N <= 2 ? 1 : N * Math.ceil(N / 4);
      ok(data.length === per * freqs.length, `write ${N}-port: ${per} line(s) per frequency`, data.length);
      ok(data.every((l, q) => { const t = l.trim().split(/\s+/).length; return t <= 9 && (N > 2 || t === 1 + 2 * N * N); }), `write ${N}-port: at most 4 pairs per line`);
    }
  }
  // 2-port order in the text: S11 S21 S12 S22
  const two = { nports: 2, z0: 50, freq: Float64Array.from([1e9]), s: [[{ re: [0.11], im: [0] }, { re: [0.12], im: [0] }], [{ re: [0.21], im: [0] }, { re: [0.22], im: [0] }]] };
  const row = T.write(two, { digits: 3 }).split('\n')[2].split(/\s+/).map(Number);
  ok(JSON.stringify(row) === JSON.stringify([1e9, 0.11, 0, 0.21, 0, 0.12, 0, 0.22, 0]), 'write 2-port: S11 S21 S12 S22 order', row);
  // a real EM file: parse -> write -> parse is exact to the 12 digits written
  const fs = require('fs');
  const em = T.parse(fs.readFileSync(require('path').join(__dirname, 'fixtures', 'em', 'L_2n0_diffport_nm.s1p'), 'utf8'), { name: 'x.s1p' });
  ok(maxErr(T.parse(T.write(em), { name: 'y.s1p' }), em) < 1e-11, 'write: EM fixture round trip');
  // errors
  const thr = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
  ok(/format/.test(thr(() => T.write(two, { format: 'XY' })) || ''), 'write: bad format is an error');
  ok(/unit/.test(thr(() => T.write(two, { unit: 'THz' })) || ''), 'write: bad unit is an error');
  const bad = { nports: 1, z0: 50, freq: Float64Array.from([1e9]), s: [[{ re: [NaN], im: [0] }]] };
  ok(/not finite/.test(thr(() => T.write(bad)) || ''), 'write: NaN is an error');
}

console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
