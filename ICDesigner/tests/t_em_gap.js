// ICD_TEST_JS (Library Manager): the EM runner's gap check, separate logs and time limit through Flow.em, on the PDK's
// centre-tapped inductor inductor3 (w = 12 µm, s = 2.1 µm, d = 230 µm, 2 turns; one in-plane port la-lb on TopMetal1,
// stackup SG13G2_FDTD_300um.xml). Mesh-only jobs and one solve stopped by a 3 s time limit: no full solve.
//   tests/run.sh tests/t_em_gap.js <out> libmgr          (about 2 minutes; one Electron, one solver; peak about 1 GB)
//   gap:   the 2.1 µm turn spacing is 2.0966 µm across the 45° edges: any cell of at most 2.0966/√2 = 1.4825 µm resolves it.
//          Cell 2 µm is refused (the reported failure) with the gap, direction and position; 1.4 µm meshes with a
//          marginal warning; 1 µm meshes without; the gap check set to warn meshes at 2 µm.
//   logs:  a mesh after a run leaves em_run.log as it was and writes em_mesh.log.
//   limit: a run with a 3 s time limit per excitation is flagged not converged (result.json, the excitation_end event).
// The result ([test] {...}) has pass:false if a check failed.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut || '/tmp/t_em_gap';
  const R = { pass: true, failed: [], checks: [], values: {}, errors: [] };
  const check = (name, pass, detail) => { R.checks.push(pass ? name : { name, detail }); if (!pass) { R.pass = false; R.failed.push(name); } };
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  try {
    for (const s of ['../shared/layoutdb.js', '../shared/flow.js', '../shared/touchstone.js', '../shared/em.js']) await load(s);
    const dir = OUT + '/ws';
    Host.fs.rm(dir);
    const ws = Workspace.create(dir);
    ws.createLib('em_ihp', 'ihp-sg13g2', dir + '/em_ihp');
    // the layout of the LCDCO inductor screening (w12d230): the PCell and three pins over its terminals
    ws.createView('em_ihp', 'ind3', 'layout', 'layout', {
      dbu: 0.001, shapes: [],
      instances: [{ id: 'i1', name: 'L1', lib: 'sg13g2_pr', cell: 'inductor3', view: 'layout', x: 0, y: 0, orient: 'R0',
        params: { w: '12u', s: '2.1u', d: '230u', nr_r: '2', l: '', r: '', blockqrc: '1', subE: '0' } }],
      pins: [{ id: 'p_la', name: 'la', metal: 'TopMetal1', dir: 'inout', b: [-20100, -1000, -8100, 1000] },
        { id: 'p_lb', name: 'lb', metal: 'TopMetal1', dir: 'inout', b: [8100, -1000, 20100, 1000] },
        { id: 'p_ct', name: 'ct', metal: 'TopMetal2', dir: 'inout', b: [-6000, -1000, 6000, 1000] }],
    });
    const setup = { ...EM.defaults(), stackup: 'SG13G2_FDTD_300um.xml', fstop: '25G', points: '101', threads: '4' };
    const P1 = { id: 'e1', n: 1, name: 'la-lb', type: 'inplane', b: [-8100, -1000, 8100, 1000], layer: 'TopMetal1', dir: 'x', z0: '50' };
    const emDir = Flow.emDir(ws, 'em_ihp', 'ind3', 'layout');
    const em = (s, mode = 'mesh', extra = {}) => Flow.em(ws, 'em_ihp', 'ind3', 'layout', { setup: { ...setup, ...s }, ports: [P1], mode, ...extra });
    const pos = /at \(-?\d+(\.\d+)?, -?\d+(\.\d+)?\) um/;

    // ------------------------------------------------------------ the gap check
    let t0 = Date.now();
    const r2 = await em({ cell: '2' });
    const g2 = r2.gap;
    R.values.cell_2 = { ok: r2.ok, error: r2.error, gap: g2, seconds: (Date.now() - t0) / 1000 };
    check('cell 2 µm: refused before mesh.json and the solve (the mesh merges the 45° gap, which any cell of at most 1.48 µm resolves)', !r2.ok && g2 && g2.level === 'error', r2.error);
    check('cell 2 µm: the message names the layer, the gap, the direction, the cell to use and the position',
      /TopMetal\d conductors/.test(r2.error || '') && /is 2\.\d+ um across a 45-degree edge: any cell of at most 1\.48\d* um resolves it/.test(r2.error || '') && pos.test(r2.error || ''), r2.error);
    check('cell 2 µm: the gap is the 2.1 µm turn spacing (2.09 ... 2.1 µm on the 1 nm grid), effective 1.47 ... 1.49 µm',
      g2 && g2.gap >= 2.09 && g2.gap <= 2.1001 && g2.geff >= 1.47 && g2.geff <= 1.49 && g2.angle === 45, g2);
    check('cell 2 µm: no mesh.json written', !Host.fs.exists(Host.path.join(emDir, 'mesh.json')));

    t0 = Date.now();
    const r14 = await em({ cell: '1.4' });
    const g14 = r14.mesh && r14.mesh.gap;
    R.values.cell_1p4 = { ok: r14.ok, cells: r14.cells, gap: g14, warnings: r14.warnings, seconds: (Date.now() - t0) / 1000 };
    check('cell 1.4 µm: meshed with a marginal warning (1.48 µm < 1.25 x 1.4 µm)', r14.ok && g14 && g14.level === 'warning' && g14.gap >= 2.09 && g14.gap <= 2.1001, [r14.error, g14]);
    check('cell 1.4 µm: the warning names the gap and the position', (r14.warnings || []).some((w) => /the cell in metal of 1\.4 um is within 25 % of that \(marginal\)/.test(w) && pos.test(w)), r14.warnings);
    check('cell 1.4 µm: the gap is in mesh.json with the two closest points', g14 && Array.isArray(g14.p1) && Array.isArray(g14.p2) && Math.abs(Math.hypot(g14.p2[0] - g14.p1[0], g14.p2[1] - g14.p1[1]) - g14.gap) < 2e-3, g14);

    t0 = Date.now();
    const r1 = await em({ cell: '1' });
    R.values.cell_1 = { ok: r1.ok, cells: r1.cells, ncells: r1.ncells, gap: r1.mesh && r1.mesh.gap, warnings: r1.warnings, seconds: (Date.now() - t0) / 1000 };
    check('cell 1 µm: meshed, no gap warning (1.48 µm >= 1.25 x 1 µm)', r1.ok && r1.mesh && r1.mesh.gap === null && !(r1.warnings || []).some((w) => /gap/.test(w)), [r1.error, r1.warnings]);

    const rw = await em({ cell: '2', gapCheck: 'warn' });
    R.values.cell_2_warn = { ok: rw.ok, gap: rw.mesh && rw.mesh.gap };
    check('cell 2 µm with the gap check set to warn: meshed, the unresolved gap is a warning', rw.ok && rw.mesh && rw.mesh.gap && rw.mesh.gap.level === 'error' && (rw.warnings || []).some((w) => /the mesh merges the conductors/.test(w)), rw.error);

    // ------------------------------------------------------------ a time limit stops the solve, not converged
    const ev = [];
    t0 = Date.now();
    const rt = await em({ cell: '2', gapCheck: 'warn', tlimit: '0.05' }, 'run', { onProgress: (e) => ev.push(e) });
    const res = Host.fs.readJSON(Host.path.join(emDir, 'result.json')) || {};
    const end = ev.find((e) => e.event === 'excitation_end');
    R.values.time_limit = { ok: rt.ok, error: rt.error, seconds: (Date.now() - t0) / 1000, converged: res.converged, stopped: res.stopped, not_converged: res.not_converged, time_limit: res.time_limit, end };
    check('time limit 3 s: the run ends with a Touchstone file', rt.ok && !!rt.snp && Host.fs.exists(rt.snp), rt.error);
    check('time limit 3 s: result.json flags the excitation not converged (time limit)', res.not_converged === true && JSON.stringify(res.converged) === '[false]' && res.stopped[0].reason === 'time limit' && res.time_limit === 3, res);
    check('time limit 3 s: the excitation_end event says not converged', end && end.converged === false && end.reason === 'time limit', end);
    check('time limit 3 s: a warning in the result', (rt.warnings || []).some((w) => /^not converged: excitation 1 \(port 1\) stopped by the time limit/.test(w)), rt.warnings);

    // ------------------------------------------------------------ a mesh after the run keeps the run's log
    const runLog = Host.fs.readText(Host.path.join(emDir, 'em_run.log')) || '';
    check('run: em_run.log holds the solve (excitation, time limit)', /##EM \{"event": "excitation"/.test(runLog) && /Time limit of 3 s reached/.test(runLog), runLog.slice(-300));
    check('run: no em.log (the old shared log)', !Host.fs.exists(Host.path.join(emDir, 'em.log')));
    const rm = await em({ cell: '2', gapCheck: 'warn' });
    const runLog2 = Host.fs.readText(Host.path.join(emDir, 'em_run.log')) || '';
    const meshLog = Host.fs.readText(Host.path.join(emDir, 'em_mesh.log')) || '';
    R.values.logs = { run_bytes: runLog.length, run_bytes_after_mesh: runLog2.length, mesh_bytes: meshLog.length };
    check('mesh after run: ok', rm.ok, rm.error);
    check('mesh after run: em_run.log unchanged', runLog.length > 0 && runLog2 === runLog, R.values.logs);
    check('mesh after run: em_mesh.log holds the mesh job only', /mesh \d+ x \d+ x \d+ lines/.test(meshLog) && !/##EM/.test(meshLog), meshLog.slice(-300));
    check('mesh after run: result.json kept', !!Host.fs.readJSON(Host.path.join(emDir, 'result.json')));
  } catch (err) {
    R.pass = false;
    R.errors.push('exception: ' + (err && err.stack ? err.stack : err));
  }
  if (R.errors.length) R.pass = false;
  return R;
})();
