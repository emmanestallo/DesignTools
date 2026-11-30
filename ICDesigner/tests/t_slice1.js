// ICD_TEST_JS for the Library Manager window: builds the demo workspace, opens the inverter in the editor,
// takes snapshots and returns the testbench netlists of both PDKs.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  LM.select('demo_sky', 'inv', 'symbol');
  await sleep(400);
  await Host.dev.snapshot('libmgr', OUT + '/lm.png');
  await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: 'inv', view: 'schematic' }, workspace: dir });
  await sleep(2500);
  await Host.dev.eval('editor', 'Shell.active.ed.checkSchematic(); 1');
  await sleep(300);
  await Host.dev.snapshot('editor', OUT + '/ed_inv.png');
  await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: 'inv_tb', view: 'schematic' }, workspace: dir });
  await sleep(800);
  await Host.dev.snapshot('editor', OUT + '/ed_tb.png');
  const out = {};
  for (const [lib, tech, vdd] of [['demo_sky', 'sky130A', '1.8'], ['demo_ihp', 'ihp-sg13g2', '1.2']]) {
    const r = await Host.dev.eval('editor', `(() => {
      const top = { lib: '${lib}', cell: 'inv_tb', view: 'schematic' };
      const nl = Netlist.build(Shell.ws, top, { mode: 'sim', top: 'tb' });
      const t = Tech.get('${tech}');
      const deck = Netlist.simDeck(Shell.ws, top, { tech: '${tech}', models: t.models(), vars: { vdd: '${vdd}' }, temp: 27,
        control: ['set filetype=binary', 'op', 'write ${OUT}/${lib}_op.raw all', 'tran 10p 20n', 'write ${OUT}/${lib}_tran.raw all', 'quit'] }, nl);
      Host.fs.writeText('${OUT}/${lib}_tb.cir', deck);
      return { errors: nl.errors, warnings: nl.warnings };
    })()`);
    out[lib] = r.value || r.error;
  }
  return out;
})();
