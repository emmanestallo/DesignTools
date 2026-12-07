'use strict';
// Waveform expressions (calculator of the analysis and waveform windows).
//
//   signals    v(out)  v(a,b)  i(V0)  vdb(out)  vp(out)  or a vector name: time, frequency, out
//   arithmetic + - * / ^ on numbers and waveforms (complex for AC), numbers with SPICE suffixes (1n, 2.2k)
//   waveforms  db20 db10 mag abs ph (degrees, unwrapped) real imag deriv integ sqrt log10 ln exp clip(w, x1, x2)
//   per cycle  freq(w, edge="rise", level=mid) period(w, edge, level) duty(w, level=mid): one point per cycle between
//              consecutive crossings of level (default (max + min)/2), at the cycle's midpoint; 1/T, T, high time/T in %
//   X-Y        yvsy(y, x): y against x over y's sweep (X-Y waveform: abscissa = x, parameter p = the sweep)
//   measures   ymax ymin xmax xmin pp average rms value(w, x) cross(w, level, n=1, "rise"|"fall"|"either")
//              risetime(w, lo, hi) falltime(w, hi, lo) slewrate(w, lo, hi) frequency(w) overshoot(w)
//              bw(w, db=3) ugf(w) pm(w) gm(w) settling(w, tol%) final(w) initial(w)
//   frequency(w) is the average frequency (N − 1)/(t_N − t_1) over the N rising mid-level crossings, the number that
//   freq(w) returned in states of version 1 (migrateV1 rewrites those expressions).
// A waveform is { x, re, im|null, xname, name }.

