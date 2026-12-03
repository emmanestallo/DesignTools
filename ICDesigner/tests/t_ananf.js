// ICD_TEST_JS (Library Manager window): the noise figure (nf) and S-parameter (sp) analyses in the Analysis window, on
// the IHP LNA testbench of the demo workspace (demo_ihp lna_tb: RF ports P1 in, P2 out, gate bias VG = vgs):
//   1. nf and sp (with noise) swept in VG's DC value 0.4..1.2 V at 2.4 GHz with op and tran in the same run: run ok,
//      nf.raw and sp.raw written; ymin(nfmin), xmin(nfmin), ymin(nf), xmin(nf) numbers (NFmin about 0.071 dB at 0.925 V,
//      NF about 3.48 dB at 1.025 V, as tests/nf_check.js), the auto analysis of ymin(nfmin) is sp, db20(s_2_1) a waveform
//   2. the waveform viewer: the sp graph has a linear x axis in volts named vg
//   3. op and tran of the same run equal those of a run without the sweeps
//   4. sweeping the design variable vgs gives the same NFmin curve
//   5. ports: lna_tb_rev numbers P1 = 2, P2 = 1; with input P1 and output P2 its deck numbers P1 port 1 and the results
//      equal lna_tb's (nf, nfmin, rn), s_1_2 of one = s_2_1 of the other; input and output swapped: the reverse noise
//   6. the issues: nf/sp/tf/pz/sens not available with Xyce and VACASK; the sp issues for a missing port choice
//   7. an RF port in Xyce and VACASK netlists (V source behind a noiseless z0): op of a port into 50 Ω gives dc/2 with
//      every simulator
//   8. a state of an older version (five analyses, old fields) loads: every analysis present, the old values kept, the
//      enabled ones listed
//   9. asking at Run: sp without ports chosen opens the Choose Analyses dialog on it (Cancel: nothing runs; the ports
//      chosen: the swept NFmin run), a DC sweep without a source is asked first, a testbench without ports gets a
//      message box ("Run without S-parameters" runs the other analyses)
// Writes <out>/t_ananf.json; returns { pass, checks }.   tests/run.sh tests/t_ananf.js <out>
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const R = { checks: [], numbers: {} };
  const check = (name, ok, got) => { R.checks.push({ name, ok: !!ok, got }); console.log(`[test] ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' got ' + JSON.stringify(got)}`); };
  const finish = () => { R.pass = R.checks.length > 0 && R.checks.every((c) => c.ok); Host.fs.writeJSON(OUT + '/t_ananf.json', R); return R; };
  await load('../../tests/demo_lib.js');
  Host.fs.rm(dir);
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const lib = 'demo_ihp';
  const ana = async (code) => { const r = await Host.dev.eval('ana:last', code); return r.error ? { error: r.error } : r.value; };
  const open = async (cell) => { await Host.openWindow('ana', { key: `${lib}/${cell}`, lib, cell, view: 'schematic', workspace: dir }); await sleep(1800); };
  // set up the analyses (patch per analysis key), outputs, run, return the values and run facts
  const runWith = (patch, outputs, extra = '') => ana(`(async () => {
    const S = ANA.state;
    S.vars = [{ name: 'vgs', value: '0.9' }, { name: 'vdd', value: '1.2' }];
    S.simulator = 'ngspice'; S.corners = []; S.temps = '27'; S.sweep = { var: '', values: '' };
    for (const k of Analyses.ORDER) S.analyses[k].enabled = false;
    const P = ${JSON.stringify(patch)};
    for (const [k, v] of Object.entries(P)) Object.assign(S.analyses[k], { added: true, enabled: true }, v);
    S.outputs = ${JSON.stringify(outputs)}.map((o) => ({ plot: true, spec: '', analysis: 'auto', ...o }));
    ${extra}
    ANA.renderRight();
    await ANA.run();
    const r = ANA.runs[0] || {};
    const vals = {};
    for (const [k, v] of Object.entries(r.values || {})) vals[k] = typeof v === 'number' ? v : JSON.stringify(v);
    const files = ['nf', 'sp', 'op', 'tran'].filter((k) => Host.fs.exists(r.dir + '/' + k + '.raw'));
    const an = {};
    for (const o of S.outputs) an[o.name] = ANA.analysisFor(o, r);
    return { ok: r.ok, error: r.error, values: vals, files, an, deck: ANA.lastDeck, errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 6) };
  })()`);
  const VG = { swstart: '0.4', swstop: '1.2', swstep: '0.025', freq: '2.4g' };
  const AT = { sweep: 'freq', type: 'lin', points: '1', fstart: '2.4g', fstop: '2.4g' };

  // ------------------------------------------------------------ 1. swept nf and sp with op and tran
  await open('lna_tb');
  const outs = [{ name: 'nfmin_min', expr: 'ymin(nfmin)', analysis: 'sp' }, { name: 'vgs_opt', expr: 'xmin(nfmin)', analysis: 'sp' }, { name: 'nfmin_auto', expr: 'ymin(nfmin)' },
    { name: 'nf_min', expr: 'ymin(nf)', analysis: 'nf' }, { name: 'vgs_nf', expr: 'xmin(nf)', analysis: 'nf' }, { name: 's21', expr: 'db20(s_2_1)', analysis: 'sp' }, { name: 'nfmin', expr: 'nfmin', analysis: 'sp' },
    { name: 'vd_op', expr: 'v(d)', analysis: 'op' }, { name: 'id_op', expr: 'i(VDD)', analysis: 'op' }, { name: 'vg_op', expr: 'v(g)', analysis: 'op' }, { name: 'vd_tran', expr: 'average(v(d))', analysis: 'tran' }, { name: 'id_tran', expr: 'average(i(VDD))', analysis: 'tran' }];
  const swept = await runWith({ op: {}, tran: { stop: '1n', step: '10p' }, nf: { out: 'out', src: 'VP1', sweep: 'source', swsrc: 'VG', ...VG }, sp: { inport: 'VP1', outport: 'VP2', noise: true, sweep: 'source', swsrc: 'VG', ...VG } }, outs);
  R.numbers.swept = swept.values;
  check('1. run ok, nf.raw and sp.raw written', swept.ok && ['nf', 'sp', 'op', 'tran'].every((f) => swept.files.includes(f)), { ok: swept.ok, error: swept.error, files: swept.files, errors: swept.errors });
  const v = swept.values;
  check('1. ymin(nfmin) and xmin(nfmin) are numbers: NFmin 0.0707 dB at VGS 0.925 V (tests/nf_check.js)', Math.abs(v.nfmin_min - 0.0707) < 0.0005 && Math.abs(v.vgs_opt - 0.925) < 1e-9, [v.nfmin_min, v.vgs_opt]);
  check('1. ymin(nf) and xmin(nf) (nf analysis): NF 3.479 dB at VGS 1.025 V', Math.abs(v.nf_min - 3.4792) < 0.0005 && Math.abs(v.vgs_nf - 1.025) < 1e-9, [v.nf_min, v.vgs_nf]);
  check('1. the auto analysis of ymin(nfmin) is sp, same value', swept.an.nfmin_auto === 'sp' && v.nfmin_auto === v.nfmin_min, [swept.an.nfmin_auto, v.nfmin_auto]);
  check('1. db20(s_2_1) and nfmin are waveforms of sp', /"wave":true/.test(v.s21) && /"analysis":"sp"/.test(v.s21) && /"wave":true/.test(v.nfmin), [v.s21, v.nfmin]);
  check('1. the deck sweeps VG in a control loop and restores it', /foreach icd_v 0\.4 0\.425 .* 1\.2\n/.test(swept.deck) && /alter @vg\[dc\] = icd_nf_dc0/.test(swept.deck) && /alter @vg\[dc\] = icd_sp_dc0/.test(swept.deck), null);
  await sleep(1500);
  // ------------------------------------------------------------ 2. the waveform viewer
  const wv = await Host.dev.eval('wave', `(() => { const g = Wave.graphs.find((x) => x.kind === 'sp' && !x.xy); return g ? { xlog: g.xlog, unit: Wave.xUnitOf(g), q: Wave.xQuantity(g), label: Wave.graphLabel(g), n: Wave.graphTraces(g).length } : null; })()`);
  check('2. waveform viewer: the sp graph has a linear x axis "vg" in V', wv.value && wv.value.xlog === false && wv.value.unit === 'V' && wv.value.q === 'vg', wv.value || wv.error);
  await Host.dev.snapshot('wave', `${OUT}/wave_nfmin.png`).catch(() => null);
  await Host.dev.snapshot('ana:last', `${OUT}/ana_nfmin.png`).catch(() => null);

  // ------------------------------------------------------------ 3. op and tran without the sweeps
  const plain = await runWith({ op: {}, tran: { stop: '1n', step: '10p' } }, outs.filter((o) => /_op$|_tran$/.test(o.name)));
  const same = ['vd_op', 'id_op', 'vg_op', 'vd_tran', 'id_tran'].map((k) => [k, swept.values[k], plain.values[k]]);
  check('3. op and tran of the swept run = those of a run without the sweeps', plain.ok && same.every(([, a, b]) => typeof a === 'number' && a === b), same);

  // ------------------------------------------------------------ 4. the design variable vgs swept
  const byVar = await runWith({ sp: { inport: 'VP1', outport: 'VP2', noise: true, sweep: 'var', swvar: 'vgs', ...VG } }, outs.slice(0, 2));
  check('4. design-variable sweep: the same NFmin minimum', byVar.ok && Math.abs(byVar.values.nfmin_min - v.nfmin_min) < 0.002 && byVar.values.vgs_opt === v.vgs_opt, byVar.values);

  // ------------------------------------------------------------ 5. port numbering and the input/output choice
  const spOuts = [{ name: 'nf', expr: 'ymin(nf)', analysis: 'sp' }, { name: 'nfmin', expr: 'ymin(nfmin)', analysis: 'sp' }, { name: 'rn', expr: 'ymin(rn)', analysis: 'sp' },
    { name: 's21', expr: 'ymin(real(s_2_1))', analysis: 'sp' }, { name: 's12', expr: 'ymin(real(s_1_2))', analysis: 'sp' }, { name: 's21i', expr: 'ymin(imag(s_2_1))', analysis: 'sp' }, { name: 's12i', expr: 'ymin(imag(s_1_2))', analysis: 'sp' }];
  const nor = await runWith({ sp: { inport: 'VP1', outport: 'VP2', noise: true, ...AT } }, spOuts);
  const swp = await runWith({ sp: { inport: 'VP2', outport: 'VP1', noise: true, ...AT } }, spOuts);
  await open('lna_tb_rev');
  const rev = await runWith({ sp: { inport: 'VP1', outport: 'VP2', noise: true, ...AT } }, spOuts);
  const ports = await ana(`({ ports: ANA.topElems().ports, issue: Analyses.issue('sp', ANA.state.analyses.sp, ANA.anaCtx()) })`);
  R.numbers.ports = { normal: nor.values, reversed_numbers: rev.values, swapped_choice: swp.values };
  check('5. lna_tb_rev: P1 is port 2, P2 port 1', JSON.stringify(ports.ports.map((p) => [p.inst, p.num])) === '[["P1",2],["P2",1]]', ports);
  check('5. its deck numbers the chosen input P1 port 1 and the output P2 port 2', /^VP1 in 0 dc 0 ac 1 portnum 1 z0 50$/m.test(rev.deck) && /^VP2 out 0 dc 0 ac 0 portnum 2 z0 50$/m.test(rev.deck), (rev.deck || '').split('\n').filter((l) => /portnum/.test(l)));
  check('5. same nf, nfmin, rn as lna_tb', rev.ok && ['nf', 'nfmin', 'rn'].every((k) => Math.abs(rev.values[k] - nor.values[k]) < 1e-9), [rev.values, nor.values]);
  check('5. s_1_2 of lna_tb_rev = s_2_1 of lna_tb (names by the designer\'s port numbers)', Math.abs(rev.values.s12 - nor.values.s21) < 1e-12 && Math.abs(rev.values.s12i - nor.values.s21i) < 1e-12 && Math.abs(rev.values.s21 - nor.values.s12) < 1e-12, [rev.values.s12, nor.values.s21]);
  check('5. input and output swapped (lna_tb, P2 in, P1 out): the reverse direction\'s noise, S-parameters unchanged', swp.ok && Math.abs(swp.values.nfmin - nor.values.nfmin) > 1 && Math.abs(swp.values.s21 - nor.values.s21) < 1e-12,
    { nfmin_forward: nor.values.nfmin, nfmin_reverse: swp.values.nfmin });

  // ------------------------------------------------------------ 5b. the other new analyses on the LNA (lna_tb_rev)
  {
    const r = await runWith({ op: {}, tf: { out: 'g', src: 'VG' }, pz: { inp: 'g', outp: 'd', tftype: 'vol', what: 'pz' },
      dc: { src: 'VG', start: '0', stop: '1.2', step: '0.05', src2: 'VDD', start2: '0.4', stop2: '1.2', step2: '0.4' },
      ac: { sweep: 'source', swsrc: 'VG', swvalues: '0.6 0.9', freq: '2.4g' }, noise: { out: 'out', src: 'VP1', sweep: 'temp', swvalues: '-40 27 125', freq: '2.4g' } },
    [{ name: 'tf', expr: 'transfer_function', analysis: 'tf' }, { name: 'rout', expr: 'output_impedance', analysis: 'tf' }, { name: 'p1', expr: 'real(pole_1)', analysis: 'pz' },
      { name: 'idmax', expr: 'ymax(-i(VDD))', analysis: 'dc' }, { name: 'gain06', expr: 'value(mag(v(out)), 0.6)', analysis: 'ac' }, { name: 'on125', expr: 'value(onoise_spectrum, 125)', analysis: 'noise' },
      { name: 'on_m40', expr: 'value(onoise_spectrum, -40)', analysis: 'noise' }, { name: 'tf_auto', expr: 'transfer_function' }]);
    R.numbers.others = r.values;
    const x = r.values;
    check('5b. tf: v(g)/VG = 1 at DC (the ideal choke L1), output_impedance a number; auto finds tf', r.ok && Math.abs(x.tf - 1) < 1e-9 && typeof x.rout === 'number' && x.tf_auto === x.tf, x);
    check('5b. pz: real(pole_1) is a number (rad/s)', typeof x.p1 === 'number' && Number.isFinite(x.p1), x.p1);
    check('5b. dc with an outer source: ymax(-i(VDD)) a number', typeof x.idmax === 'number' && x.idmax > 0, x.idmax);
    check('5b. ac against VG and noise against temperature: values at swept points', typeof x.gain06 === 'number' && x.gain06 > 0 && x.on125 > x.on_m40, [x.gain06, x.on_m40, x.on125]);
    await sleep(1500);
    const fam = await Host.dev.eval('wave', `(() => { const out = {}; for (const [k, ex] of [['dc', 'i(vdd)'], ['ac', 'v(out)'], ['noise', 'onoise_spectrum']]) { const ds = Wave.datasets[Wave.datasets.length - 1]; const id = Wave.addTrace(ds, k, ex, { newStrip: true }); const t = Wave.traces.get(id); const g = Wave.graphOf(id); out[k] = { segs: Wave.segmentsOf(t).length, n: t.wave.x.length, xlog: g.xlog, unit: Wave.xUnitOf(g), q: Wave.xQuantity(g) }; } Wave.render(); return out; })()`);
    const f = fam.value || {};
    check('5b. waveform viewer: the nested DC sweep is drawn as 3 curves (no retrace), ac and noise against VG / temperature on a linear axis',
      f.dc && f.dc.segs === 3 && f.dc.n === 75 && f.ac && f.ac.xlog === false && f.ac.unit === 'V' && f.noise && f.noise.xlog === false && f.noise.unit === '°C', fam.value || fam.error);
    await Host.dev.snapshot('wave', `${OUT}/wave_family.png`).catch(() => null);
  }

  // ------------------------------------------------------------ 6. issues
  const iss = await ana(`(() => {
    const S = ANA.state, out = {};
    for (const k of ['nf', 'sp', 'tf', 'pz', 'sens']) Object.assign(S.analyses[k], { added: true, enabled: true });
    ANA.renderRight();
    Object.assign(S.analyses.sp, { inport: '', outport: '', sweep: 'freq' });
    out.ng_sp = AnaView.analysisIssue('sp', S.analyses.sp, ANA.anaCtx());
    out.missing = Analyses.missing('sp', S.analyses.sp, ANA.anaCtx());
    Object.assign(S.analyses.sp, { inport: 'VP1', outport: 'VP1' });
    out.ng_same = AnaView.analysisIssue('sp', S.analyses.sp, ANA.anaCtx());
    out.sens = AnaView.analysisIssue('sens', S.analyses.sens, ANA.anaCtx());
    for (const sim of ['xyce', 'vacask']) {
      ANA.setSim(sim); ANA.renderRight();
      out[sim] = Object.fromEntries(['nf', 'sp', 'tf', 'pz', 'sens'].map((k) => [k, AnaView.analysisIssue(k, S.analyses[k], ANA.anaCtx())]));
      out[sim + '_rows'] = ['nf', 'sp'].map((k) => document.querySelector('.ana-row[data-an="' + k + '"]').classList.contains('warn'));
    }
    ANA.setSim('ngspice');
    out.rows = [...document.querySelectorAll('.ana-row')].map((c) => c.dataset.an);
    out.chosen = Analyses.chosen(S.analyses);
    for (const k of ['nf', 'sp', 'tf', 'pz', 'sens']) S.analyses[k].enabled = false;
    return out;
  })()`);
  check('6. nf, sp, tf, pz, sens: "not available with Xyce" and "with VACASK", rows marked', ['nf', 'sp', 'tf', 'pz', 'sens'].every((k) => /not available with Xyce/.test(iss.xyce[k]) && /not available with VACASK/.test(iss.vacask[k])) && iss.xyce_rows.every(Boolean) && iss.vacask_rows.every(Boolean), iss);
  check('6. sp: input port not chosen; the same port twice; missing fields listed', iss.ng_sp === 'no input port chosen' && /same port/.test(iss.ng_same) && JSON.stringify(iss.missing) === '["inport","outport"]', iss);
  check('6. sens: not available with the IHP transistor in the design', /PDK devices/.test(iss.sens), iss.sens);
  check('6. a row per chosen analysis, in the registry\'s order', JSON.stringify(iss.rows) === JSON.stringify(iss.chosen) && ['tf', 'pz', 'sens', 'nf', 'sp'].every((k) => iss.rows.includes(k)), [iss.rows, iss.chosen]);

  // ------------------------------------------------------------ 7. the port with Xyce and VACASK
  {
    const ws = LM.ws;
    ws.createCell(lib, 'port_tb');
    ws.write(lib, 'port_tb', 'schematic', 'schematic', {
      instances: [{ id: 'p', name: 'P1', lib: 'analogLib', cell: 'port', view: 'symbol', x: 0, y: 0, orient: 'R0', params: { num: '1', z0: '50', dc: '1', acm: '1' } },
        { id: 'g0', name: 'g0', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: 0, y: -30, orient: 'R0', params: {} },
        { id: 'r', name: 'R1', lib: 'analogLib', cell: 'res', view: 'symbol', x: 60, y: 0, orient: 'R0', params: { r: '50' } },
        { id: 'g1', name: 'g1', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: 60, y: -30, orient: 'R0', params: {} }],
      wires: [{ id: 'w', pts: [[0, 30], [60, 30]] }], pins: [], labels: [{ id: 'l', text: 'in', x: 30, y: 30 }], notes: [],
    });
    await open('port_tb');
    const res = {};
    for (const sim of ['ngspice', 'xyce', 'vacask']) {
      const r = await ana(`(async () => {
        const S = ANA.state; S.vars = []; S.simulator = '${sim}';
        for (const k of Analyses.ORDER) S.analyses[k].enabled = false;
        Object.assign(S.analyses.op, { added: true, enabled: true }); S.analyses.ac = { ...S.analyses.ac, added: true, enabled: true, type: 'lin', points: '1', fstart: '1meg', fstop: '1meg' };
        S.outputs = [{ name: 'vin', expr: 'v(in)', analysis: 'op', plot: false, spec: '' }, { name: 'vac', expr: 'ymax(mag(v(in)))', analysis: 'ac', plot: false, spec: '' }];
        await ANA.run();
        const x = ANA.runs[0] || {};
        return { ok: x.ok, error: x.error, vin: x.values && x.values.vin, vac: x.values && x.values.vac, errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 4) };
      })()`);
      res[sim] = r;
    }
    R.numbers.port_sims = res;
    check('7. a port (dc 1, ac 1, z0 50) into 50 Ω: v(in) = 0.5 in op and ac with ngspice, Xyce and VACASK', ['ngspice', 'xyce', 'vacask'].every((s) => res[s].ok && Math.abs(res[s].vin - 0.5) < 1e-9 && Math.abs(res[s].vac - 0.5) < 1e-9), res);
    const portIssue = await ana(`(() => { ANA.state.simulator = 'ngspice'; Object.assign(ANA.state.analyses.sens, { added: true, enabled: true }); const x = Analyses.issue('sens', ANA.state.analyses.sens, ANA.anaCtx()); ANA.state.analyses.sens.enabled = false; return x; })()`);
    check('7. sens: not available with an RF port in the design (ngspice-47 stops)', /RF ports/.test(portIssue || ''), portIssue);
    // sensitivity on an analogLib-only design without ports (1 V source, 50 Ω + 50 Ω divider):
    // d v(in) / d R1 = R0·V/(R0 + R1)^2 = 50/100^2 = 5 mV/Ω
    ws.createCell(lib, 'div_tb');
    ws.write(lib, 'div_tb', 'schematic', 'schematic', {
      instances: [{ id: 'v', name: 'V0', lib: 'analogLib', cell: 'vdc', view: 'symbol', x: 0, y: 0, orient: 'R0', params: { dc: '1', acm: '0', acp: '0' } },
        { id: 'g0', name: 'g0', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: 0, y: -30, orient: 'R0', params: {} },
        { id: 'r0', name: 'R0', lib: 'analogLib', cell: 'res', view: 'symbol', x: 60, y: 60, orient: 'R90', params: { r: '50' } },
        { id: 'r1', name: 'R1', lib: 'analogLib', cell: 'res', view: 'symbol', x: 120, y: 0, orient: 'R0', params: { r: '50' } },
        { id: 'g1', name: 'g1', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: 120, y: -30, orient: 'R0', params: {} }],
      wires: [{ id: 'w1', pts: [[0, 30], [0, 60], [30, 60]] }, { id: 'w2', pts: [[90, 60], [120, 60], [120, 30]] }], pins: [], labels: [{ id: 'l', text: 'in', x: 120, y: 45 }], notes: [],
    });
    await open('div_tb');
    const sr = await ana(`(async () => {
      const S = ANA.state; S.simulator = 'ngspice'; S.vars = [];
      for (const k of Analyses.ORDER) S.analyses[k].enabled = false;
      Object.assign(S.analyses.sens, { added: true, enabled: true, out: 'in', ref: '', mode: 'dc' });
      S.outputs = [{ name: 'dvdr', expr: 'v(r1)', analysis: 'sens', plot: false, spec: '' }];
      const issue = Analyses.issue('sens', S.analyses.sens, ANA.anaCtx());
      await ANA.run();
      const x = ANA.runs[0] || {};
      return { issue, ok: x.ok, error: x.error, dvdr: x.values && x.values.dvdr };
    })()`);
    R.numbers.sens = sr;
    check('7. sens (DC) on an analogLib design: v(r1) = dv(in)/dR1 = 5 mV/Ω', !sr.issue && sr.ok && Math.abs(sr.dvdr - 0.005) < 1e-8, sr);
  }

  // ------------------------------------------------------------ 8. a state of an older version
  {
    const ws = LM.ws;
    const old = { design: { lib, cell: 'inv_tb', view: 'schematic' }, models: [], corners: [], temps: '27', vars: [{ name: 'vdd', value: '1.2' }],
      analyses: { op: { enabled: true }, tran: { enabled: true, stop: '7n', step: '', start: '', maxstep: '', uic: false }, dc: { enabled: false, src: '', start: '0', stop: '1.2', step: '0.01' },
        ac: { enabled: false, type: 'dec', points: '20', fstart: '1', fstop: '10g' }, noise: { enabled: false, out: 'out', ref: '', src: '', points: '20', fstart: '1', fstop: '10g' } },
      outputs: [], sweep: { var: '', values: '' }, options: '', controlPre: '', control: '', includes: [], annotateOp: true, parallel: 4, threads: '', runLimit: '', simulator: 'ngspice' };
    ws.write(lib, 'inv_tb', 'anastate', 'ana', old);
    await open('inv_tb');
    const st = await ana('({ keys: Object.keys(ANA.state.analyses), stop: ANA.state.analyses.tran.stop, ntype: ANA.state.analyses.noise.type, sp: ANA.state.analyses.sp.enabled, models: ANA.state.models.length, rows: [...document.querySelectorAll(".ana-row")].map((r) => r.dataset.an) })');
    check('8. an old state loads: every analysis, old values kept, new ones disabled, the enabled ones listed', ['op', 'tran', 'dc', 'ac', 'noise', 'tf', 'pz', 'sens', 'nf', 'sp'].every((k) => st.keys.includes(k)) && st.stop === '7n' && st.ntype === 'dec' && st.sp === false && JSON.stringify(st.rows) === '["op","tran"]', st);
  }

  // ------------------------------------------------------------ 9. asking at Run
  // lna_tb with only sp (noise, swept in VG) chosen and no ports: Run opens the Choose Analyses dialog on S-parameters
  // with both port fields marked; Cancel starts nothing; the ports chosen and OK run it. A DC sweep without a source is
  // asked first (display order). A testbench without ports gets a message box: "Run without S-parameters" runs the rest.
  {
    const setup = (cell, patch, outputs) => ana(`(async () => {
      ANA.load('${lib}', '${cell}', 'schematic');
      const S = ANA.state;
      S.vars = [{ name: 'vgs', value: '0.9' }, { name: 'vdd', value: '1.2' }];
      S.simulator = 'ngspice'; S.corners = []; S.temps = '27'; S.sweep = { var: '', values: '' };
      for (const k of Analyses.ORDER) Analyses.removeFrom(S.analyses, k);
      for (const [k, v] of Object.entries(${JSON.stringify(patch)})) Object.assign(S.analyses[k], { added: true, enabled: true }, v);
      S.outputs = ${JSON.stringify(outputs)}.map((o) => ({ plot: false, spec: '', analysis: 'auto', ...o }));
      ANA.render();
      Host.fs.rm(ANA.simDir());
      window.__nl = 0;
      if (!window.__nlWrap) { const orig = ANA.netlist; ANA.netlist = function (...x) { window.__nl++; return orig.apply(this, x); }; window.__nlWrap = true; }
      return Analyses.chosen(S.analyses);
    })()`);
    // the dialog as Run shows it
    const dialog = () => ana(`(() => {
      const m = document.querySelector('.modal.ana-choose');
      if (!m) return null;
      const f = (k) => m.querySelector('.ana-ch-form [data-key="' + k + '"]:is(input, select)');
      return { sel: (m.querySelector('.ana-ch-type.sel') || {}).dataset.an, ask: (m.querySelector('.ana-ch-ask') || {}).textContent,
        marked: [...m.querySelectorAll('.ana-ch-asked')].map((r) => r.dataset.key), invalid: [...m.querySelectorAll('.ana-ch-form .invalid')].map((e) => e.dataset.key),
        options: f('inport') ? [...f('inport').options].map((o) => o.textContent) : null, focus: document.activeElement && document.activeElement.dataset.key };
    })()`);
    const press = (label) => ana(`(() => { const b = [...document.querySelectorAll('.modal .modal-buttons .vs-button')].find((x) => x.textContent === '${label}'); if (b) b.click(); return !!b; })()`);
    const after = () => ana(`(async () => { await window.__p; const r = ANA.runs[0] || {}; const v = r.values || {};
      return { dialog: !!document.querySelector('.modal-overlay'), runs: ANA.runs.length, ok: r.ok, nl: window.__nl, cir: Host.fs.exists(ANA.simDir() + '/nominal/input.cir'),
        nfmin_min: v.nfmin_min, vgs_opt: v.vgs_opt, vd: v.vd, files: r.dir ? ['op', 'sp'].filter((k) => Host.fs.exists(r.dir + '/' + k + '.raw')) : [],
        sp: { inport: ANA.state.analyses.sp.inport, outport: ANA.state.analyses.sp.outport }, dc: ANA.state.analyses.dc.src,
        log: ANA.lines.map((l) => l.kind + ': ' + l.text).filter((t) => /cancelled|is not run/.test(t)) }; })()`);
    const VGS = { inport: '', outport: '', noise: true, sweep: 'source', swsrc: 'VG', swstart: '0.4', swstop: '1.2', swstep: '0.025', freq: '2.4g' };
    const outs = [{ name: 'nfmin_min', expr: 'ymin(nfmin)', analysis: 'sp' }, { name: 'vgs_opt', expr: 'xmin(nfmin)', analysis: 'sp' }];
    await setup('lna_tb', { sp: VGS }, outs);
    await ana(`(() => { window.__p = ANA.run(); return 1; })()`);
    await sleep(500);
    const d1 = await dialog();
    check('9. Run with sp and no ports chosen: the dialog on S-parameters, both port fields marked, the question on top, P1 (1) and P2 (2) offered',
      d1 && d1.sel === 'sp' && /S-parameters: choose the input port and the output port/.test(d1.ask) && JSON.stringify(d1.marked) === '["inport","outport"]' && JSON.stringify(d1.invalid) === '["inport","outport"]'
      && d1.options.includes('P1 (1)') && d1.options.includes('P2 (2)') && d1.focus === 'inport', d1);
    await Host.dev.snapshot('ana:last', `${OUT}/ana_ask_sp.png`).catch(() => null);
    await press('Cancel');
    const c1 = await after();
    check('9. Cancel: no simulator started (no netlist, no deck, no run) and a log line says why', !c1.dialog && c1.runs === 0 && c1.nl === 0 && !c1.cir && c1.log.some((t) => /^warn: run cancelled, no simulator started: S-parameters: choose the input port and the output port/.test(t)), c1);
    // OK without the ports keeps the dialog; with them it runs
    await ana(`(() => { window.__p = ANA.run(); return 1; })()`);
    await sleep(500);
    await press('OK');
    await sleep(200);
    const d2 = await dialog();
    check('9. OK with the ports unset: the dialog stays, the question repeated', d2 && d2.sel === 'sp' && /choose the input port and the output port/.test(d2.ask), d2);
    await ana(`(() => { const f = (k) => document.querySelector('.ana-ch-form [data-key="' + k + '"]:is(select)'); f('inport').value = 'VP1'; f('inport').dispatchEvent(new Event('change')); f('outport').value = 'VP2'; f('outport').dispatchEvent(new Event('change')); return document.querySelector('.ana-ch-ask').textContent; })()`);
    await press('OK');
    const r1 = await after();
    R.numbers.ask = r1;
    check('9. the ports chosen, OK: the run completes; ymin(nfmin) = 0.0707 dB at xmin(nfmin) = 0.925 V; the choice is kept',
      r1.ok && r1.nl === 1 && r1.files.includes('sp') && Math.abs(r1.nfmin_min - 0.0707) < 0.0005 && Math.abs(r1.vgs_opt - 0.925) < 1e-9 && r1.sp.inport === 'VP1' && r1.sp.outport === 'VP2', r1);
    // two analyses to ask for: dc (first in display order), then sp; Cancel on the second stops the run
    await setup('lna_tb', { dc: { src: '', start: '0', stop: '1.2', step: '0.1' }, sp: VGS }, outs);
    await ana(`(() => { window.__p = ANA.run(); return 1; })()`);
    await sleep(500);
    const d3 = await dialog();
    await ana(`(() => { const f = document.querySelector('.ana-ch-form select[data-key="src"]'); f.value = 'VG'; f.dispatchEvent(new Event('change')); return 1; })()`);
    await press('OK');
    await sleep(500);
    const d4 = await dialog();
    await press('Cancel');
    const c2 = await after();
    check('9. dc without a source asked first, then sp in turn; Cancel on sp: nothing runs', d3 && d3.sel === 'dc' && /DC sweep: choose the swept source/.test(d3.ask) && d4 && d4.sel === 'sp' && c2.runs === 0 && c2.nl === 0 && c2.dc === 'VG', { d3, d4, c2 });
    // a testbench without ports: the message box; "Run without S-parameters" runs op, Cancel nothing
    LM.ws.createCell(lib, 'noport_tb');
    LM.ws.write(lib, 'noport_tb', 'schematic', 'schematic', {
      instances: [{ id: 'v', name: 'V1', lib: 'analogLib', cell: 'vdc', view: 'symbol', x: 0, y: 0, orient: 'R0', params: { dc: '1', acm: '1', acp: '0' } },
        { id: 'g0', name: 'g0', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: 0, y: -30, orient: 'R0', params: {} },
        { id: 'r', name: 'R1', lib: 'analogLib', cell: 'res', view: 'symbol', x: 60, y: 0, orient: 'R0', params: { r: '50' } },
        { id: 'g1', name: 'g1', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: 60, y: -30, orient: 'R0', params: {} }],
      wires: [{ id: 'w', pts: [[0, 30], [60, 30]] }], pins: [], labels: [{ id: 'l', text: 'd', x: 30, y: 30 }], notes: [],
    });
    const noPort = async (answer) => {
      await setup('noport_tb', { op: {}, sp: { inport: '', outport: '', noise: true, sweep: 'freq', type: 'lin', points: '1', fstart: '1g', fstop: '1g' } }, [{ name: 'vd', expr: 'v(d)', analysis: 'op' }]);
      return ana(`(async () => {
        const real = window.confirmBox, asked = [];
        window.confirmBox = (m, d, b) => { asked.push({ m, d, b }); return ${answer}; };
        try { window.__p = ANA.run(); await window.__p; } finally { window.confirmBox = real; }
        return { asked, dialog: !!document.querySelector('.modal-overlay') };
      })()`).then(async (x) => ({ ...x, ...(await after()) }));
    };
    const w = await noPort(true);
    check('9. no ports: a message box (what to place, "Run without S-parameters" / "Cancel"), no form',
      w.asked.length === 1 && /S-parameters/.test(w.asked[0].m) && /Place a port \(analogLib port\) at the input and one at the output of the testbench, number them 1 and 2/.test(w.asked[0].d)
      && JSON.stringify(w.asked[0].b) === '["Run without S-parameters","Cancel"]' && !w.dialog, w);
    check('9. "Run without S-parameters": op runs (v(d) = 1 V), no sp results, a log line', w.ok && Math.abs(w.vd - 1) < 1e-9 && JSON.stringify(w.files) === '["op"]' && w.log.some((t) => /^warn: S-parameters is not run: place a port/.test(t)), w);
    const w2 = await noPort(false);
    check('9. no ports, Cancel: nothing runs, a log line', w2.asked.length === 1 && w2.runs === 0 && w2.nl === 0 && w2.log.some((t) => /run cancelled, no simulator started: S-parameters/.test(t)), w2);
  }
  return finish();
})();
