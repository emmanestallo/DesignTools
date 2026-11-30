// node tests/emmodel_spice.js [out-dir] [model.s2p] [model.s1p] — the fitted EM inductor models (src/shared/emmodel.js)
// in a circuit simulator. Fits the 2-port and the 1-port data (defaults: tests/fixtures/em), writes the subcircuits
// with EMModel.netlist and runs ngspice in batch (decks and results in out-dir, default $TMPDIR/emmodel_spice):
//  B1 AC: Y of the 2-port subcircuit (two copies in one run: 1 V AC on port a with b shorted, and on port b with a
//     shorted; Y_ij = −I(V_j source of copy i)) against Touchstone.toY(EMModel.evaluate()) at 20 frequencies across
//     the fit band, 1e-6 relative; the same for Z11 of the 1-port subcircuit. With Xyce installed, the same 2-port
//     deck through Xyce (to the digits Xyce prints).
//  B2 noise: .noise at terminal a with b and sub grounded: onoise² = 4·k·T·Re(Zin) of the model (Zin = 1/Y11), at 5
//     frequencies, 0.5 %; T = 300.15 K (27 °C, ngspice's default), k = 1.380649e-23 J/K.
//  B3 transient: the 2-port model (differential, sub grounded) with an ideal capacitor across a-b chosen so that the
//     tank resonates at 5 GHz, ring-down from v(a) = 0.5 V, v(b) = −0.5 V. Predicted from the model's own impedance
//     zdiff (evaluate -> toZ): f0 where Im(1/zdiff + jωC) = 0, Q = ω0/(2G)·dB/dω there; ringing at f0·√(1 − 1/(4Q²)),
//     envelope time constant τ = 2Q/ω0. Measured: zero crossings of v(a) − v(b) after 1 ns (linear interpolation;
//     frequency = half-periods counted over the span) and the peaks between them (parabola through the 3 samples
//     around each extremum; τ from a least-squares line through ln|peak| against time). Limits 1 % and 3 %.
//  B4 centre-tapped 3-port model (kind 'ct3', the coupling of the halves as a K element / VACASK mutual): from the
//     s3p file given as the fifth argument [ct port, default automatic], else from synthetic data of a known circuit.
//     AC: Y of the subcircuit (three copies, 1 V AC at one terminal, the others and sub grounded) against
//     Touchstone.toY(EMModel.evaluate()) at 20 frequencies, 1e-6 in ngspice, 1e-5 in Xyce and VACASK (where installed);
//     noise at terminal a (b, ct, sub grounded): onoise² = 4kT·Re(1/Y_aa) within 0.5 %; transient: differential
//     ring-down with ct and sub grounded and an ideal capacitor across a-b (resonance at 5 GHz) against f0 and Q from
//     the model's Zdiff (1 % and 3 %), as in B3.
// Exit code 1 on any failure.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { Touchstone: T } = require('../src/shared/touchstone.js');
const { EMModel } = require('../src/shared/emmodel.js');
EMModel.use({ Touchstone: T });

