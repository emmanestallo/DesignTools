// node tests/emmodel_test.js [extra.s1p|extra.s2p ...] — checks src/shared/emmodel.js (lumped inductor model fitted
// to EM S-parameters). Exit code 1 on any failure.
//  1. topology: evaluate() equals a brute-force nodal analysis built here from elementList() alone (complex nodal
//     admittance matrix, internal nodes eliminated, Y -> S by the explicit 2×2 inverse), both kinds, K = 0, 1, 2
//  2. recovery: S synthesized by that nodal analysis from known elements -> fit -> the same elements (noise-free);
//     with seeded Gaussian noise (σ = 1e-3 on Re and Im of every S entry): L and Q of the fit against the true model
//  3. real EM data (tests/fixtures/em, plus any files given on the command line): element signs, Rdc, low-frequency
//     L, self-resonance, L and Q over 0.1 GHz .. 0.6·SRF, |ΔS| over the fit band; a table per file; physics estimates
//  4. 'auto' sections: same K on data decimated by 2; two runs bit-identical
//  5. error cases; 6. netlist text against elementList
//  7. centre-tapped 3-port model ('ct3'): evaluate() against a brute-force nodal analysis of elementList() with the
//     coupled inductors stamped by their inverse inductance matrix; recovery of known elements from synthetic data
//     (two port orders, K = 0 and 1), with seeded noise; the centre-tap rules (name, inductance, given); refusals
//     (an isolated third port, bad terminal names, a bad port number); determinism; passivity; the netlist text
const fs = require('fs');
const path = require('path');
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI } = require('../src/shared/ui.js');
const { Touchstone: T } = require('../src/shared/touchstone.js');
const { EM } = require('../src/shared/em.js');
const { EMModel } = require('../src/shared/emmodel.js');
EM.use({ parseSI, Touchstone: T });
EMModel.use({ Touchstone: T });

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, typeof detail === 'string' ? detail : JSON.stringify(detail)); } };
const show = (name, v) => console.log(name.padEnd(52), typeof v === 'string' ? v : JSON.stringify(v));
let seed = 20261129;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const gauss = () => { const u = Math.max(rnd(), 1e-300), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const g3 = (x) => (x == null ? '-' : Number(x).toPrecision(4));
const pct = (x) => `${(100 * x).toFixed(2)} %`;

// ---------------------------------------------------------------- complex helpers (independent of the module)
const C = (re, im = 0) => ({ re, im });
const add = (a, b) => C(a.re + b.re, a.im + b.im), sub = (a, b) => C(a.re - b.re, a.im - b.im);
const mul = (a, b) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a, b) => { const d = b.re * b.re + b.im * b.im; return C((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d); };
const abs = (a) => Math.hypot(a.re, a.im);

// ---------------------------------------------------------------- brute-force nodal analysis from an element list
// s: complex frequency (jω for AC). Ports: ind3 a and b against sub; ind2 a against b. Returns the port Y matrix.
function nodalY(list, kind, s) {
  const ref = kind === 'ind3' ? 'sub' : 'b', ports = kind === 'ind3' ? ['a', 'b'] : ['a'];
  const names = [...ports];
  for (const e of list) for (const n of [e.a, e.b]) if (n !== ref && !names.includes(n)) names.push(n);
  const N = names.length, Y = Array.from({ length: N }, () => Array.from({ length: N }, () => C(0)));
  const ix = (n) => (n === ref ? -1 : names.indexOf(n));
  for (const e of list) {
    const y = e.kind === 'res' ? C(1 / e.value) : e.kind === 'cap' ? mul(s, C(e.value)) : div(C(1), mul(s, C(e.value)));
    const i = ix(e.a), j = ix(e.b);
    if (i >= 0) Y[i][i] = add(Y[i][i], y);
    if (j >= 0) Y[j][j] = add(Y[j][j], y);
    if (i >= 0 && j >= 0) { Y[i][j] = sub(Y[i][j], y); Y[j][i] = sub(Y[j][i], y); }
  }
  // eliminate the internal nodes one by one (Schur complement)
  for (let m = N - 1; m >= ports.length; m--) {
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Y[i][j] = sub(Y[i][j], div(mul(Y[i][m], Y[m][j]), Y[m][m]));
  }
  return ports.map((_, i) => ports.map((__, j) => Y[i][j]));
}
// S = (I − z0·Y)(I + z0·Y)⁻¹, explicit inverse for N = 1, 2
function sOfY(Y, z0) {
  if (Y.length === 1) { const a = mul(C(z0), Y[0][0]); return [[div(sub(C(1), a), add(C(1), a))]]; }
  const A = Y.map((r) => r.map((y) => mul(C(z0), y)));
  const p11 = add(C(1), A[0][0]), p22 = add(C(1), A[1][1]);
  const det = sub(mul(p11, p22), mul(A[0][1], A[1][0]));
  const inv = [[div(p22, det), div(C(-A[0][1].re, -A[0][1].im), det)], [div(C(-A[1][0].re, -A[1][0].im), det), div(p11, det)]];
  const M = [[sub(C(1), A[0][0]), C(-A[0][1].re, -A[0][1].im)], [C(-A[1][0].re, -A[1][0].im), sub(C(1), A[1][1])]];
  return [0, 1].map((i) => [0, 1].map((j) => add(mul(M[i][0], inv[0][j]), mul(M[i][1], inv[1][j]))));
}
// a net (Touchstone.parse shape) synthesized by nodal analysis; f = 0 from the DC limit (inductors shorted): only
// the series resistance between a and b remains, the shunt capacitors are open
function synth(model, freqs, z0 = 50) {
  const list = EMModel.elementList(model), N = model.kind === 'ind3' ? 2 : 1, n = freqs.length, s = [];
  for (let i = 0; i < N; i++) { s.push([]); for (let j = 0; j < N; j++) s[i].push({ re: new Float64Array(n), im: new Float64Array(n) }); }
  freqs.forEach((f, k) => {
    let S;
    if (f === 0) {
      const g = 1 / model.elements.rdc;
      S = sOfY(N === 1 ? [[C(g)]] : [[C(g), C(-g)], [C(-g), C(g)]], z0);
    } else S = sOfY(nodalY(list, model.kind, C(0, 2 * Math.PI * f)), z0);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { s[i][j].re[k] = S[i][j].re; s[i][j].im[k] = S[i][j].im; }
  });
  return { nports: N, z0, freq: Float64Array.from(freqs), s };
}
const grid = (n, fstop) => Array.from({ length: n }, (_, k) => (k * fstop) / (n - 1));
const mk = (kind, el) => ({ kind, z0: 50, fmax: 30e9, elements: { shunt: [], ...el } });
const plotCols = (net) => {
  const p = T.toPlot(net), suf = net.nports === 1 ? '' : 'diff';
  const col = (nm) => p.re[p.vars.findIndex((v) => v.name === nm)];
  return { f: p.re[0], L: col('l' + suf), Q: col('q' + suf) };
};

// physically sized like the PDK's 2-turn, 254 µm coil on TopMetal2
const SH = [{ cox: 55e-15, rsub: 3000, csub: 20e-15 }, { cox: 62e-15, rsub: 2500, csub: 24e-15 }];
const MODELS = {
  'ind2 K=0': mk('ind2', { rdc: 1.64, l0: 1.6e-9, skin: [], cp: 30e-15 }),
  'ind2 K=1': mk('ind2', { rdc: 1.64, l0: 1.55e-9, skin: [{ r: 1.6, l: 60e-12 }], cp: 30e-15 }),
  'ind2 K=2': mk('ind2', { rdc: 1.64, l0: 1.53e-9, skin: [{ r: 0.8, l: 60e-12 }, { r: 1.2, l: 16e-12 }], cp: 30e-15 }),
  'ind3 K=0': mk('ind3', { rdc: 1.62, l0: 1.6e-9, skin: [], cp: 27e-15, shunt: SH }),
  'ind3 K=1': mk('ind3', { rdc: 1.62, l0: 1.56e-9, skin: [{ r: 1.5, l: 60e-12 }], cp: 27e-15, shunt: SH }),
  'ind3 K=2': mk('ind3', { rdc: 1.62, l0: 1.54e-9, skin: [{ r: 0.8, l: 60e-12 }, { r: 1.2, l: 16e-12 }], cp: 27e-15, shunt: SH }),
};

// ---------------------------------------------------------------- 1. topology cross-check
{
  const freqs = grid(201, 40e9).slice(1);
  let worst = 0;
  for (const [name, m] of Object.entries(MODELS)) {
    const a = EMModel.evaluate(m, freqs), b = synth(m, freqs);
    let e = 0;
    for (let i = 0; i < a.nports; i++) for (let j = 0; j < a.nports; j++) for (let k = 0; k < freqs.length; k++) {
      e = Math.max(e, Math.hypot(a.s[i][j].re[k] - b.s[i][j].re[k], a.s[i][j].im[k] - b.s[i][j].im[k]));
    }
    worst = Math.max(worst, e);
    ok(e < 1e-9, `A1 ${name}: evaluate() = nodal analysis of elementList()`, e);
    // the element list: names unique, positive values, terminals present
    const list = EMModel.elementList(m), K = m.elements.skin.length;
    ok(new Set(list.map((x) => x.name)).size === list.length && list.every((x) => x.value > 0), `A1 ${name}: unique names, positive values`);
    ok(list.length === 3 + 2 * K + (m.kind === 'ind3' ? 6 : 0), `A1 ${name}: element count`, list.length);
    // DC point of evaluate: only Rdc between a and b
    const d = EMModel.evaluate(m, [0]);
    if (m.kind === 'ind2') ok(Math.abs(d.s[0][0].re[0] - (1.64 - 50) / (1.64 + 50)) < 1e-15 && d.s[0][0].im[0] === 0, `A1 ${name}: S at DC = (Rdc − z0)/(Rdc + z0)`);
    else ok(Math.abs(d.s[1][0].re[0] - 100 / (100 + 1.62)) < 1e-14, `A1 ${name}: S21 at DC = 2z0/(2z0 + Rdc)`, d.s[1][0].re[0]);
  }
  show('A1 max |S_evaluate − S_nodal| (6 models, 200 f)', worst.toExponential(2));
  // node names: stable order
  const names = EMModel.elementList(MODELS['ind3 K=2']).map((e) => `${e.name}:${e.a}-${e.b}`).join(' ');
  ok(names === 'Rdc:a-n1 L0:n1-n2 Rs1:n2-n3 Ls1:n2-n3 Rs2:n3-b Ls2:n3-b Cp:a-b Cox1:a-n4 Rsub1:n4-sub Csub1:n4-sub Cox2:b-n5 Rsub2:n5-sub Csub2:n5-sub', 'A1 element names and nodes (ind3 K=2)', names);
}

// ---------------------------------------------------------------- 2. recovery
const relEl = (a, b) => {
  // max relative difference over all elements of two models of the same shape
  const la = EMModel.elementList(a), lb = EMModel.elementList(b);
  if (la.length !== lb.length) return Infinity;
  let e = 0, at = '';
  la.forEach((x, i) => { const d = Math.abs(x.value - lb[i].value) / lb[i].value; if (d > e) { e = d; at = x.name; } });
  return { e, at };
};
{
  const freqs = grid(401, 30e9);
  for (const name of ['ind2 K=1', 'ind2 K=2', 'ind3 K=0', 'ind3 K=1', 'ind3 K=2']) {
    const truth = MODELS[name], K = truth.elements.skin.length;
    const data = synth(truth, freqs);
    const r = EMModel.fit(data, { sections: K });
    ok(r.ok, `A2 ${name}: fit ok`, r.error);
    if (!r.ok) continue;
    const { e, at } = relEl(r.model, truth);
    ok(e < 0.01, `A2 ${name}: every element within 1 % (noise-free)`, `${at} ${pct(e)}`);
    show(`A2 ${name} noise-free: max element error`, `${pct(e)} (${at}), auto K = ${EMModel.fit(data).model.report.sections}`);
  }
  // noise: σ = 1e-3 on Re and Im of each S entry, independent
  for (const name of ['ind2 K=1', 'ind3 K=1', 'ind3 K=2']) {
    const truth = MODELS[name];
    const clean = synth(truth, freqs), noisy = synth(truth, freqs);
    for (const row of noisy.s) for (const x of row) for (let k = 0; k < freqs.length; k++) { x.re[k] += 1e-3 * gauss(); x.im[k] += 1e-3 * gauss(); }
    const r = EMModel.fit(noisy);
    ok(r.ok, `A2 ${name} noisy: fit ok`, r.error);
    if (!r.ok) continue;
    const srf = EM.summary(clean).srf;
    const A = plotCols(EMModel.evaluate(r.model, freqs)), B = plotCols(clean);
    let le = 0, qe = 0, lat = 0, qat = 0;
    for (let k = 0; k < freqs.length; k++) {
      if (freqs[k] < 0.1e9 || freqs[k] > 0.6 * srf) continue;
      const l = Math.abs(A.L[k] / B.L[k] - 1), q = Math.abs(A.Q[k] / B.Q[k] - 1);
      if (l > le) { le = l; lat = freqs[k]; }
      if (q > qe) { qe = q; qat = freqs[k]; }
    }
    ok(le < 0.02, `A2 ${name} noisy: L error < 2 % up to 0.6·SRF`, pct(le));
    ok(qe < 0.10, `A2 ${name} noisy: Q error < 10 % up to 0.6·SRF`, pct(qe));
    show(`A2 ${name} noise 1e-3: L / Q error vs truth`, `${pct(le)} at ${g3(lat / 1e9)} GHz / ${pct(qe)} at ${g3(qat / 1e9)} GHz (0.1 GHz .. ${g3(0.6 * srf / 1e9)} GHz), K = ${r.model.report.sections}, elements within ${pct(relEl(r.model, truth).e || 0)}`);
  }
}

// ---------------------------------------------------------------- 3. real EM data
const FIX = path.join(__dirname, 'fixtures', 'em');
const files = [path.join(FIX, 'L_2n0_diffport_nm.s1p'), path.join(FIX, 'L_2n0_2port_nm.s2p'), ...process.argv.slice(2)].filter((f) => fs.existsSync(f));
const EPS0 = 8.8541878128e-12;
const fits = {};
for (const file of files) {
  const name = path.basename(file);
  const net = T.parse(fs.readFileSync(file, 'utf8'), { name });
  const r = EMModel.fit(net, { source: name });
  ok(r.ok, `A3 ${name}: fit ok`, r.error);
  if (!r.ok) continue;
  const m = r.model, el = m.elements, rep = m.report, N = net.nports;
  fits[name] = { net, model: m };
  const list = EMModel.elementList(m);
  ok(list.every((e) => Number.isFinite(e.value) && e.value > 0), `A3 ${name}: all elements positive and finite`);
  // the data's low-frequency resistance and inductance, here from the lowest points directly (not the module's
  // asymptote): 1 port Z11, 2 ports the series branch −2/(Y12 + Y21) (well conditioned at low frequency)
  const series = (n) => {
    if (N === 1) return T.toZ(n)[0][0];
    const Y = T.toY(n), len = n.freq.length, out = { re: new Float64Array(len), im: new Float64Array(len) };
    for (let k = 0; k < len; k++) { const z = div(C(-2), add(C(Y[0][1].re[k], Y[0][1].im[k]), C(Y[1][0].re[k], Y[1][0].im[k]))); out.re[k] = z.re; out.im[k] = z.im; }
    return out;
  };
  const M = EMModel.evaluate(m, net.freq);
  const zd = series(net), zm = series(M), f = net.freq;
  const rLow = zd.re[0], rdcErr = Math.abs(el.rdc - rLow) / rLow;
  let ld = 0, lm = 0, nl = 0;
  for (let k = 0; k < f.length; k++) if (f[k] > 0 && f[k] <= 0.5e9) { ld += zd.im[k] / (2 * Math.PI * f[k]); lm += zm.im[k] / (2 * Math.PI * f[k]); nl++; }
  const lLowErr = Math.abs(lm / ld - 1);
  const srfD = EM.summary(net).srf, srfM = EM.summary(M).srf, srfErr = Math.abs(srfM / srfD - 1);
  const A = plotCols(M), B = plotCols(net);
  let le = 0, qe = 0, lat = 0, qat = 0;
  for (let k = 0; k < f.length; k++) {
    if (f[k] < 0.1e9 || f[k] > 0.6 * srfD) continue;
    const l = Math.abs(A.L[k] / B.L[k] - 1), q = Math.abs(A.Q[k] / B.Q[k] - 1);
    if (l > le) { le = l; lat = f[k]; }
    if (q > qe) { qe = q; qat = f[k]; }
  }
  let se = 0;
  for (let k = 0; k < f.length; k++) {
    if (f[k] > m.fmax * (1 + 1e-12)) continue;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) se = Math.max(se, Math.hypot(M.s[i][j].re[k] - net.s[i][j].re[k], M.s[i][j].im[k] - net.s[i][j].im[k]));
  }
  ok(rdcErr < 0.03, `A3 ${name}: Rdc within 3 % of the data at ${g3(f[0] / 1e9)} GHz`, pct(rdcErr));
  ok(lLowErr < 0.01, `A3 ${name}: low-frequency L (mean over 0 .. 0.5 GHz) within 1 %`, pct(lLowErr));
  ok(srfErr < 0.03, `A3 ${name}: self-resonance within 3 %`, [srfD, srfM]);
  ok(le < 0.02, `A3 ${name}: L within 2 % over 0.1 GHz .. 0.6·SRF`, `${pct(le)} at ${lat}`);
  ok(qe < 0.08, `A3 ${name}: Q within 8 % over 0.1 GHz .. 0.6·SRF`, `${pct(qe)} at ${qat}`);
  ok(se <= 0.02, `A3 ${name}: |S_model − S_data| <= 0.02 over the fit band`, se);
  console.log(`\nA3 ${name}: ${N}-port, ${rep.points} points to ${g3(m.fmax / 1e9)} GHz, K = ${rep.sections} (cost per residual K=0,1,2: ${rep.cost.series.map((x) => x.toFixed(3)).join(', ')})`);
  console.log('   element        value');
  for (const e of list) console.log(`   ${e.name.padEnd(8)} ${e.a.padStart(3)}-${e.b.padEnd(4)} ${e.value.toExponential(4)} ${{ res: 'Ohm', ind: 'H', cap: 'F' }[e.kind]}`);
  console.log(`   Rdc ${el.rdc.toFixed(4)} Ohm vs data ${rLow.toFixed(4)} (${pct(rdcErr)}); L(0..0.5 GHz) ${(lm / nl * 1e9).toFixed(4)} nH vs ${(ld / nl * 1e9).toFixed(4)} (${pct(lLowErr)})`);
  console.log(`   SRF ${g3(srfM / 1e9)} GHz vs data ${g3(srfD / 1e9)} (${pct(srfErr)}); L err max ${pct(le)} at ${g3(lat / 1e9)} GHz; Q err max ${pct(qe)} at ${g3(qat / 1e9)} GHz; |dS| max ${se.toExponential(2)} (module: max ${rep.sErrMax.toExponential(2)}, rms ${rep.sErrRms.toExponential(2)})`);
  console.log(`   Ldc ${(rep.ldcModel * 1e9).toFixed(4)} nH (data asymptote ${(rep.ldcData * 1e9).toFixed(4)}); warnings: ${rep.warnings.length ? rep.warnings.join(' | ') : 'none'}`);
  // physics: Rdc of the 1.6 mm × 12 µm × 3 µm TopMetal2 trace (σ = 3.03e7 S/m); Cox of half the trace over 11 µm
  // of oxide (εr 4.1): parallel plate, and an isolated microstrip of the same w/h (Hammerstad–Jensen) as an upper
  // fringing estimate; substrate relaxation Rsub·Csub against ε_Si·ρ (11.9, 0.5 Ω·m)
  const len = 1.6e-3, w = 12e-6, t = 3e-6, tox = 11e-6, er = 4.1;
  const rEst = len / (3.03e7 * w * t);
  console.log(`   physics: Rdc / R(trace 1.6 mm, 12 um x 3 um TopMetal2) = ${el.rdc.toFixed(3)} / ${rEst.toFixed(3)} = ${(el.rdc / rEst).toFixed(2)} (the rest: underpass on TopMetal1, vias, leads)`);
  if (N === 2) {
    const plate = (EPS0 * er * (len / 2) * w) / tox;
    const u = w / tox, eeff = (er + 1) / 2 + ((er - 1) / 2) / Math.sqrt(1 + 12 / u);
    const z0ms = (120 * Math.PI) / (Math.sqrt(eeff) * (u + 1.393 + 0.667 * Math.log(u + 1.444)));
    const ms = (Math.sqrt(eeff) / (299792458 * z0ms)) * (len / 2);
    el.shunt.forEach((s, i) => {
      console.log(`   physics: Cox${i + 1} ${g3(s.cox * 1e15)} fF vs parallel plate ${g3(plate * 1e15)} fF (x${(s.cox / plate).toFixed(2)}), isolated microstrip ${g3(ms * 1e15)} fF; Rsub*Csub ${g3(s.rsub * s.csub * 1e12)} ps vs eps_Si*rho ${g3(11.9 * EPS0 * 0.5 * 1e12)} ps`);
      ok(s.cox > plate && s.cox < 1.2 * ms, `A3 ${name}: Cox${i + 1} between the parallel-plate and the isolated-microstrip estimate`, [s.cox, plate, ms]);
    });
  }
  ok(el.rdc > rEst && el.rdc < 1.5 * rEst, `A3 ${name}: Rdc between 1 and 1.5 times the trace's own resistance`, [el.rdc, rEst]);
}
if (!fs.existsSync(path.join(FIX, 'L_2n0_2port_nm.s2p'))) console.log('\nNOTE: tests/fixtures/em/L_2n0_2port_nm.s2p is missing: no full-accuracy 2-port data checked');

