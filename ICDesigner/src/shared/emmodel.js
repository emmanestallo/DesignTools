'use strict';
/* global Touchstone */
// Lumped equivalent circuit of an on-chip spiral inductor fitted to EM S-parameters (an openEMS Touchstone result),
// so that circuit simulators (ngspice, Xyce, VACASK) can use the EM result in transient and noise analysis, where
// Touchstone data cannot be used. No DOM and no Host: runs in the pages and in node (tests/emmodel_test.js; there
// EMModel.use({ Touchstone })).
//
// Topology (all elements positive R, L, C: the model is passive by construction and its thermal noise is physical)
//   series branch a -> b:  Rdc - L0 - [R1 || L1] - ... - [RK || LK]   (K = 0, 1 or 2 skin sections)
//                          with Cp from a to b across the whole series branch
//   shunt branch (2-port data only), one per terminal t = a, b:  t - Cox_t - n - (Rsub_t || Csub_t) - sub
// Equations (ω = 2πf in rad/s, f in Hz; R in Ω, L in H, C in F):
//   Zs(ω)  = Rdc + jωL0 + Σk jωLk·Rk / (Rk + jωLk)          Ys = 1/Zs + jωCp
//   Ysh(ω) = 1 / ( 1/(jωCox) + Rsub/(1 + jωRsub·Csub) )
//   1-port (kind 'ind2', terminals a, b):        Z11 = 1/Ys
//   2-port (kind 'ind3', ports a-sub and b-sub):  Y = [[Ys + Ysh1, -Ys], [-Ys, Ys + Ysh2]]
//   At DC the series resistance is Rdc and the inductance L0 + ΣLk; towards high frequency the resistance rises to
//   Rdc + ΣRk and the inductance falls to L0 (skin and proximity effect). Each section has its corner at Rk/(2π·Lk).
//   The shunt capacitance falls from Cox at low frequency to Cox·Csub/(Cox + Csub) above 1/(2π·Rsub·(Cox + Csub)).
// What it captures: the series R(f) and L(f) of the winding, the inter-turn and underpass capacitance (Cp), the oxide
// capacitance and the lossy substrate under each terminal, up to the fit band's upper end (by default the data's first
// self-resonance). What it does not: coupling to any other structure (the EM run saw the coil alone), behavior above
// the fit band (higher resonances), a substrate path between the two shunt branches (the substrate node is common,
// as in the EM setup's ground patch), coils with 4 or more terminals (refused; centre-tapped coils: below), and the
// asymmetry between S12 and S21 (the fit uses their mean: EM data of a passive structure is reciprocal).
//
// Centre-tapped inductor (kind 'ct3', a 3-port result: each of the two ends a, b and the centre tap ct to the substrate)
//   two identical half-windings a -> ct and ct -> b, each Rdc/2 - (L0/2 − M) - [Rk/2 || Lk/2] ..., the two (L0/2 − M)
//   coupled with k = M / (L0/2 − M) (a mutual-inductance element, K in SPICE), Cp from a to b, and a shunt branch
//   Cox - (Rsub || Csub) at each of a, b and ct. Its T-equivalent: arms Zser/2 (Zser as above: Rdc, L0, skin sections of
//   the whole winding) from a and from b to an inner node x, and −jωM from x to ct; with D = Za·Zb + Zb·Zc + Zc·Za the
//   floating network is y_ab = Zc/D + jωCp, y_ac = Zb/D, y_bc = Za/D (Za = Zb = Zser/2, Zc = −jωM), plus the shunts.
//   Differential (ct and sub at AC ground, as in an oscillator tank): Zdiff = Zser || 1/(jωCp) with the shunts of a and b in
//   series across; common mode (a and b tied, to ct): Zcm,series = Zser/4 − jωM, so M sets the common-mode inductance and
//   the common-mode resistance is Re(Zser)/4. 0 ≤ k ≤ 0.99 keeps the inductance matrix positive definite (a passive,
//   physically realizable model; the common-mode inductance at high frequency L0/4 − M stays positive).
//   Fit: Y = (1/z0)(I + S)⁻¹(I − S) with the reciprocal mean of the off-diagonal entries; the shunt data are the row sums
//   of Y (the floating winding has zero row sums), the floating network's y_ij = −Y_ij. The series fit above runs on
//   Zs = 1/(y_ab + y_ac·y_bc/(y_ac + y_bc)) (the a-b impedance with ct open: arms in series, Cp across), the shunt fit on
//   each row sum, and M by weighted linear least squares on Im(Zcm,series data) = Im(Zser/4) − ωM over the error band
//   (up to 0.6 × the self-resonance).
//   The centre tap: the port given (ctPort, 1-based), else the one whose name is ct, lc, tap, center or centre (port names
//   in names[]), else the port not in the pair with the largest low-frequency series inductance between them (the two
//   ends enclose the whole winding, an end and the tap only half of it). The ends: a = the lower port number.
//   Data checks: each end has an inductive path to the tap, and the a-b inductance is the largest; the asymmetry of the
//   two halves is reported and warned about above 5 %.
//
// branches(net) -> the data the fit works on, from S (Touchstone.parse shape): 1 port z = Z11; 2 ports
//   zs = -1/y12 (y12 = (Y12 + Y21)/2: the series branch with Cp), ysh1 = Y11 + y12, ysh2 = Y22 + y12; each with
//   sens = sqrt(Σ|∂x/∂S_kl|²), the size of the error in x per unit (absolute) error in each S entry
// fit(net, { fmax, sections, sErr, source }) -> { ok, error?, model }; model = { kind, z0, fmax, elements: { rdc, l0,
//   skin: [{ r, l }], cp, shunt: [{ cox, rsub, csub }] × 2 (2 ports) }, report }. fmax (Hz): upper end of the fit band,
//   default the data's first self-resonance (else its last frequency); sections 0, 1, 2 or 'auto'; sErr: assumed
//   absolute error of each S entry (default 2e-3); source: a file name for the report.
// elementList(model) -> [{ kind: 'res'|'ind'|'cap', name, a, b, value }]: the one source of the topology ('ct3' also
//   { kind: 'mut', name, l1, l2, value: k }: the coupling of the inductors named l1 and l2, no nodes)
// evaluate(model, freqs) -> a net in the Touchstone.parse shape (S of the model)
// netlist(model, { name }) -> a SPICE subcircuit '.subckt <name> a b [sub]' of elementList with the fit report
//   ('ct3': '.subckt <name> a b ct sub' with the model's terminal names; the coupling as a K element)
// zIn(model, ω) -> the impedance whose L and Q a designer reads (1 port Z11; 2 ports zdiff, sub floating; 'ct3' Zdiff
//   with ct and sub at AC ground)
// centreTap(net, { names, ctPort }) -> { ctPort, ports: { a, b, ct } (1-based), rule: 'given'|'name'|'inductance' } or
//   { error }; refusal(net) -> null if Create Model can fit this port count and structure, else the reason
// figures3(net, ports) -> per frequency: ldiff, qdiff, rdiff (ct and sub grounded), lcm, rcm (a = b driven, ct and sub
//   grounded), csub (capacitance of a, b, ct to the substrate from the Y row sums), k (coupling of the halves, T model)
// passivity(model, freqs) -> { min, at }: the smallest eigenvalue of the Hermitian part of the model's Y (in S)
// terminalError(names) -> null or the reason the terminal names { a, b, ct, sub } cannot be used
//
// Fit method: weighted nonlinear least squares, Levenberg–Marquardt on the logarithms of the parameters (positive
// by construction), central-difference Jacobian, bounds by an active set. The branches are fitted separately (each
// Y combination above depends on one branch only): the series branch on Zs, each shunt branch on its Ysh. Residuals
// are the real and imaginary parts of (model − data), each divided by sqrt(σ² + (ρ·|that part of the data|)²), where
// σ = sErr·sens is the error an absolute error sErr in each S entry causes in that quantity and ρ = 1 % a relative
// floor. Where the data quantity is well determined the fit minimizes the relative error of R and of X separately
// (so Q and L), and where it is not (the tiny shunt admittance and the small series reactance at low frequency) the
// S-domain error sets the weight: the small S error of an early-stopped EM solve is not chased.
// The model's DC values are tied to the data: the low-frequency asymptotes R(f) ≈ R0 + a·f² and L(f) ≈ L0 + b·f²
// (least squares over the band's points up to 5 % of the self-resonance, at least 4) of the model, computed at the
// same points as for the data, must equal the data's, by two more residuals with σ = the asymptote's statistical
// error combined with ρ/√(points) (a 1 % error of an asymptote costs as much as 1 % at every frequency point).
// Skin sections are parametrized by Rk and their corner fk = Rk/(2π·Lk), kept between the 4th data point (and at
// least 2 % of the self-resonance) and 3·fmax, where the data can resolve them. Starting values: R0, L0 from the
// asymptotes; Cp from the series branch's own resonance (or the rise of L below it); one section from the rise of R
// with Cp removed; two sections by splitting it; Cox from the low/mid-band shunt capacitance, Csub from its fall at
// high frequency, Rsub from the shunt conductance (three starts: ×1, ×10, ×0.1, the best kept). No random starts:
// the same input gives the same output bit for bit.
// Skin sections, 'auto': K = 0 is fitted first, then K = 1 and K = 2 each from the previous result. A section is
// added while the fit is not yet at the noise level (weighted cost per residual > 1) and the added section lowers
// the weighted cost by at least 30 %. Both tests use ratios, so they do not depend on the number of frequency points.
// report: sections, iterations, cost (weighted cost per residual: series K = 0, 1, 2; shunts), sErrMax and sErrRms
// (|S_model − S_data| over the fit band, all entries), rdcData/rdcModel and ldcData/ldcModel (data asymptote, model
// element values at DC), srfData/srfModel, lErr and qErr ({ max, at }: relative error of L and Q, model against data,
// over errBand = max(lowest data frequency, SRF/200) .. min(0.6·SRF, fmax), SRF = the data's or else fmax), valid
// ({ fmin, fmax }: the fit band), warnings.

