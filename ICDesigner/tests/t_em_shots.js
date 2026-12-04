// ICD_TEST_JS (Library Manager): documentation screenshots of the layout editor's EM simulation (docs/screenshots
// 72-77, docs/SCREENSHOTS.md, docs/USER_GUIDE.md "EM simulation"), on the PDK inductor (workflow/L_2n0_simplified.gds).
//   tests/run.sh tests/t_em_shots.js <out> libmgr --size 1600x1000 --test-arg ws=<workspace folder> --test-arg emRef=<EM folder of the reference run>
// ws: one neutral workspace folder (such as /tmp/icd-demo/ws, tests/shots.sh) for the three parts, re-created for each;
// default <out>/ws_pins, <out>/ws_ref, <out>/ws_model. Every capture goes through tests/shot_guard.js: the run fails
// if a window shows a scratch path or the home directory.
// emRef: the EM folder (result.json, L2n0.s1p, mesh.json) of the full reference run of tests/t_em.js (full=1, about
// 20 minutes): this script builds the same layout, port and setup, so the copied result is current, not stale. Without
// emRef (or when its stamp differs) the result shots come from a quick run (cell 2 µm, end criterion -20 dB).
// Checks are printed as [test] {...}; pass:false if one failed. A light-theme snapshot is kept in <out> as a check.
// 78-81, the EM model (docs/USER_GUIDE.md "EM model"): the Create Model dialog, the Model block, the generated schematic
// and model vs EM in the waveform viewer, on an EM folder seeded from tests/fixtures/em/L_2n0_2port_nm.s2p (two via
// ports from SUBGND, the full-accuracy reference result; as t_emmodel.js, with the run facts of that run: 263 × 230
// × 31 cells, 154 830 timesteps per excitation, 41 min 7 s) — no solver. --test-arg part=model takes
// these only (no mesh, no run); part=em the 72-77 only; default both.
// 88, 89 (part=ct, docs/USER_GUIDE.md "Centre-tapped inductors"): Create Model on the 3-port result of a centre-tapped
// inductor and the generated schematic. --test-arg emRef3=<EM folder of a 3-port inductor3 result (result.json,
// <cell>.s3p)> --test-arg lay3=<layout.json of that cell (PCell, pins la, lb, ct, the three via ports and the setup)>
// [--test-arg lib3=LCDCO --test-arg cell3=dco_ind] (the names of the run: they are part of the result's stamp). The
// cell is rebuilt in the neutral workspace, so the copied result is current; the dialog gets the terminal names la, lb.
// --test-arg theme=<themeID> (e.g. lightModern): the theme of every capture (default: the app's, dark).
(async () => {
  const A = window.host.launch.args, OUT = A.testOut || '/tmp/t_em_shots', REF = A.emRef || '', REF3 = A.emRef3 || '', PART = A.part || 'all';
  const wsDir = (name) => A.ws || OUT + '/' + name;
  const R = { pass: true, failed: [], shots: [], values: {}, errors: [] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const check = (name, pass, detail) => { if (!pass) { R.pass = false; R.failed.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`); } };
  const ev = async (kind, fn, ...args) => { const r = await Host.dev.eval(kind, `(async () => (${fn})(...${JSON.stringify(args)}))()`); if (r.error) { R.pass = false; R.errors.push(`${kind}: ${r.error}`); } return r.value; };
  const shot = async (kind, name, wait = 700) => { await sleep(wait); const r = await ShotGuard.snapshot(kind, `${OUT}/${name}.png`); R.shots.push(name + (r && r.error ? ' ERROR ' + r.error : '')); };
  const openEd = async (dir, lib, cell, wait = 1800) => { await Host.openWindow('editor', { open: { lib, cell, view: 'layout' }, workspace: dir }); await sleep(wait); };
  const SETUP = { stackup: 'SG13G2.xml', fstart: '0', fstop: '30G', points: '401', cell: '1', cpw: '20', margin: '200', energy: '-50', boundary: 'pec', merge: '1', threads: '0' };
  try {
    for (const s of ['../../tests/shot_guard.js', '../shared/layoutdb.js', '../shared/flow.js', '../shared/touchstone.js', '../shared/em.js']) await load(s);
    if (A.theme) await Host.setSettings({ themeID: A.theme });   // --test-arg theme=lightModern: every capture in that theme
    // the editor's tabs closed before a part re-creates the workspace (one folder for all parts: no stale tab)
    const closeTabs = () => ev('editor', async () => { for (const t of [...Shell.tabs]) await Shell.closeTab(t); return 1; });
    const pdkGds = Host.path.join(Tech.get('ihp-sg13g2').em.workflow(), 'L_2n0_simplified.gds');
    const mkws = (dir) => {
      Host.fs.rm(dir);
      const ws = Workspace.create(dir);
      ws.createLib('em_ihp', 'ihp-sg13g2', dir + '/em_ihp');
      const e = Importers.gdsView(ws, 'em_ihp', 'L2n0', 'layout', pdkGds, 'L_2n0_simplify');
      check('imported the PDK inductor GDS', !e, e);
      return ws;
    };

    if (PART !== 'model' && PART !== 'ct') {
    // ------------------------------------------------------------ 72-75: the worked example (pins, ports, setup, mesh)
    const dir1 = wsDir('ws_pins');
    mkws(dir1);
    LM.openWorkspace(dir1);
    await openEd(dir1, 'em_ihp', 'L2n0');
    const p1 = await ev('editor', async (SETUP) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const ed = Shell.active.ed;
      Shell.panel.h = 230; Shell.layoutBody();
      await sleep(300);
      ed.change(() => ed.data.pins.push({ id: uid('p'), name: 'ina', metal: 'TopMetal1', b: [-34200, 0, -22200, 10000], dir: 'inout' },
        { id: uid('p'), name: 'inb', metal: 'TopMetal1', b: [22200, 0, 34200, 10000], dir: 'inout' }));
      ed.emOpen();
      const r = ed.emPortBetween('ina', 'inb');
      ed.emSetSetup(SETUP);
      await ed.save();
      ed.emSelectPort(r.port.id, false);
      ed.zoomTo([-40000, -6000, 40000, 16000]);
      ed.vp.zoomAt(1.6);
      return { port: r.port, error: r.error };
    }, SETUP);
    check('worked example: port between the pins', p1 && p1.port && JSON.stringify(p1.port.b) === '[-22200,0,22200,10000]', p1);
    await shot('editor', '72_em_panel_ports');
    // the single-ended alternative: a via port from SUBGND under each pin (the dashed SUBGND patch joins them)
    const p2 = await ev('editor', async () => {
      const ed = Shell.active.ed;
      ed.emDeletePort(ed.data.em.ports[0].id);
      const a = ed.emPortAtPin('ina', 'SUBGND'), b = ed.emPortAtPin('inb', 'SUBGND');
      ed.emS.selPort = null; ed.emRender();
      ed.zoomTo([-40000, -6000, 40000, 16000]);
      ed.vp.zoomAt(1.6);
      return { a: a.port, b: b.port };
    });
    check('two via ports from SUBGND', p2 && p2.a && p2.b && p2.a.type === 'via' && p2.b.from === 'SUBGND', p2);
    await shot('editor', '73_em_via_ports');
    const back = await ev('editor', () => { const ed = Shell.active.ed; ed.undo(); ed.undo(); ed.undo(); ed.emRender(); return ed.data.em.ports.map((p) => [p.n, p.type, p.b]); });
    check('undo: back to the in-plane port', JSON.stringify(back) === '[[1,"inplane",[-22200,0,22200,10000]]]', back);
    await ev('editor', () => { Shell.active.ed.emSetupDialog(); return 1; });
    await shot('editor', '74_em_setup_dialog', 500);
    await ev('editor', () => { document.querySelector('.modal-buttons .vs-button.secondary').click(); return 1; });
    const m = await ev('editor', async () => {
      const ed = Shell.active.ed;
      const ok = await ed.emMesh();
      ed.emS.selPort = null;
      const b = ed.emS.mesh.bbox;
      ed.vp.fit([b[0] * 1000, b[1] * 1000, b[3] * 1000, b[4] * 1000], 12);
      ed.emRender();
      return { ok, cells: ed.emS.mesh.cells, status: document.querySelector('.em-status').textContent };
    });
    R.values.mesh = m;
    check('mesh: 265 × 230 × 31', m && m.ok && JSON.stringify(m.cells) === '[265,230,31]', m);
    await shot('editor', '75_em_mesh_preview');
    // light theme: the overlays must stay readable (kept in <out> only)
    await Host.setSettings({ themeID: 'lightModern' });
    await sleep(900);
    await ev('editor', () => { const ed = Shell.active.ed; ed.zoomTo([-40000, -6000, 40000, 16000]); return 1; });
    await shot('editor', 'em_light_theme_check');
    await Host.setSettings({ themeID: A.theme || 'darkModern' });
    await sleep(600);
    await ev('editor', async () => { await Shell.closeTab(Shell.active); return 1; });

    // ------------------------------------------------------------ 76, 77: the result (t_em.js's layout, port, setup)
    const dir2 = wsDir('ws_ref');
    const ws2 = mkws(dir2);
    const d = ws2.read('em_ihp', 'L2n0', 'layout');
    ws2.write('em_ihp', 'L2n0', 'layout', 'layout', { ...d, em: { setup: { ...EM.defaults(), ...SETUP },
      ports: [{ id: 'p1', n: 1, name: 'P1', type: 'inplane', b: [-22200, 0, 22200, 10000], layer: 'TopMetal1', dir: 'x', z0: '50' }] } });
    const emDir = Flow.emDir(ws2, 'em_ihp', 'L2n0', 'layout');
    const ref = REF && Host.fs.readJSON(Host.path.join(REF, 'result.json'));
    const cur = await Flow.emStamp(ws2, 'em_ihp', 'L2n0', 'layout', { ...EM.defaults(), ...SETUP }, ws2.read('em_ihp', 'L2n0', 'layout').em.ports);
    R.values.reference = { emRef: REF || null, refStamp: ref ? ref.stamp : null, stamp: cur };
    const useRef = !!(ref && ref.ok && ref.stamp === cur);
    if (useRef) Host.fs.copyDir(REF, emDir);
    LM.openWorkspace(dir2);
    await openEd(dir2, 'em_ihp', 'L2n0');
    const res = await ev('editor', async (useRef) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const ed = Shell.active.ed;
      Shell.panel.h = 380; Shell.layoutBody();
      if (!useRef) { ed.emSetSetup({ cell: '2', energy: '-20' }); await ed.emRun(); }
      ed.emOpen();
      await sleep(800);
      ed.emS.selPort = ed.data.em.ports[0].id;
      ed.fit();
      ed.emRender();
      const st = document.querySelector('.em-status').textContent;
      const figs = [...document.querySelectorAll('.em-result .em-kv > div')].map((x) => x.textContent);
      return { status: st, figs };
    }, useRef);
    R.values.result = { from: useRef ? 'reference run (copied, current stamp)' : 'quick run', ...res };
    check('result: done, not stale', res && /^done in/.test(res.status), res && res.status);
    await shot('editor', '76_em_result');
    await ev('editor', () => { document.querySelector('.em-actions button[data-em="Plot"]').click(); return 1; });
    await sleep(2500);
    await shot('wave', '77_em_waveforms');
    }

    // ------------------------------------------------------------ 78-81: the EM model (seeded EM folder, no solver)
    if (PART !== 'em' && PART !== 'ct') {
      for (const s of ['../shared/emmodel.js', '../shared/emmodelview.js']) await load(s);
      if (A.ws && PART !== 'model') await closeTabs();
      const dir3 = wsDir('ws_model');
      const ws3 = mkws(dir3);
      const PA = { name: 'ina', metal: 'TopMetal1', b: [-34200, 0, -22200, 10000] }, PB = { name: 'inb', metal: 'TopMetal1', b: [22200, 0, 34200, 10000] };
      const d = ws3.read('em_ihp', 'L2n0', 'layout');
      const em = { setup: { ...EM.defaults(), ...SETUP }, ports: [EM.portAtPin(PA, 'SUBGND'), EM.portAtPin(PB, 'SUBGND')].map((p, i) => ({ ...p, id: `e${i + 1}`, n: i + 1 })) };
      ws3.write('em_ihp', 'L2n0', 'layout', 'layout', { ...d, pins: [PA, PB].map((p, i) => ({ id: `pin${i}`, ...p, dir: 'inout' })), em });
      // the EM folder as a run leaves it: <cell>.s2p and result.json with the stamp of this layout, ports and setup
      const stamp = await Flow.emStamp(ws3, 'em_ihp', 'L2n0', 'layout', em.setup, em.ports);
      const emDir = Flow.emDir(ws3, 'em_ihp', 'L2n0', 'layout'), snp = Host.path.join(emDir, 'L2n0.s2p');
      const text = Host.fs.readText(Host.path.join(Host.launch.appDir, 'tests', 'fixtures', 'em', 'L_2n0_2port_nm.s2p'));
      Host.fs.mkdir(emDir);
      Host.fs.writeText(snp, text);
      const net = Touchstone.parse(text, { name: snp });
      // the run facts of the full-accuracy 2-port run the fixture comes from
      const FACTS = { cells: [263, 230, 31], ncells: 1875190, timesteps: [154830, 154830], seconds: 2466.655, fstart: 0, fstop: 3e10, numfreq: 401 };
      check('the fixture matches the run facts (band, points)', net.freq[0] === FACTS.fstart && net.freq[net.freq.length - 1] === FACTS.fstop && net.freq.length === FACTS.numfreq, [net.freq[0], net.freq[net.freq.length - 1], net.freq.length]);
      Host.fs.writeJSON(Host.path.join(emDir, 'result.json'), { ok: true, mode: 'run', snp, nports: 2, z0: net.z0, ...FACTS, warnings: [], stamp, mesh: Host.path.join(emDir, 'mesh.json'), model: Host.path.join(emDir, 'model.gds') });
      LM.openWorkspace(dir3);
      await openEd(dir3, 'em_ihp', 'L2n0');
      await ev('editor', async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const ed = Shell.active.ed;
        Shell.panel.h = 430; Shell.layoutBody();
        ed.emOpen();
        await sleep(600);
        ed.zoomTo([-60000, -20000, 60000, 30000]);
        document.querySelector('.em-panel button[data-em="Create Model…"]').click();
        return 1;
      });
      await shot('editor', '78_em_model_dialog', 600);
      const blk = await ev('editor', async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('.modal-buttons .vs-button:not(.secondary)').click();
        await sleep(800);
        const ed = Shell.active.ed;
        Shell.panel.h = 640; Shell.layoutBody();
        await sleep(300);
        ed.fit();
        const m = document.querySelector('.em-model');
        if (m) m.scrollIntoView({ block: 'end' });
        const toast = document.getElementById('toast');
        if (toast) toast.textContent = '';
        return { views: Shell.ws.views('em_ihp', 'L2n0').map((v) => v.name), rows: m ? [...m.querySelectorAll('[data-rep]')].map((e) => `${e.dataset.rep}: ${e.textContent}`) : null };
      });
      R.values.model = blk;
      check('model views written (em_model, symbol)', blk && blk.views.includes('em_model') && blk.views.includes('symbol'), blk);
      await shot('editor', '79_em_model_block', 2600);
      // the generated schematic (Open Schematic), the panel closed so it gets the editor area
      const nd = await ev('editor', async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('.em-panel button[data-em="Open Schematic"]').click();
        await sleep(700);
        const se = Shell.active.ed, n = se.checkSchematic().length;
        Shell.togglePanel(false);
        await sleep(300);
        se.fit();
        return { view: Shell.active.doc.view, problems: n };
      });
      check('Open Schematic: em_model, no problems', nd && nd.view === 'em_model' && nd.problems === 0, nd);
      await shot('editor', '80_em_model_schematic', 700);
      await ev('editor', async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        Shell.open('em_ihp', 'L2n0', 'layout');
        await sleep(500);
        Shell.active.ed.emModelPlot();
        return 1;
      });
      await sleep(2500);
      // the read-out at 11.39 GHz (legend values and tooltip), as if the mouse were there
      await ev('wave', () => { Wave.hoverX = 11.3924e9; Wave.drawAll(); return 1; });
      await shot('wave', '81_em_model_vs_em');
    }
    // ------------------------------------------------------------ 88, 89: centre-tapped inductor (3-port result)
    if (PART === 'ct') {
      for (const s of ['../shared/emmodel.js', '../shared/emmodelview.js']) await load(s);
      const dir4 = wsDir('ws_ct'), LIB3 = A.lib3 || 'LCDCO', CELL3 = A.cell3 || 'dco_ind';
      Host.fs.rm(dir4);
      const ws4 = Workspace.create(dir4);
      ws4.createLib(LIB3, 'ihp-sg13g2', dir4 + '/' + LIB3);
      ws4.createCell(LIB3, CELL3);
      // the layout view of the run (the inductor3 PCell, pins la, lb, ct, the three via ports and the setup in data.em)
      const lay = Host.fs.readJSON(A.lay3 || '');
      check('the layout view of the 3-port run (lay3)', !!(lay && lay.em && lay.em.ports.length === 3), A.lay3);
      if (lay) ws4.write(LIB3, CELL3, 'layout', 'layout', lay);
      const g = await Flow.ensurePcells(ws4, (lay ? lay.instances : []).map((i) => LayoutDB.pcellOf(ws4, i)).filter((x) => x && !x.error));
      check('PCells generated', g.ok, g.errors);
      const ref = REF3 && Host.fs.readJSON(Host.path.join(REF3, 'result.json'));
      const cur = lay ? await Flow.emStamp(ws4, LIB3, CELL3, 'layout', lay.em.setup, lay.em.ports) : null;
      check('the 3-port reference result matches this layout, ports and setup (current stamp)', !!(ref && ref.ok && ref.stamp === cur), [ref && ref.stamp, cur]);
      const emDir = Flow.emDir(ws4, LIB3, CELL3, 'layout');
      Host.fs.mkdir(emDir);
      if (ref) {
        const snp = Host.path.join(emDir, Host.path.basename(ref.snp));
        Host.fs.writeText(snp, Host.fs.readText(Host.path.join(REF3, Host.path.basename(ref.snp))));
        Host.fs.writeJSON(Host.path.join(emDir, 'result.json'), { ...ref, snp, mesh: Host.path.join(emDir, 'mesh.json'), model: Host.path.join(emDir, 'model.gds') });
      }
      LM.openWorkspace(dir4);
      await openEd(dir4, LIB3, CELL3);
      await ev('editor', async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const ed = Shell.active.ed;
        Shell.panel.h = 430; Shell.layoutBody();
        ed.emOpen();
        await sleep(700);
        ed.fit();
        ed.emModelDialog();
        await sleep(400);
        for (const row of document.querySelectorAll('.modal .form-row')) {
          const v = { 'Terminal a (end)': 'la', 'Terminal b (end)': 'lb' }[row.querySelector('.form-label').textContent];
          const i = row.querySelector('input');
          if (v != null && i) { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }
        }
        return 1;
      });
      await shot('editor', '88_em_model_dialog_ct', 700);
      const nd = await ev('editor', async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('.modal-buttons .vs-button:not(.secondary)').click();
        await sleep(1000);
        document.querySelector('.em-panel button[data-em="Open Schematic"]').click();
        await sleep(800);
        const se = Shell.active.ed, n = se.checkSchematic().length;
        Shell.togglePanel(false);
        await sleep(300);
        se.fit();
        return { view: Shell.active.doc.view, problems: n, pins: Shell.ws.symbol(Shell.active.doc.lib, Shell.active.doc.cell).pins.map((q) => q.name) };
      });
      check('3-port model: em_model schematic, no problems, symbol la lb ct sub', nd && nd.view === 'em_model' && nd.problems === 0 && JSON.stringify(nd.pins) === '["la","lb","ct","sub"]', nd);
      await shot('editor', '89_em_model_schematic_ct', 700);
    }
  } catch (err) {
    R.pass = false;
    R.errors.push('exception: ' + (err && err.stack ? err.stack : err));
  }
  if (R.errors.length) R.pass = false;
  return R;
})();