// ---------------------------------------------------------------- 4. auto sections: decimation, determinism
for (const [name, { net }] of Object.entries(fits)) {
  const keep = [];
  for (let k = 0; k < net.freq.length; k += 2) keep.push(k);
  const dec = { nports: net.nports, z0: net.z0, freq: Float64Array.from(keep.map((k) => net.freq[k])), s: net.s.map((row) => row.map((x) => ({ re: Float64Array.from(keep.map((k) => x.re[k])), im: Float64Array.from(keep.map((k) => x.im[k])) }))) };
  const a = EMModel.fit(net), b = EMModel.fit(dec), c = EMModel.fit(net);
  ok(a.ok && b.ok && a.model.report.sections === b.model.report.sections, `A4 ${name}: auto K stable under decimation by 2`, [a.model.report.sections, b.ok && b.model.report.sections]);
  ok(JSON.stringify(a.model) === JSON.stringify(c.model) && EMModel.netlist(a.model) === EMModel.netlist(c.model), `A4 ${name}: two runs bit-identical`);
  show(`A4 ${name}: K full / decimated; cost ratios`, `${a.model.report.sections} / ${b.model.report.sections}; full ${a.model.report.cost.series.map((x) => x.toFixed(3)).join(', ')}; decimated ${b.model.report.cost.series.map((x) => x.toFixed(3)).join(', ')}`);
}

