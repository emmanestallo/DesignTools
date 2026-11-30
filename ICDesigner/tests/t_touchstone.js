// ICD_TEST_JS (waveform window): Touchstone files in the waveform viewer, checked with numbers; screenshots a, b.
//   node tests/touchstone_fixtures.js <dir>
//   tests/run.sh tests/t_touchstone.js <out> wave --test-arg dir=<dir>
// <dir> holds pi.s2p (π network: series R = 2 Ω + jωL, L = 1 nH; shunt C1 = 100 fF at port 1, C2 = 150 fF at port 2;
// 0..30 GHz, 301 points, z0 = 50 Ω), rl.s1p (series R = 3 Ω, L = 2 nH) and bad.s2p (a non-numeric token on line 4).
// The result ([test] {...}) has pass:false if a check failed or the page logged an error.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut, DIR = A.dir;
  const R = { pass: true, failed: [], checks: [], shots: [], values: {}, errors: [] };
  const PM = PlotMath;
  const check = (name, pass, detail) => { R.checks.push(pass ? name : { name, detail }); if (!pass) { R.pass = false; R.failed.push(name); } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name, wait = 400) => { Wave.drawAll(); await sleep(wait); await Host.dev.snapshot('wave', `${OUT}/${name}.png`); R.shots.push(`${OUT}/${name}.png`); };
  const origErr = console.error;
  console.error = (...a) => { R.errors.push(a.map(String).join(' ')); origErr(...a); };
  window.addEventListener('error', (e) => R.errors.push('uncaught: ' + e.message));
  const SIP = { T: 1e12, G: 1e9, M: 1e6, k: 1e3, '': 1, m: 1e-3, 'µ': 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18 };
  const parseShown = (s) => { const m = /^(-?[\d.]+(?:e[-+]?\d+)?)\s*([TGMkmµnpfa]?)[A-Za-zΩ°/√]*$/.exec(String(s).trim()); return m ? parseFloat(m[1]) * SIP[m[2]] : NaN; };
  const byExpr = (e) => [...Wave.traces.values()].find((t) => t.expr === e);
  // analytic: zdiff = (R + jωL) ∥ 1/(jω·C1C2/(C1+C2)), ldiff = Im(zdiff)/ω
  const ldiffAt = (f) => {
    const w = 2 * Math.PI * f, Rs = 2, Xs = w * 1e-9, Ceq = (100e-15 * 150e-15) / 250e-15;
    const d = Rs * Rs + Xs * Xs, gr = Rs / d, gi = -Xs / d + w * Ceq, g2 = gr * gr + gi * gi;
    return (-gi / g2) / w;
  };
  const tol = 1e-6;     // relative, against the analytic value (the node test sees about 4e-13)

  // ------------------------------------------------------------ 2-port π network
  Wave.clearAll();
  Wave.openFile(`${DIR}/pi.s2p`);
  const ds = Wave.datasets[0];
  check('dataset of pi.s2p has exactly the kind sp', !!ds && JSON.stringify(Object.keys(ds.plots)) === '["sp"]', ds && Object.keys(ds.plots));
  const g = Wave.active;
  check('graph kind sp, linear x, labelled S-Parameters', g && g.kind === 'sp' && !g.xlog && Wave.graphLabel(g) === 'S-Parameters', g && [g.kind, g.xlog, Wave.graphLabel(g)]);
  const want = ['db20(s11)', 'db20(s21)', 'db20(s12)', 'db20(s22)', 'ldiff', 'qdiff'];
  const have = [...Wave.traces.values()].map((t) => t.expr);
  check('default traces: dB20 of the four S-parameters, ldiff, qdiff', want.every((e) => have.includes(e)) && have.length === 6, have);
  check('strips: S-parameters together, ldiff and qdiff alone', g && g.strips.length === 3 && g.strips[0].traces.length === 4 && g.strips[1].traces.length === 1 && g.strips[2].traces.length === 1,
    g && g.strips.map((s) => s.traces.length));
  const tl = byExpr('ldiff'), tq = byExpr('qdiff'), ts = byExpr('db20(s21)');
  check('units: ldiff H (real trace), qdiff none, db20 dB', tl && Wave.traceUnit(tl) === 'H' && !tl.wave.im && tl.mode === 'real' && Wave.traceUnit(tq) === '' && Wave.traceUnit(ts) === 'dB',
    tl && [Wave.traceUnit(tl), tl.mode, Wave.traceUnit(tq), Wave.traceUnit(ts)]);
  check('trace ldiff has 301 samples, x 0..30 GHz', tl && tl.wave.x.length === 301 && tl.wave.x[0] === 0 && Math.abs(tl.wave.x[300] - 30e9) < 1, tl && [tl.wave.x.length, tl.wave.x[300]]);
  // value at 15 GHz through the viewer: the trace's evaluated wave, the displayed y (traceY) and the trace table cell at cursor A
  const f0 = 15e9, la = ldiffAt(f0);
  const lv = PM.valueAt(tl.wave.x, Wave.traceY(tl), f0);
  R.values.ldiff_15GHz = { analytic: la, viewer: lv, rel: Math.abs(lv - la) / la };
  check(`ldiff(15 GHz) = analytic within ${tol}`, Math.abs(lv - la) / la < tol, R.values.ldiff_15GHz);
  // calculator path (Evaluate on the active graph)
  const calc = Expr.run('value(ldiff, 15G)', Expr.plotContext(ds.plots.sp, ds.vars || {}));
  R.values.calc_value = calc;
  check(`calculator value(ldiff, 15G) = analytic within ${tol}`, Math.abs(calc - la) / la < tol, [calc, la]);
  Wave.cursors = { a: f0, b: 25e9 };
  Wave.selTrace = tl.id;
  Wave.drawAll();
  const row = Wave.tRows && Wave.tRows.find((r) => r.id === tl.id);
  const shownA = row && row.c.a ? row.c.a.textContent : null;
  R.values.table_A = shownA;
  check('trace table @A shows ldiff(15 GHz) in nH (4 digits)', shownA && /H/.test(shownA) && Math.abs(parseShown(shownA) - la) / la < 2e-3, [shownA, la]);
  // NaN at f = 0 does not break auto-range: the ldiff strip's y range is finite and spans the data
  const ll = Wave.lastLayout, Ls = ll && ll.strips[1];
  check('ldiff strip y range finite and contains ldiff(15 GHz)', Ls && Number.isFinite(Ls.yr[0]) && Number.isFinite(Ls.yr[1]) && Ls.yr[0] < la && Ls.yr[1] > la, Ls && Ls.yr);
  check('ldiff at f = 0 is NaN (ω = 0)', Number.isNaN(tl.wave.re[0]));
  await shot('a_touchstone_pi_s2p');

  // ------------------------------------------------------------ 1-port series R-L
  Wave.clearAll();
  Wave.cursors = { a: null, b: null };
  Wave.openFile(`${DIR}/rl.s1p`);
  const have1 = [...Wave.traces.values()].map((t) => t.expr);
  check('1-port defaults: db20(s11), l, q', JSON.stringify(have1) === '["db20(s11)","l","q"]', have1);
  const t1 = byExpr('l');
  const l10 = t1 && PM.valueAt(t1.wave.x, Wave.traceY(t1), 10e9);
  R.values.l_10GHz = l10;
  check('1-port l(10 GHz) = 2 nH', t1 && Math.abs(l10 - 2e-9) / 2e-9 < 1e-9, l10);
  await shot('b_touchstone_rl_s1p');

  // ------------------------------------------------------------ malformed file: a toast with the line number
  Wave.openFile(`${DIR}/bad.s2p`);
  const tEl = document.getElementById('toast');
  R.values.toast = tEl && tEl.textContent;
  check('malformed file: error toast names line 4', tEl && /show/.test(tEl.className) && /error/.test(tEl.className) && /line 4/.test(tEl.textContent), tEl && [tEl.className, tEl.textContent]);
  check('malformed file: dataset without plots, earlier traces kept', Wave.datasets.length === 2 && !Object.keys(Wave.datasets[1].plots).length && Wave.traces.size === 3, [Wave.datasets.length, Wave.traces.size]);

  R.errors = R.errors.filter(Boolean);
  if (R.errors.length) { R.pass = false; R.failed.push('console errors'); }
  console.error = origErr;
  return R;
})();
