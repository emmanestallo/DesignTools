// ICD_TEST_JS (Library Manager): ANA corners x temperatures on the SKY130 inverter; AC of an RC low-pass;
// parametric sweep of the resistor.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const out = {};
  // corners
  await Host.openWindow('ana', { key: 'demo_sky/inv_tb', lib: 'demo_sky', cell: 'inv_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  const c = await Host.dev.eval('ana:last', `(async () => {
    ANA.state.analyses.op.enabled = false;
    ANA.state.corners = ['tt', 'ff', 'ss'];
    ANA.state.temps = '-40 27 125';
    ANA.state.outputs = [{ name: 'tpHL', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")', analysis: 'tran', plot: false, spec: '< 100p' },
      { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' }];
    const t0 = Date.now();
    await ANA.run();
    ANA.bottom = 'results'; ANA.renderBottom();
    return { s: (Date.now() - t0) / 1000, runs: ANA.runs.map((r) => [r.label, r.ok, typeof r.values.tpHL === 'number' ? +(r.values.tpHL * 1e12).toFixed(2) : r.values.tpHL]) };
  })()`);
  out.corners = c.value || c.error;
  await sleep(800);
  await Host.dev.snapshot('ana:last', `${OUT}/ana_corners.png`);
  await Host.dev.snapshot('wave', `${OUT}/wave_corners.png`);
  // RC low-pass: AC and a sweep of R
  ws.createCell('demo_sky', 'rc_tb');
  const A = (name, cell, x, y, params, orient = 'R0') => ({ id: 'i' + name, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient, params });
  ws.write('demo_sky', 'rc_tb', 'schematic', 'schematic', {
    instances: [A('V0', 'vdc', 0, 0, { dc: '0', acm: '1', acp: '0' }), A('gnd0', 'gnd', 0, -30, {}), A('R0', 'res', 60, 30, { r: 'rval' }, 'R90'),
      A('C0', 'cap', 120, 0, { c: '1p', ic: '' }), A('gnd1', 'gnd', 120, -30, {})],
    // R0 rotated: pins at (90,30) and (30,30)
    wires: [{ id: 'w1', pts: [[0, 30], [30, 30]] }, { id: 'w2', pts: [[90, 30], [120, 30]] }],
    pins: [], labels: [{ id: 'l1', text: 'in', x: 10, y: 30 }, { id: 'l2', text: 'out', x: 110, y: 30 }], notes: [],
  });
  await Host.openWindow('ana', { key: 'demo_sky/rc_tb', lib: 'demo_sky', cell: 'rc_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  const ac = await Host.dev.eval('ana:last', `(async () => {
    ANA.state.vars = [{ name: 'rval', value: '1k' }];
    ANA.state.analyses.op.enabled = true;
    ANA.state.analyses.tran.enabled = false;
    ANA.state.analyses.ac = { enabled: true, type: 'dec', points: '50', fstart: '1meg', fstop: '100g' };
    ANA.state.outputs = [
      { name: 'gain', expr: 'v(out)', analysis: 'ac', plot: true, spec: '' },
      { name: 'f3db', expr: 'bw(v(out), 3)', analysis: 'ac', plot: false, spec: '' },
      { name: 'ph_f3db', expr: 'value(ph(v(out)), bw(v(out), 3))', analysis: 'ac', plot: false, spec: '' },
      { name: 'g_1g', expr: 'value(db20(v(out)), 1g)', analysis: 'ac', plot: false, spec: '' },
    ];
    await ANA.run();
    const nominal = ANA.runs.map((r) => [r.label, r.ok, r.values.f3db, r.values.ph_f3db, r.values.g_1g, r.error]);
    ANA.state.sweep = { var: 'rval', values: '500 1k 2k' };
    await ANA.run();
    return { nominal, sweep: ANA.runs.map((r) => [r.label, r.ok, r.values.f3db]), errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 5) };
  })()`);
  out.ac = ac.value || ac.error;
  await sleep(1000);
  await Host.dev.snapshot('wave', `${OUT}/wave_ac.png`);
  return out;
})();
