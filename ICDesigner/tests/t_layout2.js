// ICD_TEST_JS (Library Manager): routed inverter layouts on both PDKs, then DRC and LVS from the layout editor.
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
  for (const [lib, tech] of [['demo_sky', 'sky130A'], ['demo_ihp', 'ihp-sg13g2']]) {
    ws.createCell(lib, 'inv');
    ws.write(lib, 'inv', 'layout', 'layout', ICDDemo.invLayout(tech));
    await Host.openWindow('editor', { open: { lib, cell: 'inv', view: 'layout' }, workspace: dir });
    await sleep(1200);
    const r = await Host.dev.eval('editor', `(async () => {
      const ed = Shell.active.ed;
      await ed.ensureDevices();
      ed.fit();
      await ed.runDRC();
      const d = ed.lastDRC || {};
      const drc = { ok: d.ok, error: d.error, engines: d.engines, rules: (ed.markers ? ed.markers.rules : []).map((x) => x.engine + ':' + x.name + ' ' + x.count) };
      await ed.runLVS();
      const l = ed.lastLVS || {};
      return { drc, lvs: { ok: l.ok, match: l.match, verdict: l.verdict, error: l.error, details: l.details && (l.details.circuits ? l.details.circuits.map((c) => c.status + ' pins ' + JSON.stringify(c.pins) + ' nets ' + c.nets.length + ' devs ' + JSON.stringify(c.devices)) : l.details) } };
    })()`);
    out[lib] = r.value || r.error;
    await sleep(500);
    await Host.dev.snapshot('editor', `${OUT}/lay2_${lib}.png`);
  }
  return out;
})();
