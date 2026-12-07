// ICD_TEST_JS (Library Manager): documentation shot 68, the calculator of the waveform viewer: a clock whose frequency
// settles from 2.0 to 2.4 GHz, its per-cycle frequency freq(v(clk)) in a second strip, and the MEASUREMENTS panel with
// numbers of the same run. The raw file is the vco fixture of tests/wave_fixtures.sh, made in a neutral folder.
//   tests/wave_fixtures.sh /tmp/icd-demo/wave_raw
//   tests/run.sh tests/t_wave_shots.js <out> libmgr --size 1600x1000 --test-arg raw=/tmp/icd-demo/wave_raw
// The capture goes through tests/shot_guard.js. Returns { pass, shots, checks }.
(async () => {
  const A = window.host.launch.args || {};
  const OUT = A.testOut || '/tmp', RAW = A.raw;
  if (!RAW || !Host.fs.exists(RAW + '/vco/tran.raw')) return { pass: false, error: 'no vco fixture (--test-arg raw=<tests/wave_fixtures.sh output>): ' + RAW };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const ev = async (fn, ...args) => { const r = await Host.dev.eval('wave', `(${fn})(...${JSON.stringify(args)})`); if (r.error) throw new Error(r.error); return r.value; };
  const R = { pass: true, shots: [], checks: [] };
  await load('../../tests/shot_guard.js');
  await Host.openWindow('wave', { load: { datasets: [{ label: 'vco_tb', dir: RAW + '/vco', files: ['tran.raw'] }], plot: [{ name: 'clk', expr: 'v(clk)', analysis: 'tran' }], replace: true, title: 'vco_tb' } });
  await sleep(1500);
  const st = await ev(() => {
    Wave.calc('freq(v(clk))');
    for (const e of ['frequency(clip(v(clk), 15n, 20n))', 'cross(freq(v(clk)), 2.35g, 1, "rise")', 'average(duty(v(clk)))', 'ymin(freq(v(clk)))']) Wave.calc(e);
    const g = Wave.active;
    const tf = Wave.graphTraces(g).find((t) => t.expr === 'freq(v(clk))');
    Wave.cursors = { a: Wave.measureTable().rows[1].cells[0].v, b: null };
    Wave.selTrace = tf.id; Wave.hoverX = null; Wave.calcIn.value = ''; Wave.calcIn.blur();
    Wave.render();
    return { kind: g.kind, strips: g.strips.length, unit: Wave.traceUnit(tf), rows: Wave.measures.length, err: Wave.calcErr };
  });
  const ok = st.kind === 'tran' && st.strips === 2 && st.unit === 'Hz' && st.rows === 4 && !st.err;
  R.checks.push({ name: 'Transient graph: clk and freq(v(clk)) in Hz; four measurements, no error', ok, got: st });
  if (!ok) R.pass = false;
  await sleep(1400);     // the highlight of the last added row has faded
  try { await ShotGuard.snapshot('wave', `${OUT}/68_wave_calculator_measurements.png`); R.shots.push('68_wave_calculator_measurements'); } catch (e) { R.pass = false; R.error = e.message; }
  return R;
})();
