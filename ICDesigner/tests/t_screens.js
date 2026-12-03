// ICD_TEST_JS (Library Manager): a screenshot tour of all windows and functions (docs/screenshots, docs/SCREENSHOTS.md).
// tests/run.sh tests/t_screens.js <out> libmgr --size 1600x1000 --test-arg ws=<empty workspace folder> --test-arg hdlphyRun=<HDLPhy project folder>
// ws (default <out>/ws): the demo workspace, shown in the shots (title bar, console, status bars): a neutral folder such
// as /tmp/icd-demo/ws (tests/shots.sh); the .pdk-scoped workspace of 57 goes beside it (<ws>/../pdk_sky130/amp_ws).
// Every capture goes through tests/shot_guard.js: the run fails if a window shows a scratch path or the home directory.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const RUN = window.host.launch.args.hdlphyRun;
  const dir = window.host.launch.args.ws || OUT + '/ws';
  const shots = [], log = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const shot = async (kind, name, wait = 600) => { await sleep(wait); const r = await ShotGuard.snapshot(kind, `${OUT}/${name}.png`); shots.push(name + (r && r.error ? ' ERROR ' + r.error : '')); };
  const ev = async (kind, fn, ...args) => { const r = await Host.dev.eval(kind, `(${fn})(...${JSON.stringify(args)})`); if (r.error) log.push(`${kind}: ${r.error}`); return r.value; };
  const escHere = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const esc = (kind) => ev(kind, () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; });
  const openEd = async (lib, cell, view, wait = 1800) => { await Host.openWindow('editor', { open: { lib, cell, view }, workspace: dir }); await sleep(wait); };
  const pick = (kind, libName, cellRe) => ev(kind, async (libName, cellRe) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(500);
    const lib = [...document.querySelectorAll('.pick-row')].find((r) => r.textContent.startsWith(libName));
    if (lib) lib.click();
    await sleep(300);
    const cell = [...document.querySelectorAll('.pick-row')].find((r) => new RegExp(cellRe).test(r.textContent));
    if (cell) cell.click();
    return !!cell;
  }, libName, cellRe);

  // ------------------------------------------------------------ demo workspace
  await load('../../tests/shot_guard.js');
  await load('../../tests/demo_lib.js');
  await load('../../tests/demo_layouts.js');
  const ws = ICDDemo.build(dir);
  for (const [lib, tech] of [['demo_sky', 'sky130A'], ['demo_ihp', 'ihp-sg13g2']]) ws.write(lib, 'inv', 'layout', 'layout', ICDDemo.invLayout(tech));
  // an unrouted copy (DRC markers), a wrong schematic (LVS mismatch), a schematic with problems, an RC filter, a config
  const inv = (lib) => JSON.parse(JSON.stringify(ws.read(lib, 'inv', 'schematic')));
  ws.createCell('demo_sky', 'inv_unrouted');
  ws.write('demo_sky', 'inv_unrouted', 'schematic', 'schematic', inv('demo_sky'));
  ws.write('demo_sky', 'inv_unrouted', 'layout', 'layout', { dbu: 0.001, shapes: [], instances: [], pins: [] });
  const bad = inv('demo_ihp');
  bad.instances.find((i) => i.name === 'M1').params.w = '3u';
  ws.createCell('demo_ihp', 'inv_bad');
  ws.write('demo_ihp', 'inv_bad', 'schematic', 'schematic', bad);
  ws.write('demo_ihp', 'inv_bad', 'symbol', 'symbol', ws.read('demo_ihp', 'inv', 'symbol'));
  ws.write('demo_ihp', 'inv_bad', 'layout', 'layout', ICDDemo.invLayout('ihp-sg13g2'));
  const A = (name, cell, x, y, params, orient = 'R0') => ({ id: 'i' + name, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient, params });
  ws.createCell('demo_sky', 'scratch');
  ws.write('demo_sky', 'scratch', 'schematic', 'schematic', {
    instances: [A('R0', 'res', 0, 0, { r: '10k' }), A('C0', 'cap', 100, 0, { c: '1p', ic: '' }), A('C1', 'cap', 200, 0, { c: '2p', ic: '' })],
    wires: [{ id: 'w1', pts: [[0, 30], [0, 70], [60, 70]] }, { id: 'w2', pts: [[100, 30], [100, 60]] }],
    pins: [{ id: 'p1', name: 'a', dir: 'in', x: -60, y: -30, orient: 'R0' }],
    labels: [{ id: 'l1', text: 'x', x: 150, y: 90 }],
    notes: [{ id: 'n1', text: 'a schematic with problems for Check', x: -60, y: 120, size: 8 }],
  });
  ws.write('demo_sky', 'scratch', 'schematic', 'schematic', { ...ws.read('demo_sky', 'scratch', 'schematic'),
    instances: [...ws.read('demo_sky', 'scratch', 'schematic').instances.map((i) => (i.name === 'C1' ? { ...i, name: 'C0' } : i))] });
  ws.createCell('demo_sky', 'rc_tb');
  ws.write('demo_sky', 'rc_tb', 'schematic', 'schematic', {
    instances: [A('V0', 'vdc', 0, 0, { dc: '0', acm: '1', acp: '0' }), A('gnd0', 'gnd', 0, -30, {}), A('R0', 'res', 60, 30, { r: 'rval' }, 'R90'),
      A('C0', 'cap', 120, 0, { c: '1p', ic: '' }), A('gnd1', 'gnd', 120, -30, {})],
    wires: [{ id: 'w1', pts: [[0, 30], [30, 30]] }, { id: 'w2', pts: [[90, 30], [120, 30]] }],
    pins: [], labels: [{ id: 'l1', text: 'in', x: 10, y: 30 }, { id: 'l2', text: 'out', x: 110, y: 30 }], notes: [{ id: 'n1', text: 'RC low-pass, R swept', x: 0, y: 80, size: 8 }],
  });
  ws.write('demo_sky', 'inv_tb', 'config', 'config', { top: { lib: 'demo_sky', cell: 'inv_tb', view: 'schematic' }, viewList: ['schematic', 'symbol'],
    cellBindings: { 'demo_sky/inv': 'layout' }, instBindings: {}, extraction: { parasitics: 'c' } });

  // ------------------------------------------------------------ Library Manager
  LM.openWorkspace(dir);
  LM.select('demo_sky', 'inv', 'symbol');
  await shot('libmgr', '01_library_manager');
  LM.select('sky130_fd_pr', 'nfet_01v8', null);
  await shot('libmgr', '02_library_manager_pdk_devices');
  LM.select('sky130_fd_sc_hd', 'sky130_fd_sc_hd__dfrtp_1', null);
  await shot('libmgr', '03_library_manager_stdcells');
  LM.newLibrary();
  await shot('libmgr', '04_new_library_dialog', 800); escHere();
  LM.select('demo_sky', null, null);
  LM.newCellView({ lib: 'demo_sky' });
  await shot('libmgr', '05_new_cellview_dialog', 800); escHere();
  // a workspace in a folder whose .pdk file names sky130A: only the SKY130 libraries are listed under PDK
  {
    const pdkDir = Host.path.join(Host.path.dirname(dir), 'pdk_sky130'), pws = pdkDir + '/amp_ws';
    Host.fs.mkdir(pdkDir);
    Host.fs.writeText(pdkDir + '/.pdk', 'sky130A\n');
    const pw = Workspace.create(pws);
    if (!pw.lib('amp_sky')) pw.createLib('amp_sky', 'sky130A', pws + '/amp_sky');
    pw.createCell('amp_sky', 'inv');
    for (const v of ['schematic', 'symbol']) pw.write('amp_sky', 'inv', v, v, ws.read('demo_sky', 'inv', v));
    LM.openWorkspace(pws);
    LM.select('amp_sky', 'inv', 'symbol');
    await shot('libmgr', '57_library_manager_pdk_scope', 900);
    LM.openWorkspace(dir);
  }

  // ------------------------------------------------------------ schematic, symbol
  await openEd('demo_sky', 'inv', 'schematic');
  await ev('editor', () => { const ed = Shell.active.ed; ed.fit(); const m = ed.data.instances.find((i) => i.name === 'M1'); ed.selectOnly([m.id]); ed.highlightNet = 'out'; ed.requestDraw(); return 1; });
  await shot('editor', '06_schematic_editor');
  await openEd('demo_sky', 'scratch', 'schematic');
  await ev('editor', async () => { const ed = Shell.active.ed; ed.checkSchematic(); await new Promise((r) => setTimeout(r, 300)); ed.fit(); return 1; });
  await shot('editor', '07_schematic_check');
  await openEd('demo_sky', 'inv_tb', 'schematic');
  await ev('editor', async () => { Shell.showNetlist(Shell.active.doc); await new Promise((r) => setTimeout(r, 300)); Shell.active.ed.fit(); return 1; });
  await shot('editor', '08_schematic_netlist');
  await ev('editor', () => { Shell.togglePanel(false); Shell.active.ed.addInstance(); return 1; });
  await pick('editor', 'sky130_fd_pr', '^nfet_01v8NMOS');
  await shot('editor', '09_add_instance_dialog'); await esc('editor');
  await openEd('demo_sky', 'inv', 'symbol', 1200);
  await ev('editor', () => { Shell.active.ed.fit(); return 1; });
  await shot('editor', '10_symbol_editor');

  // ------------------------------------------------------------ analysis and waveforms
  await openEd('demo_sky', 'inv_tb', 'schematic', 800);
  await Host.openWindow('ana', { key: 'demo_sky/inv_tb', lib: 'demo_sky', cell: 'inv_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  await ev('ana:last', async () => {
    ANA.state.outputs = [
      { name: 'in', expr: 'v(in)', analysis: 'tran', plot: true, spec: '' },
      { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' },
      { name: 'tpHL', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")', analysis: 'tran', plot: false, spec: '< 100p' },
      { name: 'tpLH', expr: 'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', analysis: 'tran', plot: false, spec: '< 80p' },
      { name: 'trise', expr: 'risetime(v(out), 0.1*vdd, 0.9*vdd)', analysis: 'tran', plot: false, spec: '' },
      { name: 'power', expr: '-average(i(V0))*vdd', analysis: 'tran', plot: false, spec: '< 10u' },
      { name: 'i_supply', expr: 'i(V0)', analysis: 'tran', plot: true, spec: '' },
      { name: 'vout_dc', expr: 'v(out)', analysis: 'op', plot: false, spec: '' },
    ];
    ANA.renderRight();
    await ANA.run();
    return 1;
  });
  await shot('ana:last', '11_ana_transient', 1200);
  await ev('editor', () => { Shell.active.ed.fit(); return 1; });
  await shot('editor', '12_schematic_dc_annotation');
  const tpHL = await ev('ana:last', () => { const v = ANA.runs[0] && ANA.runs[0].values.tpHL; return typeof v === 'number' ? v : 68e-12; });
  await ev('wave', (tp) => {
    const g = Wave.graphs.find((x) => x.kind === 'tran' && !x.xy);
    Wave.active = g; g.xr = [0.9e-9, 1.4e-9];
    Wave.cursors = { a: 1.05e-9, b: 1.05e-9 + tp };
    Wave.selTrace = [...Wave.traces.values()].find((t) => t.label === 'out').id;
    Wave.hoverX = 1.25e-9; Wave.render(); return 1;
  }, tpHL);
  await shot('wave', '13_waveforms_transient', 900);
  await Host.setSettings({ themeID: 'lightModern' });
  await sleep(800);
  await ev('wave', () => { Wave.hoverX = 1.25e-9; Wave.drawAll(); return 1; });
  await shot('wave', '63_wave_light_theme', 900);
  await Host.setSettings({ themeID: 'darkModern' });
  await sleep(800);
  await ev('ana:last', () => { ANA.bottom = 'netlist'; ANA.renderBottom(); return 1; });
  await shot('ana:last', '14_ana_netlist');
  await ev('ana:last', () => { ANA.editAnalysis('tran'); return 1; });
  await shot('ana:last', '15_ana_analysis_dialog', 800); await esc('ana:last');
  await ev('ana:last', async () => {
    ANA.state.analyses.op.enabled = false;
    ANA.state.corners = ['tt', 'ff', 'ss']; ANA.state.temps = '-40 27 125';
    ANA.state.outputs = ANA.state.outputs.filter((o) => ['out', 'tpHL', 'tpLH', 'power'].includes(o.name));
    window.icdRun = ANA.run();
    return 1;
  });
  await ev('ana:last', async () => { const t0 = Date.now(); while ((!ANA.running || ANA.running.done < 3) && Date.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 100)); return 1; });
  await shot('ana:last', '58_ana_running', 300);
  await ev('ana:last', async () => { await window.icdRun; ANA.bottomH = 400; ANA.fit(); if (ANA.bottom !== 'results') { ANA.bottom = 'results'; ANA.renderBottom(); } return 1; });
  await shot('ana:last', '16_ana_corners_results', 1200);
  await ev('wave', () => { Wave.cursors = { a: 1.05e-9, b: null }; Wave.active.xr = [0.8e-9, 1.6e-9]; Wave.hoverX = null; Wave.drawAll(); return 1; });
  await shot('wave', '17_waveforms_corners');
  await Host.openWindow('ana', { key: 'demo_sky/rc_tb', lib: 'demo_sky', cell: 'rc_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  await ev('ana:last', async () => {
    ANA.state.vars = [{ name: 'rval', value: '1k' }];
    ANA.state.analyses.op.enabled = false; ANA.state.analyses.tran.enabled = false;
    ANA.state.analyses.ac = { enabled: true, type: 'dec', points: '50', fstart: '1meg', fstop: '100g' };
    ANA.state.sweep = { var: 'rval', values: '500 1k 2k' };
    ANA.state.outputs = [
      { name: 'gain', expr: 'v(out)', analysis: 'ac', plot: true, spec: '' },
      { name: 'f3db', expr: 'bw(v(out), 3)', analysis: 'ac', plot: false, spec: '' },
      { name: 'phase_f3db', expr: 'value(ph(v(out)), bw(v(out), 3))', analysis: 'ac', plot: false, spec: '' },
      { name: 'gain_1g', expr: 'value(db20(v(out)), 1g)', analysis: 'ac', plot: false, spec: '' },
    ];
    await ANA.run();
    ANA.bottom = 'results'; ANA.renderBottom();
    return 1;
  });
  await shot('ana:last', '18_ana_ac_sweep', 1200);
  await ev('wave', () => { Wave.calc('ph(v(out))'); Wave.cursors = { a: 159.15e6, b: null }; Wave.drawAll(); return 1; });
  await shot('wave', '19_waveforms_ac');
  await ev('wave', () => {
    Wave.calc('yvsy(imag(v(out)), real(v(out)))');
    const g = Wave.graphs.find((x) => x.xy);
    const ts = Wave.graphTraces(g);
    for (const t of ts) t.label = 'H(jω) ' + Wave.dsLabel(t).split(' ').slice(1).join(' ');
    Wave.active = g; Wave.cursors = { a: 159.15e6, b: null }; Wave.selTrace = (ts[1] || ts[0]).id; Wave.hoverX = null;
    Wave.render(); return 1;
  });
  await shot('wave', '62_wave_xy_nyquist', 900);
  await ev('ana:last', async () => {
    ANA.state.sweep = { var: 'rval', values: '500 1k bad 2k' };
    ANA.renderLeft();
    await ANA.run();
    ANA.bottom = 'log'; ANA.logSev = 'error'; ANA.logText = ''; ANA.renderBottom();
    return 1;
  });
  await shot('ana:last', '59_ana_log_errors', 1200);

  // ------------------------------------------------------------ RF: NFmin of the IHP LNA against its gate bias (User Guide 9,
  // worked example): the testbench, Run asking for the ports, the analysis window after the sweep, nfmin against vg
  await openEd('demo_ihp', 'lna_tb', 'schematic', 1500);
  await ev('editor', () => { Shell.togglePanel(false); Shell.active.ed.fit(); return 1; });
  await shot('editor', '65_lna_testbench');
  await Host.openWindow('ana', { key: 'demo_ihp/lna_tb', lib: 'demo_ihp', cell: 'lna_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  await ev('ana:last', () => {
    const S = ANA.state;
    S.vars = [{ name: 'vgs', value: '0.9' }, { name: 'vdd', value: '1.2' }];
    S.corners = []; S.temps = '27'; S.sweep = { var: '', values: '' };
    for (const k of Analyses.ORDER) Analyses.removeFrom(S.analyses, k);
    Object.assign(S.analyses.sp, { added: true, enabled: true, inport: '', outport: '', noise: true, sweep: 'source', swsrc: 'VG', swstart: '0.4', swstop: '1.2', swstep: '0.025', swvalues: '', freq: '2.4g' });
    S.outputs = [
      { name: 'nfmin', expr: 'nfmin', analysis: 'sp', plot: true, spec: '' },
      { name: 'nf_50', expr: 'nf', analysis: 'sp', plot: true, spec: '' },
      { name: 's21_db', expr: 'db20(s_2_1)', analysis: 'sp', plot: true, spec: '' },
      { name: 'nfmin_min', expr: 'ymin(nfmin)', analysis: 'sp', plot: false, spec: '< 0.2' },
      { name: 'vg_opt', expr: 'xmin(nfmin)', analysis: 'sp', plot: false, spec: '' },
      { name: 's21_at_opt', expr: 'value(db20(s_2_1), xmin(nfmin))', analysis: 'sp', plot: false, spec: '' },
      { name: 'rn_at_opt', expr: 'value(rn, xmin(nfmin))', analysis: 'sp', plot: false, spec: '' },
      { name: 'nf50_min', expr: 'ymin(nf)', analysis: 'sp', plot: false, spec: '' },
    ];
    ANA.render();
    window.icdRun = ANA.run();
    return 1;
  });
  await sleep(1200);
  await shot('ana:last', '64_ana_choose_sp_ports', 300);
  log.push('lna: ' + JSON.stringify(await ev('ana:last', async () => {
    const f = (k) => document.querySelector(`.ana-ch-form select[data-key="${k}"]`);
    if (!f('inport')) return { error: 'no dialog' };
    f('inport').value = 'VP1'; f('inport').dispatchEvent(new Event('change'));
    f('outport').value = 'VP2'; f('outport').dispatchEvent(new Event('change'));
    [...document.querySelectorAll('.modal .modal-buttons .vs-button')].find((b) => b.textContent === 'OK').click();
    await window.icdRun;
    const r = ANA.runs[0] || {};
    return Object.fromEntries(Object.entries(r.values || {}).filter(([, v]) => typeof v === 'number'));
  })));
  await shot('ana:last', '66_ana_nfmin_sweep', 1200);
  await ev('wave', () => { Wave.cursors = { a: 0.925, b: null }; Wave.hoverX = null; Wave.render(); return 1; });
  await shot('wave', '67_wave_nfmin', 900);

  // ------------------------------------------------------------ X-Y: Lissajous figure of an RC low-pass at its -3 dB frequency
  // (the transient saves from 20 ns, after 20 time constants: the figure is the steady state)
  ws.createCell('demo_sky', 'rc_sine_tb');
  ws.write('demo_sky', 'rc_sine_tb', 'schematic', 'schematic', { ...ws.read('demo_sky', 'rc_tb', 'schematic'),
    instances: ws.read('demo_sky', 'rc_tb', 'schematic').instances.map((i) => (i.name === 'V0' ? A('V0', 'vsin', i.x, i.y, { vo: '0', va: '1', freq: '159.155meg', td: '0', theta: '0', phase: '0', dc: '', acm: '0', acp: '0' })
      : i.name === 'R0' ? { ...i, params: { r: '1k' } } : i)),
    notes: [{ id: 'n1', text: 'RC low-pass driven at its -3 dB frequency (159.155 MHz)', x: 0, y: 80, size: 8 }] });
  await Host.openWindow('ana', { key: 'demo_sky/rc_sine_tb', lib: 'demo_sky', cell: 'rc_sine_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  await ev('ana:last', async () => {
    ANA.state.vars = [];
    ANA.state.analyses.op.enabled = false;
    ANA.state.analyses.tran = { enabled: true, stop: '50n', step: '10p', start: '20n', maxstep: '10p', uic: false };
    ANA.state.outputs = [
      { name: 'in', expr: 'v(in)', analysis: 'tran', plot: true, spec: '' },
      { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' },
      { name: 'lissajous', expr: 'yvsy(v(out), v(in))', analysis: 'tran', plot: true, spec: '' },
      { name: 'vout_pk', expr: 'ymax(v(out))', analysis: 'tran', plot: false, spec: '0.70 0.71' },
      { name: 'phase_deg', expr: '360*159.155meg*(cross(v(out), 0, 1, "rise") - cross(v(in), 0, 1, "rise"))', analysis: 'tran', plot: false, spec: '44 46' },
    ];
    ANA.render();
    await ANA.run();
    return 1;
  });
  await sleep(1200);
  await ev('wave', () => {
    const g = Wave.graphs.find((x) => x.xy);
    Wave.active = g; Wave.cursors = { a: 4 / 159.155e6, b: 4.25 / 159.155e6 };
    Wave.selTrace = Wave.graphTraces(g)[0].id; Wave.hoverX = null;
    Wave.render(); return 1;
  });
  await shot('wave', '61_wave_xy_lissajous', 900);
  await ev('wave', () => {
    const g = Wave.graphs.find((x) => x.kind === 'tran' && !x.xy);
    Wave.active = g; Wave.render();
    const t = [...Wave.traces.values()].find((x) => x.label === 'out');
    Wave.selTrace = t.id; Wave.styleDialog(t); return 1;
  });
  await shot('wave', '60_wave_trace_style', 900); await esc('wave');

  // ------------------------------------------------------------ layout, DRC, LVS
  await openEd('demo_sky', 'inv', 'layout', 2500);
  await ev('editor', async () => { const ed = Shell.active.ed; await ed.ensureDevices(); Shell.togglePanel(false); ed.fit(); ed.selectOnly([ed.data.instances[0].id]); return 1; });
  await shot('editor', '20_layout_sky130', 1000);
  await ev('editor', () => { const ed = Shell.active.ed; ed.sel.clear(); Shell.refreshInspector(); ed.vp.fit([200, 300, 1900, 2700], 10); return 1; });
  await shot('editor', '21_layout_zoom_stipples');
  await ev('editor', async () => { const ed = Shell.active.ed; await ed.runDRC(); await new Promise((r) => setTimeout(r, 300)); ed.fit(); return 1; });
  await shot('editor', '22_drc_clean');
  await ev('editor', async () => { await Shell.active.ed.runLVS(); await new Promise((r) => setTimeout(r, 300)); Shell.active.ed.fit(); return 1; });
  await shot('editor', '23_lvs_match_sky130');
  await openEd('demo_ihp', 'inv', 'layout', 2500);
  await ev('editor', async () => { const ed = Shell.active.ed; await ed.ensureDevices(); await ed.runLVS(); await new Promise((r) => setTimeout(r, 300)); ed.fit(); return 1; });
  await shot('editor', '24_layout_ihp_lvs');
  await openEd('demo_sky', 'inv_unrouted', 'layout', 1500);
  await ev('editor', async () => {
    const ed = Shell.active.ed;
    await ed.fromSchematic(); await ed.save(); await ed.runDRC();
    const r = ed.markers.rules[0];
    await new Promise((res) => setTimeout(res, 300));
    if (r) { r.open = true; ed.renderDrcPanel(ed.lastDRC); ed.selMarker = { rule: r, k: 0 }; const it = r.items[0]; const xs = it.c.map((p) => p[0] * 1000), ys = it.c.map((p) => p[1] * 1000); ed.zoomTo([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]); }
    return 1;
  });
  await shot('editor', '25_drc_markers', 1000);
  await openEd('demo_ihp', 'inv_bad', 'layout', 2000);
  await ev('editor', async () => { const ed = Shell.active.ed; await ed.ensureDevices(); await ed.runLVS(); await new Promise((r) => setTimeout(r, 300)); ed.fit(); return 1; });
  await shot('editor', '26_lvs_mismatch');
  await ev('editor', () => { Shell.togglePanel(false); Shell.active.ed.addVia(); return 1; });
  await shot('editor', '27_via_dialog', 800); await esc('editor');
  await ev('editor', () => { Shell.active.ed.startInstance(); return 1; });
  await pick('editor', 'sg13g2_pr', '^sg13_lv_nmos');
  await shot('editor', '28_layout_add_instance'); await esc('editor');

  // ------------------------------------------------------------ config (mixed schematic / layout)
  await openEd('demo_sky', 'inv_tb', 'config', 1200);
  await shot('editor', '30_config_editor');
  await Host.openWindow('ana', { key: 'demo_sky/inv_tb/config', lib: 'demo_sky', cell: 'inv_tb', view: 'config', workspace: dir });
  await sleep(1500);
  await ev('ana:last', async () => {
    ANA.state.design.view = 'config';
    ANA.state.analyses.op.enabled = false; ANA.state.corners = []; ANA.state.temps = '27';
    ANA.state.outputs = [
      { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' },
      { name: 'tpHL', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")', analysis: 'tran', plot: false, spec: '< 100p' },
      { name: 'tpLH', expr: 'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', analysis: 'tran', plot: false, spec: '< 100p' },
      { name: 'power', expr: '-average(i(V0))*vdd', analysis: 'tran', plot: false, spec: '' },
    ];
    await ANA.run();
    return 1;
  });
  await shot('ana:last', '31_ana_config_extracted_layout', 1200);

  // ------------------------------------------------------------ HDLPhy
  if (RUN) {
    Importers.hdlphyDialog(ws, LM, RUN);
    await shot('libmgr', '40_hdlphy_import_dialog', 900);
    const btn = [...document.querySelectorAll('.modal .vs-button')].find((b) => b.textContent === 'Import');
    if (btn) btn.click();
    await sleep(1500);
    const top = (Importers.hdlphyRuns(RUN)[0] || {}).top || 'MASH11DSM';
    LM.select('demo_sky', top, 'symbol');
    await shot('libmgr', '41_hdlphy_imported');
    await openEd('demo_sky', top, 'schematic', 2500);
    await ev('editor', () => { const ed = Shell.active.ed; ed.vp.fit([-200, -380, 520, 110], 10); return 1; });
    await shot('editor', '42_hdlphy_schematic');
    await openEd('demo_sky', top, 'layout', 2500);
    await ev('editor', () => { Shell.togglePanel(false); Shell.active.ed.fit(); return 1; });
    await shot('editor', '43_hdlphy_layout', 1200);
    await ev('editor', () => { Shell.active.ed.vp.fit([36000, 26000, 46000, 31500], 10); return 1; });
    await shot('editor', '44_hdlphy_layout_zoom', 1200);
    await ev('editor', async () => { const ed = Shell.active.ed; await ed.runLVS(); await new Promise((r) => setTimeout(r, 300)); ed.fit(); return 1; });
    await shot('editor', '45_hdlphy_lvs', 1000);
    // mixed-signal testbench: the block with a clock, reset, supply and a frequency word of 0xC000
    const sym = ws.symbol('demo_sky', top);
    const labels = sym.pins.map((p, k) => {
      let t = p.name;
      const m = /^FREQ_CONT_WORD\[(\d+)\]$/.exec(p.name);
      if (m) t = +m[1] >= 14 ? 'vdd' : 'gnd!';
      else if (p.name === 'VPWR') t = 'vdd'; else if (p.name === 'VGND') t = 'gnd!'; else if (p.name === 'CLK_IN') t = 'clk'; else if (p.name === 'RSTB') t = 'rstb';
      return { id: 'lb' + k, text: t, x: p.x, y: p.y, ...(p.side === 'left' ? { anchor: 'end' } : {}) };
    });
    ws.createCell('demo_sky', 'dsm_tb');
    const b = sym.bbox;
    ws.write('demo_sky', 'dsm_tb', 'schematic', 'schematic', {
      instances: [
        { id: 'iX', name: 'I0', lib: 'demo_sky', cell: top, view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} },
        A('V0', 'vdc', b[0] - 300, 0, { dc: 'vdd', acm: '0', acp: '0' }), A('gnd0', 'gnd', b[0] - 300, -30, {}),
        A('V1', 'vpulse', b[0] - 200, 0, { v1: '0', v2: 'vdd', td: '2n', tr: '100p', tf: '100p', pw: '5n', per: '10n', dc: '', acm: '0' }), A('gnd1', 'gnd', b[0] - 200, -30, {}),
        A('V2', 'vpwl', b[0] - 100, 0, { pwl: '0 0 3n 0 3.1n {vdd}', dc: '', acm: '0' }), A('gnd2', 'gnd', b[0] - 100, -30, {}),
      ],
      wires: [], pins: [],
      labels: [...labels, { id: 'l1', text: 'vdd', x: b[0] - 300, y: 30 }, { id: 'l2', text: 'clk', x: b[0] - 200, y: 30 }, { id: 'l3', text: 'rstb', x: b[0] - 100, y: 30 }],
      notes: [{ id: 'n1', text: `${top} (HDLPhy) in an analog testbench: FCW = 0xC000, 100 MHz clock`, x: b[0] - 320, y: b[3] + 40, size: 9 }],
    });
    ws.write('demo_sky', 'dsm_tb', 'config', 'config', { top: { lib: 'demo_sky', cell: 'dsm_tb', view: 'schematic' }, viewList: ['schematic', 'symbol'],
      cellBindings: { [`demo_sky/${top}`]: 'layout' }, instBindings: {}, extraction: { parasitics: 'none' } });
    await openEd('demo_sky', 'dsm_tb', 'schematic', 1500);
    await ev('editor', () => { Shell.active.ed.fit(); return 1; });
    await shot('editor', '46_mixed_signal_testbench');
    await Host.openWindow('ana', { key: 'demo_sky/dsm_tb/config', lib: 'demo_sky', cell: 'dsm_tb', view: 'config', workspace: dir });
    await sleep(1500);
    await ev('ana:last', async () => {
      ANA.state.design.view = 'config';
      ANA.state.vars = [{ name: 'vdd', value: '1.8' }];
      ANA.state.analyses.op.enabled = false;
      ANA.state.analyses.tran = { enabled: true, stop: '62n', step: '20p', start: '', maxstep: '', uic: false };
      ANA.state.outputs = [
        { name: 'clk', expr: 'v(clk)', analysis: 'tran', plot: true, spec: '' },
        { name: 'DSM_OUT[0]', expr: 'v(DSM_OUT[0])', analysis: 'tran', plot: true, spec: '' },
        { name: 'DSM_OUT[1]', expr: 'v(DSM_OUT[1])', analysis: 'tran', plot: true, spec: '' },
        { name: 'QE_OUT[15]', expr: 'v(QE_OUT[15])', analysis: 'tran', plot: true, spec: '' },
        { name: 'supply_current', expr: 'i(V0)', analysis: 'tran', plot: true, spec: '' },
      ];
      await ANA.run();
      return 1;
    });
    await shot('ana:last', '47_ana_hdlphy_layout_config', 1200);
    await ev('wave', () => { Wave.drawAll(); return 1; });
    await shot('wave', '48_waveforms_hdlphy_layout');
  }
  return { shots, log };
})();