// ---------------------------------------------------------------- 5. errors
{
  const freqs = grid(401, 30e9);
  const good = synth(MODELS['ind2 K=1'], freqs);
  const err = (net, opts, re, what) => {
    const r = EMModel.fit(net, opts);
    ok(!r.ok && re.test(r.error || ''), `A5 ${what}`, r.ok ? 'fit succeeded' : r.error);
    if (!r.ok) show(`A5 ${what}`, r.error);
  };
  const cut = (net, n) => ({ ...net, freq: net.freq.slice(0, n), s: net.s.map((row) => row.map((x) => ({ re: x.re.slice(0, n), im: x.im.slice(0, n) }))) });
  err(cut(good, 8), {}, /only 8 frequency points.*at least 10/, 'fewer than 10 points in the data');
  err(good, { fmax: 0.5e9 }, /only 7 frequency points up to 500 MHz.*at least 10/, 'fewer than 10 points in the band');
  err(good, { fmax: 50e6 }, /below the second frequency point/, 'fmax below the second point');
  const nan = synth(MODELS['ind2 K=1'], freqs);
  nan.s[0][0].im[123] = NaN;
  err(nan, {}, /not finite at 9\.225 GHz/, 'non-finite data');
  // a capacitor (series R-C, 1 pF) and an open-ish shunt C as 1-port data
  const cap = { nports: 1, z0: 50, freq: Float64Array.from(freqs.slice(1)), s: [[{ re: new Float64Array(400), im: new Float64Array(400) }]] };
  freqs.slice(1).forEach((f, k) => { const z = C(2, -1 / (2 * Math.PI * f * 1e-12)), s = div(sub(z, C(50)), add(z, C(50))); cap.s[0][0].re[k] = s.re; cap.s[0][0].im[k] = s.im; });
  err(cap, {}, /not an inductor/, 'capacitor-like 1-port: not an inductor');
  // 3-port
  const three = { nports: 3, z0: 50, freq: Float64Array.from(freqs), s: Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({ re: new Float64Array(401), im: new Float64Array(401) }))) };
  err(three, {}, /3-port data.*not supported/, '3-port: not supported');
  err(good, { sections: 3 }, /sections '3'/, 'sections 3: not supported');
  ok(EMModel.fit(good, { sections: 0 }).ok && EMModel.fit(good, { fmax: 10e9 }).model.fmax === 10e9, 'A5 sections 0 and an explicit fmax work');
}

