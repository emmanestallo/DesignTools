// ICD_TEST_JS (Library Manager): the EM model in the user interface and in simulations, without an EM solve. The
// PDK inductor (workflow/L_2n0_simplified.gds) is imported as in t_emui.js; its EM folders are seeded from the fixtures
// (tests/fixtures/em): the Touchstone file is copied in as <cell>.s<N>p and result.json is written in the runner's
// shape (flow/em/icd_openems.py: ok, mode, snp, nports, z0, fstart, fstop, numfreq, stamp, ...) with the stamp of the
// layout, ports and setup the test saves, so the layout editor reads it through the same emReadResult as after a run
// and shows it as current. Then:
//   1. 2-port: Create Model with the defaults -> views em_model (schematic) and symbol, the schematic passes the
//      editor's Check, model.json / <cell>_model.s2p / <cell>_model.cir, the Model block (values, L and Q error);
//      a second creation gives byte-identical files
//   2. AC through the Analysis window (ngspice, Xyce, VACASK): a testbench with the cell (no config: the default view
//      list picks em_model), a 1 V AC source at a, b and sub grounded: v(a)/(-i(V0)) at 5 frequencies against
//      1/Y11 of EMModel.evaluate of the written model
//   3. view selection: an ideal schematic view wins; a config binding em_model brings the model back (netlist text)
//   4. noise (ngspice): a 1 A AC current source into a: onoise² against 4kT·Re(Z) of the model, T = 300.15 K
//   5. 1-port result -> a two-terminal model (symbol with two pins, no sub), AC check with ngspice
//   6. guards: 3-port result, fit band below the second frequency, an existing em_model, a symbol with other pins,
//      a read-only cellview
//   7. Plot vs EM: the waveform viewer with two sp datasets (EM, model) and overlaid traces
//   8. a new run (Flow.em with a runner that exits at once, no solver) keeps model.json and the model files
//      (Flow.emClean), the new result tags the Model block OLDER RESULT, Plot vs EM still works; a deleted EM
//      folder or a damaged model.json shows no Model block and raises nothing
//   ICD_TEST_MSGBOX=0 tests/run.sh tests/t_emmodel.js <out> libmgr      (about 2 minutes; no EM solver)
// The result ([test] {...}) has pass:false if a check failed or a page logged an error; screenshots in <out>.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut || '/tmp/t_emmodel';
  const R = { pass: true, failed: [], checks: 0, values: {}, shots: [], errors: [], skipped: [] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const check = (name, pass, detail) => { R.checks++; if (!pass) { R.pass = false; R.failed.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`); } };
  const ed = async (fn, ...args) => {
    const r = await Host.dev.eval('editor', `(async () => { const T = window.__T; return await (${fn})(...${JSON.stringify(args)}); })()`);
    if (r.error) { R.pass = false; R.failed.push('eval: ' + r.error); return {}; }
    const v = r.value || {};
    for (const f of v.fails || []) { R.pass = false; R.failed.push(f); }
    R.checks += v.n || 0;
    return v;
  };
  const shot = async (kind, name, wait = 500) => { await sleep(wait); await Host.dev.snapshot(kind, `${OUT}/${name}.png`); R.shots.push(`${OUT}/${name}.png`); };
  const helpers = () => {
    window.__errs = [];
    window.addEventListener('error', (e) => window.__errs.push('uncaught: ' + e.message));
    const oe = console.error;
    console.error = (...a) => { window.__errs.push(a.map(String).join(' ')); oe(...a); };
    const T = {
      fails: [], n: 0,
      ok(c, name, d = '') { T.n++; if (!c) T.fails.push(`${name}${d !== '' ? ' — ' + (typeof d === 'string' ? d : JSON.stringify(d)) : ''}`); },
      eq(a, b, name) { T.ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); },
      take(extra = {}) { const r = { fails: T.fails.concat(window.__errs.map((e) => 'page: ' + e)), n: T.n, ...extra }; T.fails = []; T.n = 0; window.__errs = []; return r; },
      $: (s, el = document) => el.querySelector(s),
      $$: (s, el = document) => [...el.querySelectorAll(s)],
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      txt: (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null),
      ed: () => Shell.active.ed,
      toast: () => T.txt(document.getElementById('toast')),
      btn: (label) => document.querySelector(`.em-panel button[data-em="${label}"]`),
      async form(values, press = true) {
        await T.sleep(150);
        const box = document.querySelector('.modal');
        if (!box) return { open: false };
        for (const row of box.querySelectorAll('.form-row')) {
          const lab = row.querySelector('.form-label').textContent;
          if (!(lab in values)) continue;
          const c = row.querySelector('input,select');
          c.value = values[lab];
          c.dispatchEvent(new Event(c.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        }
        if (!press) return { open: true };
        box.querySelector('.modal-buttons .vs-button:not(.secondary)').click();
        await T.sleep(250);
        const still = document.querySelector('.modal');
        return { open: !!still, error: still ? T.txt(still.querySelector('.form-error')) : '' };
      },
      cancel() { const b = document.querySelector('.modal-buttons .vs-button.secondary'); if (b) b.click(); },
      // the files of a model: view JSON and EM folder files as text
      files(lib, cell, view) {
        const ws = Shell.ws, d = Flow.emDir(ws, lib, cell, 'layout');
        const vf = (v) => { const f = ws.viewFile(lib, cell, v); return f ? Host.fs.readText(f) : null; };
        return { sch: vf(view), sym: vf('symbol'), json: Host.fs.readText(Host.path.join(d, 'model.json')), snp: Host.fs.readText(Host.path.join(d, `${cell}_model.s2p`)) || Host.fs.readText(Host.path.join(d, `${cell}_model.s1p`)), cir: Host.fs.readText(Host.path.join(d, `${cell}_model.cir`)) };
      },
      els: () => Object.fromEntries(T.$$('.em-model [data-el]').map((e) => [e.dataset.el, e.textContent])),
      rep: () => Object.fromEntries(T.$$('.em-model [data-rep]').map((e) => [e.dataset.rep, e.textContent])),
    };
    window.__T = T;
    return { n: 0 };
  };

  try {
    // the Library Manager page has none of these (top-level consts are not window properties: no typeof test here)
    for (const s of ['layoutdb', 'flow', 'touchstone', 'em', 'emmodel', 'emmodelview', 'netlist']) await load(`../shared/${s}.js`);
    // ------------------------------------------------------------ workspace, layouts, seeded EM folders
    const LIB = 'em_ihp', dir = OUT + '/ws', FIX = Host.path.join(Host.launch.appDir, 'tests', 'fixtures', 'em');
    Host.fs.rm(dir);
    const ws = Workspace.create(dir);
    ws.createLib(LIB, 'ihp-sg13g2', dir + '/' + LIB);
    const pdkGds = Host.path.join(Tech.get('ihp-sg13g2').em.workflow(), 'L_2n0_simplified.gds');
    for (const c of ['L2n0', 'L2n0d', 'L2n0s', 'L3p']) { const e = Importers.gdsView(ws, LIB, c, 'layout', pdkGds, 'L_2n0_simplify'); check(`imported the PDK inductor GDS as ${c}`, !e, e); }
    const PIN_A = { name: 'ina', metal: 'TopMetal1', b: [-34200, 0, -22200, 10000] }, PIN_B = { name: 'inb', metal: 'TopMetal1', b: [22200, 0, 34200, 10000] };
    const SETUP = { stackup: 'SG13G2.xml', fstart: '0', fstop: '30G', points: '401', cell: '1', cpw: '20', margin: '200', energy: '-50', boundary: 'pec', merge: '1', threads: '0' };
    const via2 = [EM.portAtPin(PIN_A, 'SUBGND'), EM.portAtPin(PIN_B, 'SUBGND')];
    const diff1 = [EM.portBetweenPins(PIN_A, PIN_B)];
    // the result files a run leaves: <cell>.s<N>p and result.json (facts: optional run facts { cells, ncells, timesteps,
    // seconds }; the checks do not depend on them)
    const writeResult = (cell, text, N, stamp, facts = {}) => {
      const emDir = Flow.emDir(ws, LIB, cell, 'layout');
      Host.fs.mkdir(emDir);
      const snp = Host.path.join(emDir, `${cell}.s${N}p`);
      Host.fs.writeText(snp, text);
      const net = Touchstone.parse(text, { name: snp });
      Host.fs.writeJSON(Host.path.join(emDir, 'result.json'), { ok: true, mode: 'run', snp, nports: N, z0: net.z0, cells: null, ncells: null, timesteps: [], seconds: null,
        fstart: net.freq[0], fstop: net.freq[net.freq.length - 1], numfreq: net.freq.length, warnings: [], stamp, mesh: Host.path.join(emDir, 'mesh.json'), model: Host.path.join(emDir, 'model.gds'), ...facts });
      return net;
    };
    const seed = async (cell, text, N, ports, facts = {}) => {
      const d = JSON.parse(JSON.stringify(ws.read(LIB, cell, 'layout')));
      const em = { setup: { ...EM.defaults(), ...SETUP }, ports: ports.map((p, i) => ({ ...p, id: `e${i + 1}`, n: i + 1 })) };
      ws.write(LIB, cell, 'layout', 'layout', { ...d, pins: [PIN_A, PIN_B].map((p, i) => ({ id: `pin${i}`, ...p, dir: 'inout' })), em });
      const stamp = await Flow.emStamp(ws, LIB, cell, 'layout', em.setup, em.ports);
      return { stamp, net: writeResult(cell, text, N, stamp, facts) };
    };
    const t2 = Host.fs.readText(Host.path.join(FIX, 'L_2n0_2port_nm.s2p')), t1 = Host.fs.readText(Host.path.join(FIX, 'L_2n0_diffport_nm.s1p'));
    const s2 = await seed('L2n0', t2, 2, via2);
    await seed('L2n0d', t1, 1, diff1);
    const sS = await seed('L2n0s', t2, 2, via2);
    // a 3-port result: the 2-port data with a third, matched and isolated port
    {
      const n = s2.net, nf = n.freq.length, s = [];
      for (let i = 0; i < 3; i++) { s.push([]); for (let j = 0; j < 3; j++) s[i].push(i < 2 && j < 2 ? n.s[i][j] : { re: new Float64Array(nf), im: new Float64Array(nf) }); }
      await seed('L3p', Touchstone.write({ nports: 3, z0: 50, freq: n.freq, s }), 3, [...via2, EM.portBetweenPins(PIN_A, PIN_B)]);
    }
    // L2n0s has a symbol with other pin names (kept by Create Model, the mismatch reported)
    ws.write(LIB, 'L2n0s', 'symbol', 'symbol', Symbols.finish(JSON.parse(JSON.stringify(Symbols.boxSymbol([{ name: 'in', dir: 'inout' }, { name: 'out', dir: 'inout' }], { title: 'L2n0s' })))));
    const symS0 = Host.fs.readText(ws.viewFile(LIB, 'L2n0s', 'symbol'));
    R.values.seeded = { how: 'fixture copied to <emDir>/<cell>.s<N>p, result.json in the runner shape with the current stamp', stamp: s2.stamp };
    LM.openWorkspace(dir);
    await Host.openWindow('editor', { open: { lib: LIB, cell: 'L2n0', view: 'layout' }, workspace: dir });
    await sleep(2000);
    await Host.dev.eval('editor', `(${helpers})()`);

    // ------------------------------------------------------------ 1. 2-port, Create Model with the defaults
    const b1 = await ed(async (LIB) => {
      const ed = T.ed();
      Shell.panel.h = 380; Shell.layoutBody();
      ed.emOpen();
      await T.sleep(800);
      T.ok(/^done in/.test(T.txt(T.$('.em-status'))), 'seeded result: status done, not stale', T.txt(T.$('.em-status')));
      const btn = T.btn('Create Model…');
      T.ok(btn && !btn.disabled, 'Create Model… enabled for a 2-port result', btn && btn.title);
      btn.click();
      await T.sleep(200);
      const box = T.$('.modal');
      T.ok(box && /Create EM Model/.test(T.txt(box.querySelector('.modal-title') || box)), 'the dialog is open');
      const labels = T.$$('.modal .form-row .form-label').map(T.txt);
      const band = T.$('.modal .form-row input').value, hint = T.txt(T.$('.modal .form-hint'));
      T.eq(labels, ['Fit band up to (Hz)', 'Skin sections', 'View name'], 'dialog fields');
      T.ok(band === '22.74G' && /first self-resonance of the EM data, 22\.74 GHz/.test(hint), 'default band: the first self-resonance of the data, shown', [band, hint]);
      const f = await T.form({});
      T.ok(!f.open, 'Create with the defaults', f.error);
      await T.sleep(400);
      const ws = Shell.ws;
      T.eq([ws.viewType(LIB, 'L2n0', 'em_model'), ws.viewType(LIB, 'L2n0', 'symbol')], ['schematic', 'symbol'], 'views em_model (schematic) and symbol written');
      const dir = Flow.emDir(ws, LIB, 'L2n0', 'layout');
      T.ok(['model.json', 'L2n0_model.s2p', 'L2n0_model.cir'].every((x) => Host.fs.exists(Host.path.join(dir, x))), 'model.json, L2n0_model.s2p, L2n0_model.cir in the EM folder');
      T.eq(ws.symbol(LIB, 'L2n0').pins.map((p) => p.name), ['a', 'b', 'sub'], 'symbol pins a, b, sub');
      const els = T.els(), rep = T.rep();
      T.ok(T.$('.em-model') && !T.$('.em-model .em-stale-tag'), 'the Model block is shown, without the older-result tag');
      const lerr = parseFloat(rep['L error']), qerr = parseFloat(rep['Q error']);
      T.ok(lerr <= 2, 'Model block: L error ≤ 2 %', rep['L error']);
      T.ok(qerr <= 8, 'Model block: Q error ≤ 8 %', rep['Q error']);
      const mf = ed.emS.modelFile;
      T.ok(mf && mf.view === 'em_model' && mf.result.stamp === ed.emS.result.stamp && mf.result.digest === ed.emS.netDigest && mf.options.fmax === null && mf.options.sections === 'auto', 'model.json: view, the result stamp and digest, the default options', mf && { ...mf, model: undefined });
      // the schematic view in the schematic editor: the editor's own Check
      T.btn('Open Schematic').click();
      await T.sleep(700);
      const se = Shell.active.ed;
      T.ok(Shell.active.doc.view === 'em_model' && se.kind === 'schematic', 'Open Schematic: em_model in the schematic editor');
      const diags = se.checkSchematic();
      T.eq(diags.map((d) => `${d.kind}: ${d.msg}`), [], 'the generated schematic passes the editor\'s Check (no errors, no warnings)');
      se.fit();
      return T.take({ els, rep, band, hint, labels });
    }, LIB);
    R.values.b1 = { elements: b1.els, report: b1.rep, band: b1.band };
    await shot('editor', 'emmodel_b1_schematic', 600);
    // the element values against an independent fit of the same file here, and against the reference numbers
    {
      const fit = EMModel.fit(s2.net, { source: 'L2n0.s2p' });
      const want = Object.fromEntries(EMModelView.elementRows(fit.model));
      check('Model block values = a fit of the same data here (4 digits)', JSON.stringify(b1.els) === JSON.stringify(want), [b1.els, want]);
      const num = (k) => parseFloat(b1.els && b1.els[k]);
      const ref = { Rdc: [1.603, 0.0015], L0: [1.577, 0.0015], Rs1: [1.916, 0.0015], Ls1: [60.8, 0.05], Cp: [23.06, 0.015], Cox1: [58, 1], Cox2: [62, 1], Rsub1: [3.0, 0.05], Rsub2: [3.0, 0.05], Csub1: [20, 0.5], Csub2: [20, 0.5] };
      const off = Object.entries(ref).filter(([k, [v, tol]]) => !(Math.abs(num(k) - v) <= tol));
      check('element values: Rdc 1.603 Ω, L0 1.577 nH, Rs1 1.916 Ω ∥ Ls1 60.8 pH, Cp 23.06 fF, Cox ≈ 58/62 fF, Rsub ≈ 3.0 kΩ, Csub ≈ 20 fF', !off.length, off.map(([k]) => [k, b1.els && b1.els[k]]));
    }
    // a second creation from the same result: byte-identical files (the symbol removed first, so it is written again)
    const b1b = await ed(async (LIB) => {
      await Shell.closeTab(Shell.active);
      const ed = T.ed();
      const ws = Shell.ws;
      const A = T.files(LIB, 'L2n0', 'em_model');
      Host.fs.rm(ws.viewDir(LIB, 'L2n0', 'symbol'));
      ed.emS.fitCache = null;
      let asked = null;
      const cb = window.confirmBox;
      window.confirmBox = (m) => { asked = m; return true; };
      ed.emModelDialog();
      const f = await T.form({});
      window.confirmBox = cb;
      await T.sleep(400);
      const B = T.files(LIB, 'L2n0', 'em_model');
      T.ok(!f.open && /Replace the view em_model of L2n0/.test(asked || ''), 'existing em_model: asked before replacing (Replace)', asked);
      for (const k of Object.keys(A)) T.ok(A[k] && A[k] === B[k], `second creation: ${k} byte-identical`);
      return T.take({ sizes: Object.fromEntries(Object.entries(A).map(([k, v]) => [k, v ? v.length : null])) });
    }, LIB);
    R.values.fileSizes = b1b.sizes;

    // ------------------------------------------------------------ 6. guards on L2n0 (band, replace declined, read-only)
    await ed(async (LIB) => {
      const ed = T.ed(), ws = Shell.ws;
      ed.emOpen();            // the Check of the schematic brought the Problems panel to the front
      await T.sleep(200);
      // a fit band below the second frequency: the fit's error, as is, in the dialog
      ed.emModelDialog();
      let f = await T.form({ 'Fit band up to (Hz)': '50meg' });
      const want = EMModel.fit(ed.emS.net, { fmax: 50e6 }).error;
      T.ok(f.open && f.error === want, 'fit band below the second frequency: the fit error in the dialog, as is', [f.error, want]);
      T.cancel();
      await T.sleep(150);
      // an existing em_model, Replace declined: nothing written
      const before = T.files(LIB, 'L2n0', 'em_model'), mt = ws.mtime(LIB, 'L2n0', 'em_model');
      let asked = null;
      const cb = window.confirmBox;
      window.confirmBox = (m) => { asked = m; return false; };
      ed.emModelDialog();
      f = await T.form({ 'Skin sections': '2' });
      window.confirmBox = cb;
      await T.sleep(300);
      T.ok(/Replace the view em_model of L2n0/.test(asked || ''), 'existing em_model: the question is asked', asked);
      T.ok(JSON.stringify(T.files(LIB, 'L2n0', 'em_model')) === JSON.stringify(before) && ws.mtime(LIB, 'L2n0', 'em_model') === mt, 'Replace declined: nothing written');
      // a view name of another type is refused in the dialog
      ed.emModelDialog();
      f = await T.form({ 'View name': 'layout' });
      T.ok(f.open && /has a layout view named layout/.test(f.error), 'view name of a layout view: refused', f.error);
      f = await T.form({ 'View name': '2bad' });
      T.ok(f.open && /View names start with a letter/.test(f.error), 'invalid view name: refused', f.error);
      T.cancel();
      await T.sleep(150);
      // read-only cellview
      ed.readOnly = true; ed.emRender();
      const b = T.btn('Create Model…');
      T.ok(b && b.disabled && /read-only/.test(b.title), 'read-only: Create Model… disabled, the reason as tooltip', b && b.title);
      document.getElementById('toast').textContent = '';
      const r = await ed.emModelDialog();
      T.ok(r === false && !T.$('.modal') && /read-only/.test(T.toast() || ''), 'read-only: Create Model refused with the message', T.toast());
      const r2 = await ed.emCreateModel(ed.emS.modelFile.model, { view: 'em_model2' });
      T.ok(r2 === false && !ws.hasView(LIB, 'L2n0', 'em_model2'), 'read-only: emCreateModel writes nothing');
      ed.readOnly = false; ed.emRender();
      // reopened: the Model block comes back from model.json; fitted to another result: tagged
      const els0 = T.els();
      const t = Shell.active;
      await Shell.closeTab(t);
      Shell.open(LIB, 'L2n0', 'layout');
      await T.sleep(1200);
      const e2 = T.ed();
      e2.emOpen();
      await T.sleep(800);
      T.ok(e2 !== ed && JSON.stringify(T.els()) === JSON.stringify(els0) && T.$('.em-model') && !T.$('.em-model .em-stale-tag'), 'reopened: the Model block is back (same values, no tag)');
      const mfp = Host.path.join(Flow.emDir(ws, LIB, 'L2n0', 'layout'), 'model.json'), keep = Host.fs.readText(mfp);
      const mf = JSON.parse(keep); mf.result.stamp = 'older000';
      Host.fs.writeJSON(mfp, mf);
      e2.emS.modelFile = e2.emReadModel(); e2.emRender();
      const tag = T.$('.em-model .em-stale-tag');
      T.ok(tag && /OLDER RESULT/.test(tag.textContent) && /earlier EM result/.test(tag.title), 'model.json of another result: the Model block is tagged OLDER RESULT', tag && tag.title);
      Host.fs.writeText(mfp, keep);
      e2.emS.modelFile = e2.emReadModel(); e2.emRender();
      T.ok(!T.$('.em-model .em-stale-tag'), 'the current result again: no tag');
      return T.take();
    }, LIB);
    await shot('editor', 'emmodel_b1_panel', 400);

    // ------------------------------------------------------------ 7. Plot vs EM
    await ed(async () => { T.ed().emOpen(); await T.sleep(200); T.btn('Plot vs EM').click(); return T.take(); });
    await sleep(2500);
    {
      const wv = await Host.dev.eval('wave', '({ labels: Wave.datasets.map((d) => d.label), kinds: Wave.datasets.map((d) => Object.keys(d.plots)), traces: [...Wave.traces.values()].map((t) => [t.expr, t.label, t.kind]), strips: Wave.graphs.length })');
      R.values.wave = wv.value || wv.error;
      const v = wv.value || {};
      check('Plot vs EM: two sp datasets labelled EM and model', JSON.stringify(v.labels) === '["EM","model"]' && JSON.stringify(v.kinds) === '[["sp"],["sp"]]', v);
      const tr = v.traces || [];
      const exprs = ['db20(s11)', 'db20(s21)', 'db20(s22)', 'ldiff', 'qdiff'];
      check('Plot vs EM: each quantity overlaid from both datasets (dB S11, S21, S22, ldiff, qdiff)', exprs.every((e) => tr.filter((t) => t[0] === e && t[2] === 'sp').length === 2) && tr.length === 10, tr);
      check('Plot vs EM: trace labels name the dataset', tr.some((t) => / EM$/.test(t[1])) && tr.some((t) => / model$/.test(t[1])), tr.map((t) => t[1]));
      await Host.dev.snapshot('wave', `${OUT}/emmodel_b7_wave.png`); R.shots.push(`${OUT}/emmodel_b7_wave.png`);
    }

    // ------------------------------------------------------------ 5, 6. the 1-port cell, the mismatched symbol, the 3-port result
    const b5 = await ed(async (LIB) => {
      const ws = Shell.ws;
      Shell.open(LIB, 'L2n0d', 'layout');
      await T.sleep(1500);
      let ed = T.ed();
      ed.emOpen();
      await T.sleep(500);
      ed.emModelDialog();
      const msg = T.txt(T.$('.modal .modal-msg') || T.$('.modal'));
      let f = await T.form({});
      T.ok(!f.open, '1-port: Create with the defaults', f.error);
      await T.sleep(400);
      T.ok(/terminals a and b \(the port between them\), no substrate terminal/.test(msg || ''), '1-port: the dialog says two terminals, no substrate', msg);
      T.eq([ws.viewType(LIB, 'L2n0d', 'em_model'), ws.symbol(LIB, 'L2n0d').pins.map((p) => p.name)], ['schematic', ['a', 'b']], '1-port: em_model and a symbol with the pins a, b');
      T.ok(ws.read(LIB, 'L2n0d', 'em_model').pins.every((p) => p.name !== 'sub') && !/\bsub\b/.test(Host.fs.readText(Host.path.join(Flow.emDir(ws, LIB, 'L2n0d', 'layout'), 'L2n0d_model.cir')).split('\n').find((l) => l.startsWith('.subckt'))), '1-port: no sub pin, no sub in the .subckt line');
      const els1 = T.els();
      // the mismatched symbol
      Shell.open(LIB, 'L2n0s', 'layout');
      await T.sleep(1500);
      ed = T.ed();
      ed.emOpen();
      await T.sleep(500);
      ed.emModelDialog();
      await T.sleep(200);
      const stat = T.txt(T.$('.modal .form-static'));
      T.ok(/pins in, out, the model's terminals are a, b, sub: the symbol is kept/.test(stat || ''), 'other symbol pins: the mismatch is reported in the dialog', stat);
      document.getElementById('toast').textContent = '';
      f = await T.form({});
      await T.sleep(400);
      T.ok(!f.open && ws.viewType(LIB, 'L2n0s', 'em_model') === 'schematic', 'other symbol pins: the model view is created');
      T.ok(/symbol's pins differ/.test(T.toast() || ''), 'other symbol pins: the toast says so', T.toast());
      T.ok(T.$$('.em-model-warn').some((w) => /the symbol is kept/.test(w.textContent)), 'other symbol pins: the Model block lists the mismatch');
      // the 3-port result
      Shell.open(LIB, 'L3p', 'layout');
      await T.sleep(1500);
      ed = T.ed();
      ed.emOpen();
      await T.sleep(500);
      const b = T.btn('Create Model…');
      T.ok(b && b.disabled && /3-port data: the inductor model needs a 1-port result/.test(b.title), '3-port result: Create Model… disabled, the reason as tooltip', b && b.title);
      document.getElementById('toast').textContent = '';
      T.ok((await ed.emModelDialog()) === false && !T.$('.modal') && /3-port data/.test(T.toast() || ''), '3-port result: Create Model refused with the reason', T.toast());
      return T.take({ els1, title3: b && b.title });
    }, LIB);
    R.values.oneport = b5.els1;
    check('other symbol pins: the symbol is kept as it was', Host.fs.readText(ws.viewFile(LIB, 'L2n0s', 'symbol')) === symS0);
    await shot('editor', 'emmodel_b6_3port', 300);

    // ------------------------------------------------------------ 8. a new run keeps the model record; the Model block tags it
    {
      // Flow.emClean on a scratch folder with everything a run and Create Model leave
      const cd = Host.path.join(OUT, 'clean', 'X');
      Host.fs.rm(Host.path.join(OUT, 'clean'));
      for (const f of ['result.json', 'X.s2p', 'mesh.json', 'model.gds', 'X.gds', 'em.log', 'em_mesh.log', 'em_run.log', 'job_run.json', 'sim/exc1/port_it_1', 'sim/exc2/et', 'model.json', 'X_model.s2p', 'X_model.cir', 'X_model.txt', 'Y_model.cir', 'X_model.s2p.bak']) Host.fs.writeText(Host.path.join(cd, f), f);
      Host.fs.mkdir(Host.path.join(cd, 'model.json.d'));
      const kept = Flow.emClean(cd, 'X');
      const left = Host.fs.list(cd).map((e) => e.name).sort();
      check('emClean keeps model.json, <cell>_model.s<N>p, <cell>_model.cir and removes the rest (files, sim/, other cells\' model files)',
        JSON.stringify(kept) === '["X_model.cir","X_model.s2p","model.json"]' && JSON.stringify(left) === JSON.stringify(kept), { kept, left });
      check('emClean of a missing folder: nothing, no error', JSON.stringify(Flow.emClean(Host.path.join(OUT, 'clean', 'none'), 'X')) === '[]');
      // the run path itself (Flow.em, mode run) with a runner that exits at once (/bin/false: no solver starts)
      const sd = Flow.emDir(ws, LIB, 'L2n0s', 'layout');
      const files = ['model.json', 'L2n0s_model.s2p', 'L2n0s_model.cir'];
      const before = files.map((f) => Host.fs.readText(Host.path.join(sd, f)));
      Host.fs.mkdir(Host.path.join(sd, 'sim', 'old'));
      const lay = ws.read(LIB, 'L2n0s', 'layout');
      const rr = await Flow.em(ws, LIB, 'L2n0s', 'layout', { setup: lay.em.setup, ports: lay.em.ports, mode: 'run', python: '/bin/false' });
      const after = Host.fs.list(sd).map((e) => e.name).sort();
      R.values.runCleanup = { error: rr.error, left: after };
      check('Flow.em run (runner /bin/false): the old result is gone, the model files stay unchanged', !rr.ok && !after.includes('result.json') && !after.includes('L2n0s.s2p') && !after.includes('sim')
        && files.every((f, i) => Host.fs.readText(Host.path.join(sd, f)) === before[i]), R.values.runCleanup);
      // the new run's result: the same layout and setup (same stamp), other data (another digest)
      writeResult('L2n0s', '! a newer run\n' + t2, 2, sS.stamp);
    }
    const b8 = await ed(async (LIB) => {
      Shell.open(LIB, 'L2n0s', 'layout');
      await T.sleep(500);
      const ed = T.ed();
      ed.emReloadFolder();
      ed.emOpen();
      await T.sleep(500);
      const tag = T.$('.em-model .em-stale-tag');
      T.ok(ed.emS.result && ed.emS.modelFile && tag && /OLDER RESULT/.test(tag.textContent) && /earlier EM result than the one shown/.test(tag.title), 'after a new run: the Model block is tagged OLDER RESULT', tag && tag.title);
      T.ok(/^done in/.test(T.txt(T.$('.em-status'))) && !T.$('.em-result .em-stale-tag:not(.hidden)'), 'the new result itself is current (same layout and setup)', T.txt(T.$('.em-status')));
      const pv = T.btn('Plot vs EM');
      T.ok(pv && !pv.disabled, 'after a new run: Plot vs EM enabled (the old model against the new result)');
      pv.click();
      T.$('.em-model').scrollIntoView({ block: 'start' });
      return T.take({ els: T.els() });
    }, LIB);
    await sleep(2500);
    {
      const wv = await Host.dev.eval('wave', '({ labels: Wave.datasets.map((d) => d.label), dirs: Wave.datasets.map((d) => d.dir), n: Wave.traces.size })');
      const v = wv.value || {};
      check('after a new run: Plot vs EM plots the old model against the new result (2 datasets, 10 traces)', JSON.stringify(v.labels) === '["EM","model"]' && v.n === 10, v);
      check('the Model block values are those of the old model', b8.els && b8.els.Rdc === b1.els.Rdc && b8.els.Cp === b1.els.Cp, b8.els);
    }
    await shot('editor', 'emmodel_b8_older', 300);
    // the EM folder deleted by hand: no Model block, no result block, no exception (reload, then a fresh editor)
    Host.fs.rm(Flow.emDir(ws, LIB, 'L2n0s', 'layout'));
    await ed(async (LIB) => {
      let ed = T.ed();
      ed.emReloadFolder(); ed.emRender();
      await T.sleep(200);
      T.ok(!T.$('.em-model') && !T.$('.em-result') && !ed.emS.modelFile, 'EM folder deleted: no Model block, no result block');
      await Shell.closeTab(Shell.active);
      Shell.open(LIB, 'L2n0s', 'layout');
      await T.sleep(800);
      ed = T.ed();
      ed.emOpen();
      await T.sleep(400);
      T.ok(ed.doc.cell === 'L2n0s' && !T.$('.em-model') && !ed.emS.modelFile, 'EM folder deleted, editor reopened: no Model block');
      // a damaged model.json is ignored as well
      const d = Flow.emDir(Shell.ws, LIB, 'L2n0s', 'layout');
      Host.fs.writeText(Host.path.join(d, 'model.json'), '{"view":"em_model","model":{"kind":"ind3","elements":{"skin":[]}}}');
      ed.emReloadFolder(); ed.emRender();
      T.ok(!T.$('.em-model') && ed.emS.modelFile === null, 'a damaged model.json: no Model block');
      Host.fs.rm(d);
      return T.take();
    }, LIB);

    // ------------------------------------------------------------ testbenches (built here; no config)
    ws.cache.clear();
    const put = (cell, insts) => {
      const instances = [], labels = [];
      let k = 0;
      for (const [libName, c, name, x, y, params, nets] of insts) {
        instances.push({ id: `i${k++}`, name, lib: libName, cell: c, view: 'symbol', x, y, orient: 'R0', params });
        for (const p of ws.symbol(libName, c).pins) if (nets[p.name] != null) labels.push({ id: `l${k++}`, text: nets[p.name], x: x + p.x, y: y + p.y });
      }
      ws.createCell(LIB, cell);
      ws.write(LIB, cell, 'schematic', 'schematic', { instances, wires: [], pins: [], labels, notes: [] });
    };
    put('tb_ac', [[LIB, 'L2n0', 'L1', 0, 0, {}, { a: 'a', b: '0', sub: '0' }], ['analogLib', 'vdc', 'V0', -200, 0, { dc: '0', acm: '1', acp: '0' }, { PLUS: 'a', MINUS: '0' }]]);
    put('tb_noise', [[LIB, 'L2n0', 'L1', 0, 0, {}, { a: 'a', b: '0', sub: '0' }], ['analogLib', 'idc', 'I0', -200, 0, { dc: '0', acm: '1', acp: '0' }, { PLUS: '0', MINUS: 'a' }]]);
    put('tb_ac1', [[LIB, 'L2n0d', 'L1', 0, 0, {}, { a: 'a', b: '0' }], ['analogLib', 'vdc', 'V0', -200, 0, { dc: '0', acm: '1', acp: '0' }, { PLUS: 'a', MINUS: '0' }]]);
    // the expected impedance at a with b (and sub) grounded: 1/Y11 of the written model's S-parameters
    const modelOf = (cell) => Host.fs.readJSON(Host.path.join(Flow.emDir(ws, LIB, cell, 'layout'), 'model.json')).model;
    const zModel = (model, fs) => { const Y = Touchstone.toY(EMModel.evaluate(model, fs)); return fs.map((_, k) => { const a = Y[0][0].re[k], b = Y[0][0].im[k], d = a * a + b * b; return [a / d, -b / d]; }); };
    // the simulated frequencies nearest to the targets, among those from 0.5 to 12 GHz
    const pick = (x, targets) => {
      const cand = x.map((v, i) => i).filter((i) => x[i] >= 0.5e9 && x[i] <= 12e9);
      return [...new Set(targets.map((t) => cand.reduce((b, i) => (Math.abs(x[i] - t) < Math.abs(x[b] - t) ? i : b), cand[0])))].filter((i) => i != null);
    };
    const AC = { enabled: true, type: 'dec', points: '40', fstart: '100meg', fstop: '20g' };
    await Host.openWindow('ana', { key: `${LIB}/tb_ac`, lib: LIB, cell: 'tb_ac', view: 'schematic', workspace: dir });
    await sleep(1800);
    const ana = async (cell, view, sim, analyses) => {
      const r = await Host.dev.eval('ana:last', `(async () => {
        ANA.load(${JSON.stringify(LIB)}, ${JSON.stringify(cell)}, ${JSON.stringify(view)});
        ANA.state.simulator = ${JSON.stringify(sim)};
        for (const m of ANA.state.models) m.enabled = false;
        const a = ANA.state.analyses, want = ${JSON.stringify(analyses)};
        for (const k of ['op', 'tran', 'dc', 'ac', 'noise']) a[k].enabled = false;
        for (const [k, v] of Object.entries(want)) Object.assign(a[k], v, v.enabled ? { added: true } : {});
        ANA.state.temps = '27'; ANA.state.outputs = []; ANA.state.sweep = { var: '', values: '' }; ANA.state.corners = [];
        await ANA.run();
        const r = ANA.runs[0] || {};
        const W = (k, e) => { try { const w = Expr.run(e, Expr.plotContext(r.plots[k], {})); return { x: Array.from(w.x), re: Array.from(w.re), im: w.im ? Array.from(w.im) : null }; } catch (err) { return { error: err.message }; } };
        const out = { ok: r.ok, error: r.error, dir: r.dir, log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8), deck: (ANA.lastDeck || '').split('\\n').filter((l) => /^(\\.subckt|subckt|XL1|Rdc|L0|Cp|Cox1|Rsub1|V0|I0|\\s+Rdc|\\s+L0)/.test(l)).slice(0, 12) };
        if (r.plots && r.plots.ac) { out.va = W('ac', 'v(a)'); out.i = W('ac', 'i(V0)'); }
        if (r.plots && r.plots.noise) out.onoise = W('noise', 'onoise_spectrum');
        return out;
      })()`);
      return r.value || { error: r.error };
    };
    const acCheck = async (cell, model, sim, label) => {
      const tools = Host.tools().tools;
      if (!tools[sim]) { R.skipped.push(`${label}: ${sim} not installed`); return null; }
      const r = await ana(cell, 'schematic', sim, { ac: AC });
      if (!r.ok || !r.va || !r.i || r.va.error || r.i.error) { check(`${label}: ${sim} AC run`, false, r); return r; }
      const idx = pick(r.va.x, [0.5e9, 1e9, 3e9, 7e9, 12e9]);
      const fs = idx.map((i) => r.va.x[i]), zm = zModel(model, fs);
      const rows = idx.map((i, k) => {
        const v = [r.va.re[i], r.va.im[i]], c = [-r.i.re[i], -r.i.im[i]], d = c[0] * c[0] + c[1] * c[1];
        const z = [(v[0] * c[0] + v[1] * c[1]) / d, (v[1] * c[0] - v[0] * c[1]) / d];
        const err = Math.hypot(z[0] - zm[k][0], z[1] - zm[k][1]) / Math.hypot(zm[k][0], zm[k][1]);
        return { f: fs[k], zSim: z.map((x) => +x.toPrecision(7)), zModel: zm[k].map((x) => +x.toPrecision(7)), relErr: +err.toExponential(2) };
      });
      const x = r.va.x;
      R.values[`${label}_${sim}`] = { rows, sweep: { points: x.length, first: x.slice(0, 3).map((v) => +v.toPrecision(5)), last: +x[x.length - 1].toPrecision(5) }, deck: r.deck, log: r.log };
      check(`${label} (${sim}): Zin = v(a)/(-i(V0)) at ${rows.length} frequencies 0.5–12 GHz equals 1/Y11 of EMModel.evaluate within 1e-4`, rows.length === 5 && rows.every((x) => x.relErr <= 1e-4), rows);
      return r;
    };
    const m2 = modelOf('L2n0'), m1 = modelOf('L2n0d');
    for (const sim of ['ngspice', 'xyce', 'vacask']) await acCheck('tb_ac', m2, sim, 'ac2port');
    await acCheck('tb_ac1', m1, 'ngspice', 'ac1port');
    // ------------------------------------------------------------ 4. noise (ngspice): onoise² = 4kT·Re(Z) at a, T = 300.15 K
    {
      const r = await ana('tb_noise', 'schematic', 'ngspice', { ac: AC, noise: { enabled: true, out: 'a', ref: '', src: 'I0', points: '10', fstart: '100meg', fstop: '20g' } });
      if (!r.ok || !r.onoise || r.onoise.error) check('noise (ngspice) run', false, r);
      else {
        const kB = 1.380649e-23, Tk = 300.15;
        const idx = pick(r.onoise.x, [0.5e9, 3e9, 10e9]);
        const fs = idx.map((i) => r.onoise.x[i]), zm = zModel(m2, fs);
        const rows = idx.map((i, k) => {
          const vn2 = r.onoise.re[i] ** 2, want = 4 * kB * Tk * zm[k][0];
          return { f: fs[k], onoise2: +vn2.toExponential(5), fourkTReZ: +want.toExponential(5), ratio: +(vn2 / want).toFixed(5) };
        });
        // the AC run of the same testbench: v(a) of the 1 A source is the impedance itself
        const ia = pick(r.va.x, [0.5e9, 3e9, 10e9]), za = zModel(m2, ia.map((i) => r.va.x[i]));
        const zerr = Math.max(...ia.map((i, k) => Math.hypot(r.va.re[i] - za[k][0], r.va.im[i] - za[k][1]) / Math.hypot(za[k][0], za[k][1])));
        R.values.noise = { T_K: Tk, rows, acZerr: zerr };
        check('noise (ngspice, 27 °C): onoise² = 4kT·Re(Zin) of the model within 1 % at 3 frequencies', rows.length === 3 && rows.every((x) => Math.abs(x.ratio - 1) <= 0.01), rows);
        check('noise testbench: v(a) of the 1 A source = Zin of the model (1e-4)', zerr <= 1e-4, zerr);
      }
    }

    // ------------------------------------------------------------ 3. view selection: an ideal schematic, then a config binding em_model
    {
      const sym = ws.symbol(LIB, 'L2n0');
      const at = (n) => sym.pins.find((p) => p.name === n);
      // an ideal inductor between pins a and b (sub is a pin of the symbol, so the schematic has it, unconnected)
      ws.write(LIB, 'L2n0', 'schematic', 'schematic', {
        instances: [{ id: 'iL', name: 'L0', lib: 'analogLib', cell: 'ind', view: 'symbol', x: 0, y: 0, orient: 'R0', params: { l: '1.643n', ic: '' } }],
        wires: [], notes: [], labels: [],
        pins: [{ id: 'pa', name: 'a', dir: 'inout', x: 0, y: 30, orient: 'R90' }, { id: 'pb', name: 'b', dir: 'inout', x: 0, y: -30, orient: 'R270' }, { id: 'ps', name: 'sub', dir: 'inout', x: at('sub').x + 100, y: -60, orient: 'R0' }],
      });
      ws.write(LIB, 'tb_ac', 'config', 'config', { top: { lib: LIB, cell: 'tb_ac', view: 'schematic' }, viewList: [...Netlist.DEFAULT_VIEW_LIST], cellBindings: { [`${LIB}/L2n0`]: 'em_model' }, instBindings: {}, extraction: { parasitics: 'none' } });
      const nlText = async (view) => {
        const r = await Host.dev.eval('ana:last', `(async () => { ANA.load(${JSON.stringify(LIB)}, 'tb_ac', ${JSON.stringify(view)}); ANA.state.simulator = 'ngspice'; try { return (await ANA.netlist()).text; } catch (e) { return 'ERROR ' + e.message; } })()`);
        return r.value || 'ERROR ' + r.error;
      };
      const tSch = await nlText('schematic'), tCfg = await nlText('config');
      const sub = (t) => (t.match(/\* em_ihp L2n0 \S+\n\.subckt[^]*?\.ends L2n0/) || [''])[0];
      R.values.viewSelection = { schematic: sub(tSch), config: sub(tCfg) };
      check('with an ideal schematic view, the default netlist uses the schematic', /\* em_ihp L2n0 schematic/.test(tSch) && /^L0 a b 1\.643n/m.test(sub(tSch)) && !/Rdc/.test(tSch), sub(tSch));
      check('a config binding L2n0 to em_model uses the model', /\* em_ihp L2n0 em_model/.test(tCfg) && /^Rdc a \S+ 1\.602593$/m.test(sub(tCfg)) && /^\.subckt L2n0 a b sub$/m.test(sub(tCfg)), sub(tCfg));
      Host.fs.rm(ws.viewDir(LIB, 'L2n0', 'schematic'));
      ws.cache.clear();
    }
    await Host.dev.snapshot('ana:last', `${OUT}/emmodel_ana.png`); R.shots.push(`${OUT}/emmodel_ana.png`);
  } catch (err) {
    R.pass = false;
    R.errors.push('exception: ' + (err && err.stack ? err.stack : err));
  }
  if (R.errors.length) R.pass = false;
  return R;
})();
