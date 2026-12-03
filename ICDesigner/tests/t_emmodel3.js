// ICD_TEST_JS (Library Manager): the EM model of a centre-tapped inductor (3-port result) in the user interface and in
// simulations, without an EM solve. A cell with the PDK's inductor3 PCell (w = 12u, d = 230u, 2 turns) and pins la, lb
// (TopMetal1) and ct (TopMetal2) gets three via ports from SUBGND; its EM folder is seeded with the S-parameters of a
// known centre-tapped circuit (EMModel.evaluate of a 'ct3' model, ports la, lb, ct) and result.json in the runner's
// shape with the stamp of the saved layout, ports and setup, so that the layout editor shows it as a current result.
//   1. result block: the differential figures with the centre tap grounded and the common mode; Create Model… enabled
//   2. the dialog: fields (centre tap preselected by the port name ct, terminal names a, b, ct, sub), a duplicate terminal
//      name and an end chosen as the centre tap refused in the dialog with the fit's reason; Create with la, lb, ct, sub
//   3. views em_model and symbol (pins la, lb, ct, sub), model.json, <cell>_model.s3p, <cell>_model.cir; the Model block
//      (the coupling Kab, the common-mode rows); the elements equal the known circuit; the schematic passes Check
//   4. AC through the Analysis window (ngspice, Xyce, VACASK): 1 V AC at la, lb, ct and sub grounded: v(la)/(-i(V0))
//      at 5 frequencies against 1/Y_aa of EMModel.evaluate of the written model (1e-4)
//   5. a cell with a symbol of other pins: the dialog's symbol note follows the terminal names as they are typed
//   6. Plot vs EM: the waveform viewer with the EM and model datasets and the Ldiff, Qdiff, Lcm traces
//   ICD_TEST_MSGBOX=0 tests/run.sh tests/t_emmodel3.js <out> libmgr      (about 2 minutes; no EM solver)
// The result ([test] {...}) has pass:false if a check failed or a page logged an error; screenshots in <out>.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut || '/tmp/t_emmodel3';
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
      // fill the open form dialog by field label; press the primary button unless press = false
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
      els: () => Object.fromEntries(T.$$('.em-model [data-el]').map((e) => [e.dataset.el, e.textContent])),
      rep: () => Object.fromEntries(T.$$('.em-model [data-rep]').map((e) => [e.dataset.rep, e.textContent])),
    };
    window.__T = T;
    return { n: 0 };
  };

  try {
    for (const s of ['layoutdb', 'flow', 'touchstone', 'em', 'emmodel', 'emmodelview', 'netlist']) await load(`../shared/${s}.js`);
    // ------------------------------------------------------------ workspace, the inductor3 cell, seeded EM folder
    const LIB = 'em3', dir = OUT + '/ws';
    Host.fs.rm(dir);
    const ws = Workspace.create(dir);
    ws.createLib(LIB, 'ihp-sg13g2', dir + '/' + LIB);
    const P = { w: '12u', s: '2.1u', d: '230u', nr_r: '2', l: '', r: '', blockqrc: '1', subE: '0' };
    const inst = { id: 'i1', name: 'L1', lib: 'sg13g2_pr', cell: 'inductor3', view: 'layout', x: 0, y: 0, orient: 'R0', params: P };
    const g = await Flow.ensurePcells(ws, [LayoutDB.pcellOf(ws, inst)]);
    check('inductor3 PCell generated', g.ok, g.errors);
    // the PCell's terminals (inductor3, w = 12u: LA, LB on TopMetal1, LC on TopMetal2, at the bottom edge)
    const PINS = [{ name: 'la', metal: 'TopMetal1', b: [-20100, -1000, -8100, 1000] }, { name: 'lb', metal: 'TopMetal1', b: [8100, -1000, 20100, 1000] }, { name: 'ct', metal: 'TopMetal2', b: [-6000, -1000, 6000, 1000] }];
    const SETUP = { ...EM.defaults(), stackup: 'SG13G2_FDTD_300um.xml', fstart: '0', fstop: '25G', points: '501', cell: '1', energy: '-50', threads: '8' };
    const ports = PINS.map((p, i) => ({ ...EM.portAtPin(p, 'SUBGND'), id: `e${i + 1}`, n: i + 1 }));
    const truth = { kind: 'ct3', z0: 50, ports: { a: 1, b: 2, ct: 3 }, elements: { rdc: 1.6, l0: 2.0e-9, skin: [{ r: 1.4, l: 0.12e-9 }], cp: 28e-15, m: 0.32e-9,
      shunt: [{ cox: 70e-15, rsub: 2500, csub: 28e-15 }, { cox: 72e-15, rsub: 2400, csub: 27e-15 }, { cox: 35e-15, rsub: 4000, csub: 14e-15 }] } };
    const freqs = Array.from({ length: 501 }, (_, i) => i * 50e6);
    const net = EMModel.evaluate(truth, freqs);
    const seed = async (cell, pins) => {
      ws.createCell(LIB, cell);
      const em = { setup: SETUP, ports };
      ws.write(LIB, cell, 'layout', 'layout', { dbu: 0.001, instances: [inst], shapes: [], pins: pins.map((p, i) => ({ id: `pin${i}`, ...p, dir: 'inout' })), em });
      const stamp = await Flow.emStamp(ws, LIB, cell, 'layout', em.setup, em.ports);
      const emDir = Flow.emDir(ws, LIB, cell, 'layout');
      Host.fs.mkdir(emDir);
      const snp = Host.path.join(emDir, `${cell}.s3p`);
      Host.fs.writeText(snp, Touchstone.write(net, { comment: 'synthetic centre-tapped inductor (t_emmodel3.js)' }));
      Host.fs.writeJSON(Host.path.join(emDir, 'result.json'), { ok: true, mode: 'run', snp, nports: 3, z0: 50, cells: null, ncells: null, timesteps: [], seconds: null,
        fstart: 0, fstop: 25e9, numfreq: 501, warnings: [], stamp, mesh: Host.path.join(emDir, 'mesh.json'), model: Host.path.join(emDir, 'model.gds') });
      return stamp;
    };
    await seed('L3', PINS);
    await seed('L3s', PINS);
    // L3s has a symbol with other pin names
    ws.write(LIB, 'L3s', 'symbol', 'symbol', Symbols.finish(JSON.parse(JSON.stringify(Symbols.boxSymbol(['p', 'n', 'vc', 'gnd'].map((name) => ({ name, dir: 'inout' })), { title: 'L3s' })))));
    LM.openWorkspace(dir);
    await Host.openWindow('editor', { open: { lib: LIB, cell: 'L3', view: 'layout' }, workspace: dir });
    await sleep(2000);
    await Host.dev.eval('editor', `(${helpers})()`);

    // ------------------------------------------------------------ 1-3. result block, dialog, Create
    const b1 = await ed(async (LIB) => {
      const ed = T.ed();
      Shell.panel.h = 420; Shell.layoutBody();
      ed.emOpen();
      await T.sleep(800);
      T.ok(/^done in/.test(T.txt(T.$('.em-status'))), 'seeded result: status done, not stale', T.txt(T.$('.em-status')));
      const title = T.txt(T.$('.em-result .em-title'));
      T.ok(/RESULT BETWEEN PORTS 1 AND 2, CENTRE TAP 3 GROUNDED, AT/.test(title), 'result block: differential between ports 1 and 2, centre tap 3 grounded', title);
      const figs = Object.fromEntries(T.$$('.em-result [data-fig]').map((e) => [e.dataset.fig, e.textContent]));
      T.ok(figs['L (diff)'] && figs['L (cm)'] && figs['R (cm)'], 'result block: L (diff) and the common mode L (cm), R (cm)', figs);
      const btn = T.btn('Create Model…');
      T.ok(btn && !btn.disabled, 'Create Model… enabled for a centre-tapped 3-port result', btn && btn.title);
      btn.click();
      await T.sleep(250);
      const labels = T.$$('.modal .form-row .form-label').map(T.txt);
      T.eq(labels, ['Fit band up to (Hz)', 'Skin sections', 'Centre tap', 'Terminal a (end)', 'Terminal b (end)', 'Terminal ct (centre tap)', 'Terminal sub (substrate)', 'View name'], 'dialog fields (3 ports)');
      const sel = T.$$('.modal .form-row select')[1];
      T.ok(sel && sel.value === '3' && /port 3 \(ct\)/.test(sel.selectedOptions[0].textContent) && /by its name/.test(T.txt(T.$$('.modal .form-hint')[1])), 'centre tap preselected: port 3 (ct), by its name', sel && [sel.value, T.txt(T.$$('.modal .form-hint')[1])]);
      const inputs = T.$$('.modal .form-row input').map((i) => i.value);
      T.eq(inputs.slice(1, 5), ['a', 'b', 'ct', 'sub'], 'terminal names default a, b, ct, sub');
      let f = await T.form({ 'Terminal a (end)': 'la', 'Terminal b (end)': 'la' });
      T.ok(f.open && /the terminal names must differ \('la' is used twice\)/.test(f.error), 'duplicate terminal name: refused in the dialog', f.error);
      f = await T.form({ 'Terminal b (end)': 'lb', 'Centre tap': '1' });
      T.ok(f.open && /^3-port data: .*not a centre-tapped inductor/.test(f.error), 'an end chosen as the centre tap: the fit refuses it in the dialog', f.error);
      f = await T.form({ 'Centre tap': '3' });
      T.ok(!f.open, 'Create with la, lb, ct, sub', f.error);
      await T.sleep(400);
      const ws = Shell.ws;
      T.eq([ws.viewType(LIB, 'L3', 'em_model'), ws.viewType(LIB, 'L3', 'symbol')], ['schematic', 'symbol'], 'views em_model (schematic) and symbol written');
      T.eq(ws.symbol(LIB, 'L3').pins.map((p) => p.name), ['la', 'lb', 'ct', 'sub'], 'symbol pins la, lb, ct, sub');
      const dir = Flow.emDir(ws, LIB, 'L3', 'layout');
      T.ok(['model.json', 'L3_model.s3p', 'L3_model.cir'].every((x) => Host.fs.exists(Host.path.join(dir, x))), 'model.json, L3_model.s3p, L3_model.cir in the EM folder');
      const cir = Host.fs.readText(Host.path.join(dir, 'L3_model.cir')) || '';
      T.ok(/^\.subckt L3 la lb ct sub$/m.test(cir) && /^Kab L0a L0b /m.test(cir), 'L3_model.cir: .subckt L3 la lb ct sub and the K line', cir.split('\n').filter((l) => /^(\.subckt|Kab)/.test(l)));
      const els = T.els(), rep = T.rep();
      T.ok(/^k = 0\.\d+/.test(els.Kab || '') && rep['Common-mode L error'] && rep.Coupling && /^port 3 \(chosen\)/.test(rep['Centre tap'] || ''), 'Model block: Kab, coupling, common-mode rows, centre tap port 3', { els, rep });
      const mf = ed.emS.modelFile;
      T.ok(mf && mf.model.kind === 'ct3' && JSON.stringify(mf.terminals) === '["la","lb","ct","sub"]' && mf.options.ctPort === 3, 'model.json: kind ct3, terminals, the centre-tap option', mf && { terminals: mf.terminals, options: mf.options });
      T.btn('Open Schematic').click();
      await T.sleep(800);
      const se = Shell.active.ed;
      T.ok(Shell.active.doc.view === 'em_model' && se.kind === 'schematic', 'Open Schematic: em_model in the schematic editor');
      T.eq(se.checkSchematic().map((d) => `${d.kind}: ${d.msg}`), [], 'the generated schematic passes the editor\'s Check');
      se.fit();
      return T.take({ els, rep, labels, model: mf && mf.model });
    }, LIB);
    R.values.dialog = { labels: b1.labels, elements: b1.els, report: b1.rep };
    await shot('editor', 'emmodel3_schematic', 600);
    if (b1.model) {
      const e = b1.model.elements, t = truth.elements, rel = (a, b) => Math.abs(a / b - 1);
      const errs = { rdc: rel(e.rdc, t.rdc), l0: rel(e.l0, t.l0), m: rel(e.m, t.m), cp: rel(e.cp, t.cp), cox: Math.max(...e.shunt.map((s, i) => rel(s.cox, t.shunt[i].cox))) };
      R.values.recovery = errs;
      check('the model written through the dialog recovers the known circuit (1e-4)', Object.values(errs).every((x) => x < 1e-4), errs);
    }

    // ------------------------------------------------------------ 4. AC through the Analysis window
    await Host.dev.eval('editor', 'Shell.closeTab(Shell.active).then(() => true)');
    ws.cache.clear();
    {
      const instances = [], labels = [];
      let k = 0;
      for (const [libName, c, name, x, y, params, nets] of [[LIB, 'L3', 'L1', 0, 0, {}, { la: 'la', lb: '0', ct: '0', sub: '0' }], ['analogLib', 'vdc', 'V0', -200, 0, { dc: '0', acm: '1', acp: '0' }, { PLUS: 'la', MINUS: '0' }]]) {
        instances.push({ id: `i${k++}`, name, lib: libName, cell: c, view: 'symbol', x, y, orient: 'R0', params });
        for (const p of ws.symbol(libName, c).pins) if (nets[p.name] != null) labels.push({ id: `l${k++}`, text: nets[p.name], x: x + p.x, y: y + p.y });
      }
      ws.createCell(LIB, 'tb3');
      ws.write(LIB, 'tb3', 'schematic', 'schematic', { instances, wires: [], pins: [], labels, notes: [] });
    }
    const model = Host.fs.readJSON(Host.path.join(Flow.emDir(ws, LIB, 'L3', 'layout'), 'model.json')).model;
    await Host.openWindow('ana', { key: `${LIB}/tb3`, lib: LIB, cell: 'tb3', view: 'schematic', workspace: dir });
    await sleep(1800);
    for (const sim of ['ngspice', 'xyce', 'vacask']) {
      if (!Host.tools().tools[sim]) { R.skipped.push(`AC: ${sim} not installed`); continue; }
      const r = (await Host.dev.eval('ana:last', `(async () => {
        ANA.load(${JSON.stringify(LIB)}, 'tb3', 'schematic');
        ANA.state.simulator = ${JSON.stringify(sim)};
        for (const m of ANA.state.models) m.enabled = false;
        const a = ANA.state.analyses;
        for (const k of ['op', 'tran', 'dc', 'ac', 'noise']) a[k].enabled = false;
        Object.assign(a.ac, { added: true, enabled: true, type: 'dec', points: '40', fstart: '100meg', fstop: '20g' });
        ANA.state.temps = '27'; ANA.state.outputs = []; ANA.state.sweep = { var: '', values: '' }; ANA.state.corners = [];
        await ANA.run();
        const r = ANA.runs[0] || {};
        const W = (e) => { try { const w = Expr.run(e, Expr.plotContext(r.plots.ac, {})); return { x: Array.from(w.x), re: Array.from(w.re), im: w.im ? Array.from(w.im) : null }; } catch (err) { return { error: err.message }; } };
        return { ok: r.ok, error: r.error, va: r.plots && r.plots.ac ? W('v(la)') : null, i: r.plots && r.plots.ac ? W('i(V0)') : null,
          deck: (ANA.lastDeck || '').split('\\n').filter((l) => /Kab|subckt L3|XL1/.test(l)).slice(0, 6), log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 6) };
      })()`)).value || {};
      if (!r.ok || !r.va || !r.i || r.va.error || r.i.error) { check(`AC (${sim}) run`, false, r); continue; }
      const x = r.va.x, cand = x.map((v, i) => i).filter((i) => x[i] >= 0.5e9 && x[i] <= 12e9);
      const idx = [...new Set([0.5e9, 1e9, 2.4e9, 4.8e9, 10e9].map((t) => cand.reduce((b, i) => (Math.abs(x[i] - t) < Math.abs(x[b] - t) ? i : b), cand[0])))];
      const Y = Touchstone.toY(EMModel.evaluate(model, idx.map((i) => x[i])));
      const rows = idx.map((i, k) => {
        const v = [r.va.re[i], r.va.im[i]], c = [-r.i.re[i], -r.i.im[i]], d = c[0] * c[0] + c[1] * c[1];
        const z = [(v[0] * c[0] + v[1] * c[1]) / d, (v[1] * c[0] - v[0] * c[1]) / d];
        const ya = [Y[0][0].re[k], Y[0][0].im[k]], dy = ya[0] * ya[0] + ya[1] * ya[1], zm = [ya[0] / dy, -ya[1] / dy];
        return { f: x[i], zSim: z.map((q) => +q.toPrecision(7)), zModel: zm.map((q) => +q.toPrecision(7)), relErr: +(Math.hypot(z[0] - zm[0], z[1] - zm[1]) / Math.hypot(zm[0], zm[1])).toExponential(2) };
      });
      R.values[`ac_${sim}`] = { rows, deck: r.deck };
      check(`AC (${sim}): v(la)/(-i(V0)) = 1/Y_aa of the written model within 1e-4 at ${rows.length} frequencies`, rows.length === 5 && rows.every((q) => q.relErr <= 1e-4), rows);
    }

    // ------------------------------------------------------------ 5. symbol of other pins: the note follows the names
    await Host.openWindow('editor', { open: { lib: LIB, cell: 'L3s', view: 'layout' }, workspace: dir });
    await sleep(1500);
    await Host.dev.eval('editor', `(${helpers})()`);
    const b5 = await ed(async () => {
      const ed = T.ed();
      ed.emOpen();
      await T.sleep(700);
      ed.emModelDialog();
      await T.sleep(300);
      const note = () => T.txt(T.$('.modal .form-static'));
      const vis = () => { const s = T.$('.modal .form-static'); return !!s && !s.classList.contains('hidden'); };
      const n0 = note(), v0 = vis();
      await T.form({ 'Terminal a (end)': 'p', 'Terminal b (end)': 'n', 'Terminal ct (centre tap)': 'vc', 'Terminal sub (substrate)': 'gnd' }, false);
      const v1 = vis();
      T.ok(v0 && /the model's terminals are a, b, ct, sub/.test(n0 || '') && !v1, 'symbol of other pins: the note is shown for a, b, ct, sub and goes when the names match its pins', { n0, v0, v1 });
      T.cancel();
      return T.take();
    });

    // ------------------------------------------------------------ 6. Plot vs EM (L3)
    await Host.dev.eval('editor', 'Shell.closeTab(Shell.active).then(() => true)');
    await sleep(500);
    const b6 = await ed(async () => {
      const ed = T.ed();
      T.ok(ed.doc.cell === 'L3', 'back on L3', ed.doc.cell);
      ed.emOpen();
      await T.sleep(500);
      const b = T.btn('Plot vs EM');
      T.ok(b && !b.disabled, 'Plot vs EM enabled');
      if (b) b.click();
      return T.take();
    });
    await sleep(2500);
    const wv = (await Host.dev.eval('wave', '({ labels: Wave.datasets.map((d) => d.label), traces: [...Wave.traces.values()].map((t) => [t.expr, t.label, t.kind]) })')).value || {};
    R.values.wave = wv;
    const tr = wv.traces || [];
    check('Plot vs EM: datasets EM and model; Ldiff, Qdiff, Lcm and five dB(S) traces from both (16 traces)', JSON.stringify(wv.labels) === '["EM","model"]' && tr.length === 16
      && ['Ldiff', 'Qdiff', 'Lcm'].every((n) => tr.filter((t) => t[1] && t[1].startsWith(n)).length === 2), wv);
    await shot('wave', 'emmodel3_wave', 600);
    void b5; void b6;
  } catch (e) { R.pass = false; R.failed.push('exception: ' + (e && e.stack ? e.stack : e)); }
  return R;
})();
