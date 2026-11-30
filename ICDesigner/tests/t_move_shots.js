// ICD_TEST_JS (Library Manager): pictures of schematics after moves and rotations, to look at the rewiring
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const shots = [];
  for (const [cell, code] of [
    ['inv', ''],
    ['inv', "ed.selectOnly([byName('M0').id]); ed.rotateSel('R90');"],
    ['inv', "ed.selectOnly([byName('M1').id]); ed.moveObjects(ed.selected(), 30, 20, true);"],
    ['inv_tb', ''],
    ['inv_tb', "ed.selectOnly([byName('I0').id]); ed.moveObjects(ed.selected(), 40, -30, true);"],
    ['inv_tb', "ed.selectOnly([byName('I0').id]); ed.rotateSel('R90');"],
  ]) {
    await Host.openWindow('editor', { open: { lib: 'demo_sky', cell, view: 'schematic' }, workspace: dir });
    await sleep(1200);
    await Host.dev.eval('editor', `(() => { const ed = Shell.active.ed; const byName = (n) => ed.data.instances.find((i) => i.name === n);
      window.__orig = window.__orig || {}; const k = ed.doc.cell; if (!window.__orig[k]) window.__orig[k] = JSON.stringify(ed.data);
      ed.data = JSON.parse(window.__orig[k]); ${code} ed.sel = new Set(); ed.invalidate(); ed.fit(); ed.requestDraw(); })()`);
    await sleep(600);
    const f = OUT + '/move_' + shots.length + '.png';
    await Host.dev.snapshot('editor', f);
    shots.push(f);
  }
  return shots;
})();
