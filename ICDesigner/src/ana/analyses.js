'use strict';
// Analysis registry of the analysis window (pure: no DOM; also loads in node for tests/analyses_test.js).
// One entry per analysis type; state.analyses[key] holds { added, enabled, ...args } of each: added = the analysis is in
// the window's list of chosen analyses (a removed one keeps its settings for the next time it is chosen), enabled = its
// switch. Only an added and enabled analysis runs (isOn); a state of an older version has no added and gets
// added = enabled (migrate; isAdded reads a missing added the same way). An entry gives:
//   key, label, group, desc, sims (simulators that run it), defaults(tech), fields (declarative: key, label, type
//   text|select|check|static, placeholder, options (a list or a source name: 'sources', 'vsources', 'noiseInputs',
//   'ports', 'resistors', 'vars'), when(a, ctx): shown only then, required(a, ctx): must be set to run, ask: the words
//   of the question at Run when it is not set),
//   issue(a, ctx) (why an enabled analysis is not run, or null), pill(a), card(a), ngspice(a, ctx) (control lines),
//   xyce(a, ctx) (statement or null), vacask (VACASK runs it: syntax in vacask.js), files(a) (raw files the run must
//   produce), post(a, ctx, io) (JS step after the simulator: rewrites or assembles raw files).
// ctx (from the window, per run): { sim, net(name) (Netlist.net), sources: [{ elem, kind 'V'|'I', port, acm }],
//   ports: [{ elem, inst, num, z0 }], resistors: [elem], vars: { name: value } (values of the run), temp (°C text of
//   the run), models (the design uses PDK device models or Verilog-A), portMap }. A ctx of null skips the checks that
//   need it (texts of the cards before the design is read).
//
// ngspice-47 behaviour this relies on (measured, see tests/analyses_test.js and tests/nf_check.js):
//  - noise with pts_per_summary = 1 (the trailing 1) adds per-device vectors to the spectral plot: onoise_<element>
//    (lower-case element name, e.g. onoise_rs; devices in subcircuits onoise_n.xm1.nsg13_lv_nmos) and their parts
//    (onoise_rs_thermal, ..._1overf). Like onoise_spectrum and inoise_spectrum they are amplitude densities (V/sqrt(Hz),
//    type voltage-density) unless the control variable sqrnoise is set; the noise lines unset it. gain = onoise/inoise is
//    |H| from the input source to the output; the input source needs an AC value (ngspice aborts the noise run without).
//  - a sweep of several points makes two plots, the spectral one and "Integrated Noise" (current after the run); a single
//    point makes the spectral plot only. The lines test $curplotname to write the right one.
//  - an RF port (V source with portnum N z0 Z) is a Thevenin source of internal resistance z0 in op, dc, ac and tran.
//    Its z0 adds no noise in the noise analysis (no onoise_ vector, not in onoise_spectrum): with a port as the input the
//    source noise 4kT·z0·|H|^2 is added here. The sp analysis' NF uses the same source noise (at the simulation
//    temperature) and treats port 1 as the noise input and port 2 as the output (reversing the numbers of a transistor
//    stage's ports gives the reverse direction's NFmin): the deck numbers the chosen input port 1 and output port 2
//    (ctx.portMap) and post() renames S/Y/Z/Cy back to the designer's port numbers.
//  - in a control loop, alter @v[dc] = $x changes a source, alterparam p = $x + reset a .param (reset costs about 0.03 s a
//    point on sky130 and IHP: the model files are not read again), option temp = $x the temperature (device models
//    follow: equal to a deck with .temp). The original value is restored after the loop.
//  - sp writes NF, NFmin (dB), Rn (ohm), SOpt (the optimum source reflection coefficient, complex), S_i_j, Y_i_j,
//    Z_i_j, Cy_i_j into a complex plot (raw names nf, nfmin, rn, sopt, s_2_1, i(cy_1_1): the noise correlation entries
//    carry the type current; post() names them cy_1_1 without a unit).
//  - sens fails on the PDK transistors (IHP OSDI: fatal "node allocation in DEVsetup() during sensitivity analysis";
//    sky130 BSIM4: "Effective channel length <= 0" for the perturbed model) and on RF ports (the same fatal error): it is
//    offered for designs of analogLib devices without ports only. pz works on both PDKs, but after pz on OSDI devices
//    the next analysis stops ngspice ("incomplete CKTunsetup()"): pz runs last. disto returns zeros for both PDKs' MOS
//    models and pss is not compiled in: both are left out.

