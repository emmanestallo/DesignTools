// ICD_TEST_JS (waveform window): the waveform viewer with synthetic events, checked with numbers; screenshots a..h.
// The raw files come from small PDK-free ngspice decks:
//   tests/wave_fixtures.sh <raw>
//   tests/run.sh tests/t_wave.js <out> wave --test-arg raw=<raw>                       (checks + screenshots a-e, g, h)
//   tests/run.sh tests/t_wave.js <out> wave --size 800x520 --test-arg raw=<raw> --test-arg mode=small   (screenshot f)
// The result ([test] {...}) has pass:false if a check failed or the page logged an error; the runner also prints
// "[wave] error: ..." for any console error, which must not appear.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut, RAW = A.raw;
  const R = { pass: true, failed: [], checks: [], shots: [], timings: {}, errors: [] };
  const PM = PlotMath;
  const check = (name, pass, detail) => { R.checks.push(pass ? name : { name, detail }); if (!pass) { R.pass = false; R.failed.push(name); } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name, wait = 250) => { Wave.drawAll(); await sleep(wait); await Host.dev.snapshot('wave', `${OUT}/${name}.png`); R.shots.push(`${OUT}/${name}.png`); };
  const origErr = console.error;
  console.error = (...a) => { R.errors.push(a.map(String).join(' ')); origErr(...a); };
  window.addEventListener('error', (e) => R.errors.push('uncaught: ' + e.message));
  const ev = (type, x, y, extra = {}) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, ...extra });
  const cvAt = (px, py) => { const r = Wave.cv.getBoundingClientRect(); return [r.left + px, r.top + py]; };
  const dragCanvas = (p0, p1, extra = {}) => {
    const [x0, y0] = cvAt(...p0), [x1, y1] = cvAt(...p1);
    Wave.cv.dispatchEvent(ev('mousemove', x0, y0, extra));
    Wave.cv.dispatchEvent(ev('mousedown', x0, y0, extra));
    for (let k = 1; k <= 4; k++) window.dispatchEvent(ev('mousemove', x0 + ((x1 - x0) * k) / 4, y0 + ((y1 - y0) * k) / 4, extra));
    window.dispatchEvent(ev('mouseup', x1, y1, extra));
  };
  const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);
  const SIP = { T: 1e12, G: 1e9, M: 1e6, k: 1e3, '': 1, m: 1e-3, 'µ': 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18 };
  const parseShown = (s) => { const m = /^(-?[\d.]+(?:e[-+]?\d+)?)\s*([TGMkmµnpfa]?)[A-Za-z°/√]*$/.exec(s.trim()); return m ? parseFloat(m[1]) * SIP[m[2]] : NaN; };
  // independent linear interpolation (linear scan, not the viewer's binary search)
  const interp = (x, y, v) => { if (v < x[0] || v > x[x.length - 1]) return NaN; for (let i = 0; i < x.length - 1; i++) if (v >= x[i] && v <= x[i + 1]) return x[i + 1] === x[i] ? y[i] : y[i] + (v - x[i]) / (x[i + 1] - x[i]) * (y[i + 1] - y[i]); return y[y.length - 1]; };
  const rowOf = (id) => Wave.tRows.find((r) => r.id === id);
  // axis pills vs each other and vs the drawn tick labels (rectangles from the last paint)
  const pillCheck = () => {
    const ps = Wave.pillRects || [], tl = Wave.tickLabelRects || [], bad = [];
    const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    const same = (p, q) => p.axis === q.axis && (p.axis === 'x' || p.si === q.si);
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) if (same(ps[i], ps[j]) && hit(ps[i], ps[j])) bad.push(['pills', ps[i].txt, ps[j].txt]);
    for (const p of ps) for (const t of tl) if (same(p, t) && hit(p, t)) bad.push(['tick label under pill', t.txt, p.txt]);
    return { pills: ps.length, ticks: tl.length, bad };
  };
  // MEASUREMENTS panel: body rows, value-column headers, value cells of a row
  const mRows = () => [...Wave.measEl.querySelectorAll('tbody tr')];
  const mHeads = () => [...Wave.measEl.querySelectorAll('thead th.val')].map((t) => t.textContent);
  const mCells = (tr) => [...tr.querySelectorAll('td.val')];
  const cellText = (id, k) => { const r = rowOf(id); return r && r.c[k] ? r.c[k].textContent : null; };
  const tran = { label: 'rc_tb', dir: RAW + '/tran', files: ['tran.raw'] };
  // cursor value labels vs legend chips and each other, per strip, from the last paint
  const labelClash = () => {
    const rs = Wave.labelRects || [], bad = [];
    const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      const p = rs[i], q = rs[j];
      if (p.si === q.si && (p.kind === 'label' || q.kind === 'label') && hit(p, q)) bad.push([p.kind, p.id, q.kind, q.id]);
    }
    const L = Wave.lastLayout;
    for (const r of rs.filter((x) => x.kind === 'label')) { const S = L.strips[r.si]; if (r.x < S.x0 || r.x + r.w > S.x1 || r.y < S.y0 || r.y + r.h > S.y1) bad.push(['outside', r.id]); }
    // per cursor and strip, the labels read top to bottom in the order of their dots
    const groups = {};
    for (const r of rs.filter((x) => x.kind === 'label')) (groups[r.k + r.si] = groups[r.k + r.si] || []).push(r);
    for (const [key, gr] of Object.entries(groups)) {
      const byDot = gr.slice().sort((p, q) => p.py - q.py), byLabel = gr.slice().sort((p, q) => p.y - q.y);
      if (byDot.some((r, i) => r !== byLabel[i])) bad.push(['order', key, byDot.map((r) => r.id), byLabel.map((r) => r.id)]);
    }
    return { labels: rs.filter((x) => x.kind === 'label').length, chips: rs.filter((x) => x.kind === 'chip').length, dropped: Wave.droppedLabels, groups: Object.keys(groups).length, bad };
  };

  if (A.mode === 'small') {
    Wave.load({ datasets: [tran], plot: [{ name: 'in', expr: 'v(in)', analysis: 'tran' }, { name: 'ring', expr: 'v(ring)', analysis: 'tran' }], replace: true, title: 'rc_tb' });
    Wave.cursors = { a: 2e-9, b: 4e-9 }; Wave.hoverX = 3e-9;
    await shot(`f_small_${innerWidth}x${innerHeight}`, 500);
    const lc = labelClash();
    R.labels = lc;
    check('small: cursor labels: no overlap, label order = dot order', lc.labels > 0 && !lc.bad.length, lc);
    const tb = Wave.toolbarEl;
    const mb = Wave.moreBtn.getBoundingClientRect();
    check('small: "…" button visible inside the window', !Wave.moreBtn.classList.contains('hidden') && mb.width > 0 && mb.left >= tb.getBoundingClientRect().left && mb.right <= innerWidth, [mb.left, mb.right, innerWidth]);
    const hiddenTools = Wave.tools.filter((it) => it.el.classList.contains('hidden')).flatMap((it) => (it.seg ? it.seg.map((o) => `${it.id}:${o.v}`) : [it.id]));
    const items = Wave.moreMenuItems().filter((x) => x.tool);
    R.overflow = items.map((x) => `${x.tool}${x.checked != null ? (x.checked ? '[x]' : '[ ]') : ''}`);
    check('small: overflow menu lists exactly the hidden tools', hiddenTools.length > 0 && JSON.stringify(items.map((x) => x.tool)) === JSON.stringify(hiddenTools), [hiddenTools, items.map((x) => x.tool)]);
    check('small: overflow toggles carry their state', items.every((x) => { const it = Wave.tools.find((t) => x.tool.split(':')[0] === t.id); return it.seg ? x.checked === (String(it.get()) === x.tool.split(':')[1]) : !it.on || x.checked === !!it.on(); }));
    check('small: toolbar does not overflow', tb.scrollWidth <= tb.clientWidth + 1, [tb.scrollWidth, tb.clientWidth]);
    check('small: overflow menu shown', !Wave.moreBtn.classList.contains('hidden'));
    const tr = tb.getBoundingClientRect();
    const vis = [...tb.children].filter((e) => !e.classList.contains('hidden') && e.getBoundingClientRect().width > 0);
    check('small: every visible tool on one row inside the bar', vis.every((e) => { const r = e.getBoundingClientRect(); return r.top >= tr.top && r.bottom <= tr.bottom && r.right <= tr.right + 0.5; }), vis.length);
    const L = Wave.lastLayout;
    check('small: plot keeps room for two strips', L && L.strips.every((s) => s.y1 - s.y0 >= 50), L && L.strips.map((s) => s.y1 - s.y0));
    R.hiddenGroups = (Wave.hiddenGroups || []).map((g) => g.id);
    // the X-Y graph in the small window
    Wave.load({ datasets: [{ label: 'lis', dir: RAW + '/xy', files: ['tran.raw'] }], plot: [{ name: 'circle', expr: 'yvsy(v(b), v(a))', analysis: 'tran' }], replace: true, title: 'xy' });
    Wave.cursors = { a: 0.1e-6, b: 0.35e-6 }; Wave.selTrace = [...Wave.traces.keys()][0]; Wave.hoverX = 0.6e-6;
    await shot(`xy_f_${innerWidth}x${innerHeight}`, 400);
    const lx = labelClash();
    check('small X-Y: labels overlap neither chips nor each other', !lx.bad.length, lx);
    check('small X-Y: navigator hidden, toggle unavailable', !Wave.navEl && Wave.tools.find((t) => t.id === 'nav').el.classList.contains('unavail'));
    R.pass = R.pass && !R.errors.length;
    return R;
  }

  // ------------------------------------------------------------ legacy API and empty state
  check('legacy API', ['load', 'openFile', 'calc', 'drawAll'].every((f) => typeof Wave[f] === 'function') && Wave.traces instanceof Map && Array.isArray(Wave.datasets) &&
    'cursors' in Wave && 'selTrace' in Wave && 'hoverX' in Wave && 'active' in Wave);
  await shot('e_empty');
  check('empty state rendered', !!document.querySelector('.wv-plot .sim-empty'));

  // ------------------------------------------------------------ slots: lowest free, stable after removal
  Wave.load({ datasets: [tran], plot: [{ name: 'in', expr: 'v(in)', analysis: 'tran' }, { name: 'ring', expr: 'v(ring)', analysis: 'tran' }, { name: 'i_supply', expr: 'i(vsup)', analysis: 'tran' }], replace: true, title: 'rc_tb' });
  const g = Wave.active;
  const ds0 = Wave.datasets[0];
  const outId = Wave.addTrace(ds0, 'tran', 'v(out)', { strip: g.strips[0], label: 'out' });
  Wave.render();
  const [inId, ringId, iId] = [...Wave.traces.keys()];
  const slots = () => [...Wave.traces.values()].map((t) => t.slot);
  check('slots 0..3 in order of creation', JSON.stringify(slots()) === '[0,1,2,3]', slots());
  check('3 strips, out overlaid on strip 1', g.strips.length === 3 && g.strips[0].traces.includes(outId));
  const colBefore = Object.fromEntries([inId, iId, outId].map((id) => [id, Wave.traceColor(Wave.traces.get(id))]));
  Wave.removeTrace(ringId);
  check('removing a trace keeps the survivors\' colours', [inId, iId, outId].every((id) => Wave.traceColor(Wave.traces.get(id)) === colBefore[id]));
  Wave.plotVector(ds0, 'tran', 'v(ring)', { newStrip: true });
  const ring2 = [...Wave.traces.keys()].pop();
  check('a new trace takes the lowest free slot', Wave.traces.get(ring2).slot === 1, Wave.traces.get(ring2).slot);
  check('dark palette in use', Wave.traceColor(Wave.traces.get(inId)) === PM.PALETTE.dark[0]);
  // put the strips in the order in, ring, i_supply for the screenshot
  g.strips = [Wave.stripOf(inId), Wave.stripOf(ring2), Wave.stripOf(iId)];
  Wave.render();

  // ------------------------------------------------------------ cursor readouts == valueAt (and an independent scan)
  Wave.cursors = { a: 1.05e-9, b: 3.2e-9 };
  Wave.selTrace = ring2;
  Wave.hoverX = 2.1e-9;
  Wave.drawAll();
  let curOK = true; const curDetail = [];
  for (const id of [inId, outId, ring2, iId]) {
    const t = Wave.traces.get(id), u = Wave.traceUnit(t);
    for (const [k, xv] of [['a', 1.05e-9], ['b', 3.2e-9], ['hov', 2.1e-9]]) {
      const want = PM.fmtVal(PM.valueAt(t.wave.x, t.wave.re, xv), u, 5), got = cellText(id, k), ind = interp(t.wave.x, t.wave.re, xv);
      if (got !== want || rel(parseShown(got), ind) > 5e-5) { curOK = false; curDetail.push([t.label, k, got, want, ind]); }
    }
    const d = cellText(id, 'd'), dv = interp(t.wave.x, t.wave.re, 3.2e-9) - interp(t.wave.x, t.wave.re, 1.05e-9);
    if (Math.abs(parseShown(d) - dv) > 5e-5 * Math.abs(dv) + 1e-15) { curOK = false; curDetail.push([t.label, 'd', d, dv]); }
  }
  check('table cursor/hover readouts equal valueAt and a linear scan', curOK, curDetail);
  {
    const lc = labelClash();
    check('(a) cursor labels: no overlap, label order = dot order', lc.labels >= 4 && !lc.bad.length, lc);
  }
  check('header pills A, B, Δx, 1/Δx', Wave.tPills.d.textContent.includes('2.15 ns') && Wave.tPills.f.textContent.includes('465.12 MHz'), [Wave.tPills.d.textContent, Wave.tPills.f.textContent]);
  await shot('a_transient_dark');

  // ------------------------------------------------------------ statistics over a window cut mid-sample vs an independent oracle
  g.xr = [1.234e-9, 7.89e-9];
  Wave.drawAll();
  let stOK = true; const stDetail = {};
  for (const id of [inId, outId, ring2, iId]) {
    const t = Wave.traces.get(id), x = t.wave.x, y = t.wave.re;
    // oracle: the piecewise-linear interpolant sampled on 400k points, composite trapezoid
    const N = 400000, a = g.xr[0], b = g.xr[1];
    let s1 = 0, s2 = 0, mn = Infinity, mx = -Infinity, j = 0;
    for (let k = 0; k <= N; k++) {
      const xv = a + (b - a) * k / N;
      while (j < x.length - 2 && x[j + 1] < xv) j++;
      const v = y[j] + (xv - x[j]) / (x[j + 1] - x[j]) * (y[j + 1] - y[j]);
      const w = k === 0 || k === N ? 0.5 : 1;
      s1 += w * v; s2 += w * v * v;
    }
    for (let i = 0; i < x.length; i++) if (x[i] > a && x[i] < b) { mn = Math.min(mn, y[i]); mx = Math.max(mx, y[i]); }
    for (const xv of [a, b]) { const v = interp(x, y, xv); mn = Math.min(mn, v); mx = Math.max(mx, v); }
    const mean = s1 / N, rms = Math.sqrt(s2 / N);
    const shown = Object.fromEntries(['min', 'max', 'pp', 'mean', 'rms'].map((k) => [k, parseShown(cellText(id, k))]));
    const want = { min: mn, max: mx, pp: mx - mn, mean, rms };
    stDetail[t.label] = { shown, want };
    for (const k of Object.keys(want)) if (Math.abs(shown[k] - want[k]) > 6e-5 * Math.abs(want[k]) + 1e-12 * (k === 'mean' || k === 'rms' ? 0 : 1)) { stOK = false; stDetail[t.label].bad = (stDetail[t.label].bad || []).concat(k); }
  }
  check('table Min/Max/Pk-Pk/Mean/RMS equal an independent computation', stOK, stDetail);
  const n0 = Wave.statComputes;
  for (let k = 0; k < 20; k++) { Wave.hoverX = 2e-9 + k * 1e-10; Wave.drawAll(); }
  check('statistics are not recomputed on hover', Wave.statComputes === n0, [n0, Wave.statComputes]);

  // ------------------------------------------------------------ drag cursor A
  g.xr = null; Wave.drawAll();
  {
    const L = Wave.lastLayout, L0 = L.strips[0], X = Wave.mapX(g, L.xr, L0);
    const px = X(Wave.cursors.a), py = (L0.y0 + L0.y1) / 2;
    dragCanvas([px, py], [px + 120, py]);
    const want = Wave.unmapX(g, L.xr, L0, px + 120);
    check('dragging cursor A moves it', Math.abs(Wave.cursors.a - want) < 1e-3 * (L.xr[1] - L.xr[0]), [Wave.cursors.a, want]);
  }
  // ------------------------------------------------------------ zoom box, previous zoom, fit
  {
    const L = Wave.lastLayout, L1 = L.strips[1];
    const before = Wave.xRange(g).slice();
    const p0 = [L1.x0 + 200, L1.y0 + 20], p1 = [L1.x0 + 400, L1.y0 + 25];
    const want = [Wave.unmapX(g, L.xr, L1, p0[0]), Wave.unmapX(g, L.xr, L1, p1[0])];
    dragCanvas(p0, p1);
    check('zoom box sets the x range', g.xr && rel(g.xr[0], want[0]) < 1e-9 && rel(g.xr[1], want[1]) < 1e-9, [g.xr, want]);
    const zoomed = g.xr.slice();
    Wave.zoomBy(0.5);
    check('zoom in halves the range', Math.abs((g.xr[1] - g.xr[0]) / (zoomed[1] - zoomed[0]) - 0.5) < 1e-9);
    Wave.prevZoom();
    check('previous zoom restores the zoom box range', g.xr && g.xr[0] === zoomed[0] && g.xr[1] === zoomed[1]);
    Wave.prevZoom();
    check('previous zoom again restores the fit', !g.xr && Wave.xRange(g)[1] === before[1]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', shiftKey: true, bubbles: true }));
    Wave.zoomBy(0.5); Wave.fit();
    check('fit clears the zoom', g.xr === null && g.strips.every((s) => !s.yr));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
    check('[ goes back to the zoomed range', !!g.xr);
    Wave.fit();
  }
  // ------------------------------------------------------------ zoom to cursors
  Wave.cursors = { a: 2e-9, b: 6e-9 };
  Wave.zoomToCursors();
  check('zoom to cursors A–B', g.xr && g.xr[0] < 2e-9 && g.xr[0] > 1.7e-9 && g.xr[1] > 6e-9 && g.xr[1] < 6.3e-9, g.xr);
  Wave.fit();

  // ------------------------------------------------------------ Stacked / Overlay
  {
    const segOv = Wave.toolbarEl.querySelector('[data-tool=stackSeg] button[data-v=true]');
    const segSt = Wave.toolbarEl.querySelector('[data-tool=stackSeg] button[data-v=false]');
    segOv.click();
    Wave.curStrip = g.strips[0];
    const n = g.strips.length;
    Wave.plotVector(ds0, 'tran', 'v(sw)');
    const swId = [...Wave.traces.keys()].pop();
    const seg = (v) => Wave.toolbarEl.querySelector(`[data-tool=stackSeg] button[data-v=${v}]`);    // the toolbar is rebuilt on render
    check('Overlay: the next trace joins the active strip', g.strips.length === n && Wave.active.strips[0].traces.includes(swId) && seg(true).classList.contains('on'));
    segSt.click();
    seg(false).click();
    Wave.plotVector(ds0, 'tran', 'v(sw)');
    check('Stacked: the next trace gets a new strip', Wave.active.strips.length === n + 1 && !Wave.overlay && seg(false).classList.contains('on') && !seg(true).classList.contains('on'));
    Wave.removeTrace([...Wave.traces.keys()].pop());
    Wave.removeTrace(swId);
  }
  // ------------------------------------------------------------ hide and solo from the table
  {
    const td = (id) => rowOf(id).tr.querySelector('td.vis');
    td(outId).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    check('eye click hides', Wave.traces.get(outId).visible === false);
    td(outId).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    td(ring2).dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }));
    const vis = [...Wave.traces.values()].map((t) => t.visible);
    check('Alt+click solos', Wave.traces.get(ring2).visible && vis.filter(Boolean).length === 1, vis);
    td(ring2).dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }));
    check('Alt+click again shows all', [...Wave.traces.values()].every((t) => t.visible));
    rowOf(iId).tr.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    check('row click selects the trace', Wave.selTrace === iId && rowOf(iId).tr.classList.contains('sel'));
  }
  // ------------------------------------------------------------ navigator brush pans the view
  {
    Wave.cursors = { a: 1.05e-9, b: 3.2e-9 };
    g.xr = [4e-9, 8e-9];
    Wave.drawAll();
    const nl = Wave.navLayout, r = Wave.navCv.getBoundingClientRect();
    const cx = r.left + (nl.brush[0] + nl.brush[1]) / 2, cy = r.top + r.height / 2;
    Wave.navCv.dispatchEvent(ev('mousedown', cx, cy));
    window.dispatchEvent(ev('mousemove', cx + 100, cy)); window.dispatchEvent(ev('mouseup', cx + 100, cy));
    const w = g.xr[1] - g.xr[0];
    check('navigator drag pans Wave.active.xr (width kept)', g.xr[0] > 4.5e-9 && Math.abs(w - 4e-9) < 1e-15, g.xr);
    const ex = r.left + Wave.navLayout.brush[1];
    Wave.navCv.dispatchEvent(ev('mousedown', ex, cy));
    window.dispatchEvent(ev('mousemove', ex + 60, cy)); window.dispatchEvent(ev('mouseup', ex + 60, cy));
    check('navigator edge drag resizes', g.xr[1] - g.xr[0] > w * 1.05, g.xr);
    const before = g.xr.slice();
    Wave.navCv.dispatchEvent(ev('mousedown', r.left + nl.NL.x0 + 10, cy)); window.dispatchEvent(ev('mouseup', r.left + nl.NL.x0 + 10, cy));
    check('navigator click outside centres the window', g.xr[0] < before[0], [before, g.xr]);
    g.xr = null;
  }
  // ------------------------------------------------------------ calculator: scalar -> measurement row, waveform, error, history
  {
    const nT = Wave.traces.size;
    check('no measurements: panel hidden', Wave.measures.length === 0 && Wave.measEl.classList.contains('hidden'));
    Wave.calc('ymax(v(out))');
    const rows = mRows();
    const want = PM.fmtSI(Math.max(...Wave.traces.get(outId).wave.re), '', 6);
    check('calculator: a scalar result is one measurement row (Value column, the number as the chips showed it)', Wave.measures.length === 1 && rows.length === 1 && !Wave.measEl.classList.contains('hidden') &&
      rows[0].querySelector('td.expr').textContent === 'ymax(v(out))' && rows[0].querySelector('td.val').textContent === want && mHeads().join() === 'Value' && rows[0].querySelector('td.an').textContent === 'Transient',
      [rows.length, rows[0] && rows[0].textContent, mHeads()]);
    check('calculator: the value cell carries the raw number', parseFloat(rows[0].querySelector('td.val').title) === Math.max(...Wave.traces.get(outId).wave.re), rows[0].querySelector('td.val').title);
    check('the calculator row holds only ƒx, the field, Evaluate and the error line', Wave.calcIn.parentElement.children.length === 4, Wave.calcIn.parentElement.children.length);
    // freq of the 10 ns input pulse over 20 ns: two rising edges, a one-point trace in Hz (drawn without errors)
    Wave.calc('freq(v(in))');
    const t1 = [...Wave.traces.values()].pop();
    Wave.drawAll();
    check('calculator: freq(v(in)) of the 100 MHz pulse is a one-point trace at 100 MHz, in Hz', Wave.traces.size === nT + 1 && t1.expr === 'freq(v(in))' && t1.wave.x.length === 1 && Math.abs(t1.wave.re[0] / 1e8 - 1) < 1e-9 && Wave.traceUnit(t1) === 'Hz' && Wave.measures.length === 1, [t1.wave.x.length, t1.wave.re[0], Wave.traceUnit(t1)]);
    Wave.removeTrace(t1.id);
    Wave.calc('v(out)*2');
    check('calculator: waveform added', Wave.traces.size === nT + 1);
    Wave.calc('nosuchfn(v(out))');
    check('calculator: error inline', /unknown function/.test(Wave.calcErrEl.textContent) && !Wave.calcErrEl.classList.contains('hidden'));
    const inp = Wave.calcIn;
    inp.value = ''; inp.focus();
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    check('calculator: history with ↑', inp.value === 'v(out)*2', inp.value);
    inp.blur();
    Wave.removeTrace([...Wave.traces.keys()].pop());
    // five measures: the calculator field keeps its width (the chips squeezed it to about 170 px)
    for (const e of ['ymin(v(out))', 'pp(v(in))', 'average(v(out))', 'rms(v(ring))']) Wave.calc(e);
    const iw = Wave.calcIn.getBoundingClientRect().width;
    R.calcInputWidth = Math.round(iw);
    check('five measures: calculator input >= 400 px wide at 1400 px', Wave.measures.length === 5 && mRows().length === 5 && iw >= 400, [Wave.measures.length, iw, innerWidth]);
    const body = Wave.measEl.querySelector('.body');
    check('five measures: the panel shows all five rows without scrolling', body.scrollHeight <= body.clientHeight + 1, [body.scrollHeight, body.clientHeight]);
    Wave.calc('ymax(v(ring))');
    await sleep(60);     // the panel is rebuilt by the render; the new row is scrolled into view once laid out
    const body6 = Wave.measEl.querySelector('.body'), last = mRows().pop();
    check('six measures: the panel scrolls vertically, the newest row in view', body6.scrollHeight > body6.clientHeight + 1 && body6.scrollTop > 0 && last.offsetTop + last.offsetHeight <= body6.scrollTop + body6.clientHeight + 1, [body6.scrollHeight, body6.clientHeight, body6.scrollTop]);
    // values equal a fresh evaluation
    const ctxT = Expr.plotContext(ds0.plots.tran, ds0.vars || {});
    check('measurement values = Expr.run on the dataset', Wave.measureTable().rows.every((r) => r.cells[0].v === Expr.run(r.m.expr, ctxT)));
    // Edit in Calculator, Delete from the row menu, Clear all
    const r1 = Wave.measureTable().rows[1];
    const realPopup = Menus.popup; let menu = null; Menus.popup = (items) => { menu = items; };
    mRows()[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    Menus.popup = realPopup;
    check('row menu: Copy Value, Copy Expression, Edit in Calculator, Delete, Delete All', menu && ['Copy Value', 'Copy Expression', 'Edit in Calculator', 'Delete', 'Delete All'].every((l) => menu.some((i) => i.label === l)), menu && menu.map((i) => i.label));
    menu.find((i) => i.label === 'Edit in Calculator').action();
    check('Edit in Calculator puts the expression in the field and focuses it', Wave.calcIn.value === r1.m.expr && document.activeElement === Wave.calcIn, Wave.calcIn.value);
    Wave.calcIn.value = ''; Wave.calcIn.blur();
    menu.find((i) => i.label === 'Delete').action();
    check('row menu Delete removes that row', Wave.measures.length === 5 && !Wave.measures.some((m) => m.id === r1.m.id) && mRows().length === 5);
    Wave.measEl.querySelector('.wv-meas-clear').click();
    check('Clear all empties the list and hides the panel', Wave.measures.length === 0 && Wave.measEl.classList.contains('hidden') && !mRows().length);
  }
  // ------------------------------------------------------------ drag a signal from the tree: onto a strip, and below the last strip
  {
    const row = (name) => [...document.querySelectorAll('.tree-row.sig')].find((r) => r.querySelector('.nm').textContent === name);
    const dt = new DataTransfer();
    const L = Wave.lastLayout, n = g.strips.length;
    const s2 = L.strips[2];
    row('v(sw)').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    let [x, y] = cvAt((s2.x0 + s2.x1) / 2, (s2.y0 + s2.y1) / 2);
    Wave.cv.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    Wave.cv.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    const sw1 = [...Wave.traces.keys()].pop();
    check('drop on a strip overlays it', g.strips.length === n && g.strips[2].traces.includes(sw1));
    const st = Wave.lastLayout.strips[2];
    check('a strip with V and A says "mixed units"', /^mixed units: A, V|^mixed units: V, A/.test(st.ax.title), st.ax.title);
    row('v(sw)').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    const last = Wave.lastLayout.strips[Wave.lastLayout.strips.length - 1];
    [x, y] = cvAt((last.x0 + last.x1) / 2, last.y1 + 12);
    Wave.cv.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    Wave.cv.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    check('drop below the last strip makes a new strip', g.strips.length === n + 1);
    Wave.removeTrace([...Wave.traces.keys()].pop());
    Wave.removeTrace(sw1);
  }
  // ------------------------------------------------------------ trace style dialog: slot swatch, width, dash
  {
    const t = Wave.traces.get(outId);
    Wave.styleDialog(t);
    await sleep(150);
    document.querySelectorAll('.modal .wv-swatch')[6].click();
    [...document.querySelectorAll('.modal .seg button')].find((b) => b.textContent === 'bold').click();
    [...document.querySelectorAll('.modal .seg button')].find((b) => b.textContent === 'dotted').click();
    await sleep(200);
    await Host.dev.snapshot('wave', `${OUT}/x_style_dialog.png`); R.shots.push(`${OUT}/x_style_dialog.png`);
    [...document.querySelectorAll('.modal .vs-button')].find((b) => b.textContent === 'OK').click();
    check('style dialog: slot colour, width, dash', Wave.traceColor(t) === PM.PALETTE.dark[6] && t.width === 'bold' && Wave.traceStyle(t) === 'dotted' && t.slot === 3);
    t.cslot = null; t.width = 'normal'; t.style = null;
    Wave.render();
  }
  // ------------------------------------------------------------ programmatic state renders (t_screens style)
  {
    let ok = true;
    try { Wave.cursors = { a: 1.05e-9, b: 1.118e-9 }; Wave.selTrace = [...Wave.traces.keys()][1]; Wave.hoverX = 1.1e-9; Wave.drawAll(); } catch (e) { ok = false; R.errors.push(e.message); }
    check('programmatic cursors/selTrace/hoverX + drawAll', ok && cellText(Wave.selTrace, 'hov') !== '—');
  }
  // ------------------------------------------------------------ redraw time, normal trace
  {
    Wave.cursors = { a: 1.05e-9, b: 3.2e-9 }; Wave.hoverX = 2.1e-9; Wave.selTrace = ring2;
    const t0 = performance.now(); for (let k = 0; k < 20; k++) { Wave.hoverX = 2e-9 + k * 1e-11; Wave.drawAll(); }
    R.timings.tran_hover_redraw_ms = +((performance.now() - t0) / 20).toFixed(2);
  }
  await shot('a_transient_dark');
  { const lc = labelClash(); R.labelsA = lc; check('(a, final) cursor labels: no overlap, label order = dot order', lc.labels >= 4 && !lc.bad.length, lc); }
  // the same in the Light theme
  await Host.setSettings({ themeID: 'lightModern' });
  await sleep(400);
  Wave.cursors = { a: 1.05e-9, b: 3.2e-9 }; Wave.hoverX = 2.1e-9; Wave.selTrace = ring2;
  check('theme switch: light steps', [...Wave.traces.values()].every((t) => Wave.traceColor(t) === PM.slotColor(t.slot, false)) && Wave.traceColor(Wave.traces.get(inId)) === '#257de0');
  await shot('c_transient_light');
  {
    // the hover tooltip needs a real mouse: one synthetic move
    const L = Wave.lastLayout.strips[1];
    const [x, y] = cvAt(L.x0 + 300, (L.y0 + L.y1) / 2);
    Wave.cv.dispatchEvent(ev('mousemove', x, y));
    Wave.drawAll();
    check('hover tooltip shows on mouse move', Wave.tipEl.classList.contains('show') && Wave.tipEl.querySelectorAll('.row').length === 1);
    await shot('c_transient_light_tooltip');
    Wave.cv.dispatchEvent(new MouseEvent('mouseleave', {}));
    check('tooltip hidden when the mouse leaves', !Wave.tipEl.classList.contains('show'));
  }
  R.png = Wave.writePNG(`${OUT}/export_light.png`) || `${OUT}/export_light.png`;
  await Host.setSettings({ themeID: 'darkModern' });
  await sleep(400);

  // ------------------------------------------------------------ 12 traces in one strip: dash encoding
  {
    Wave.load({ datasets: [tran], plot: [], replace: true, title: 'rc_tb' });
    Wave.setOverlay(true);
    const exprs = ['v(in)', 'v(out)', 'v(ring)', 'v(sw)', 'v(in)*0.9', 'v(out)*0.9', 'v(ring)*0.9', 'v(sw)*0.9', 'v(in)*0.8', 'v(out)*0.8', 'v(ring)*0.8', 'v(sw)*0.8'];
    Wave.addTrace(Wave.datasets[0], 'tran', exprs[0], { newStrip: true });
    for (const e of exprs.slice(1)) Wave.addTrace(Wave.datasets[0], 'tran', e, {});
    Wave.setOverlay(false);
    Wave.render();
    const ts = [...Wave.traces.values()];
    check('12 traces in one strip', Wave.active.strips.length === 1 && ts.length === 12);
    check('traces 9-12 dashed, 1-8 solid', ts.every((t, i) => Wave.traceStyle(t) === (i < 8 ? 'solid' : 'dashed')) && Wave.traceColor(ts[8]) === Wave.traceColor(ts[0]), ts.map((t) => Wave.traceStyle(t)));
    Wave.hoverX = 6e-9;
    Wave.selTrace = ts[9].id;
    await shot('d_12_traces');
    await Host.setSettings({ themeID: 'lightModern' });
    await sleep(400);
    Wave.hoverX = 6e-9; Wave.selTrace = ts[9].id;
    await shot('d_12_traces_light');
    await Host.setSettings({ themeID: 'darkModern' });
    await sleep(400);
  }
  // ------------------------------------------------------------ AC: three runs, dB and phase, log x
  {
    Wave.load({ datasets: ['500', '1k', '2k'].map((r) => ({ label: `rc_tb rval=${r}`, dir: `${RAW}/ac_r${r}`, files: ['ac.raw'] })), plot: [{ name: 'gain', expr: 'v(out)', analysis: 'ac' }], replace: true, title: 'rc_tb' });
    Wave.calc('ph(v(out))');
    const ga = Wave.active;
    const bySlot = ga.strips.map((s) => s.traces.map((id) => Wave.traces.get(id).slot));
    check('AC: two strips, run index = slot in both', ga.strips.length === 2 && JSON.stringify(bySlot) === '[[0,1,2],[0,1,2]]', bySlot);
    check('AC: log x', ga.xlog === true);
    check('AC: Run column shown, no Mean/RMS', Wave.tHead.textContent.includes('Run') && !Wave.tHead.textContent.includes('RMS'));
    Wave.cursors = { a: 159.15e6, b: 1e9 };
    Wave.hoverX = 400e6;
    Wave.selTrace = ga.strips[0].traces[1];
    const t = Wave.traces.get(Wave.selTrace);
    const want = PM.fmtVal(PM.valueAt(t.wave.x, Wave.traceY(t), 159.15e6), 'dB', 5);
    Wave.drawAll();
    check('AC: dB readout at A', cellText(t.id, 'a') === want, [cellText(t.id, 'a'), want]);
    const f3 = 1 / (2 * Math.PI * 1e3 * 1e-12);
    check('AC: -3 dB at 1/(2πRC) for R = 1k', Math.abs(PM.valueAt(t.wave.x, Wave.traceY(t), f3) + 3.0103) < 0.01, PM.valueAt(t.wave.x, Wave.traceY(t), f3));
    await shot('b_ac_runs');
    const lc = labelClash();
    R.labelsB = lc;
    check('(b) AC cursor labels: no overlap, label order = dot order', lc.labels >= 10 && lc.groups === 4 && !lc.bad.length, lc);
    // ---- measurements of the three runs: one row, one value per run, headed by the run
    const bwOf = (ds) => Expr.FN.bw(Expr.plotContext(ds.plots.ac, ds.vars || {}).vector('v(out)'));
    Wave.calc('bw(v(out))');
    const row = mRows()[0], cells = row ? mCells(row) : [];
    const heads = mHeads();
    check('AC runs: bw(v(out)) is one row with three value cells', Wave.measures.length === 1 && mRows().length === 1 && cells.length === 3, [mRows().length, cells.length]);
    check('AC runs: the value columns are headed by the runs, all different', JSON.stringify(heads) === '["rval=500","rval=1k","rval=2k"]', heads);
    check('AC runs: each value = Expr.FN.bw on its dataset', Wave.datasets.every((ds, i) => cells[i] && parseFloat(cells[i].title) === bwOf(ds) && cells[i].textContent === PM.fmtSI(bwOf(ds), '', 6)),
      cells.map((c, i) => [c.textContent, c.title, bwOf(Wave.datasets[i])]));
    Wave.calc('bw(v(out))');
    check('AC runs: the same expression again adds no row, its row is highlighted', Wave.measures.length === 1 && mRows().length === 1 && mRows()[0].classList.contains('flash'));
    Wave.calc('bw(v(nosuch))');
    check('an expression that fails on every run: inline error, no row', Wave.measures.length === 1 && /nosuch not in the results/.test(Wave.calcErrEl.textContent) && !Wave.calcErrEl.classList.contains('hidden'), Wave.calcErrEl.textContent);
    mRows()[0].querySelector('td.del button').click();
    check('× removes the row (and the panel with the last one)', Wave.measures.length === 0 && Wave.measEl.classList.contains('hidden'));
    for (const e of ['bw(v(out))', 'bw(v(out), 6)', 'value(ph(v(out)), 1g)', 'xmin(ph(v(out)))']) Wave.calc(e);
    Wave.hoverX = null;
    await shot('h_measurements_ac');
    // ---- the results replaced (as after a new run): the rows stay and are evaluated on the new datasets
    const mBefore = Wave.measures.map((m) => m.id).join();
    Wave.load({ datasets: ['1k', '2k'].map((r) => ({ label: `rc_tb rval=${r}`, dir: `${RAW}/ac_r${r}`, files: ['ac.raw'] })), plot: [{ name: 'gain', expr: 'v(out)', analysis: 'ac' }], replace: true, title: 'rc_tb' });
    const fresh = Wave.measures.map((m) => Wave.datasets.map((ds) => Expr.run(m.expr, Expr.plotContext(ds.plots.ac, ds.vars || {}))));
    const shown = mRows().map((tr) => mCells(tr).map((c) => parseFloat(c.title)));
    check('after load({ replace: true }): the rows are still there', Wave.measures.map((m) => m.id).join() === mBefore && mRows().length === 4 && JSON.stringify(mHeads()) === '["rval=1k","rval=2k"]', mHeads());
    check('after load({ replace: true }): values = a fresh evaluation on the new datasets', JSON.stringify(shown) === JSON.stringify(fresh), { shown, fresh });
    // ---- no dataset of the measure's kind: —
    Wave.load({ datasets: [tran], plot: [{ name: 'ring', expr: 'v(ring)', analysis: 'tran' }], replace: true, title: 'rc_tb' });
    check('no dataset of the analysis: every value is —', mRows().length === 4 && mRows().every((tr) => mCells(tr).every((c) => c.textContent === '—')) && mHeads().join() === 'Value', mRows().map((tr) => tr.textContent));
    // ---- a signal missing in the new datasets: —, the reason in the tooltip
    Wave.calc('ymax(v(ring))');
    const nRing = Wave.measures.length;
    Wave.load({ datasets: [{ label: 'clk', dir: RAW + '/big', files: ['tran.raw'] }], plot: [{ name: 'clk', expr: 'v(clk)', analysis: 'tran' }], replace: true });
    const ringRow = mRows().find((tr) => tr.querySelector('td.expr').textContent === 'ymax(v(ring))');
    const rc = ringRow && mCells(ringRow)[0];
    check('a measure whose signal is missing shows —, the error as tooltip', nRing === 5 && rc && rc.textContent === '—' && /ring not in the results/.test(rc.title), rc && [rc.textContent, rc.title]);
    // ---- fails on one of two datasets: the row is added, that cell shows —
    Wave.clearMeasures();
    Wave.load({ datasets: [tran, { label: 'clk', dir: RAW + '/big', files: ['tran.raw'] }], plot: [], replace: true });
    Wave.calc('ymax(v(out))');
    const pc = mRows()[0] ? mCells(mRows()[0]) : [];
    check('fails on one of two runs: one row, a value and a — with the error as tooltip', Wave.measures.length === 1 && pc.length === 2 && parseFloat(pc[0].title) === Expr.run('ymax(v(out))', Expr.plotContext(Wave.datasets[0].plots.tran)) && pc[1].textContent === '—' && /out not in the results/.test(pc[1].title) && JSON.stringify(mHeads()) === '["rc_tb","clk"]', pc.map((c) => [c.textContent, c.title]));
    Wave.clearMeasures();
  }
  // ------------------------------------------------------------ DC and noise plot without errors
  {
    Wave.load({ datasets: [{ label: 'diode', dir: RAW + '/dc', files: ['dc.raw'] }], plot: [{ name: 'out', expr: 'v(out)', analysis: 'dc' }, { name: 'i', expr: 'i(vin)', analysis: 'dc' }], replace: true });
    check('DC graph', Wave.active.kind === 'dc' && Wave.traces.size === 2);
    await shot('x_dc');
    Wave.load({ datasets: [{ label: 'rc', dir: RAW + '/noise', files: ['noise.raw'] }], plot: [{ name: 'onoise', expr: 'onoise_spectrum', analysis: 'noise' }], replace: false });
    const gn = Wave.graphs.find((x) => x.kind === 'noise');
    check('noise graph: log x and log y, V/√Hz', gn && gn.xlog && gn.strips[0].ylog && Wave.traceUnit(Wave.traces.get(gn.strips[0].traces[0])) === 'V/√Hz');
    Wave.active = gn; Wave.render();
    await shot('x_noise');
  }
  // ------------------------------------------------------------ DC sweep run downwards: x decreases
  {
    Wave.load({ datasets: [{ label: 'diode down', dir: RAW + '/dc_desc', files: ['dc.raw'] }], plot: [{ name: 'out', expr: 'v(out)', analysis: 'dc' }, { name: 'i', expr: 'i(vin)', analysis: 'dc' }], replace: true });
    const gd = Wave.active, ts = [...Wave.traces.values()];
    const x = ts[0].wave.x;
    check('descending fixture: ngspice writes the sweep 1.8 V -> 0', x[0] > x[x.length - 1], [x[0], x[x.length - 1]]);
    Wave.cursors = { a: 0.4321, b: 1.2345 }; Wave.hoverX = 0.777;
    gd.xr = [0.3051, 1.5049];
    Wave.drawAll();
    let ok = true; const det = {};
    for (const t of ts) {
      const xx = t.wave.x, yy = t.wave.re, u = Wave.traceUnit(t);
      const brute = (v) => { for (let i = 0; i < xx.length - 1; i++) if (v <= xx[i] && v >= xx[i + 1]) return yy[i] + (v - xx[i]) / (xx[i + 1] - xx[i]) * (yy[i + 1] - yy[i]); return NaN; };
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < xx.length; i++) if (xx[i] > gd.xr[0] && xx[i] < gd.xr[1]) { mn = Math.min(mn, yy[i]); mx = Math.max(mx, yy[i]); }
      for (const v of gd.xr) { const b = brute(v); mn = Math.min(mn, b); mx = Math.max(mx, b); }
      const want = { a: brute(0.4321), b: brute(1.2345), hov: brute(0.777), min: mn, max: mx };
      det[t.label] = {};
      for (const k of Object.keys(want)) { const got = cellText(t.id, k); det[t.label][k] = [got, PM.fmtVal(want[k], u, 5)]; if (got !== PM.fmtVal(want[k], u, 5)) ok = false; }
      const pc = t._pc;
      if (!pc || pc.pts.length < 20 || !pc.pts.every((v, k) => k % 2 || !k || Number.isNaN(v) || v >= pc.pts[k - 2])) { ok = false; det[t.label].path = 'bad'; }
    }
    check('descending x: readouts, Min/Max and the drawn path equal brute force', ok, det);
    gd.xr = null;
    await shot('x_dc_descending');
  }
  // ------------------------------------------------------------ cursor pills: side by side, never over a tick label
  {
    Wave.load({ datasets: [tran], plot: [{ name: 'in', expr: 'v(in)', analysis: 'tran' }, { name: 'out', expr: 'v(out)', analysis: 'tran' }], replace: true, title: 'rc_tb' });
    const gt = Wave.active;
    gt.xr = [0.9e-9, 1.4e-9];
    Wave.cursors = { a: 1.05e-9, b: 1.1178e-9 }; Wave.hoverX = null; Wave.selTrace = [...Wave.traces.keys()][1];
    Wave.drawAll();
    let pc = pillCheck();
    R.pillsClose = pc;
    check('A = 1.05 ns, B = 1.1178 ns (view 0.9-1.4 ns): pills apart, no tick label under a pill', pc.pills === 2 && pc.ticks >= 3 && !pc.bad.length, pc);
    await shot('x_close_cursors');
    const L0 = Wave.lastLayout.strips[0], X = Wave.mapX(gt, gt.xr, L0);
    Wave.cursors.b = Wave.unmapX(gt, gt.xr, L0, X(Wave.cursors.a) + 3);
    Wave.drawAll();
    pc = pillCheck();
    const xp = Wave.pillRects.filter((p) => p.axis === 'x').sort((p, q) => p.x - q.x);
    const okTouch = xp.length === 2 && Math.abs(xp[0].x + xp[0].w - xp[1].x) < 0.01 && xp[0].txt === PM.fmtVal(Wave.cursors.a, 's', 5) && xp[1].txt === PM.fmtVal(Wave.cursors.b, 's', 5);
    // least squares: both pills moved by the same amount, in opposite directions, from centred on their lines
    const shiftA = xp[0].x + xp[0].w / 2 - X(Wave.cursors.a), shiftB = xp[1].x + xp[1].w / 2 - X(Wave.cursors.b);
    check('A and B 3 px apart: A\'s pill ends where B\'s begins, equal and opposite shifts', okTouch && Math.abs(shiftA + shiftB) < 0.01 && shiftA < 0 && !pc.bad.length, [xp.map((p) => [p.txt, +p.x.toFixed(2), +p.w.toFixed(2)]), shiftA, shiftB, pc]);
    await shot('x_close_cursors_3px');
    gt.xr = null;
  }

  // ============================================================ X-Y (yvsy) graphs
  const xyScreen = (t, i) => { const ll = Wave.lastLayout, L = ll.strips.find((S) => S.s.traces.includes(t.id)); return [Wave.mapX(ll.g, ll.xr, L)(t.wave.x[i]), Wave.mapY(L.s, L.yr, L)(Wave.traceY(t)[i]), L]; };
  const pair = (txt) => (txt || '').split(';').map((q) => parseShown(q));
  {
    // ---- Lissajous: v(b) = cos, v(a) = sin, 1 V, 90° apart -> a circle of radius 1 V
    Wave.load({ datasets: [{ label: 'lis', dir: RAW + '/xy', files: ['tran.raw'] }], plot: [{ name: 'circle', expr: 'yvsy(v(b), v(a))', analysis: 'tran' }], replace: true, title: 'xy' });
    const gx = Wave.active, tc = [...Wave.traces.values()][0];
    check('Lissajous: X-Y tab, analysis kind kept', gx.xy && gx.kind === 'tran' && Wave.graphLabel(gx) === 'X-Y · v(a)' && tc.xy && gx.xunit === 'V' && gx.pname === 'time', [Wave.graphLabel(gx), gx.kind, gx.xunit, gx.pname]);
    Wave.drawAll();
    const red = tc._pc.red;
    let worst = 0;
    for (const i of red.idx) if (i >= 0) worst = Math.max(worst, Math.abs(tc.wave.x[i] ** 2 + tc.wave.re[i] ** 2 - 1));
    for (let i = 0; i < tc.wave.x.length; i++) worst = Math.max(worst, Math.abs(tc.wave.x[i] ** 2 + tc.wave.re[i] ** 2 - 1));
    check('Lissajous: every drawn sample on x² + y² = 1 V²', worst < 1e-9, worst);
    const xr = Wave.xRange(gx), yr = Wave.lastLayout.strips[0].yr, ex = PM.extent(tc.wave.x);
    check('Lissajous: x and y ranges ≈ ±1 V', Math.abs(ex[0] + 1) < 1e-3 && Math.abs(ex[1] - 1) < 1e-3 && xr[0] < -1 && xr[0] > -1.05 && xr[1] > 1 && xr[1] < 1.05 && yr[0] < -1 && yr[0] > -1.15 && yr[1] > 1 && yr[1] < 1.15, [xr, yr]);
    check('X-Y graph: no Mean/RMS columns, pair columns', !Wave.tHead.textContent.includes('Mean') && Wave.tHead.textContent.includes('x ; y'));
    Wave.setOverlay(true); Wave.calc('yvsy(v(c), v(a))'); Wave.setOverlay(false);
    check('overlay a second X-Y curve via the calculator', gx.strips.length === 1 && gx.strips[0].traces.length === 2);
    Wave.cursors = { a: 0.1e-6, b: 0.35e-6 }; Wave.selTrace = tc.id; Wave.hoverX = 0.6e-6;
    Wave.drawAll();
    const pa = pair(cellText(tc.id, 'a')), pb = pair(cellText(tc.id, 'b'));
    const w = 2 * Math.PI * 1e6;
    check('Lissajous: cursor pairs = (sin, cos) at the parameter', Math.abs(pa[0] - Math.sin(w * 0.1e-6)) < 2e-4 && Math.abs(pa[1] - Math.cos(w * 0.1e-6)) < 2e-4 && Math.abs(pb[0] - Math.sin(w * 0.35e-6)) < 2e-4 && Math.abs(pb[1] - Math.cos(w * 0.35e-6)) < 2e-4, [pa, pb]);
    check('X-Y header pills: parameter values', Wave.tPills.a.textContent.includes('100 ns') && Wave.tPills.d.textContent.includes('250 ns') && Wave.tPills.f.textContent.includes('4 MHz'), [Wave.tPills.a.textContent, Wave.tPills.f.textContent]);
    const lx = labelClash();
    check('X-Y: labels overlap neither chips nor each other', !lx.bad.length, lx);
    await shot('xy_a_lissajous');
    { const pc = pillCheck(); R.pillsXY = pc; check('X-Y Lissajous: x and y pills apart, no tick label under a pill', pc.pills >= 4 && !pc.bad.length, pc); }
    // hover: a synthetic mouse move snaps to the nearest sample (brute force over all samples of the strip)
    {
      const [sx0, sy0] = xyScreen(tc, 1234);
      // MouseEvent coordinates are whole pixels: the brute force uses the position the viewer actually receives
      const [cx, cy] = cvAt(sx0 + 3, sy0 - 2).map(Math.round), rc = Wave.cv.getBoundingClientRect();
      const sx = cx - rc.left - 3, sy = cy - rc.top + 2;
      Wave.cv.dispatchEvent(ev('mousemove', cx, cy));
      const ll = Wave.lastLayout, L = ll.strips[0], X = Wave.mapX(ll.g, ll.xr, L), Y = Wave.mapY(L.s, L.yr, L);
      let bi = null, bd = Infinity;
      for (const id of L.s.traces) { const t = Wave.traces.get(id); for (let i = 0; i < t.wave.x.length; i++) { const d = Math.hypot(X(t.wave.x[i]) - (sx + 3), Y(Wave.traceY(t)[i]) - (sy - 2)); if (d < bd) { bd = d; bi = [id, i]; } } }
      // (the circle is drawn twice, so two samples can be equally near: compare the distance, then the parameter of the pick)
      const hp = Wave.hoverPt, th = hp && Wave.traces.get(hp.id), dh = hp ? Math.hypot(X(th.wave.x[hp.i]) - (sx + 3), Y(Wave.traceY(th)[hp.i]) - (sy - 2)) : Infinity;
      check('hover snaps to the nearest sample (brute force)', hp && Math.abs(dh - bd) < 1e-6 && Wave.hoverX === th.wave.p[hp.i], [hp, dh, bi, bd]);
      check('X-Y tooltip: parameter, then x ; y', Wave.tipEl.classList.contains('show') && /^time /.test(Wave.tipEl.querySelector('.tx').textContent) && Wave.tipEl.querySelectorAll('.row').length === 2);
      const t0 = performance.now(); for (let k = 0; k < 20; k++) { const [qx, qy] = cvAt(sx + k, sy - 2); Wave.cv.dispatchEvent(ev('mousemove', qx, qy)); Wave.drawAll(); }
      R.timings.xy_lissajous_hover_ms = +((performance.now() - t0) / 20).toFixed(2);
      Wave.cv.dispatchEvent(new MouseEvent('mouseleave', {}));
    }
    // display name keeps the literals as written; the unit is seen through clip()
    {
      Wave.calc('yvsy(v(b), clip(v(a), 20n, 50n))');
      const gc = Wave.graphs.find((x) => x.xy && x.xname === 'clip(v(a), 20n, 50n)');
      check('X-Y tab named with the literals as written, unit through clip()', gc && Wave.graphLabel(gc) === 'X-Y · clip(v(a), 20n, 50n)' && gc.xunit === 'V' && Wave.lastLayout.xax.title === 'voltage clip(v(a), 20n, 50n) (mV)', [gc && Wave.graphLabel(gc), gc && gc.xunit, Wave.lastLayout.xax.title]);
      Wave.cursors = { a: 25e-9, b: 45e-9 }; Wave.selTrace = gc && Wave.graphTraces(gc)[0].id; Wave.hoverX = null;
      await shot('xy_g_clip_name');
      const tcl = Wave.graphTraces(gc)[0];
      check('V/V chord slope printed as a plain ratio', / · -?[\d.]+$/.test(cellText(tcl.id, 'd')), cellText(tcl.id, 'd'));
      Wave.active = gx; Wave.cursors = { a: 0.1e-6, b: 0.35e-6 }; Wave.selTrace = tc.id; Wave.render();
    }
    // drag cursor A along the curve: its parameter follows the drag on a monotone stretch
    {
      Wave.hoverX = null; Wave.drawAll();
      const m = Wave.xyMarkers.find((q) => q.k === 'a' && q.id === tc.id);
      const [x0, y0] = cvAt(m.sx, m.sy);
      Wave.cv.dispatchEvent(ev('mousedown', x0, y0));
      const pars = [];
      const p = tc.wave.p;
      const i0 = PM.lowerBound(p, 0.1e-6);
      for (let k = 1; k <= 6; k++) { const [sx, sy] = xyScreen(tc, i0 + k * 12); const [qx, qy] = cvAt(sx + 1, sy + 1); window.dispatchEvent(ev('mousemove', qx, qy)); pars.push(Wave.cursors.a); }
      window.dispatchEvent(ev('mouseup', x0, y0));
      check('drag of cursor A along the curve: parameter increases with the drag', pars.every((v, k) => v > (k ? pars[k - 1] : 0.1e-6)) && Math.abs(pars[5] - p[i0 + 72]) < 3e-9, pars);
    }
  }
  {
    // ---- Nyquist of the RC low-pass, three R runs, through Wave.load (the Analysis-window path)
    Wave.load({ datasets: ['500', '1k', '2k'].map((r) => ({ label: `rc_tb rval=${r}`, dir: `${RAW}/ac_r${r}`, files: ['ac.raw'] })), plot: [{ name: 'nyquist', expr: 'yvsy(imag(v(out)), real(v(out)))', analysis: 'ac' }], replace: true, title: 'rc_tb' });
    const gn = Wave.active, ts = [...Wave.traces.values()];
    check('Wave.load: a yvsy output lands in an X-Y graph, run index = slot', gn.xy && Wave.graphLabel(gn) === 'X-Y · real(v(out))' && Wave.graphs.length === 1 && JSON.stringify(ts.map((t) => t.slot)) === '[0,1,2]' && gn.kind === 'ac' && gn.pname === 'frequency', [Wave.graphLabel(gn), ts.map((t) => t.slot)]);
    const t1k = ts[1];
    let worst = 0;
    for (let i = 0; i < t1k.wave.x.length; i++) worst = Math.max(worst, Math.abs((t1k.wave.x[i] - 0.5) ** 2 + t1k.wave.re[i] ** 2 - 0.25));
    check('Nyquist (R = 1 kΩ): points on (x − 0.5)² + y² = 0.25', worst < 1e-3, worst);
    Wave.cursors = { a: 159.15e6, b: null }; Wave.selTrace = t1k.id; Wave.hoverX = 600e6;
    Wave.drawAll();
    const pa = pair(cellText(t1k.id, 'a'));
    check('Nyquist: cursor at 159.15 MHz reads x = 0.5, y = −0.5', Math.abs(pa[0] - 0.5) < 1e-3 && Math.abs(pa[1] + 0.5) < 1e-3, [cellText(t1k.id, 'a'), pa]);
    check('X-Y: the A pill is the parameter (frequency)', Wave.tPills.a.textContent.includes('159.15 MHz'), Wave.tPills.a.textContent);
    await shot('xy_b_nyquist');
    await Host.setSettings({ themeID: 'lightModern' });
    await sleep(400);
    Wave.cursors = { a: 159.15e6, b: 400e6 }; Wave.selTrace = t1k.id; Wave.hoverX = 600e6;
    await shot('xy_e_nyquist_light');
    await Host.setSettings({ themeID: 'darkModern' });
    await sleep(400);
    // "Plot Against…" for all runs: each run keeps its colour slot
    Wave.load({ datasets: ['500', '1k', '2k'].map((r) => ({ label: `rc_tb rval=${r}`, dir: `${RAW}/ac_r${r}`, files: ['ac.raw'] })), plot: [{ name: 'gain', expr: 'v(out)', analysis: 'ac' }], replace: true, title: 'rc_tb' });
    const gr = [...Wave.traces.values()];
    const dlg = Wave.plotAgainstDialog(gr[1]);
    check('Plot Against…: "for all runs" offered for a multi-run output', !!dlg.all && dlg.all.checked);
    dlg.expr.value = 'v(in)'; dlg.ok();
    const xyG = Wave.graphs.find((x) => x.xy);
    const xs = xyG ? Wave.graphTraces(xyG) : [];
    check('Plot Against… for all runs: 3 X-Y traces, run slots kept', xyG && xs.length === 3 && JSON.stringify(xs.map((t) => t.slot)) === '[0,1,2]' && xs.every((t) => t.expr === 'yvsy(v(out), v(in))') && Wave.graphs.find((x) => !x.xy).strips[0].traces.length === 3, xs.map((t) => [t.expr, t.slot]));
  }
  {
    // ---- transient: v(out) against v(in), linked cursor, dialog / tree / calculator paths
    Wave.load({ datasets: [tran], plot: [{ name: 'in', expr: 'v(in)', analysis: 'tran' }, { name: 'out', expr: 'v(out)', analysis: 'tran' }], replace: true, title: 'rc_tb' });
    const gt = Wave.active, dsT = Wave.datasets[0];
    const tOut = [...Wave.traces.values()].find((t) => t.label === 'out');
    const dlg = Wave.plotAgainstDialog(tOut);
    dlg.filt.value = 'in'; dlg.fill();
    [...dlg.list.querySelectorAll('.pick-row')].find((r) => r.firstChild.textContent === 'v(in)').click();
    await sleep(150);
    await Host.dev.snapshot('wave', `${OUT}/xy_d_plot_against_dialog.png`); R.shots.push(`${OUT}/xy_d_plot_against_dialog.png`);
    check('dialog: list filter and pick fill the expression', dlg.expr.value === 'v(in)' && !dlg.all && dlg.list.querySelectorAll('.pick-row').length >= 1);
    dlg.ok();
    const gxy = Wave.graphs.find((x) => x.xy && x.xname === 'v(in)');
    const txy = gxy && Wave.graphTraces(gxy)[0];
    check('Plot Against… -> X-Y graph "X-Y · v(in)"; the transient graph keeps its traces', gxy && txy.expr === 'yvsy(v(out), v(in))' && txy.label === 'out vs v(in)' && Wave.graphTraces(gt).length === 2 && !gt.xy, txy && txy.expr);
    // the shared cursor: set in the transient graph, the same instant on the X-Y curve
    Wave.active = gt; Wave.render();
    Wave.cursors = { a: 3.3e-9, b: 6.1e-9 }; Wave.selTrace = tOut.id; Wave.hoverX = null;
    await shot('xy_c1_transient_cursor');
    Wave.active = gxy; Wave.selTrace = txy.id; Wave.render();
    const vin = Wave.graphTraces(gt).find((t) => t.label === 'in');
    const want = PM.fmtPair(PM.valueAt(vin.wave.x, vin.wave.re, 3.3e-9), 'V', PM.valueAt(tOut.wave.x, tOut.wave.re, 3.3e-9), 'V');
    check('cursor A set in the transient graph marks the same instant on the X-Y curve', cellText(txy.id, 'a') === want, [cellText(txy.id, 'a'), want]);
    const slope = (PM.valueAt(tOut.wave.x, tOut.wave.re, 6.1e-9) - PM.valueAt(tOut.wave.x, tOut.wave.re, 3.3e-9)) / (PM.valueAt(vin.wave.x, vin.wave.re, 6.1e-9) - PM.valueAt(vin.wave.x, vin.wave.re, 3.3e-9));
    check('Δ cell: Δx ; Δy and the chord slope (V/V as a ratio)', cellText(txy.id, 'd').endsWith(' · ' + PM.fmtSlope(slope, 1, 'V', 'V')) && !/ m$/.test(cellText(txy.id, 'd')), [cellText(txy.id, 'd'), slope]);
    await shot('xy_c2_xy_cursor');
    // tree: "Plot Selected Trace Against This" (needs a selected trace of the same dataset/analysis)
    Wave.selTrace = null;
    check('tree item disabled without a selected trace', Wave.treeXYItem(dsT, 'tran', 'v(sw)').enabled === false);
    Wave.selTrace = tOut.id;
    const it = Wave.treeXYItem(dsT, 'tran', 'v(sw)');
    it.action();
    const gsw = Wave.graphs.find((x) => x.xy && x.xname === 'v(sw)');
    check('tree: Plot Selected Trace Against This -> X-Y · v(sw)', it.enabled && gsw && Wave.graphTraces(gsw)[0].expr === 'yvsy(v(out), v(sw))');
    const d2 = Wave.useAsXDialog(dsT, 'tran', 'v(in)');
    d2.expr.value = 'v(ring)'; d2.ok();
    check('tree: Use as X for New X-Y Plot… -> joins X-Y · v(in)', Wave.graphTraces(gxy).some((t) => t.expr === 'yvsy(v(ring), v(in))') && Wave.active === gxy);
    // an ordinary trace still goes to the transient graph, even when the X-Y graph is active
    Wave.plotVector(dsT, 'tran', 'v(sw)');
    const last = [...Wave.traces.values()].pop();
    check('an ordinary trace goes to the transient graph', Wave.graphOf(last.id) === gt && !last.xy);
    Wave.active = gxy; Wave.render();
    Wave.calc('yvsy(v(out), v(in))*2');
    const t2 = [...Wave.traces.values()].pop();
    check('calculator: yvsy(...)*2 stays X-Y', t2.xy && Wave.graphOf(t2.id) === gxy && t2.wave.re[100] === 2 * tOut.wave.re[100]);
    Wave.calc('cross(yvsy(v(out), v(in)), 0.5)');
    check('calculator: cross(yvsy(...)) shows the inline error', /cross: not defined for an X-Y waveform \(apply it before yvsy\)/.test(Wave.calcErrEl.textContent) && !Wave.calcErrEl.classList.contains('hidden'), Wave.calcErrEl.textContent);
    // CSV: parameter, x, y columns in sample order
    const csv = Wave.csvText(gxy).trim().split('\n');
    const head = csv[0].split(','), first = csv[1].split(',').map(Number), lastRow = csv[csv.length - 1].split(',').map(Number);
    const n = txy.wave.x.length;
    check('CSV of an X-Y trace: parameter, x, y columns, first/last rows', head[0] === '"time (out vs v(in))"' && head[1] === '"v(in) (out vs v(in))"' && head[2] === '"out vs v(in)"' &&
      first[0] === txy.wave.p[0] && first[1] === txy.wave.x[0] && first[2] === txy.wave.re[0] && csv.length === n + 1 && lastRow[0] === txy.wave.p[n - 1] && lastRow[1] === txy.wave.x[n - 1] && lastRow[2] === txy.wave.re[n - 1], [head.slice(0, 3), first.slice(0, 3)]);
    // zoom box, fit and history in the X-Y graph
    const L = Wave.lastLayout.strips[0];
    dragCanvas([L.x0 + 200, L.y0 + 70], [L.x0 + 420, L.y0 + 170]);
    const z = gxy.xr && gxy.xr.slice();
    Wave.fit();
    check('X-Y: zoom box, fit, previous zoom', z && gxy.xr === null && (Wave.prevZoom(), gxy.xr && gxy.xr[0] === z[0]), z);
    Wave.fit();
  }
  {
    // ---- 200k-point X-Y curve: cold and hover redraw
    Wave.load({ datasets: [{ label: 'clk', dir: RAW + '/big', files: ['tran.raw'] }], plot: [{ name: 'ck2 vs clk', expr: 'yvsy(v(ck2), v(clk))', analysis: 'tran' }], replace: true });
    const gb = Wave.active, tb = [...Wave.traces.values()][0];
    R.timings.xy_big_points = tb.wave.x.length;
    const time = (f, k = 10) => { const t0 = performance.now(); for (let i = 0; i < k; i++) f(i); return +((performance.now() - t0) / k).toFixed(2); };
    R.timings.xy_big_cold_ms = time(() => { tb._pc = null; for (const s of gb.strips) s._yc = null; Wave.drawAll(); });
    Wave.drawAll();
    R.timings.xy_big_reduced_points = tb._pc.red.idx.length;
    const L = Wave.lastLayout.strips[0];
    R.timings.xy_big_hover_ms = time((i) => { const [qx, qy] = cvAt(L.x0 + 100 + i * 37, L.y0 + 40 + i * 13); Wave.cv.dispatchEvent(ev('mousemove', qx, qy)); Wave.drawAll(); }, 20);
    check('200k X-Y: hover redraw does not scale with the sample count (< 10 ms)', R.timings.xy_big_hover_ms < 10, R.timings.xy_big_hover_ms);
    Wave.cv.dispatchEvent(new MouseEvent('mouseleave', {}));
  }

  // ------------------------------------------------------------ >= 100k points: redraw time zoomed out and in
  {
    Wave.load({ datasets: [{ label: 'clk', dir: RAW + '/big', files: ['tran.raw'] }], plot: [{ name: 'clk', expr: 'v(clk)', analysis: 'tran' }, { name: 'ck2', expr: 'v(ck2)', analysis: 'tran' }], replace: true });
    const gb = Wave.active;
    const n = Wave.traces.get([...Wave.traces.keys()][0]).wave.x.length;
    R.timings.big_points = n;
    check('big trace has >= 100k points', n >= 100000, n);
    const time = (f, k = 10) => { const t0 = performance.now(); for (let i = 0; i < k; i++) f(i); return +((performance.now() - t0) / k).toFixed(2); };
    const cold = () => { for (const t of Wave.traces.values()) t._pc = null; Wave.statCache.clear(); for (const s of gb.strips) s._yc = null; Wave.navCache = null; };
    R.timings.big_zoomed_out_cold_ms = time(() => { cold(); Wave.drawAll(); });
    R.timings.big_zoomed_out_hover_ms = time((i) => { Wave.hoverX = 1e-9 + i * 1e-10; Wave.drawAll(); });
    Wave.hoverX = 10.03e-9;
    await shot('g_big_zoomed_out');
    gb.xr = [10e-9, 10.5e-9];
    R.timings.big_zoomed_in_cold_ms = time(() => { cold(); Wave.drawAll(); });
    R.timings.big_zoomed_in_hover_ms = time((i) => { Wave.hoverX = 10.1e-9 + i * 1e-11; Wave.drawAll(); });
    Wave.hoverX = 10.13e-9;
    Wave.showPoints = true;
    gb.xr = [10e-9, 10.06e-9];
    await shot('g_big_zoomed_in');
    Wave.showPoints = false;
    // the decimated path keeps the full swing at full zoom-out
    gb.xr = null; Wave.drawAll();
    const pc = Wave.traces.get([...Wave.traces.keys()][0])._pc;
    let ymin = Infinity, ymax = -Infinity;
    for (let k = 1; k < pc.pts.length; k += 2) { ymin = Math.min(ymin, pc.pts[k]); ymax = Math.max(ymax, pc.pts[k]); }
    const L = Wave.lastLayout.strips[0], Y = Wave.mapY(L.s, L.yr, L);
    check('decimated path spans the full 0..1 V swing', Math.abs(ymin - Y(1)) < 0.6 && Math.abs(ymax - Y(0)) < 0.6, [ymin, ymax, Y(1), Y(0)]);
    check('decimated path is bounded (<= 4 points per column)', pc.pts.length / 2 <= (L.x1 - L.x0) * (window.devicePixelRatio || 1) * 4 + 16, pc.pts.length / 2);
    // freq of the 5 GHz clock: a trace in the Transient graph, in Hz, one point per cycle
    const nG = Wave.graphs.length;
    Wave.calc('freq(v(clk))');
    const tf = [...Wave.traces.values()].pop();
    const gf = Wave.graphOf(tf.id);
    let worst = 0;
    for (const v of tf.wave.re) worst = Math.max(worst, Math.abs(v / 5e9 - 1));
    Wave.drawAll();
    const Lf = Wave.lastLayout.strips.find((S) => S.s.traces.includes(tf.id));
    check('freq(v(clk)): a trace in the Transient graph, within 1 % of 5 GHz, unit Hz, axis "frequency (GHz)"', tf.expr === 'freq(v(clk))' && gf === gb && !gf.xy && gf.kind === 'tran' && Wave.graphs.length === nG &&
      tf.wave.x.length >= 90 && worst < 0.01 && Wave.traceUnit(tf) === 'Hz' && Lf && /^frequency \(GHz\)$/.test(Lf.ax.title), { n: tf.wave.x.length, worst, unit: Wave.traceUnit(tf), title: Lf && Lf.ax.title });
    check('freq(v(clk)) adds no measurement', Wave.measures.length === 0);
  }
  R.errors = R.errors.filter(Boolean);
  if (R.errors.length) { R.pass = false; R.failed.push('console errors'); }
  console.error = origErr;
  return R;
})();
