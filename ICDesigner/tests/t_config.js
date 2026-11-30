// ICD_TEST_JS (Library Manager): config view binding the inverter to its layout; ANA runs of the schematic and of
// the config (extracted layout) on both PDKs. IHP: config (devices only, KLayout) and config_c (devices + parasitic
// capacitance, Magic); before config_c a stale cache (stamp without the extractor version, holding the
// devices-only netlist) is planted in layout_c/, which must not be reused.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  await load('../../tests/demo_layouts.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const out = {};
  const outputs = JSON.stringify([
    { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' },
    { name: 'tpHL', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")', analysis: 'tran', plot: false, spec: '' },
    { name: 'tpLH', expr: 'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', analysis: 'tran', plot: false, spec: '' },
    { name: 'power', expr: '-average(i(V0))*vdd', analysis: 'tran', plot: false, spec: '' },
  ]);
  const config = (lib, parasitics) => ({ top: { lib, cell: 'inv_tb', view: 'schematic' }, viewList: ['schematic', 'symbol'],
    cellBindings: { [lib + '/inv']: 'layout' }, instBindings: {}, extraction: { parasitics } });
  for (const [lib, tech] of [['demo_sky', 'sky130A'], ['demo_ihp', 'ihp-sg13g2']]) {
    ws.createCell(lib, 'inv');
    ws.write(lib, 'inv', 'layout', 'layout', ICDDemo.invLayout(tech));
    ws.write(lib, 'inv_tb', 'config', 'config', config(lib, tech === 'sky130A' ? 'c' : 'none'));
    const views = ['schematic', 'config'];
    if (tech !== 'sky130A') { ws.write(lib, 'inv_tb', 'config_c', 'config', config(lib, 'c')); views.push('config_c'); }
    const res = {};
    for (const view of views) {
      await Host.openWindow('ana', { key: `${lib}/inv_tb/${view}`, lib, cell: 'inv_tb', view, workspace: dir });
      await sleep(1500);
      const r = await Host.dev.eval('ana:last', `(async () => {
        const base = Host.path.join(ANA.ws.dir, '.icd_cache', 'extract', '${lib}', 'inv');
        let stale = null;
        if ('${view}' === 'config_c') {
          // a pre-version cache: valid mtime and rec, but the devices-only netlist and no "v" in the stamp
          const none = Host.fs.readJSON(Host.path.join(base, 'layout_none', 'stamp.json'));
          const c = Host.path.join(base, 'layout_c');
          Host.fs.mkdir(c);
          Host.fs.writeText(Host.path.join(c, 'inv.cir'), Host.fs.readText(Host.path.join(base, 'layout_none', 'inv.cir')));
          Host.fs.writeJSON(Host.path.join(c, 'stamp.json'), { mtime: Flow.layoutStamp(ANA.ws, '${lib}', 'inv', 'layout'), rec: { ...none.rec, file: Host.path.join(c, 'inv.cir') } });
          stale = { planted: !Host.fs.readJSON(Host.path.join(c, 'stamp.json')).v };
        }
        ANA.state.design.view = '${view}';
        ANA.state.analyses.op.enabled = false;
        ANA.state.outputs = ${outputs};
        await ANA.run();
        const r = ANA.runs[0] || {};
        if (stale) {
          const st = Host.fs.readJSON(Host.path.join(base, 'layout_c', 'stamp.json'));
          const text = Host.fs.readText(Host.path.join(base, 'layout_c', 'inv.cir')) || '';
          Object.assign(stale, { stampVersion: st && st.v, magicNetlist: /NGSPICE file created/.test(text), capacitors: (text.match(/^C\\d+ /gm) || []).length });
        }
        return { ok: r.ok, error: r.error, values: Object.fromEntries(Object.entries(r.values || {}).map(([k, v]) => [k, typeof v === 'number' ? v : JSON.stringify(v)])),
          errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 6), deck: (ANA.lastDeck || '').split('\\n').filter((l) => /include|XI0|^\\.subckt/i.test(l)),
          log: ANA.lines.filter((l) => /cross-check|warning: /.test(l.text)).map((l) => l.text).slice(0, 8), stale };
      })()`);
      res[view] = r.value || r.error;
      await Host.dev.snapshot('ana:last', `${OUT}/ana_${lib}_${view}.png`);
    }
    out[lib] = res;
    await Host.openWindow('editor', { open: { lib, cell: 'inv_tb', view: 'config' }, workspace: dir });
    await sleep(1000);
    await Host.dev.snapshot('editor', `${OUT}/config_${lib}.png`);
  }
  return out;
})();
