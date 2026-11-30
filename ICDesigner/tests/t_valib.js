// ICD_TEST_JS (Library Manager window): every vaLib cell in an analogLib testbench, simulated with VACASK
// (and the ones marked so with ngspice too, through ICDesigner's OpenVAF), checked against the expected value.
//   tests/run.sh tests/t_valib.js <out>
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  for (const [g, f] of [['Netlist', '../shared/netlist.js'], ['Raw', '../shared/raw.js'], ['Expr', '../shared/expr.js'], ['Vacask', '../shared/vacask.js']]) if (typeof window[g] === 'undefined') await load(f);
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  LM.openWorkspace(dir);
  const lib = 'vl_test';
  ws.createLib(lib, 'ihp-sg13g2', dir + '/' + lib);
  const R = { vaLib: ws.lib('vaLib') && { readOnly: ws.lib('vaLib').readOnly, cells: ws.cells('vaLib').length }, cases: {} };
  const G = 'gnd!';
  const kT = 1.380649e-23 * 300.15;

  let n = 0;
  const parts = [];
  const put = (cell, name, params, nets, l = 'analogLib') => {
    const id = 'i' + n++, x = (n % 10) * 300, y = Math.floor(n / 10) * 300;
    parts.push({ inst: { id, name, lib: l, cell, view: 'symbol', x, y, orient: 'R0', params } });
    for (const p of ws.symbol(l, cell).pins) if (nets[p.name] != null) parts.push({ label: { id: 'l' + n++, text: nets[p.name], x: x + p.x, y: y + p.y } });
  };
  const va = (cell, name, params, nets) => put(cell, name, params, nets, 'vaLib');
  const save = (cell) => {
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'schematic', 'schematic', { instances: parts.filter((p) => p.inst).map((p) => p.inst), wires: [], pins: [], labels: parts.filter((p) => p.label).map((p) => p.label), notes: [] });
    parts.length = 0;
  };
  const tools = Host.tools().tools;
  const ctl = (a) => {
    const L = ['set filetype=binary'];
    if (a.op && a.op.enabled) L.push('op', 'write op.raw all');
    if (a.ac && a.ac.enabled) L.push(`ac dec ${a.ac.points} ${a.ac.fstart} ${a.ac.fstop}`, 'write ac.raw all');
    if (a.noise && a.noise.enabled) L.push(`noise v(${a.noise.out}) ${a.noise.src} dec ${a.noise.points} ${a.noise.fstart} ${a.noise.fstop}`, 'setplot noise1', 'write noise.raw all', 'setplot noise2', 'write noiseint.raw all');
    if (a.tran && a.tran.enabled) L.push(`tran ${a.tran.step || '1p'} ${a.tran.stop}${a.tran.maxstep ? ' 0 ' + a.tran.maxstep : ''}`, 'write tran.raw all');
    L.push('quit');
    return L;
  };
  async function sim(cell, simName, analyses) {
    const top = { lib, cell, view: 'schematic' };
    const nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', sim: simName, vars: {} });
    if (nl.errors.length) return { errors: nl.errors };
    const rdir = `${OUT}/runs/${cell}_${simName}`;
    Host.fs.rm(rdir);
    Host.fs.mkdir(rdir);
    const log = [];
    let res;
    const t0 = Date.now();
    if (simName === 'vacask') {
      const deck = Vacask.deck(top, { title: cell, vars: {}, temp: '27', analyses, vaLoads: Vacask.stage(ws, nl, rdir) }, nl);
      Host.fs.writeText(rdir + '/input.sim', deck);
      res = await Host.proc.run({ cmd: tools.vacask, args: ['input.sim'], cwd: rdir, env: Vacask.env(), timeout: 900 }, (l) => log.push(l));
      log.push(...Vacask.convertResults(rdir, Object.keys(analyses).filter((k) => analyses[k].enabled), {}));
    } else {
      for (const u of nl.vaUsed.values()) {
        const c = await VerilogA.ensure(ws, u.lib, u.cell, u.view, { sim: 'ngspice' });
        if (!c.ok) return { errors: [`compile ${u.cell}: ${c.error}`] };
      }
      const deck = Netlist.simDeck(ws, top, { title: cell, tech: 'ihp-sg13g2', models: [], vars: {}, temp: '27', control: ctl(analyses) }, nl);
      Host.fs.writeText(rdir + '/input.cir', deck);
      res = await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'input.cir'], cwd: rdir, env: Tech.spiceEnv('ihp-sg13g2'), timeout: 900 }, (l) => log.push(l));
    }
    const plots = {};
    for (const k of ['op', 'ac', 'noise', 'noiseint', 'tran']) { const u8 = Host.fs.readBinary(`${rdir}/${k}.raw`); if (u8) plots[k] = Raw.parse(u8)[0]; }
    return { code: res.code, s: (Date.now() - t0) / 1000, plots, log: log.filter((l) => /error|abort|not found|fail/i.test(l)).slice(0, 5) };
  }
  const ev = (r, k, expr) => {
    if (!r.plots || !r.plots[k]) return 'no ' + k;
    try { const v = Expr.run(expr, Expr.plotContext(r.plots[k], {})); return Expr.isW(v) ? v.re[0] : v; } catch (e) { return 'ERR ' + e.message; }
  };
  // checks: [analysis, expression, expected, relative tolerance]
  async function check(cell, analyses, checks, sims = ['vacask']) {
    const out = {};
    for (const s of sims) {
      const r = await sim(cell, s, analyses);
      if (r.errors) { out[s] = { errors: r.errors }; continue; }
      out[s] = { code: r.code, seconds: r.s, log: r.log, checks: checks.map(([k, e, want, tol]) => {
        const got = ev(r, k, e);
        return { expr: `${k}: ${e}`, got: typeof got === 'number' ? +got.toPrecision(6) : got, want: +want.toPrecision(6), pass: typeof got === 'number' && Math.abs(got - want) <= tol * Math.abs(want) };
      }) };
    }
    R.cases[cell] = out;
  }

  // ---------------------------------------------------------------- va_opamp: non-inverting gain 2
  put('vpulse', 'VIN', { v1: '0.3', v2: '0.5', td: '20u', tr: '1n', tf: '1n', pw: '1', per: '0', acm: '1' }, { PLUS: 'in', MINUS: G });
  va('va_opamp', 'XA', { a0: '1e4', gbw: '10meg', sr: '10meg' }, { inp: 'in', inn: 'fb', out: 'out' });
  put('res', 'RF', { r: '1k' }, { P: 'out', M: 'fb' });
  put('res', 'RG', { r: '1k' }, { P: 'fb', M: G });
  // unity-gain buffer, 1 V input step: deep slewing (2*pi*gbw*vd = 6.3e7 V/s >> sr)
  put('vpulse', 'VIN2', { v1: '0.1', v2: '1.1', td: '20u', tr: '1n', tf: '1n', pw: '1', per: '0' }, { PLUS: 'in2', MINUS: G });
  va('va_opamp', 'XB', { a0: '1e4', gbw: '10meg', sr: '10meg' }, { inp: 'in2', inn: 'ob', out: 'ob' });
  save('t_opamp');
  await check('t_opamp', { op: { enabled: true }, ac: { enabled: true, points: '50', fstart: '1k', fstop: '100meg' }, tran: { enabled: true, stop: '25u', step: '10n', maxstep: '10n' } }, [
    // rout = 100 ohm into the 2 kohm feedback divider scales the loop gain by 2000/2100
    // 5e-5: VACASK's default reltol (1e-3) leaves 1.7e-5 here (reltol=1e-6 gives the exact value)
    ['op', 'v(out)', 0.6 / (1 + 2 * 2100 / 2000 / 1e4), 5e-5],
    ['ac', 'cross(db20(v(out)), 3.0206, 1, "fall")', 5e6 * 2000 / 2100, 0.03],
    ['tran', 'ymax(deriv(v(ob)))', 10e6, 0.03],
  ], ['vacask', 'ngspice']);

  // ---------------------------------------------------------------- va_comparator: thresholds, hysteresis
  put('vpwl', 'VR', { pwl: '0 0 10n 1.2 20n 0' }, { PLUS: 'in', MINUS: G });
  put('vdc', 'VT', { dc: '0.6' }, { PLUS: 'th', MINUS: G });
  va('va_comparator', 'XC0', { gain: '1e3', tau: '1p' }, { inp: 'in', inn: 'th', out: 'o0' });
  va('va_comparator', 'XC1', { gain: '1e3', tau: '1p', vhys: '0.1' }, { inp: 'in', inn: 'th', out: 'o1' });
  save('t_comp');
  // the ramp is 0.12 V/ns: 0.6 V at 5 ns; with 0.1 V hysteresis it trips at 0.65 V rising (5.417 ns), 0.55 V falling
  await check('t_comp', { tran: { enabled: true, stop: '20n', step: '1p', maxstep: '5p' } }, [
    ['tran', 'cross(v(o0), 0.6, 1, "rise")', 5e-9, 0.005],
    ['tran', 'cross(v(o1), 0.6, 1, "rise")', 0.65 / 0.12e9, 0.005],
    ['tran', 'cross(v(o1), 0.6, 1, "fall")', 10e-9 + (1.2 - 0.55) / 0.12e9, 0.005],
  ], ['vacask', 'ngspice']);

  // ---------------------------------------------------------------- va_gm, va_multiplier, va_switch, va_sine_source
  put('vdc', 'VG', { dc: '0.1' }, { PLUS: 'gi', MINUS: G });
  va('va_gm', 'XG', { gm: '1m', imax: '1m' }, { inp: 'gi', inn: G, outp: 'go', outn: G });
  put('res', 'RGL', { r: '1k' }, { P: 'go', M: G });
  put('vdc', 'VA', { dc: '0.5' }, { PLUS: 'ma', MINUS: G });
  put('vdc', 'VB', { dc: '0.4' }, { PLUS: 'mb', MINUS: G });
  va('va_multiplier', 'XM', { k: '1' }, { a: 'ma', b: 'mb', out: 'mo' });
  put('vdc', 'VS', { dc: '1' }, { PLUS: 'si', MINUS: G });
  put('vdc', 'VON', { dc: '1.2' }, { PLUS: 'on', MINUS: G });
  va('va_switch', 'XS1', { ron: '100' }, { p: 'si', m: 'so1', ctrl: 'on' });
  put('res', 'RS1', { r: '1k' }, { P: 'so1', M: G });
  va('va_switch', 'XS0', { ron: '100' }, { p: 'si', m: 'so0', ctrl: G });
  put('res', 'RS0', { r: '1k' }, { P: 'so0', M: G });
  va('va_sine_source', 'XSIN', { freq: '100meg', amp: '0.4', vcm: '0.6' }, { out: 'sin' });
  put('res', 'RSIN', { r: '1meg' }, { P: 'sin', M: G });
  save('t_misc');
  await check('t_misc', { op: { enabled: true }, tran: { enabled: true, stop: '20n', step: '5p', maxstep: '5p' } }, [
    ['op', 'v(go)', 1e-3 * Math.tanh(0.1) * 1e3, 1e-6],
    ['op', 'v(mo)', 0.2, 1e-6],
    ['op', 'v(so1)', 1000 / 1100, 1e-4],
    ['op', 'v(so0)', 1e-9, 2],
    ['tran', 'ymax(v(sin))', 1.0, 1e-3],
    ['tran', 'ymin(v(sin))', 0.2, 1e-3],
  ], ['vacask', 'ngspice']);

  // ---------------------------------------------------------------- va_noise_source, va_gm channel noise (small signal)
  put('vdc', 'VNI', { dc: '0', acm: '1' }, { PLUS: 'ni', MINUS: G });
  va('va_noise_source', 'XN', { en: '10n' }, { p: 'ni', n: 'nn' });
  put('res', 'RNN', { r: '1g' }, { P: 'nn', M: G });
  save('t_noisesrc');
  await check('t_noisesrc', { noise: { enabled: true, out: 'nn', src: 'VNI', points: '5', fstart: '1k', fstop: '1meg' } }, [
    // the 1 Gohm load is across the ideal source (through the noise source): only en is left
    ['noise', 'onoise_spectrum', 1e-8, 1e-3],
  ], ['vacask', 'ngspice']);

  // ---------------------------------------------------------------- va_vco + va_divider: excess phase
  put('vdc', 'VCTL', { dc: '0.7' }, { PLUS: 'ctl', MINUS: G });
  va('va_vco', 'XV', { f0: '4g', kvco: '100meg', v0: '0.6', fnom: '4g' }, { ctrl: 'ctl', ph: 'ph', out: 'vo' });
  va('va_divider', 'XD', { n: '40' }, { ph_in: 'ph', ph_out: 'phd' });
  save('t_vco');
  await check('t_vco', { tran: { enabled: true, stop: '1u', step: '1n', maxstep: '0.1n' } }, [
    ['tran', 'ymax(v(ph))', 10e6 * 1e-6, 1e-6],      // +10 MHz for 1 us: 10 cycles of excess phase at the end
    ['tran', 'ymax(v(phd))', 10e6 * 1e-6 / 40, 1e-6],
  ]);

  // ---------------------------------------------------------------- va_sample_hold: holding, and kT/C from the switch noise
  put('vsin', 'VSH', { vo: '0.6', va: '0.3', freq: '13meg' }, { PLUS: 'shi', MINUS: G });
  put('vpulse', 'VCK', { v1: '0', v2: '1.2', td: '0', tr: '50p', tf: '50p', pw: '4.9n', per: '10n' }, { PLUS: 'ck', MINUS: G });
  va('va_sample_hold', 'XH', { ch: '1p', ron: '100', noisy: '0' }, { in: 'shi', clk: 'ck', out: 'sho' });
  put('res', 'RSH', { r: '1meg' }, { P: 'sho', M: G });
  save('t_sh');
  await check('t_sh', { tran: { enabled: true, stop: '100n', step: '10p', maxstep: '20p' } }, [
    // the clock falls at 5 ns: the held value is the input at 5 ns (plus about ron*ch of tracking lag)
    ['tran', 'value(v(sho), 8e-9)', 0.6 + 0.3 * Math.sin(2 * Math.PI * 13e6 * (5.0e-9 - 100e-12)), 0.003],
  ]);
  R.ktc = await ktc();
  return R;

  // held samples of a constant input with the switch noise on: their rms is sqrt(kT/C)
  async function ktc() {
    put('vdc', 'VK', { dc: '0.5' }, { PLUS: 'ki', MINUS: G });
    put('vpulse', 'VKC', { v1: '0', v2: '1.2', td: '0', tr: '50p', tf: '50p', pw: '2n', per: '10n' }, { PLUS: 'kc', MINUS: G });
    va('va_sample_hold', 'XK', { ch: '1p', ron: '100', noisy: '1' }, { in: 'ki', clk: 'kc', out: 'ko' });
    put('res', 'RK', { r: '1meg' }, { P: 'ko', M: G });
    save('t_ktc');
    const cycles = 2000;
    const r = await sim('t_ktc', 'vacask', { tran: { enabled: true, stop: `${cycles * 10}n`, step: '5p', maxstep: '5p', noisefmax: '100g', noisefmin: '1meg', noiseseed: '3' } });
    if (r.errors || !r.plots.tran) return { error: r.errors || r.log };
    const p = r.plots.tran;
    const t = p.re[p.vars.findIndex((v) => v.name === 'time')];
    const y = p.re[p.vars.findIndex((v) => v.name === 'v(ko)')];
    const s = [];
    let j = 0;
    for (let k = 1; k < cycles; k++) {      // sample mid-hold: 6 ns into each period
      const tk = k * 10e-9 + 6e-9;
      while (j < t.length - 1 && t[j + 1] < tk) j++;
      s.push(y[j] + (y[j + 1] - y[j]) * (tk - t[j]) / (t[j + 1] - t[j]));
    }
    const m = s.reduce((a, b) => a + b, 0) / s.length;
    const sd = Math.sqrt(s.reduce((a, b) => a + (b - m) ** 2, 0) / (s.length - 1));
    const want = Math.sqrt(kT / 1e-12);
    return { samples: s.length, mean: +m.toPrecision(6), rms_uV: +(sd * 1e6).toPrecision(4), kTC_uV: +(want * 1e6).toPrecision(4),
      ratio: +(sd / want).toPrecision(4), pass: Math.abs(sd / want - 1) < 0.08, seconds: r.s, points: t.length, log: r.log };
  }
})();
