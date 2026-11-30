'use strict';
/* global parseSI, Touchstone */
// EM simulation of layouts (openEMS through the PDK's gds2openEMS workflow, runner flow/em/icd_openems.py): stackup
// files, the setup and port model, validation, the runner's job, solver progress lines and the inductor figures of a
// result. No DOM and no Host: runs in the pages and in node (tests/em_test.js; there EM.use({ parseSI, Touchstone })).
//
// Units: port boxes in nm (layout database units); lengths typed by the user in µm (cell, margin, merge, subgndMargin);
// frequencies in Hz, typed with SI suffixes (SPICE style: 30G, 500meg; M is milli). The job carries Hz and µm, boxes nm.
//
// setup: { stackup, fstart, fstop, points, cell, cpw, margin, energy, boundary: 'pec'|'mur'|'pml', merge, threads,
//          subgndMargin, tlimit (min per excitation, 0: none), gapCheck: 'refuse'|'warn' }, all strings as typed; a
//          missing tlimit or gapCheck (a setup saved before they existed) means none and refuse
// port:  { id, n (1..N), name, type: 'inplane'|'via', b: [x1,y1,x2,y2] nm, layer (in-plane), from, to (via),
//          dir: 'x'|'-x'|'y'|'-y'|'z'|'-z', z0: '50' }
//   in-plane: a lumped port across the gap between two shapes of one layer, along dir; via: a vertical port between
//   two layers over the box (from/to: stackup layer names; GND = the bottom of the simulation box)

