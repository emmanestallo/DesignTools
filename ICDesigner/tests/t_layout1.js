// ICD_TEST_JS (Library Manager): layout views of the demo inverters from their schematics; snapshots; terminal labels.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const out = {};
  for (const lib of ['demo_sky', 'demo_ihp']) {
    if (!ws.hasView(lib, 'inv', 'layout')) ws.createView(lib, 'inv', 'layout', 'layout');
    await Host.openWindow('editor', { open: { lib, cell: 'inv', view: 'layout' }, workspace: dir });
    await sleep(1500);
    const r = await Host.dev.eval('editor', `(async () => {
      const ed = Shell.active.ed;
      await ed.fromSchematic();
      await ed.save();
      const info = {};
      for (const i of ed.data.instances) {
        const m = LayoutDB.instMaster(ed.ws, i);
        info[i.name] = { cell: i.cell, x: i.x, y: i.y, bbox: m && m.bbox, texts: m ? m.texts.map((t) => [t.s, t.l.join('/'), Math.round(t.x), Math.round(t.y)]) : null,
          layers: m ? [...m.layers.keys()] : null };
      }
      ed.fit();
      return info;
    })()`);
    out[lib] = r.value || r.error;
    await sleep(800);
    await Host.dev.snapshot('editor', `${OUT}/lay_${lib}.png`);
  }
  return out;
})();