const EMModel = (() => {
  const deps = {};
  const use = (d) => Object.assign(deps, d);
  const TS = () => deps.Touchstone || (typeof Touchstone !== 'undefined' ? Touchstone : null);
  const TWO_PI = 2 * Math.PI;
  const SERR = 2e-3;          // default absolute S error per entry assumed in EM data
  const RHO = 0.01;           // relative floor of the residual weights
  const TIE_RHO = 0.01;       // weight of the low-frequency asymptote ties (see fit)
  const GAIN = 0.3;           // 'auto': a section must lower the weighted cost by this fraction
  const MIN_POINTS = 10;
  // safety box of the log parameters (values outside are not physical for an on-chip coil)
  const BOX = { res: [1e-6, 1e7], ind: [1e-15, 1e-5], cap: [1e-20, 1e-9] };
  const KMAX = 0.99;          // 'ct3': largest coupling coefficient between the half-windings
  const ASYM = 0.05;          // 'ct3': relative asymmetry of the halves above which a warning is given
  const CT_NAME = /^(ct|lc)$|tap|cent(er|re)/i;
  const TERM_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

  // ------------------------------------------------------------ complex helpers
  const cx = (re, im = 0) => ({ re, im });
  const cinv = (a) => { const d = a.re * a.re + a.im * a.im; return cx(a.re / d, -a.im / d); };
  const cmul = (a, b) => cx(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
  const cabs2 = (a) => a.re * a.re + a.im * a.im;
  const cadd = (a, b) => cx(a.re + b.re, a.im + b.im);
  const csub = (a, b) => cx(a.re - b.re, a.im - b.im);
  const cscale = (a, s) => cx(a.re * s, a.im * s);
  // inverse of a small complex matrix (Gauss–Jordan, partial pivoting); null if singular. O(n³)
  function cinvN(A) {
    const n = A.length;
    const M = A.map((r, i) => [...r.map((v) => cx(v.re, v.im)), ...Array.from({ length: n }, (_, j) => cx(i === j ? 1 : 0, 0))]);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (cabs2(M[r][c]) > cabs2(M[p][c])) p = r;
      if (!(cabs2(M[p][c]) > 0)) return null;
      [M[c], M[p]] = [M[p], M[c]];
      const iv = cinv(M[c][c]);
      for (let j = 0; j < 2 * n; j++) M[c][j] = cmul(M[c][j], iv);
      for (let r = 0; r < n; r++) {
        const fct = M[r][c];
        if (r === c || (fct.re === 0 && fct.im === 0)) continue;
        for (let j = 0; j < 2 * n; j++) M[r][j] = csub(M[r][j], cmul(fct, M[c][j]));
      }
    }
    return M.map((r) => r.slice(n));
  }
  const cmatmul = (A, B) => A.map((r) => B[0].map((_, j) => r.reduce((s, v, k) => cadd(s, cmul(v, B[k][j])), cx(0, 0))));
  // one frequency: Y = (1/z0)(I + S)⁻¹(I − S) and S = (I + z0·Y)⁻¹(I − z0·Y); null if singular
  function sToY(S, z0) {
    const P = S.map((r, i) => r.map((v, j) => cx((i === j ? 1 : 0) + v.re, v.im)));
    const Mn = S.map((r, i) => r.map((v, j) => cx((i === j ? 1 : 0) - v.re, -v.im)));
    const Pi = cinvN(P);
    return Pi ? cmatmul(Pi, Mn).map((r) => r.map((v) => cscale(v, 1 / z0))) : null;
  }
  function yToS(Y, z0) {
    const P = Y.map((r, i) => r.map((v, j) => cx((i === j ? 1 : 0) + z0 * v.re, z0 * v.im)));
    const Mn = Y.map((r, i) => r.map((v, j) => cx((i === j ? 1 : 0) - z0 * v.re, -z0 * v.im)));
    const Pi = cinvN(P);
    return Pi ? cmatmul(Pi, Mn) : null;
  }
  // eigenvalues of a real symmetric matrix (cyclic Jacobi), ascending
  function symEig(A) {
    const n = A.length, a = A.map((r) => Float64Array.from(r));
    let norm = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) norm += a[i][j] * a[i][j];
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
      if (!(off > 1e-30 * norm)) break;
      for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
        if (a[p][q] === 0) continue;
        const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const kp = a[k][p], kq = a[k][q]; a[k][p] = c * kp - s * kq; a[k][q] = s * kp + c * kq; }
        for (let k = 0; k < n; k++) { const pk = a[p][k], qk = a[q][k]; a[p][k] = c * pk - s * qk; a[q][k] = s * pk + c * qk; }
      }
    }
    return Array.from({ length: n }, (_, i) => a[i][i]).sort((x, y) => x - y);
  }

  // ------------------------------------------------------------ model equations (the only place they are written)
  // series branch impedance without Cp
  function zSer(el, w) {
    let re = el.rdc, im = w * el.l0;
    for (const s of el.skin) {
      const x = w * s.l, d = s.r * s.r + x * x;
      re += (s.r * x * x) / d; im += (s.r * s.r * x) / d;
    }
    return cx(re, im);
  }
  const ySer = (el, w) => { const y = cinv(zSer(el, w)); return cx(y.re, y.im + w * el.cp); };
  function yShunt(sh, w) {
    if (w === 0) return cx(0, 0);
    const th = w * sh.rsub * sh.csub, d = 1 + th * th;
    return cinv(cx(sh.rsub / d, -sh.rsub * th / d - 1 / (w * sh.cox)));
  }
  // 'ct3': Y of the model in the order (a, b, ct), referenced to sub (T network of the halves, Cp, three shunts)
  function ct3Y(el, w) {
    const za = cscale(zSer(el, w), 0.5), zc = cx(0, -w * el.m);
    const di = cinv(cadd(cmul(za, za), cscale(cmul(za, zc), 2)));
    const yab = cadd(cmul(zc, di), cx(0, w * el.cp)), yac = cmul(za, di), ybc = yac;
    const [s1, s2, s3] = el.shunt.map((s) => yShunt(s, w));
    const neg = (v) => cx(-v.re, -v.im);
    return [[cadd(cadd(yab, yac), s1), neg(yab), neg(yac)], [neg(yab), cadd(cadd(yab, ybc), s2), neg(ybc)], [neg(yac), neg(ybc), cadd(cadd(yac, ybc), s3)]];
  }
  // 'ct3': differential impedance (a to b, ct and sub at AC ground) and common-mode impedance (a = b, to ct and sub) of a
  // Y matrix in the order (a, b, ct)
  function ct3Modes(Y) {
    const t = cadd(cadd(Y[0][0], Y[1][1]), cscale(cadd(Y[0][1], Y[1][0]), 1));
    const det = csub(cmul(Y[0][0], Y[1][1]), cmul(Y[0][1], Y[1][0]));
    return { zd: cmul(t, cinv(det)), zcm: cinv(t) };
  }
  // impedance whose L and Q a designer reads: 1 port Z11; 2 ports zdiff (between a and b, sub floating); 'ct3' Zdiff
  function zIn(model, w) {
    if (model.kind === 'ct3') return ct3Modes(ct3Y(model.elements, w)).zd;
    const el = model.elements, ys = ySer(el, w);
    if (model.kind === 'ind2' || w === 0) return cinv(ys);
    const y1 = yShunt(el.shunt[0], w), y2 = yShunt(el.shunt[1], w);
    const yss = cinv(cx(cinv(y1).re + cinv(y2).re, cinv(y1).im + cinv(y2).im));     // the two shunts in series
    return cinv(cx(ys.re + yss.re, ys.im + yss.im));
  }

  // ------------------------------------------------------------ element list (topology)
  function elementList(model) {
    if (model.kind === 'ct3') return elementList3(model);
    const el = model.elements, out = [];
    let nn = 0;
    const node = () => `n${++nn}`;
    const K = el.skin.length;
    const n1 = node();
    out.push({ kind: 'res', name: 'Rdc', a: 'a', b: n1, value: el.rdc });
    let prev = K ? node() : 'b';
    out.push({ kind: 'ind', name: 'L0', a: n1, b: prev, value: el.l0 });
    for (let k = 0; k < K; k++) {
      const nxt = k === K - 1 ? 'b' : node();
      out.push({ kind: 'res', name: `Rs${k + 1}`, a: prev, b: nxt, value: el.skin[k].r });
      out.push({ kind: 'ind', name: `Ls${k + 1}`, a: prev, b: nxt, value: el.skin[k].l });
      prev = nxt;
    }
    out.push({ kind: 'cap', name: 'Cp', a: 'a', b: 'b', value: el.cp });
    if (model.kind === 'ind3') {
      ['a', 'b'].forEach((t, i) => {
        const sh = el.shunt[i], m = node();
        out.push({ kind: 'cap', name: `Cox${i + 1}`, a: t, b: m, value: sh.cox });
        out.push({ kind: 'res', name: `Rsub${i + 1}`, a: m, b: 'sub', value: sh.rsub });
        out.push({ kind: 'cap', name: `Csub${i + 1}`, a: m, b: 'sub', value: sh.csub });
      });
    }
    return out;
  }
  // 'ct3': half a from a to ct (Rdca, L0a, skin sections), half b from ct to b (skin sections, L0b, Rdcb), so that the
  // first node of each coupled inductor is its dotted end (K convention: a differential current a -> ct -> b enters both
  // dots and the fluxes add); Kab couples L0a and L0b ({ kind: 'mut', name, l1, l2, value: k }, no nodes; left out when
  // M = 0); Cp from a to b; the shunts Cox1, Rsub1, Csub1 (a), 2 (b), 3 (ct) to sub
  function elementList3(model) {
    const el = model.elements, out = [];
    let nn = 0;
    const node = () => `n${++nn}`;
    const K = el.skin.length, lh = el.l0 / 2 - el.m;
    const n1 = node();
    out.push({ kind: 'res', name: 'Rdca', a: 'a', b: n1, value: el.rdc / 2 });
    let prev = K ? node() : 'ct';
    out.push({ kind: 'ind', name: 'L0a', a: n1, b: prev, value: lh });
    for (let k = 0; k < K; k++) {
      const nxt = k === K - 1 ? 'ct' : node();
      out.push({ kind: 'res', name: `Rs${k + 1}a`, a: prev, b: nxt, value: el.skin[k].r / 2 });
      out.push({ kind: 'ind', name: `Ls${k + 1}a`, a: prev, b: nxt, value: el.skin[k].l / 2 });
      prev = nxt;
    }
    prev = 'ct';
    for (let k = 0; k < K; k++) {
      const nxt = node();
      out.push({ kind: 'res', name: `Rs${k + 1}b`, a: prev, b: nxt, value: el.skin[k].r / 2 });
      out.push({ kind: 'ind', name: `Ls${k + 1}b`, a: prev, b: nxt, value: el.skin[k].l / 2 });
      prev = nxt;
    }
    const nb = node();
    out.push({ kind: 'ind', name: 'L0b', a: prev, b: nb, value: lh });
    out.push({ kind: 'res', name: 'Rdcb', a: nb, b: 'b', value: el.rdc / 2 });
    if (el.m > 0) out.push({ kind: 'mut', name: 'Kab', l1: 'L0a', l2: 'L0b', value: el.m / lh });
    out.push({ kind: 'cap', name: 'Cp', a: 'a', b: 'b', value: el.cp });
    ['a', 'b', 'ct'].forEach((t, i) => {
      const sh = el.shunt[i], m = node();
      out.push({ kind: 'cap', name: `Cox${i + 1}`, a: t, b: m, value: sh.cox });
      out.push({ kind: 'res', name: `Rsub${i + 1}`, a: m, b: 'sub', value: sh.rsub });
      out.push({ kind: 'cap', name: `Csub${i + 1}`, a: m, b: 'sub', value: sh.csub });
    });
    return out;
  }

  // ------------------------------------------------------------ evaluate: S of the model
  function evaluate(model, freqs) {
    if (model.kind === 'ct3') return evaluate3(model, freqs);
    const f = Float64Array.from(freqs), n = f.length, z0 = model.z0, el = model.elements;
    const N = model.kind === 'ind3' ? 2 : 1;
    const s = [];
    for (let i = 0; i < N; i++) { s.push([]); for (let j = 0; j < N; j++) s[i].push({ re: new Float64Array(n), im: new Float64Array(n) }); }
    for (let k = 0; k < n; k++) {
      const w = TWO_PI * f[k], ys = ySer(el, w);
      if (N === 1) {
        // S = (1 − z0·y) / (1 + z0·y)
        const a = cx(1 - z0 * ys.re, -z0 * ys.im), b = cx(1 + z0 * ys.re, z0 * ys.im), q = cmul(a, cinv(b));
        s[0][0].re[k] = q.re; s[0][0].im[k] = q.im;
        continue;
      }
      const y1 = yShunt(el.shunt[0], w), y2 = yShunt(el.shunt[1], w);
      // A = z0·Y; S = (I − A)(I + A)⁻¹
      const A = [[cx(z0 * (ys.re + y1.re), z0 * (ys.im + y1.im)), cx(-z0 * ys.re, -z0 * ys.im)],
        [cx(-z0 * ys.re, -z0 * ys.im), cx(z0 * (ys.re + y2.re), z0 * (ys.im + y2.im))]];
      const p11 = cx(1 + A[0][0].re, A[0][0].im), p22 = cx(1 + A[1][1].re, A[1][1].im);
      const det = cx(p11.re * p22.re - p11.im * p22.im - cmul(A[0][1], A[1][0]).re, p11.re * p22.im + p11.im * p22.re - cmul(A[0][1], A[1][0]).im);
      const di = cinv(det);
      const inv = [[cmul(p22, di), cmul(cx(-A[0][1].re, -A[0][1].im), di)], [cmul(cx(-A[1][0].re, -A[1][0].im), di), cmul(p11, di)]];
      const M = [[cx(1 - A[0][0].re, -A[0][0].im), cx(-A[0][1].re, -A[0][1].im)], [cx(-A[1][0].re, -A[1][0].im), cx(1 - A[1][1].re, -A[1][1].im)]];
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
        const a = cmul(M[i][0], inv[0][j]), b = cmul(M[i][1], inv[1][j]);
        s[i][j].re[k] = a.re + b.re; s[i][j].im[k] = a.im + b.im;
      }
    }
    return { nports: N, z0, freq: f, s };
  }
  // 'ct3': S in the port order of the data the model was fitted to (model.ports: 1-based port numbers of a, b, ct)
  function evaluate3(model, freqs) {
    const f = Float64Array.from(freqs), n = f.length, z0 = model.z0, el = model.elements;
    const role = [];                                    // port index -> index in (a, b, ct)
    role[model.ports.a - 1] = 0; role[model.ports.b - 1] = 1; role[model.ports.ct - 1] = 2;
    const s = [];
    for (let i = 0; i < 3; i++) { s.push([]); for (let j = 0; j < 3; j++) s[i].push({ re: new Float64Array(n), im: new Float64Array(n) }); }
    for (let k = 0; k < n; k++) {
      const Yr = ct3Y(el, TWO_PI * f[k]);
      const S = yToS([0, 1, 2].map((i) => [0, 1, 2].map((j) => Yr[role[i]][role[j]])), z0);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { s[i][j].re[k] = S ? S[i][j].re : NaN; s[i][j].im[k] = S ? S[i][j].im : NaN; }
    }
    return { nports: 3, z0, freq: f, s };
  }

  // ------------------------------------------------------------ centre-tapped (3-port) data
  const S3 = (net, k) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => cx(net.s[i][j].re[k], net.s[i][j].im[k])));
  // the quantities of one frequency from Y (reciprocal mean of the off-diagonal entries); r: 0-based { a, b, ct }
  function ct3Quant(Y, r) {
    const m = (i, j) => (i === j ? Y[i][i] : cscale(cadd(Y[i][j], Y[j][i]), 0.5));
    const { a, b, ct: c } = r;
    const yab = cscale(m(a, b), -1), yac = cscale(m(a, c), -1), ybc = cscale(m(b, c), -1);
    const ysh = [a, b, c].map((t) => cadd(cadd(m(t, 0), m(t, 1)), m(t, 2)));
    const sum = cadd(yac, ybc);
    const modes = ct3Modes([[m(a, a), m(a, b)], [m(a, b), m(b, b)]]);
    return { zs: cinv(cadd(yab, cmul(cmul(yac, ybc), cinv(sum)))), zcm: cinv(sum), zdg: modes.zd, zcmg: modes.zcm,
      ysh1: ysh[0], ysh2: ysh[1], ysh3: ysh[2], yab, yac, ybc };
  }
  // per frequency: zs (a-b series branch with Cp, ct open), zcm (common-mode series impedance, shunts removed), zdg and
  // zcmg (differential and common mode with ct and sub grounded), ysh1..3 (shunt data of a, b, ct); with sens (as in
  // branches: sqrt(Σ|∂x/∂S_ij|²), here by central differences, each quantity is holomorphic in the S entries)
  function reduce3(net, r, { sens = true } = {}) {
    const n = net.freq.length, z0 = net.z0;
    const keys = ['zs', 'zcm', 'zdg', 'zcmg', 'ysh1', 'ysh2', 'ysh3', 'yab', 'yac', 'ybc'], skeys = ['zs', 'zcm', 'ysh1', 'ysh2', 'ysh3'];
    const out = { nports: 3, z0, freq: Float64Array.from(net.freq), sens: {} };
    for (const k of keys) out[k] = { re: new Float64Array(n), im: new Float64Array(n) };
    for (const k of skeys) out.sens[k] = new Float64Array(n);
    const H = 1e-7;
    for (let k = 0; k < n; k++) {
      const Sk = S3(net, k), Y = sToY(Sk, z0), q = Y ? ct3Quant(Y, r) : null;
      for (const key of keys) { out[key].re[k] = q ? q[key].re : NaN; out[key].im[k] = q ? q[key].im : NaN; }
      if (!sens) continue;
      const acc = Object.fromEntries(skeys.map((x) => [x, 0]));
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
        const at = (d) => { const T = Sk.map((row) => row.slice()); T[i][j] = cx(T[i][j].re + d, T[i][j].im); const y = sToY(T, z0); return y ? ct3Quant(y, r) : null; };
        const p = at(H), mm = at(-H);
        if (p && mm) for (const x of skeys) acc[x] += cabs2(csub(p[x], mm[x])) / (4 * H * H);
      }
      for (const x of skeys) out.sens[x][k] = Math.sqrt(acc[x]);
    }
    return out;
  }
  // indices of the low band: the nonzero points up to 5 % of the last frequency, at least 4
  function lowBand(f) {
    const nz = [];
    for (let k = 0; k < f.length; k++) if (f[k] > 0) nz.push(k);
    const lo = nz.filter((k) => f[k] <= 0.05 * f[f.length - 1]);
    return lo.length >= 4 ? lo : nz.slice(0, 4);
  }
  const median = (v) => { const s = v.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
  const rolesOf = (c) => { const e = [0, 1, 2].filter((i) => i !== c); return { a: e[0], b: e[1], ct: c }; };
  const portTag = (i, names) => `port ${i + 1}${names && names[i] ? ` (${names[i]})` : ''}`;
  // the centre tap of a 3-port result: given, by name, else by inductance (see the header)
  function centreTap(net, { names = [], ctPort = null } = {}) {
    if (!net || net.nports !== 3) return { error: 'a centre-tapped inductor result has 3 ports' };
    const low = lowBand(net.freq);
    if (!low.length) return { error: 'no frequency above 0 Hz' };
    // the a-b inductance (ct open, shunts removed) of each choice, median over the low band
    const Ys = low.map((k) => sToY(S3(net, k), net.z0));
    if (Ys.some((y) => !y)) return { error: 'the S matrix gives no admittance matrix at low frequency (I + S is singular)' };
    const Lab = [0, 1, 2].map((c) => median(low.map((k, i) => ct3Quant(Ys[i], rolesOf(c)).zs.im / (TWO_PI * net.freq[k]))));
    let c = null, rule;
    if (ctPort != null) {
      if (![1, 2, 3].includes(ctPort)) return { error: `the centre tap must be port 1, 2 or 3 (got ${ctPort})` };
      c = ctPort - 1; rule = 'given';
    } else {
      const byName = [0, 1, 2].filter((i) => CT_NAME.test(String(names[i] || '')));
      if (byName.length === 1) { c = byName[0]; rule = 'name'; } else {
        c = 0;
        for (let i = 1; i < 3; i++) if (Lab[i] > Lab[c] || !Number.isFinite(Lab[c])) c = i;
        rule = 'inductance';
      }
    }
    const r = rolesOf(c);
    return { ctPort: c + 1, ports: { a: r.a + 1, b: r.b + 1, ct: c + 1 }, rule, lab: Lab };
  }
  // why a 3-port result with these roles is not a centre-tapped inductor (null: it is). Over the low band: each end has
  // an inductive path to the tap (Im y_at < 0), and the end-to-end inductance exceeds each half (third port open)
  function check3(net, R, r, names) {
    const low = lowBand(net.freq);
    for (const [t, key] of [[r.a, 'yac'], [r.b, 'ybc']]) {
      const bad = low.filter((k) => !(R[key].im[k] < 0));
      if (bad.length > low.length / 2) return `${portTag(t, names)} has no inductive path to the centre tap ${portTag(r.ct, names)} at low frequency (${fmtHz(net.freq[bad[0]])})`;
    }
    const L = (zf) => median(low.map((k) => zf(k).im / (TWO_PI * net.freq[k])));
    const lab = L((k) => cx(R.zs.re[k], R.zs.im[k]));
    const half = (y1, y2, y3) => (k) => { const p = cx(y1.re[k], y1.im[k]), q = cx(y2.re[k], y2.im[k]), s = cx(y3.re[k], y3.im[k]); return cinv(cadd(p, cmul(cmul(q, s), cinv(cadd(q, s))))); };
    const lac = L(half(R.yac, R.yab, R.ybc)), lbc = L(half(R.ybc, R.yab, R.yac));
    if (!(lab > 0)) return `the inductance between the ends ${portTag(r.a, names)} and ${portTag(r.b, names)} is not positive (${(lab * 1e9).toPrecision(3)} nH)`;
    if (!(lac > 0 && lbc > 0 && lac < lab && lbc < lab)) {
      return `the halves (${(lac * 1e9).toPrecision(3)} nH and ${(lbc * 1e9).toPrecision(3)} nH to ${portTag(r.ct, names)}) are not each smaller than the whole winding (${(lab * 1e9).toPrecision(3)} nH): choose the centre-tap port`;
    }
    return null;
  }
  // per frequency figures of a 3-port result (data or model) with ports { a, b, ct } (1-based): ldiff, qdiff, rdiff,
  // lcm, rcm, csub [a, b, ct] (F), k (T model: M = Ls/4 − Lcm,series, k = M/(Ls/4 + Lcm,series))
  function figures3(net, ports) {
    const r = { a: ports.a - 1, b: ports.b - 1, ct: ports.ct - 1 };
    const R = reduce3(net, r, { sens: false }), f = net.freq, n = f.length;
    const o = { f: Float64Array.from(f) };
    for (const k of ['ldiff', 'qdiff', 'rdiff', 'lcm', 'rcm', 'k']) o[k] = new Float64Array(n);
    o.csub = [0, 1, 2].map(() => new Float64Array(n));
    for (let k = 0; k < n; k++) {
      const w = TWO_PI * f[k];
      o.ldiff[k] = w > 0 ? R.zdg.im[k] / w : NaN; o.qdiff[k] = R.zdg.im[k] / R.zdg.re[k]; o.rdiff[k] = R.zdg.re[k];
      o.lcm[k] = w > 0 ? R.zcmg.im[k] / w : NaN; o.rcm[k] = R.zcmg.re[k];
      ['ysh1', 'ysh2', 'ysh3'].forEach((y, i) => { o.csub[i][k] = w > 0 ? R[y].im[k] / w : NaN; });
      const ls = R.zs.im[k] / 4, lc = R.zcm.im[k];
      o.k[k] = w > 0 ? (ls - lc) / (ls + lc) : NaN;
    }
    return o;
  }
  // null if Create Model can work on this result, else the reason (port count; for 3 ports the centre-tap checks)
  function refusal(net, { names = [], ctPort = null } = {}) {
    if (!net || !net.freq || !net.s) return 'no S-parameter data';
    const N = net.nports;
    if (N === 1 || N === 2) return null;
    if (N !== 3) return portCountError(N);
    const c = centreTap(net, { names, ctPort });
    if (c.error) return threeRefusal(c.error);
    const r = { a: c.ports.a - 1, b: c.ports.b - 1, ct: c.ports.ct - 1 };
    const why = check3(net, reduce3(net, r, { sens: false }), r, names);
    return why ? threeRefusal(why) : null;
  }
  const portCountError = (N) => `${N}-port data: the inductor model needs a 1-port result (port between the two terminals), a 2-port result (each terminal to the substrate) or a 3-port result of a centre-tapped inductor (each terminal to the substrate); ${N} ports (multi-terminal coils) are not supported`;
  const threeRefusal = (why) => `3-port data: the inductor model needs a 1-port result (port between the two terminals), a 2-port result (each terminal to the substrate) or a 3-port result of a centre-tapped inductor (each terminal to the substrate); this result is not a centre-tapped inductor: ${why}. Other 3-port structures are not supported`;
  // the model's passivity: the smallest eigenvalue of the Hermitian part of Y(f) over freqs (real embedding, Jacobi)
  function passivity(model, freqs) {
    let min = Infinity, at = null;
    for (const f of freqs) {
      const w = TWO_PI * f;
      let Y;
      if (model.kind === 'ct3') Y = ct3Y(model.elements, w);
      else {
        const S = evaluate(model, [f]), N = S.nports;
        Y = sToY(Array.from({ length: N }, (_, i) => Array.from({ length: N }, (_, j) => cx(S.s[i][j].re[0], S.s[i][j].im[0]))), model.z0);
      }
      if (!Y) continue;
      const N = Y.length, E = Array.from({ length: 2 * N }, () => new Float64Array(2 * N));
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const hr = (Y[i][j].re + Y[j][i].re) / 2, hi = (Y[i][j].im - Y[j][i].im) / 2;
        E[i][j] = hr; E[i + N][j + N] = hr; E[i][j + N] = -hi; E[i + N][j] = hi;
      }
      const e = symEig(E)[0];
      if (e < min) { min = e; at = f; }
    }
    return { min, at };
  }
  // terminal names of a 'ct3' model: { a, b, ct, sub } -> null or the reason
  function terminalError(t) {
    const names = ['a', 'b', 'ct', 'sub'].map((k) => String((t && t[k]) || '').trim());
    for (const [i, k] of ['a', 'b', 'ct', 'sub'].entries()) {
      if (!TERM_RE.test(names[i])) return `terminal ${k}: '${names[i]}' is not a name (a letter, then letters, digits and _)`;
      if (/^n\d+$/i.test(names[i])) return `terminal ${k}: '${names[i]}' is the form of the model's internal node names (n1, n2, ...)`;
    }
    const low = names.map((s) => s.toLowerCase());
    const dup = low.find((s, i) => low.indexOf(s) !== i);
    if (dup) return `the terminal names must differ ('${dup}' is used twice)`;
    return null;
  }

  // ------------------------------------------------------------ branch data from S
  function branches(net) {
    const N = net.nports, n = net.freq.length, z0 = net.z0, S = net.s;
    const arr = () => ({ re: new Float64Array(n), im: new Float64Array(n) });
    const put = (o, k, v) => { o.re[k] = v.re; o.im[k] = v.im; };
    if (N === 1) {
      const z = arr(), sz = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        const s = cx(S[0][0].re[k], S[0][0].im[k]), om = cx(1 - s.re, -s.im);
        put(z, k, cmul(cx(z0 * (1 + s.re), z0 * s.im), cinv(om)));
        sz[k] = (2 * z0) / cabs2(om);                        // |dZ/dS| = 2·z0/|1 − S|²
      }
      return { nports: 1, z0, freq: Float64Array.from(net.freq), z, sens: { z: sz } };
    }
    if (N !== 2) throw new Error(`${N}-port data: only 1-port and 2-port results have an inductor model`);
    const zs = arr(), ysh1 = arr(), ysh2 = arr(), szs = new Float64Array(n), s1 = new Float64Array(n), s2 = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const s = (i, j) => cx(S[i][j].re[k], S[i][j].im[k]);
      // A = (I + S)⁻¹, Y = (2A − I)/z0, ∂Y_ij/∂S_kl = −(2/z0)·A_ik·A_lj
      const p11 = cx(1 + s(0, 0).re, s(0, 0).im), p22 = cx(1 + s(1, 1).re, s(1, 1).im), p12 = s(0, 1), p21 = s(1, 0);
      const dt = cmul(p11, p22), o = cmul(p12, p21), di = cinv(cx(dt.re - o.re, dt.im - o.im));
      const A = [[cmul(p22, di), cmul(cx(-p12.re, -p12.im), di)], [cmul(cx(-p21.re, -p21.im), di), cmul(p11, di)]];
      const Y = (i, j) => cx((2 * A[i][j].re - (i === j ? 1 : 0)) / z0, (2 * A[i][j].im) / z0);
      const yt = cx((Y(0, 1).re + Y(1, 0).re) / 2, (Y(0, 1).im + Y(1, 0).im) / 2);
      const zsk = cinv(yt);
      put(zs, k, cx(-zsk.re, -zsk.im));
      put(ysh1, k, cx(Y(0, 0).re + yt.re, Y(0, 0).im + yt.im));
      put(ysh2, k, cx(Y(1, 1).re + yt.re, Y(1, 1).im + yt.im));
      // sensitivities: d(yt) = −(1/z0)(A_0k·A_l1 + A_1k·A_l0); d(zs) = d(yt)/yt²
      const yt2 = cabs2(yt);
      let a = 0, b = 0, c = 0;
      for (let p = 0; p < 2; p++) for (let q = 0; q < 2; q++) {
        const t1 = cmul(A[0][p], A[q][1]), t2 = cmul(A[1][p], A[q][0]);
        const dyt = cx(-(t1.re + t2.re) / z0, -(t1.im + t2.im) / z0);
        const d11 = cmul(A[0][p], A[q][0]), d22 = cmul(A[1][p], A[q][1]);
        a += cabs2(dyt) / (yt2 * yt2);
        b += cabs2(cx(dyt.re - (2 * d11.re) / z0, dyt.im - (2 * d11.im) / z0));
        c += cabs2(cx(dyt.re - (2 * d22.re) / z0, dyt.im - (2 * d22.im) / z0));
      }
      szs[k] = Math.sqrt(a); s1[k] = Math.sqrt(b); s2[k] = Math.sqrt(c);
    }
    return { nports: 2, z0, freq: Float64Array.from(net.freq), zs, ysh1, ysh2, sens: { zs: szs, ysh1: s1, ysh2: s2 } };
  }

  // ------------------------------------------------------------ Levenberg–Marquardt (generic, small)
  // fun(p) -> Float64Array of residuals; p in log space; lo/hi: box. Marquardt scaling of the damping; a parameter on
  // its bound whose gradient points out of the box is held for the step (active set), so a bound does not stall the
  // fit. O(iterations · ((2m + 1) evaluations + m²·n)) for m parameters and n residuals.
  function lm(fun, p0, lo, hi, { maxIter = 400 } = {}) {
    const m = p0.length, clamp = (p) => p.map((v, i) => Math.min(hi[i], Math.max(lo[i], v)));
    let p = clamp(p0), r = fun(p), cost = ss(r), lambda = 1e-3, it = 0, converged = false;
    const H = 1e-6;
    for (; it < maxIter && !converged; it++) {
      const n = r.length, J = [];
      for (let i = 0; i < m; i++) {
        const pp = p.slice(), pm = p.slice();
        pp[i] += H; pm[i] -= H;
        const rp = fun(pp), rm = fun(pm), col = new Float64Array(n);
        for (let k = 0; k < n; k++) col[k] = (rp[k] - rm[k]) / (2 * H);
        J.push(col);
      }
      const JTJ = Array.from({ length: m }, () => new Float64Array(m)), g = new Float64Array(m);
      for (let i = 0; i < m; i++) {
        for (let k = 0; k < n; k++) g[i] += J[i][k] * r[k];
        for (let j = 0; j <= i; j++) { let s = 0; for (let k = 0; k < n; k++) s += J[i][k] * J[j][k]; JTJ[i][j] = JTJ[j][i] = s; }
      }
      // free parameters: not on a bound with the descent direction (−g) pointing outwards
      const free = [];
      for (let i = 0; i < m; i++) if (!((p[i] >= hi[i] && g[i] < 0) || (p[i] <= lo[i] && g[i] > 0))) free.push(i);
      if (!free.length) { converged = true; break; }
      let dmax = 0;
      for (const i of free) dmax = Math.max(dmax, JTJ[i][i]);
      let accepted = false;
      while (!accepted) {
        const A = free.map((i, a) => { const q = Float64Array.from(free.map((j) => JTJ[i][j])); q[a] += lambda * Math.max(JTJ[i][i], 1e-12 * dmax, 1e-300); return q; });
        const df = cholSolve(A, free.map((i) => -g[i]));
        if (df) {
          const d = new Float64Array(m);
          free.forEach((i, a) => { d[i] = df[a]; });
          const pn = clamp(p.map((v, i) => v + d[i]));
          const rn = fun(pn), cn = ss(rn);
          if (Number.isFinite(cn) && cn < cost) {
            const step = Math.max(...pn.map((v, i) => Math.abs(v - p[i])));
            if (cost - cn <= 1e-10 * cost || step < 1e-9) converged = true;
            p = pn; r = rn; cost = cn; lambda = Math.max(lambda / 3, 1e-12); accepted = true;
            continue;
          }
        }
        lambda *= 4;
        if (lambda > 1e12) { converged = true; break; }     // no descent left: at a (local) minimum
      }
    }
    return { p, cost, iterations: it, converged, n: r.length };
  }
  function ss(r) { let s = 0; for (let k = 0; k < r.length; k++) s += r[k] * r[k]; return s; }
  // A x = b for symmetric positive definite A (Cholesky); null if not positive definite
  function cholSolve(A, b) {
    const n = b.length, L = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let s = A[i][j];
        for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
        if (i === j) { if (!(s > 0)) return null; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
      }
    }
    const y = new Float64Array(n), x = new Float64Array(n);
    for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
    for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k][i] * x[k]; x[i] = s / L[i][i]; }
    return Array.from(x);
  }

  // ------------------------------------------------------------ data figures
  // first self-resonance: the first sign change of L from + to −, linearly interpolated (as EM.summary)
  function srfOf(f, L, from = 0) {
    for (let i = Math.max(1, from); i < f.length; i++) {
      if (Number.isFinite(L[i - 1]) && Number.isFinite(L[i]) && L[i - 1] > 0 && L[i] <= 0) return f[i - 1] + (f[i] - f[i - 1]) * L[i - 1] / (L[i - 1] - L[i]);
    }
    return null;
  }
  // y ≈ a + b·f² over the given points (least squares): the low-frequency asymptote of R(f) and L(f) (both even in f
  // below the skin corner and the self-resonance). Returns { a, sa }: the intercept and its standard error.
  function lowAsymptote(f, y, idx) {
    const n = idx.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const k of idx) { const x = f[k] * f[k] * 1e-18; sx += x; sy += y[k]; sxx += x * x; sxy += x * y[k]; }
    const den = n * sxx - sx * sx;
    const b = den > 0 ? (n * sxy - sx * sy) / den : 0, a = den > 0 ? (sy - b * sx) / n : sy / n;
    let rss = 0;
    for (const k of idx) { const e = y[k] - a - b * f[k] * f[k] * 1e-18; rss += e * e; }
    const s2 = n > 2 ? rss / (n - 2) : 0;
    const sa = den > 0 ? Math.sqrt((s2 * sxx) / den) : Math.sqrt(s2);
    return { a, sa };
  }
  // L and Q columns of a net (1 port: l, q of Z11; 2 ports: ldiff, qdiff) through Touchstone.toPlot
  function lq(net) {
    const p = TS().toPlot(net), suf = net.nports === 1 ? '' : 'diff';
    const col = (nm) => p.re[p.vars.findIndex((v) => v.name === nm)];
    return { f: p.re[0], L: col('l' + suf), Q: col('q' + suf), R: col('r' + suf) };
  }
  // the same columns for a 3-port result (figures3: differential with ct and sub grounded)
  const lq3 = (F) => ({ f: F.f, L: F.ldiff, Q: F.qdiff, R: F.rdiff });
  // first self-resonance of the model: scan of Im(zIn) and bisection
  function srfModel(model, fend) {
    const M = 4000;
    let fp = fend / M, xp = zIn(model, TWO_PI * fp).im;
    for (let i = 2; i <= M; i++) {
      const f = (fend * i) / M, x = zIn(model, TWO_PI * f).im;
      if (xp > 0 && x <= 0) {
        let lo = fp, hi = f;
        for (let k = 0; k < 80 && hi - lo > 1e-9 * hi; k++) { const mid = 0.5 * (lo + hi); if (zIn(model, TWO_PI * mid).im > 0) lo = mid; else hi = mid; }
        return 0.5 * (lo + hi);
      }
      fp = f; xp = x;
    }
    return null;
  }

  // ------------------------------------------------------------ fit
  const fmtHz = (f) => (f == null ? '-' : f >= 1e9 ? `${+(f / 1e9).toPrecision(4)} GHz` : f >= 1e6 ? `${+(f / 1e6).toPrecision(4)} MHz` : `${+f.toPrecision(4)} Hz`);
  const fail = (error) => ({ ok: false, error });

  // 3-port options: ctPort (1-based, null: automatic), names (port names, for the automatic choice and the messages),
  // terminals ({ a, b, ct, sub }: the model's terminal names, default a, b, ct, sub)
  function fit(net, { fmax = null, sections = 'auto', sErr = SERR, source = '', ctPort = null, names = [], terminals = null } = {}) {
    if (!net || !net.freq || !net.s) return fail('no S-parameter data');
    const N = net.nports;
    if (N !== 1 && N !== 2 && N !== 3) return fail(portCountError(N));
    if (![0, 1, 2, 'auto'].includes(sections)) return fail(`sections '${sections}' is not 0, 1, 2 or auto`);
    if (!(sErr > 0)) return fail(`sErr ${sErr} must be a positive number (absolute S error per entry)`);
    const f = net.freq, nf = f.length;
    for (let k = 0; k < nf; k++) {
      if (!Number.isFinite(f[k])) return fail(`frequency point ${k + 1} is not finite`);
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        if (!Number.isFinite(net.s[i][j].re[k]) || !Number.isFinite(net.s[i][j].im[k])) return fail(`S${i + 1}${j + 1} is not finite at ${fmtHz(f[k])}: the data is damaged`);
      }
    }
    if (nf < MIN_POINTS) return fail(`only ${nf} frequency points: the fit needs at least ${MIN_POINTS}`);
    const warnings = [];
    // 3 ports: the centre tap, the reduction to series, common-mode and shunt data, the structure checks
    let R3 = null, r3 = null, ct = null, tnames = null;
    if (N === 3) {
      if (ctPort != null && ![1, 2, 3].includes(ctPort)) return fail(`the centre tap must be port 1, 2 or 3 (got ${ctPort})`);
      tnames = { a: 'a', b: 'b', ct: 'ct', sub: 'sub', ...(terminals || {}) };
      const te = terminalError(tnames);
      if (te) return fail(te);
      ct = centreTap(net, { names, ctPort });
      if (ct.error) return fail(threeRefusal(ct.error));
      r3 = { a: ct.ports.a - 1, b: ct.ports.b - 1, ct: ct.ports.ct - 1 };
      R3 = reduce3(net, r3);
      const why = check3(net, R3, r3, names);
      if (why) return fail(threeRefusal(why));
    }
    // data L, Q and the first self-resonance (whole data)
    const D = N === 3 ? lq3(figures3(net, ct.ports)) : lq(net);
    const srfData = srfOf(D.f, D.L);
    if (fmax != null && !(Number.isFinite(fmax) && fmax > 0)) return fail(`fmax ${fmax} is not a positive frequency (Hz)`);
    if (fmax != null && fmax < f[1]) return fail(`fmax = ${fmtHz(fmax)} is below the second frequency point (${fmtHz(f[1])}): no band to fit`);
    const fm = fmax != null ? Math.min(fmax, f[nf - 1]) : srfData != null ? srfData : f[nf - 1];
    const band = [];
    for (let k = 0; k < nf; k++) if (f[k] <= fm * (1 + 1e-12)) band.push(k);
    if (band.length < MIN_POINTS) return fail(`only ${band.length} frequency points up to ${fmtHz(fm)}: the fit needs at least ${MIN_POINTS} (raise fmax or use a finer frequency step)`);
    const fref = srfData != null ? srfData : fm;
    const B = N === 3 ? R3 : branches(net);
    const zd = N === 1 ? B.z : B.zs, zsens = N === 1 ? B.sens.z : B.sens.zs;
    for (const k of band) {
      if (![zd.re[k], zd.im[k]].every(Number.isFinite)) return fail(`the series branch is not finite at ${fmtHz(f[k])}: the ports are shorted or open in the data`);
    }
    // low-frequency asymptotes of R and L of the series branch
    const nz = band.filter((k) => f[k] > 0);
    let low = band.filter((k) => f[k] <= 0.05 * fref);
    if (low.filter((k) => f[k] > 0).length < 4) low = band.filter((k) => f[k] === 0 || f[k] <= f[nz[Math.min(3, nz.length - 1)]]);
    const lowNz = low.filter((k) => f[k] > 0);
    const k1 = nz[0];
    if (!(zd.im[k1] > 0)) return fail(`not an inductor: Im(Z) = ${zd.im[k1].toPrecision(3)} Ω ≤ 0 at ${fmtHz(f[k1])} (the low-frequency impedance is not inductive)`);
    const Ld = new Float64Array(nf);
    for (const k of lowNz) Ld[k] = zd.im[k] / (TWO_PI * f[k]);
    const Ra = lowAsymptote(f, zd.re, low), La = lowAsymptote(f, Ld, lowNz);
    const rdcData = Ra.a, ldcData = La.a;
    if (!(ldcData > 0)) return fail(`not an inductor: the low-frequency inductance of the data is ${ldcData.toPrecision(3)} H`);
    if (!(rdcData > 0)) return fail(`the low-frequency resistance of the data is ${rdcData.toPrecision(3)} Ω (not positive): a lossless or non-passive result cannot be modelled with positive elements`);

    // ---- series branch
    const W = (x, sens) => {
      const wr = new Float64Array(nf), wi = new Float64Array(nf);
      for (const k of band) {
        const s = sErr * sens[k];
        wr[k] = 1 / Math.sqrt(s * s + (RHO * x.re[k]) ** 2 + 1e-300);
        wi[k] = 1 / Math.sqrt(s * s + (RHO * x.im[k]) ** 2 + 1e-300);
      }
      return { wr, wi };
    };
    const ws = W(zd, zsens);
    // ties of the model's low-frequency asymptotes (R and L) to the data's, computed the same way on the model's values
    // at the same points (a tie on the element value alone could be faked by a section with its corner below the
    // data). σ: the asymptote's statistical error combined with ρ/√(points): a 1 % error of the asymptote costs as
    // much as a 1 % error at every frequency point
    const tieRel = TIE_RHO / Math.sqrt(band.length);
    const sigR = Math.hypot(Ra.sa, tieRel * rdcData), sigL = Math.hypot(La.sa, tieRel * ldcData);
    const nres = 2 * band.length + 2;
    // parameters: ln Rdc, ln L0, (ln Rk, ln fk) per section, ln Cp. fk = Rk/(2π·Lk), the corner, is kept between the
    // 4th data point (at least 2 % of fref) and 3·fmax, where the data resolves it: a section outside would only fake
    // the asymptotes or duplicate L0
    const fcLo = Math.max(f[nz[Math.min(3, nz.length - 1)]], 0.02 * fref), fcHi = 3 * fm;
    const decodeS = (p, K) => {
      const el = { rdc: Math.exp(p[0]), l0: Math.exp(p[1]), skin: [], cp: Math.exp(p[2 + 2 * K]) };
      for (let k = 0; k < K; k++) { const r = Math.exp(p[2 + 2 * k]); el.skin.push({ r, l: r / (TWO_PI * Math.exp(p[3 + 2 * k])) }); }
      return el;
    };
    const encodeS = (el) => [Math.log(el.rdc), Math.log(el.l0), ...el.skin.flatMap((s) => [Math.log(s.r), Math.log(s.r / (TWO_PI * s.l))]), Math.log(el.cp)];
    const boxS = (K) => {
      const lo = [BOX.res[0], BOX.ind[0]], hi = [BOX.res[1], BOX.ind[1]];
      for (let k = 0; k < K; k++) { lo.push(BOX.res[0], fcLo); hi.push(BOX.res[1], fcHi); }
      lo.push(BOX.cap[0]); hi.push(BOX.cap[1]);
      return [lo.map(Math.log), hi.map(Math.log)];
    };
    const zmRe = new Float64Array(nf), zmL = new Float64Array(nf);
    const resS = (K) => (p) => {
      const el = decodeS(p, K), r = new Float64Array(nres);
      let i = 0;
      for (const k of band) {
        const z = cinv(ySer(el, TWO_PI * f[k]));
        zmRe[k] = z.re; zmL[k] = f[k] > 0 ? z.im / (TWO_PI * f[k]) : 0;
        r[i++] = (z.re - zd.re[k]) * ws.wr[k];
        r[i++] = (z.im - zd.im[k]) * ws.wi[k];
      }
      r[i++] = (lowAsymptote(f, zmRe, low).a - rdcData) / sigR;
      r[i] = (lowAsymptote(f, zmL, lowNz).a - ldcData) / sigL;
      return r;
    };
    // start: Rdc, Ldc from the asymptotes; Cp from the series branch's own resonance (or the rise of L below it)
    let fres = null;
    for (let k = 1; k < nf; k++) if (f[k - 1] > 0 && zd.im[k - 1] > 0 && zd.im[k] <= 0) { fres = f[k - 1]; break; }
    let cp0;
    if (fres) cp0 = 1 / ((TWO_PI * fres) ** 2 * ldcData);
    else {
      const hi = band.filter((k) => f[k] >= 0.5 * fm && f[k] > 0);
      let s = 0;
      for (const k of hi) { const w = TWO_PI * f[k]; s += (1 / ldcData - w / zd.im[k]) / (w * w); }
      cp0 = hi.length ? s / hi.length : 0;
    }
    cp0 = Math.min(Math.max(cp0, 1e-18), 1e-11);
    const clampFc = (x) => Math.min(fcHi, Math.max(fcLo, x));
    const fits = [];
    {
      const el = { rdc: rdcData, l0: ldcData, skin: [], cp: cp0 };
      const [lo, hi] = boxS(0);
      fits.push(lm(resS(0), encodeS(el), lo, hi));
    }
    for (let K = 1; K <= 2; K++) {
      const prev = decodeS(fits[K - 1].p, K - 1);
      let el;
      if (K === 1) {
        // one section from the resistance rise of the data with Cp removed: ΔR at about fref/2, corner where half of it
        const fh = 0.5 * fref;
        let kh = band[0];
        for (const k of band) if (Math.abs(f[k] - fh) < Math.abs(f[kh] - fh)) kh = k;
        const rOf = (k) => { const y = cinv(cx(zd.re[k], zd.im[k])); return cinv(cx(y.re, y.im - TWO_PI * f[k] * prev.cp)).re; };
        const dR = Math.max(rOf(kh) - prev.rdc, 0.05 * prev.rdc);
        let fc = 0.25 * fref;
        for (const k of band) if (f[k] > 0 && f[k] <= f[kh] && rOf(k) - prev.rdc >= dR / 2) { fc = f[k]; break; }
        fc = clampFc(fc);
        let r1 = dR * (1 + (fc / f[kh]) ** 2);
        if (r1 / (TWO_PI * fc) > 0.5 * prev.l0) r1 = 0.5 * prev.l0 * TWO_PI * fc;       // at most half the inductance
        const l1 = r1 / (TWO_PI * fc);
        el = { rdc: prev.rdc, l0: prev.l0 - l1, skin: [{ r: r1, l: l1 }], cp: prev.cp };
      } else {
        // split the section into two with corners a factor 3 apart, same DC inductance and high-frequency resistance
        const s = prev.skin[0], fc = s.r / (TWO_PI * s.l);
        const fa = clampFc(fc / 1.5), fb = clampFc(2 * fc);
        el = { rdc: prev.rdc, l0: prev.l0, skin: [{ r: s.r / 2, l: s.r / 2 / (TWO_PI * fa) }, { r: s.r / 2, l: s.r / 2 / (TWO_PI * fb) }], cp: prev.cp };
        el.l0 = Math.max(prev.l0 + s.l - el.skin[0].l - el.skin[1].l, 0.1 * prev.l0);
      }
      const [lo, hi] = boxS(K);
      fits.push(lm(resS(K), encodeS(el), lo, hi));
    }
    let K;
    if (sections === 'auto') {
      K = 0;
      while (K < 2 && fits[K].cost / nres > 1 && fits[K + 1].cost < (1 - GAIN) * fits[K].cost) K++;
    } else K = sections;
    const series = decodeS(fits[K].p, K);
    if (!fits[K].converged) warnings.push(`the series-branch fit did not converge in ${fits[K].iterations} iterations`);

    // ---- shunt branches
    const shunt = [];
    const shFits = [];
    if (N >= 2) {
      const [lo, hi] = [['cap', 'res', 'cap'].map((t) => Math.log(BOX[t][0])), ['cap', 'res', 'cap'].map((t) => Math.log(BOX[t][1]))];
      for (const side of N === 3 ? [0, 1, 2] : [0, 1]) {
        const yd = side === 2 ? B.ysh3 : side ? B.ysh2 : B.ysh1, sens = side === 2 ? B.sens.ysh3 : side ? B.sens.ysh2 : B.sens.ysh1;
        const wy = W(yd, sens);
        const res = (p) => {
          const sh = { cox: Math.exp(p[0]), rsub: Math.exp(p[1]), csub: Math.exp(p[2]) }, r = new Float64Array(2 * band.length);
          let i = 0;
          for (const k of band) {
            const y = yShunt(sh, TWO_PI * f[k]);
            r[i++] = (y.re - yd.re[k]) * wy.wr[k];
            r[i++] = (y.im - yd.im[k]) * wy.wi[k];
          }
          return r;
        };
        // start: Cox from the low/mid-band capacitance, Csub from its fall towards fref, Rsub from the conductance
        const med = (a, b, g) => {
          const v = band.filter((k) => f[k] >= a * fref && f[k] <= b * fref && f[k] > 0).map(g).filter(Number.isFinite).sort((x, y) => x - y);
          return v.length ? v[v.length >> 1] : NaN;
        };
        const ceff = (k) => yd.im[k] / (TWO_PI * f[k]);
        const clo = med(0.05, 0.3, ceff), chi = med(0.6, 0.9, ceff);
        let cox = Math.max(Number.isFinite(clo) ? clo : 0, Number.isFinite(chi) ? chi : 0, 1e-17) * 1.02;
        let csub = Number.isFinite(chi) && chi < 0.98 * cox ? (cox * chi) / (cox - chi) : 10 * cox;
        let rsub = med(0.1, 0.4, (k) => yd.re[k] / ((TWO_PI * f[k] * cox) ** 2));
        if (!(rsub > 1)) rsub = 100;
        rsub = Math.min(rsub, 1e5);
        let best = null;
        for (const m of [1, 10, 0.1]) {           // deterministic starts over the substrate resistance
          const r = lm(res, [Math.log(cox), Math.log(rsub * m), Math.log(csub)], lo, hi);
          if (!best || r.cost < best.cost) best = r;
        }
        shFits.push(best);
        shunt.push({ cox: Math.exp(best.p[0]), rsub: Math.exp(best.p[1]), csub: Math.exp(best.p[2]) });
        if (!best.converged) warnings.push(`the shunt fit of terminal ${['a', 'b', 'ct'][side]} did not converge`);
      }
    }

    // ---- 3 ports: the coupling of the halves from the common-mode data, Im(Zcm) = Im(Zser)/4 − ωM (weighted, linear),
    // over the error band (up to 0.6 × the self-resonance: above it the capacitance between the halves and to the tap,
    // which the topology leaves out, bends the common-mode data)
    let mFit = null;
    if (N === 3) {
      const wc = W(R3.zcm, R3.sens.zcm);
      const mLo = Math.max(f[nz[0]], fref / 200), mHi = Math.min(0.6 * fref, fm);
      let num = 0, den = 0;
      for (const k of band) {
        if (!(f[k] > 0) || f[k] < mLo || f[k] > mHi || !Number.isFinite(R3.zcm.im[k])) continue;
        const w = TWO_PI * f[k], wi = wc.wi[k];
        num += wi * wi * w * (zSer(series, w).im / 4 - R3.zcm.im[k]); den += wi * wi * w * w;
      }
      const mMax = (KMAX * series.l0) / (2 * (1 + KMAX));
      mFit = den > 0 ? num / den : 0;
      if (!(mFit >= 0)) {
        warnings.push(`the common-mode inductance of the data is above a quarter of the differential series inductance (M = ${(mFit * 1e9).toPrecision(3)} nH < 0): the halves are modelled uncoupled (k = 0)`);
        mFit = 0;
      } else if (mFit > mMax) {
        warnings.push(`the coupling of the halves fitted to the common-mode data is above k = ${KMAX}: limited to k = ${KMAX} (the common-mode inductance of the model is then too high)`);
        mFit = mMax;
      }
    }

    const elements = { rdc: series.rdc, l0: series.l0, skin: series.skin, cp: series.cp, ...(N === 3 ? { m: mFit } : {}), shunt };
    const model = { kind: N === 1 ? 'ind2' : N === 2 ? 'ind3' : 'ct3', z0: net.z0, fmax: fm, elements };
    if (N === 3) { model.ports = { ...ct.ports }; model.terminals = { a: tnames.a.trim(), b: tnames.b.trim(), ct: tnames.ct.trim(), sub: tnames.sub.trim() }; }
    // ---- bounds and degenerate sections
    for (const e of elementList(model)) {
      if (e.kind === 'mut') continue;
      const [a, b] = BOX[e.kind];
      if (e.value <= a * 1.0001 || e.value >= b * 0.9999) warnings.push(`${e.name} = ${e.value.toPrecision(3)} is at the limit of its range: the data does not determine it`);
    }
    series.skin.forEach((s, i) => {
      const fc = s.r / (TWO_PI * s.l);
      if (fc >= fcHi * 0.999) warnings.push(`skin section ${i + 1} has its corner at the upper limit (${fmtHz(fc)}, 3× the band end): inside the band it acts as a loss rising with f² (in a 1-port result typically the substrate loss)`);
      else if (fc <= fcLo * 1.001) warnings.push(`skin section ${i + 1} has its corner at the lower limit (${fmtHz(fc)}): try fewer sections`);
    });

    // ---- report
    const M = evaluate(model, f);
    let emax = 0, e2 = 0, ne = 0;
    for (const k of band) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const d = Math.hypot(M.s[i][j].re[k] - net.s[i][j].re[k], M.s[i][j].im[k] - net.s[i][j].im[k]);
      emax = Math.max(emax, d); e2 += d * d; ne++;
    }
    const FM = N === 3 ? figures3(M, model.ports) : null;
    const DM = N === 3 ? lq3(FM) : lq(M);
    const eLo = Math.max(f[nz[0]], fref / 200), eHi = Math.min(0.6 * fref, fm);
    const lErr = { max: 0, at: null }, qErr = { max: 0, at: null };
    for (let k = 0; k < nf; k++) {
      if (f[k] < eLo || f[k] > eHi) continue;
      const el = Math.abs(DM.L[k] - D.L[k]) / Math.abs(D.L[k]), eq = Math.abs(DM.Q[k] - D.Q[k]) / Math.abs(D.Q[k]);
      if (el > lErr.max) { lErr.max = el; lErr.at = f[k]; }
      if (eq > qErr.max) { qErr.max = eq; qErr.at = f[k]; }
    }
    const srfM = srfModel(model, 4 * Math.max(fm, f[nf - 1]));
    if (srfData == null) warnings.push(`no self-resonance in the data up to ${fmtHz(f[nf - 1])}: Cp is extrapolated`);
    if (emax > 0.02) warnings.push(`the model differs from the data by up to ${emax.toPrecision(2)} in S over the fit band`);
    if (lErr.max > 0.02) warnings.push(`L differs from the data by ${(100 * lErr.max).toPrecision(2)} % at ${fmtHz(lErr.at)}`);
    if (qErr.max > 0.1) warnings.push(`Q differs from the data by ${(100 * qErr.max).toPrecision(2)} % at ${fmtHz(qErr.at)}`);
    if (N === 2) {
      let asym = 0;
      for (const k of band) asym = Math.max(asym, Math.hypot(net.s[0][1].re[k] - net.s[1][0].re[k], net.s[0][1].im[k] - net.s[1][0].im[k]));
      if (asym > 0.01) warnings.push(`S12 and S21 differ by up to ${asym.toPrecision(2)}: the data is not reciprocal (the fit uses their mean)`);
    }
    // ---- 3 ports: common mode, symmetry of the halves, reciprocity, coupling, passivity
    let extra3 = null;
    if (N === 3) {
      const FD = figures3(net, ct.ports);
      const lcmErr = { max: 0, at: null }, rcmErr = { max: 0, at: null };
      for (let k = 0; k < nf; k++) {
        if (f[k] < eLo || f[k] > eHi) continue;
        const el = Math.abs(FM.lcm[k] - FD.lcm[k]) / Math.abs(FD.lcm[k]), er = Math.abs(FM.rcm[k] - FD.rcm[k]) / Math.abs(FD.rcm[k]);
        if (el > lcmErr.max) { lcmErr.max = el; lcmErr.at = f[k]; }
        if (er > rcmErr.max) { rcmErr.max = er; rcmErr.at = f[k]; }
      }
      const { a, b, ct: c } = r3;
      let sAsym = 0, recip = 0;
      for (const k of band) {
        const d = (i, j, p, q) => Math.hypot(net.s[i][j].re[k] - net.s[p][q].re[k], net.s[i][j].im[k] - net.s[p][q].im[k]);
        sAsym = Math.max(sAsym, d(a, a, b, b), d(a, c, b, c), d(c, a, c, b));
        recip = Math.max(recip, d(0, 1, 1, 0), d(0, 2, 2, 0), d(1, 2, 2, 1));
      }
      // the halves' inductance at low frequency (third port open) and the shunt capacitance of the two ends
      const low = lowBand(f);
      const hl = (y1, y2, y3) => median(low.map((k) => {
        const p = cx(R3[y1].re[k], R3[y1].im[k]), q = cx(R3[y2].re[k], R3[y2].im[k]), t = cx(R3[y3].re[k], R3[y3].im[k]);
        return cinv(cadd(p, cmul(cmul(q, t), cinv(cadd(q, t))))).im / (TWO_PI * f[k]);
      }));
      const lac = hl('yac', 'yab', 'ybc'), lbc = hl('ybc', 'yab', 'yac');
      // the ends' shunt capacitance from the fitted branches at a quarter of the band (the data's is noisy at low frequency)
      const wq = TWO_PI * fm / 4, ca = yShunt(shunt[0], wq).im / wq, cb = yShunt(shunt[1], wq).im / wq;
      const halfAsym = Math.abs(lac - lbc) / (0.5 * (lac + lbc)), capAsym = Math.abs(ca - cb) / (0.5 * (Math.abs(ca) + Math.abs(cb)));
      if (halfAsym > ASYM) warnings.push(`the halves differ: ${(lac * 1e9).toPrecision(4)} nH (a to ct) and ${(lbc * 1e9).toPrecision(4)} nH (b to ct), ${(100 * halfAsym).toPrecision(2)} %: the model assumes identical halves`);
      if (capAsym > ASYM) warnings.push(`the ends' capacitance to the substrate differs by ${(100 * capAsym).toPrecision(2)} % (${(ca * 1e15).toPrecision(3)} fF and ${(cb * 1e15).toPrecision(3)} fF)`);
      if (sAsym > 0.02) warnings.push(`the S-parameters of the two ends differ by up to ${sAsym.toPrecision(2)} (|S_aa − S_bb|, |S_a,ct − S_b,ct|): the structure is not symmetric`);
      if (recip > 0.01) warnings.push(`S_ij and S_ji differ by up to ${recip.toPrecision(2)}: the data is not reciprocal (the fit uses their mean)`);
      if (lcmErr.max > 0.1) warnings.push(`the common-mode inductance differs from the data by ${(100 * lcmErr.max).toPrecision(2)} % at ${fmtHz(lcmErr.at)}`);
      const pfreq = [];
      for (let i = 1; i <= 200; i++) pfreq.push((4 * Math.max(fm, f[nf - 1]) * i) / 200);
      const pas = passivity(model, [...band.map((k) => f[k]), ...pfreq]);
      if (!(pas.min >= -1e-12)) warnings.push(`the model's admittance matrix is not passive at ${fmtHz(pas.at)} (smallest eigenvalue of its Hermitian part ${pas.min.toExponential(2)} S)`);
      extra3 = { ports: { ...ct.ports }, ctRule: ct.rule, k: mFit > 0 ? mFit / (series.l0 / 2 - mFit) : 0, m: mFit, lcmErr, rcmErr,
        asym: { halves: halfAsym, lac, lbc, cap: capAsym, s: sAsym }, reciprocity: recip, passivity: pas };
    }
    model.report = {
      source: source || '', sections: K, iterations: fits[K].iterations + shFits.reduce((s, x) => s + x.iterations, 0),
      cost: { series: fits.map((x) => x.cost / nres), shunt: shFits.map((x) => x.cost / x.n) }, sErrAssumed: sErr, points: band.length,
      sErrMax: emax, sErrRms: Math.sqrt(e2 / Math.max(ne, 1)),
      rdcData, rdcModel: series.rdc, ldcData, ldcModel: series.l0 + series.skin.reduce((s, x) => s + x.l, 0),
      srfData, srfModel: srfM, lErr, qErr, errBand: { fmin: eLo, fmax: eHi },
      valid: { fmin: f[band[0]], fmax: fm }, ...(extra3 ? { ct3: extra3 } : {}), warnings,
    };
    return { ok: true, model };
  }

  // ------------------------------------------------------------ SPICE subcircuit
  const val = (v) => v.toExponential(11);
  function netlist(model, { name = 'em_ind' } = {}) {
    const nm = String(name || 'em_ind').replace(/[^A-Za-z0-9_]/g, '_');
    const r = model.report || {};
    const pct = (x) => `${(100 * x).toPrecision(2)} %`;
    const L = [`* ${nm}: lumped model of an on-chip inductor fitted to EM S-parameters (ICDesigner)`];
    const T3 = model.kind === 'ct3' ? model.terminals || { a: 'a', b: 'b', ct: 'ct', sub: 'sub' } : null;
    if (T3) L.push(`* terminals ${T3.a}, ${T3.b}, ${T3.ct}, ${T3.sub}: centre-tapped winding, ends ${T3.a} (port ${model.ports.a}) and ${T3.b} (port ${model.ports.b}), centre tap ${T3.ct} (port ${model.ports.ct}), all to the substrate ${T3.sub}`);
    else L.push(model.kind === 'ind3' ? '* terminals a, b and sub (port 1 = a to sub, port 2 = b to sub)' : '* terminals a and b (the port between them)');
    if (r.source) L.push(`* source: ${r.source}`);
    if (r.valid) L.push(`* fit band ${fmtHz(r.valid.fmin)} to ${fmtHz(r.valid.fmax)} (${r.points} points), skin sections ${r.sections}; valid in this band only`);
    if (r.sErrMax != null) L.push(`* |S model - S data| max ${r.sErrMax.toExponential(2)}, rms ${r.sErrRms.toExponential(2)} over the fit band`);
    if (r.lErr) L.push(`* L error max ${pct(r.lErr.max)} at ${fmtHz(r.lErr.at)}, Q error max ${pct(r.qErr.max)} at ${fmtHz(r.qErr.at)} (${fmtHz(r.errBand.fmin)} to ${fmtHz(r.errBand.fmax)})`);
    if (r.rdcData != null) L.push(`* Rdc ${r.rdcModel.toPrecision(4)} Ohm (data ${r.rdcData.toPrecision(4)}), Ldc ${(r.ldcModel * 1e9).toPrecision(4)} nH (data ${(r.ldcData * 1e9).toPrecision(4)}), SRF ${fmtHz(r.srfModel)} (data ${fmtHz(r.srfData)})`);
    if (r.ct3) L.push(`* differential: ct and sub at AC ground; common mode (a = b to ct): L error max ${pct(r.ct3.lcmErr.max)} at ${fmtHz(r.ct3.lcmErr.at)}, R error max ${pct(r.ct3.rcmErr.max)}; coupling k = ${r.ct3.k.toPrecision(4)}`);
    for (const w of r.warnings || []) L.push(`* warning: ${w}`);
    L.push('* no coupling to other structures is modelled');
    const node = (x) => (T3 && T3[x] ? T3[x] : x);
    L.push(T3 ? `.subckt ${nm} ${T3.a} ${T3.b} ${T3.ct} ${T3.sub}` : `.subckt ${nm} a b${model.kind === 'ind3' ? ' sub' : ''}`);
    for (const e of elementList(model)) L.push(e.kind === 'mut' ? `${e.name} ${e.l1} ${e.l2} ${val(e.value)}` : `${e.name} ${node(e.a)} ${node(e.b)} ${val(e.value)}`);
    L.push(`.ends ${nm}`);
    // ASCII only (non-ASCII text in comments trips some readers)
    const ascii = { 'Ω': 'Ohm', 'µ': 'u', '×': 'x', '²': '^2', '·': '*', '−': '-', '≤': '<=', '≥': '>=', 'π': 'pi', 'ω': 'w' };
    return L.map((l) => l.replace(/[^\x20-\x7e]/g, (c) => ascii[c] || '?')).join('\n') + '\n';
  }

  return { use, branches, fit, elementList, evaluate, netlist, zIn, centreTap, refusal, figures3, passivity, terminalError, sToY, KMAX };
})();

if (typeof module !== 'undefined') module.exports = { EMModel };
