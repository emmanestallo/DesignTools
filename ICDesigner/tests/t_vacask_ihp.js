// ICD_TEST_JS (Library Manager window): IHP SG13G2 devices on VACASK against ngspice.
//   The PDK's VACASK models (libs.tech/vacask, converted by VACASK's sg13g2tovc) against its ngspice models:
//   MOSFET operating points (tt and ff corners), resistors, MIM capacitor, HBT, the demo inverter and a standard
//   cell (transients), and a vaLib comparator driving the transistor inverter. Then one run in the Analysis window.
//   tests/run.sh tests/t_vacask_ihp.js <out>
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
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const ws = LM.ws;
  const lib = 'demo_ihp', T = 'ihp-sg13g2';
  const t = Tech.get(T);
  const R = { vacaskModels: !!Vacask.pdkDir(T), cases: {} };
  const G = 'gnd!';
  const DEV = t.deviceLib, STD = t.stdcellLib;

  let n = 0;
  const parts = [];
  const put = (l, cell, name, params, nets) => {
    const id = 'i' + n++, x = (n % 10) * 300, y = Math.floor(n / 10) * 300;
    parts.push({ inst: { id, name, lib: l, cell, view: 'symbol', x, y, orient: 'R0', params } });
    for (const p of ws.symbol(l, cell).pins) if (nets[p.name] != null) parts.push({ label: { id: 'l' + n++, text: nets[p.name], x: x + p.x, y: y + p.y } });
  };
  const A = (cell, name, params, nets) => put('analogLib', cell, name, params, nets);
  const save = (cell) => {
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'schematic', 'schematic', { instances: parts.filter((p) => p.inst).map((p) => p.inst), wires: [], pins: [], labels: parts.filter((p) => p.label).map((p) => p.label), notes: [] });
    parts.length = 0;
  };
  const models = (corner) => t.models().map((m) => ({ ...m, enabled: true, section: (corner && t.corners[corner] && t.corners[corner][m.role]) || m.section }));
  const tools = Host.tools().tools;
  const ctl = (a) => {
    const L = ['set filetype=binary'];
    if (a.op && a.op.enabled) L.push('op', 'write op.raw all');
    if (a.ac && a.ac.enabled) L.push(`ac dec ${a.ac.points} ${a.ac.fstart} ${a.ac.fstop}`, 'write ac.raw all');
    if (a.tran && a.tran.enabled) L.push(`tran ${a.tran.step || '1p'} ${a.tran.stop}${a.tran.maxstep ? ' 0 ' + a.tran.maxstep : ''}`, 'write tran.raw all');
    L.push('quit');
    return L;
  };
  async function sim(cell, simName, analyses, corner) {
    const top = { lib, cell, view: 'schematic' };
    const nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', sim: simName, vars: {} });
    if (nl.errors.length) return { errors: nl.errors };
    const rdir = `${OUT}/runs/${cell}_${simName}_${corner || 'tt'}`;
    Host.fs.rm(rdir);
    Host.fs.mkdir(rdir);
    const log = [];
    let res;
    if (simName === 'vacask') {
      const deck = Vacask.deck(top, { title: cell, vars: {}, temp: '27', analyses, vaLoads: Vacask.stage(ws, nl, rdir), models: models(corner) }, nl);
      Host.fs.writeText(rdir + '/input.sim', deck);
      res = await Host.proc.run({ cmd: tools.vacask, args: ['input.sim'], cwd: rdir, env: Vacask.env(T), timeout: 900 }, (l) => log.push(l));
      log.push(...Vacask.convertResults(rdir, Object.keys(analyses).filter((k) => analyses[k].enabled), {}));
    } else {
      for (const u of nl.vaUsed.values()) { const c = await VerilogA.ensure(ws, u.lib, u.cell, u.view, { sim: 'ngspice' }); if (!c.ok) return { errors: [c.error] }; }
      const deck = Netlist.simDeck(ws, top, { title: cell, tech: T, models: models(corner), vars: {}, temp: '27', control: ctl(analyses) }, nl);
      Host.fs.writeText(rdir + '/input.cir', deck);
      res = await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'input.cir'], cwd: rdir, env: Tech.spiceEnv(T), timeout: 900 }, (l) => log.push(l));
    }
    const plots = {};
    for (const k of ['op', 'ac', 'tran']) { const u8 = Host.fs.readBinary(`${rdir}/${k}.raw`); if (u8) plots[k] = Raw.parse(u8)[0]; }
    return { code: res.code, plots, log: log.filter((l) => /error|abort|not found|fail/i.test(l)).slice(0, 5) };
  }
  const ev = (r, k, expr) => { if (!r.plots[k]) return 'no ' + k; try { const v = Expr.run(expr, Expr.plotContext(r.plots[k], {})); return Expr.isW(v) ? v.re[0] : v; } catch (e) { return 'ERR ' + e.message; } };
  async function compare(cell, analyses, probes, corner, tol = 0.01) {
    const out = {};
    for (const s of ['ngspice', 'vacask']) {
      const r = await sim(cell, s, analyses, corner);
      out[s] = r.errors ? { errors: r.errors } : { code: r.code, log: r.log, v: probes.map(([k, e]) => ev(r, k, e)) };
    }
    R.cases[cell + (corner ? '@' + corner : '')] = {
      ngspice: out.ngspice.errors || out.ngspice.log, vacask: out.vacask.errors || out.vacask.log,
      probes: probes.map(([k, e], i) => {
        const a = out.ngspice.v && out.ngspice.v[i], b = out.vacask.v && out.vacask.v[i];
        const num = typeof a === 'number' && typeof b === 'number';
        const rel = num ? Math.abs(a - b) / Math.max(Math.abs(a), 1e-30) : null;
        return { expr: `${k}: ${e}`, ngspice: num ? +a.toPrecision(6) : a, vacask: num ? +b.toPrecision(6) : b, relErr: num ? +rel.toExponential(2) : null, pass: num && rel <= tol };
      }),
    };
  }

  // ---------------------------------------------------------------- MOSFET operating points
  A('vdc', 'VG', { dc: '0.8' }, { PLUS: 'g', MINUS: G });
  A('vdc', 'VD', { dc: '1.2' }, { PLUS: 'd', MINUS: G });
  put(DEV, 'sg13_lv_nmos', 'MN', { w: '1u', l: '0.13u', ng: '1', m: '1' }, { D: 'd', G: 'g', S: G, B: G });
  A('vdc', 'VGP', { dc: '0.4' }, { PLUS: 'gp', MINUS: G });
  A('vdc', 'VDP', { dc: '0' }, { PLUS: 'dp', MINUS: G });
  A('vdc', 'VSP', { dc: '1.2' }, { PLUS: 'sp', MINUS: G });
  put(DEV, 'sg13_lv_pmos', 'MP', { w: '2u', l: '0.13u', ng: '2', m: '1' }, { D: 'dp', G: 'gp', S: 'sp', B: 'sp' });
  A('vdc', 'VGH', { dc: '2.0' }, { PLUS: 'gh', MINUS: G });
  A('vdc', 'VDH', { dc: '3.3' }, { PLUS: 'dh', MINUS: G });
  put(DEV, 'sg13_hv_nmos', 'MH', { w: '1u', l: '0.45u', ng: '1', m: '1' }, { D: 'dh', G: 'gh', S: G, B: G });
  save('t_mos');
  for (const corner of [null, 'ff']) await compare('t_mos', { op: { enabled: true } }, [['op', 'i(VD)'], ['op', 'i(VSP)'], ['op', 'i(VDH)']], corner);

  // ---------------------------------------------------------------- resistors, MIM capacitor, HBT
  A('vdc', 'VR', { dc: '1', acm: '1' }, { PLUS: 'r', MINUS: G });
  put(DEV, 'rsil', 'R1', { w: '0.5u', l: '5u', m: '1' }, { P: 'r', M: G, B: G });
  put(DEV, 'rppd', 'R2', { w: '0.5u', l: '5u', b: '0', m: '1' }, { P: 'r', M: 'r2m', B: G });
  A('vdc', 'VR2', { dc: '0' }, { PLUS: 'r2m', MINUS: G });
  put(DEV, 'rhigh', 'R3', { w: '0.5u', l: '5u', b: '0', m: '1' }, { P: 'r', M: 'r3m', B: G });
  A('vdc', 'VR3', { dc: '0' }, { PLUS: 'r3m', MINUS: G });
  A('vdc', 'VC', { dc: '0', acm: '1' }, { PLUS: 'cp', MINUS: G });
  put(DEV, 'cap_cmim', 'C1', { w: '10u', l: '10u', m: '1' }, { P: 'cp', M: G });
  A('vdc', 'VBE', { dc: '0.85' }, { PLUS: 'b', MINUS: G });
  A('vdc', 'VCE', { dc: '1.5' }, { PLUS: 'c', MINUS: G });
  put(DEV, 'npn13G2', 'Q1', { Nx: '1' }, { C: 'c', B: 'b', E: G, S: G });
  save('t_pass');
  await compare('t_pass', { op: { enabled: true }, ac: { enabled: true, points: '1', fstart: '1g', fstop: '1g' } },
    [['op', 'i(VR2)'], ['op', 'i(VR3)'], ['op', 'i(VCE)'], ['ac', 'mag(i(VC))']]);

  // ---------------------------------------------------------------- the demo inverter (schematic hierarchy) and a standard cell
  A('vdc', 'VDD', { dc: '1.2' }, { PLUS: 'vdd', MINUS: G });
  A('vpulse', 'VIN', { v1: '0', v2: '1.2', td: '1n', tr: '50p', tf: '50p', pw: '2n', per: '4n' }, { PLUS: 'in', MINUS: G });
  put(lib, 'inv', 'X1', {}, { in: 'in', out: 'o1', vdd: 'vdd', vss: G });
  A('cap', 'CL1', { c: '20f' }, { P: 'o1', M: G });
  put(STD, 'sg13g2_inv_1', 'X2', {}, Object.fromEntries(ws.symbol(STD, 'sg13g2_inv_1').pins.map((p) => [p.name, { A: 'in', Y: 'o2', VDD: 'vdd', VSS: G }[p.name] || (/vdd/i.test(p.name) ? 'vdd' : /vss/i.test(p.name) ? G : /^y$/i.test(p.name) ? 'o2' : 'in')])));
  A('cap', 'CL2', { c: '20f' }, { P: 'o2', M: G });
  save('t_inv');
  await compare('t_inv', { tran: { enabled: true, stop: '6n', step: '1p', maxstep: '2p' } },
    [['tran', 'cross(v(o1), 0.6, 1, "fall") - 1.025e-9'], ['tran', 'cross(v(o1), 0.6, 1, "rise") - 3.025e-9'],
      ['tran', 'cross(v(o2), 0.6, 1, "fall") - 1.025e-9'], ['tran', 'cross(v(o2), 0.6, 1, "rise") - 3.025e-9']], null, 0.03);

  // ---------------------------------------------------------------- vaLib comparator driving the transistor inverter
  A('vdc', 'VDD', { dc: '1.2' }, { PLUS: 'vdd', MINUS: G });
  A('vsin', 'VS', { vo: '0.6', va: '0.3', freq: '100meg' }, { PLUS: 'sin', MINUS: G });
  A('vdc', 'VT', { dc: '0.6' }, { PLUS: 'th', MINUS: G });
  put('vaLib', 'va_comparator', 'XC', { gain: '1e3', tau: '20p', rout: '100' }, { inp: 'sin', inn: 'th', out: 'c' });
  put(lib, 'inv', 'X1', {}, { in: 'c', out: 'o', vdd: 'vdd', vss: G });
  A('cap', 'CL', { c: '20f' }, { P: 'o', M: G });
  save('t_mixed');
  await compare('t_mixed', { tran: { enabled: true, stop: '25n', step: '1p', maxstep: '5p' } },
    [['tran', 'cross(v(c), 0.6, 2, "rise")'], ['tran', 'cross(v(o), 0.6, 2, "fall")'], ['tran', 'cross(v(o), 0.6, 3, "fall") - cross(v(c), 0.6, 2, "rise")']], null, 0.03);   // the inverter's delay after the comparator

  // ---------------------------------------------------------------- the Analysis window, VACASK, corner ff
  await Host.openWindow('ana', { key: lib + '/t_mos', lib, cell: 't_mos', view: 'schematic', workspace: dir });
  await sleep(1500);
  const ana = await Host.dev.eval('ana:last', `(async () => {
    ANA.state.simulator = 'vacask';
    ANA.state.corners = ['tt', 'ff'];
    const a = ANA.state.analyses; a.op.enabled = true; a.tran.enabled = false;
    ANA.state.outputs = [{ name: 'idn', expr: 'i(VD)', analysis: 'op', plot: false, spec: '' }];
    ANA.render();
    await ANA.run();
    return { runs: ANA.runs.map((r) => ({ label: r.label, ok: r.ok, error: r.error, idn: r.values && r.values.idn })),
      deck: (ANA.lastDeck || '').split('\\n').filter((l) => /^include/.test(l)), log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 6) };
  })()`);
  R.ana = ana.value || ana.error;
  await Host.dev.snapshot('ana:last', `${OUT}/ana_vacask_ihp.png`);
  return R;
})();
