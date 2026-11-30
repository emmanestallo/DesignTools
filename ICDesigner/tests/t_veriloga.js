// ICD_TEST_JS (Library Manager window): Verilog-A views.
//   1. a veriloga view from the template (module va_amp: gain, rout), its symbol from the ports, a testbench
//      with the gain set to a design variable; the netlist (N line, .model with {g}, pre_osdi) is checked.
//   2. IHP's r3_cmc.va imported as a veriloga view (with its include file), its OSDI cache seeded with the
//      PDK's compiled r3_cmc.osdi, and simulated in the Analysis window (op): the netlisting, the OSDI
//      loading and the result path without running OpenVAF.
//   3. LVS netlisting of a Verilog-A instance is refused.
//   4. with --test-arg compile=1: va_amp compiled by OpenVAF in the editor and simulated (v(out) = 0.75).
// --test-arg ws=<folder>: the workspace (default <out>/ws). --test-arg shots=1 (documentation shots 50, 51, tests/shots.sh):
// every snapshot goes through tests/shot_guard.js and the run fails if a window shows a scratch path or the home directory.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const args = window.host.launch.args || {};   // --test-arg k=v is merged into the window's args
  const dir = args.ws || OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  if (args.shots === '1') await load('../../tests/shot_guard.js');
  const snapshot = (kind, file) => (args.shots === '1' ? ShotGuard.snapshot(kind, file) : Host.dev.snapshot(kind, file));
  if (typeof Netlist === 'undefined') await load('../shared/netlist.js');
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const ws = LM.ws;
  const lib = 'demo_sky';
  const R = {};
  // labels at the symbol pins connect an instance placed at (x, y), R0
  const at = (cell, x, y, names) => ws.symbol(lib, cell).pins.map((p) => ({ id: `l_${cell}_${p.name}`, text: names[p.name], x: x + p.x, y: y + p.y }));
  const src = (id, name, x, dc, net) => [
    { id, name, lib: 'analogLib', cell: 'vdc', view: 'symbol', x, y: 0, orient: 'R0', params: { dc, acm: '0', acp: '0' } },
    { id: id + 'g', name: 'gnd_' + name, lib: 'analogLib', cell: 'gnd', view: 'symbol', x, y: -30, orient: 'R0', params: {} },
    { label: { id: id + 'l', text: net, x, y: 30 } }];
  const load1k = (id, x, net) => [
    { id, name: 'RL', lib: 'analogLib', cell: 'res', view: 'symbol', x, y: 0, orient: 'R0', params: { r: '1k' } },
    { id: id + 'g', name: 'gnd_RL', lib: 'analogLib', cell: 'gnd', view: 'symbol', x, y: -30, orient: 'R0', params: {} },
    { label: { id: id + 'l', text: net, x, y: 30 } }];
  const sch = (parts, labels) => ({ instances: parts.filter((p) => !p.label), wires: [], pins: [], labels: [...parts.filter((p) => p.label).map((p) => p.label), ...labels], notes: [] });

  // ---------------------------------------------------------------- 1. template module
  R.create = ws.createView(lib, 'va_amp', 'veriloga', 'veriloga') || 'ok';
  R.symbol = ws.vaSymbol(lib, 'va_amp', 'veriloga') || 'ok';
  const info = ws.vaInfo(lib, 'va_amp', 'veriloga');
  R.module = info.module && { name: info.module.name, ports: info.module.ports, params: info.module.params.map((p) => `${p.n}=${p.def} ${p.range}`) };
  R.cellParams = ws.cellParams(lib, 'va_amp').map((p) => p.n);
  ws.createCell(lib, 'va_tb');
  ws.write(lib, 'va_tb', 'schematic', 'schematic', sch([
    ...src('iV', 'V0', -200, '0.5', 'in'),
    { id: 'iA', name: 'I0', lib, cell: 'va_amp', view: 'symbol', x: 0, y: 0, orient: 'R0', params: { gain: 'g' } },
    ...load1k('iR', 200, 'out'),
  ], at('va_amp', 0, 0, { in: 'in', out: 'out' })));
  const nl = Netlist.build(ws, { lib, cell: 'va_tb', view: 'schematic' }, { mode: 'sim', top: 'tb' });
  const deck = Netlist.simDeck(ws, { lib, cell: 'va_tb', view: 'schematic' }, { tech: 'sky130A', models: [], vars: { g: '3' }, control: ['op'] }, nl);
  R.netlist1 = { errors: nl.errors, warnings: nl.warnings, models: nl.models, top: nl.topText.split('\n').filter((l) => /^N/.test(l)), preOsdi: deck.split('\n').filter((l) => /pre_osdi/.test(l)).length };

  // ---------------------------------------------------------------- 2. r3_cmc with the PDK's OSDI
  const pdk = Host.tools().pdkRoot + '/ihp-sg13g2/libs.tech';
  const vaSrc = pdk + '/verilog-a/r3_cmc/r3_cmc.va';
  R.import = Importers.verilogaView(ws, lib, 'r3va', 'veriloga', vaSrc, Host.fs.readText(vaSrc), { symbol: true }) || 'ok';
  const vdir = ws.viewDir(lib, 'r3va', 'veriloga');
  R.importFiles = Host.fs.list(vdir).map((e) => e.name).sort();
  const i2 = ws.vaInfo(lib, 'r3va', 'veriloga');
  R.r3module = i2.module && { name: i2.module.name, ports: i2.module.ports.map((p) => p.name), nParams: i2.module.params.length };
  Host.fs.mkdir(Host.path.dirname(i2.osdi));
  Host.fs.copyFile(pdk + '/ngspice/osdi/r3_cmc.osdi', i2.osdi);
  Host.fs.writeJSON(i2.osdi + '.stamp', { hash: VerilogA.sourceHash(vdir, Host.tools().tools.openvaf), module: 'r3_cmc', seeded: true });
  ws.createCell(lib, 'r3_tb');
  ws.write(lib, 'r3_tb', 'schematic', 'schematic', sch([
    ...src('iV', 'V0', -200, '1', 'x'),
    { id: 'iX', name: 'X0', lib, cell: 'r3va', view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} },
    ...load1k('iR', 200, 'y'),
  ], at('r3va', 0, 0, { n1: 'x', n2: 'y', nc: 'gnd!', dt: 'dt' })));
  await Host.openWindow('ana', { key: lib + '/r3_tb', lib, cell: 'r3_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  const r2 = await Host.dev.eval('ana:last', `(async () => {
    ANA.state.analyses.tran.enabled = false;
    ANA.state.analyses.op.enabled = true;
    ANA.state.outputs = [{ name: 'vy', expr: 'v(y)', analysis: 'op', plot: false, spec: '0.9 0.92' }];
    ANA.renderRight();
    await ANA.run();
    const r = ANA.runs[0] || {};
    return { ok: r.ok, error: r.error, values: r.values, deck: (ANA.lastDeck || '').split('\\n').filter((l) => /^(N|\\.model|pre_osdi)/.test(l)),
      log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8) };
  })()`);
  R.r3sim = r2.value || r2.error;
  await snapshot('ana:last', `${OUT}/ana_r3.png`);

  // ---------------------------------------------------------------- 3. LVS
  const nl3 = Netlist.build(ws, { lib, cell: 'va_tb', view: 'schematic' }, { mode: 'lvs', top: 'subckt' });
  R.lvs = nl3.errors;

  // ---------------------------------------------------------------- editor windows
  await Host.openWindow('editor', { open: { lib, cell: 'va_amp', view: 'veriloga' }, workspace: dir });
  await sleep(1500);
  const ed = await Host.dev.eval('editor', `(() => { const e = Shell.active.ed; return { type: Shell.active.doc.type, cls: e.constructor.name, module: e.mod && e.mod.name, check: e.check().map((d) => d.msg), symbol: e.symbolState() }; })()`);
  R.editor = ed.value || ed.error;
  await snapshot('editor', `${OUT}/ed_veriloga.png`);
  // a parse error shows in the gutter and the problems
  const bad = await Host.dev.eval('editor', `(() => { const e = Shell.active.ed; e.ta.value = e.ta.value.replace('module va_amp(in, out);', 'module va_amp(in, out, extra);'); e.ta.dispatchEvent(new Event('input')); e.reparse(); return { ports: e.mod.ports.map((p) => p.name), check: e.check().map((d) => d.msg), dirty: e.dirty }; })()`);
  R.editorEdit = bad.value || bad.error;
  await Host.dev.eval('editor', `(() => { const e = Shell.active.ed; e.ta.value = e.text = e.ta.value.replace('module va_amp(in, out, extra);', 'module va_amp(in, out);'); e.reparse(); e.setDirty(false); e.paint(); })()`);
  await Host.dev.eval('editor', `Shell.open('${lib}', 'va_tb', 'schematic')`);
  await sleep(800);
  const sel = await Host.dev.eval('editor', `(() => { const e = Shell.active.ed; e.selectOnly(['iA']); Shell.refreshInspector(); return [...document.querySelectorAll('.insp-section')].map((x) => x.textContent); })()`);
  R.inspector = sel.value || sel.error;
  await snapshot('editor', `${OUT}/ed_va_tb.png`);

  // ---------------------------------------------------------------- 4. OpenVAF (optional)
  if (args.compile === '1') {
    await Host.dev.eval('editor', `Shell.open('${lib}', 'va_amp', 'veriloga')`);
    await sleep(500);
    const c = await Host.dev.eval('editor', `(async () => { const e = Shell.active.ed; await e.compile(); return { diags: e.diags, osdi: e.osdiState() }; })()`);
    R.compile = c.value || c.error;
    await Host.openWindow('ana', { key: lib + '/va_tb', lib, cell: 'va_tb', view: 'schematic', workspace: dir });
    await sleep(1500);
    const r4 = await Host.dev.eval('ana:last', `(async () => {
      ANA.state.analyses.tran.enabled = false;
      ANA.state.vars = [{ name: 'g', value: '3' }];
      ANA.state.outputs = [{ name: 'vout', expr: 'v(out)', analysis: 'op', plot: false, spec: '0.749 0.751' }];
      ANA.renderRight();
      await ANA.run();
      const r = ANA.runs[0] || {};
      return { ok: r.ok, error: r.error, values: r.values, log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8) };
    })()`);
    R.vaSim = r4.value || r4.error;
  }
  return R;
})();
