// ICD_TEST_JS (Library Manager window): demo workspace, then for each PDK: ANA on inv_tb with outputs, run ngspice,
// read the results table, snapshot the ANA and waveform windows.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const result = {};
  for (const lib of ['demo_sky', 'demo_ihp']) {
    await Host.openWindow('ana', { key: lib + '/inv_tb', lib, cell: 'inv_tb', view: 'schematic', workspace: dir });
    await sleep(1500);
    const r = await Host.dev.eval('ana:last', `(async () => {
      ANA.state.outputs = [
        { name: 'in', expr: 'v(in)', analysis: 'tran', plot: true, spec: '' },
        { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' },
        { name: 'tpHL', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")', analysis: 'tran', plot: false, spec: '< 200p' },
        { name: 'tpLH', expr: 'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', analysis: 'tran', plot: false, spec: '< 200p' },
        { name: 'vout_max', expr: 'ymax(v(out))', analysis: 'tran', plot: false, spec: '' },
        { name: 'power', expr: '-average(i(V0))*vdd', analysis: 'tran', plot: false, spec: '' },
        { name: 'vout_op', expr: 'v(out)', analysis: 'op', plot: false, spec: '' },
      ];
      ANA.renderRight();
      await ANA.run();
      const r = ANA.runs[0] || {};
      const vals = {};
      for (const [k, v] of Object.entries(r.values || {})) vals[k] = typeof v === 'number' ? v : JSON.stringify(v);
      return { ok: r.ok, error: r.error, vars: ANA.state.vars, values: vals, log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 5) };
    })()`);
    result[lib] = r.value || r.error;
    await sleep(1500);
    const wv = await Host.dev.eval('wave', 'JSON.stringify(Wave.datasets.map((d) => d.dir))');
    result[lib + '_wave'] = wv.value || wv.error;
    await Host.dev.snapshot('ana:last', `${OUT}/ana_${lib}.png`);
    await Host.dev.snapshot('wave', `${OUT}/wave_${lib}.png`);
  }
  await sleep(500);
  await Host.dev.snapshot('editor', `${OUT}/ed_annot.png`).catch(() => null);
  return result;
})();
