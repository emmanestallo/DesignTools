// ICD_TEST_JS (Library Manager): import an HDLPhy run (env ICD_HDLPHY_RUN), LVS of the imported layout vs. its
// schematic, and a mixed-signal testbench (block symbol + sources) simulated in ANA.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const RUN = window.host.launch.args.hdlphyRun;
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const out = {};
  const runs = Importers.hdlphyRuns(RUN);
  out.runs = runs.map((r) => ({ top: r.top, pdk: r.pdk, netlist: r.netlist }));
  const run = runs[0];
  const t0 = Date.now();
  const res = Importers.hdlphy(ws, run, 'demo_sky', run.top, { layout: true, schematic: true, symbol: true, decap: true, replace: true });
  out.import = { ok: res.ok, ms: Date.now() - t0, messages: res.messages.map((m) => m.kind + ': ' + m.text) };
  LM.refresh();
  // views
  await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: run.top, view: 'schematic' }, workspace: dir });
  await sleep(2500);
  const chk = await Host.dev.eval('editor', `(() => { const ed = Shell.active.ed; const d = ed.checkSchematic(); return { errors: d.filter((x) => x.kind === 'error').map((x) => x.msg).slice(0, 5), warnings: d.filter((x) => x.kind === 'warning').length, nets: ed.connectivity().nets.size }; })()`);
  out.check = chk.value || chk.error;
  await Host.dev.snapshot('editor', `${OUT}/hdl_sch.png`);
  await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: run.top, view: 'layout' }, workspace: dir });
  await sleep(2500);
  await Host.dev.snapshot('editor', `${OUT}/hdl_lay.png`);
  const lvs = await Host.dev.eval('editor', `(async () => { const ed = Shell.active.ed; await ed.runLVS(); const l = ed.lastLVS || {}; return { ok: l.ok, match: l.match, verdict: l.verdict, error: l.error, details: l.details }; })()`);
  out.lvs = lvs.value || lvs.error;
  await Host.dev.snapshot('editor', `${OUT}/hdl_lvs.png`);
  // mixed-signal testbench: the block, a clock, reset, supplies, a constant frequency word
  const sym = ws.symbol('demo_sky', run.top);
  const labels = [];
  for (const p of sym.pins) {
    let t = p.name;
    if (/^FREQ_CONT_WORD\[(\d+)\]$/.test(p.name)) t = +RegExp.$1 === 0 || +RegExp.$1 === 3 ? 'vdd' : 'gnd!';
    else if (p.name === 'VPWR') t = 'vdd';
    else if (p.name === 'VGND') t = 'gnd!';
    else if (p.name === 'CLK_IN') t = 'clk';
    else if (p.name === 'RSTB') t = 'rstb';
    labels.push({ id: 'lb' + labels.length, text: t, x: p.x, y: p.y });
  }
  const A = (name, cell, x, y, params) => ({ id: 'i' + name, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient: 'R0', params });
  ws.createCell('demo_sky', 'dsm_tb');
  ws.write('demo_sky', 'dsm_tb', 'schematic', 'schematic', {
    instances: [
      { id: 'iX', name: 'I0', lib: 'demo_sky', cell: run.top, view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} },
      A('V0', 'vdc', -400, 0, { dc: 'vdd', acm: '0', acp: '0' }), A('gnd0', 'gnd', -400, -30, {}),
      A('V1', 'vpulse', -320, 0, { v1: '0', v2: 'vdd', td: '2n', tr: '100p', tf: '100p', pw: '5n', per: '10n', dc: '', acm: '0' }), A('gnd1', 'gnd', -320, -30, {}),
      A('V2', 'vpwl', -240, 0, { pwl: '0 0 3n 0 3.1n {vdd}', dc: '', acm: '0' }), A('gnd2', 'gnd', -240, -30, {}),
    ],
    wires: [], pins: [],
    labels: [...labels, { id: 'l1', text: 'vdd', x: -400, y: 30 }, { id: 'l2', text: 'clk', x: -320, y: 30 }, { id: 'l3', text: 'rstb', x: -240, y: 30 }],
    notes: [],
  });
  await Host.openWindow('ana', { key: 'demo_sky/dsm_tb', lib: 'demo_sky', cell: 'dsm_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  const sim = await Host.dev.eval('ana:last', `(async () => {
    ANA.state.vars = [{ name: 'vdd', value: '1.8' }];
    ANA.state.analyses.op.enabled = false;
    ANA.state.analyses.tran = { enabled: true, stop: '60n', step: '20p', start: '', maxstep: '', uic: false };
    ANA.state.outputs = [
      { name: 'clk', expr: 'v(clk)', analysis: 'tran', plot: true, spec: '' },
      { name: 'dsm0', expr: 'v(DSM_OUT[0])', analysis: 'tran', plot: true, spec: '' },
      { name: 'qe0', expr: 'v(QE_OUT[0])', analysis: 'tran', plot: true, spec: '' },
      { name: 'qe0_max', expr: 'ymax(v(QE_OUT[0]))', analysis: 'tran', plot: false, spec: '' },
      { name: 'ivdd_avg', expr: '-average(i(V0))', analysis: 'tran', plot: false, spec: '' },
    ];
    const t0 = Date.now();
    await ANA.run();
    const r = ANA.runs[0] || {};
    return { ok: r.ok, error: r.error, s: (Date.now() - t0) / 1000, values: Object.fromEntries(Object.entries(r.values || {}).map(([k, v]) => [k, typeof v === 'number' ? v : JSON.stringify(v)])),
      errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8) };
  })()`);
  out.sim = sim.value || sim.error;
  await sleep(1500);
  await Host.dev.snapshot('wave', `${OUT}/hdl_wave.png`);
  return out;
})();
