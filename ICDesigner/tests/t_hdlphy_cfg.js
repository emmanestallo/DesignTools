// ICD_TEST_JS (Library Manager): after t_hdlphy.js (same out dir): dsm_tb/config binds the HDLPhy block to its
// layout; ANA runs the extracted block (operating point and a short transient).
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  LM.openWorkspace(dir);
  const ws = LM.ws;
  ws.write('demo_sky', 'dsm_tb', 'config', 'config', { top: { lib: 'demo_sky', cell: 'dsm_tb', view: 'schematic' }, viewList: ['schematic', 'symbol'],
    cellBindings: { 'demo_sky/MASH11DSM': 'layout' }, instBindings: {}, extraction: { parasitics: 'none' } });
  await Host.openWindow('ana', { key: 'demo_sky/dsm_tb/config', lib: 'demo_sky', cell: 'dsm_tb', view: 'config', workspace: dir });
  await sleep(1500);
  const r = await Host.dev.eval('ana:last', `(async () => {
    ANA.state.design.view = 'config';
    ANA.state.vars = [{ name: 'vdd', value: '1.8' }];
    ANA.state.analyses.op.enabled = true;
    ANA.state.analyses.tran = { enabled: true, stop: '16n', step: '20p', start: '', maxstep: '', uic: false };
    ANA.state.outputs = [
      { name: 'qe0', expr: 'v(QE_OUT[0])', analysis: 'tran', plot: true, spec: '' },
      { name: 'qe0_end', expr: 'final(v(QE_OUT[0]))', analysis: 'tran', plot: false, spec: '' },
      { name: 'qe15_end', expr: 'final(v(QE_OUT[15]))', analysis: 'tran', plot: false, spec: '' },
      { name: 'dsm0_end', expr: 'final(v(DSM_OUT[0]))', analysis: 'tran', plot: false, spec: '' },
      { name: 'iddq', expr: '-i(V0)', analysis: 'op', plot: false, spec: '' },
    ];
    const t0 = Date.now();
    await ANA.run();
    const r = ANA.runs[0] || {};
    const deck = (ANA.lastDeck || '').split('\\n').filter((l) => /include|^XI0/i.test(l));
    const inc = deck.find((l) => /extract/.test(l));
    let ext = null;
    if (inc) { const f = inc.match(/"([^"]+)"/)[1]; const t = Host.fs.readText(f) || ''; ext = { lines: t.split('\\n').length, cont: t.split('\\n').filter((l) => l.startsWith('+')).length,
      subckts: (t.match(/^\\.subckt/gim) || []).length, prefixed: (t.match(/^\\.subckt x_MASH11DSM__/gim) || []).length, calls: t.split('\\n').filter((l) => /^X/.test(l)).length,
      unresolved: [...new Set(t.split('\\n').filter((l) => /^X/.test(l)).map((l) => l.trim().split(/\\s+/).pop()).filter((n) => !new RegExp('^\\\\.subckt\\\\s+' + n.replace(/[[\\]$]/g, '.') + '\\\\s', 'im').test(t) && !/^sky130_fd_pr__/.test(n)))].slice(0, 5) }; }
    return { ok: r.ok, error: r.error, s: (Date.now() - t0) / 1000, values: Object.fromEntries(Object.entries(r.values || {}).map(([k, v]) => [k, typeof v === 'number' ? v : JSON.stringify(v)])),
      deck, ext, errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8), warns: ANA.lines.filter((l) => l.kind === 'warn').map((l) => l.text).slice(0, 8) };
  })()`);
  await Host.dev.snapshot('ana:last', `${OUT}/hdl_cfg_ana.png`);
  return r.value || r.error;
})();
