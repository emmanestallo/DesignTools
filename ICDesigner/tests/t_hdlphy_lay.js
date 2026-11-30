// ICD_TEST_JS: open the imported HDLPhy layout (from a previous t_hdlphy run in <testOut>/ws) and report drawing state.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  LM.openWorkspace(dir);
  await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: 'MASH11DSM', view: 'layout' }, workspace: dir });
  await sleep(3000);
  const r = await Host.dev.eval('editor', `(() => {
    const ed = Shell.active.ed;
    let err = null;
    try { ed.draw(); } catch (e) { err = e.stack; }
    const pls = ed.getPlacements();
    const self = ed.self();
    return { err, scale: ed.vp.scale, ox: ed.vp.ox, oy: ed.vp.oy, w: ed.vp.w, h: ed.vp.h, view: ed.vp.visibleBox(), selfBBox: self.bbox, insts: self.insts.length,
      placements: pls.length, withLayers: pls.filter((p) => p.m.layers.size).length, first: pls.slice(0, 3).map((p) => ({ key: p.key.slice(-60), bbox: p.bbox, layers: p.m.layers.size, depth: p.depth })) };
  })()`);
  await Host.dev.snapshot('editor', `${OUT}/hdl_lay2.png`);
  return r.value || r.error;
})();