const FIX = path.join(__dirname, 'fixtures', 'em');
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'emmodel_spice'));
const f2 = process.argv[3] || path.join(FIX, 'L_2n0_2port_nm.s2p');
const f1 = process.argv[4] || path.join(FIX, 'L_2n0_diffport_nm.s1p');
const f3 = process.argv[5] || null, ct3Port = process.argv[6] ? parseInt(process.argv[6], 10) : null;
const exe = (name, local) => (process.env[name.toUpperCase()] || (fs.existsSync(local) ? local : name));
const NGSPICE = exe('ngspice', path.join(os.homedir(), 'eda', 'tools', 'ngspice', 'bin', 'ngspice'));
const XYCE = exe('xyce', path.join(os.homedir(), 'eda', 'tools', 'xyce', 'bin', 'Xyce'));
const VACASK = exe('vacask', path.join(os.homedir(), 'eda', 'tools', 'vacask', 'bin', 'vacask'));
fs.mkdirSync(out, { recursive: true });

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, typeof detail === 'string' ? detail : JSON.stringify(detail)); } };
const show = (name, v) => console.log(name.padEnd(50), typeof v === 'string' ? v : JSON.stringify(v));
const C = (re, im = 0) => ({ re, im });
const add = (a, b) => C(a.re + b.re, a.im + b.im), sub = (a, b) => C(a.re - b.re, a.im - b.im);
const mul = (a, b) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a, b) => { const d = b.re * b.re + b.im * b.im; return C((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d); };
const abs = (a) => Math.hypot(a.re, a.im);
const at = (M, i, j, k) => C(M[i][j].re[k], M[i][j].im[k]);

function run(cmd, args, deck) {
  const r = spawnSync(cmd, args, { cwd: out, encoding: 'utf8', timeout: 300000 });
  fs.writeFileSync(path.join(out, deck + '.log'), (r.stdout || '') + (r.stderr || ''));
  if (r.error || r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.error ? r.error.message : 'exit ' + r.status}): see ${path.join(out, deck + '.log')}`);
}
function ngspice(name, text) {
  fs.writeFileSync(path.join(out, name + '.cir'), text);
  run(NGSPICE, ['-b', name + '.cir'], name);
}
// wrdata with wr_singlescale + wr_vecnames: a header line, then the scale and re (im) per vector
const table = (file) => fs.readFileSync(path.join(out, file), 'utf8').trim().split('\n').slice(1).map((l) => l.trim().split(/\s+/).map(Number));
const CTRL = ['set wr_singlescale', 'set wr_vecnames', 'option numdgt=15'];

function fitFile(file, name) {
  const net = T.parse(fs.readFileSync(file, 'utf8'), { name: path.basename(file) });
  const r = EMModel.fit(net, { source: path.basename(file) });
  if (!r.ok) throw new Error(`${file}: ${r.error}`);
  fs.writeFileSync(path.join(out, name + '.cir'), EMModel.netlist(r.model, { name }));
  return r.model;
}

if (!fs.existsSync(f2)) { console.log(`no 2-port data ${f2}: give a .s2p file as the second argument`); process.exit(1); }
const m2 = fitFile(f2, 'emind3'), m1 = fitFile(f1, 'emind2');
show('2-port data / model', `${path.basename(f2)}: K = ${m2.report.sections}, fit band to ${(m2.fmax / 1e9).toFixed(3)} GHz`);
show('1-port data / model', `${path.basename(f1)}: K = ${m1.report.sections}, fit band to ${(m1.fmax / 1e9).toFixed(3)} GHz`);

// ---------------------------------------------------------------- B1 AC
{
  const fa = m2.fmax / 20, fb = m2.fmax;
  ngspice('b1_ac2', ['* B1: Y of the 2-port model', '.include emind3.cir',
    'X1 a1 b1 0 emind3', 'Va1 a1 0 dc 0 ac 1', 'Vb1 b1 0 dc 0 ac 0',
    'X2 a2 b2 0 emind3', 'Va2 a2 0 dc 0 ac 0', 'Vb2 b2 0 dc 0 ac 1',
    '.control', ...CTRL, `ac lin 20 ${fa} ${fb}`, 'wrdata b1_ac2.txt i(Va1) i(Vb1) i(Va2) i(Vb2)', '.endc', '.end', ''].join('\n'));
  const rows = table('b1_ac2.txt');
  const freqs = rows.map((r) => r[0]);
  const Y = T.toY(EMModel.evaluate(m2, freqs));
  let e = 0;
  rows.forEach((r, k) => {
    // columns: f, Va1 (re im), Vb1, Va2, Vb2; Y11 = −I(Va1), Y21 = −I(Vb1), Y12 = −I(Va2), Y22 = −I(Vb2)
    const ys = [[C(-r[1], -r[2]), C(-r[5], -r[6])], [C(-r[3], -r[4]), C(-r[7], -r[8])]];
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) e = Math.max(e, abs(sub(ys[i][j], at(Y, i, j, k))) / abs(at(Y, i, j, k)));
  });
  ok(rows.length === 20 && e < 1e-6, 'B1 2-port: ngspice Y = evaluate() Y within 1e-6 (20 f)', e);
  show('B1 2-port: max |Y_ngspice − Y_model| / |Y_model|', `${e.toExponential(2)} over ${rows.length} f, ${(fa / 1e9).toFixed(3)} .. ${(fb / 1e9).toFixed(3)} GHz`);

  const ga = m1.fmax / 20, gb = m1.fmax;
  ngspice('b1_ac1', ['* B1: Z11 of the 1-port model', '.include emind2.cir', 'X1 a 0 emind2', 'V1 a 0 dc 0 ac 1',
    '.control', ...CTRL, `ac lin 20 ${ga} ${gb}`, 'wrdata b1_ac1.txt i(V1)', '.endc', '.end', ''].join('\n'));
  const r1 = table('b1_ac1.txt');
  const Z = T.toZ(EMModel.evaluate(m1, r1.map((r) => r[0])));
  let e1 = 0;
  r1.forEach((r, k) => { const z = div(C(1), C(-r[1], -r[2])); e1 = Math.max(e1, abs(sub(z, at(Z, 0, 0, k))) / abs(at(Z, 0, 0, k))); });
  ok(r1.length === 20 && e1 < 1e-6, 'B1 1-port: ngspice Z11 = evaluate() Z11 within 1e-6 (20 f)', e1);
  show('B1 1-port: max |Z_ngspice − Z_model| / |Z_model|', `${e1.toExponential(2)} over ${r1.length} f, ${(ga / 1e9).toFixed(3)} .. ${(gb / 1e9).toFixed(3)} GHz`);

  // the same 2-port deck through Xyce (reader compatibility; Xyce prints fewer digits)
  if (fs.existsSync(XYCE) || process.env.XYCE) {
    fs.writeFileSync(path.join(out, 'b1_xyce.cir'), ['* B1 in Xyce', '.include emind3.cir',
      'X1 a1 b1 0 emind3', 'Va1 a1 0 dc 0 ac 1', 'Vb1 b1 0 dc 0 ac 0', 'X2 a2 b2 0 emind3', 'Va2 a2 0 dc 0 ac 0', 'Vb2 b2 0 dc 0 ac 1',
      // Xyce puts FREQ first by itself
      `.ac lin 20 ${fa} ${fb}`, '.print ac format=noindex IR(Va1) II(Va1) IR(Vb1) II(Vb1) IR(Va2) II(Va2) IR(Vb2) II(Vb2)', '.end', ''].join('\n'));
    run(XYCE, ['b1_xyce.cir'], 'b1_xyce');
    const xr = fs.readFileSync(path.join(out, 'b1_xyce.cir.FD.prn'), 'utf8').trim().split('\n').slice(1).filter((l) => /^\s*[-+0-9]/.test(l)).map((l) => l.trim().split(/\s+/).map(Number));
    const YX = T.toY(EMModel.evaluate(m2, xr.map((r) => r[0])));
    let ex = 0;
    xr.forEach((r, k) => {
      const ys = [[C(-r[1], -r[2]), C(-r[5], -r[6])], [C(-r[3], -r[4]), C(-r[7], -r[8])]];
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) ex = Math.max(ex, abs(sub(ys[i][j], at(YX, i, j, k))) / abs(at(YX, i, j, k)));
    });
    ok(xr.length === 20 && ex < 1e-5, 'B1 2-port in Xyce: Y = evaluate() Y within 1e-5 (Xyce output digits)', ex);
    show('B1 2-port Xyce: max relative Y error', `${ex.toExponential(2)} over ${xr.length} f`);
  } else show('B1 Xyce', 'not installed: skipped');
}

// ---------------------------------------------------------------- B2 noise
{
  const k = 1.380649e-23, Tk = 300.15;
  const fa = m2.fmax / 10, fb = 0.9 * m2.fmax;
  ngspice('b2_noise', ['* B2: output noise at a, b and sub grounded', '.include emind3.cir', 'X1 a 0 0 emind3', 'Iin 0 a dc 0 ac 1', '.temp 27',
    '.control', ...CTRL, `noise v(a) Iin lin 5 ${fa} ${fb}`, 'setplot noise1', 'wrdata b2_noise.txt onoise_spectrum', '.endc', '.end', ''].join('\n'));
  const rows = table('b2_noise.txt');
  const Y = T.toY(EMModel.evaluate(m2, rows.map((r) => r[0])));
  let e = 0;
  const lines = [];
  rows.forEach((r, i) => {
    const zin = div(C(1), at(Y, 0, 0, i)), want = 4 * k * Tk * zin.re, got = r[1] * r[1];
    e = Math.max(e, Math.abs(got / want - 1));
    lines.push(`${(r[0] / 1e9).toFixed(2)} GHz: ${got.toExponential(5)} vs 4kT·Re(Zin) ${want.toExponential(5)} V²/Hz (Re Zin ${zin.re.toFixed(3)} Ω)`);
  });
  ok(rows.length === 5 && e < 0.005, 'B2 2-port: onoise² = 4kT·Re(Zin) within 0.5 % (5 f)', e);
  show('B2 max |onoise² / (4kT Re Zin) − 1| (T = 300.15 K)', `${e.toExponential(2)}`);
  for (const l of lines) console.log('   ' + l);
  // the 1-port model too
  ngspice('b2_noise1', ['* B2: output noise of the 1-port model', '.include emind2.cir', 'X1 a 0 emind2', 'Iin 0 a dc 0 ac 1', '.temp 27',
    '.control', ...CTRL, `noise v(a) Iin lin 5 ${m1.fmax / 10} ${0.9 * m1.fmax}`, 'setplot noise1', 'wrdata b2_noise1.txt onoise_spectrum', '.endc', '.end', ''].join('\n'));
  const r1 = table('b2_noise1.txt');
  const Z = T.toZ(EMModel.evaluate(m1, r1.map((r) => r[0])));
  let e1 = 0;
  r1.forEach((r, i) => { e1 = Math.max(e1, Math.abs((r[1] * r[1]) / (4 * k * Tk * Z[0][0].re[i]) - 1)); });
  ok(r1.length === 5 && e1 < 0.005, 'B2 1-port: onoise² = 4kT·Re(Z11) within 0.5 % (5 f)', e1);
  show('B2 1-port max |onoise² / (4kT Re Z11) − 1|', e1.toExponential(2));
}

// ---------------------------------------------------------------- B3 transient ring-down
{
  const zd = (f) => {
    const Z = T.toZ(EMModel.evaluate(m2, [f]));
    return sub(add(at(Z, 0, 0, 0), at(Z, 1, 1, 0)), add(at(Z, 0, 1, 0), at(Z, 1, 0, 0)));
  };
  const w5 = 2 * Math.PI * 5e9;
  const Ct = -div(C(1), zd(5e9)).im / w5;           // Im(1/zdiff + jωCt) = 0 at 5 GHz
  const Yt = (f) => { const y = div(C(1), zd(f)); return C(y.re, y.im + 2 * Math.PI * f * Ct); };
  // f0: bisection on Im(Yt) (a parallel resonance: B goes from − to +)
  let lo = 4e9, hi = 6e9;
  for (let i = 0; i < 100; i++) { const mid = 0.5 * (lo + hi); if (Yt(mid).im < 0) lo = mid; else hi = mid; }
  const f0 = 0.5 * (lo + hi), w0 = 2 * Math.PI * f0, h = 1e-4 * f0;
  const dB = (Yt(f0 + h).im - Yt(f0 - h).im) / (2 * Math.PI * 2 * h), G = Yt(f0).re;
  const Q = (w0 / (2 * G)) * dB, fdPred = f0 * Math.sqrt(1 - 1 / (4 * Q * Q)), tauPred = (2 * Q) / w0;
  show('B3 tank: Ct, f0, Q (from zdiff of the model)', `${(Ct * 1e15).toFixed(3)} fF, ${(f0 / 1e9).toFixed(6)} GHz, Q = ${Q.toFixed(3)}`);
  ngspice('b3_tran', ['* B3: ring-down of the model inductor with an ideal capacitor', '.include emind3.cir', 'X1 a b 0 emind3', `Ct a b ${Ct.toExponential(12)}`,
    '.ic v(a)=0.5 v(b)=-0.5', '.options method=trap reltol=1e-7 abstol=1e-15 vntol=1e-10',
    '.control', ...CTRL, 'tran 0.25p 8n 0 0.25p uic', 'wrdata b3_tran.txt v(a) v(b)', '.endc', '.end', ''].join('\n'));
  const rows = table('b3_tran.txt');
  const t = rows.map((r) => r[0]), v = rows.map((r) => r[1] - r[2]);
  const t0 = 1e-9;
  const zc = [];
  for (let i = 1; i < t.length; i++) if (t[i - 1] >= t0 && v[i - 1] !== 0 && Math.sign(v[i]) !== Math.sign(v[i - 1])) zc.push(t[i - 1] + (t[i] - t[i - 1]) * v[i - 1] / (v[i - 1] - v[i]));
  const fdMeas = (zc.length - 1) / (2 * (zc[zc.length - 1] - zc[0]));
  const pk = [];
  for (let c = 1; c < zc.length; c++) {
    let im = -1;
    for (let i = 0; i < t.length; i++) if (t[i] > zc[c - 1] && t[i] < zc[c] && (im < 0 || Math.abs(v[i]) > Math.abs(v[im]))) im = i;
    if (im < 1 || im >= t.length - 1) continue;
    // parabola through the three samples around the extremum (non-uniform steps)
    const [x0, x1, x2] = [t[im - 1], t[im], t[im + 1]], [y0, y1, y2] = [v[im - 1], v[im], v[im + 1]];
    const d = (x0 - x1) * (x0 - x2) * (x1 - x2);
    const A = (x2 * (y1 - y0) + x1 * (y0 - y2) + x0 * (y2 - y1)) / d, B = (x2 * x2 * (y0 - y1) + x1 * x1 * (y2 - y0) + x0 * x0 * (y1 - y2)) / d;
    const xv = -B / (2 * A), yv = y1 + A * (xv - x1) * (xv - x1) + B * (xv - x1) + 2 * A * x1 * (xv - x1);
    pk.push([xv, Math.log(Math.abs(yv))]);
  }
  const n = pk.length, sx = pk.reduce((s, p) => s + p[0], 0), sy = pk.reduce((s, p) => s + p[1], 0);
  const sxx = pk.reduce((s, p) => s + p[0] * p[0], 0), sxy = pk.reduce((s, p) => s + p[0] * p[1], 0);
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx), tauMeas = -1 / slope;
  ok(Math.abs(fdMeas / fdPred - 1) < 0.01, 'B3 ringing frequency within 1 % of the prediction', [fdMeas, fdPred]);
  ok(Math.abs(tauMeas / tauPred - 1) < 0.03, 'B3 decay time constant within 3 % of the prediction', [tauMeas, tauPred]);
  show('B3 ringing f: measured / predicted', `${(fdMeas / 1e9).toFixed(6)} / ${(fdPred / 1e9).toFixed(6)} GHz (${(100 * (fdMeas / fdPred - 1)).toFixed(4)} %), ${zc.length} zero crossings`);
  show('B3 envelope tau: measured / predicted', `${(tauMeas * 1e12).toFixed(2)} / ${(tauPred * 1e12).toFixed(2)} ps (${(100 * (tauMeas / tauPred - 1)).toFixed(3)} %), ${n} peaks, Q from tau = ${(Math.PI * fdMeas * tauMeas).toFixed(3)}`);
  // the exact natural frequency of the tank: the zero of det Y_nodal(s) (sub = ground) of elementList + Ct, by
  // Newton in the complex s plane from the prediction. The f0/Q prediction above is first order in 1/Q²; this one
  // checks the waveform extraction itself.
  const list = [...EMModel.elementList(m2), { kind: 'cap', a: 'a', b: 'b', value: Ct }];
  const names = [];
  for (const e of list) for (const nd of [e.a, e.b]) if (nd !== 'sub' && !names.includes(nd)) names.push(nd);
  const det = (s) => {
    const N = names.length, Y = Array.from({ length: N }, () => Array.from({ length: N }, () => C(0)));
    for (const e of list) {
      const y = e.kind === 'res' ? C(1 / e.value) : e.kind === 'cap' ? mul(s, C(e.value)) : div(C(1), mul(s, C(e.value)));
      const i = names.indexOf(e.a), j = names.indexOf(e.b);
      if (i >= 0) Y[i][i] = add(Y[i][i], y);
      if (j >= 0) Y[j][j] = add(Y[j][j], y);
      if (i >= 0 && j >= 0) { Y[i][j] = sub(Y[i][j], y); Y[j][i] = sub(Y[j][i], y); }
    }
    let d = C(1);
    for (let c = 0; c < N; c++) {
      let p = c;
      for (let r = c + 1; r < N; r++) if (abs(Y[r][c]) > abs(Y[p][c])) p = r;
      if (p !== c) { [Y[p], Y[c]] = [Y[c], Y[p]]; d = C(-d.re, -d.im); }
      d = mul(d, Y[c][c]);
      for (let r = c + 1; r < N; r++) { const fct = div(Y[r][c], Y[c][c]); for (let j = c; j < N; j++) Y[r][j] = sub(Y[r][j], mul(fct, Y[c][j])); }
    }
    return d;
  };
  let s = C(-1 / tauPred, 2 * Math.PI * fdPred);
  for (let it = 0; it < 60; it++) {
    const hs = C(0, 1e-6 * abs(s)), d0 = det(s), step = div(mul(d0, hs), sub(det(add(s, hs)), d0));
    s = sub(s, step);
    if (abs(step) < 1e-12 * abs(s)) break;
  }
  const fdPole = s.im / (2 * Math.PI), tauPole = -1 / s.re;
  ok(Math.abs(fdMeas / fdPole - 1) < 1e-4 && Math.abs(tauMeas / tauPole - 1) < 1e-3, 'B3 waveform = exact natural frequency of the tank (1e-4, 1e-3)', [fdMeas, fdPole, tauMeas, tauPole]);
  show('B3 exact pole: f, tau (measured − pole)', `${(fdPole / 1e9).toFixed(6)} GHz, ${(tauPole * 1e12).toFixed(2)} ps (${(100 * (fdMeas / fdPole - 1)).toFixed(5)} %, ${(100 * (tauMeas / tauPole - 1)).toFixed(4)} %)`);
}

// ---------------------------------------------------------------- B4 centre-tapped 3-port model
{
  const { Raw } = require('../src/shared/raw.js');
  let net3, src3;
  if (f3) { net3 = T.parse(fs.readFileSync(f3, 'utf8'), { name: path.basename(f3) }); src3 = path.basename(f3); } else {
    // synthetic data: a known centre-tapped circuit (ports 1, 3 = ends, port 2 = tap) at 0..25 GHz
    const truth = { kind: 'ct3', z0: 50, ports: { a: 1, b: 3, ct: 2 }, elements: { rdc: 1.6, l0: 1.9e-9, skin: [{ r: 1.5, l: 0.12e-9 }], cp: 25e-15, m: 0.3e-9,
      shunt: [{ cox: 60e-15, rsub: 2500, csub: 25e-15 }, { cox: 62e-15, rsub: 2400, csub: 24e-15 }, { cox: 30e-15, rsub: 4000, csub: 12e-15 }] } };
    net3 = EMModel.evaluate(truth, Array.from({ length: 501 }, (_, i) => i * 50e6)); src3 = 'synthetic';
  }
  const r3 = EMModel.fit(net3, { source: src3, ctPort: ct3Port, names: ['p1', 'p2', 'p3'], terminals: { a: 'la', b: 'lb', ct: 'ct', sub: 'sub' } });
  if (!r3.ok) throw new Error(`3-port fit: ${r3.error}`);
  const m3 = r3.model, P = m3.ports;
  fs.writeFileSync(path.join(out, 'emct.cir'), EMModel.netlist(m3, { name: 'emct' }));
  show('3-port data / model', `${src3}: ports ${JSON.stringify(P)}, K = ${m3.report.sections}, k = ${m3.report.ct3.k.toFixed(4)}, fit band to ${(m3.fmax / 1e9).toFixed(3)} GHz`);
  const fa = m3.fmax / 20, fb = m3.fmax;
  // terminal order of the subcircuit: la lb ct sub; copy i drives terminal i (la, lb, ct)
  const term = ['a', 'b', 'ct'];
  const copies = term.map((t, i) => ({ nodes: term.map((u) => `${u}${i}`), drive: i }));
  const spiceDeck = (title, ctl) => ['* ' + title, '.include emct.cir',
    ...copies.flatMap((c, i) => [`X${i} ${c.nodes.join(' ')} 0 emct`, ...c.nodes.map((nd, j) => `V${term[j]}${i} ${nd} 0 dc 0 ac ${j === i ? 1 : 0}`)]), ...ctl, '.end', ''].join('\n');
  // Y in the role order (a, b, ct) from the model: toY of evaluate() reordered by the ports
  const roleY = (freqs) => {
    const Y = T.toY(EMModel.evaluate(m3, freqs)), idx = [P.a - 1, P.b - 1, P.ct - 1];
    return (i, j, k) => at(Y, idx[i], idx[j], k);
  };
  const cmpY = (rows, cur) => {          // cur(row, copy, terminal) -> current through the source (complex)
    const Ym = roleY(rows.map((r) => r[0]));
    let e = 0;
    rows.forEach((r, k) => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const y = cur(r, i, j); const want = Ym(j, i, k); e = Math.max(e, abs(sub(C(-y.re, -y.im), want)) / abs(want)); } });
    return e;
  };
  const vecs = copies.flatMap((c, i) => term.map((t) => `i(V${t}${i})`));
  ngspice('b4_ac3', spiceDeck('B4: Y of the centre-tapped model', ['.control', ...CTRL, `ac lin 20 ${fa} ${fb}`, `wrdata b4_ac3.txt ${vecs.join(' ')}`, '.endc']));
  const rows = table('b4_ac3.txt');
  // wrdata: f, then re im per vector in the order copy 0 (a b ct), copy 1, copy 2
  const e3 = cmpY(rows, (r, i, j) => C(r[1 + 2 * (3 * i + j)], r[2 + 2 * (3 * i + j)]));
  ok(rows.length === 20 && e3 < 1e-6, 'B4 3-port: ngspice Y = evaluate() Y within 1e-6 (20 f)', e3);
  show('B4 3-port ngspice: max relative Y error', `${e3.toExponential(2)} over ${rows.length} f, ${(fa / 1e9).toFixed(3)} .. ${(fb / 1e9).toFixed(3)} GHz`);
  if (fs.existsSync(XYCE) || process.env.XYCE) {
    const pr = copies.flatMap((c, i) => term.flatMap((t) => [`IR(V${t}${i})`, `II(V${t}${i})`]));
    fs.writeFileSync(path.join(out, 'b4_xyce.cir'), spiceDeck('B4 in Xyce', [`.ac lin 20 ${fa} ${fb}`, `.print ac format=noindex ${pr.join(' ')}`]));
    run(XYCE, ['b4_xyce.cir'], 'b4_xyce');
    const xr = fs.readFileSync(path.join(out, 'b4_xyce.cir.FD.prn'), 'utf8').trim().split('\n').slice(1).filter((l) => /^\s*[-+0-9]/.test(l)).map((l) => l.trim().split(/\s+/).map(Number));
    const ex = cmpY(xr, (r, i, j) => C(r[1 + 2 * (3 * i + j)], r[2 + 2 * (3 * i + j)]));
    ok(xr.length === 20 && ex < 1e-5, 'B4 3-port in Xyce: Y = evaluate() Y within 1e-5', ex);
    show('B4 3-port Xyce: max relative Y error', `${ex.toExponential(2)} over ${xr.length} f`);
  } else show('B4 Xyce', 'not installed: skipped');
  if (fs.existsSync(VACASK) || process.env.VACASK) {
    // the same subcircuit in VACASK syntax, written from the element list (the mutual inductance as VACASK's mutual)
    const t3 = m3.terminals, nd = (x) => (t3[x] || x).toLowerCase();
    const els = EMModel.elementList(m3).map((e) => (e.kind === 'mut' ? `  ${e.name.toLowerCase()} () mutual k=${e.value} ind1="${e.l1.toLowerCase()}" ind2="${e.l2.toLowerCase()}"`
      : `  ${e.name.toLowerCase()} (${nd(e.a)} ${nd(e.b)}) ${{ res: 'resistor', ind: 'inductor', cap: 'capacitor' }[e.kind]} ${{ res: 'r', ind: 'l', cap: 'c' }[e.kind]}=${e.value}`));
    const deck = ['B4 in VACASK', 'load "resistor.osdi"', 'load "capacitor.osdi"', 'load "inductor.osdi"', 'model resistor resistor', 'model capacitor capacitor', 'model inductor inductor',
      'model vsource vsource', 'model mutual mutual', 'ground 0', `subckt emct (${[t3.a, t3.b, t3.ct, t3.sub].map((x) => x.toLowerCase()).join(' ')})`, ...els, 'ends',
      ...copies.flatMap((c, i) => [`x${i} (${c.nodes.join(' ')} 0) emct`, ...c.nodes.map((n, j) => `v${term[j]}${i} (${n} 0) vsource dc=0${j === i ? ' mag=1' : ''}`)]),
      'control', `  analysis ac ac from=${fa} to=${fb} mode="lin" points=19`, 'endc', ''].join('\n');
    fs.writeFileSync(path.join(out, 'b4_vacask.sim'), deck);
    const deplib = path.join(path.dirname(path.dirname(VACASK)), 'deplib');
    const env = { ...process.env, ...(fs.existsSync(deplib) ? { LD_LIBRARY_PATH: deplib + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '') } : {}) };
    const rv = spawnSync(VACASK, ['b4_vacask.sim'], { cwd: out, encoding: 'utf8', timeout: 300000, env });
    fs.writeFileSync(path.join(out, 'b4_vacask.log'), (rv.stdout || '') + (rv.stderr || ''));
    const plot = rv.status === 0 && fs.existsSync(path.join(out, 'ac.raw')) ? Raw.parse(new Uint8Array(fs.readFileSync(path.join(out, 'ac.raw'))))[0] : null;
    if (!plot) ok(false, 'B4 3-port in VACASK: ran and wrote ac.raw', (rv.stdout || '').slice(-400));
    else {
      const col = (name) => plot.vars.findIndex((v) => v.name.toLowerCase() === name);
      const vr = Array.from({ length: plot.n }, (_, k) => [plot.re[0][k]]);
      const ev = cmpY(vr, (r, i, j) => { const k = vr.indexOf(r), c = col(`v${term[j]}${i}:flow(br)`); return C(plot.re[c][k], plot.im[c][k]); });
      ok(plot.n === 20 && ev < 1e-5, 'B4 3-port in VACASK: Y = evaluate() Y within 1e-5', ev);
      show('B4 3-port VACASK: max relative Y error', `${ev.toExponential(2)} over ${plot.n} f`);
    }
  } else show('B4 VACASK', 'not installed: skipped');
  // noise at terminal a, the other terminals and sub grounded
  {
    const k = 1.380649e-23, Tk = 300.15, ga = m3.fmax / 10, gb = 0.9 * m3.fmax;
    ngspice('b4_noise', ['* B4: output noise at la, the others grounded', '.include emct.cir', 'X1 a 0 0 0 emct', 'Iin 0 a dc 0 ac 1', '.temp 27',
      '.control', ...CTRL, `noise v(a) Iin lin 5 ${ga} ${gb}`, 'setplot noise1', 'wrdata b4_noise.txt onoise_spectrum', '.endc', '.end', ''].join('\n'));
    const nr = table('b4_noise.txt'), Ym = roleY(nr.map((r) => r[0]));
    let en = 0;
    nr.forEach((r, i) => { en = Math.max(en, Math.abs((r[1] * r[1]) / (4 * k * Tk * div(C(1), Ym(0, 0, i)).re) - 1)); });
    ok(nr.length === 5 && en < 0.005, 'B4 3-port: onoise² = 4kT·Re(1/Y_aa) within 0.5 % (5 f)', en);
    show('B4 3-port noise: max |onoise² / (4kT Re(1/Yaa)) − 1|', en.toExponential(2));
  }
  // differential ring-down, ct and sub grounded
  {
    const w5 = 2 * Math.PI * 5e9, zd = (f) => EMModel.zIn(m3, 2 * Math.PI * f);
    const Ct = -div(C(1), zd(5e9)).im / w5;
    const Yt = (f) => { const y = div(C(1), zd(f)); return C(y.re, y.im + 2 * Math.PI * f * Ct); };
    let lo = 4e9, hi = 6e9;
    for (let i = 0; i < 100; i++) { const mid = 0.5 * (lo + hi); if (Yt(mid).im < 0) lo = mid; else hi = mid; }
    const f0 = 0.5 * (lo + hi), w0 = 2 * Math.PI * f0, h = 1e-4 * f0;
    const dB = (Yt(f0 + h).im - Yt(f0 - h).im) / (2 * Math.PI * 2 * h), G = Yt(f0).re;
    const Q = (w0 / (2 * G)) * dB, fdPred = f0 * Math.sqrt(1 - 1 / (4 * Q * Q)), tauPred = (2 * Q) / w0;
    ngspice('b4_tran', ['* B4: ring-down of the centre-tapped model, ct and sub grounded', '.include emct.cir', 'X1 a b 0 0 emct', `Ct a b ${Ct.toExponential(12)}`,
      '.ic v(a)=0.5 v(b)=-0.5', '.options method=trap reltol=1e-7 abstol=1e-15 vntol=1e-10',
      '.control', ...CTRL, 'tran 0.25p 8n 0 0.25p uic', 'wrdata b4_tran.txt v(a) v(b)', '.endc', '.end', ''].join('\n'));
    const tr = table('b4_tran.txt'), t = tr.map((r) => r[0]), v = tr.map((r) => r[1] - r[2]);
    const zc = [];
    for (let i = 1; i < t.length; i++) if (t[i - 1] >= 1e-9 && v[i - 1] !== 0 && Math.sign(v[i]) !== Math.sign(v[i - 1])) zc.push(t[i - 1] + (t[i] - t[i - 1]) * v[i - 1] / (v[i - 1] - v[i]));
    const fdMeas = (zc.length - 1) / (2 * (zc[zc.length - 1] - zc[0]));
    const pk = [];
    for (let c = 1; c < zc.length; c++) {
      let im = -1;
      for (let i = 0; i < t.length; i++) if (t[i] > zc[c - 1] && t[i] < zc[c] && (im < 0 || Math.abs(v[i]) > Math.abs(v[im]))) im = i;
      if (im >= 0) pk.push([t[im], Math.log(Math.abs(v[im]))]);
    }
    const n = pk.length, sx = pk.reduce((q, p) => q + p[0], 0), sy = pk.reduce((q, p) => q + p[1], 0);
    const sxx = pk.reduce((q, p) => q + p[0] * p[0], 0), sxy = pk.reduce((q, p) => q + p[0] * p[1], 0);
    const tauMeas = -1 / ((n * sxy - sx * sy) / (n * sxx - sx * sx));
    ok(Math.abs(fdMeas / fdPred - 1) < 0.01, 'B4 3-port ring-down: frequency within 1 % of the prediction from Zdiff', [fdMeas, fdPred]);
    ok(Math.abs(tauMeas / tauPred - 1) < 0.03, 'B4 3-port ring-down: decay time constant within 3 % (Q)', [tauMeas, tauPred]);
    show('B4 ring-down f, tau: measured / predicted', `${(fdMeas / 1e9).toFixed(5)} / ${(fdPred / 1e9).toFixed(5)} GHz, ${(tauMeas * 1e12).toFixed(2)} / ${(tauPred * 1e12).toFixed(2)} ps (Q ${Q.toFixed(3)})`);
    // the same ring-down in Xyce (the K element in a transient analysis): the zero crossings against ngspice's
    if (fs.existsSync(XYCE) || process.env.XYCE) {
      fs.writeFileSync(path.join(out, 'b4_tran_xyce.cir'), ['* B4 ring-down in Xyce', '.include emct.cir', 'X1 a b 0 0 emct', `Ct a b ${Ct.toExponential(12)}`,
        '.ic v(a)=0.5 v(b)=-0.5', '.options timeint reltol=1e-6 abstol=1e-15', '.tran 0.25p 8n 0 0.25p uic', '.print tran format=noindex v(a) v(b)', '.end', ''].join('\n'));
      run(XYCE, ['b4_tran_xyce.cir'], 'b4_tran_xyce');
      const xr = fs.readFileSync(path.join(out, 'b4_tran_xyce.cir.prn'), 'utf8').trim().split('\n').slice(1).filter((l) => /^\s*[-+0-9]/.test(l)).map((l) => l.trim().split(/\s+/).map(Number));
      const xt = xr.map((r) => r[0]), xv = xr.map((r) => r[1] - r[2]), xz = [];
      for (let i = 1; i < xt.length; i++) if (xt[i - 1] >= 1e-9 && xv[i - 1] !== 0 && Math.sign(xv[i]) !== Math.sign(xv[i - 1])) xz.push(xt[i - 1] + (xt[i] - xt[i - 1]) * xv[i - 1] / (xv[i - 1] - xv[i]));
      const fx = (xz.length - 1) / (2 * (xz[xz.length - 1] - xz[0]));
      ok(Math.abs(fx / fdMeas - 1) < 2e-3, 'B4 3-port ring-down in Xyce: ringing frequency = ngspice (0.2 %)', [fx, fdMeas]);
      show('B4 ring-down Xyce: f (ngspice)', `${(fx / 1e9).toFixed(5)} GHz (${(fdMeas / 1e9).toFixed(5)})`);
    }
  }
  // passivity of the model: the Hermitian part of Y over the fit band and up to 4x beyond
  const pf = Array.from({ length: 400 }, (_, i) => ((i + 1) * 4 * m3.fmax) / 400);
  const pas = EMModel.passivity(m3, pf);
  ok(pas.min > -1e-12, 'B4 3-port model passive: smallest eigenvalue of (Y + Y^H)/2 >= 0 up to 4 x the fit band', pas);
  show('B4 passivity: min eig((Y+Y^H)/2) to 4 x fmax', `${pas.min.toExponential(3)} S at ${(pas.at / 1e9).toFixed(3)} GHz`);
}

console.log(`\n${passes} passed, ${fails} failed (decks and results in ${out})`);
process.exit(fails ? 1 : 0);
