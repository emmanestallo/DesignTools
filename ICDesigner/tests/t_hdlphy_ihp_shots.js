// ICD_TEST_JS (Library Manager): documentation screenshots of an IHP SG13G2 HDLPhy design (docs/screenshots 82-87,
// docs/SCREENSHOTS.md "HDLPhy designs"), the IHP counterparts of 41-48.
//   tests/run.sh tests/t_hdlphy_ihp_shots.js <out> libmgr --size 1600x1000 --test-arg ws=<empty workspace folder> --test-arg hdlphyRun=<IHP HDLPhy project folder>
// ws (default <out>/ws): the demo workspace, shown in the shots: a neutral folder such as /tmp/icd-demo/ws (tests/shots.sh).
// Every capture goes through tests/shot_guard.js: the run fails if a window shows a scratch path or the home directory.
// The block is MASH11DSM retargeted to IHP (FREQ_CONT_WORD = 0xC000, 100 MHz clock, as in the SKY130 shots). Values
// shown in the shots are returned as [test] {...}.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const RUN = window.host.launch.args.hdlphyRun;
  const dir = window.host.launch.args.ws || OUT + '/ws';
  const LIB = 'demo_ihp';
  const R = { shots: [], log: [] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const shot = async (kind, name, wait = 700) => { await sleep(wait); const r = await ShotGuard.snapshot(kind, `${OUT}/${name}.png`); R.shots.push(name + (r && r.error ? ' ERROR ' + r.error : '')); };
  const ev = async (kind, fn, ...args) => { const r = await Host.dev.eval(kind, `(${fn})(...${JSON.stringify(args)})`); if (r.error) R.log.push(`${kind}: ${r.error}`); return r.value; };
  const openEd = async (lib, cell, view, wait = 2500) => { await Host.openWindow('editor', { open: { lib, cell, view }, workspace: dir }); await sleep(wait); };
  await load('../../tests/shot_guard.js');
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const run = Importers.hdlphyRuns(RUN)[0];
  if (!run) return { error: 'no HDLPhy run in ' + RUN };
  const top = run.top;
  Importers.hdlphyDialog(ws, LM, RUN);
  await sleep(900);
  const btn = [...document.querySelectorAll('.modal .vs-button')].find((b) => b.textContent === 'Import');
  if (btn) btn.click();
  await sleep(1500);
  LM.select(LIB, top, 'symbol');
  await shot('libmgr', '82_hdlphy_ihp_imported');
  await openEd(LIB, top, 'schematic');
  R.schematic = await ev('editor', () => { const ed = Shell.active.ed; ed.vp.fit([-200, -380, 520, 110], 10); return { instances: ed.data.instances.length, nets: ed.connectivity().nets.size }; });
  await shot('editor', '83_hdlphy_ihp_schematic');
  await openEd(LIB, top, 'layout');
  await ev('editor', () => { Shell.togglePanel(false); Shell.active.ed.fit(); return 1; });
  await shot('editor', '84_hdlphy_ihp_layout', 1200);
  R.lvs = await ev('editor', async () => { const ed = Shell.active.ed; await ed.runLVS(); await new Promise((r) => setTimeout(r, 300)); ed.fit(); const l = ed.lastLVS || {}; return { match: l.match, verdict: l.verdict, layout: (l.details || {}).layout_devices, schematic: (l.details || {}).schematic_devices }; });
  await shot('editor', '85_hdlphy_ihp_lvs', 1000);
  // the testbench: the block with a clock, reset, supply and a frequency word of 0xC000
  const sym = ws.symbol(LIB, top);
  const labels = sym.pins.map((p, k) => {
    let t = p.name;
    const m = /^FREQ_CONT_WORD\[(\d+)\]$/.exec(p.name);
    if (m) t = +m[1] >= 14 ? 'vdd' : 'gnd!';
    else if (p.name === 'VPWR') t = 'vdd'; else if (p.name === 'VGND') t = 'gnd!'; else if (p.name === 'CLK_IN') t = 'clk'; else if (p.name === 'RSTB') t = 'rstb';
    return { id: 'lb' + k, text: t, x: p.x, y: p.y, ...(p.side === 'left' ? { anchor: 'end' } : {}) };
  });
  const A = (name, cell, x, y, params) => ({ id: 'i' + name, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient: 'R0', params });
  const b = sym.bbox;
  ws.createCell(LIB, 'dsm_tb');
  ws.write(LIB, 'dsm_tb', 'schematic', 'schematic', {
    instances: [
      { id: 'iX', name: 'I0', lib: LIB, cell: top, view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} },
      A('V0', 'vdc', b[0] - 300, 0, { dc: 'vdd', acm: '0', acp: '0' }), A('gnd0', 'gnd', b[0] - 300, -30, {}),
      A('V1', 'vpulse', b[0] - 200, 0, { v1: '0', v2: 'vdd', td: '2n', tr: '100p', tf: '100p', pw: '5n', per: '10n', dc: '', acm: '0' }), A('gnd1', 'gnd', b[0] - 200, -30, {}),
      A('V2', 'vpwl', b[0] - 100, 0, { pwl: '0 0 3n 0 3.1n {vdd}', dc: '', acm: '0' }), A('gnd2', 'gnd', b[0] - 100, -30, {}),
    ],
    wires: [], pins: [],
    labels: [...labels, { id: 'l1', text: 'vdd', x: b[0] - 300, y: 30 }, { id: 'l2', text: 'clk', x: b[0] - 200, y: 30 }, { id: 'l3', text: 'rstb', x: b[0] - 100, y: 30 }],
    notes: [{ id: 'n1', text: `${top} (HDLPhy, IHP SG13G2) in an analog testbench: FCW = 0xC000, 100 MHz clock, vdd = 1.2 V`, x: b[0] - 320, y: b[3] + 40, size: 9 }],
  });
  await openEd(LIB, 'dsm_tb', 'schematic', 1500);
  await ev('editor', () => { Shell.togglePanel(false); Shell.active.ed.fit(); return 1; });
  await shot('editor', '86_hdlphy_ihp_testbench');
  await Host.openWindow('ana', { key: `${LIB}/dsm_tb`, lib: LIB, cell: 'dsm_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  R.sim = await ev('ana:last', async () => {
    ANA.state.vars = [{ name: 'vdd', value: '1.2' }];
    ANA.state.analyses.op.enabled = false;
    ANA.state.analyses.tran = { enabled: true, stop: '62n', step: '20p', start: '', maxstep: '', uic: false };
    ANA.state.outputs = [
      { name: 'clk', expr: 'v(clk)', analysis: 'tran', plot: true, spec: '' },
      { name: 'DSM_OUT[0]', expr: 'v(DSM_OUT[0])', analysis: 'tran', plot: true, spec: '' },
      { name: 'DSM_OUT[1]', expr: 'v(DSM_OUT[1])', analysis: 'tran', plot: true, spec: '' },
      { name: 'QE_OUT[15]', expr: 'v(QE_OUT[15])', analysis: 'tran', plot: true, spec: '' },
      { name: 'supply_current', expr: 'i(V0)', analysis: 'tran', plot: true, spec: '' },
      { name: 'ivdd_avg', expr: '-average(i(V0))', analysis: 'tran', plot: false, spec: '' },
    ];
    ANA.render();
    const t0 = Date.now();
    await ANA.run();
    const r = ANA.runs[0] || {};
    return { ok: r.ok, s: (Date.now() - t0) / 1000, ivdd_avg: r.values && r.values.ivdd_avg };
  });
  await sleep(1500);
  await ev('wave', () => { Wave.hoverX = null; Wave.drawAll(); return 1; });
  await shot('wave', '87_hdlphy_ihp_waveforms', 1200);
  return R;
})();