const Expr = (() => {
  const SUF = { t: 1e12, g: 1e9, meg: 1e6, k: 1e3, mil: 25.4e-6, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18 };

  function tokenize(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      const num = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?(meg|mil|[tgkmunpfa])?(?![A-Za-z0-9_])/i.exec(s.slice(i));
      if (num) {
        let v = parseFloat(num[1] + (num[2] || ''));
        if (num[3]) v *= SUF[num[3].toLowerCase()];
        out.push({ t: 'num', v, s: num[0] }); i += num[0].length; continue;
      }
      // numbers followed by a unit word: 10ns -> 10n
      const num2 = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?(meg|[tgkmunpfa])?[A-Za-z]+/i.exec(s.slice(i));
      if (num2) {
        let v = parseFloat(num2[1] + (num2[2] || ''));
        if (num2[3]) v *= SUF[num2[3].toLowerCase()];
        out.push({ t: 'num', v, s: num2[0] }); i += num2[0].length; continue;
      }
      const id = /^[A-Za-z_][A-Za-z0-9_.#:$@\[\]]*/.exec(s.slice(i));
      if (id) { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
      if (c === '"' || c === "'") {
        const e = s.indexOf(c, i + 1);
        if (e < 0) throw new Error('unterminated string');
        out.push({ t: 'str', v: s.slice(i + 1, e) }); i = e + 1; continue;
      }
      if ('+-*/^(),'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
      throw new Error(`unexpected '${c}'`);
    }
    return out;
  }

  function parse(s) {
    const tk = tokenize(s);
    let p = 0;
    const peek = () => tk[p];
    const eat = (v) => { const t = tk[p]; if (!t || t.v !== v) throw new Error(`expected '${v}'`); p++; return t; };
    const prim = () => {
      const t = tk[p++];
      if (!t) throw new Error('unexpected end');
      if (t.t === 'num') return { k: 'num', v: t.v, src: t.s };     // src: the literal as written (display only)
      if (t.t === 'str') return { k: 'str', v: t.v };
      if (t.t === 'op' && t.v === '(') { const e = add(); eat(')'); return e; }
      if (t.t === 'op' && t.v === '-') return { k: 'neg', a: pow() };
      if (t.t === 'op' && t.v === '+') return pow();
      if (t.t === 'id') {
        if (peek() && peek().v === '(') {
          p++;
          const args = [];
          // signal functions keep raw node names: v(net), v(a,b), i(name)
          if (/^(v|i|vdb|vp|vm|vr|vi|vph|idb|ip|im)$/i.test(t.v)) {
            let cur = '';
            const names = [];
            while (p < tk.length && tk[p].v !== ')') {
              if (tk[p].v === ',') { names.push(cur); cur = ''; } else cur += tk[p].t === 'num' ? String(tk[p].v) : tk[p].v;
              p++;
            }
            names.push(cur);
            eat(')');
            return { k: 'sig', f: t.v.toLowerCase(), names: names.map((x) => x.trim()) };
          }
          if (peek().v !== ')') { args.push(add()); while (peek() && peek().v === ',') { p++; args.push(add()); } }
          eat(')');
          return { k: 'call', f: t.v.toLowerCase(), args };
        }
        return { k: 'id', v: t.v };
      }
      throw new Error(`unexpected '${t.v}'`);
    };
    const pow = () => { const a = prim(); if (peek() && peek().v === '^') { p++; return { k: 'bin', o: '^', a, b: unary() } } return a; };
    const unary = () => { if (peek() && peek().v === '-') { p++; return { k: 'neg', a: unary() }; } return pow(); };
    const mul = () => { let a = unary(); while (peek() && (peek().v === '*' || peek().v === '/')) { const o = tk[p++].v; a = { k: 'bin', o, a, b: unary() }; } return a; };
    const add = () => { let a = mul(); while (peek() && (peek().v === '+' || peek().v === '-')) { const o = tk[p++].v; a = { k: 'bin', o, a, b: mul() }; } return a; };
    const e = add();
    if (p < tk.length) throw new Error(`unexpected '${tk[p].v}'`);
    return e;
  }

  // ------------------------------------------------------------ waveform helpers
  const isW = (v) => v && typeof v === 'object' && v.x;
  // an X-Y waveform (yvsy) keeps its abscissa, unit and parameter sweep through unary and scalar operations
  const mk = (w, re, im = null, name = '') => (w.xy ? { x: w.x, re, im, xname: w.xname, name, xy: true, xunit: w.xunit, p: w.p, pname: w.pname }
    : { x: w.x, re, im, xname: w.xname, name });
  const mag = (w) => { if (!w.im) return w.re.map(Math.abs); const r = new Float64Array(w.re.length); for (let i = 0; i < r.length; i++) r[i] = Math.hypot(w.re[i], w.im[i]); return r; };
  const phaseDeg = (w) => {
    const n = w.re.length, r = new Float64Array(n);
    let off = 0, prev = 0;
    for (let i = 0; i < n; i++) {
      let a = (Math.atan2(w.im ? w.im[i] : 0, w.re[i]) * 180) / Math.PI;
      if (i) { const d = a + off - prev; if (d > 180) off -= 360; else if (d < -180) off += 360; }
      a += off; r[i] = a; prev = a;
    }
    return r;
  };
  function resample(w, x) {
    if (w.x === x) return w;
    const re = new Float64Array(x.length), im = w.im ? new Float64Array(x.length) : null;
    for (let i = 0; i < x.length; i++) { const r = interp(w, x[i]); re[i] = r[0]; if (im) im[i] = r[1]; }
    return { x, re, im, xname: w.xname };
  }
  function interp(w, xv, logx = false) {
    const x = w.x, n = x.length;
    if (!n) return [NaN, NaN];
    const inc = x[n - 1] >= x[0];
    let lo = 0, hi = n - 1;
    if (inc ? xv <= x[0] : xv >= x[0]) return [w.re[0], w.im ? w.im[0] : 0];
    if (inc ? xv >= x[n - 1] : xv <= x[n - 1]) return [w.re[n - 1], w.im ? w.im[n - 1] : 0];
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (inc ? x[m] <= xv : x[m] >= xv) lo = m; else hi = m; }
    const t = logx && x[lo] > 0 && xv > 0 ? Math.log(xv / x[lo]) / Math.log(x[hi] / x[lo]) : (xv - x[lo]) / (x[hi] - x[lo] || 1);
    return [w.re[lo] + t * (w.re[hi] - w.re[lo]), w.im ? w.im[lo] + t * (w.im[hi] - w.im[lo]) : 0];
  }
  // level crossings; logx interpolates in log(x) (AC sweeps are log spaced)
  function crossings(x, y, th, edge = 'either', logx = false) {
    const out = [];
    for (let i = 1; i < y.length; i++) {
      const a = y[i - 1] - th, b = y[i] - th;
      const rise = a < 0 && b >= 0, fall = a > 0 && b <= 0;
      if ((rise && edge !== 'fall') || (fall && edge !== 'rise')) {
        const t = a / (a - b);
        if (logx && x[i - 1] > 0 && x[i] > 0) out.push({ x: Math.exp(Math.log(x[i - 1]) + t * (Math.log(x[i]) - Math.log(x[i - 1]))), rise });
        else out.push({ x: x[i - 1] + t * (x[i] - x[i - 1]), rise });
      }
    }
    return out;
  }
  const logx = (w) => w.x.length > 2 && w.x[0] > 0 && /freq/i.test(w.xname || '');
  const nth = (arr, n) => (n < 0 ? arr[arr.length + n] : arr[(n || 1) - 1]);
  const realOf = (w) => (w.im ? mag(w) : w.re);
  // index of the largest (sgn 1) or smallest (sgn -1) sample that is not NaN, first on ties; -1 if none
  const argExt = (y, sgn) => { let k = -1; for (let i = 0; i < y.length; i++) if (!Number.isNaN(y[i]) && (k < 0 || sgn * (y[i] - y[k]) > 0)) k = i; return k; };
  const dB = (w) => mag(w).map((v) => 20 * Math.log10(Math.max(v, 1e-300)));
  // [min, max] by a loop (Math.max(...y) overflows the call stack on long arrays), with Math.min/Math.max semantics:
  // NaN if any sample is NaN, [Infinity, -Infinity] for an empty array
  const minMax = (y) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < y.length; i++) { const v = y[i]; if (Number.isNaN(v)) return [NaN, NaN]; if (v < lo) lo = v; if (v > hi) hi = v; }
    return [lo, hi];
  };
  const midLevel = (y) => { const [lo, hi] = minMax(y); return (hi + lo) / 2; };
  // the crossings of level (default: mid level) in the direction edge of a per-cycle function f; at least two
  function edges(w, edge, level, f) {
    if (edge !== 'rise' && edge !== 'fall') throw new Error(`${f}: edge must be "rise" or "fall"`);
    if (level != null && typeof level !== 'number') throw new Error(`${f}: level must be a number`);
    const y = realOf(w);
    const c = crossings(w.x, y, level == null ? midLevel(y) : level, edge);
    if (c.length < 2) throw new Error(`${f}: fewer than two ${edge === 'rise' ? 'rising' : 'falling'} crossings of the level`);
    return c;
  }
  // one point per cycle between consecutive crossings c[i], c[i+1]: x = the cycle's midpoint, y = val(T, i)
  function perCycle(w, c, val) {
    const n = c.length - 1, x = new Float64Array(n), re = new Float64Array(n);
    for (let i = 0; i < n; i++) { x[i] = 0.5 * (c[i].x + c[i + 1].x); re[i] = val(c[i + 1].x - c[i].x, i); }
    return { x, re, im: null, xname: w.xname, name: '' };
  }
  // duty cycle in % per cycle between consecutive rising crossings: the time to the falling crossing between them over
  // the period (NaN for a cycle without one, a level that is only touched)
  function duty(w, level) {
    if (level != null && typeof level !== 'number') throw new Error('duty: level must be a number');
    const y = realOf(w);
    const c = crossings(w.x, y, level == null ? midLevel(y) : level, 'either');
    const r = [];
    for (let k = 0; k < c.length; k++) if (c[k].rise) r.push(k);
    if (r.length < 2) throw new Error('duty: fewer than two rising crossings of the level');
    // every crossing between two consecutive rising ones falls: the first is the one right after the rising crossing
    return perCycle(w, r.map((k) => c[k]), (T, i) => (r[i] + 1 < r[i + 1] ? (100 * (c[r[i] + 1].x - c[r[i]].x)) / T : NaN));
  }

  function binop(o, a, b) {
    const f = { '+': (p, q) => p + q, '-': (p, q) => p - q, '*': (p, q) => p * q, '/': (p, q) => p / q, '^': (p, q) => Math.pow(p, q) }[o];
    if (!isW(a) && !isW(b)) return f(a, b);
    const ref = isW(a) ? a : b;
    // X-Y waveforms combine only with numbers or with X-Y waveforms on the very same abscissa samples
    const xy = (isW(a) && a.xy) || (isW(b) && b.xy);
    if (xy && isW(a) && isW(b) && !(a.xy && b.xy && a.x.length === b.x.length && a.x.every((v, i) => v === b.x[i]))) {
      throw new Error(`cannot combine a waveform on x = ${a.xname || '?'}${a.xy ? ' (X-Y)' : ''} with one on x = ${b.xname || '?'}${b.xy ? ' (X-Y)' : ''}`);
    }
    if (isW(a) && isW(b) && !xy) b = resample(b, a.x);
    const n = ref.x.length;
    const ar = isW(a) ? a.re : null, ai = isW(a) ? a.im : null, br = isW(b) ? b.re : null, bi = isW(b) ? b.im : null;
    const cplx = !!(ai || bi) && o !== '^';
    const re = new Float64Array(n), im = cplx ? new Float64Array(n) : null;
    for (let i = 0; i < n; i++) {
      const xr = ar ? ar[i] : a, xi = ai ? ai[i] : 0, yr = br ? br[i] : b, yi = bi ? bi[i] : 0;
      if (!cplx) { re[i] = f(xr, yr); continue; }
      if (o === '+') { re[i] = xr + yr; im[i] = xi + yi; }
      else if (o === '-') { re[i] = xr - yr; im[i] = xi - yi; }
      else if (o === '*') { re[i] = xr * yr - xi * yi; im[i] = xr * yi + xi * yr; }
      else { const d = yr * yr + yi * yi; re[i] = (xr * yr + xi * yi) / d; im[i] = (xi * yr - xr * yi) / d; }
    }
    if (xy) return { x: ref.x, re, im, xname: ref.xname, name: '', xy: true, xunit: ref.xunit, p: ref.p, pname: ref.pname };
    return { x: ref.x, re, im, xname: ref.xname };
  }

  // expression text of a parsed node (display names of yvsy operands): numbers as written (20n, 1.8, 1e-9),
  // brackets only where precedence or left-to-right evaluation needs them, so the text parses back to the same tree
  const PREC = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 3 };
  function unparse(a) {
    const sub = (c, op, right) => {
      if (c.k === 'neg' && op === '^' && !right) return `(${unparse(c)})`;
      if (c.k !== 'bin') return unparse(c);
      const lower = PREC[c.o] < PREC[op], same = PREC[c.o] === PREC[op];
      return lower || (same && (right ? op !== '^' : op === '^')) ? `(${unparse(c)})` : unparse(c);
    };
    switch (a.k) {
      case 'num': return a.src != null ? a.src : String(a.v);
      case 'str': return JSON.stringify(a.v);
      case 'id': return a.v;
      case 'neg': return '-' + (a.a.k === 'bin' || a.a.k === 'neg' ? `(${unparse(a.a)})` : unparse(a.a));
      case 'bin': return `${sub(a.a, a.o, false)}${a.o === '^' ? '^' : ` ${a.o} `}${sub(a.b, a.o, true)}`;
      case 'sig': return `${a.f}(${a.names.join(', ')})`;
      case 'call': return `${a.f}(${a.args.map(unparse).join(', ')})`;
      default: return '';
    }
  }
  // unit of a signal expression, as the waveform viewer labels traces: v() V, i() A, vdb/db20 dB, vp/ph degrees;
  // seen through what keeps the unit of its first argument: clip real imag mag abs, unary minus, * or / by a number
  function unitOf(a) {
    if (!a) return '';
    const isNum = (c) => c.k === 'num' || (c.k === 'neg' && isNum(c.a));
    switch (a.k) {
      case 'sig':
        if (/db$/.test(a.f)) return 'dB';
        if (a.f === 'vp' || a.f === 'vph' || a.f === 'ip') return '°';
        return a.f[0] === 'i' ? 'A' : 'V';
      case 'neg': return unitOf(a.a);
      case 'bin':
        if (a.o === '*' && isNum(a.a)) return unitOf(a.b);
        if ((a.o === '*' || a.o === '/') && isNum(a.b)) return unitOf(a.a);
        return '';
      case 'call':
        if (['clip', 'real', 'imag', 'mag', 'abs'].includes(a.f)) return unitOf(a.args[0]);
        if (['db20', 'db10', 'db'].includes(a.f)) return 'dB';
        if (['ph', 'phase'].includes(a.f)) return '°';
        if (a.f === 'freq') return 'Hz';
        if (a.f === 'period') return 's';
        if (a.f === 'duty') return '%';
        return '';
      default: return '';
    }
  }
  function nameUnit(text) {
    try { return unitOf(parse(String(text || ''))); } catch { return ''; }
  }
  // y against x over y's sweep (yvsy). Complex operands enter as their magnitude (realOf): a Nyquist
  // plot is yvsy(imag(w), real(w)). x on another grid is resampled onto y's sweep where the two overlap.
  function yvsy(y, x, yname = '', xname = '') {
    if (!isW(y) || !isW(x)) throw new Error('yvsy(y, x): both arguments must be waveforms');
    if (y.xy || x.xy) throw new Error('yvsy: not defined for an X-Y waveform (apply it before yvsy)');
    let p = y.x, yv = realOf(y), xw = x;
    if (x.x !== y.x) {
      const n = x.x.length, lo = Math.min(x.x[0], x.x[n - 1]), hi = Math.max(x.x[0], x.x[n - 1]);
      const idx = [];
      for (let i = 0; i < p.length; i++) if (p[i] >= lo && p[i] <= hi) idx.push(i);
      if (!idx.length) throw new Error(`yvsy: the sweeps of y (${y.xname} ${p[0]} … ${p[p.length - 1]}) and x (${x.xname} ${x.x[0]} … ${x.x[n - 1]}) do not overlap`);
      p = Float64Array.from(idx, (i) => y.x[i]);
      yv = Float64Array.from(idx, (i) => yv[i]);
      xw = resample(x, p);
    }
    return { x: Float64Array.from(realOf(xw)), re: Float64Array.from(yv), im: null, xname, xunit: nameUnit(xname), xy: true, p, pname: y.xname, name: `yvsy(${yname}, ${xname})` };
  }

  const FN = {
    db20: (w) => mk(w, dB(w)), db: (w) => mk(w, dB(w)), db10: (w) => mk(w, mag(w).map((v) => 10 * Math.log10(Math.max(v, 1e-300)))),
    mag: (w) => mk(w, mag(w)), abs: (w) => (isW(w) ? mk(w, mag(w)) : Math.abs(w)), ph: (w) => mk(w, phaseDeg(w)), phase: (w) => mk(w, phaseDeg(w)),
    real: (w) => mk(w, w.re), imag: (w) => mk(w, w.im || new Float64Array(w.re.length)),
    sqrt: (w) => (isW(w) ? mk(w, realOf(w).map(Math.sqrt)) : Math.sqrt(w)), log10: (w) => (isW(w) ? mk(w, realOf(w).map(Math.log10)) : Math.log10(w)),
    ln: (w) => (isW(w) ? mk(w, realOf(w).map(Math.log)) : Math.log(w)), exp: (w) => (isW(w) ? mk(w, w.re.map(Math.exp)) : Math.exp(w)),
    deriv: (w) => { const y = realOf(w), x = w.x, r = new Float64Array(y.length); for (let i = 0; i < y.length; i++) { const a = Math.max(0, i - 1), b = Math.min(y.length - 1, i + 1); r[i] = (y[b] - y[a]) / (x[b] - x[a] || 1); } return mk(w, r); },
    integ: (w) => { const y = realOf(w), x = w.x, r = new Float64Array(y.length); for (let i = 1; i < y.length; i++) r[i] = r[i - 1] + 0.5 * (y[i] + y[i - 1]) * (x[i] - x[i - 1]); return mk(w, r); },
    clip: (w, x1, x2) => { const idx = []; for (let i = 0; i < w.x.length; i++) if (w.x[i] >= x1 && w.x[i] <= x2) idx.push(i); const X = Float64Array.from(idx.map((i) => w.x[i])); return { x: X, re: Float64Array.from(idx.map((i) => w.re[i])), im: w.im ? Float64Array.from(idx.map((i) => w.im[i])) : null, xname: w.xname }; },
    // NaN samples (undefined points, e.g. an inductance at f = 0) are skipped
    ymax: (w) => { const y = realOf(w), k = argExt(y, 1); return k < 0 ? NaN : y[k]; }, ymin: (w) => { const y = realOf(w), k = argExt(y, -1); return k < 0 ? NaN : y[k]; },
    xmax: (w) => { const k = argExt(realOf(w), 1); return k < 0 ? NaN : w.x[k]; },
    xmin: (w) => { const k = argExt(realOf(w), -1); return k < 0 ? NaN : w.x[k]; },
    pp: (w) => FN.ymax(w) - FN.ymin(w),
    // a one-point waveform: its value (average) and its magnitude (rms)
    average: (w) => { const y = realOf(w), x = w.x; if (y.length === 1) return y[0]; let s = 0, L = 0; for (let i = 1; i < y.length; i++) { const d = x[i] - x[i - 1], v = 0.5 * (y[i] + y[i - 1]) * d; if (!Number.isNaN(v)) { s += v; L += d; } } return s / L; },
    rms: (w) => { const y = realOf(w), x = w.x; if (y.length === 1) return Math.abs(y[0]); let s = 0, L = 0; for (let i = 1; i < y.length; i++) { const d = x[i] - x[i - 1], v = 0.5 * (y[i] * y[i] + y[i - 1] * y[i - 1]) * d; if (!Number.isNaN(v)) { s += v; L += d; } } return Math.sqrt(s / L); },
    value: (w, xv) => { const [a, b] = interp(w, xv); return w.im ? Math.hypot(a, b) : a; },
    initial: (w) => realOf(w)[0], final: (w) => { const y = realOf(w); return y[y.length - 1]; },
    cross: (w, th, n = 1, edge = 'either') => { const c = nth(crossings(w.x, realOf(w), th, edge), n); return c ? c.x : NaN; },
    risetime: (w, lo, hi) => { const y = realOf(w); const a = crossings(w.x, y, lo, 'rise')[0]; if (!a) return NaN; const b = crossings(w.x, y, hi, 'rise').find((c) => c.x >= a.x); return b ? b.x - a.x : NaN; },
    falltime: (w, hi, lo) => { const y = realOf(w); const a = crossings(w.x, y, hi, 'fall')[0]; if (!a) return NaN; const b = crossings(w.x, y, lo, 'fall').find((c) => c.x >= a.x); return b ? b.x - a.x : NaN; },
    slewrate: (w, lo, hi) => { const t = FN.risetime(w, lo, hi); return (hi - lo) / t; },
    // average frequency over the rising mid-level crossings (the scalar freq of states of version 1)
    frequency: (w) => { const y = realOf(w); const c = crossings(w.x, y, midLevel(y), 'rise'); return c.length > 1 ? (c.length - 1) / (c[c.length - 1].x - c[0].x) : NaN; },
    // per cycle, against time: frequency 1/T, period T, duty cycle (%)
    freq: (w, edge = 'rise', level = null) => perCycle(w, edges(w, edge, level, 'freq'), (T) => 1 / T),
    period: (w, edge = 'rise', level = null) => perCycle(w, edges(w, edge, level, 'period'), (T) => T),
    duty,
    overshoot: (w) => { const y = realOf(w); const fin = y[y.length - 1], ini = y[0]; const [lo, hi] = minMax(y); const peak = fin >= ini ? hi : lo; return (100 * (peak - fin)) / (fin - ini || 1); },
    settling: (w, tol = 1) => { const y = realOf(w); const fin = y[y.length - 1], ini = y[0]; const band = Math.abs(fin - ini) * tol / 100; for (let i = y.length - 1; i >= 0; i--) if (Math.abs(y[i] - fin) > band) return w.x[Math.min(i + 1, y.length - 1)] - w.x[0]; return 0; },
    bw: (w, db = 3) => { const d = dB(w); const c = crossings(w.x, d, d[0] - db, 'fall', logx(w))[0]; return c ? c.x : NaN; },
    ugf: (w) => { const c = crossings(w.x, dB(w), 0, 'fall', logx(w))[0]; return c ? c.x : NaN; },
    // phase margin with the low-frequency phase taken as 0° (an inverting gain starts at ±180°)
    pm: (w) => { const f = FN.ugf(w); if (!Number.isFinite(f)) return NaN; const ph = phaseDeg(w); const off = Math.abs(ph[0]) > 90 ? Math.round(ph[0] / 180) * 180 : 0; const [p] = interp({ x: w.x, re: ph }, f, logx(w)); return 180 + (p - off); },
    gm: (w) => { const ph = phaseDeg(w); const off = Math.abs(ph[0]) > 90 ? Math.round(ph[0] / 180) * 180 : 0; const c = crossings(w.x, ph.map((p) => p - off), -180, 'fall', logx(w))[0]; if (!c) return NaN; const [m] = interp({ x: w.x, re: dB(w) }, c.x, logx(w)); return -m; },
    min: (a, b) => Math.min(a, b), max: (a, b) => Math.max(a, b),
    yvsy,
  };
  // measures that need a monotonic abscissa refuse X-Y waveforms instead of returning a wrong number
  for (const f of ['deriv', 'integ', 'clip', 'average', 'rms', 'value', 'cross', 'risetime', 'falltime', 'slewrate', 'freq', 'period', 'duty', 'frequency', 'settling', 'bw', 'ugf', 'pm', 'gm']) {
    const g = FN[f];
    FN[f] = (w, ...a) => { if (isW(w) && w.xy) throw new Error(`${f}: not defined for an X-Y waveform (apply it before yvsy)`); return g(w, ...a); };
  }
  FN.avg = FN.average;

  // ctx: { vector(name) -> wave | null, vars: { name: number } }
  function evaluate(ast, ctx) {
    switch (ast.k) {
      case 'num': return ast.v;
      case 'str': return ast.v;
      case 'neg': { const a = evaluate(ast.a, ctx); return isW(a) ? binop('*', a, -1) : -a; }
      case 'bin': return binop(ast.o, evaluate(ast.a, ctx), evaluate(ast.b, ctx));
      case 'id': {
        if (ctx.vars && ctx.vars[ast.v] != null) return ctx.vars[ast.v];
        const w = ctx.vector(ast.v.toLowerCase());
        if (w) return w;
        throw new Error(`unknown name ${ast.v}`);
      }
      case 'sig': {
        const f = ast.f;
        const cur = f[0] === 'i';
        const get = (n) => {
          const nm = n.toLowerCase();
          const w = cur ? (ctx.vector(`i(${nm})`) || ctx.vector(`${nm}#branch`)) : (nm === '0' || nm === 'gnd' ? 0 : ctx.vector(`v(${nm})`) || ctx.vector(nm));
          if (w == null) throw new Error(`${cur ? 'current' : 'node'} ${n} not in the results`);
          return w;
        };
        let w = get(ast.names[0]);
        if (ast.names[1]) w = binop('-', w, get(ast.names[1]));
        if (!isW(w)) throw new Error('not a waveform');
        if (/db$/.test(f)) return FN.db20(w);
        if (f === 'vp' || f === 'vph' || f === 'ip') return FN.ph(w);
        if (f === 'vm' || f === 'im') return FN.mag(w);
        if (f === 'vr') return FN.real(w);
        if (f === 'vi') return FN.imag(w);
        return { ...w, name: `${f}(${ast.names.join(',')})` };
      }
      case 'call': {
        const fn = FN[ast.f];
        if (!fn) throw new Error(`unknown function ${ast.f}`);
        if (ast.f === 'yvsy') {
          if (ast.args.length !== 2) throw new Error('yvsy(y, x) takes two arguments');
          return fn(evaluate(ast.args[0], ctx), evaluate(ast.args[1], ctx), unparse(ast.args[0]), unparse(ast.args[1]));
        }
        return fn(...ast.args.map((a) => evaluate(a, ctx)));
      }
      default: throw new Error('bad expression');
    }
  }

  const cache = new Map();
  function run(text, ctx) {
    let ast = cache.get(text);
    if (!ast) { ast = parse(text); cache.set(text, ast); }
    return evaluate(ast, ctx);
  }
  // vector lookup over a parsed raw plot
  function plotContext(plot, vars = {}) {
    const idx = new Map(plot.vars.map((v, i) => [v.name, i]));
    const x = plot.re[0];
    return {
      vars,
      vector: (name) => {
        const i = idx.get(name);
        if (i == null) return null;
        // vars marked real (quantities derived from a complex plot, e.g. inductance) evaluate as real vectors
        return { x, re: plot.re[i], im: plot.im && !plot.vars[i].real ? plot.im[i] : null, xname: plot.vars[0].name, name };
      },
    };
  }
  // names used by an expression's signals (for picking the analysis)
  function signals(text) {
    const out = [];
    const walk = (a) => { if (!a) return; if (a.k === 'sig') out.push(a); else { walk(a.a); walk(a.b); (a.args || []).forEach(walk); } };
    try { walk(parse(text)); } catch { /* ignore */ }
    return out;
  }

  // bare vector names of an expression (nf, s_2_1, frequency): identifiers that are not functions or signals
  function names(text) {
    const out = [];
    const walk = (a) => { if (!a) return; if (a.k === 'id') { if (!out.includes(a.v)) out.push(a.v); } else { walk(a.a); walk(a.b); (a.args || []).forEach(walk); } };
    try { walk(parse(text)); } catch { /* ignore */ }
    return out;
  }

  // expression of a state of version 1 in today's terms: freq(w) and period(w) were numbers (the average frequency and
  // its inverse) and are rewritten to frequency(w) and 1/frequency(w), bracketed where precedence needs it. A text
  // without these calls, or one that does not parse, is returned unchanged, character for character; calls with more
  // than one argument did not exist then and are left as they are. Applying it twice gives the same text as once.
  function migrateV1(text) {
    let ast;
    try { ast = parse(String(text)); } catch { return text; }
    let hit = false;
    const walk = (a) => {
      switch (a.k) {
        case 'neg': return { ...a, a: walk(a.a) };
        case 'bin': return { ...a, a: walk(a.a), b: walk(a.b) };
        case 'call': {
          const args = a.args.map(walk);
          if ((a.f === 'freq' || a.f === 'period') && args.length === 1) {
            hit = true;
            const f = { k: 'call', f: 'frequency', args };
            return a.f === 'freq' ? f : { k: 'bin', o: '/', a: { k: 'num', v: 1, src: '1' }, b: f };
          }
          return { ...a, args };
        }
        default: return a;
      }
    };
    const out = walk(ast);
    return hit ? unparse(out) : text;
  }

  return { parse, run, evaluate, plotContext, signals, names, isW, interp, crossings, FN, mag, phaseDeg, unparse, nameUnit, migrateV1 };
})();

if (typeof module !== 'undefined') module.exports = { Expr };