// ---------------------------------------------------------------- 6. netlist
for (const [name, mdl] of [...Object.entries(fits).map(([n, x]) => [n, x.model]), ['ind3 K=2 (hand-made)', MODELS['ind3 K=2']]]) {
  const text = EMModel.netlist(mdl, { name: 'L 2n0/test' });
  const lines = text.split('\n').filter((l) => l.trim());
  const sub = lines.findIndex((l) => /^\.subckt /i.test(l)), end = lines.findIndex((l) => /^\.ends/i.test(l));
  const list = EMModel.elementList(mdl);
  const hdr = lines[sub].split(/\s+/);
  ok(sub >= 0 && end === lines.length - 1 && hdr[1] === 'L_2n0_test' && hdr.slice(2).join(' ') === (mdl.kind === 'ind3' ? 'a b sub' : 'a b'), `A6 ${name}: .subckt header and .ends`, lines[sub]);
  ok(lines.slice(0, sub).every((l) => l.startsWith('*')), `A6 ${name}: only comments before .subckt`);
  const body = lines.slice(sub + 1, end).map((l) => l.split(/\s+/));
  ok(body.length === list.length, `A6 ${name}: one line per element`, [body.length, list.length]);
  const seen = new Set();
  let good = true, sfx = true;
  for (const e of list) {
    const ln = body.filter((t) => t[0] === e.name);
    if (ln.length !== 1) { good = false; continue; }
    const [, a, b, v] = ln[0];
    seen.add(e.name);
    if (a !== e.a || b !== e.b || Math.abs(Number(v) / e.value - 1) > 1e-11 || ln[0].length !== 4) good = false;
    if (!/^\d\.\d+e[-+]\d+$/.test(v)) sfx = false;
    if (e.name[0].toLowerCase() !== { res: 'r', ind: 'l', cap: 'c' }[e.kind]) good = false;
  }
  ok(good && seen.size === list.length, `A6 ${name}: every element once, same nodes and value (1e-11), SPICE letter = kind`);
  ok(sfx, `A6 ${name}: values in plain exponent notation (no SI suffix)`);
  const nodes = new Set(body.flatMap((t) => [t[1], t[2]]));
  const want = new Set(list.flatMap((e) => [e.a, e.b]));
  ok([...nodes].every((n) => want.has(n)) && ['a', 'b'].every((n) => nodes.has(n)) && (mdl.kind === 'ind3') === nodes.has('sub'), `A6 ${name}: node names consistent`, [...nodes]);
  ok(/^[\x20-\x7e\n]*$/.test(text), `A6 ${name}: ASCII only`);
  if (name.startsWith('L_2n0_diffport')) console.log('\n' + text);
}

