// ICD_TEST_JS (Library Manager): the layout editor's EM user interface on the PDK inductor (the imported
// workflow/L_2n0_simplified.gds, as in t_em.js): ports from pins, undo/redo, setup dialog and its validation, mesh
// preview, a quick run with progress, result figures and the waveform viewer, staleness, persistence, stop, closing the
// tab during a run, the SKY130 and read-only guards, and the GDS export with and without data.em.
//   ICD_TEST_MSGBOX=0 tests/run.sh tests/t_emui.js <out> libmgr          (about 3 minutes; one Electron, one solver)
// ICD_TEST_MSGBOX=0 answers the "Stop and Close" question of the tab-close check. The result ([test] {...}) has
// pass:false if a check failed or a page logged an error; screenshots in <out>.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut || '/tmp/t_emui';
  const R = { pass: true, failed: [], checks: 0, values: {}, shots: [], errors: [] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const check = (name, pass, detail) => { R.checks++; if (!pass) { R.pass = false; R.failed.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`); } };
  // run fn(...args) in the editor window with the helpers T; it returns { fails, n, ...values }
  const ed = async (fn, ...args) => {
    const r = await Host.dev.eval('editor', `(async () => { const T = window.__T; return await (${fn})(...${JSON.stringify(args)}); })()`);
    if (r.error) { R.pass = false; R.failed.push('eval: ' + r.error); return {}; }
    const v = r.value || {};
    for (const f of v.fails || []) { R.pass = false; R.failed.push(f); }
    R.checks += v.n || 0;
    return v;
  };
  const shot = async (name, wait = 500) => { await sleep(wait); await Host.dev.snapshot('editor', `${OUT}/${name}.png`); R.shots.push(`${OUT}/${name}.png`); };
  const pgrep = async () => (await Host.proc.run({ cmd: 'pgrep', args: ['-af', 'icd_openems[.]py|openEMS'] })).stdout.trim();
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
      status: () => T.txt(document.querySelector('.em-status')),
      toast: () => T.txt(document.getElementById('toast')),
      btn: (label) => document.querySelector(`.em-actions button[data-em="${label}"]`),
      // the open form dialog: fill fields by label, press the primary button; returns the error text (or '')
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
        await T.sleep(150);
        const still = document.querySelector('.modal');
        return { open: !!still, error: still ? T.txt(still.querySelector('.form-error')) : '' };
      },
      cancel() { const b = document.querySelector('.modal-buttons .vs-button.secondary'); if (b) b.click(); },
      // watch the status line while fn runs: every distinct text, and the window's event-loop lag
      async watch(fn) {
        const seen = [], bar = [], clipped = [];
        let lag = 0, last = performance.now();
        const iv = setInterval(() => {
          const now = performance.now(); lag = Math.max(lag, now - last - 100); last = now;
          const s = T.status(); if (s && seen[seen.length - 1] !== s) seen.push(s);
          const el = document.querySelector('.em-status');
          if (el && el.scrollWidth > el.clientWidth + 1 && clipped[clipped.length - 1] !== s) clipped.push(s);
          const m = Shell.statusVals.msg; if (m && bar[bar.length - 1] !== m) bar.push(m);
        }, 100);
        let r;
        try { r = await fn(); } finally { clearInterval(iv); }
        return { r, seen, bar, clipped, lag: Math.round(lag) };
      },
    };
    window.__T = T;
    return { n: 0 };
  };

  try {
    for (const s of ['../shared/layoutdb.js', '../shared/flow.js', '../shared/touchstone.js', '../shared/em.js']) await load(s);
    // ------------------------------------------------------------ workspace (as t_em.js)
    const dir = OUT + '/ws';
    Host.fs.rm(dir);
    const ws = Workspace.create(dir);
    ws.createLib('em_ihp', 'ihp-sg13g2', dir + '/em_ihp');
    ws.createLib('em_sky', 'sky130A', dir + '/em_sky');
    const pdkGds = Host.path.join(Tech.get('ihp-sg13g2').em.workflow(), 'L_2n0_simplified.gds');
    const e1 = Importers.gdsView(ws, 'em_ihp', 'L2n0', 'layout', pdkGds, 'L_2n0_simplify');
    check('imported the PDK inductor GDS', !e1, e1);
    ws.createView('em_sky', 'empty', 'layout', 'layout', { dbu: 0.001, shapes: [], instances: [], pins: [] });
    LM.openWorkspace(dir);
    await Host.openWindow('editor', { open: { lib: 'em_ihp', cell: 'L2n0', view: 'layout' }, workspace: dir });
    await sleep(2000);
    await Host.dev.eval('editor', `(${helpers})()`);

    // ------------------------------------------------------------ A1. pins, port between two pins, undo/redo
    const a1 = await ed(async () => {
      const ed = T.ed();
      ed.fit();
      T.ok(ed.T.em && !ed.data.em, 'IHP layout: EM available, no data.em before first use');
      ed.emOpen();
      await T.sleep(100);
      T.eq(Shell.panel.tab, 'em', 'F9 / EM button: the EM panel is shown');
      T.eq(T.status(), 'not run', 'status: not run');
      T.ok(!ed.data.em && !ed.dirty, 'opening the panel does not create data.em or dirty the view');
      T.ok(T.txt(T.$('.em-ports tbody')).startsWith('No ports'), 'empty ports table explains Add Port');
      // the pin tool's own push: two pins on TopMetal1 over the terminals
      ed.change(() => ed.data.pins.push({ id: uid('p'), name: 'ina', metal: 'TopMetal1', b: [-34200, 0, -22200, 10000], dir: 'inout' },
        { id: uid('p'), name: 'inb', metal: 'TopMetal1', b: [22200, 0, 34200, 10000], dir: 'inout' }, { id: uid('p'), name: 'm2', metal: 'Metal2', b: [-5000, -60000, -4000, -59000], dir: 'inout' }));
      // the dialog: an error from EM.portBetweenPins is shown as is and keeps the dialog open
      ed.emBetweenDialog();
      let f = await T.form({ 'From pin': 'ina', 'To pin': 'm2' });
      const want = EM.portBetweenPins(ed.emPin('ina'), ed.emPin('m2')).error;
      T.ok(f.open && f.error === want, 'Between Two Pins: EM error text shown as is, dialog stays open', [f.error, want]);
      f = await T.form({ 'From pin': 'inb', 'To pin': 'inb' });
      T.ok(f.open && /two different pins/.test(f.error), 'Between Two Pins: the same pin twice is refused', f.error);
      f = await T.form({ 'From pin': 'ina', 'To pin': 'inb' });
      T.ok(!f.open, 'Between Two Pins: ina → inb accepted');
      const P = ed.data.em && ed.data.em.ports;
      T.ok(P && P.length === 1, 'one port added', P);
      const p = P[0];
      T.eq([p.n, p.type, p.layer, p.dir, p.b, p.z0, p.name], [1, 'inplane', 'TopMetal1', 'x', [-22200, 0, 22200, 10000], '50', 'ina-inb'], 'port: n 1, in-plane TopMetal1, dir x, box between the pins');
      T.eq(ed.emPortBetween('inb', 'ina', { add: false }).port.dir, '-x', 'reversed pin order: dir -x (same box)');
      T.eq(ed.emPortBetween('inb', 'ina', { add: false }).port.b, [-22200, 0, 22200, 10000], 'reversed pin order: same box');
      T.eq(EM.validate(ed.emData().setup, P, ed.emStackup(ed.emData().setup.stackup)), [], 'the port validates against the default stackup');
      const row = T.$$('.em-ports tbody tr');
      T.eq(row.length, 1, 'ports table: one row');
      T.eq(T.$$('td', row[0]).slice(0, 7).map(T.txt), ['1', 'ina-inb', 'in-plane', 'TopMetal1', 'x', '50', '(-22.2, 0) – (22.2, 10)'], 'ports table: number, name, type, layer, dir, Z0, box in µm');
      T.ok(row[0].classList.contains('sel') && ed.emS.selPort === p.id, 'the new port is selected');
      ed.undo();
      await T.sleep(50);
      T.ok(!ed.data.em, 'undo removes the port (and the EM definition it created)');
      T.ok(T.txt(T.$('.em-ports tbody')).startsWith('No ports'), 'undo: the table is empty again');
      ed.redo();
      await T.sleep(50);
      T.eq(ed.data.em && ed.data.em.ports.map((x) => [x.n, x.b, x.dir]), [[1, [-22200, 0, 22200, 10000], 'x']], 'redo restores the port');
      T.eq(T.$$('.em-ports tbody tr').length, 1, 'redo: the table has the row again');
      // clicking the row zooms to the port and highlights it
      ed.emS.selPort = null; ed.fit();
      const s0 = ed.vp.scale;
      T.$('.em-ports tbody tr').click();
      await T.sleep(50);
      T.ok(ed.emS.selPort === ed.data.em.ports[0].id && ed.vp.scale > s0 && T.$('.em-ports tbody tr').classList.contains('sel'), 'row click: selected, zoomed in', [s0, ed.vp.scale]);
      // at pin to a lower layer: SUBGND default, Metal1 among the choices; then removed again
      const lw = EMView.lowerLayers(ed.emStackup(ed.emData().setup.stackup), 'TopMetal1', ed.emMetals());
      T.ok(lw.def === 'SUBGND' && lw.list.includes('Metal1'), 'At Pin to Layer: SUBGND default, Metal1 offered', lw);
      ed.emAtPinDialog();
      f = await T.form({ Pin: 'inb', 'Reference layer': 'SUBGND' });
      const v = ed.data.em.ports[1];
      T.eq(v && [v.n, v.type, v.from, v.to, v.dir, v.b], [2, 'via', 'SUBGND', 'TopMetal1', 'z', [22200, 0, 34200, 10000]], 'At Pin to Layer: via port 2 from SUBGND to TopMetal1 under the pin');
      const job = EM.job(ed.emData().setup, ed.data.em.ports, ed.emStackup(ed.emData().setup.stackup));
      T.ok(job.extra.length === 1 && job.extra[0].layer === 'SUBGND', 'a via port on SUBGND: EM.job adds the SUBGND patch (drawn dashed)');
      ed.emMovePort(v.id, -1);
      T.eq(ed.data.em.ports.map((x) => [x.n, x.type]), [[1, 'via'], [2, 'inplane']], 'move up: renumbered 1..N in list order');
      ed.emDeletePort(v.id);
      T.eq(ed.data.em.ports.map((x) => [x.n, x.type]), [[1, 'inplane']], 'delete: renumbered');
      // m2 pin out again (one undo step back to the state with the port only)
      ed.change(() => { ed.data.pins = ed.data.pins.filter((x) => x.name !== 'm2'); });
      T.eq(ed.data.pins.map((x) => x.name), ['ina', 'inb'], 'helper pin removed');
      return T.take();
    });
    void a1;
    await shot('emui_a1_port');

    // ------------------------------------------------------------ A7 (part). setup dialog validation; invalid setup refused
    await ed(async () => {
      const ed = T.ed();
      ed.emSetupDialog();
      let f = await T.form({ 'Start frequency (Hz)': '10G', 'Stop frequency (Hz)': '1G' });
      T.ok(f.open && /fstop \(1G\) must be above fstart \(10G\)/.test(f.error), 'setup dialog: stop below start is refused with the validation text', f.error);
      f = await T.form({ 'Start frequency (Hz)': '0', 'Stop frequency (Hz)': '30G', 'Cell in metal (µm)': '2u' });
      T.ok(f.open && /cell size \(µm\): '2u' is not a number/.test(f.error), 'setup dialog: "2u" for a length in µm is refused', f.error);
      T.cancel();
      await T.sleep(100);
      // an invalid setup stored directly: Run refuses with the text, nothing starts
      ed.emSetSetup({ fstart: '40G' });
      const n0 = Host.proc.running();
      let started = false;
      const of = Flow.em;
      Flow.em = (...a) => { started = true; return of.apply(Flow, a); };
      const ok = await ed.emRun();
      Flow.em = of;
      T.ok(ok === false && !started && Host.proc.running() === n0 && !ed.emS.busy, 'invalid setup: Run refused, no process started');
      T.ok(/fstop \(30G\) must be above fstart \(40G\)/.test(T.toast() || ''), 'invalid setup: the toast names the problem', T.toast());
      T.ok(T.$$('.em-err').some((r) => /must be above fstart/.test(r.textContent) && r.querySelector('.codicon-error')), 'invalid setup: the panel lists the error (red)');
      ed.undo();
      T.eq(ed.emData().setup.fstart, '0', 'undo restores the setup');
      return T.take();
    });

    // ------------------------------------------------------------ A2. reference setup through the dialog, mesh preview
    const a2 = await ed(async () => {
      const ed = T.ed();
      ed.emSetupDialog();
      const f = await T.form({ Stackup: 'SG13G2.xml', 'Start frequency (Hz)': '0', 'Stop frequency (Hz)': '30G', 'Frequency points': '401', 'Cell in metal (µm)': '1', 'Cells per wavelength': '20',
        'Margin (µm)': '200', 'End criterion (dB)': '-50', Boundary: 'pec', 'Via merge (µm)': '1' });
      T.ok(!f.open, 'setup dialog: the reference setup is accepted', f.error);
      const s = ed.emData().setup;
      T.eq([s.stackup, s.fstart, s.fstop, s.points, s.cell, s.cpw, s.margin, s.energy, s.boundary, s.merge], ['SG13G2.xml', '0', '30G', '401', '1', '20', '200', '-50', 'pec', '1'], 'setup stored in data.em');
      T.ok(T.$$('.em-err').length === 0, 'no validation errors listed');
      const w = await T.watch(() => ed.emMesh());
      T.ok(w.r === true, 'Mesh: ok');
      T.ok(w.seen.includes('meshing…'), 'status passed through meshing…', w.seen);
      const m = ed.emS.mesh;
      T.ok(/^mesh: 265 × 2\d\d × 31 = /.test(T.status()), 'status: mesh nx × ny × nz = N cells', T.status());
      T.ok(ed.emS.showMesh && T.$('.em-meshrow input[type=checkbox]').checked, 'mesh overlay on, "show mesh" checked');
      T.ok(/z: 31 lines, spacing/.test(T.txt(T.$('.em-mesh'))), 'mesh row: z line count and spacing', T.txt(T.$('.em-mesh')));
      T.ok(!ed.dirty, 'the view was saved before the mesh');
      ed.fit();
      return T.take({ cells: m && m.cells, ncells: m && m.ncells, status: T.status(), meshrow: T.txt(T.$('.em-mesh')) });
    });
    R.values.mesh = { cells: a2.cells, ncells: a2.ncells, status: a2.status, meshrow: a2.meshrow };
    check('mesh cells = [265, 230, 31] (t_em.js: the PDK workflow on the same geometry at 1 nm)', JSON.stringify(a2.cells) === '[265,230,31]', a2.cells);
    R.values.mesh_brief_expected_265x232x31 = JSON.stringify(a2.cells) === '[265,232,31]';
    await shot('emui_a2_mesh');

    // ------------------------------------------------------------ A3. quick run, progress, result, plot
    const a3 = await ed(async () => {
      const ed = T.ed();
      ed.emSetSetup({ cell: '2', energy: '-20' });       // t_em.js quick run
      const w = await T.watch(() => ed.emRun());
      T.ok(w.r === true, 'Run: ok', T.status());
      T.ok(w.seen.includes('meshing…'), 'Run with a changed setup: the mesh was computed first', w.seen);
      const running = w.seen.filter((s) => /^running: excitation 1 of 1 · timestep \d+ · energy −?\d+\.\d dB \/ −20\.0 dB · /.test(s));
      T.ok(running.length > 0, 'status passed through running with timestep and energy against the limit', w.seen.slice(0, 8));
      T.ok(w.bar.some((s) => /^EM running: excitation 1 of 1/.test(s)), 'status bar showed the progress', w.bar.slice(0, 4));
      T.ok(w.clipped.length === 0, 'the status line was never clipped at 1400 x 860', w.clipped);
      T.ok(/^done in \d+/.test(T.status()), 'status: done in t', T.status());
      const fig = (k) => { const el = T.$(`.em-result [data-fig="${k}"]`); return el ? el.textContent : null; };
      const L = parseFloat(fig('L'));
      T.ok(/nH$/.test(fig('L') || '') && L > 1.4 && L < 1.9, 'result block: L at 1 GHz between 1.4 and 1.9 nH', fig('L'));
      const kv = T.$$('.em-result .em-kv > div').map(T.txt).join(' ');
      T.ok(/File L2n0\.s1p/.test(kv) && /Ports 1/.test(kv) && /0 GHz – 30 GHz, 401 points/.test(kv) && /Timesteps \d+/.test(kv) && /Run time/.test(kv), 'result block: file, ports, range, points, timesteps, run time', kv);
      const sum = EM.summary(ed.emS.net, { freq: 1e9 });
      T.ok(Math.abs(L - +(sum.l * 1e9).toPrecision(4)) < 1e-9, 'result block L = EM.summary at 1 GHz', [L, sum.l]);
      // another frequency
      const fi = T.$('.em-freq');
      fi.value = '5G'; fi.dispatchEvent(new Event('change'));
      const s5 = EM.summary(ed.emS.net, { freq: 5e9 });
      T.ok(Math.abs(parseFloat(fig('L')) - +(s5.l * 1e9).toPrecision(4)) < 1e-9, 'figures follow the frequency field (5G)', [fig('L'), s5.l]);
      fi.value = '1G'; fi.dispatchEvent(new Event('change'));
      T.ok(!T.btn('Plot').disabled && !T.btn('Folder').disabled && T.btn('Stop').disabled, 'Plot and Folder enabled, Stop disabled after the run');
      T.btn('Plot').click();
      const lay = { panelW: T.$('.em-panel').clientWidth, tableW: T.$('.em-ports').scrollWidth, wrapW: T.$('.em-ports-wrap').clientWidth, resultTop: T.$('.em-result').offsetTop, wrapTop: T.$('.em-ports-wrap').offsetTop };
      T.ok(lay.resultTop === lay.wrapTop, 'at 1400 x 860 the result block sits beside the ports table', lay);
      T.ok(lay.tableW <= lay.wrapW + 1, 'the ports table fits its column (no horizontal scrolling)', lay);
      return T.take({ lay, L: fig('L'), Q: fig('Q'), R: fig('R'), peak: fig('Peak Q'), srf: fig('Self-resonance'), seen: w.seen.slice(0, 3).concat(w.seen.slice(-2)), lag_ms: w.lag, result: ed.emS.result });
    });
    R.values.layout = a3.lay;
    R.values.quick = { L: a3.L, Q: a3.Q, R: a3.R, peak: a3.peak, srf: a3.srf, status_samples: a3.seen, max_event_loop_lag_ms: a3.lag_ms,
      result: a3.result && { cells: a3.result.cells, ncells: a3.result.ncells, timesteps: a3.result.timesteps, seconds: a3.result.seconds } };
    await shot('emui_a3_result');
    await sleep(2500);
    const wv = await Host.dev.eval('wave', '({ kinds: Wave.datasets.map((d) => Object.keys(d.plots)), labels: Wave.datasets.map((d) => d.label), traces: [...Wave.traces.values()].map((t) => t.expr) })');
    R.values.wave = wv.value || wv.error;
    check('Plot: the waveform viewer has the Touchstone dataset of kind sp', wv.value && JSON.stringify(wv.value.kinds) === '[["sp"]]' && wv.value.labels[0] === 'L2n0.s1p', wv.value || wv.error);
    await Host.dev.snapshot('wave', `${OUT}/emui_a3_wave.png`); R.shots.push(`${OUT}/emui_a3_wave.png`);

    // ------------------------------------------------------------ A5. staleness: port moved one grid step; undo
    await ed(async () => {
      const ed = T.ed();
      ed.emOpen();
      await ed.emUpdateStamp();
      T.ok(!/STALE/.test(T.status()), 'fresh result: not stale', T.status());
      const p = ed.data.em.ports[0];
      ed.emPortDialog(p);
      const f = await T.form({ 'x1 (µm)': String((p.b[0] + ed.grid) / 1000), 'x2 (µm)': String((p.b[2] + ed.grid) / 1000) });
      T.ok(!f.open, 'edit dialog: the moved box is accepted', f.error);
      T.eq(ed.data.em.ports[0].b, [p.b[0] + 5, p.b[1], p.b[2] + 5, p.b[3]], 'port moved by one grid step (5 nm)');
      await T.sleep(1500);          // the debounced stamp
      T.ok(/^STALE · done in/.test(T.status()), 'after the move: STALE', T.status());
      T.ok(T.$('.em-status').classList.contains('stale'), 'STALE is marked');
      ed.undo();
      await T.sleep(1500);
      T.ok(/^done in/.test(T.status()), 'after undo: not stale', T.status());
      // a layout edit (not the ports) is stale too
      ed.change(() => ed.data.shapes.push({ id: uid('s'), t: 'rect', l: [126, 0], b: [100000, 100000, 101000, 101000] }));
      await T.sleep(1500);
      T.ok(/^STALE/.test(T.status()), 'after a layout edit: STALE', T.status());
      ed.undo();
      await T.sleep(1500);
      T.ok(/^done in/.test(T.status()), 'after its undo: not stale', T.status());
      return T.take();
    });

    // ------------------------------------------------------------ A5b. the result block's own STALE tag, after a newer mesh
    await ed(async () => {
      const ed = T.ed();
      const tag = () => T.$('.em-result .em-stale-tag');
      T.ok(tag() && tag().classList.contains('hidden'), 'current result: no STALE tag in the result block');
      ed.emSetSetup({ cell: '1.5' });          // the turns' 3.0 µm corner gap (45°) resolves with any cell of at most 2.12 µm: meshed (2.5 is refused, A5c)
      const ok = await ed.emMesh();
      await ed.emUpdateStamp();
      T.ok(ok && /^mesh: \d+ × \d+ × \d+ = /.test(T.status()), 'changed cell size, Mesh: the status shows the new mesh (not stale)', T.status());
      T.ok(tag() && !tag().classList.contains('hidden') && /layout, the ports or the setup changed/.test(tag().title), 'the result block is marked STALE (with a tooltip) while the status shows the new mesh');
      ed.undo();
      await T.sleep(1500);
      T.eq(ed.emData().setup.cell, '2', 'cell size restored');
      T.ok(tag() && tag().classList.contains('hidden'), 'cell size restored: the STALE tag is gone');
      T.ok(/^STALE · mesh:/.test(T.status()), 'the newer mesh (cell 1.5) is now the stale one', T.status());
      return T.take();
    });

    // ------------------------------------------------------------ A5c. the gap check: the 3.0 µm gap lies across a 45° corner, so it
    // resolves with any cell of at most 3.0/√2 = 2.12 µm: a cell of 2.5 µm (below the geometric gap) is refused
    const a5c = await ed(async () => {
      const ed = T.ed();
      ed.emSetSetup({ cell: '2.5' });
      const ok = await ed.emMesh();
      await ed.emUpdateStamp();
      const g = ed.emS.gap;
      T.ok(ok === false && /^failed: The gap between two TopMetal2 conductors at \(-?\d/.test(T.status()), 'cell 2.5 µm: the mesh is refused, the status names the gap', T.status());
      T.ok(g && g.level === 'error' && Math.abs(g.gap - 2.998) < 0.001 && Math.abs(g.geff - 2.12) < 0.001 && g.angle === 45 && g.layer === 'TopMetal2', 'the gap: 2.998 µm across 45° (cell at most 2.12 µm) on TopMetal2, level error', g);
      const row = T.$('.em-gap');
      T.ok(row && row.querySelector('.codicon-error') && /TopMetal2: gap 2\.998 µm across a 45° edge at \(/.test(T.txt(row)) && /at most 2\.12 µm; the cell in metal is 2\.5 µm/.test(T.txt(row)), 'the panel lists the gap (red) with its position', T.txt(row));
      T.ok(ed.emGapShown(), 'the gap is marked on the canvas');
      row.querySelector('button[data-em="Show Gap"]').click();
      await T.sleep(300);
      const c = ed.vp.toScreen(g.at[0] * 1000, g.at[1] * 1000);
      T.ok(Math.abs(c[0] - ed.vp.w / 2) < 3 && Math.abs(c[1] - ed.vp.h / 2) < 3, 'Show: the view is centred on the gap', [c, ed.vp.w, ed.vp.h]);
      return T.take({ status: T.status(), row: T.txt(row), gap: g });
    });
    R.values.gap_refused = a5c;
    await shot('emui_a5c_gap');
    await ed(async () => {
      const ed = T.ed();
      ed.undo();
      await T.sleep(1500);
      T.eq(ed.emData().setup.cell, '2', 'cell size restored (2 µm)');
      T.ok(!ed.emGapShown() && !T.$('.em-gap'), 'cell size restored: the refused gap is no longer shown (its stamp is not the current one)');
      ed.fit();
      return T.take();
    });

    // ------------------------------------------------------------ A6. persistence: save, a fresh editor on the view
    const a6 = await ed(async () => {
      let ed = T.ed();
      const before = { em: JSON.stringify(ed.data.em), L: T.txt(T.$('.em-result [data-fig="L"]')) };
      await ed.save();
      const t = Shell.active;
      await Shell.closeTab(t);
      T.ok(!Shell.tabs.includes(t), 'tab closed');
      Shell.open('em_ihp', 'L2n0', 'layout');
      await T.sleep(600);
      ed = T.ed();
      T.ok(ed !== t.ed, 'a fresh editor instance');
      T.eq(JSON.stringify(ed.data.em), before.em, 'ports and setup are back (data.em saved with the view)');
      ed.emOpen();
      await T.sleep(800);
      T.ok(/^done in/.test(T.status()), 'reopened: status done (not stale)', T.status());
      T.eq(T.txt(T.$('.em-result [data-fig="L"]')), before.L, 'reopened: the result block is back with the same L');
      T.eq(T.$$('.em-ports tbody tr').length, 1, 'reopened: the port row is back');
      ed.fit();
      return T.take({ L: before.L });
    });
    void a6;
    await shot('emui_a6_reopened');

    // ------------------------------------------------------------ A6b. a time limit: the result is marked not converged
    const a6b = await ed(async () => {
      const ed = T.ed();
      ed.emSetSetup({ tlimit: '0.05', energy: '-50' });
      const w = await T.watch(() => ed.emRun());       // ICD_TEST_MSGBOX=0 answers the gap warning (3.0 µm, two cells of 2 µm) with Run
      T.ok(w.r === true, 'Run with a 3 s time limit: ok', T.status());
      T.ok(/^done in .* · NOT CONVERGED$/.test(T.status()) && T.$('.em-status').classList.contains('notconv'), 'status: done · NOT CONVERGED (marked)', T.status());
      const nc = T.$('.em-result .em-notconv');
      T.ok(nc && /Not converged: excitation 1 \(port 1\) stopped by the time limit/.test(T.txt(nc)), 'result block: the not-converged warning', T.txt(nc));
      const kv = T.$$('.em-result .em-kv > div').map(T.txt).join(' ');
      T.ok(/Converged NO: excitation 1 \(port 1\) stopped by the time limit at .* end criterion −50\.0 dB/.test(kv), 'result rows: Converged NO with the reason', kv);
      T.ok(/limit 0\.05 min per excitation/.test(T.txt(T.$('.em-meshrow'))), 'setup line shows the time limit');
      return T.take({ status: T.status(), seen: w.seen.slice(-4) });
    });
    R.values.not_converged = a6b;
    await shot('emui_a6b_notconverged');
    await ed(async () => {
      const ed = T.ed();
      ed.undo();
      await T.sleep(300);
      T.eq([ed.emData().setup.tlimit, ed.emData().setup.energy], ['0', '-20'], 'time limit and end criterion restored');
      return T.take();
    });

    // ------------------------------------------------------------ A4. Stop during a run; a second start refused
    const a4 = await ed(async () => {
      const ed = T.ed();
      const run = T.watch(() => ed.emRun());
      for (let i = 0; i < 300 && !(ed.emS.st.progress && ed.emS.pid != null); i++) await T.sleep(100);
      T.ok(!!ed.emS.st.progress, 'second run: progress arrived');
      T.ok(!T.btn('Stop').disabled && T.btn('Run').disabled && T.btn('Mesh').disabled, 'while running: Stop enabled, Run and Mesh disabled');
      T.ok(T.$('.ed-toolbar .codicon-loading.spin') != null, 'toolbar EM button spins while running');
      const again = await ed.emMesh();
      T.ok(again === false && /is running/.test(T.toast() || ''), 'a second Mesh while running is refused with a message', T.toast());
      T.btn('Stop').click();
      const w = await run;
      T.ok(w.r === false && T.status() === 'cancelled', 'Stop: the panel says cancelled', T.status());
      T.ok(!ed.emS.busy && !T.$('.em-result'), 'after Stop: not busy, no result block (a run replaces the EM folder)');
      return T.take({ status: T.status() });
    });
    R.values.stop = { status: a4.status };
    await sleep(3000);
    let pg = await pgrep();
    check('Stop: no icd_openems or openEMS process left', pg === '', pg);

    // ------------------------------------------------------------ A4b. closing the tab during a run stops the solver
    const a4b = await ed(async () => {
      const ed = T.ed();
      ed.emRun();
      for (let i = 0; i < 300 && !(ed.emS.st.progress && ed.emS.pid != null); i++) await T.sleep(100);
      T.ok(!!ed.emS.st.progress && ed.emS.busy === 'run', 'third run: running');
      const pid = ed.emS.pid;
      await Shell.closeTab(Shell.active);          // ICD_TEST_MSGBOX=0: "Stop and Close"
      T.ok(ed.disposed && Shell.tabs.length === 0, 'tab closed during the run (editor disposed)');
      for (let i = 0; i < 100 && ed.emS.busy; i++) await T.sleep(100);
      T.ok(!ed.emS.busy && LayoutEditor.emActive == null, 'the run ended after the tab closed');
      return T.take({ pid });
    });
    void a4b;
    await sleep(3000);
    pg = await pgrep();
    check('tab closed during a run: no icd_openems or openEMS process left', pg === '', pg);

    // ------------------------------------------------------------ A7. SKY130 and read-only guards
    await Host.openWindow('editor', { open: { lib: 'em_sky', cell: 'empty', view: 'layout' }, workspace: dir });
    await sleep(1200);
    await ed(async () => {
      const ed = T.ed();
      T.ok(!ed.T.em, 'SKY130 layout: no EM in the tech');
      const b = T.$$('.ed-toolbar button').find((x) => x.textContent === 'EM');
      T.ok(b && /No EM stackup for this PDK/.test(b.title), 'toolbar EM button explains', b && b.title);
      b.click();
      await T.sleep(50);
      T.ok(/No EM stackup for this PDK \(sky130A\)/.test(T.toast()), 'EM button: "no EM stackup for this PDK"', T.toast());
      T.ok(Shell.panel.tab !== 'em' || /No EM stackup/.test(T.txt(T.$('.panel-body'))), 'nothing opened for SKY130');
      for (const fn of ['emMesh', 'emRun']) { document.getElementById('toast').textContent = ''; const r = await ed[fn](); T.ok(r === false && /No EM stackup for this PDK/.test(T.toast()), `${fn}: refused with the message`, T.toast()); }
      document.getElementById('toast').textContent = '';
      ed.emAddPortMenu(null);
      T.ok(/No EM stackup for this PDK/.test(T.toast()) && !T.$('.modal'), 'Create › EM Port…: refused with the message');
      T.ok(!ed.data.em && !ed.dirty, 'SKY130 view untouched');
      // read-only cellview (as a PDK library view): no port or setup edits
      ed.readOnly = true; ed.T = Tech.get('ihp-sg13g2');
      for (const fn of ['emSetupDialog', 'emBetweenDialog', 'emAtPinDialog']) {
        document.getElementById('toast').textContent = '';
        ed[fn]();
        await T.sleep(30);
        T.ok(/read-only/.test(T.toast()) && !T.$('.modal'), `read-only: ${fn} refused ("This cellview is read-only")`, T.toast());
      }
      return T.take();
    });

    // ------------------------------------------------------------ B. GDS export with and without data.em
    {
      const d = ws.read('em_ihp', 'L2n0', 'layout');
      check('saved view holds data.em', !!(d && d.em && d.em.ports.length === 1), d && d.em);
      const noEm = JSON.parse(JSON.stringify(d)); delete noEm.em;
      const f1 = OUT + '/with_em.gds', f2 = OUT + '/without_em.gds';
      const r1 = LayoutDB.exportGds(ws, 'em_ihp', 'L2n0', 'layout', f1, { data: d }), r2 = LayoutDB.exportGds(ws, 'em_ihp', 'L2n0', 'layout', f2, { data: noEm });
      const u1 = Host.fs.readBinary(f1), u2 = Host.fs.readBinary(f2);
      // the dates of BGNLIB/BGNSTR are zeroed before comparing byte by byte
      const zero = (u) => { const c = Uint8Array.from(u); let i = 0; while (i + 4 <= c.length) { const len = (c[i] << 8) | c[i + 1], t = c[i + 2]; if (len < 4) break; if (t === 0x01 || t === 0x05) c.fill(0, i + 4, i + len); i += len; } return c; };
      const z1 = zero(u1), z2 = zero(u2);
      const same = z1.length === z2.length && z1.every((v, i) => v === z2[i]);
      R.values.gds = { with_em: u1.length, without_em: u2.length, identical_apart_from_dates: same, digest: [EM.gdsDigest(u1), EM.gdsDigest(u2)] };
      check('GDS export: identical with and without data.em (apart from the dates)', r1.ok && r2.ok && same, R.values.gds);
    }
  } catch (err) {
    R.pass = false;
    R.errors.push('exception: ' + (err && err.stack ? err.stack : err));
  }
  if (R.errors.length) R.pass = false;
  return R;
})();
