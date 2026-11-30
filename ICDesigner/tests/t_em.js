// ICD_TEST_JS (Library Manager): EM simulation through Flow.em (openEMS, the PDK's gds2openEMS workflow) on the PDK's
// own inductor example: a cell whose layout is the imported workflow/L_2n0_simplified.gds (it still holds the example's
// port polygon on layer 201, which the runner must remove), one in-plane port on TopMetal1, the settings of
// run_inductor_diffport.py with the legacy stackup SG13G2.xml.
//   tests/run.sh tests/t_em.js <out> libmgr                       mesh, faults, quick run, cancel (about 2 minutes)
//   ICD_TEST_TIMEOUT=3600 tests/run.sh tests/t_em.js <out> libmgr --test-arg full=1 --test-arg timeout=3000
//                                                                  mesh, then the full reference run (about 20 minutes)
// Run one at a time (one Electron, one solver). The result ([test] {...}) has pass:false if a check failed.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut || '/tmp/t_em';
  const full = A.full === '1', quick = !full && A.quick !== '0';
  const R = { pass: true, failed: [], checks: [], values: {}, errors: [] };
  const check = (name, pass, detail) => { R.checks.push(pass ? name : { name, detail }); if (!pass) { R.pass = false; R.failed.push(name); } };
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const origErr = console.error;
  console.error = (...a) => { R.errors.push(a.map(String).join(' ')); origErr(...a); };
  try {
    for (const s of ['../shared/layoutdb.js', '../shared/flow.js', '../shared/touchstone.js', '../shared/em.js']) await load(s);
    const say = (...a) => console.log('[test]', ...a);
    const dir = OUT + '/ws';
    Host.fs.rm(dir);
    const ws = Workspace.create(dir);
    ws.createLib('em_ihp', 'ihp-sg13g2', dir + '/em_ihp');
    ws.createLib('em_sky', 'sky130A', dir + '/em_sky');
    const T = Tech.get('ihp-sg13g2');
    const pdkGds = Host.path.join(T.em.workflow(), 'L_2n0_simplified.gds');
    check('PDK example GDS present', Host.fs.exists(pdkGds), pdkGds);
    const e1 = Importers.gdsView(ws, 'em_ihp', 'L2n0', 'layout', pdkGds, 'L_2n0_simplify');
    check('imported the PDK GDS as a layout view', !e1, e1);
    ws.createView('em_sky', 'empty', 'layout', 'layout', { dbu: 0.001, shapes: [], instances: [], pins: [] });
    const FIX = Host.path.join(Host.launch.appRoot, 'tests', 'fixtures', 'em');
    const meshRef = Host.fs.readJSON(Host.path.join(FIX, 'L_2n0_mesh.json'));

    // ------------------------------------------------------------ stackups and the PDK hook
    const stk = Flow.emStackups('ihp-sg13g2').map((s) => s.name);
    R.values.stackups = stk;
    check('stackups: latest first (sorted), then legacy (sorted)', stk[0] === 'SG13CMOS5L_FDTD_300um.xml' && stk[1] === 'SG13G2_FDTD_300um.xml' && stk.indexOf('SG13G2.xml') > stk.indexOf('SG13G2_FDTD_300um_passicut.xml')
      && JSON.stringify(stk.slice(3)) === JSON.stringify(stk.slice(3).sort()), stk);
    check('sky130A: no EM stackups', Flow.emStackups('sky130A').length === 0);
    const legacy = Flow.emStackup('ihp-sg13g2', 'SG13G2.xml');
    check('emStackup: legacy SG13G2.xml parsed (TopMetal1 126, SUBGND 210)', legacy && legacy.byName.TopMetal1.gds === 126 && legacy.byName.SUBGND.gds === 210, legacy && legacy.path);

    const setupRef = { ...EM.defaults(), stackup: 'SG13G2.xml', fstart: '0', fstop: '30G', points: '401', cell: '1', cpw: '20', margin: '200', energy: '-50', boundary: 'pec', merge: '1', threads: '0' };
    const P1 = { id: 'p1', n: 1, name: 'P1', type: 'inplane', b: [-22200, 0, 22200, 10000], layer: 'TopMetal1', dir: 'x', z0: '50' };
    const lines = [];
    const em = (opts) => Flow.em(ws, opts.lib || 'em_ihp', opts.cell || 'L2n0', 'layout', { onLine: (l) => lines.push(l), ...opts });
    const emDir = Flow.emDir(ws, 'em_ihp', 'L2n0', 'layout');

    const rs = await em({ lib: 'em_sky', cell: 'empty', setup: setupRef, ports: [P1], mode: 'mesh' });
    check('sky130A cell: "no EM stackup for this PDK"', !rs.ok && /no EM stackup for this PDK/.test(rs.error), rs.error);

    // ------------------------------------------------------------ 1. mesh against the PDK workflow's own mesh
    Host.fs.mkdir(emDir);
    Host.fs.writeText(Host.path.join(emDir, 'keep.txt'), 'an earlier result');
    let t0 = Date.now();
    const rm = await em({ setup: setupRef, ports: [P1], mode: 'mesh' });
    R.values.mesh_seconds = (Date.now() - t0) / 1000;
    check('mesh: ok', rm.ok, rm.error || rm.log);
    const M = rm.mesh || {};
    R.values.mesh = { cells: M.cells, ncells: M.ncells, timestep: M.timestep, excitation_timesteps: M.excitation_timesteps, min_cell: M.min_cell, warnings: rm.warnings };
    const cmp = (ref) => ['x', 'y', 'z'].map((a) => (M[a] && ref[a] && M[a].length === ref[a].length ? Math.max(...M[a].map((v, i) => Math.abs(v - ref[a][i]))) : null));
    const dNm = cmp(meshRef.nm_gds);
    R.values.mesh_vs_workflow_1nm = { cells: meshRef.nm_gds.cells, maxdiff_um: dNm };
    check('mesh: cells equal the PDK workflow on the same geometry at 1 nm ([265, 230, 31])', JSON.stringify(M.cells) === JSON.stringify(meshRef.nm_gds.cells), M.cells);
    check('mesh: x/y/z lines equal the PDK workflow lines within 1e-6 µm', dNm.every((d) => d !== null && d <= 1e-6), dNm);
    // the reference run's CSX (PDK GDS as shipped, 5 nm database unit): z agrees; x (same count) and y differ in the
    // port region, because the workflow's mesher compares coordinates for exact float equality (see the fixture's note)
    const dRef = cmp(meshRef.ref_pdk_gds);
    const only = (a, b) => a.filter((v) => !b.some((w) => Math.abs(v - w) < 1e-6));
    const diff = {};
    for (const a of ['x', 'y']) diff[a] = { only_in_reference: only(meshRef.ref_pdk_gds[a], M[a] || []), only_here: only(M[a] || [], meshRef.ref_pdk_gds[a]) };
    R.values.mesh_vs_reference_csx = { ref_cells: meshRef.ref_pdk_gds.cells, cells: M.cells, maxdiff_um: dRef, ...diff };
    check('mesh: z lines equal the reference CSX within 1e-6 µm', dRef[2] !== null && dRef[2] <= 1e-6, dRef);
    check('mesh: the port polygon of the PDK GDS on layer 201 was removed (warning)', (rm.warnings || []).some((w) => /201\/0 \(1\)/.test(w)), rm.warnings);
    check('mesh: FDTD timestep 1.70778e-15 s, pulse 111833 timesteps (operator setup, as in the reference run)', M.timestep === 1.70778e-15 && M.excitation_timesteps === 111833, [M.timestep, M.excitation_timesteps]);
    check('mesh: model.gds written, earlier results kept', Host.fs.exists(Host.path.join(emDir, 'model.gds')) && Host.fs.exists(Host.path.join(emDir, 'keep.txt')));
    const st = await Flow.emStamp(ws, 'em_ihp', 'L2n0', 'layout', setupRef, [P1]);
    check('stamp: mesh.json stamp = Flow.emStamp of the current layout', !!st && M.stamp === st && rm.stamp === st, [M.stamp, st]);
    const st2 = await Flow.emStamp(ws, 'em_ihp', 'L2n0', 'layout', { ...setupRef, cell: '2' }, [P1]);
    check('stamp: a changed setup gives another stamp', st2 && st2 !== st, [st, st2]);

    // ------------------------------------------------------------ 2. faults: a clear message and no solver start
    const fault = async (name, opts, re) => {
      let started = false;
      const r = await em({ setup: setupRef, ports: [P1], mode: 'mesh', ...opts, onStart: () => { started = true; } });
      R.values['fault_' + name] = r.error;
      check(`fault ${name}: fails with a clear message, no process started`, !r.ok && re.test(r.error || '') && !started, [r.error, started]);
    };
    await fault('layer Metal9', { ports: [{ ...P1, layer: 'Metal9' }] }, /port 1 \(P1\): layer Metal9 is not in the stackup SG13G2\.xml/);
    await fault('no ports', { ports: [] }, /no ports/);
    await fault('missing openems-python', { python: '/nonexistent/openems-python' }, /openEMS is not installed: run ICDesigner\/install_dependencies\.sh/);
    await fault('via from = to', { ports: [{ ...P1, type: 'via', from: 'TopMetal1', to: 'TopMetal1', dir: 'z', layer: undefined }] }, /from and to are the same layer \(TopMetal1\)/);
    // the runner's own checks: started, but stops before the solver with a message naming the port and layer
    {
      let started = false, progress = 0;
      const r = await em({ setup: setupRef, ports: [{ ...P1, b: [-22200, 100000, 22200, 110000] }], mode: 'run', onStart: () => { started = true; }, onProgress: () => { progress++; } });
      R.values.fault_port_off_metal = r.error;
      check('fault port off metal: the runner names the port, the layer and the end', started && !r.ok && /port 1 \(P1\) does not touch metal: no TopMetal1 \(GDS 126\/0\) at its left end/.test(r.error || '') && progress === 0, [r.error, progress]);
    }

    // ------------------------------------------------------------ 3. quick run and cancel
    if (quick) {
      const setupQ = { ...setupRef, cell: '2', energy: '-20' };
      const ev = [];
      Host.fs.mkdir(emDir);
      Host.fs.writeText(Host.path.join(emDir, 'keep.txt'), 'an earlier result');
      t0 = Date.now();
      const rq = await em({ setup: setupQ, ports: [P1], mode: 'run', onProgress: (e) => ev.push(e) });
      const secs = (Date.now() - t0) / 1000;
      check('quick run: ok', rq.ok, rq.error || rq.log);
      const text = rq.snp ? Host.fs.readText(rq.snp) : '';
      let net = null;
      try { net = Touchstone.parse(text, { name: rq.snp }); } catch (err) { R.errors.push('parse: ' + err.message); }
      check('quick run: .s1p written and parsed (401 points, 0..30 GHz)', net && net.nports === 1 && net.freq.length === 401 && net.freq[400] === 30e9, rq.snp);
      const sq = net ? EM.summary(net, { freq: 1e9 }) : {};
      const progress = ev.filter((e) => e.event === 'progress');
      R.values.quick = { seconds: secs, cells: rq.cells, ncells: rq.ncells, timesteps: rq.timesteps, l_1GHz_nH: sq.l * 1e9, at: sq.freq, q_1GHz: sq.q, peakQ: sq.peakQ, peakQFreq: sq.peakQFreq, srf: sq.srf,
        events: ev.filter((e) => e.event !== 'progress'), progress_lines: progress.length, last_progress: progress[progress.length - 1] };
      check('quick run: L(1 GHz) between 1.4 and 1.9 nH', sq.l > 1.4e-9 && sq.l < 1.9e-9, sq.l);
      check('quick run: excitation event 1 of 1 and parsed solver progress', ev.some((e) => e.event === 'excitation' && e.k === 1 && e.of === 1) && progress.length > 0 && progress.every((p) => p.timestep > 0), ev.slice(0, 3));
      const res = Host.fs.readJSON(Host.path.join(emDir, 'result.json')) || {};
      check('quick run: result.json (timesteps per excitation, stamp, cells)', res.ok && res.timesteps.length === 1 && res.timesteps[0] > 0 && res.stamp === rq.stamp && res.nports === 1 && res.z0 === 50, res);
      check('quick run: earlier results removed first', !Host.fs.exists(Host.path.join(emDir, 'keep.txt')));

      // cancel after the first progress line
      let pid = null, killedAt = null;
      t0 = Date.now();
      const rc = await em({ setup: setupQ, ports: [P1], mode: 'run', onStart: (id) => { pid = id; },
        onProgress: (e) => { if (e.event === 'progress' && !killedAt) { killedAt = Date.now(); Host.proc.kill(pid); } } });
      R.values.cancel = { error: rc.error, cancelled: rc.cancelled, ms_after_kill: killedAt ? Date.now() - killedAt : null };
      check('cancel: resolves not ok, cancelled', !rc.ok && rc.cancelled === true && !!killedAt, rc.error);
      await new Promise((r) => setTimeout(r, 3000));
      // the solver runs inside the runner's Python; a process named openEMS would be a standalone solver
      const pg = (await Host.proc.run({ cmd: 'pgrep', args: ['-af', 'icd_openems[.]py'] })).stdout + (await Host.proc.run({ cmd: 'pgrep', args: ['-a', 'openEMS'] })).stdout;
      R.values.cancel.pgrep = pg.trim();
      check('cancel: no runner or solver process left (pgrep)', pg.trim() === '', pg);
    }

    // ------------------------------------------------------------ 4. the full reference run
    if (full) {
      t0 = Date.now();
      let last = null;
      const rf = await em({ setup: setupRef, ports: [P1], mode: 'run', onProgress: (e) => { if (e.event === 'progress') { last = e; if (e.timestep % 20000 < 2500) say('progress', JSON.stringify(e)); } } });
      const secs = (Date.now() - t0) / 1000;
      check('full run: ok', rf.ok, rf.error || rf.log);
      const net = Touchstone.parse(Host.fs.readText(rf.snp) || '', { name: rf.snp || 'x.s1p' });
      // L_2n0_diffport_nm.s1p: the PDK example unchanged (headless) on the same geometry at 1 nm database unit, the
      // model ICDesigner builds (mesh 265 x 230 x 31). L_2n0_diffport_ref.s1p: the example on the PDK GDS as shipped
      // (5 nm unit, mesh 265 x 232 x 31): its difference is reported, it cannot be matched (see L_2n0_mesh.json)
      const dS = (file) => {
        const ref = Touchstone.parse(Host.fs.readText(Host.path.join(FIX, file)), { name: file });
        let dmax = 0, fmax = 0;
        for (let k = 0; k < ref.freq.length; k++) {
          const d = Math.hypot(net.s[0][0].re[k] - ref.s[0][0].re[k], net.s[0][0].im[k] - ref.s[0][0].im[k]);
          if (d > dmax) { dmax = d; fmax = ref.freq[k]; }
        }
        return { max: dmax, at_Hz: fmax, sameFreq: net.freq.length === ref.freq.length && net.freq.every((f, k) => f === ref.freq[k]) };
      };
      const dNmRun = dS('L_2n0_diffport_nm.s1p'), dRefRun = dS('L_2n0_diffport_ref.s1p');
      const s75 = EM.summary(net, { freq: 75e6 }), s10 = EM.summary(net, { freq: 10.05e9 });
      R.values.full = { seconds: secs, cells: rf.cells, ncells: rf.ncells, timesteps: rf.timesteps, last_progress: last, dS11_vs_pdk_example_1nm: dNmRun, dS11_vs_reference_5nm: dRefRun,
        l_75MHz_nH: s75.l * 1e9, l_10p05GHz_nH: s10.l * 1e9, q_10p05GHz: s10.q, peakQ: s10.peakQ, peakQFreq: s10.peakQFreq, srf: s10.srf };
      check('full run: same frequencies as the references', dNmRun.sameFreq && dRefRun.sameFreq);
      check('full run: |S11 − S11(PDK example, same geometry)| ≤ 1e-5 at every frequency', dNmRun.max <= 1e-5, dNmRun);
    }
  } catch (err) {
    R.pass = false;
    R.errors.push('exception: ' + (err && err.stack ? err.stack : err));
  }
  if (R.errors.length) R.pass = false;
  return R;
})();
