'use strict';
// Touchstone version 1 S-parameter files (.s1p, .s2p, .sNp) and the network quantities derived from them.
// parse(text, { nports, name }) -> { nports, z0, freq: Float64Array (Hz), s: [i][j] = { re, im } (Float64Array) }
// toZ(net), toY(net) -> the same [i][j] layout (NaN where the matrix is singular)
// toPlot(net, { title }) -> a plot in the shape of Raw.parse (complex, plotname 'S-Parameter Analysis')
// write(net, { format, unit, comment, digits }) -> Touchstone v1 text that parse() reads back

const Touchstone = (() => {
  const UNIT = { hz: 1, khz: 1e3, mhz: 1e6, ghz: 1e9 };
  const NUM = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

  function parse(text, { nports = null, name = '' } = {}) {
    let N = nports;
    if (N == null) {
      const m = /\.s(\d+)p$/i.exec(String(name || ''));
      if (!m) throw new Error('number of ports unknown: the file name must end in .s<N>p');
      N = parseInt(m[1], 10);
    }
    if (!(Number.isInteger(N) && N >= 1)) throw new Error(`bad number of ports ${N}`);
    let unit = 1e9, fmt = 'ma', z0 = 50, haveOpt = false;
    const per = 1 + 2 * N * N;
    // 2-port files list S11 S21 S12 S22; 1-port and 3+ ports are row-major
    const order = [];
    if (N === 2) order.push([0, 0], [1, 0], [0, 1], [1, 1]);
    else for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) order.push([i, j]);
    const recs = [];          // [freq (file unit), v1, v2, ...] per frequency
    let cur = null, curLine = 0, noise = false;
    const lines = String(text).split(/\r?\n/);
    for (let li = 0; li < lines.length; li++) {
      const ln = li + 1;
      const l = lines[li].replace(/!.*$/, '').trim();
      if (!l) continue;
      if (l[0] === '#') {
        if (haveOpt) continue;            // the first option line counts, later ones are ignored (spec)
        haveOpt = true;
        const t = l.slice(1).trim().split(/\s+/).filter(Boolean);
        for (let k = 0; k < t.length; k++) {
          const w = t[k].toLowerCase();
          if (w in UNIT) unit = UNIT[w];
          else if (w === 'ri' || w === 'ma' || w === 'db') fmt = w;
          else if (w === 's') { /* the default */ }
          else if (['y', 'z', 'h', 'g'].includes(w)) throw new Error(`line ${ln}: ${w.toUpperCase()}-parameter files are not supported (S-parameters only)`);
          else if (w === 'r') {
            const v = t[++k];
            if (v == null || !NUM.test(v) || !(parseFloat(v) > 0)) throw new Error(`line ${ln}: the reference resistance after R must be a positive number (got ${v == null ? 'nothing' : v})`);
            z0 = parseFloat(v);
          } else throw new Error(`line ${ln}: unknown option '${t[k]}'`);
        }
        continue;
      }
      if (l[0] === '[') throw new Error(`line ${ln}: Touchstone 2.0 keyword ${l.split(/\s+/)[0]} (only version 1 files are supported)`);
      const t = l.split(/\s+/);
      for (const s of t) if (!NUM.test(s)) throw new Error(`line ${ln}: '${s}' is not a number`);
      const v = t.map(Number);
      if (noise) {
        if (v.length !== 5) throw new Error(`line ${ln}: a noise parameter line has 5 numbers (frequency, NFmin, |Γopt|, ∠Γopt, Rn/z0), got ${v.length}`);
        continue;
      }
      if (!cur) {
        const prev = recs.length ? recs[recs.length - 1][0] : -Infinity;
        if (v[0] <= prev) {
          // a 2-port may carry noise parameters after the network data: the frequency drops back
          if (N === 2) {
            noise = true;
            if (v.length !== 5) throw new Error(`line ${ln}: frequency ${t[0]} is not above the previous one (${prev}), and the line is not a noise parameter line (5 numbers, got ${v.length})`);
            continue;
          }
          throw new Error(`line ${ln}: frequencies must increase (${t[0]} after ${prev})`);
        }
        if (v[0] < 0) throw new Error(`line ${ln}: negative frequency ${t[0]}`);
        cur = []; curLine = ln;
      }
      for (const x of v) cur.push(x);
      if (cur.length > per) throw new Error(`line ${ln}: too many numbers for the frequency on line ${curLine} (${cur.length}, want 1 + 2·${N}² = ${per})`);
      if (cur.length === per) { recs.push(cur); cur = null; }
    }
    if (cur) throw new Error(`line ${curLine}: incomplete data for frequency ${cur[0]} (${cur.length} numbers, want 1 + 2·${N}² = ${per})`);
    if (!recs.length) throw new Error(`line ${lines.length}: end of file without network data`);
    const n = recs.length;
    const freq = new Float64Array(n);
    const s = [];
    for (let i = 0; i < N; i++) { s.push([]); for (let j = 0; j < N; j++) s[i].push({ re: new Float64Array(n), im: new Float64Array(n) }); }
    const D = Math.PI / 180;
    for (let k = 0; k < n; k++) {
      const r = recs[k];
      freq[k] = r[0] * unit;
      for (let p = 0; p < order.length; p++) {
        const a = r[1 + 2 * p], b = r[2 + 2 * p];
        const [i, j] = order[p];
        let re, im;
        if (fmt === 'ri') { re = a; im = b; }
        else { const m = fmt === 'db' ? Math.pow(10, a / 20) : a; re = m * Math.cos(b * D); im = m * Math.sin(b * D); }
        s[i][j].re[k] = re; s[i][j].im[k] = im;
      }
    }
    return { nports: N, z0, freq, s };
  }

  // A X = B for complex N×N A and B (row arrays of [re, im]); Gaussian elimination with partial pivoting,
  // O(N³). Returns null when A is singular to working precision (pivot below 1e-12 of A's largest entry).
  function solve(Ar, Ai, Br, Bi, N) {
    let amax = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) amax = Math.max(amax, Math.hypot(Ar[i][j], Ai[i][j]));
    if (!(amax > 0) || !Number.isFinite(amax)) return null;
    const tol = 1e-12 * amax;
    for (let c = 0; c < N; c++) {
      let p = c, pm = Math.hypot(Ar[c][c], Ai[c][c]);
      for (let r = c + 1; r < N; r++) { const m = Math.hypot(Ar[r][c], Ai[r][c]); if (m > pm) { p = r; pm = m; } }
      if (!(pm > tol)) return null;
      if (p !== c) for (const M of [Ar, Ai, Br, Bi]) [M[p], M[c]] = [M[c], M[p]];
      const dr = Ar[c][c], di = Ai[c][c], d2 = dr * dr + di * di;
      for (let r = c + 1; r < N; r++) {
        // f = A[r][c] / A[c][c]
        const fr = (Ar[r][c] * dr + Ai[r][c] * di) / d2, fi = (Ai[r][c] * dr - Ar[r][c] * di) / d2;
        if (fr === 0 && fi === 0) continue;
        for (let j = c; j < N; j++) { const xr = Ar[c][j], xi = Ai[c][j]; Ar[r][j] -= fr * xr - fi * xi; Ai[r][j] -= fr * xi + fi * xr; }
        for (let j = 0; j < N; j++) { const xr = Br[c][j], xi = Bi[c][j]; Br[r][j] -= fr * xr - fi * xi; Bi[r][j] -= fr * xi + fi * xr; }
      }
    }
    for (let c = N - 1; c >= 0; c--) {
      const dr = Ar[c][c], di = Ai[c][c], d2 = dr * dr + di * di;
      for (let j = 0; j < N; j++) {
        let sr = Br[c][j], si = Bi[c][j];
        for (let k = c + 1; k < N; k++) { sr -= Ar[c][k] * Br[k][j] - Ai[c][k] * Bi[k][j]; si -= Ar[c][k] * Bi[k][j] + Ai[c][k] * Br[k][j]; }
        Br[c][j] = (sr * dr + si * di) / d2; Bi[c][j] = (si * dr - sr * di) / d2;
      }
    }
    return [Br, Bi];
  }
  // per frequency: X = scale · (I + sa·S)⁻¹ (I + sb·S); (I±S) and (I∓S)⁻¹ commute, so the order does not matter
  function convert(net, sa, sb, scale) {
    const N = net.nports, n = net.freq.length, S = net.s;
    const out = [];
    for (let i = 0; i < N; i++) { out.push([]); for (let j = 0; j < N; j++) out[i].push({ re: new Float64Array(n), im: new Float64Array(n) }); }
    const mk = () => Array.from({ length: N }, () => new Float64Array(N));
    for (let k = 0; k < n; k++) {
      const Ar = mk(), Ai = mk(), Br = mk(), Bi = mk();
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const d = i === j ? 1 : 0, sr = S[i][j].re[k], si = S[i][j].im[k];
        Ar[i][j] = d + sa * sr; Ai[i][j] = sa * si; Br[i][j] = d + sb * sr; Bi[i][j] = sb * si;
      }
      const X = solve(Ar, Ai, Br, Bi, N);
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        out[i][j].re[k] = X ? scale * X[0][i][j] : NaN;
        out[i][j].im[k] = X ? scale * X[1][i][j] : NaN;
      }
    }
    return out;
  }
  // Z = z0·(I − S)⁻¹(I + S), Y = (1/z0)·(I + S)⁻¹(I − S)
  const toZ = (net) => convert(net, -1, 1, net.z0);
  const toY = (net) => convert(net, 1, -1, 1 / net.z0);

  function toPlot(net, { title = '' } = {}) {
    const N = net.nports, n = net.freq.length, f = net.freq;
    const vars = [{ name: 'frequency', type: 'frequency' }], re = [Float64Array.from(f)], im = [new Float64Array(n)];
    const add = (name, type, r, i = null) => {
      vars.push(i ? { name, type } : { name, type, real: true });     // real: the viewer evaluates it as a real vector
      re.push(r); im.push(i || new Float64Array(n));
    };
    const idx = (i, j) => (N <= 9 ? `${i + 1}${j + 1}` : `${i + 1}_${j + 1}`);
    const Z = toZ(net), Y = toY(net);
    for (const [p, type, M] of [['s', 'sparam', net.s], ['z', 'impedance', Z], ['y', 'admittance', Y]]) {
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) add(p + idx(i, j), type, Float64Array.from(M[i][j].re), Float64Array.from(M[i][j].im));
    }
    const fin = (v) => (Number.isFinite(v) ? v : NaN);
    // inductor quantities of an impedance zr + j·zi: L = zi/ω, Q = zi/zr, R = zr (NaN at f = 0 where ω enters)
    const ind = (zr, zi, suffix) => {
      const L = new Float64Array(n), Q = new Float64Array(n), R = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        const w = 2 * Math.PI * f[k];
        L[k] = w > 0 ? fin(zi[k] / w) : NaN;
        Q[k] = fin(zi[k] / zr[k]);
        R[k] = fin(zr[k]);
      }
      add('l' + suffix, 'inductance', L); add('q' + suffix, 'quality', Q); add('r' + suffix, 'resistance', R);
    };
    if (N === 1) {
      const zr = Z[0][0].re, zi = Z[0][0].im;
      ind(zr, zi, '');
      const C = new Float64Array(n);
      for (let k = 0; k < n; k++) { const w = 2 * Math.PI * f[k]; C[k] = w > 0 ? fin(-1 / (w * zi[k])) : NaN; }
      add('c', 'capacitance', C);
    } else if (N === 2) {
      // differential: zdiff = z11 − z12 − z21 + z22 (the impedance between the two ports' signal pins)
      const dr = new Float64Array(n), di = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        dr[k] = Z[0][0].re[k] - Z[0][1].re[k] - Z[1][0].re[k] + Z[1][1].re[k];
        di[k] = Z[0][0].im[k] - Z[0][1].im[k] - Z[1][0].im[k] + Z[1][1].im[k];
      }
      add('zdiff', 'impedance', dr, di);
      ind(dr, di, 'diff');
      // single-ended with port 2 grounded: 1/y11
      const er = new Float64Array(n), ei = new Float64Array(n);
      for (let k = 0; k < n; k++) { const a = Y[0][0].re[k], b = Y[0][0].im[k], d = a * a + b * b; er[k] = a / d; ei[k] = -b / d; }
      ind(er, ei, '11');
    }
    return { title, date: '', plotname: 'S-Parameter Analysis', complex: true, vars, n, re, im };
  }

  // Touchstone v1 text of a net in the parse() shape. format 'RI' | 'MA' | 'DB' (angles in degrees), unit 'Hz' | 'kHz' |
  // 'MHz' | 'GHz'; comment: text (any number of lines) written as '!' lines after a first '!' line. 2-port records in
  // the file order S11 S21 S12 S22 on one line; 1 port one line; 3+ ports row-major, each row on a new line, at most 4
  // pairs per line. digits: significant digits (12: parse() reads the values back within 1e-12 relative).
  function write(net, { format = 'RI', unit = 'Hz', comment = '', digits = 12 } = {}) {
    const fmt = String(format).toUpperCase();
    if (!['RI', 'MA', 'DB'].includes(fmt)) throw new Error(`format '${format}' is not one of RI, MA, DB`);
    const U = UNIT[String(unit).toLowerCase()];
    if (!U) throw new Error(`unit '${unit}' is not one of Hz, kHz, MHz, GHz`);
    const N = net.nports, n = net.freq.length;
    const x = (v) => {
      if (!Number.isFinite(v)) throw new Error(`a value is not finite (${v}): Touchstone has no NaN or infinity`);
      return v.toExponential(digits - 1);
    };
    const pair = (re, im) => {
      if (fmt === 'RI') return `${x(re)} ${x(im)}`;
      const m = Math.hypot(re, im), a = (Math.atan2(im, re) * 180) / Math.PI;
      return `${fmt === 'MA' ? x(m) : x(20 * Math.log10(m))} ${x(a)}`;
    };
    const uname = { hz: 'Hz', khz: 'kHz', mhz: 'MHz', ghz: 'GHz' }[String(unit).toLowerCase()];
    const out = ['! Touchstone v1, written by ICDesigner'];
    for (const c of String(comment || '').split(/\r?\n/)) if (c.trim()) out.push(`! ${c}`);
    out.push(`# ${uname} S ${fmt} R ${net.z0}`);
    const S = net.s;
    for (let k = 0; k < n; k++) {
      const fk = x(net.freq[k] / U);
      const p = (i, j) => pair(S[i][j].re[k], S[i][j].im[k]);
      if (N === 1) out.push(`${fk} ${p(0, 0)}`);
      else if (N === 2) out.push(`${fk} ${p(0, 0)} ${p(1, 0)} ${p(0, 1)} ${p(1, 1)}`);
      else {
        for (let i = 0; i < N; i++) {
          for (let j0 = 0; j0 < N; j0 += 4) {
            const ps = [];
            for (let j = j0; j < Math.min(N, j0 + 4); j++) ps.push(p(i, j));
            out.push(i === 0 && j0 === 0 ? `${fk} ${ps.join('  ')}` : `  ${ps.join('  ')}`);
          }
        }
      }
    }
    return out.join('\n') + '\n';
  }

  return { parse, toZ, toY, toPlot, write };
})();

if (typeof module !== 'undefined') module.exports = { Touchstone };
