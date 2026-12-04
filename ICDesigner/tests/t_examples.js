// ICD_TEST_JS (Library Manager window): the worked examples of the analyses (ICDesigner Analysis Examples deck), run
// through the Analysis window with ngspice-47 on IHP SG13G2 (tt, 27 °C), each number checked against an independent
// value. The cells come from ICDDemo.examples (tests/demo_lib.js).
//   analog  r2r_fc_ota, the rail-to-rail folded-cascode OTA (sized with GMIDTool, tests/size_r2r_ota.py):
//           1. op (ota_buf_tb) with every device's ids, gm, gds, vgs, vds, vdss, sid saved by control lines before the
//              analyses: buffer v(out) = v(in), supply current ≤ 250 uA and its KCL, mirror accuracy (M3, M4, M9, M10 =
//              3·iref, tails = 2·iref within 3 %), margins VDS − vdss ≥ 50 mV in the pairs and the folded stack, ID and gm
//              against the GMIDTool prediction
//           2. ota_buf_tb: dc (tracking range, slope = tf gain), tf (= A0/(1 + A0), output resistance = 1/Gm,eff), ac
//              (closed-loop bandwidth), noise (white level = 2·ΣSID/Gm² of the op, integrated noise, 1/f corner), tran
//              (slew rates against KCL, small-step overshoot and 1 % settling = ln(100)/(2π·f−3dB))
//           3. ota_ol_tb: ac (A0, UGF, PM against the targets and the prediction; A0·f−3dB = UGF)
//           4. ota_ol_tb: ac against the design variable vcm at 1 MHz (Gm doubles where both pairs conduct)
//           5. cs_pz_tb: pz (dominant pole = AC −3 dB = 1/(2π·Rout·Cdrain)); ngspice-47's pole search returns spurious
//              poles on the OTA testbenches
//   rf      demo_ihp lna_tb (RF ports P1 in, P2 out, gate bias VG = vgs):
//           1. Noise figure (nf) and S-parameters with noise (sp) against frequency, lin 991 points 100 MHz to 10 GHz, at
//              vgs = 0.925 V: nf of the nf analysis = nf of sp at 2.4 GHz (0.01 dB); F = Fmin + 4·(Rn/Z0)·|Γopt|²/|1 + Γopt|²
//              (linear F) within 0.01 dB
//           2. sp with noise against VG's DC value 0.4..1.2 V step 0.025 V at 2.4 GHz: ymin(nfmin) = 0.0707 dB at
//              xmin(nfmin) = 0.925 V, db20(s_2_1) = 3.60 dB and rn = 63.2 Ω there (User Guide 9); the sweep point at 0.925 V
//              = the frequency run at 2.4 GHz
// Writes <out>/t_examples.json (every number of the examples under numbers.<part>, and the checks); returns { pass, checks }.
//   tests/run.sh tests/t_examples.js <out> [libmgr --test-arg only=analog,rf] [--test-arg shots=1 --test-arg ws=<folder>]
// shots=1: the captures of the deck (Light Modern theme, set in the headless app's own temporary settings) into <out>,
// every one through tests/shot_guard.js, with the workspace ws (a neutral folder such as /tmp/icd-demo/ws, PDK_ROOT
// through the link /tmp/icd-demo/pdks as tests/shots.sh arranges).
(async () => {
  const args = window.host.launch.args || {};   // --test-arg k=v is merged into the window's args
  const OUT = args.testOut || '/tmp';
  const dir = args.ws || OUT + '/ws';
  const SHOTS = args.shots === '1';
  const ONLY = String(args.only || 'analog,rf').split(',');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const R = { checks: [], numbers: {}, shots: [] };
  const check = (name, ok, got) => { R.checks.push({ name, ok: !!ok, got }); console.log(`[test] ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' got ' + JSON.stringify(got)}`); };
  const finish = () => { R.pass = R.checks.length > 0 && R.checks.every((c) => c.ok); Host.fs.writeJSON(OUT + '/t_examples.json', R); return R; };
  const shot = async (kind, name, wait = 900) => {
    if (!SHOTS) return;
    await sleep(wait);
    const r = await ShotGuard.snapshot(kind, `${OUT}/${name}.png`);
    R.shots.push(name + (r && r.error ? ' ERROR ' + r.error : ''));
  };
  await load('../../tests/demo_lib.js');
  if (SHOTS) { await load('../../tests/shot_guard.js'); await Host.setSettings({ themeID: 'lightModern' }); }   // the headless app has its own settings (temporary user data)
  if (!args.ws) Host.fs.rm(dir);
  const ws = ICDDemo.build(dir);
  ICDDemo.examples(ws);
  LM.openWorkspace(dir);
  const lib = 'demo_ihp';
  const ana = async (code) => { const r = await Host.dev.eval('ana:last', code); return r.error ? { error: r.error } : r.value; };
  const wave = async (code) => { const r = await Host.dev.eval('wave', code); return r.error ? { error: r.error } : r.value; };
  const open = async (cell) => { await Host.openWindow('ana', { key: `${lib}/${cell}`, lib, cell, view: 'schematic', workspace: dir }); await sleep(1800); };
  // set up the analyses (patch per analysis key; the others are taken out of the list), the design variables, the
  // outputs and the control lines before the analyses; run; return the numbers, the deck and the run facts
  const runWith = ({ patch, outputs, vars, controlPre = '' }) => ana(`(async () => {
    const S = ANA.state;
    S.vars = ${JSON.stringify(vars)};
    S.simulator = 'ngspice'; S.corners = []; S.temps = '27'; S.sweep = { var: '', values: '' };
    S.controlPre = ${JSON.stringify(controlPre)}; S.control = '';
    for (const k of Analyses.ORDER) Analyses.removeFrom(S.analyses, k);
    for (const [k, v] of Object.entries(${JSON.stringify(patch)})) Object.assign(S.analyses[k], { added: true, enabled: true }, v);
    S.outputs = ${JSON.stringify(outputs)}.map((o) => ({ plot: false, spec: '', analysis: 'auto', ...o }));
    ANA.render();
    await ANA.run();
    const r = ANA.runs[0] || {};
    const vals = {}, waves = [];
    for (const [k, v] of Object.entries(r.values || {})) { if (typeof v === 'number') vals[k] = v; else waves.push(k); }
    const ctl = (ANA.lastDeck || '').split('\\n');
    const a = ctl.indexOf('.control'), b = ctl.indexOf('.endc');
    return { ok: r.ok, error: r.error, values: vals, waves, files: Object.keys(r.plots || {}), control: a >= 0 ? ctl.slice(a + 1, b) : [],
      errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 6) };
  })()`);
  const near = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
  const db10 = (x) => 10 * Math.log10(x);

  // documentation captures (shots=1): an editor on a cell, panels hidden, fitted; a graph of the waveform viewer
  const openEdShot = async (cell, box = null) => {
    if (!SHOTS) return;
    await Host.openWindow('editor', { open: { lib, cell, view: 'schematic' }, workspace: dir });
    await sleep(2000);
    await Host.dev.eval('editor', `(() => { Shell.side.open = false; Shell.insp.open = false; Shell.layoutBody(); Shell.togglePanel(false);
      const ed = Shell.active.ed; ${box ? `ed.zoomTo(${JSON.stringify(box)})` : 'ed.fit()'}; return 1; })()`);
    await sleep(900);
  };
  // the graph of an analysis kind in front, with an optional x window xr and cursors a, b
  const waveShot = async (gkind, name, { xr = null, a = null, b = null } = {}) => {
    if (!SHOTS) return;
    const r = await wave(`(() => {
      const g = Wave.graphs.find((q) => q.kind === ${JSON.stringify(gkind)} && !q.xy);
      if (!g) return 'no graph';
      Wave.active = g; Wave.hoverX = null;
      if (${JSON.stringify(gkind)} === 'tran' && g.strips.length > 1) { g.strips[0].traces.push(...g.strips.slice(1).flatMap((s) => s.traces)); g.strips.splice(1); }
      g.xr = ${JSON.stringify(xr)};
      Wave.cursors = { a: ${JSON.stringify(a)}, b: ${JSON.stringify(b)} };
      Wave.render(); return 'ok';
    })()`);
    if (r !== 'ok') { check(`capture ${name}: graph ${gkind} in the waveform viewer`, false, r); return; }
    await shot('wave', name);
  };
  // the plots of the last run as plain data: { kind: { name: [values] } } for the kinds asked
  const plotsOf = (kinds) => ana(`(() => { const r = ANA.runs[0] || {}, out = {};
    for (const k of ${JSON.stringify(kinds)}) { const p = (r.plots || {})[k]; if (!p) continue; out[k] = {};
      p.vars.forEach((v, i) => { out[k][v.name] = Array.from(p.re[i]); if (p.im) out[k][v.name + '#im'] = Array.from(p.im[i]); }); }
    return out; })()`);
  const rel = (a, b) => Math.abs(a / b - 1);

  // ================================================================ analog examples (rail-to-rail folded-cascode OTA)
  if (ONLY.includes('analog')) {
    const A = R.numbers.analog = {};
    const vars = [{ name: 'vdd', value: '1.2' }, { name: 'vcm', value: '0.6' }];
    const SZ = ICDDemo.otaSizes;
    const devs = Object.keys(SZ);
    const dn = (d) => `@n.xx0.x${d.toLowerCase()}.nsg13_lv_${SZ[d][0] === 'n' ? 'nmos' : 'pmos'}`;
    // device operating points into the op results: control lines before the analyses (Simulator Options)
    const saveLines = devs.map((d) => `save all ${['ids', 'gm', 'gds', 'vgs', 'vds', 'vdss', 'sid'].map((p) => `${dn(d)}[${p}]`).join(' ')}`).join('\n');
    // GMIDTool prediction (tests/size_r2r_ota.py, frozen with the sizes in demo_lib.js)
    const PRED = { ID: { M1n: 5e-6, M1p: 5e-6, M3: 15e-6, M9: 15e-6, M0n: 10e-6, M0p: 10e-6 }, gm: { M1n: 110e-6, M1p: 110e-6 },
      A0_dB: 60.04, ugf: 16.61e6, pm: 79.35, Gm_op: 220e-6, Gm_rail_low: 110.5e-6, Gm_rail_high: 109.3e-6, vn_1meg: 21.36e-9, vn_1k: 214.5e-9 };

    if (SHOTS) {
      await openEdShot('r2r_fc_ota');
      await shot('editor', '01_ota_full');
      await openEdShot('r2r_fc_ota', [-1060, -360, 330, 380]);
      await shot('editor', '02_ota_core');
      await openEdShot('r2r_fc_ota', [-2570, -360, -1130, 380]);
      await shot('editor', '03_ota_bias');
      for (const [c, n] of [['ota_buf_tb', '04_buf_tb'], ['ota_ol_tb', '05_ol_tb'], ['cs_pz_tb', '06_cs_pz_tb']]) { await openEdShot(c); await shot('editor', n); }
    }
    // ------------------------------------------------------------ 1. op (ota_buf_tb) with the device operating points
    await open('ota_buf_tb');
    const op = await runWith({ vars, controlPre: saveLines, patch: { op: { annotateOp: true } },
      outputs: [{ name: 'vout', expr: 'v(out)', analysis: 'op' }, { name: 'vin', expr: 'v(in)', analysis: 'op' }, { name: 'vx', expr: 'v(xx0.x)', analysis: 'op' },
        { name: 'isupply', expr: '-i(VDD)', analysis: 'op' }, { name: 'vsn', expr: 'v(xx0.sn)', analysis: 'op' }, { name: 'vsp', expr: 'v(xx0.sp)', analysis: 'op' },
        { name: 'vbn', expr: 'v(iref)', analysis: 'op' }, { name: 'vbnc', expr: 'v(xx0.vbnc)', analysis: 'op' }, { name: 'vbn2', expr: 'v(xx0.vbn2)', analysis: 'op' },
        { name: 'vbp', expr: 'v(xx0.vbp)', analysis: 'op' }, { name: 'vbpc', expr: 'v(xx0.vbpc)', analysis: 'op' }, { name: 'vbpt', expr: 'v(xx0.vbpt)', analysis: 'op' },
        { name: 'vbptc', expr: 'v(xx0.vbptc)', analysis: 'op' }] });
    const P = (await plotsOf(['op'])).op || {};
    const dev = {};
    for (const d of devs) {
      const g = (p) => { const n = `${dn(d)}[${p}]`; return (P[n] || P[`i(${n})`] || P[`v(${n})`] || [NaN])[0]; };   // ngspice wraps some in i() / v()
      dev[d] = { ID: g('ids'), gm: g('gm'), gds: g('gds'), VGS: g('vgs'), VDS: g('vds'), VDSAT: g('vdss'), SID: g('sid') };
      dev[d].margin = dev[d].VDS - dev[d].VDSAT;
      dev[d].gmid = dev[d].gm / dev[d].ID;
    }
    A.op = { ...op.values, dev };
    const IREF = 5e-6;
    const mirror = { M3: dev.M3.ID / (3 * IREF), M4: dev.M4.ID / (3 * IREF), M9: dev.M9.ID / (3 * IREF), M10: dev.M10.ID / (3 * IREF), M0n: dev.M0n.ID / (2 * IREF), M0p: dev.M0p.ID / (2 * IREF) };
    A.op.mirror = mirror;
    A.sizes = SZ;
    // the bias network's share of the supply current, and the headroom of the input stage at this op point:
    // VDD,min = VGS1n + VSG1p + the two cascoded tails' saturation voltages (vdss of the tail and its cascode)
    A.op.i_bias = op.values.isupply - dev.M3.ID - dev.M4.ID - dev.M0p.ID;
    A.op.tail_n_min = dev.M0n.VDSAT + dev.M0nc.VDSAT;
    A.op.tail_p_min = dev.M0p.VDSAT + dev.M0pc.VDSAT;
    A.op.vdd_min = dev.M1n.VGS + Math.abs(dev.M1p.VGS) + A.op.tail_n_min + A.op.tail_p_min;
    A.op.margins_below_50mV = devs.filter((d) => dev[d].margin < 0.05 && !['MB20', 'MB22', 'MB24', 'MB26'].includes(d)).map((d) => [d, dev[d].margin]);
    check('analog op: runs, device operating points saved for all 42 devices', op.ok && devs.every((d) => Number.isFinite(dev[d].ID) && dev[d].ID > 0), { ok: op.ok, error: op.error, errors: op.errors, missing: devs.filter((d) => !Number.isFinite(dev[d].ID)) });
    check('analog op: buffer output = input within 1 mV at vcm = 0.6 V', near(op.values.vout, op.values.vin, 1e-3), [op.values.vout, op.values.vin]);
    check('analog op: supply current (OTA, bias network and the 5 uA reference) ≤ 250 uA', op.values.isupply > 0 && op.values.isupply <= 250e-6, op.values.isupply);
    check('analog op: KCL, supply current = I(M3) + I(M4) + I(M0p) + the PMOS legs (MB11, MB13, MB15, MB17, MB24, MB26) + IREF within 0.1 %',
      rel(op.values.isupply, dev.M3.ID + dev.M4.ID + dev.M0p.ID + ['MB11', 'MB13', 'MB15', 'MB17', 'MB24', 'MB26'].reduce((s, d) => s + dev[d].ID, 0) + IREF) < 1e-3, op.values.isupply);
    check('analog op: mirror accuracy, I(M3, M4, M9, M10) = 3·iref and I(M0n, M0p) = 2·iref within 3 %', Object.values(mirror).every((m) => Math.abs(m - 1) < 0.03), mirror);
    check('analog op: folded stack and pairs saturated with ≥ 50 mV (VDS − vdss) at vcm = 0.6 V', ['M1n', 'M2n', 'M1p', 'M2p', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10'].every((d) => dev[d].margin >= 0.05),
      Object.fromEntries(['M1n', 'M1p', 'M3', 'M5', 'M7', 'M9'].map((d) => [d, dev[d].margin])));
    check('analog op vs GMIDTool: ID and gm of the pairs within 10 %, ID of M3, M9 and the tails within 10 %',
      ['M1n', 'M1p'].every((d) => rel(dev[d].ID, PRED.ID[d]) < 0.1 && rel(dev[d].gm, PRED.gm[d]) < 0.1) && ['M3', 'M9', 'M0n', 'M0p'].every((d) => rel(dev[d].ID, PRED.ID[d]) < 0.1),
      Object.fromEntries(['M1n', 'M1p', 'M3', 'M9', 'M0n', 'M0p'].map((d) => [d, [dev[d].ID, dev[d].gm]])));
    await sleep(1200);
    if (SHOTS) {
      await shot('ana:last', '10_ana_op');
      await openEdShot('ota_buf_tb');
      await shot('editor', '11_buf_tb_op');
    }

    // ------------------------------------------------------------ 2. dc, tf, ac (closed loop), noise, tran (ota_buf_tb)
    const buf = await runWith({ vars,
      patch: { dc: { src: 'VIN', start: '0', stop: '1.2', step: '0.005', src2: '' }, tf: { out: 'out', ref: '', src: 'VIN' },
        ac: { sweep: 'freq', type: 'dec', points: '20', fstart: '1k', fstop: '1g' },
        noise: { out: 'out', ref: '', src: 'VIN', sweep: 'freq', type: 'dec', points: '20', fstart: '1', fstop: '1g' },
        tran: { stop: '13u', step: '1n', start: '', maxstep: '1n', uic: false } },
      outputs: [
        { name: 'vout_dc', expr: 'v(out)', analysis: 'dc', plot: true }, { name: 'err_dc', expr: 'v(out) - v(in)', analysis: 'dc', plot: true },
        { name: 'slope_06', expr: 'value(deriv(v(out)), 0.6)', analysis: 'dc' },
        { name: 'lo_1m', expr: 'cross(v(out) - v(in), 1m, 1, "fall")', analysis: 'dc' }, { name: 'hi_1m', expr: 'cross(v(out) - v(in), -1m, 1, "fall")', analysis: 'dc' },
        { name: 'lo_10m', expr: 'cross(v(out) - v(in), 10m, 1, "fall")', analysis: 'dc' }, { name: 'hi_10m', expr: 'cross(v(out) - v(in), -10m, 1, "fall")', analysis: 'dc' },
        { name: 'tf_gain', expr: 'transfer_function', analysis: 'tf' }, { name: 'tf_rin', expr: 'input_impedance', analysis: 'tf' }, { name: 'tf_rout', expr: 'output_impedance', analysis: 'tf' },
        { name: 'bw_cl', expr: 'bw(v(out), 3)', analysis: 'ac' }, { name: 'peak_cl', expr: 'ymax(db20(v(out)))', analysis: 'ac' },
        { name: 'in_noise', expr: 'inoise_spectrum', analysis: 'noise', plot: true },
        { name: 'vn_1k', expr: 'value(inoise_spectrum, 1k)', analysis: 'noise' }, { name: 'vn_1meg', expr: 'value(inoise_spectrum, 1meg)', analysis: 'noise' },
        { name: 'on_1meg', expr: 'value(onoise_spectrum, 1meg)', analysis: 'noise' },
        { name: 'f_corner', expr: 'cross(inoise_spectrum, 1.4142*value(inoise_spectrum, 1meg), 1, "fall")', analysis: 'noise' },
        { name: 'onoise_rms', expr: 'ymax(v(onoise_total))', analysis: 'noiseint' },
        { name: 'vout_tran', expr: 'v(out)', analysis: 'tran', plot: true }, { name: 'vin_tran', expr: 'v(in)', analysis: 'tran', plot: true },
        { name: 'sr_rise', expr: 'slewrate(clip(v(out), 0.9u, 3.9u), 0.44, 0.76)', analysis: 'tran' },
        { name: 't_lo', expr: 'cross(clip(v(out), 0.9u, 3.9u), 0.44, 1, "rise")', analysis: 'tran' }, { name: 't_hi', expr: 'cross(clip(v(out), 0.9u, 3.9u), 0.76, 1, "rise")', analysis: 'tran' },
        { name: 'sr_fall', expr: '0.32/falltime(clip(v(out), 3.9u, 6.9u), 0.76, 0.44)', analysis: 'tran' },
        { name: 'ov_small', expr: 'overshoot(clip(v(out), 9.9u, 13u))', analysis: 'tran' },
        { name: 'ts_small', expr: 'settling(clip(v(out), 10u, 13u), 1)', analysis: 'tran' },
        { name: 'step_small', expr: 'value(v(out), 12.9u) - value(v(out), 9.99u)', analysis: 'tran' },
      ] });
    const b = buf.values;
    A.buf = { ...b, control: buf.control };
    check('analog buffer run (dc, tf, ac, noise, tran) ok', buf.ok && ['dc', 'tf', 'ac', 'noise', 'tran'].every((k) => buf.files.includes(k)), { ok: buf.ok, error: buf.error, files: buf.files, errors: buf.errors });
    check('analog dc: slope of v(out) at 0.6 V = tf transfer_function within 1e-3', near(b.slope_06, b.tf_gain, 1e-3), [b.slope_06, b.tf_gain]);
    check('analog dc: tracking |v(out) − v(in)| ≤ 1 mV over at least 0.35 … 0.85 V', b.lo_1m <= 0.35 && b.hi_1m >= 0.85, [b.lo_1m, b.hi_1m, b.lo_10m, b.hi_10m]);
    await sleep(1500);
    if (SHOTS) await shot('ana:last', '20_ana_buffer');
    await waveShot('dc', '21_wave_dc', { a: b.lo_1m, b: b.hi_1m });
    await waveShot('tran', '23_wave_tran', { xr: [0.98e-6, 1.16e-6], a: b.t_lo, b: b.t_hi });
    await waveShot('tran', '24_wave_tran_small', { xr: [9.98e-6, 10.16e-6], a: 10e-6, b: 10e-6 + b.ts_small });
    await waveShot('noise', '22_wave_noise', { a: 1e3, b: 1e6 });

    // ------------------------------------------------------------ 3. ac and pz (ota_ol_tb, open loop)
    await open('ota_ol_tb');
    const ol = await runWith({ vars,
      patch: { op: {}, ac: { sweep: 'freq', type: 'dec', points: '20', fstart: '1', fstop: '1g' } },
      outputs: [
        { name: 'gain_db', expr: 'db20(v(out))', analysis: 'ac', plot: true }, { name: 'phase', expr: 'ph(v(out))', analysis: 'ac', plot: true },
        { name: 'a0_db', expr: 'value(db20(v(out)), 10)', analysis: 'ac' }, { name: 'f_p1', expr: 'bw(v(out), 3)', analysis: 'ac' },
        { name: 'ugf', expr: 'ugf(v(out))', analysis: 'ac' }, { name: 'pm', expr: 'pm(v(out))', analysis: 'ac' },
        { name: 'g_1meg', expr: 'value(mag(v(out)), 1meg)', analysis: 'ac' }, { name: 'vout_op', expr: 'v(out)', analysis: 'op' },
      ] });
    const o = ol.values;
    const A0 = 10 ** (o.a0_db / 20);
    A.ol = { ...o, gbw_a0_fp1: A0 * o.f_p1, control: ol.control };
    check('analog ac (open loop) runs', ol.ok && ol.files.includes('ac'), { ok: ol.ok, error: ol.error, files: ol.files, errors: ol.errors });
    check('analog ac: A0 ≥ 55 dB, UGF ≥ 10 MHz, PM ≥ 60° at CL = 2 pF, vcm = 0.6 V', o.a0_db >= 55 && o.ugf >= 10e6 && o.pm >= 60, [o.a0_db, o.ugf, o.pm]);
    check('analog ac: A0 · f(−3 dB) = UGF within 10 % (one dominant pole)', rel(A0 * o.f_p1, o.ugf) < 0.1, [A0 * o.f_p1, o.ugf]);
    check('analog tf: closed-loop gain = A0/(1 + A0) (A0 from the AC run) within 2e-4', near(b.tf_gain, A0 / (1 + A0), 2e-4), [b.tf_gain, A0 / (1 + A0)]);
    const gmEff = 2 * Math.PI * o.ugf * 2e-12;
    A.ol.gm_eff_ugf = gmEff;
    check('analog tf: output_impedance ≈ 1/Gm,eff (Gm,eff = 2π·UGF·CL) within 15 %', rel(b.tf_rout, 1 / gmEff) < 0.15, [b.tf_rout, 1 / gmEff]);
    check('analog ac vs GMIDTool: A0 within 3 dB, UGF within 15 %, PM within 10°', Math.abs(o.a0_db - PRED.A0_dB) < 3 && rel(o.ugf, PRED.ugf) < 0.15 && Math.abs(o.pm - PRED.pm) < 10, [o.a0_db, o.ugf, o.pm]);
    await sleep(1500);
    if (SHOTS) await shot('ana:last', '25_ana_open_loop');
    await waveShot('ac', '26_wave_bode', { a: o.f_p1, b: o.ugf });

    // ------------------------------------------------------------ 4. ac against the design variable vcm (Gm against the input CM)
    const gv = await runWith({ vars,
      patch: { ac: { sweep: 'var', swvar: 'vcm', swstart: '0', swstop: '1.2', swstep: '0.025', swvalues: '', freq: '1meg' } },
      outputs: [{ name: 'gain_1meg', expr: 'mag(v(out))', analysis: 'ac', plot: true },
        { name: 'g_000', expr: 'value(mag(v(out)), 0)', analysis: 'ac' }, { name: 'g_010', expr: 'value(mag(v(out)), 0.1)', analysis: 'ac' },
        { name: 'g_060', expr: 'value(mag(v(out)), 0.6)', analysis: 'ac' }, { name: 'g_110', expr: 'value(mag(v(out)), 1.1)', analysis: 'ac' },
        { name: 'g_120', expr: 'value(mag(v(out)), 1.2)', analysis: 'ac' }, { name: 'g_min_mid', expr: 'ymin(clip(mag(v(out)), 0.3, 0.9))', analysis: 'ac' },
        { name: 'g_max', expr: 'ymax(mag(v(out)))', analysis: 'ac' }, { name: 'vcm_max', expr: 'xmax(mag(v(out)))', analysis: 'ac' }] });
    const g = gv.values;
    const gcurve = (await plotsOf(['ac'])).ac || {};
    const gx = gcurve.vcm || [], gm_ = (gcurve['v(out)'] || []).map((re, i) => Math.hypot(re, (gcurve['v(out)#im'] || [])[i] || 0));
    const gmax = Math.max(...gm_), plateau = gx.filter((x, i) => gm_[i] >= 0.9 * gmax);
    A.gm_vcm_plateau = { gmax, from: Math.min(...plateau), to: Math.max(...plateau) };
    A.gm_vcm = { ...g, ratio_mid_low: g.g_060 / g.g_010, ratio_mid_high: g.g_060 / g.g_110, curve: { vcm: gcurve.vcm, mag: (gcurve['v(out)'] || []).map((re, i) => Math.hypot(re, (gcurve['v(out)#im'] || [])[i] || 0)) } };
    check('analog ac vs vcm: runs, 49 points', gv.ok && (gcurve.vcm || []).length === 49, { ok: gv.ok, error: gv.error, errors: gv.errors, n: (gcurve.vcm || []).length });
    check('analog ac vs vcm: Gm where both pairs conduct ≈ 2 × Gm near either rail (ratio 1.6 … 2.4)', [g.g_060 / g.g_010, g.g_060 / g.g_110].every((x) => x > 1.6 && x < 2.4), [g.g_060 / g.g_010, g.g_060 / g.g_110]);
    check('analog ac vs vcm: |gain| at 1 MHz at vcm = 0.6 V = the open-loop run at 1 MHz within 1 %', rel(g.g_060, o.g_1meg) < 0.01, [g.g_060, o.g_1meg]);
    check('analog ac vs vcm vs GMIDTool: the rail-to-mid Gm ratios within 15 % of the LUT prediction',
      rel(g.g_060 / g.g_010, PRED.Gm_op / PRED.Gm_rail_low) < 0.15 && rel(g.g_060 / g.g_110, PRED.Gm_op / PRED.Gm_rail_high) < 0.15, [g.g_060 / g.g_010, PRED.Gm_op / PRED.Gm_rail_low]);
    await sleep(1500);
    await waveShot('ac', '27_wave_gm_vcm', { a: 0.1, b: 0.6 });


    // ------------------------------------------------------------ 5. pole-zero (cs_pz_tb: common-source stage)
    // ngspice-47's pole-zero search on the OTA testbenches (42 transistors) returns hundreds of spurious poles (118 in the
    // right half plane for the stable buffer, repeated pairs at ±1e8 rad/s), so the pole-zero example is a common-source stage
    await open('cs_pz_tb');
    const m0 = '@n.xm0.nsg13_lv_nmos';
    const cs = await runWith({ vars: [{ name: 'vdd', value: '1.2' }, { name: 'vin', value: '0.35' }],
      controlPre: `save all ${['ids', 'gm', 'gds', 'cdd', 'cgdol', 'cjd', 'vds', 'vdss'].map((p) => `${m0}[${p}]`).join(' ')}`,
      patch: { op: {}, ac: { sweep: 'freq', type: 'dec', points: '50', fstart: '1k', fstop: '10g' }, pz: { inp: 'in', inn: '', outp: 'out', outn: '', tftype: 'vol', what: 'pz' } },
      outputs: [{ name: 'vout', expr: 'v(out)', analysis: 'op' }, { name: 'a0_db', expr: 'value(db20(v(out)), 1k)', analysis: 'ac' },
        { name: 'f3db', expr: 'bw(v(out), 3)', analysis: 'ac' }, { name: 'gain_db', expr: 'db20(v(out))', analysis: 'ac', plot: true },
        { name: 'p_dom_hz', expr: 'real(pole_3)/6.2832', analysis: 'pz' }, { name: 'p2_hz', expr: 'real(pole_2)/6.2832', analysis: 'pz' },
        { name: 'z1_hz', expr: 'real(zero_1)/6.2832', analysis: 'pz' }, { name: 'z_rhp_hz', expr: 'real(zero_2)/6.2832', analysis: 'pz' }] });
    const cp = await plotsOf(['op', 'pz']);
    const opv = (n) => { const p = cp.op || {}; const k = `${m0}[${n}]`; return (p[k] || p[`i(${k})`] || p[`v(${k})`] || [NaN])[0]; };
    const csd = Object.fromEntries(['ids', 'gm', 'gds', 'cdd', 'cgdol', 'cjd', 'vds', 'vdss'].map((n) => [n, opv(n)]));
    const cpoles = [], czeros = [];
    for (const [k, v] of Object.entries(cp.pz || {})) {
      const m = /^(pole|zero)_(\d+)$/.exec(k);
      if (m) (m[1] === 'pole' ? cpoles : czeros).push({ n: +m[2], hz: v[0] / (2 * Math.PI), im_hz: (cp.pz[k + '#im'] || [0])[0] / (2 * Math.PI) });
    }
    cpoles.sort((x, y) => Math.abs(x.hz) - Math.abs(y.hz));
    const rout = 1 / (1 / 12e3 + csd.gds);
    const cdrain = 0.5e-12 + csd.cgdol + csd.cjd;
    const fHand = 1 / (2 * Math.PI * rout * cdrain);
    A.pz = { ...cs.values, dev: csd, poles: cpoles, zeros: czeros, rout, c_drain: cdrain, f_hand: fHand, control: cs.control };
    check('analog pz (cs_pz_tb): runs, op + ac + pz', cs.ok && ['op', 'ac', 'pz'].every((k) => cs.files.includes(k)), { ok: cs.ok, error: cs.error, errors: cs.errors, files: cs.files });
    check('analog pz: the dominant pole (smallest |p|) = the AC −3 dB frequency within 3 %', cpoles.length && rel(-cpoles[0].hz, cs.values.f3db) < 0.03, [cpoles, cs.values.f3db]);
    check('analog pz: dominant pole ≈ 1/(2π·(RD ∥ 1/gds)·(CL + Cgd,ov + Cjd)) within 5 %', cpoles.length && rel(-cpoles[0].hz, fHand) < 0.05, [-cpoles[0].hz, fHand, csd]);
    check('analog pz: the output real(pole_3)/6.2832 is the dominant pole (ngspice lists it third)', near(cs.values.p_dom_hz, cpoles[0].hz, Math.abs(cpoles[0].hz) * 1e-3), [cs.values.p_dom_hz, cpoles[0].hz]);
    await sleep(1200);
    if (SHOTS) await shot('ana:last', '28_ana_pz');

    // ------------------------------------------------------------ cross-analysis checks of the buffer
    const Gm = dev.M1n.gm + dev.M1p.gm;
    const vnHand = Math.sqrt(2 * (dev.M1n.SID + dev.M1p.SID + dev.M3.SID + dev.M9.SID)) / Gm;
    A.noise = { Gm_op: Gm, vn_hand_white: vnHand, vn_1meg: b.vn_1meg, vn_1k: b.vn_1k, f_corner: b.f_corner, onoise_rms: b.onoise_rms };
    // integrated output noise: white × (π/2)·f(−3 dB) plus the 1/f part white²·fc·ln(f(−3 dB)/1 Hz) (1 Hz: the sweep start)
    const intHand = Math.sqrt(b.vn_1meg ** 2 * (Math.PI / 2) * b.bw_cl + b.vn_1meg ** 2 * b.f_corner * Math.log(b.bw_cl / 1));
    A.noise.onoise_rms_hand = intHand;
    check('analog noise: white input noise at 1 MHz = 2·(SID1n + SID1p + SID3 + SID9)/Gm² (op values) within 15 %', rel(b.vn_1meg, vnHand) < 0.15, [b.vn_1meg, vnHand]);
    check('analog noise: integrated output noise = white·√((π/2)·f−3dB) + 1/f part within 20 %', rel(b.onoise_rms, intHand) < 0.2, [b.onoise_rms, intHand]);
    check('analog noise vs GMIDTool: white input noise within 25 %', rel(b.vn_1meg, PRED.vn_1meg) < 0.25, [b.vn_1meg, PRED.vn_1meg]);
    check('analog op vs ac: Gm = gm1n + gm1p (op) and Gm,eff = 2π·UGF·CL within 15 %', rel(gmEff, Gm) < 0.15, [gmEff, Gm]);
    // slew rate from KCL: positive edge I = min(I3, ...) see the document; the output slews at (2·I1n + 2·I1p)/CL ideally
    // slew rate from KCL (cascodes cut off when they would need negative current): rising output I3 − max(I3 − I0n − I0p, 0),
    // falling output I3 + I0p − max(I3 − I0n, 0); I3 = I(M3), I0n = I(M0n), I0p = I(M0p)
    const I3 = dev.M3.ID, I0n = dev.M0n.ID, I0p = dev.M0p.ID;
    const srKcl = { rise: (I3 - Math.max(I3 - I0n - I0p, 0)) / 2e-12, fall: (I3 + I0p - Math.max(I3 - I0n, 0)) / 2e-12 };
    A.buf.sr_kcl = srKcl;
    check('analog tran: slew rate rise / fall within 25 % of the KCL currents / CL', rel(b.sr_rise, srKcl.rise) < 0.25 && rel(b.sr_fall, srKcl.fall) < 0.25, [b.sr_rise, srKcl.rise, b.sr_fall, srKcl.fall]);
    const tsHand = Math.log(100) / (2 * Math.PI * b.bw_cl);
    A.buf.ts_hand = tsHand;
    check('analog tran: small step (20 mV), overshoot < 1 % (PM > 70°), 1 % settling = ln(100)/(2π·f−3dB) within 20 %', b.ov_small < 1 && rel(b.ts_small, tsHand) < 0.2, [b.ov_small, b.ts_small, tsHand]);
    check('analog ac (closed loop): −3 dB bandwidth of the buffer ≥ the open-loop UGF / 2', b.bw_cl >= o.ugf / 2, [b.bw_cl, o.ugf]);
  }

  // ================================================================ RF examples (lna_tb)
  if (ONLY.includes('rf')) {
    const vars = [{ name: 'vgs', value: '0.925' }, { name: 'vdd', value: '1.2' }];
    const FR = { sweep: 'freq', type: 'lin', points: '991', fstart: '100meg', fstop: '10g' };
    if (SHOTS) { await openEdShot('lna_tb'); await shot('editor', '30_lna_tb'); }
    await open('lna_tb');
    // ------------------------------------------------------------ 1. nf and sp against frequency at vgs = 0.925 V
    const f = await runWith({ vars,
      patch: { nf: { out: 'out', ref: '', src: 'VP1', rs: '', rload: '', tref: 'sim', ...FR }, sp: { inport: 'VP1', outport: 'VP2', noise: true, ...FR } },
      outputs: [
        { name: 'nf_noise', expr: 'nf', analysis: 'nf', plot: true }, { name: 'nf_sp', expr: 'nf', analysis: 'sp', plot: true },
        { name: 'nfmin', expr: 'nfmin', analysis: 'sp', plot: true }, { name: 's21_db', expr: 'db20(s_2_1)', analysis: 'sp', plot: true },
        { name: 'nf_2g4', expr: 'value(nf, 2.4g)', analysis: 'nf' }, { name: 'gain_2g4', expr: 'value(gain, 2.4g)', analysis: 'nf' },
        { name: 'onoise_2g4', expr: 'value(onoise, 2.4g)', analysis: 'nf' }, { name: 'onoise_src_2g4', expr: 'value(onoise_src, 2.4g)', analysis: 'nf' },
        { name: 'nf_sp_2g4', expr: 'value(nf, 2.4g)', analysis: 'sp' }, { name: 'nfmin_2g4', expr: 'value(nfmin, 2.4g)', analysis: 'sp' },
        { name: 'rn_2g4', expr: 'value(rn, 2.4g)', analysis: 'sp' }, { name: 'sopt_mag_2g4', expr: 'value(mag(sopt), 2.4g)', analysis: 'sp' },
        { name: 'sopt_ph_2g4', expr: 'value(ph(sopt), 2.4g)', analysis: 'sp' }, { name: 'sopt_re_2g4', expr: 'value(real(sopt), 2.4g)', analysis: 'sp' },
        { name: 'sopt_im_2g4', expr: 'value(imag(sopt), 2.4g)', analysis: 'sp' }, { name: 's21_db_2g4', expr: 'value(db20(s_2_1), 2.4g)', analysis: 'sp' },
        { name: 's11_db_2g4', expr: 'value(db20(s_1_1), 2.4g)', analysis: 'sp' }, { name: 's22_db_2g4', expr: 'value(db20(s_2_2), 2.4g)', analysis: 'sp' },
        { name: 'nf_min_band', expr: 'ymin(nf)', analysis: 'nf' }, { name: 'f_nf_min', expr: 'xmin(nf)', analysis: 'nf' },
      ] });
    const v = f.values;
    const Fmin = 10 ** (v.nfmin_2g4 / 10), Z0 = 50;
    const g2 = v.sopt_re_2g4 ** 2 + v.sopt_im_2g4 ** 2, d2 = (1 + v.sopt_re_2g4) ** 2 + v.sopt_im_2g4 ** 2;
    const Fcalc = Fmin + 4 * (v.rn_2g4 / Z0) * g2 / d2;
    R.numbers.rf_freq = { ...v, nf_from_relation_2g4: db10(Fcalc), control: f.control };
    check('rf 1. nf and sp against frequency run, nf.raw and sp.raw read', f.ok && ['nf', 'sp'].every((k) => f.files.includes(k)), { ok: f.ok, error: f.error, files: f.files, errors: f.errors });
    check('rf 1. the deck: noise with per-device output (… 1) and sp with noise, lin 991 100meg 10g',
      f.control.includes('noise v(out) VP1 lin 991 100meg 10g 1') && f.control.includes('sp lin 991 100meg 10g 1'), f.control);
    check('rf 1. nf (noise figure analysis, port P1 as the source) = nf (sp) at 2.4 GHz within 0.01 dB', near(v.nf_2g4, v.nf_sp_2g4, 0.01), [v.nf_2g4, v.nf_sp_2g4]);
    check('rf 1. F = Fmin + 4·(Rn/Z0)·|Γopt|²/|1 + Γopt|² (linear) within 0.01 dB of nf (sp) at 2.4 GHz', near(db10(Fcalc), v.nf_sp_2g4, 0.01), [db10(Fcalc), v.nf_sp_2g4]);
    check('rf 1. |sopt| = hypot(real, imag) and nfmin ≤ nf', near(Math.hypot(v.sopt_re_2g4, v.sopt_im_2g4), v.sopt_mag_2g4, 1e-9) && v.nfmin_2g4 <= v.nf_sp_2g4, [v.sopt_mag_2g4, v.nfmin_2g4, v.nf_sp_2g4]);
    await sleep(1500);
    await shot('ana:last', '32_ana_rf_frequency', 600);
    const wv = await wave(`(() => { const g = Wave.graphs.find((x) => x.kind === 'sp' && !x.xy); if (g) { Wave.active = g; Wave.cursors = { a: 2.4e9, b: null }; Wave.hoverX = null; Wave.render(); }
      return Wave.graphs.map((x) => ({ kind: x.kind, xlog: x.xlog, n: Wave.graphTraces(x).length })); })()`);
    R.numbers.rf_freq_wave = wv;
    await shot('wave', '34_wave_sp_frequency', 900);
    await waveShot('nf', '33_wave_nf_frequency', { a: 2.4e9 });

    // ------------------------------------------------------------ 2. NFmin against the gate voltage at 2.4 GHz
    const s = await runWith({ vars,
      patch: { sp: { inport: 'VP1', outport: 'VP2', noise: true, sweep: 'source', swsrc: 'VG', swstart: '0.4', swstop: '1.2', swstep: '0.025', swvalues: '', freq: '2.4g' } },
      outputs: [
        { name: 'nfmin', expr: 'nfmin', analysis: 'sp', plot: true }, { name: 'nf_50', expr: 'nf', analysis: 'sp', plot: true }, { name: 's21_db', expr: 'db20(s_2_1)', analysis: 'sp', plot: true },
        { name: 'nfmin_min', expr: 'ymin(nfmin)', analysis: 'sp' }, { name: 'vg_opt', expr: 'xmin(nfmin)', analysis: 'sp' },
        { name: 's21_at_opt', expr: 'value(db20(s_2_1), xmin(nfmin))', analysis: 'sp' }, { name: 'rn_at_opt', expr: 'value(rn, xmin(nfmin))', analysis: 'sp' },
        { name: 'nf50_at_opt', expr: 'value(nf, xmin(nfmin))', analysis: 'sp' }, { name: 'nf50_min', expr: 'ymin(nf)', analysis: 'sp' }, { name: 'vg_nf50', expr: 'xmin(nf)', analysis: 'sp' },
      ] });
    const w = s.values;
    R.numbers.rf_vg = { ...w, control: s.control.slice(0, 8) };
    check('rf 2. sp against VG runs', s.ok && s.files.includes('sp'), { ok: s.ok, error: s.error, errors: s.errors });
    check('rf 2. ymin(nfmin) = 0.0707 dB at xmin(nfmin) = 0.925 V (User Guide 9)', near(w.nfmin_min, 0.0707, 0.0005) && near(w.vg_opt, 0.925, 1e-9), [w.nfmin_min, w.vg_opt]);
    check('rf 2. db20(s_2_1) = 3.60 dB and rn = 63.2 Ω at 0.925 V (User Guide 9)', near(w.s21_at_opt, 3.60, 0.005) && near(w.rn_at_opt, 63.2, 0.05), [w.s21_at_opt, w.rn_at_opt]);
    check('rf 2. the sweep point at 0.925 V = the frequency run at 2.4 GHz (nfmin, nf, rn, db20(s_2_1))',
      near(w.nfmin_min, v.nfmin_2g4, 1e-6) && near(w.nf50_at_opt, v.nf_sp_2g4, 1e-6) && near(w.rn_at_opt, v.rn_2g4, 1e-6) && near(w.s21_at_opt, v.s21_db_2g4, 1e-6),
      [[w.nfmin_min, v.nfmin_2g4], [w.nf50_at_opt, v.nf_sp_2g4], [w.rn_at_opt, v.rn_2g4], [w.s21_at_opt, v.s21_db_2g4]]);
    await sleep(1500);
    if (SHOTS) await shot('ana:last', '35_ana_nfmin_sweep');
    await waveShot('sp', '36_wave_nfmin', { a: 0.925 });
  }
  return finish();
})();