const EM = (() => {
  const deps = {};
  const use = (d) => Object.assign(deps, d);
  const si = (s) => (deps.parseSI || (typeof parseSI === 'function' ? parseSI : null))(s);
  const TS = () => deps.Touchstone || (typeof Touchstone !== 'undefined' ? Touchstone : null);

  const MAX_PORTS = 40;
  const PORT_LAYER0 = 200;          // port n is drawn on GDS layer 200 + n, datatype 0 (as in the PDK examples)
  const BOUNDARY = { pec: 'PEC', mur: 'MUR', pml: 'PML_8' };

  // ------------------------------------------------------------ stackup XML
  // { layers: [{ name, type, gds }] in file order, byName }; <DerivedLayer> and <Operand> elements are not layers
  function parseStackup(xml) {
    const text = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
    const layers = [], byName = {};
    const re = /<Layer\s([^>]*?)\/?>/g;
    let m;
    while ((m = re.exec(text))) {
      const attrs = {};
      const are = /([A-Za-z_][\w.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let a;
      while ((a = are.exec(m[1]))) attrs[a[1]] = a[3] != null ? a[3] : a[4];
      if (!attrs.Name) continue;
      // Layer="=expr" (a variable expression) is left unresolved: gds null
      const g = /^\s*\d+\s*$/.test(attrs.Layer || '') ? parseInt(attrs.Layer, 10) : null;
      const l = { name: attrs.Name, type: String(attrs.Type || '').toLowerCase(), gds: g };
      layers.push(l);
      if (!byName[l.name]) byName[l.name] = l;
    }
    return { layers, byName };
  }

  // ------------------------------------------------------------ setup
  const defaults = () => ({ stackup: 'SG13G2_FDTD_300um.xml', fstart: '0', fstop: '30G', points: '401', cell: '1', cpw: '20', margin: '200',
    energy: '-50', boundary: 'pec', merge: '1', threads: '0', subgndMargin: '2', tlimit: '0', gapCheck: 'refuse' });
  const GAP_CHECK = ['refuse', 'warn'];
  const blank = (v) => v == null || String(v).trim() === '';
  // the time limit per excitation in minutes (0: none); NaN when not a number
  const tlimitOf = (s) => (blank(s.tlimit) ? 0 : num(s.tlimit));
  // plain decimal number (lengths in µm, counts, dB): no SI suffix, so "2u" is not silently 2e-6 µm
  const num = (s) => (/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(String(s == null ? '' : s)) ? parseFloat(s) : NaN);
  const hz = (s) => (s == null || String(s).trim() === '' ? NaN : si(String(s).trim()));
  const normBox = (b) => [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
  const portTag = (p) => `port ${p.n}${p.name ? ` (${p.name})` : ''}`;

  // ------------------------------------------------------------ ports from pins
  // pins: { name, metal, b: [x1,y1,x2,y2] nm }
  function portBetweenPins(pinA, pinB) {
    if (!pinA || !pinB || !pinA.b || !pinB.b) return { error: 'two pins are needed' };
    if (pinA.metal !== pinB.metal) return { error: `pins ${pinA.name} and ${pinB.name} are on different layers (${pinA.metal}, ${pinB.metal}): an in-plane port joins two pins on one layer` };
    const A = normBox(pinA.b), B = normBox(pinB.b);
    const name = `${pinA.name}-${pinB.name}`;
    const gapX = A[2] <= B[0] || B[2] <= A[0], gapY = A[3] <= B[1] || B[3] <= A[1];
    if (!gapX && !gapY) return { error: `pins ${pinA.name} and ${pinB.name} overlap: an in-plane port needs a gap between them` };
    if (gapX && gapY) return { error: `pins ${pinA.name} and ${pinB.name} are diagonal to each other: no common x or y extent for a port` };
    if (gapX) {
      const y1 = Math.max(A[1], B[1]), y2 = Math.min(A[3], B[3]);
      if (!(y2 > y1)) return { error: `pins ${pinA.name} and ${pinB.name} have no common y extent` };
      const left = A[2] <= B[0];
      const x1 = left ? A[2] : B[2], x2 = left ? B[0] : A[0];
      if (!(x2 > x1)) return { error: `pins ${pinA.name} and ${pinB.name} touch: an in-plane port needs a gap between them` };
      return { name, type: 'inplane', b: [x1, y1, x2, y2], layer: pinA.metal, dir: left ? 'x' : '-x', z0: '50' };
    }
    const x1 = Math.max(A[0], B[0]), x2 = Math.min(A[2], B[2]);
    if (!(x2 > x1)) return { error: `pins ${pinA.name} and ${pinB.name} have no common x extent` };
    const below = A[3] <= B[1];
    const y1 = below ? A[3] : B[3], y2 = below ? B[1] : A[1];
    if (!(y2 > y1)) return { error: `pins ${pinA.name} and ${pinB.name} touch: an in-plane port needs a gap between them` };
    return { name, type: 'inplane', b: [x1, y1, x2, y2], layer: pinA.metal, dir: below ? 'y' : '-y', z0: '50' };
  }

  // a via port under a pin: from a lower reference layer (e.g. SUBGND) up to the pin's metal
  function portAtPin(pin, fromLayer) {
    if (!pin || !pin.b) return { error: 'a pin is needed' };
    if (!fromLayer) return { error: 'a reference layer (from) is needed for a via port' };
    if (fromLayer === pin.metal) return { error: `the reference layer of a via port must differ from the pin's layer ${pin.metal}` };
    return { name: pin.name, type: 'via', b: normBox(pin.b), from: fromLayer, to: pin.metal, dir: 'z', z0: '50' };
  }

  // ------------------------------------------------------------ validation
  function validate(setup, ports, stackup) {
    const err = [];
    const s = setup || {};
    if (!stackup || !stackup.byName) err.push(`no stackup${s.stackup ? ` (${s.stackup} not found)` : ''}`);
    const layerOk = (n) => !!(stackup && stackup.byName && stackup.byName[n]);
    // numbers
    const fstart = hz(s.fstart), fstop = hz(s.fstop);
    if (!Number.isFinite(fstart)) err.push(`fstart: '${s.fstart}' is not a frequency`);
    if (!Number.isFinite(fstop)) err.push(`fstop: '${s.fstop}' is not a frequency`);
    if (Number.isFinite(fstart) && fstart < 0) err.push('fstart must not be negative');
    if (Number.isFinite(fstart) && Number.isFinite(fstop) && !(fstop > fstart)) err.push(`fstop (${s.fstop}) must be above fstart (${s.fstart})`);
    // SPICE suffixes: M is milli, a typed "10M" or "10MHz" means 10 mHz
    if (Number.isFinite(fstop) && fstop > 0 && fstop < 1e6) err.push(`fstop = ${fstop} Hz is below 1 MHz (M is milli: write 10meg or 10e6 for 10 MHz)`);
    const fields = [['points', 'frequency points', true], ['cell', 'cell size (µm)'], ['cpw', 'cells per wavelength'], ['margin', 'margin (µm)'],
      ['energy', 'end criterion (dB)'], ['merge', 'via merge distance (µm)'], ['threads', 'threads', true], ['subgndMargin', 'SUBGND margin (µm)']];
    const v = {};
    for (const [k, label, int] of fields) {
      v[k] = num(s[k]);
      if (!Number.isFinite(v[k])) err.push(`${label}: '${s[k] == null ? '' : s[k]}' is not a number`);
      else if (int && !Number.isInteger(v[k])) err.push(`${label}: '${s[k]}' is not a whole number`);
    }
    if (Number.isFinite(v.points) && v.points < 2) err.push('at least 2 frequency points are needed');
    if (Number.isFinite(v.cell) && v.cell <= 0) err.push('the cell size must be above 0 µm');
    if (Number.isFinite(v.cpw) && v.cpw < 10) err.push('cells per wavelength must be 10 or more');
    if (Number.isFinite(v.energy) && v.energy >= 0) err.push('the end criterion must be below 0 dB (e.g. -50)');
    if (Number.isFinite(v.margin) && v.margin < 0) err.push('the margin must not be negative');
    if (Number.isFinite(v.merge) && v.merge < 0) err.push('the via merge distance must not be negative (0: no merging)');
    if (Number.isFinite(v.threads) && v.threads < 0) err.push('threads must not be negative (0: automatic)');
    if (Number.isFinite(v.subgndMargin) && v.subgndMargin < 0) err.push('the SUBGND margin must not be negative');
    if (!BOUNDARY[s.boundary]) err.push(`boundary '${s.boundary}' is not one of pec, mur, pml`);
    const tl = tlimitOf(s);
    if (!Number.isFinite(tl)) err.push(`time limit (min): '${s.tlimit}' is not a number`);
    else if (tl < 0) err.push('the time limit must not be negative (0: none)');
    if (!blank(s.gapCheck) && !GAP_CHECK.includes(s.gapCheck)) err.push(`gap check '${s.gapCheck}' is not one of refuse, warn`);
    // ports
    const P = ports || [];
    if (!P.length) err.push('no ports: an EM model needs at least one port');
    if (P.length > MAX_PORTS) err.push(`${P.length} ports: at most ${MAX_PORTS}`);
    const ns = P.map((p) => p.n);
    const seen = new Set(), dup = new Set();
    for (const n of ns) { if (seen.has(n)) dup.add(n); seen.add(n); }
    if (dup.size) err.push(`port numbers used twice: ${[...dup].sort((a, b) => a - b).join(', ')}`);
    const bad = ns.filter((n) => !Number.isInteger(n) || n < 1 || n > P.length);
    if (bad.length) err.push(`port numbers must be 1..${P.length} without gaps (got ${[...ns].sort((a, b) => a - b).join(', ')})`);
    const gdsUsed = new Set(((stackup && stackup.layers) || []).map((l) => l.gds));
    const z0s = new Set();
    for (const p of P) {
      const t = portTag(p);
      const b = p.b;
      if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) err.push(`${t}: no box`);
      else if (!(Math.abs(b[2] - b[0]) > 0 && Math.abs(b[3] - b[1]) > 0)) err.push(`${t}: the box has no area`);
      const z0 = num(p.z0);
      if (!(z0 > 0)) err.push(`${t}: z0 '${p.z0}' must be a positive number (Ω)`); else z0s.add(z0);
      const axis = String(p.dir || '').replace(/^[-+]/, '');
      if (!['x', 'y', 'z'].includes(axis) || !/^[-+]?[xyz]$/.test(String(p.dir))) err.push(`${t}: direction '${p.dir}' is not one of x, -x, y, -y, z, -z`);
      if (p.type === 'inplane') {
        if (!p.layer) err.push(`${t}: no layer`); else if (stackup && !layerOk(p.layer)) err.push(`${t}: layer ${p.layer} is not in the stackup ${s.stackup || ''}`.trim());
        if (axis === 'z') err.push(`${t}: an in-plane port runs along x or y, not z`);
      } else if (p.type === 'via') {
        for (const k of ['from', 'to']) {
          if (!p[k]) err.push(`${t}: no ${k} layer`);
          else if (stackup && p[k] !== 'GND' && !layerOk(p[k])) err.push(`${t}: ${k} layer ${p[k]} is not in the stackup ${s.stackup || ''}`.trim());
        }
        if (p.from && p.from === p.to) err.push(`${t}: from and to are the same layer (${p.from})`);
        if (axis === 'x' || axis === 'y') err.push(`${t}: a via port runs along z, not ${axis}`);
      } else err.push(`${t}: type '${p.type}' is not inplane or via`);
      if (Number.isInteger(p.n) && gdsUsed.has(PORT_LAYER0 + p.n)) {
        const l = stackup.layers.find((x) => x.gds === PORT_LAYER0 + p.n);
        err.push(`${t}: its port layer GDS ${PORT_LAYER0 + p.n} is the stackup's layer ${l.name}: use fewer ports or another stackup`);
      }
    }
    if (z0s.size > 1) err.push(`all ports must have the same z0 (got ${[...z0s].sort((a, b) => a - b).join(', ')} Ω)`);
    return err;
  }

  // ------------------------------------------------------------ the runner's job
  // paths: { mode, workflow, stackup (file), gds, top, work, stamp, timestep }
  function job(setup, ports, stackup, paths = {}) {
    const s = setup;
    const P = [...ports].sort((a, b) => a.n - b.n);
    const out = [];
    for (const p of P) {
      const b = normBox(p.b).map(Math.round);
      const q = { n: p.n, name: p.name || '', gds: PORT_LAYER0 + p.n, type: p.type };
      if (p.type === 'inplane') q.layer = p.layer; else { q.from = p.from; q.to = p.to; }
      q.dir = p.dir; q.z0 = num(p.z0); q.b = b;
      out.push(q);
    }
    // the common ground reference the PDK's 2-port inductor example draws by hand: a SUBGND patch under all via
    // ports that end on SUBGND, grown by subgndMargin
    const extra = [];
    const sub = stackup && stackup.byName && stackup.byName.SUBGND;
    const onSub = out.filter((p) => p.type === 'via' && (p.from === 'SUBGND' || p.to === 'SUBGND'));
    if (sub && sub.gds != null && onSub.length) {
      const g = Math.round(num(s.subgndMargin) * 1000);       // µm -> nm
      const bb = onSub.reduce((a, p) => [Math.min(a[0], p.b[0]), Math.min(a[1], p.b[1]), Math.max(a[2], p.b[2]), Math.max(a[3], p.b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
      extra.push({ layer: 'SUBGND', gds: sub.gds, b: [bb[0] - g, bb[1] - g, bb[2] + g, bb[3] + g] });
    }
    const B = BOUNDARY[s.boundary] || 'PEC';
    return {
      cmd: 'openems', mode: paths.mode || 'mesh',
      workflow: paths.workflow || '', stackup: paths.stackup || '', gds: paths.gds || '', top: paths.top || '', work: paths.work || '',
      fstart: hz(s.fstart), fstop: hz(s.fstop), numfreq: num(s.points),       // Hz
      refined_cellsize: num(s.cell), cells_per_wavelength: num(s.cpw), margin: num(s.margin), merge_polygon_size: num(s.merge),   // µm
      energy_limit: num(s.energy), boundaries: [B, B, B, B, B, B], numThreads: num(s.threads),
      time_limit: tlimitOf(s) * 60, gap_check: s.gapCheck === 'warn' ? 'warn' : 'refuse',     // s per excitation (0: none)
      timestep: paths.timestep !== false,
      ports: out, extra, stamp: paths.stamp || null,
    };
  }

  // ------------------------------------------------------------ solver progress
  // openEMS 0.37 prints, every few seconds:
  // [@     1m12s] Timestep:         9756 || Speed:  273.4 MC/s (6.970e-03 s/TS) || Energy: ~3.38e-23 (- 0.00dB)
  // [@    19m17s] Timestep:       165852 || Speed:  273.7 MC/s (6.962e-03 s/TS) || Energy: ~1.34e-20 (-50.08dB)
  // energyDb: the field energy against its peak so far (0 dB while the excitation pulse feeds it); secPerTs: the
  // wall time per timestep (null when the line has none)
  const PROG = /^\s*\[@\s*([0-9hms ]+)\]\s*Timestep:\s*(\d+)\s*\|\|\s*Speed:\s*([-+0-9.eE]+)\s*MC\/s\s*(?:\(\s*([-+0-9.eE]+)\s*s\/TS\s*\))?[^|]*\|\|\s*Energy:\s*~?\s*([-+0-9.eE]+)\s*\(\s*(-?)\s*([0-9.]+)\s*dB\s*\)/;
  function parseProgress(line) {
    const m = PROG.exec(String(line || ''));
    if (!m) return null;
    let sec = 0;
    const t = m[1].replace(/\s+/g, '');
    const re = /(\d+)([hms])/g;
    let x;
    while ((x = re.exec(t))) sec += parseInt(x[1], 10) * { h: 3600, m: 60, s: 1 }[x[2]];
    const db = parseFloat(m[7]) * (m[6] ? -1 : 1);
    const spt = m[4] != null ? parseFloat(m[4]) : NaN;
    return { timestep: parseInt(m[2], 10), energyDb: db === 0 ? 0 : db, speed: parseFloat(m[3]), energy: parseFloat(m[5]), elapsed: sec,
      secPerTs: spt > 0 ? spt : null };
  }

  // Energy decay of one excitation and the estimated time to the end criterion. samples: its progress records in
  // order; limitDb: the end criterion (e.g. -50). The energy is in dB below its peak, so the decay starts after the
  // last 0 dB sample; the window is the last DECAY_WINDOW samples of the decay (at least 3).
  //   rate: the least-squares slope of dB over timesteps in the window, in dB per 1000 timesteps;
  //   time to the end: the tail of a ring-down slows down (fast modes die first, the slowest one sets the end; the
  //   centre-tap excitation of an inductor rings longest), so a straight line in dB underestimates it. The window is
  //   also fitted as dB = a + b ln(t - t_peak), whose rate falls as 1/t, and that estimate is used, bounded below by
  //   the straight line (a rate that does not fall) and above by 3 times it. On the 3-port dco_ind run
  //   (tests/fixtures/em/dco_ind_run_progress.log) this is within 25 % of the real remaining time of the slow
  //   excitation from -42 dB on (mostly short of it); the straight line alone was 30 to 50 % short.
  // O(window) per call. Returns null before the decay is established or while the energy does not fall, else
  // { rate (dB per 1000 timesteps, > 0), energyDb, etaSteps, etaSec (null without a time per timestep) }.
  const DECAY_WINDOW = 6;
  function decay(samples, limitDb) {
    const S = samples || [], n = S.length;
    if (n < 3 || !Number.isFinite(limitDb)) return null;
    let p = -1;
    for (let i = n - 1; i >= 0; i--) if (!(S[i].energyDb < 0)) { p = i; break; }
    if (n - (p + 1) < 3) return null;
    const w = Math.max(p + 1, n - DECAY_WINDOW), last = S[n - 1];
    const fit = (fx) => {
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      const m = n - w;
      for (let i = w; i < n; i++) { const x = fx(S[i].timestep), y = S[i].energyDb; sx += x; sy += y; sxx += x * x; sxy += x * y; }
      const den = m * sxx - sx * sx;
      if (!(den > 0)) return null;
      const b = (m * sxy - sx * sy) / den;
      return { a: (sy - b * sx) / m, b };
    };
    const x0 = S[w].timestep;
    const lin = fit((t) => t - x0);
    if (!lin || !(lin.b < 0)) return null;
    const togo = last.energyDb - limitDb;
    let etaSteps = 0;
    if (togo > 0) {
      const etaLin = togo / -lin.b;
      const tp = p >= 0 ? S[p].timestep : 0;
      const lg = fit((t) => Math.log(t - tp));
      const etaLog = lg && lg.b < 0 ? Math.exp((limitDb - lg.a) / lg.b) + tp - last.timestep : NaN;
      etaSteps = Number.isFinite(etaLog) ? Math.min(Math.max(etaLog, etaLin), 3 * etaLin) : etaLin;
    }
    let spt = last.secPerTs;
    if (!(spt > 0) && last.timestep > S[w].timestep && last.elapsed > S[w].elapsed) spt = (last.elapsed - S[w].elapsed) / (last.timestep - S[w].timestep);
    return { rate: -lin.b * 1000, energyDb: last.energyDb, etaSteps, etaSec: spt > 0 ? etaSteps * spt : null };
  }

  // ------------------------------------------------------------ result figures
  // net: Touchstone.parse result. 1-port: l, q, r of z11; 2-port: ldiff, qdiff, rdiff (the impedance between the two
  // ports' signal pins). At the point nearest to freq (Hz); peak Q and its frequency; first self-resonance: the first
  // sign change of L from + to −, linearly interpolated between the two points.
  // 3-port (a centre-tapped inductor, each terminal to the substrate) with ctPort (1-based: the centre-tap port): ldiff,
  // qdiff, rdiff of Zdiff = (Yaa + Ybb + Yab + Yba)/(Yaa·Ybb − Yab·Yba) between the other two ports a, b with the centre
  // tap and the substrate at AC ground, and lcm, rcm of Zcm = 1/(Yaa + Ybb + Yab + Yba) (a and b tied); without ctPort,
  // an error as for other port counts.
  function summary(net, { freq = 1e9, ctPort = null } = {}) {
    const N = net.nports;
    if (N === 3 && [1, 2, 3].includes(ctPort)) return summary3(net, { freq, ctPort });
    const suf = N === 1 ? '' : N === 2 ? 'diff' : null;
    if (suf == null) return { nports: N, error: 'inductor figures need a 1-port or 2-port result' };
    const plot = TS().toPlot(net);
    const col = (name) => plot.re[plot.vars.findIndex((v) => v.name === name)];
    const f = plot.re[0], L = col('l' + suf), Q = col('q' + suf), R = col('r' + suf);
    let k = 0;
    for (let i = 1; i < f.length; i++) if (Math.abs(f[i] - freq) < Math.abs(f[k] - freq)) k = i;
    let qk = -1;
    for (let i = 0; i < f.length; i++) if (Number.isFinite(Q[i]) && (qk < 0 || Q[i] > Q[qk])) qk = i;
    let srf = null;
    for (let i = 1; i < f.length; i++) {
      if (Number.isFinite(L[i - 1]) && Number.isFinite(L[i]) && L[i - 1] > 0 && L[i] <= 0) { srf = f[i - 1] + (f[i] - f[i - 1]) * L[i - 1] / (L[i - 1] - L[i]); break; }
    }
    return { nports: N, quantity: suf || 'z11', freq: f[k], l: L[k], q: Q[k], r: R[k], peakQ: qk >= 0 ? Q[qk] : null, peakQFreq: qk >= 0 ? f[qk] : null, srf };
  }

  function summary3(net, { freq, ctPort }) {
    const Y = TS().toY(net), f = net.freq, n = f.length;
    const [a, b] = [0, 1, 2].filter((i) => i !== ctPort - 1);
    const L = new Float64Array(n), Q = new Float64Array(n), R = new Float64Array(n), Lc = new Float64Array(n), Rc = new Float64Array(n);
    const y = (i, j, k) => ({ re: Y[i][j].re[k], im: Y[i][j].im[k] });
    const mul = (p, q) => ({ re: p.re * q.re - p.im * q.im, im: p.re * q.im + p.im * q.re });
    const div = (p, q) => { const d = q.re * q.re + q.im * q.im; return { re: (p.re * q.re + p.im * q.im) / d, im: (p.im * q.re - p.re * q.im) / d }; };
    for (let k = 0; k < n; k++) {
      const sum = { re: y(a, a, k).re + y(b, b, k).re + y(a, b, k).re + y(b, a, k).re, im: y(a, a, k).im + y(b, b, k).im + y(a, b, k).im + y(b, a, k).im };
      const p = mul(y(a, a, k), y(b, b, k)), q = mul(y(a, b, k), y(b, a, k));
      const zd = div(sum, { re: p.re - q.re, im: p.im - q.im }), zc = div({ re: 1, im: 0 }, sum), w = 2 * Math.PI * f[k];
      L[k] = w > 0 ? zd.im / w : NaN; Q[k] = zd.im / zd.re; R[k] = zd.re; Lc[k] = w > 0 ? zc.im / w : NaN; Rc[k] = zc.re;
    }
    let k = 0;
    for (let i = 1; i < n; i++) if (Math.abs(f[i] - freq) < Math.abs(f[k] - freq)) k = i;
    let qk = -1;
    for (let i = 0; i < n; i++) if (Number.isFinite(Q[i]) && (qk < 0 || Q[i] > Q[qk])) qk = i;
    let srf = null;
    for (let i = 1; i < n; i++) {
      if (Number.isFinite(L[i - 1]) && Number.isFinite(L[i]) && L[i - 1] > 0 && L[i] <= 0) { srf = f[i - 1] + (f[i] - f[i - 1]) * L[i - 1] / (L[i - 1] - L[i]); break; }
    }
    return { nports: 3, quantity: 'diff', ports: { a: a + 1, b: b + 1, ct: ctPort }, freq: f[k], l: L[k], q: Q[k], r: R[k], lcm: Lc[k], rcm: Rc[k],
      peakQ: qk >= 0 ? Q[qk] : null, peakQFreq: qk >= 0 ? f[qk] : null, srf };
  }

  // ------------------------------------------------------------ stale-result stamp
  // FNV-1a over a GDS file's bytes, without the BGNLIB/BGNSTR dates (the writer puts the current time there)
  function gdsDigest(u8) {
    let x = 0x811c9dc5;
    const add = (v) => { x ^= v; x = Math.imul(x, 0x01000193) >>> 0; };
    let i = 0;
    while (i + 4 <= u8.length) {
      const len = (u8[i] << 8) | u8[i + 1], type = u8[i + 2];
      if (len < 4) break;
      const skip = type === 0x01 || type === 0x05;
      const end = Math.min(i + len, u8.length);
      for (let j = i; j < (skip ? i + 4 : end); j++) add(u8[j]);
      i = end;
    }
    return x.toString(16).padStart(8, '0');
  }
  // canonical text of what decides the result (threads, the gap check, port ids and names do not; the time limit only
  // when one is set, so that results from before it existed keep their stamp)
  function stampText(setup, ports) {
    const s = setup || {};
    const keys = Object.keys(defaults()).filter((k) => k !== 'threads' && k !== 'gapCheck' && (k !== 'tlimit' || tlimitOf(s) > 0));
    const P = [...(ports || [])].sort((a, b) => a.n - b.n).map((p) => [p.n, p.type, normBox(p.b).map(Math.round), p.layer || '', p.from || '', p.to || '', p.dir, String(p.z0)]);
    return JSON.stringify([keys.map((k) => String(s[k] == null ? '' : s[k]).trim()), P]);
  }

  return { use, defaults, parseStackup, portBetweenPins, portAtPin, validate, job, parseProgress, decay, summary, gdsDigest, stampText, MAX_PORTS, PORT_LAYER0 };
})();

if (typeof module !== 'undefined') module.exports = { EM };