const Analyses = (() => {
  const SI = { parseSI: null, fmtSI: null, spiceNum: null };
  const use = (o) => Object.assign(SI, o);
  const KB = 1.380649e-23;       // J/K, the value of ngspice-47's boltz
  const T0 = 273.15;
  const has = (v) => v != null && String(v).trim() !== '';
  const P = (s) => (SI.parseSI ? SI.parseSI(String(s == null ? '' : s).trim()) : Number(s));
  const num = (s) => { const v = P(s); return Number.isFinite(v) ? v : NaN; };
  const SIM_LABEL = { ngspice: 'ngspice', xyce: 'Xyce', vacask: 'VACASK' };
  // short engineering text of a SPICE number ("10g" -> "10G"); unparseable text stays as typed
  function siShort(s) {
    const v = SI.parseSI ? SI.parseSI(s) : NaN;
    if (Number.isNaN(v) || !SI.fmtSI) return String(s == null ? '' : s).trim();
    return SI.fmtSI(v, '', 4).replace(' ', '');
  }
  const net = (ctx, n) => (ctx && ctx.net ? ctx.net(n) : String(n));
  const vout = (ctx, a) => `v(${net(ctx, a.out)}${has(a.ref) ? ',' + net(ctx, a.ref) : ''})`;
  // a plain number of the control language (foreach values, restored values): shortest text, no float noise
  const cnum = (v) => String(+(+v).toPrecision(12));
  const srcOf = (ctx, name) => (ctx && ctx.sources ? ctx.sources.find((s) => s.elem.toLowerCase() === String(name || '').toLowerCase()) : null);
  const portOf = (ctx, name) => (ctx && ctx.ports ? ctx.ports.find((p) => p.elem.toLowerCase() === String(name || '').toLowerCase()) : null);

  // ------------------------------------------------------------ the frequency sweep and the sweep variable
  const FREQ = { type: 'dec', points: '20', fstart: '1', fstop: '10g' };
  const SWEEP = { sweep: 'freq', freq: '1g', swsrc: '', swvar: '', swstart: '', swstop: '', swstep: '', swvalues: '' };
  const SWEEP_KIND = [{ value: 'freq', label: 'frequency' }, { value: 'source', label: 'source DC value (fixed frequency)' },
    { value: 'var', label: 'design variable (fixed frequency)' }, { value: 'temp', label: 'temperature (fixed frequency)' }];
  const isFreq = (a) => !a.sweep || a.sweep === 'freq';
  const freqFields = (ptsLabel = 'Points') => [
    { key: 'type', label: 'Frequency sweep', type: 'select', options: ['dec', 'oct', 'lin'], when: isFreq },
    { key: 'points', label: ptsLabel, mono: true, when: isFreq, hint: 'per decade (dec), per octave (oct), in total (lin)' },
    { key: 'fstart', label: 'Start frequency', mono: true, when: isFreq },
    { key: 'fstop', label: 'Stop frequency', mono: true, when: isFreq },
  ];
  const sweepFields = () => [
    { key: 'sweep', label: 'Sweep variable', type: 'select', options: SWEEP_KIND },
    ...freqFields(),
    { key: 'freq', label: 'Frequency', mono: true, when: (a) => !isFreq(a) },
    { key: 'swsrc', label: 'Swept source (DC value)', type: 'select', options: 'sources', when: (a) => a.sweep === 'source', required: (a) => a.sweep === 'source', ask: 'the swept source' },
    { key: 'swvar', label: 'Swept design variable', type: 'select', options: 'vars', when: (a) => a.sweep === 'var', required: (a) => a.sweep === 'var', ask: 'the swept design variable' },
    { key: 'swstart', label: 'Sweep start', mono: true, when: (a) => !isFreq(a) },
    { key: 'swstop', label: 'Sweep stop', mono: true, when: (a) => !isFreq(a) },
    { key: 'swstep', label: 'Sweep step', mono: true, when: (a) => !isFreq(a) },
    { key: 'swvalues', label: 'Or a list of values', mono: true, placeholder: '0.4 0.5 0.6 (replaces start/stop/step)', when: (a) => !isFreq(a) },
  ];
  // the values of a sweep variable: the list, or start:step:stop (inclusive, a step of either sign that heads to stop);
  // { vals: [numbers], error }
  const MAX_POINTS = 1000;
  function sweepValues(a) {
    if (has(a.swvalues)) {
      const toks = String(a.swvalues).trim().split(/[\s,]+/).filter(Boolean);
      const bad = toks.filter((t) => Number.isNaN(num(t)));
      if (bad.length) return { vals: [], error: `not numbers in the sweep values: ${bad.slice(0, 3).join(' ')}` };
      if (toks.length > MAX_POINTS) return { vals: [], error: `more than ${MAX_POINTS} sweep values` };
      return { vals: toks.map(num) };
    }
    const s = num(a.swstart), e = num(a.swstop), st = num(a.swstep);
    if (![s, e, st].every(Number.isFinite)) return { vals: [], error: 'the sweep needs a start, a stop and a step (or a list of values)' };
    if (st === 0 || (e - s) * st < 0) return { vals: s === e ? [s] : [], error: s === e ? null : 'the sweep step does not lead from start to stop' };
    const n = Math.floor((e - s) / st + 1e-9) + 1;
    if (n > MAX_POINTS) return { vals: [], error: `the sweep has ${n} points (at most ${MAX_POINTS})` };
    return { vals: Array.from({ length: n }, (_, i) => +(s + i * st).toPrecision(12)) };
  }
  // the name, raw type and label of the scale of a swept result
  function sweepScale(a) {
    if (a.sweep === 'source') { const n = String(a.swsrc || 'src').toLowerCase(); return { name: n, type: /^i/.test(n) ? 'current' : 'voltage', label: `${a.swsrc} DC` }; }
    if (a.sweep === 'var') return { name: String(a.swvar || 'var').toLowerCase(), type: 'notype', label: a.swvar };
    return { name: 'temp', type: 'temp', label: 'temperature' };
  }
  function sweepIssue(a, ctx, what) {
    if (isFreq(a)) {
      if (!['dec', 'oct', 'lin'].includes(a.type || 'dec')) return `${what}: the frequency sweep type must be dec, oct or lin`;
      return null;
    }
    if (ctx && ctx.sim && ctx.sim !== 'ngspice') return `${what} against a ${sweepScale(a).label === 'temperature' ? 'temperature' : 'bias'} sweep: not available with ${SIM_LABEL[ctx.sim]} (ngspice only)`;
    if (!(num(a.freq) > 0)) return `${what}: the fixed frequency of the sweep is not a positive number`;
    if (a.sweep === 'source') {
      if (!has(a.swsrc)) return `${what}: no swept source chosen`;
      if (ctx && ctx.sources && !srcOf(ctx, a.swsrc)) return `${what}: the swept source ${a.swsrc} is not in the top schematic`;
    } else if (a.sweep === 'var') {
      if (!has(a.swvar)) return `${what}: no swept design variable chosen`;
      if (ctx && ctx.vars) {
        if (!(a.swvar in ctx.vars)) return `${what}: ${a.swvar} is not a design variable`;
        if (Number.isNaN(num(ctx.vars[a.swvar]))) return `${what}: the design variable ${a.swvar} has no numeric value (it is restored after the sweep)`;
      }
    } else if (a.sweep !== 'temp') return `${what}: unknown sweep variable ${a.sweep}`;
    const sv = sweepValues(a);
    if (sv.error) return `${what}: ${sv.error}`;
    if (!sv.vals.length) return `${what}: the sweep has no values`;
    return null;
  }
  const freqText = (a) => `${a.type || 'dec'} ${a.points} ${a.fstart} ${a.fstop}`;
  // the analysis inside a control-language loop over the sweep values; the result plots go appended to <key>_sweep.raw
  // and the swept quantity gets its value back after the loop (so that the analyses after this one see the circuit as
  // netlisted)
  function sweepLoop(key, a, ctx, body) {
    const vals = sweepValues(a).vals.map(cnum);
    const L = [];
    let set, restore;
    if (a.sweep === 'source') {
      const p = `@${String(a.swsrc).toLowerCase()}[dc]`;
      const keep = `icd_${key}_dc0`;
      L.push('setplot const', `let ${keep} = ${p}`);
      set = [`alter ${p} = $icd_v`]; restore = [`alter ${p} = ${keep}`];
    } else if (a.sweep === 'var') {
      set = [`alterparam ${a.swvar} = $icd_v`, 'reset'];
      restore = [`alterparam ${a.swvar} = ${cnum(num(ctx.vars[a.swvar]))}`, 'reset'];
    } else {
      set = ['option temp = $icd_v'];
      restore = [`option temp = ${cnum(Number.isFinite(num(ctx && ctx.temp)) ? num(ctx.temp) : 27)}`];
    }
    L.push('set appendwrite', `foreach icd_v ${vals.join(' ')}`, ...set.map((l) => '  ' + l), ...body.map((l) => '  ' + l), `  write ${key}_sweep.raw all`, 'end', 'unset appendwrite', ...restore);
    return L;
  }
  // assemble the one-point plots of a sweep into one plot whose scale is the swept quantity (the analysis' own scale,
  // frequency, stays as a vector). Vectors are matched by name; a vector missing in a point is NaN there
  function assemble(plots, vals, scale) {
    if (!plots || !plots.length) throw new Error('no results of the sweep');
    if (plots.length !== vals.length) throw new Error(`the sweep has ${vals.length} values but ${plots.length} results (a point failed: see the log)`);
    const p0 = plots[0];
    const names = p0.vars.map((v) => v.name);
    const n = plots.length;
    const re = [Float64Array.from(vals)], im = p0.complex ? [new Float64Array(n)] : null;
    names.forEach((nm) => {
      const r = new Float64Array(n), ii = p0.complex ? new Float64Array(n) : null;
      plots.forEach((p, k) => {
        const j = p.vars.findIndex((v) => v.name === nm);
        r[k] = j < 0 || !p.n ? NaN : p.re[j][0];
        if (ii) ii[k] = j < 0 || !p.n || !p.im ? NaN : p.im[j][0];
      });
      re.push(r); if (im) im.push(ii);
    });
    const vars = [{ name: scale.name, type: scale.type }, ...p0.vars.map((v) => ({ name: v.name, type: v.type }))];
    // a vector named like the scale (a design variable called frequency) would shadow it: the scale wins
    const seen = new Set();
    const keep = vars.map((v) => { const k = !seen.has(v.name); seen.add(v.name); return k; });
    return { title: p0.title, date: p0.date, plotname: p0.plotname, complex: p0.complex, n, vars: vars.filter((_, i) => keep[i]), re: re.filter((_, i) => keep[i]), im: im ? im.filter((_, i) => keep[i]) : null };
  }

  // ------------------------------------------------------------ noise figure
  // F from one noise plot (spectral densities, amplitude V/sqrt(Hz) as ngspice writes them):
  //   input = resistor: F = (Ntot - Nload) / Nrs,          Nrs = onoise_<rs>^2 (ngspice's own contribution of the resistor)
  //   input = port:     F = (Ntot - Nload + Ns) / Ns,      Ns = 4 k T z0 |H|^2, |H| = onoise/inoise (the port is noiseless)
  //   Ntot = onoise_spectrum^2, Nload = onoise_<load>^2 (0 without a load resistor), T of the point in kelvin.
  //   F_290 = 1 + (F - 1) T / 290 refers the source noise to 290 K (the added noise is the same).
  // opt: { input: 'resistor'|'port', rs, z0, load, tempC (number or array per point), tref: 'sim'|'290', inKind 'V'|'I' }
  // Result vectors (real plot "Noise Figure"): <scale>, nf (dB), nfactor (linear F), onoise (output density of the source
  // and the circuit, the load's noise left out, V/sqrt(Hz)), inoise (onoise/gain: at the input source), gain (|H|),
  // onoise_src (the source's part of onoise), onoise_load (the load's density, left out of onoise), tkelvin.
  function noiseFigure(plot, opt) {
    const idx = (n) => plot.vars.findIndex((v) => v.name === n);
    const vec = (n, what) => { const i = idx(n); if (i < 0) throw new Error(`noise figure: no ${n} in the noise results (${what})`); return plot.re[i]; };
    const on = vec('onoise_spectrum', 'output noise');
    const inn = vec('inoise_spectrum', 'input-referred noise');
    const rs = opt.input === 'resistor' ? vec('onoise_' + String(opt.rs).toLowerCase(), `contribution of the source resistor ${opt.rs}: is its noise switched off?`) : null;
    const ld = opt.load ? vec('onoise_' + String(opt.load).toLowerCase(), `contribution of the load resistor ${opt.load}: is its noise switched off?`) : null;
    const n = plot.n;
    const out = { nf: new Float64Array(n), nfactor: new Float64Array(n), onoise: new Float64Array(n), inoise: new Float64Array(n), gain: new Float64Array(n),
      onoise_src: new Float64Array(n), onoise_load: new Float64Array(n), tkelvin: new Float64Array(n) };
    for (let i = 0; i < n; i++) {
      const T = (Array.isArray(opt.tempC) || ArrayBuffer.isView(opt.tempC) ? opt.tempC[i] : opt.tempC) + T0;
      const G = inn[i] > 0 ? on[i] / inn[i] : NaN;
      const Nl = ld ? ld[i] * ld[i] : 0;
      const Ns = rs ? rs[i] * rs[i] : 4 * KB * T * opt.z0 * G * G;
      const Nc = on[i] * on[i] - Nl + (rs ? 0 : Ns);      // source + circuit
      let F = Nc / Ns;
      if (opt.tref === '290') F = 1 + (F - 1) * T / 290;
      out.nf[i] = 10 * Math.log10(F); out.nfactor[i] = F; out.onoise[i] = Math.sqrt(Math.max(0, Nc)); out.gain[i] = G;
      out.inoise[i] = out.onoise[i] / G; out.onoise_src[i] = Math.sqrt(Ns); out.onoise_load[i] = Math.sqrt(Nl); out.tkelvin[i] = T;
    }
    const dens = opt.inKind === 'I' ? 'current-density' : 'voltage-density';
    const types = { nf: 'decibel', nfactor: 'notype', onoise: 'voltage-density', inoise: dens, gain: 'notype', onoise_src: 'voltage-density', onoise_load: 'voltage-density', tkelvin: 'notype' };
    const names = Object.keys(out);
    return { title: plot.title, date: plot.date, plotname: 'Noise Figure', complex: false, n,
      vars: [{ name: plot.vars[0].name, type: plot.vars[0].type }, ...names.map((k) => ({ name: k, type: types[k] }))],
      re: [Float64Array.from(plot.re[0]), ...names.map((k) => out[k])], im: null };
  }

  // ------------------------------------------------------------ S-parameters: port numbers
  // the designer's port numbers: { nums: [sorted], error }
  function portNumbering(ctx) {
    const ports = (ctx && ctx.ports) || [];
    const nums = ports.map((p) => Number(p.num));
    const bad = ports.filter((p) => !Number.isInteger(Number(p.num)) || Number(p.num) < 1);
    if (bad.length) return { nums, error: `port ${bad[0].elem} has no whole port number (1, 2, …)` };
    const dup = nums.find((v, i) => nums.indexOf(v) !== i);
    if (dup != null) return { nums, error: `two ports have the number ${dup}: ${ports.filter((p) => Number(p.num) === dup).map((p) => p.elem).join(', ')}` };
    const s = [...nums].sort((x, y) => x - y);
    if (s.some((v, i) => v !== i + 1)) return { nums: s, error: `the port numbers ${s.join(', ')} are not 1 to ${s.length}` };
    return { nums: s, error: null };
  }
  // deck port number of each designer port number: the chosen input 1, output 2, the others after them in order.
  // null: the numbers stay (no input/output chosen, or they are 1 and 2 already)
  function portMap(a, ctx) {
    if (!ctx || !ctx.ports || !has(a.inport) || !has(a.outport)) return null;
    const pi = portOf(ctx, a.inport), po = portOf(ctx, a.outport);
    if (!pi || !po || pi === po || portNumbering(ctx).error) return null;
    const map = { [pi.num]: 1, [po.num]: 2 };
    let k = 3;
    for (const p of [...ctx.ports].sort((x, y) => Number(x.num) - Number(y.num))) if (map[p.num] == null) map[p.num] = k++;
    return Object.entries(map).every(([d, v]) => Number(d) === v) ? null : Object.fromEntries(Object.entries(map).map(([d, v]) => [String(Number(d)), v]));
  }
  // the noise correlation entries of an sp plot: ngspice's i(cy_i_j) of type current -> cy_i_j without a unit (they are
  // not branch currents)
  function plainCy(plot) {
    if (!plot || !plot.vars.some((v) => /^i\(cy_\d+_\d+\)$/.test(v.name))) return plot;
    return { ...plot, vars: plot.vars.map((v) => { const m = /^i\((cy_\d+_\d+)\)$/.exec(v.name); return m ? { ...v, name: m[1], type: 'notype' } : v; }) };
  }
  // rename the port-indexed vectors of an sp plot from deck numbers back to the designer's
  function renamePorts(plot, map) {
    if (!map) return plot;
    const inv = {};
    for (const [d, v] of Object.entries(map)) inv[v] = d;
    const ren = (s) => s.replace(/^(s|y|z)_(\d+)_(\d+)$/, (m, t, i, j) => `${t}_${inv[i] || i}_${inv[j] || j}`)
      .replace(/^i\(cy_(\d+)_(\d+)\)$/, (m, i, j) => `i(cy_${inv[i] || i}_${inv[j] || j})`)
      .replace(/^cy_(\d+)_(\d+)$/, (m, i, j) => `cy_${inv[i] || i}_${inv[j] || j}`);
    return { ...plot, vars: plot.vars.map((v) => ({ ...v, name: ren(v.name) })) };
  }

  // ------------------------------------------------------------ common checks and texts
  const notWith = (ctx, sims) => (ctx && ctx.sim && !sims.includes(ctx.sim) ? `not available with ${SIM_LABEL[ctx.sim]} (${sims.map((s) => SIM_LABEL[s]).join(', ')} only)` : null);
  function inputIssue(ctx, name, what) {
    if (!has(name)) return `no input source chosen: the ${what} is not run`;
    const s = srcOf(ctx, name);
    if (ctx && ctx.sources && !s) return `the input source ${name} is not in the top schematic`;
    if (s && s.acm != null && (!has(s.acm) || num(s.acm) === 0)) return `the input source ${name} has no AC magnitude (set it, e.g. 1): ngspice's noise analysis needs it`;
    return null;
  }
  const freqPill = (k, a) => (isFreq(a) ? `${k} ${siShort(a.fstart)}–${siShort(a.fstop)}` : `${k} vs ${sweepScale(a).label} @${siShort(a.freq)}`);
  const sweepCard = (a) => {
    if (isFreq(a)) return `${a.type || 'dec'} ${a.points} points ${a.fstart} → ${a.fstop} Hz`;
    const sv = sweepValues(a);
    const r = has(a.swvalues) ? `${sv.vals.length} values` : `${a.swstart} → ${a.swstop} step ${a.swstep}`;
    return `${a.sweep === 'temp' ? 'temperature' : a.sweep === 'var' ? a.swvar || '(no variable)' : a.swsrc || '(no source)'} ${r} @ ${a.freq} Hz`;
  };
  // the noise lines of a frequency sweep: writes the spectral plot (and the integrated one) whatever the point count
  const noiseWrites = (spec, integ) => ['strcmp icd_int "$curplotname" "Integrated Noise"', 'if $icd_int = 0', '  setplot previous', `  write ${spec} all`,
    ...(integ ? ['  setplot next', `  write ${integ} all`] : []), 'else', `  write ${spec} all`, 'end'];

  // ------------------------------------------------------------ the registry
  const tranLine = (a) => {
    const stop = P(a.stop);
    const step = a.step || (SI.spiceNum ? SI.spiceNum(stop / 1000) : String(stop / 1000));
    return `${step} ${a.stop}${a.start || a.maxstep ? ' ' + (a.start || '0') : ''}${a.maxstep ? ' ' + a.maxstep : ''}${a.uic ? ' uic' : ''}`;
  };
  const REG = {
    op: {
      label: 'DC operating point', group: 'DC', desc: 'Node voltages and device operating points; they can be annotated on the schematic.',
      sims: ['ngspice', 'xyce', 'vacask'], vacask: true,
      defaults: () => ({ enabled: true }),
      fields: [{ type: 'static', value: 'DC operating point. The node voltages can be annotated on the schematic.' },
        { key: 'annotateOp', label: 'Annotate the schematic', type: 'check', scope: 'state' }],
      issue: () => null, pill: () => 'op', card: () => ['node voltages', 'device operating points'],
      ngspice: () => ['op', 'write op.raw all'], xyce: () => '.op', files: () => ['op'], plots: ['op'], scalar: true,
    },
    tran: {
      label: 'Transient', group: 'Time domain', desc: 'Time-domain simulation; with VACASK also transient noise.',
      sims: ['ngspice', 'xyce', 'vacask'], vacask: true,
      defaults: () => ({ enabled: true, stop: '20n', step: '', start: '', maxstep: '', uic: false }),
      fields: [{ key: 'stop', label: 'Stop time', mono: true }, { key: 'step', label: 'Step (print)', placeholder: 'stop / 1000', mono: true },
        { key: 'start', label: 'Start (save after)', mono: true }, { key: 'maxstep', label: 'Max. step', mono: true }, { key: 'uic', label: 'Use initial conditions (uic)', type: 'check' },
        { type: 'static', value: 'Transient noise (VACASK only): the devices\' noise sources (white_noise, flicker_noise) inject noise up to this frequency. Empty: off.' },
        { key: 'noisefmax', label: 'Noise fmax', placeholder: 'off', mono: true }, { key: 'noisefmin', label: 'Noise fmin', placeholder: 'fmax / 1000', mono: true },
        { key: 'noiseseed', label: 'Noise seed', placeholder: '0', mono: true },
        { key: 'noiselte', label: 'Noise LTE floor', placeholder: '1 (VACASK default)', mono: true },
        { type: 'static', value: 'Noise LTE floor (VACASK option tran_noiselte): a floor of the time-step error tolerance, as a multiple of the noise in each unknown, so that the noise does not drive the step down. Raise it (e.g. 100) when a transient noise run stops with "Timestep too small", as an LC oscillator can; a higher floor allows longer steps and costs noise accuracy. 0: no floor.' }],
      issue: () => null,
      pill: (a) => `tran ${siShort(a.stop)}`,
      card: (a) => {
        const l2 = [a.step ? 'step ' + a.step : 'step auto'];
        if (a.start) l2.push('start ' + a.start);
        if (a.maxstep) l2.push('max ' + a.maxstep);
        if (a.uic) l2.push('uic');
        if (a.noisefmax) l2.push('noise ' + a.noisefmax);
        return [`stop ${a.stop}`, l2.join(' · ')];
      },
      ngspice: (a) => [`tran ${tranLine(a)}`, 'write tran.raw all'], xyce: (a) => `.tran ${tranLine(a)}`, files: () => ['tran'], plots: ['tran'],
    },
    dc: {
      label: 'DC sweep', group: 'DC', desc: 'Sweeps a source\'s DC value (or the temperature); an optional second source steps an outer sweep.',
      sims: ['ngspice', 'xyce', 'vacask'], vacask: true,
      defaults: (t) => ({ enabled: false, src: '', start: '0', stop: String(t && t.vdd != null ? t.vdd : 1.8), step: '0.01', src2: '', start2: '', stop2: '', step2: '' }),
      fields: [{ key: 'src', label: 'Sweep', type: 'select', options: 'sourcesTemp', required: () => true, ask: 'the swept source (or the temperature)' },
        { key: 'start', label: 'Start', mono: true }, { key: 'stop', label: 'Stop', mono: true }, { key: 'step', label: 'Step', mono: true },
        { type: 'static', value: 'Second (outer) source, ngspice only: each of its values runs the sweep above. Empty: none.' },
        { key: 'src2', label: 'Outer sweep', type: 'select', options: 'sourcesTempNone' },
        { key: 'start2', label: 'Outer start', mono: true, when: (a) => has(a.src2) }, { key: 'stop2', label: 'Outer stop', mono: true, when: (a) => has(a.src2) },
        { key: 'step2', label: 'Outer step', mono: true, when: (a) => has(a.src2) }],
      issue: (a, ctx) => {
        if (!has(a.src)) return 'no swept source chosen: the DC sweep is not run';
        if (has(a.src2)) {
          const w = notWith(ctx, ['ngspice']);
          if (w) return `the outer sweep source: ${w}; clear it to run the DC sweep`;
          if (![a.start2, a.stop2, a.step2].every((v) => Number.isFinite(num(v)))) return 'the outer sweep needs a start, a stop and a step';
          if (String(a.src2).toLowerCase() === String(a.src).toLowerCase()) return 'the outer sweep sweeps the same source as the inner one';
        }
        return null;
      },
      pill: (a) => (a.src ? `dc ${a.src === 'temp' ? 'temp' : a.src} ${siShort(a.start)}–${siShort(a.stop)}${has(a.src2) ? ` × ${a.src2}` : ''}` : 'dc'),
      card: (a) => {
        const l = [a.src ? (a.src === 'temp' ? 'temperature' : a.src) : '(no swept source)', `${a.start} → ${a.stop} step ${a.step}`];
        if (has(a.src2)) l[1] += ` · ${a.src2 === 'temp' ? 'temp' : a.src2} ${a.start2} → ${a.stop2} step ${a.step2}`;
        return l;
      },
      ngspice: (a) => [`dc ${a.src} ${a.start} ${a.stop} ${a.step}${has(a.src2) ? ` ${a.src2} ${a.start2} ${a.stop2} ${a.step2}` : ''}`, 'write dc.raw all'],
      xyce: (a) => `.dc ${a.src} ${a.start} ${a.stop} ${a.step}`, files: () => ['dc'], plots: ['dc'],
    },
    ac: {
      label: 'AC', group: 'Small signal', desc: 'Small-signal frequency response; or the response at one frequency against a source, a design variable or the temperature.',
      sims: ['ngspice', 'xyce', 'vacask'], vacask: true,
      defaults: () => ({ enabled: false, ...FREQ, ...SWEEP }),
      fields: [...sweepFields(), { type: 'static', value: 'Set "AC magnitude" on the input source (e.g. 1).' }],
      issue: (a, ctx) => sweepIssue(a, ctx, 'AC'),
      pill: (a) => freqPill('ac', a), card: (a) => (isFreq(a) ? [`${a.type || 'dec'} ${a.points} points`, `${a.fstart} → ${a.fstop} Hz`] : ['response at one frequency', sweepCard(a)]),
      ngspice: (a, ctx) => (isFreq(a) ? [`ac ${freqText(a)}`, 'write ac.raw all'] : sweepLoop('ac', a, ctx, [`ac lin 1 ${a.freq} ${a.freq}`])),
      xyce: (a) => `.ac ${a.type || 'dec'} ${a.points} ${a.fstart} ${a.fstop}`,
      files: () => ['ac'], plots: ['ac'],
      post: (a, ctx, io) => { if (!isFreq(a)) io.write('ac', assemble(io.read('ac_sweep'), sweepValues(a).vals, sweepScale(a))); },
    },
    noise: {
      label: 'Noise', group: 'RF and noise', desc: 'Output and input-referred noise density; or at one frequency against a source, a design variable or the temperature.',
      sims: ['ngspice', 'xyce', 'vacask'], vacask: true,
      defaults: () => ({ enabled: false, out: 'out', ref: '', src: '', ...FREQ, ...SWEEP }),
      fields: [{ key: 'out', label: 'Output node', mono: true }, { key: 'ref', label: 'Reference node', placeholder: 'ground', mono: true },
        { key: 'src', label: 'Input source', type: 'select', options: 'noiseInputs', required: () => true, ask: 'the input source' }, ...sweepFields()],
      issue: (a, ctx) => inputIssue(ctx, a.src, 'noise analysis') || sweepIssue(a, ctx, 'Noise'),
      pill: (a) => (a.src ? freqPill('noise', a) : 'noise'),
      card: (a) => [`${vout(null, a)} ${a.src ? 'from ' + a.src : '(no input source)'}`, isFreq(a) ? `${a.points}/${a.type === 'lin' ? 'total' : a.type || 'dec'} ${a.fstart} → ${a.fstop} Hz` : sweepCard(a)],
      ngspice: (a, ctx) => (isFreq(a) ? ['unset sqrnoise', `noise ${vout(ctx, a)} ${a.src} ${freqText(a)}`, ...noiseWrites('noise.raw', 'noiseint.raw')]
        : ['unset sqrnoise', ...sweepLoop('noise', a, ctx, [`noise ${vout(ctx, a)} ${a.src} lin 1 ${a.freq} ${a.freq}`])]),
      xyce: (a, ctx) => `.noise ${vout(ctx, a)} ${a.src} ${freqText(a)}`,
      files: () => ['noise'], plots: ['noise', 'noiseint'],
      post: (a, ctx, io) => { if (!isFreq(a)) io.write('noise', assemble(io.read('noise_sweep'), sweepValues(a).vals, sweepScale(a))); },
    },
    tf: {
      label: 'Transfer function', group: 'DC', desc: 'DC small-signal gain from a source to an output, input resistance and output resistance.',
      sims: ['ngspice'],
      defaults: () => ({ enabled: false, out: 'out', ref: '', src: '' }),
      fields: [{ key: 'out', label: 'Output node', mono: true }, { key: 'ref', label: 'Reference node', placeholder: 'ground', mono: true },
        { key: 'src', label: 'Input source', type: 'select', options: 'sources', required: () => true, ask: 'the input source' },
        { type: 'static', value: 'Results: transfer_function, input_impedance (at the source), output_impedance (at the output).' }],
      issue: (a, ctx) => notWith(ctx, ['ngspice']) || (!has(a.src) ? 'no input source chosen: the transfer function is not run' : null) || (!has(a.out) ? 'no output node' : null),
      pill: (a) => `tf ${vout(null, a)}`, card: (a) => [`${vout(null, a)} / ${a.src || '(no source)'}`, 'gain, input and output resistance'],
      ngspice: (a, ctx) => [`tf ${vout(ctx, a)} ${a.src}`, 'write tf.raw all'], xyce: () => null, files: () => ['tf'], plots: ['tf'], scalar: true,
      post: (a, ctx, io) => {
        const p = (io.read('tf') || [])[0];
        if (!p) return;
        const ren = (n) => (/transfer_function/.test(n) ? 'transfer_function' : /output_impedance/.test(n) ? 'output_impedance' : /input_impedance/.test(n) ? 'input_impedance' : n);
        io.write('tf', { ...p, plotname: 'Transfer Function', vars: p.vars.map((v) => ({ name: ren(v.name), type: /impedance/.test(v.name) ? 'impedance' : 'notype' })) });
      },
    },
    pz: {
      label: 'Pole-zero', group: 'Small signal', desc: 'Poles and zeros (rad/s) of the transfer function between an input and an output port of the circuit.',
      sims: ['ngspice'],
      defaults: () => ({ enabled: false, inp: 'in', inn: '', outp: 'out', outn: '', tftype: 'vol', what: 'pz' }),
      fields: [{ key: 'inp', label: 'Input node +', mono: true, required: () => true, ask: 'the input node' }, { key: 'inn', label: 'Input node −', placeholder: 'ground', mono: true },
        { key: 'outp', label: 'Output node +', mono: true, required: () => true, ask: 'the output node' }, { key: 'outn', label: 'Output node −', placeholder: 'ground', mono: true },
        { key: 'tftype', label: 'Transfer function', type: 'select', options: [{ value: 'vol', label: 'voltage gain (vol)' }, { value: 'cur', label: 'transimpedance (cur)' }] },
        { key: 'what', label: 'Find', type: 'select', options: [{ value: 'pz', label: 'poles and zeros' }, { value: 'pol', label: 'poles' }, { value: 'zer', label: 'zeros' }] },
        { type: 'static', value: 'Results: pole_1, pole_2, … and zero_1, … (complex, rad/s): e.g. real(pole_1)/6.2832 in Hz.' }],
      issue: (a, ctx) => notWith(ctx, ['ngspice']) || (!has(a.inp) || !has(a.outp) ? 'the input and output nodes are needed: pole-zero is not run' : null),
      pill: (a) => `pz ${a.what || 'pz'}`, card: (a) => [`in ${a.inp}${has(a.inn) ? ',' + a.inn : ''} → out ${a.outp}${has(a.outn) ? ',' + a.outn : ''}`, `${a.tftype === 'cur' ? 'transimpedance' : 'voltage gain'}: ${{ pz: 'poles and zeros', pol: 'poles', zer: 'zeros' }[a.what || 'pz']}`],
      ngspice: (a, ctx) => [`pz ${net(ctx, a.inp)} ${has(a.inn) ? net(ctx, a.inn) : '0'} ${net(ctx, a.outp)} ${has(a.outn) ? net(ctx, a.outn) : '0'} ${a.tftype === 'cur' ? 'cur' : 'vol'} ${['pz', 'pol', 'zer'].includes(a.what) ? a.what : 'pz'}`, 'write pz.raw'],
      xyce: () => null, files: () => ['pz'], plots: ['pz'], scalar: true,
      post: (a, ctx, io) => {
        const p = (io.read('pz') || [])[0];
        if (!p) return;
        const keep = [];
        p.vars.forEach((v, i) => { const m = /(pole|zero)\((\d+)\)/.exec(v.name); if (m) keep.push([`${m[1]}_${m[2]}`, i]); });
        if (!keep.length) throw new Error('pole-zero: no poles or zeros in the results');
        io.write('pz', { title: p.title, date: p.date, plotname: 'Pole-Zero Analysis', complex: true, n: p.n, vars: keep.map(([n]) => ({ name: n, type: 'notype' })),
          re: keep.map(([, i]) => p.re[i]), im: keep.map(([, i]) => (p.im ? p.im[i] : new Float64Array(p.n))) });
      },
    },
    sens: {
      label: 'Sensitivity', group: 'DC', desc: 'Sensitivity of an output to every device parameter, at DC or over frequency (analogLib devices only).',
      sims: ['ngspice'],
      defaults: () => ({ enabled: false, out: 'out', ref: '', mode: 'dc', ...FREQ }),
      fields: [{ key: 'out', label: 'Output node', mono: true }, { key: 'ref', label: 'Reference node', placeholder: 'ground', mono: true },
        { key: 'mode', label: 'Analysis', type: 'select', options: [{ value: 'dc', label: 'DC' }, { value: 'ac', label: 'AC (over frequency)' }] },
        ...freqFields().map((f) => ({ ...f, when: (a) => a.mode === 'ac' })),
        { type: 'static', value: 'Results: v(<element>) and v(<element>:<parameter>), e.g. v(r1). ngspice-47\'s sensitivity analysis fails on the PDK transistor models, so it runs only for designs of analogLib devices.' }],
      issue: (a, ctx) => notWith(ctx, ['ngspice']) || (ctx && ctx.models ? 'not available for designs with PDK devices or Verilog-A models (ngspice-47\'s sensitivity analysis fails on them)' : null)
        || (ctx && ctx.ports && ctx.ports.length ? 'not available with RF ports in the design (ngspice-47\'s sensitivity analysis fails on them)' : null) || (!has(a.out) ? 'no output node' : null),
      pill: (a) => `sens ${a.mode === 'ac' ? 'ac' : 'dc'}`, card: (a) => [`${vout(null, a)}`, a.mode === 'ac' ? `${a.type || 'dec'} ${a.points} points ${a.fstart} → ${a.fstop} Hz` : 'DC'],
      ngspice: (a, ctx) => [`sens ${vout(ctx, a)}${a.mode === 'ac' ? ' ac ' + freqText(a) : ''}`, 'write sens.raw all'],
      xyce: () => null, files: () => ['sens'], plots: ['sens'], scalar: (a) => a.mode !== 'ac',
      post: (a, ctx, io) => { const p = (io.read('sens') || [])[0]; if (p) io.write('sens', { ...p, plotname: a.mode === 'ac' ? 'AC Sensitivity' : 'DC Sensitivity' }); },
    },
    nf: {
      label: 'Noise figure', group: 'RF and noise', desc: 'Noise figure from the noise analysis: the source\'s resistor (or an RF port) as the source, a load left out; against frequency or at one frequency against a bias, a design variable or the temperature.',
      sims: ['ngspice'],
      defaults: () => ({ enabled: false, out: 'out', ref: '', src: '', rs: '', rload: '', tref: 'sim', ...FREQ, fstart: '100meg', ...SWEEP }),
      fields: [{ key: 'out', label: 'Output node', mono: true }, { key: 'ref', label: 'Reference node', placeholder: 'ground', mono: true },
        { key: 'src', label: 'Input source', type: 'select', options: 'noiseInputs', required: () => true, ask: 'the input source' },
        { key: 'rs', label: 'Source resistor', type: 'select', options: 'resistors', when: (a, ctx) => !portOf(ctx, a.src), required: (a, ctx) => !!ctx && !portOf(ctx, a.src), ask: 'the source resistor' },
        { key: 'rload', label: 'Load resistor (its noise is left out)', type: 'select', options: 'resistorsNone' },
        { key: 'tref', label: 'Source noise temperature', type: 'select', options: [{ value: 'sim', label: 'simulation temperature' }, { value: '290', label: '290 K (standard)' }] },
        ...sweepFields(),
        { type: 'static', value: 'An RF port as the input source is its own source resistance (z0). Results: nf (dB), nfactor, onoise, inoise, gain, onoise_src, onoise_load.' }],
      issue: (a, ctx) => {
        const w = notWith(ctx, ['ngspice']); if (w) return w;
        const e = inputIssue(ctx, a.src, 'noise figure'); if (e) return e;
        const port = portOf(ctx, a.src);
        if (!port && !has(a.rs)) return 'no source resistor chosen (or use an RF port as the input): the noise figure is not run';
        if (!port && ctx && ctx.resistors && !ctx.resistors.some((r) => r.toLowerCase() === String(a.rs).toLowerCase())) return `the source resistor ${a.rs} is not an analogLib resistor of the top schematic`;
        if (port && !(num(port.z0) > 0)) return `the port ${port.elem} has no positive z0`;
        if (has(a.rload) && ctx && ctx.resistors && !ctx.resistors.some((r) => r.toLowerCase() === String(a.rload).toLowerCase())) return `the load resistor ${a.rload} is not an analogLib resistor of the top schematic`;
        if (!port && has(a.rload) && String(a.rload).toLowerCase() === String(a.rs).toLowerCase()) return 'the source and the load are the same resistor';
        return sweepIssue(a, ctx, 'Noise figure');
      },
      pill: (a) => freqPill('nf', a),
      card: (a) => [`${vout(null, a)} from ${a.src || '(no source)'}${has(a.rs) ? ' · Rs ' + a.rs : ''}${has(a.rload) ? ' · load ' + a.rload : ''}`, sweepCard(a)],
      ngspice: (a, ctx) => (isFreq(a) ? ['unset sqrnoise', `noise ${vout(ctx, a)} ${a.src} ${freqText(a)} 1`, ...noiseWrites('nf_noise.raw', null)]
        : ['unset sqrnoise', ...sweepLoop('nf', a, ctx, [`noise ${vout(ctx, a)} ${a.src} lin 1 ${a.freq} ${a.freq} 1`])]),
      xyce: () => null, files: () => ['nf'], plots: ['nf'],
      post: (a, ctx, io) => {
        const plot = isFreq(a) ? (io.read('nf_noise') || [])[0] : assemble(io.read('nf_sweep'), sweepValues(a).vals, sweepScale(a));
        if (!plot) throw new Error('noise figure: no noise results (nf_noise.raw)');
        const port = portOf(ctx, a.src);
        const s = srcOf(ctx, a.src);
        const tC = !isFreq(a) && a.sweep === 'temp' ? sweepValues(a).vals : (Number.isFinite(num(ctx && ctx.temp)) ? num(ctx.temp) : 27);
        io.write('nf', noiseFigure(plot, { input: port ? 'port' : 'resistor', rs: a.rs, z0: port ? num(port.z0) : null, load: has(a.rload) ? a.rload : null, tempC: tC, tref: a.tref === '290' ? '290' : 'sim', inKind: s ? s.kind : 'V' }));
      },
    },
    sp: {
      label: 'S-parameters', group: 'RF and noise', desc: 'S, Y and Z parameters between the RF ports; with noise: NF at the port impedance, NFmin, Rn and the optimum source reflection coefficient (sopt) from the input to the output port.',
      sims: ['ngspice'],
      defaults: () => ({ enabled: false, inport: '', outport: '', noise: true, ...FREQ, fstart: '100meg', ...SWEEP }),
      fields: [{ key: 'inport', label: 'Input port', type: 'select', options: 'portsNone', required: (a) => !!a.noise, ask: 'the input port' },
        { key: 'outport', label: 'Output port', type: 'select', options: 'portsNone', required: (a) => !!a.noise, ask: 'the output port' },
        { key: 'noise', label: 'Noise (NF, NFmin, Rn, sopt)', type: 'check' }, ...sweepFields(),
        { type: 'static', value: 'Results: s_i_j, y_i_j, z_i_j by the ports\' own numbers; with noise nf, nfmin (dB), rn (Ω), sopt (complex) for the chosen input and output port.' }],
      issue: (a, ctx) => {
        const w = notWith(ctx, ['ngspice']); if (w) return w;
        if (ctx && ctx.ports) {
          if (ctx.ports.length < (a.noise ? 2 : 1)) return a.noise ? 'place a port at the input and one at the output (analogLib port)' : 'no RF port in the top schematic (analogLib port)';
          const pn = portNumbering(ctx);
          if (pn.error) return pn.error;
        }
        const chosen = has(a.inport) || has(a.outport);
        if (a.noise || chosen) {
          if (!has(a.inport)) return 'no input port chosen';
          if (!has(a.outport)) return 'no output port chosen';
          if (String(a.inport).toLowerCase() === String(a.outport).toLowerCase()) return 'the input and the output are the same port';
          if (ctx && ctx.ports) for (const p of [a.inport, a.outport]) if (!portOf(ctx, p)) return `the port ${p} is not in the top schematic`;
        }
        return sweepIssue(a, ctx, 'S-parameters');
      },
      missing: (a) => (a.noise || has(a.inport) || has(a.outport) ? ['inport', 'outport'].filter((k) => !has(a[k])) : []),
      pill: (a) => freqPill('sp', a),
      card: (a) => [`${has(a.inport) ? a.inport : '?'} → ${has(a.outport) ? a.outport : '?'}${a.noise ? ' · noise' : ''}`, sweepCard(a)],
      ngspice: (a, ctx) => (isFreq(a) ? [`sp ${freqText(a)} ${a.noise ? 1 : 0}`, 'write sp.raw all']
        : sweepLoop('sp', a, ctx, [`sp lin 1 ${a.freq} ${a.freq} ${a.noise ? 1 : 0}`])),
      xyce: () => null, files: () => ['sp'], plots: ['sp'],
      post: (a, ctx, io) => {
        const map = portMap(a, ctx);
        if (isFreq(a)) {
          const p = (io.read('sp') || [])[0];
          if (!p) return;
          const q = renamePorts(plainCy(p), map);
          if (q !== p) io.write('sp', q);
          return;
        }
        io.write('sp', renamePorts(plainCy(assemble(io.read('sp_sweep'), sweepValues(a).vals, sweepScale(a))), map));
      },
    },
  };
  // display order (cards, menus, pills) and the order of the analyses in the ngspice deck: sens and pz last (a failing
  // sensitivity analysis ends ngspice; after pz on OSDI devices (IHP) ngspice-47 stops at the next analysis with
  // "incomplete CKTunsetup()"), the swept ones before tran (they restore what they sweep)
  const ORDER = ['op', 'tran', 'dc', 'ac', 'noise', 'tf', 'pz', 'sens', 'nf', 'sp'];
  const DECK_ORDER = ['op', 'dc', 'tf', 'ac', 'noise', 'nf', 'sp', 'tran', 'sens', 'pz'];
  const XYCE_ORDER = ['op', 'dc', 'ac', 'noise', 'tran'];
  for (const [k, e] of Object.entries(REG)) e.key = k;
  // the groups of the Choose Analyses dialog and the order of its types (by group, then display order)
  const GROUPS = ['DC', 'Time domain', 'Small signal', 'RF and noise'];
  const CHOOSE_ORDER = GROUPS.flatMap((g) => ORDER.filter((k) => REG[k].group === g));
  // result kinds (raw files) in the order the outputs' "auto" analysis tries them
  const KINDS = ['tran', 'ac', 'dc', 'noise', 'nf', 'sp', 'tf', 'sens', 'pz', 'op'];
  const ALL_KINDS = ['op', 'tran', 'dc', 'ac', 'noise', 'noiseint', 'tf', 'pz', 'sens', 'nf', 'sp'];

  const get = (k) => REG[k] || null;
  // in the list of chosen analyses (a state without added: the enabled ones are) / in the list and switched on: only
  // those run, whatever enabled says otherwise
  const isAdded = (a) => !!(a && (a.added == null ? a.enabled : a.added));
  const isOn = (a) => !!(a && a.enabled && isAdded(a));
  // an analysis' arguments with the defaults of the fields it lacks (states of older versions, tests that set a few)
  function args(k, a, tech) { const e = REG[k]; return e ? { ...e.defaults(tech), ...(a || {}) } : { ...(a || {}) }; }
  // state.analyses of a saved state -> every analysis present, missing fields filled in; unknown keys and fields kept;
  // an analysis without added is in the list when it is enabled (a new state: op and tran)
  function migrate(an, tech) {
    const out = { ...(an || {}) };
    for (const k of ORDER) {
      out[k] = { ...REG[k].defaults(tech), ...(an && an[k] ? an[k] : {}) };
      if (out[k].added == null) out[k].added = !!out[k].enabled;
    }
    return out;
  }
  // the list of chosen analyses (keys in display order)
  const chosen = (an) => ORDER.filter((k) => isAdded((an || {})[k]));
  // put an analysis (its settings a, default: the stored ones) into the list / take it out (its settings stay)
  function addTo(an, k, a = null) { an[k] = { ...(a || an[k] || {}), added: true }; return an[k]; }
  function removeFrom(an, k) { an[k] = { ...(an[k] || {}), added: false, enabled: false }; return an[k]; }
  // the type the Choose Analyses dialog shows first: the first one not yet in the list
  const firstNotAdded = (an) => CHOOSE_ORDER.find((k) => !isAdded((an || {})[k])) || CHOOSE_ORDER[0];
  function issue(k, a, ctx = null) {
    const e = REG[k];
    if (!e || !isOn(a)) return null;
    return e.issue(args(k, a), ctx) || null;
  }
  // required fields still unset of an analysis that runs (the window asks for them on Run)
  function missing(k, a, ctx = null) {
    const e = REG[k];
    if (!e || !isOn(a)) return [];
    const x = args(k, a);
    const out = e.fields.filter((f) => f.key && f.required && (!f.when || f.when(x, ctx)) && f.required(x, ctx) && !has(x[f.key])).map((f) => f.key);
    for (const m of e.missing ? e.missing(x, ctx) : []) if (!out.includes(m)) out.push(m);
    return out;
  }
  // the question at Run for the missing fields: "S-parameters: choose the input port and the output port"
  function askText(k, keys) {
    const e = REG[k];
    if (!e || !keys.length) return '';
    const what = keys.map((key) => { const f = e.fields.find((x) => x.key === key); return f ? f.ask || `the ${f.label.charAt(0).toLowerCase()}${f.label.slice(1)}` : key; });
    return `${e.label}: choose ${what.length > 1 ? what.slice(0, -1).join(', ') + ' and ' + what[what.length - 1] : what[0]}`;
  }
  // what the designer must do first when the design cannot give a missing field a value (no choice in the select):
  // the text, or null when the form can be completed
  const HOW = {
    sources: 'Place an independent source (analogLib vdc, vsin, … or a port) in the top schematic.',
    noiseInputs: 'Place an independent source with an AC magnitude (analogLib vdc, vsin, … or a port) at the input of the testbench.',
    vars: 'Add a design variable (Variables › Add Variable…) or copy them from the cellview.',
    resistors: 'Place an analogLib resistor as the source resistance, or use a port as the input source.',
  };
  function cannotAsk(k, a, ctx) {
    const keys = missing(k, a, ctx);
    if (!keys.length || !ctx) return null;
    if (k === 'sp' && (ctx.ports || []).length < 2 && (keys.includes('inport') || keys.includes('outport'))) return 'Place a port (analogLib port) at the input and one at the output of the testbench, number them 1 and 2.';
    for (const key of keys) {
      const f = REG[k].fields.find((x) => x.key === key);
      if (!f || f.type !== 'select' || Array.isArray(f.options)) continue;
      if (!optionsFor(f, ctx).some((o) => o.value !== '')) return HOW[f.options] || `Nothing in the design can be chosen for ${f.label}.`;
    }
    return null;
  }
  // the analyses to ask for at Run, in display order: on, run by ctx.sim, with required fields unset ->
  // [{ k, keys (missing fields), text (askText), cannot (cannotAsk) }]; skip: keys not to ask again
  function askList(an, ctx, skip = []) {
    const out = [];
    for (const k of ORDER) {
      const a = (an || {})[k];
      if (skip.includes(k) || !isOn(a) || (ctx && ctx.sim && !REG[k].sims.includes(ctx.sim))) continue;
      const keys = missing(k, a, ctx);
      if (keys.length) out.push({ k, keys, text: askText(k, keys), cannot: cannotAsk(k, a, ctx) });
    }
    return out;
  }
  // the fields shown for the current values (when conditions)
  const fieldsFor = (k, a, ctx = null) => (REG[k] ? REG[k].fields.filter((f) => !f.when || f.when(args(k, a), ctx)) : []);
  // the options of a select field whose options name a source in ctx: [{ value, label }]
  function optionsFor(f, ctx) {
    if (Array.isArray(f.options)) return f.options.map((o) => (typeof o === 'object' ? o : { value: o, label: o }));
    const c = ctx || {};
    const src = (c.sources || []).map((s) => ({ value: s.elem, label: s.port ? `${s.elem} (port)` : s.elem }));
    const ports = (c.ports || []).map((p) => ({ value: p.elem, label: `${p.inst} (${p.num})` }));
    const res = (c.resistors || []).map((r) => ({ value: r, label: r }));
    const choose = [{ value: '', label: '(choose)' }], none = [{ value: '', label: '(none)' }];
    switch (f.options) {
      case 'sources': return [...choose, ...src];
      case 'sourcesTemp': return [...choose, ...src, { value: 'temp', label: 'temperature' }];
      case 'sourcesTempNone': return [...none, ...src, { value: 'temp', label: 'temperature' }];
      case 'noiseInputs': return [...choose, ...src];
      case 'ports': return [...choose, ...ports];
      case 'portsNone': return [{ value: '', label: '(choose)' }, ...ports];
      case 'resistors': return [...choose, ...res];
      case 'resistorsNone': return [...none, ...res];
      case 'vars': return [...choose, ...Object.keys(c.vars || {}).map((v) => ({ value: v, label: v }))];
      default: return [];
    }
  }
  // run-bar pills of the analyses that are in the list and enabled: [{ k, text, issue }]
  function pills(an, ctx = null) {
    const out = [];
    for (const k of ORDER) {
      const a = an[k];
      if (!isOn(a)) continue;
      out.push({ k, text: REG[k].pill(args(k, a)), issue: issue(k, a, ctx) });
    }
    return out;
  }
  const cardLines = (k, a) => (REG[k] ? REG[k].card(args(k, a)) : ['']);
  // the analyses that run with a simulator: in the list, enabled, available, complete
  const runnable = (an, ctx, order = ORDER) => order.filter((k) => isOn(an[k]) && REG[k].sims.includes(ctx.sim) && !issue(k, an[k], ctx));
  // ngspice control lines of all analyses that run, in deck order
  function ngspiceLines(an, ctx) {
    const L = [];
    for (const k of runnable(an, { ...ctx, sim: 'ngspice' }, DECK_ORDER)) L.push(...REG[k].ngspice(args(k, an[k]), ctx));
    return L;
  }
  // Xyce statements { key: statement } (one deck each)
  function xyceStatements(an, ctx) {
    const out = {};
    for (const k of runnable(an, { ...ctx, sim: 'xyce' }, XYCE_ORDER)) { const s = REG[k].xyce(args(k, an[k]), ctx); if (s) out[k] = s; }
    return out;
  }
  // the raw files a run must have produced
  const expectedFiles = (an, ctx) => runnable(an, ctx, DECK_ORDER).flatMap((k) => REG[k].files(args(k, an[k])));
  // the deck's port renumbering (sp with an input and an output port): { designer number: deck number } or null
  const deckPortMap = (an, ctx) => (isOn(an.sp) && ctx.sim === 'ngspice' && !issue('sp', an.sp, ctx) ? portMap(args('sp', an.sp), ctx) : null);
  // the JS steps after the simulator; io: { read(name) -> plots | null, write(name, plot) }. Returns error texts
  function postProcess(an, ctx, io) {
    const errs = [];
    for (const k of runnable(an, ctx, DECK_ORDER)) {
      const e = REG[k];
      if (!e.post) continue;
      try { e.post(args(k, an[k]), ctx, io); } catch (err) { errs.push(`${e.label}: ${err.message}`); }
    }
    return errs;
  }
  // a result kind whose values are numbers (one point), not waveforms
  function scalarKind(kind, an) {
    const e = Object.values(REG).find((x) => x.plots.includes(kind));
    if (!e) return false;
    return typeof e.scalar === 'function' ? e.scalar(args(e.key, (an || {})[e.key])) : !!e.scalar;
  }

  return { use, REG, ORDER, DECK_ORDER, KINDS, ALL_KINDS, GROUPS, CHOOSE_ORDER, KB, get, args, migrate, isAdded, isOn, chosen, addTo, removeFrom, firstNotAdded, issue, missing,
    askText, cannotAsk, askList, fieldsFor, optionsFor, pills, cardLines, runnable, ngspiceLines, xyceStatements, expectedFiles, deckPortMap, postProcess,
    scalarKind, siShort, sweepValues, sweepScale, assemble, noiseFigure, portNumbering, portMap, renamePorts, plainCy };
})();

if (typeof parseSI === 'function' && typeof fmtSI === 'function') Analyses.use({ parseSI, fmtSI, spiceNum: typeof spiceNum === 'function' ? spiceNum : null });   // eslint-disable-line no-undef
if (typeof module !== 'undefined') module.exports = { Analyses };
