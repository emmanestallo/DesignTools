// ICD_TEST_JS (Library Manager): editor interaction with synthetic events; symbol generated from a schematic.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);
  // a new cell: two resistors in series drawn with the editor
  ws.createView('demo_sky', 'divider', 'schematic', 'schematic');
  await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: 'divider', view: 'schematic' }, workspace: dir });
  await sleep(1500);
  const r = await Host.dev.eval('editor', `(async () => {
    const ed = Shell.active.ed;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const at = (x, y) => { const [sx, sy] = ed.vp.toScreen(x, y); const b = ed.cv.getBoundingClientRect(); return { clientX: b.left + sx, clientY: b.top + sy }; };
    const click = (x, y, extra = {}) => { const p = at(x, y); for (const t of ['mousedown', 'mouseup']) (t === 'mouseup' ? window : ed.cv).dispatchEvent(new MouseEvent(t, { bubbles: true, button: 0, ...p, ...extra })); ed.cv.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ...p })); };
    const key = (k, extra = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...extra }));
    ed.vp.scale = 3; ed.vp.centerOn(0, 0);
    // two resistors
    ed.startPlace({ lib: 'analogLib', cell: 'res', view: 'symbol', orient: 'R0', params: { r: '10k' }, name: 'R0' });
    ed.cv.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ...at(0, 40) }));
    click(0, 40); click(0, -40);
    key('Escape');
    // wire between R0.M (0,10) and R1.P (0,-10)
    key('w');
    click(0, 10); click(0, -10);
    key('Escape');
    // pins
    ed.startPin(['top', 'mid', 'bot'], 'inout');
    click(-60, 70); click(60, 0); click(-60, -70);
    // wires from the pins
    key('w'); click(-60, 70); click(0, 70); key('Escape');
    key('w'); click(60, 0); click(0, 0); key('Escape');
    key('w'); click(-60, -70); click(0, -70); key('Escape');
    await sleep(100);
    const nWires = ed.data.wires.length, nInst = ed.data.instances.length;
    // undo / redo of the last wire
    key('u'); const afterUndo = ed.data.wires.length; key('U', { shiftKey: true }); const afterRedo = ed.data.wires.length;
    // move R1 down by 20 with the attached wire stretching
    ed.selectOnly([ed.data.instances[1].id]);
    const before = JSON.stringify(ed.data.wires.map((w) => w.pts));
    ed.moveObjects(ed.selected(), 0, -20);
    const after = JSON.stringify(ed.data.wires.map((w) => w.pts));
    ed.undoStack.push(ed.snapshot()); ed.invalidate();
    const diags = ed.checkSchematic();
    await ed.save();
    await ed.createSymbol();
    const c = ed.connectivity();
    return { nInst, nWires, afterUndo, afterRedo, stretched: before !== after, nets: [...c.nets.keys()].sort(), diags: diags.map((d) => d.kind + ': ' + d.msg),
      inst: Object.fromEntries([...c.instNets.entries()].map(([k, v]) => [ed.data.instances.find((i) => i.id === k).name, v])) };
  })()`);
  await sleep(500);
  await Host.dev.snapshot('editor', `${OUT}/ui_divider.png`);
  await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: 'divider', view: 'symbol' }, workspace: dir });
  await sleep(1000);
  await Host.dev.snapshot('editor', `${OUT}/ui_symbol.png`);
  return r.value || r.error;
})();
