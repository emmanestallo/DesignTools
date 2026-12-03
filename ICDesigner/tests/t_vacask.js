// ICD_TEST_JS (Library Manager window): analogLib on VACASK against ngspice.
//   Each testbench (analogLib only, connected by labels at the pins) is netlisted for both simulators, run, and
//   the results read back with Raw/Expr. VACASK results go through Vacask.convertResults, so the same
//   expressions read both. Finally one testbench runs through the Analysis window with the VACASK simulator.
//   tests/run.sh tests/t_vacask.js <out>
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  // the page's scripts declare these with const (global bindings, not properties of window): typeof sees them, window[g]
  // does not (the Library Manager page has vacask.js already: loading it again throws 'already been declared')
  if (typeof Netlist === 'undefined') await load('../shared/netlist.js');
  if (typeof Raw === 'undefined') await load('../shared/raw.js');
  if (typeof Expr === 'undefined') await load('../shared/expr.js');
  if (typeof Vacask === 'undefined') await load('../shared/vacask.js');
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  LM.openWorkspace(dir);
  const lib = 'vk_test';
  ws.createLib(lib, 'ihp-sg13g2', dir + '/' + lib);
  const R = { cases: {} };

  // ---------------------------------------------------------------- schematic helpers (labels at pins)
  let n = 0;
  const parts = [];
  const pinsOf = (l, c) => ws.symbol(l, c).pins;
  const put = (cell, name, x, y, params, nets, l = 'analogLib') => {
    const id = 'i' + n++;
    parts.push({ inst: { id, name, lib: l, cell, view: 'symbol', x, y, orient: 'R0', params } });
    for (const p of pinsOf(l, cell)) if (nets[p.name] != null) parts.push({ label: { id: 'l' + n++, text: nets[p.name], x: x + p.x, y: y + p.y } });
  };
  const gnd = (x, y) => put('gnd', 'gnd' + n, x, y, {}, {});
  const save = (cell, pins = []) => {
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'schematic', 'schematic', { instances: parts.filter((p) => p.inst).map((p) => p.inst), wires: [], pins,
      labels: parts.filter((p) => p.label).map((p) => p.label), notes: [] });
    parts.length = 0;
  };
  // ground symbols: a gnd label is enough ('gnd!' is a global net), so tie MINUS pins to 'gnd!'
  const G = 'gnd!';

  // ---------------------------------------------------------------- simulation helper
  const ctl = (a) => {
    const L = ['set filetype=binary'];
    if (a.op && a.op.enabled) L.push('op', 'write op.raw all');
    if (a.dc && a.dc.enabled) L.push(`dc ${a.dc.src} ${a.dc.start} ${a.dc.stop} ${a.dc.step}`, 'write dc.raw all');
    if (a.ac && a.ac.enabled) L.push(`ac dec ${a.ac.points} ${a.ac.fstart} ${a.ac.fstop}`, 'write ac.raw all');
    if (a.noise && a.noise.enabled) L.push(`noise v(${a.noise.out}) ${a.noise.src} dec ${a.noise.points} ${a.noise.fstart} ${a.noise.fstop}`, 'setplot noise1', 'write noise.raw all', 'setplot noise2', 'write noiseint.raw all');
    if (a.tran && a.tran.enabled) L.push(`tran ${a.tran.step || '1p'} ${a.tran.stop}${a.tran.maxstep ? ' 0 ' + a.tran.maxstep : ''}${a.tran.uic ? ' uic' : ''}`, 'write tran.raw all');
    L.push('quit');
    return L;
  };
  const tools = Host.tools().tools;
  async function sim(cell, simName, analyses, vars = {}) {
    const top = { lib, cell, view: 'schematic' };
    const nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', sim: simName, vars });
    if (nl.errors.length) return { errors: nl.errors };
    const rdir = `${OUT}/runs/${cell}_${simName}`;
    Host.fs.rm(rdir);
    Host.fs.mkdir(rdir);
    const log = [];
    let res;
    if (simName === 'vacask') {
      const vaLoads = Vacask.stage(ws, nl, rdir);
      const deck = Vacask.deck(top, { title: cell, vars, temp: '27', analyses, vaLoads }, nl);
      Host.fs.writeText(rdir + '/input.sim', deck);
      res = await Host.proc.run({ cmd: tools.vacask, args: ['input.sim'], cwd: rdir, env: Vacask.env(), timeout: 600 }, (l) => log.push(l));
      const ran = Object.keys(analyses).filter((k) => analyses[k].enabled);
      const errs = Vacask.convertResults(rdir, ran, { dcScale: 'v-sweep' });
      if (errs.length) log.push(...errs);
    } else {
      const deck = Netlist.simDeck(ws, top, { title: cell, tech: 'ihp-sg13g2', models: [], vars, temp: '27', control: ctl(analyses) }, nl);
      Host.fs.writeText(rdir + '/input.cir', deck);
      res = await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'input.cir'], cwd: rdir, timeout: 600 }, (l) => log.push(l));
    }
    const plots = {};
    for (const k of ['op', 'dc', 'ac', 'noise', 'noiseint', 'tran']) {
      const u8 = Host.fs.readBinary(`${rdir}/${k}.raw`);
      if (u8) plots[k] = Raw.parse(u8)[0];
    }
    return { code: res.code, plots, log: log.filter((l) => /error|abort|warning|not found|fail/i.test(l)).slice(0, 6) };
  }
  const val = (r, k, expr, vars = {}) => {
    try {
      const v = Expr.run(expr, Expr.plotContext(r.plots[k], vars));
      return Expr.isW(v) ? v.re[0] : v;
    } catch (e) { return 'ERR ' + e.message; }
  };
  // run both simulators, evaluate expressions on each
  async function compare(cell, analyses, probes, vars = {}) {
    const out = {};
    for (const s of ['ngspice', 'vacask']) {
      const r = await sim(cell, s, analyses, vars);
      if (r.errors) { out[s] = { errors: r.errors }; continue; }
      out[s] = { code: r.code, log: r.log, values: Object.fromEntries(probes.map(([k, e]) => [`${k}: ${e}`, val(r, k, e, vars)])) };
    }
    const d = {};
    for (const [k, e] of probes) {
      const a = out.ngspice.values && out.ngspice.values[`${k}: ${e}`], b = out.vacask.values && out.vacask.values[`${k}: ${e}`];
      d[`${k}: ${e}`] = typeof a === 'number' && typeof b === 'number' ? { ngspice: +a.toPrecision(7), vacask: +b.toPrecision(7), relErr: +(Math.abs(a - b) / Math.max(Math.abs(a), 1e-30)).toExponential(2) } : { ngspice: a, vacask: b };
    }
    R.cases[cell] = { diff: d, ngspice: { code: out.ngspice.code, log: out.ngspice.log, errors: out.ngspice.errors }, vacask: { code: out.vacask.code, log: out.vacask.log, errors: out.vacask.errors } };
  }

  // ---------------------------------------------------------------- 1. divider with design variables + subcircuit
  put('res', 'R1', 0, 0, { r: '1k' }, { P: 'a', M: 'b' }); put('res', 'R2', 200, 0, { r: '1k' }, { P: 'b', M: G });
  save('rdiv', [{ id: 'pa', name: 'a', dir: 'inout', x: 0, y: 30, orient: 'R0' }, { id: 'pb', name: 'b', dir: 'inout', x: 0, y: 0, orient: 'R0' }]);
  ws.write(lib, 'rdiv', 'symbol', 'symbol', ICDDemo.symbolFor([{ name: 'a', dir: 'inout' }, { name: 'b', dir: 'inout' }], 'rdiv'));
  put('vdc', 'V0', -200, 0, { dc: 'vsup' }, { PLUS: 'vdd', MINUS: G });
  put('res', 'RL', 100, 0, { r: 'rl' }, { P: 'out', M: G });
  put('rdiv', 'X1', 0, 200, {}, { a: 'vdd', b: 'out' }, lib);
  save('t_div');
  await compare('t_div', { op: { enabled: true }, dc: { enabled: true, src: 'V0', start: '0', stop: '2', step: '0.5' } },
    [['op', 'v(out)'], ['op', 'i(V0)'], ['dc', 'ymax(v(out))']], { vsup: '1.8', rl: '2k' });

  // ---------------------------------------------------------------- 2. RC low-pass: AC and step response
  put('vpulse', 'V1', -200, 0, { v1: '0', v2: '1', td: '1n', tr: '1p', tf: '1p', pw: '50n', per: '100n', acm: '1' }, { PLUS: 'in', MINUS: G });
  put('res', 'R1', 0, 0, { r: '1k' }, { P: 'in', M: 'out' });
  put('cap', 'C1', 100, 0, { c: '1p' }, { P: 'out', M: G });
  save('t_rc');
  await compare('t_rc', { ac: { enabled: true, points: '20', fstart: '1meg', fstop: '10g' }, tran: { enabled: true, stop: '10n', step: '1p', maxstep: '10p' } },
    [['ac', 'mag(v(out))'], ['ac', 'cross(db20(v(out)), -3, 1, "fall")'], ['tran', 'cross(v(out), 0.632121, 1, "rise")'], ['tran', 'v(out)']]);

  // ---------------------------------------------------------------- 3. controlled sources, probe, idc
  put('vdc', 'V2', -200, 0, { dc: '0.5' }, { PLUS: 'c', MINUS: G });
  put('res', 'RC', -100, 0, { r: '1k' }, { P: 'c', M: G });
  put('vcvs', 'E1', 0, 0, { gain: '4' }, { PLUS: 'e', MINUS: G, NCP: 'c', NCM: G });
  put('res', 'RE', 60, 0, { r: '1k' }, { P: 'e', M: G });
  put('vccs', 'G1', 0, 200, { gm: '2m' }, { PLUS: G, MINUS: 'g', NCP: 'c', NCM: G });
  put('res', 'RG', 60, 200, { r: '1k' }, { P: 'g', M: G });
  put('iprobe', 'VP', -200, 300, {}, { PLUS: 'h0', MINUS: 'h1' });
  put('idc', 'I1', -300, 300, { dc: '1m' }, { PLUS: G, MINUS: 'h0' });
  put('res', 'RH', -100, 300, { r: '1k' }, { P: 'h1', M: G });
  put('ccvs', 'H1', 0, 400, { vname: 'P', r: '2k' }, { PLUS: 'hv', MINUS: G });
  put('res', 'RHV', 60, 400, { r: '1k' }, { P: 'hv', M: G });
  put('cccs', 'F1', 0, 500, { vname: 'P', gain: '3' }, { PLUS: G, MINUS: 'fo' });
  put('res', 'RF', 60, 500, { r: '1k' }, { P: 'fo', M: G });
  save('t_ctrl');
  await compare('t_ctrl', { op: { enabled: true } }, [['op', 'v(e)'], ['op', 'v(g)'], ['op', 'v(h1)'], ['op', 'v(hv)'], ['op', 'v(fo)']]);

  // ---------------------------------------------------------------- 4. sine, pwl, diode, switch
  put('vsin', 'V3', -200, 0, { vo: '0.2', va: '0.5', freq: '100meg' }, { PLUS: 's', MINUS: G });
  put('res', 'RS', -100, 0, { r: '1k' }, { P: 's', M: G });
  put('vpwl', 'V4', -200, 200, { pwl: '0 0 2n 1 4n 1 6n 0.2' }, { PLUS: 'p', MINUS: G });
  put('res', 'RP', -100, 200, { r: '1k' }, { P: 'p', M: G });
  put('vdc', 'V5', -200, 400, { dc: '1.2' }, { PLUS: 'dd', MINUS: G });
  put('res', 'RD', -100, 400, { r: '1k' }, { P: 'dd', M: 'da' });
  put('diode', 'D1', 0, 400, { is: '1e-14', n: '1', area: '1' }, { P: 'da', M: G });
  put('sw', 'S1', 0, 600, { vt: '0.5', vh: '0.01', ron: '10', roff: '1g' }, { P: 'dd', M: 'so', NCP: 'p', NCM: G });
  put('res', 'RSO', 100, 600, { r: '1k' }, { P: 'so', M: G });
  save('t_src');
  await compare('t_src', { op: { enabled: true }, tran: { enabled: true, stop: '8n', step: '1p', maxstep: '10p' } },
    [['op', 'v(da)'], ['tran', 'ymax(v(s))'], ['tran', 'ymin(v(s))'], ['tran', 'cross(v(p), 0.5, 1, "rise")'], ['tran', 'ymax(v(so))']]);

  // ---------------------------------------------------------------- 5. resistor noise
  put('vdc', 'V6', -200, 0, { dc: '0', acm: '1' }, { PLUS: 'ni', MINUS: G });
  put('res', 'RN1', 0, 0, { r: '10k' }, { P: 'ni', M: 'no' });
  put('res', 'RN2', 100, 0, { r: '10k' }, { P: 'no', M: G });
  put('cap', 'CN', 200, 0, { c: '1p' }, { P: 'no', M: G });
  save('t_noise');
  await compare('t_noise', { noise: { enabled: true, out: 'no', src: 'V6', points: '10', fstart: '1k', fstop: '100meg' } },
    [['noise', 'onoise_spectrum'], ['noiseint', 'v(onoise_total)']]);

  // ---------------------------------------------------------------- 6. the Analysis window with VACASK
  await Host.openWindow('ana', { key: lib + '/t_rc', lib, cell: 't_rc', view: 'schematic', workspace: dir });
  await sleep(1500);
  const ana = await Host.dev.eval('ana:last', `(async () => {
    ANA.state.simulator = 'vacask';
    const a = ANA.state.analyses;
    a.op.enabled = true; a.tran.enabled = true; a.tran.stop = '10n'; a.tran.maxstep = '10p';
    a.ac.added = true; a.ac.enabled = true; a.ac.fstart = '1meg'; a.ac.fstop = '10g';
    ANA.state.outputs = [{ name: 'tau', expr: 'cross(v(out), 0.632121, 1, "rise")', analysis: 'tran', plot: true, spec: '' },
      { name: 'f3db', expr: 'cross(db20(v(out)), -3, 1, "fall")', analysis: 'ac', plot: true, spec: '' }];
    ANA.render();
    await ANA.run();
    const r = ANA.runs[0] || {};
    return { sim: ANA.sim(), ok: r.ok, error: r.error, values: r.values, deckHead: (ANA.lastDeck || '').split('\\n').slice(0, 3),
      log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8) };
  })()`);
  R.ana = ana.value || ana.error;
  await sleep(500);
  await Host.dev.snapshot('ana:last', `${OUT}/ana_vacask.png`);
  return R;
})();