// ---------------------------------------------------------------- 7. centre-tapped 3-port model
{
  // nodal analysis with coupled inductors: ports a, b, ct against sub; each 'mut' couples two inductors (branch
  // impedance s·[[L1, M], [M, L2]], M = k·sqrt(L1·L2), stamped as A^T·Zb⁻¹·A)
  const nodal3 = (list, s) => {
    const ports = ['a', 'b', 'ct'], names = [...ports];
    for (const e of list) if (e.kind !== 'mut') for (const n of [e.a, e.b]) if (n !== 'sub' && !names.includes(n)) names.push(n);
    const N = names.length, Y = Array.from({ length: N }, () => Array.from({ length: N }, () => C(0)));
    const ix = (n) => (n === 'sub' ? -1 : names.indexOf(n));
    const stamp = (i, j, y) => { if (i >= 0) Y[i][i] = add(Y[i][i], y); if (j >= 0) Y[j][j] = add(Y[j][j], y); if (i >= 0 && j >= 0) { Y[i][j] = sub(Y[i][j], y); Y[j][i] = sub(Y[j][i], y); } };
    const coupled = new Set(list.filter((e) => e.kind === 'mut').flatMap((e) => [e.l1, e.l2]));
    for (const e of list) {
      if (e.kind === 'mut' || coupled.has(e.name)) continue;
      stamp(ix(e.a), ix(e.b), e.kind === 'res' ? C(1 / e.value) : e.kind === 'cap' ? mul(s, C(e.value)) : div(C(1), mul(s, C(e.value))));
    }
    for (const m of list.filter((e) => e.kind === 'mut')) {
      const L1 = list.find((e) => e.name === m.l1), L2 = list.find((e) => e.name === m.l2), M = m.value * Math.sqrt(L1.value * L2.value);
      const det = L1.value * L2.value - M * M;           // Zb⁻¹ = (1/s)·[[L2, −M], [−M, L1]]/det
      const g = [[L2.value / det, -M / det], [-M / det, L1.value / det]].map((r) => r.map((v) => div(C(v), s)));
      const br = [L1, L2].map((e) => [ix(e.a), ix(e.b)]);
      for (let p = 0; p < 2; p++) for (let q = 0; q < 2; q++) {
        for (const [ni, si] of [[br[p][0], 1], [br[p][1], -1]]) for (const [nj, sj] of [[br[q][0], 1], [br[q][1], -1]]) {
          if (ni >= 0 && nj >= 0) Y[ni][nj] = add(Y[ni][nj], mul(C(si * sj), g[p][q]));
        }
      }
    }
    for (let m = N - 1; m >= ports.length; m--) for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Y[i][j] = sub(Y[i][j], div(mul(Y[i][m], Y[m][j]), Y[m][m]));
    return ports.map((_, i) => ports.map((__, j) => Y[i][j]));
  };
  const truth = (K, ports) => ({ kind: 'ct3', z0: 50, ports, terminals: { a: 'la', b: 'lb', ct: 'ct', sub: 'sub' },
    elements: { rdc: 1.6, l0: 1.9e-9, skin: K ? [{ r: 1.5, l: 0.12e-9 }] : [], cp: 25e-15, m: 0.3e-9,
      shunt: [{ cox: 60e-15, rsub: 2500, csub: 25e-15 }, { cox: 62e-15, rsub: 2400, csub: 24e-15 }, { cox: 30e-15, rsub: 4000, csub: 12e-15 }] } });
  const freqs3 = Array.from({ length: 501 }, (_, i) => i * 50e6);
  // 7a. topology: evaluate() (T-network equations) = nodal analysis of the element list (K element)
  {
    let e = 0;
    for (const K of [0, 1]) {
      const mdl = truth(K, { a: 1, b: 3, ct: 2 }), Sev = EMModel.evaluate(mdl, freqs3);
      const Yev = T.toY(Sev), list = EMModel.elementList(mdl), idx = [0, 2, 1];   // role (a, b, ct) -> port index
      for (const k of [3, 50, 200, 397]) {
        const Yn = nodal3(list, C(0, 2 * Math.PI * freqs3[k]));
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const y = C(Yev[idx[i]][idx[j]].re[k], Yev[idx[i]][idx[j]].im[k]); e = Math.max(e, abs(sub(y, Yn[i][j])) / abs(Yn[i][j])); }
      }
    }
    ok(e < 1e-9, 'A7 topology: evaluate() = nodal analysis of elementList() with the coupled inductors (K = 0, 1; 4 f)', e);
    show('A7 topology: max relative Y difference', e.toExponential(2));
    const list = EMModel.elementList(truth(1, { a: 1, b: 2, ct: 3 }));
    const kab = list.find((x) => x.kind === 'mut'), L0a = list.find((x) => x.name === 'L0a');
    ok(kab && kab.l1 === 'L0a' && kab.l2 === 'L0b' && Math.abs(kab.value - 0.3 / 0.65) < 1e-12 && Math.abs(L0a.value - 0.65e-9) < 1e-21, 'A7 elementList: Kab couples L0a, L0b, k = M/(L0/2 − M), L0a = L0/2 − M', [kab, L0a]);
    ok(!EMModel.elementList({ ...truth(0, { a: 1, b: 2, ct: 3 }), elements: { ...truth(0, {}).elements, m: 0 } }).some((x) => x.kind === 'mut'), 'A7 elementList: no K element when M = 0');
  }
  // 7b. recovery from synthetic data, two port orders, K = 0 and 1; then with noise
  const relErr = (a, b) => Math.abs(a / b - 1);
  const check = (name, got, want, tol) => {
    const g = got.elements, w = want.elements;
    // shunts: the elements when noise-free; with noise the branch's capacitance and conductance at fmax/4 and fmax/2
    // (the substrate branch is the least determined part, as for the 2-port model: its admittance is what the data fixes)
    const ysh = (sh, f) => { const w = 2 * Math.PI * f, th = w * sh.rsub * sh.csub, d = 1 + th * th; return div(C(1), C(sh.rsub / d, -sh.rsub * th / d - 1 / (w * sh.cox))); };
    const fq = [got.fmax / 4, got.fmax / 2];
    const errs = { rdc: relErr(g.rdc, w.rdc), l0: relErr(g.l0, w.l0), m: relErr(g.m, w.m), cp: relErr(g.cp, w.cp),
      ...(tol.shuntY ? {
        shuntC: Math.max(...g.shunt.flatMap((x, i) => fq.map((f) => relErr(ysh(x, f).im, ysh(w.shunt[i], f).im)))),
        shuntG: Math.max(...g.shunt.flatMap((x, i) => fq.map((f) => relErr(ysh(x, f).re, ysh(w.shunt[i], f).re)))),
      } : {
        cox: Math.max(...g.shunt.map((x, i) => relErr(x.cox, w.shunt[i].cox))), csub: Math.max(...g.shunt.map((x, i) => relErr(x.csub, w.shunt[i].csub))),
        rsub: Math.max(...g.shunt.map((x, i) => relErr(x.rsub, w.shunt[i].rsub))) }) };
    if (w.skin.length) { errs.skinR = relErr(g.skin[0].r, w.skin[0].r); errs.skinL = relErr(g.skin[0].l, w.skin[0].l); }
    const bad = Object.entries(errs).filter(([k, v]) => !(v <= (tol[k] != null ? tol[k] : tol.all)));
    ok(!bad.length && g.skin.length === w.skin.length, `A7 ${name}: elements recovered`, { bad, K: g.skin.length });
    show(`A7 ${name}: largest element error`, `${pct(Math.max(...Object.values(errs)))} (${Object.entries(errs).map(([k, v]) => `${k} ${(100 * v).toFixed(2)}`).join(', ')})`);
  };
  for (const [K, ports, names] of [[0, { a: 1, b: 2, ct: 3 }, ['la', 'lb', 'ct']], [1, { a: 1, b: 3, ct: 2 }, ['p1', 'p2', 'p3']]]) {
    const want = truth(K, ports), net = EMModel.evaluate(want, freqs3);
    const r = EMModel.fit(net, { names, terminals: want.terminals });
    ok(r.ok, `A7 K=${K} ports ${JSON.stringify(ports)}: fit ok`, r.error);
    if (!r.ok) continue;
    ok(JSON.stringify(r.model.ports) === JSON.stringify(ports) && r.model.report.ct3.ctRule === (names[2] === 'ct' ? 'name' : 'inductance'), `A7 K=${K}: centre tap found (${names[2] === 'ct' ? 'by name' : 'by inductance'})`, [r.model.ports, r.model.report.ct3.ctRule]);
    check(`K=${K} noise-free`, r.model, want, { all: 1e-4 });
    const rep = r.model.report;
    ok(rep.lErr.max < 1e-6 && rep.qErr.max < 1e-6 && rep.ct3.lcmErr.max < 1e-6 && rep.ct3.passivity.min > -1e-12 && !rep.warnings.length, `A7 K=${K}: report errors ~0, passive, no warnings`, { l: rep.lErr.max, q: rep.qErr.max, lcm: rep.ct3.lcmErr.max, pas: rep.ct3.passivity, w: rep.warnings });
    // noise: σ = 5e-4 (Gaussian, seeded) on Re and Im of every entry
    const noisy = { nports: 3, z0: 50, freq: net.freq, s: net.s.map((row) => row.map((c) => ({ re: c.re.map((x) => x + 5e-4 * gauss()), im: c.im.map((x) => x + 5e-4 * gauss()) }))) };
    const rn = EMModel.fit(noisy, { names, terminals: want.terminals });
    ok(rn.ok, `A7 K=${K} noisy: fit ok`, rn.error);
    if (rn.ok) {
      check(`K=${K} noise 5e-4`, rn.model, want, { all: 0.02, shuntY: true, shuntC: 0.05, shuntG: 0.25, skinR: 0.1, skinL: 0.1 });
      // L, Q, Lcm of the noisy fit against the true model from 0.5 GHz to 0.6·SRF
      const F = EMModel.figures3(EMModel.evaluate(rn.model, freqs3), rn.model.ports), Ft = EMModel.figures3(EMModel.evaluate(want, freqs3), want.ports);
      const srf = rn.model.report.srfData;
      let el = 0, eq = 0, ec = 0;
      freqs3.forEach((f, k) => { if (f < 0.5e9 || f > 0.6 * srf) return; el = Math.max(el, relErr(F.ldiff[k], Ft.ldiff[k])); eq = Math.max(eq, relErr(F.qdiff[k], Ft.qdiff[k])); ec = Math.max(ec, relErr(F.lcm[k], Ft.lcm[k])); });
      ok(el < 0.005 && eq < 0.03 && ec < 0.02, `A7 K=${K} noisy: L, Q, Lcm of the fit within 0.5 %, 3 %, 2 % of the true model (0.5 GHz .. 0.6 SRF)`, { el, eq, ec });
      show(`A7 K=${K} noisy: L / Q / Lcm against the true model`, `${pct(el)} / ${pct(eq)} / ${pct(ec)}`);
    }
  }
  // 7c. centre-tap rules and refusals
  {
    const net = EMModel.evaluate(truth(1, { a: 1, b: 3, ct: 2 }), freqs3);
    const byInd = EMModel.centreTap(net, { names: ['x', 'y', 'z'] }), byName = EMModel.centreTap(net, { names: ['x', 'tap', 'z'] }), given = EMModel.centreTap(net, { ctPort: 1 });
    ok(byInd.ctPort === 2 && byInd.rule === 'inductance' && byName.ctPort === 2 && byName.rule === 'name' && given.ctPort === 1 && given.rule === 'given' && JSON.stringify(given.ports) === '{"a":2,"b":3,"ct":1}',
      'A7 centreTap: inductance rule, name rule (tap), a given port', [byInd, byName, given]);
    // the wrong tap (an end) is refused with the halves' reason
    const wrong = EMModel.fit(net, { ctPort: 1 });
    ok(!wrong.ok && /^3-port data: the inductor model needs a 1-port result.*not a centre-tapped inductor/.test(wrong.error), 'A7 an end chosen as the centre tap: refused with the reason', wrong.error);
    // an isolated third port (2-port inductor data plus a matched port)
    const two = EMModel.evaluate({ kind: 'ind3', z0: 50, elements: { rdc: 1.6, l0: 1.9e-9, skin: [], cp: 25e-15, shunt: [{ cox: 60e-15, rsub: 2500, csub: 25e-15 }, { cox: 60e-15, rsub: 2500, csub: 25e-15 }] } }, freqs3);
    const iso = { nports: 3, z0: 50, freq: two.freq, s: [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i < 2 && j < 2 ? two.s[i][j] : { re: new Float64Array(501), im: new Float64Array(501) }))) };
    const ri = EMModel.fit(iso, {});
    ok(!ri.ok && /^3-port data: the inductor model needs a 1-port result.*not a centre-tapped inductor.*not supported$/.test(ri.error), 'A7 isolated third port: refused, the reason given', ri.error);
    ok(EMModel.refusal(iso) === ri.error && EMModel.refusal(net) === null && EMModel.refusal(two) === null, 'A7 refusal(): same reason as fit, null for a centre-tapped 3-port and a 2-port');
    ok(/4-port data.*4 ports \(multi-terminal coils\) are not supported/.test(EMModel.refusal({ nports: 4, freq: [1], s: [] }) || ''), 'A7 4 ports: refused by the port count');
    for (const [t, re] of [[{ a: 'la', b: 'la', ct: 'ct', sub: 'sub' }, /used twice/], [{ a: 'n3' }, /internal node names/], [{ sub: '0' }, /is not a name/], [{ ct: 'c t' }, /is not a name/]]) {
      const r = EMModel.fit(net, { terminals: t });
      ok(!r.ok && re.test(r.error), `A7 terminal names ${JSON.stringify(t)}: refused`, r.error);
    }
    ok(/port 1, 2 or 3/.test(EMModel.fit(net, { ctPort: 4 }).error || ''), 'A7 ctPort 4: refused');
    // determinism and the S-domain record
    const a = EMModel.fit(net, { names: ['x', 'y', 'z'] }), b = EMModel.fit(net, { names: ['x', 'y', 'z'] });
    ok(JSON.stringify(a.model) === JSON.stringify(b.model) && EMModel.netlist(a.model, { name: 'c' }) === EMModel.netlist(b.model, { name: 'c' }), 'A7 two fits bit-identical (model and netlist)');
    // netlist: the terminal names on the .subckt line, the K line, the nodes of the element list
    const mdl = EMModel.fit(net, { names: ['x', 'y', 'z'], terminals: { a: 'la', b: 'lb', ct: 'vc', sub: 'bulk' } }).model;
    const text = EMModel.netlist(mdl, { name: 'dco ind' }), lines = text.split('\n').filter((l) => l.trim() && !l.startsWith('*'));
    const list = EMModel.elementList(mdl), map = { a: 'la', b: 'lb', ct: 'vc', sub: 'bulk' };
    let good = lines[0] === '.subckt dco_ind la lb vc bulk' && lines[lines.length - 1] === '.ends dco_ind' && lines.length === list.length + 2;
    for (const e of list) {
      const t = lines.find((l) => l.split(/\s+/)[0] === e.name);
      const want = e.kind === 'mut' ? [e.name, e.l1, e.l2] : [e.name, map[e.a] || e.a, map[e.b] || e.b];
      if (!t || t.split(/\s+/).slice(0, 3).join(' ') !== want.join(' ') || Math.abs(Number(t.split(/\s+/)[3]) / e.value - 1) > 1e-11) good = false;
    }
    ok(good && /^Kab L0a L0b /m.test(text) && /^[\x20-\x7e\n]*$/.test(text), 'A7 netlist: terminal names, one line per element, K line, ASCII', lines.slice(0, 3));
  }
}

console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
