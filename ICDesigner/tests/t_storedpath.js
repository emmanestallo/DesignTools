// ICD_TEST_JS (Library Manager window): portable paths in ana.json across two PDK roots. Run by tests/storedpath_app.sh,
// which makes two links to the PDK folder, A and B, and starts ICDesigner three times:
//   phase=save  PDK_ROOT=A: the demo workspace; the Analysis window's state of demo_ihp inv_tb (with an extra include
//               inside the workspace) is saved: ana.json must hold $PDK_ROOT/... model files, the workspace-relative
//               include, and no absolute PDK, link or workspace path. An ana.json in the old absolute form (root A) is
//               written beside it (view anastate_old) and, read and written again, comes out in the stored form.
//   phase=load  PDK_ROOT=B: the state is loaded and an op simulation runs: the model list shows the files under B, the
//               netlist includes the models from B (not A) and the include from the workspace.
//   phase=old   PDK_ROOT=B, A still there: the old absolute state (A) loads and runs; its netlist names the files under A.
//   --test-arg phase=<save|load|old> --test-arg ws=<workspace> --test-arg rootA=<link A> --test-arg rootB=<link B>
// Returns { phase, pass, checks: [{ name, ok, got }] } and writes <out>/t_storedpath_<phase>.json.
(async () => {
  const A = window.host.launch.args || {};
  const OUT = A.testOut || '/tmp';
  const dir = A.ws, rootA = A.rootA, rootB = A.rootB, phase = A.phase;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const R = { phase, pdkRoot: Host.tools().pdkRoot, checks: [] };
  const check = (name, ok, got) => { R.checks.push({ name, ok: !!ok, got }); console.log(`[test] ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' got ' + JSON.stringify(got)}`); };
  const finish = () => { R.pass = R.checks.length > 0 && R.checks.every((c) => c.ok); Host.fs.writeJSON(`${OUT}/t_storedpath_${phase}.json`, R); return R; };
  if (!dir || !rootA || !rootB || !['save', 'load', 'old'].includes(phase)) { check('arguments phase, ws, rootA, rootB', false, A); return finish(); }
  await load('../../tests/demo_lib.js');
  const lib = 'demo_ihp', cell = 'inv_tb';
  const stateFile = (view) => Host.path.join(dir, lib, cell, view, 'ana.json');
  const inc = Host.path.join(dir, 'inc', 'extra params.inc');
  // the Analysis window of the testbench with a state view; resolves when it is ready
  const openAna = async (state) => {
    await Host.openWindow('ana', { key: `${lib}/${cell}`, lib, cell, view: 'schematic', state, workspace: dir });
    await sleep(1500);
  };
  const evalAna = async (code) => { const r = await Host.dev.eval('ana:last', code); return r.error ? { error: r.error } : r.value; };
  // an op run: { ok, error, vout, deck (the netlist text), dir }
  const runOp = () => evalAna(`(async () => {
    ANA.state.simulator = 'ngspice';
    for (const k of Object.keys(ANA.state.analyses)) ANA.state.analyses[k].enabled = k === 'op';
    ANA.state.corners = []; ANA.state.temps = '27'; ANA.state.sweep = { var: '', values: '' };
    ANA.state.outputs = [{ name: 'vout_op', expr: 'v(out)', analysis: 'op', plot: false, spec: '' }];
    await ANA.run();
    const r = ANA.runs[0] || {};
    const deck = r.dir ? Host.fs.readText(Host.path.join(r.dir, 'input.cir')) : null;
    return { ok: r.ok, error: r.error || null, vout: r.values ? r.values.vout_op : null, deck, dir: r.dir || null,
      errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 5) };
  })()`);
  const libLines = (deck) => (deck || '').split('\n').filter((l) => /^\.(lib|include)\s/.test(l));

  if (phase === 'save') {
    Host.fs.rm(dir);
    ICDDemo.build(dir);
    Host.fs.writeText(inc, '* an extra include inside the workspace (tests/t_storedpath.js)\n.param icd_extra_param=1\n');
    LM.openWorkspace(dir);
    await openAna(null);
    const s = await evalAna(`(() => { ANA.state.includes = [${JSON.stringify(inc)}]; return { models: ANA.state.models.map((m) => m.file), saved: ANA.saveState() }; })()`);
    check('the state has model files under root A', s.models && s.models.length > 0 && s.models.every((f) => f.startsWith(rootA + '/')), s);
    check('the state was saved', s.saved === true, s);
    const text = Host.fs.readText(stateFile('anastate')) || '';
    const st = JSON.parse(text || '{}');
    R.stored = { models: (st.models || []).map((m) => m.file), includes: st.includes };
    check('ana.json: every model file is $PDK_ROOT/ihp-sg13g2/...', (st.models || []).length === s.models.length && st.models.every((m) => /^\$PDK_ROOT\/ihp-sg13g2\/libs\.tech\/ngspice\/models\/corner\w+\.lib$/.test(m.file)), R.stored.models);
    check('ana.json: the include is workspace-relative', JSON.stringify(st.includes) === JSON.stringify(['inc/extra params.inc']), st.includes);
    const real = Host.fs.exists(rootA) ? rootA : '';
    const bad = [rootA, dir, Host.launch.home + '/', '/eda/pdks'].filter((p) => p && text.includes(p));
    check('ana.json: no absolute PDK, link, workspace or home path', bad.length === 0 && !!real, bad);
    // the old absolute form (as written by earlier versions), with root A: kept for phase old; read and written again
    // through the workspace, it comes out in the stored form
    const old = { ...st, models: s.models.map((f, i) => ({ ...st.models[i], file: f })), includes: [inc] };
    Host.fs.writeJSON(stateFile('anastate_old'), old);
    Host.fs.writeJSON(stateFile('anastate_conv'), old);
    LM.ws.cache.clear();
    const rd = LM.ws.read(lib, cell, 'anastate_conv');
    check('old form read: absolute paths unchanged', rd && rd.models.every((m, i) => m.file === s.models[i]) && rd.includes[0] === inc, rd && rd.models.map((m) => m.file));
    const e = LM.ws.write(lib, cell, 'anastate_conv', 'ana', JSON.parse(JSON.stringify(rd)));
    const conv = Host.fs.readJSON(stateFile('anastate_conv')) || {};
    check('old form saved again: rewritten as $PDK_ROOT and relative', !e && conv.models.every((m) => m.file.startsWith('$PDK_ROOT/ihp-sg13g2/')) && conv.includes[0] === 'inc/extra params.inc', { e, models: (conv.models || []).map((m) => m.file), includes: conv.includes });
    const oldText = Host.fs.readText(stateFile('anastate_old')) || '';
    check('anastate_old holds the absolute paths of root A', oldText.includes(rootA + '/ihp-sg13g2/'), oldText.slice(0, 300));
    const run = await runOp();
    check('save phase: op runs with root A', run.ok && Number.isFinite(Number(run.vout)), { ok: run.ok, error: run.error, errors: run.errors });
    await Host.dev.snapshot('ana:last', `${OUT}/ana_save.png`);
  } else if (phase === 'load') {
    LM.openWorkspace(dir);
    await openAna(null);
    const st = await evalAna(`(() => ({ models: ANA.state.models.map((m) => m.file), includes: ANA.state.includes,
      titles: [...document.querySelectorAll('.ana-mrow .nm')].map((e) => e.title) }))()`);
    R.loaded = st;
    check('loaded state: model files under root B', st.models.length > 0 && st.models.every((f) => f.startsWith(rootB + '/ihp-sg13g2/')), st.models);
    check('loaded state: the include resolved in the workspace', JSON.stringify(st.includes) === JSON.stringify([inc]), st.includes);
    check('model list tooltips: the resolved absolute paths under root B', st.titles.length === st.models.length && st.titles.every((t, i) => t === st.models[i]), st.titles);
    const run = await runOp();
    const L = libLines(run.deck);
    R.deckLines = L;
    check('load phase: op runs with root B', run.ok && Number.isFinite(Number(run.vout)), { ok: run.ok, error: run.error, errors: run.errors });
    check('netlist: the models from root B', L.filter((l) => l.startsWith('.lib')).length === st.models.length && L.filter((l) => l.startsWith('.lib')).every((l) => l.includes(`"${rootB}/ihp-sg13g2/`)), L);
    check('netlist: nothing from root A', !(run.deck || '').includes(rootA + '/'), L);
    check('netlist: the workspace include, absolute', L.includes(`.include "${inc}"`), L);
    await Host.dev.snapshot('ana:last', `${OUT}/ana_load.png`);
  } else {
    LM.openWorkspace(dir);
    await openAna('anastate_old');
    const st = await evalAna('({ models: ANA.state.models.map((m) => m.file), includes: ANA.state.includes })');
    check('old absolute state: model files under root A, as stored', st.models.length > 0 && st.models.every((f) => f.startsWith(rootA + '/ihp-sg13g2/')), st.models);
    const run = await runOp();
    const L = libLines(run.deck);
    R.deckLines = L;
    check('old phase: op runs (root B in use, root A still there)', run.ok && Number.isFinite(Number(run.vout)), { ok: run.ok, error: run.error, errors: run.errors });
    check('netlist: the models of the old state (root A)', L.filter((l) => l.startsWith('.lib')).every((l) => l.includes(`"${rootA}/ihp-sg13g2/`)) && L.some((l) => l.startsWith('.lib')), L);
  }
  return finish();
})();
