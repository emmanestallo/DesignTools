// ICD_TEST_JS (Library Manager window): the Analysis window saves into the state view it has loaded. A scratch demo
// workspace; the testbench demo_ihp inv_tb gets two state views, anastate (x = 1) and anastate_b (x = 2):
//   1. anastate_b loaded (opened with it), x changed, Session > Save State: anastate_b changes, anastate stays
//      byte-identical
//   2. the same through ANA.saveState()
//   3. anastate loaded (Session > Load State…), saved: only anastate changes
//   4. Save State As… anastate_c: the view appears in the Library Manager, the other two are unchanged, and a following
//      plain save writes anastate_c
//   5. the title bar names the loaded state; opening another state of the open cell from the Library Manager loads it
//   6. a save that cannot be written (read-only state folder) reports the view and leaves the file as it was
// Writes <out>/t_anastate.json; returns { pass, checks }.
//   tests/run.sh tests/t_anastate.js <out>
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const R = { checks: [] };
  const check = (name, ok, got) => { R.checks.push({ name, ok: !!ok, got }); console.log(`[test] ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' got ' + JSON.stringify(got)}`); };
  const finish = () => { R.pass = R.checks.length > 0 && R.checks.every((c) => c.ok); Host.fs.writeJSON(OUT + '/t_anastate.json', R); return R; };
  await load('../../tests/demo_lib.js');
  Host.fs.rm(dir);
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const ws = LM.ws, lib = 'demo_ihp', cell = 'inv_tb';
  const file = (v) => Host.path.join(dir, lib, cell, v, 'ana.json');
  const bytes = (v) => Host.fs.readText(file(v));
  const xOf = (v) => { const d = JSON.parse(bytes(v) || '{}'); return ((d.vars || []).find((x) => x.name === 'x') || {}).value; };
  const ana = async (code) => { const r = await Host.dev.eval('ana:last', code); return r.error ? { error: r.error } : r.value; };

  // a complete state: the one of an Analysis window on another cell (demo_ihp inv), moved to inv_tb
  await Host.openWindow('ana', { key: `${lib}/inv`, lib, cell: 'inv', view: 'schematic', workspace: dir });
  await sleep(1500);
  const base = await ana('JSON.parse(JSON.stringify(ANA.state))');
  const st = (x) => ({ ...base, design: { lib, cell, view: 'schematic' }, vars: [{ name: 'vdd', value: '1.2' }, { name: 'x', value: x }] });
  check('setup: anastate and anastate_b written', !ws.write(lib, cell, 'anastate', 'ana', st('1')) && !ws.write(lib, cell, 'anastate_b', 'ana', st('2')) && xOf('anastate') === '1' && xOf('anastate_b') === '2', [xOf('anastate'), xOf('anastate_b')]);
  const setX = (v) => ana(`(() => { ANA.state.vars.find((x) => x.name === 'x').value = '${v}'; ANA.setDirty(); return true; })()`);
  const menuSave = () => ana(`(() => { const it = ANA.sessionMenu().find((i) => /^Save State/.test(i.label || '') && !/As/.test(i.label)); it.action(); return it.label; })()`);

  // 1. opened with anastate_b, saved through the Session menu
  await Host.openWindow('ana', { key: `${lib}/${cell}`, lib, cell, view: 'schematic', state: 'anastate_b', workspace: dir });
  await sleep(1500);
  const a0 = bytes('anastate'), b0 = bytes('anastate_b');
  check('1. the window loaded anastate_b (x = 2)', (await ana('ANA.state.vars.find((x) => x.name === "x").value')) === '2', null);
  await setX('3');
  const label = await menuSave();
  await sleep(200);
  check('1. Session > Save State: anastate_b changed (x = 3)', xOf('anastate_b') === '3' && bytes('anastate_b') !== b0, { label, x: xOf('anastate_b') });
  check('1. Session > Save State: anastate byte-identical', bytes('anastate') === a0, { x: xOf('anastate') });

  // 2. the same through ANA.saveState()
  await setX('4');
  const ok2 = await ana('ANA.saveState()');
  check('2. ANA.saveState(): anastate_b changed (x = 4), anastate byte-identical', ok2 === true && xOf('anastate_b') === '4' && bytes('anastate') === a0, { ok2, b: xOf('anastate_b'), a: xOf('anastate') });

  // 3. anastate loaded (Load State…, its dialog answered), saved: only anastate changes
  const b3 = bytes('anastate_b');
  const loaded = await ana(`(async () => {
    if (typeof ANA.loadStateDialog !== 'function') { ANA.load('${lib}', '${cell}', 'schematic', 'anastate'); return 'load()'; }
    const real = window.formDialog; window.formDialog = async () => ({ view: 'anastate' });
    try { await ANA.loadStateDialog(); } finally { window.formDialog = real; }
    return 'Load State…';
  })()`);
  await setX('5');
  await menuSave();
  await sleep(200);
  check('3. anastate loaded and saved: anastate changed (x = 5), anastate_b byte-identical', xOf('anastate') === '5' && bytes('anastate_b') === b3, { loaded, a: xOf('anastate'), b: xOf('anastate_b') });

  // 4. Save State As… anastate_c (its name dialog answered), then a plain save
  const a4 = bytes('anastate'), b4 = bytes('anastate_b');
  await setX('6');
  const asr = await ana(`(async () => {
    if (typeof ANA.saveStateAs !== 'function') return 'no Save State As';
    const real = window.promptText; window.promptText = async () => 'anastate_c';
    try { return await ANA.saveStateAs(); } finally { window.promptText = real; }
  })()`);
  await sleep(300);
  LM.refresh(); LM.select(lib, cell, null);
  await sleep(200);
  const viewRows = [...[...document.querySelectorAll('.lm-col')][2].querySelectorAll('.lm-row .nm')].map((e) => e.textContent);
  check('4. Save State As anastate_c: written (x = 6) and listed in the Library Manager', asr === true && xOf('anastate_c') === '6' && viewRows.includes('anastate_c'), { asr, viewRows });
  check('4. Save State As: anastate and anastate_b unchanged', bytes('anastate') === a4 && bytes('anastate_b') === b4, null);
  await setX('7');
  await ana('ANA.saveState()');
  check('4. the following plain save writes anastate_c (x = 7), the others unchanged', xOf('anastate_c') === '7' && bytes('anastate') === a4 && bytes('anastate_b') === b4, { c: xOf('anastate_c') });

  // 5. the title names the loaded state; another state of the open cell, opened from the Library Manager, is loaded
  const t5 = await ana('(document.querySelector(".tb-title") || {}).textContent');
  check('5. the title names the loaded state (anastate_c)', /state anastate_c\b/.test(t5), t5);
  LM.openANA(lib, cell, 'anastate_b');
  await sleep(800);
  const t5b = await ana('({ title: (document.querySelector(".tb-title") || {}).textContent, x: ANA.state.vars.find((x) => x.name === "x").value })');
  check('5. Library Manager opens anastate_b of the open cell: loaded (x = 4), named in the title', t5b.x === '4' && /state anastate_b\b/.test(t5b.title), t5b);

  // 6. a failed save: the state folder read-only; the error names the view; the file stays as it was
  const fb = Host.path.dirname(file('anastate_b'));
  const b6 = bytes('anastate_b');
  await Host.proc.run({ cmd: 'chmod', args: ['a-w', fb] });
  await setX('8');
  const r6 = await ana(`(() => { const ok = ANA.saveState(); return { ok, log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(-1)[0] || '' }; })()`);
  await Host.proc.run({ cmd: 'chmod', args: ['u+w', fb] });
  check('6. failed save: reported with the view, file intact', r6.ok === false && /anastate_b/.test(r6.log) && bytes('anastate_b') === b6, r6);
  check('6. no temporary file left beside the state', Host.fs.list(fb).every((e) => e.name === 'ana.json'), Host.fs.list(fb).map((e) => e.name));
  await Host.dev.snapshot('ana:last', OUT + '/ana_state.png');
  return finish();
})();
