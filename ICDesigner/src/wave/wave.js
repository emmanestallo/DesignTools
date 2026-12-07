'use strict';
/* global Host, h, icon, clear, applyTheme, drawColors, currentTheme, titleBar, Menus, modal, toast, splitter, store,
   keyName, isTyping, Raw, Touchstone, Expr, Draw, PlotMath */
// Waveform viewer: results tree, graphs with strips of traces, cursors, trace table, navigator and calculator.
// A graph has an analysis kind (the dataset plot its expressions are evaluated on: tran/ac/dc/...) and is either an
// ordinary graph (one per kind, x = the sweep) or an X-Y graph (yvsy waveforms; one per kind and abscissa name,
// drawn in sample order, cursors and hover are values of the sweep parameter). Pure math (ticks, axis labels, statistics, decimation, colour slots) is in plotmath.js.

const PM = PlotMath;
const KIND_LABEL = { tran: 'Transient', ac: 'AC', dc: 'DC', noise: 'Noise', noiseint: 'Noise (integrated)', op: 'Operating point', sp: 'S-Parameters', nf: 'Noise figure',
  tf: 'Transfer function', pz: 'Pole-zero', sens: 'Sensitivity' };
const TOUCHSTONE = /\.s\d+p$/i;
const XUNIT = { time: 's', frequency: 'Hz', temp: '°C' };
const WIDTH = { thin: 1, normal: 1.5, bold: 2.5 };
// calculator functions (ƒx menu): [group, name, signature, what]; only names present in Expr.FN are offered
const FUNCS = [
  ['Signals', 'v', 'v(node) · v(a, b)', 'node voltage / difference'], ['Signals', 'i', 'i(source)', 'branch current'],
  ['Signals', 'vdb', 'vdb(node)', 'voltage in dB20'], ['Signals', 'vp', 'vp(node)', 'voltage phase (°)'],
  ['Waveform', 'db20', 'db20(w)', '20·log10|w|'], ['Waveform', 'db10', 'db10(w)', '10·log10|w|'], ['Waveform', 'mag', 'mag(w)', '|w|'],
  ['Waveform', 'abs', 'abs(w)', '|w|'], ['Waveform', 'ph', 'ph(w)', 'phase (°), unwrapped'], ['Waveform', 'real', 'real(w)', 'real part'],
  ['Waveform', 'imag', 'imag(w)', 'imaginary part'], ['Waveform', 'deriv', 'deriv(w)', 'dw/dx'], ['Waveform', 'integ', 'integ(w)', '∫w dx'],
  ['Waveform', 'sqrt', 'sqrt(w)', 'square root'], ['Waveform', 'log10', 'log10(w)', 'log10'], ['Waveform', 'ln', 'ln(w)', 'natural log'],
  ['Waveform', 'exp', 'exp(w)', 'e^w'], ['Waveform', 'clip', 'clip(w, x1, x2)', 'part of w between x1 and x2'],
  ['Waveform', 'freq', 'freq(w, edge="rise")', 'frequency of each cycle against time'], ['Waveform', 'period', 'period(w, edge="rise")', 'period of each cycle against time'],
  ['Waveform', 'duty', 'duty(w)', 'duty cycle of each cycle (%)'],
  ['Measure', 'ymax', 'ymax(w)', 'maximum'], ['Measure', 'ymin', 'ymin(w)', 'minimum'], ['Measure', 'xmax', 'xmax(w)', 'x at the maximum'],
  ['Measure', 'xmin', 'xmin(w)', 'x at the minimum'], ['Measure', 'pp', 'pp(w)', 'peak to peak'], ['Measure', 'average', 'average(w)', 'mean over x'],
  ['Measure', 'rms', 'rms(w)', 'rms over x'], ['Measure', 'value', 'value(w, x)', 'w at x'],
  ['Measure', 'cross', 'cross(w, level, n=1, "rise"|"fall"|"either")', 'x of the n-th crossing'],
  ['Measure', 'risetime', 'risetime(w, lo, hi)', 'lo → hi rise time'], ['Measure', 'falltime', 'falltime(w, hi, lo)', 'hi → lo fall time'],
  ['Measure', 'slewrate', 'slewrate(w, lo, hi)', '(hi − lo)/risetime'], ['Measure', 'frequency', 'frequency(w)', 'average frequency (cycles/time)'],
  ['Measure', 'overshoot', 'overshoot(w)', 'overshoot (%)'], ['Measure', 'settling', 'settling(w, tol%)', 'settling time'],
  ['Measure', 'initial', 'initial(w)', 'first value'], ['Measure', 'final', 'final(w)', 'last value'],
  ['Measure', 'bw', 'bw(w, db=3)', '−db bandwidth'], ['Measure', 'ugf', 'ugf(w)', 'unity-gain frequency'], ['Measure', 'pm', 'pm(w)', 'phase margin (°)'],
  ['Measure', 'gm', 'gm(w)', 'gain margin (dB)'], ['Measure', 'min', 'min(a, b)', 'smaller number'], ['Measure', 'max', 'max(a, b)', 'larger number'],
  ['X-Y', 'yvsy', 'yvsy(y, x)', 'y against x over the same sweep (X-Y graph); complex operands enter as |w|, Nyquist: yvsy(imag(w), real(w))'],
];

// colour helpers (theme hex tokens -> canvas colours)
const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const mix = (a, b, t) => { const p = rgbOf(a), q = rgbOf(b); return `rgb(${p.map((v, i) => Math.round(q[i] + (v - q[i]) * t)).join(',')})`; };
const alpha = (hex, a) => `rgba(${rgbOf(hex).join(',')},${a})`;

// the run part of a dataset label "<cell> <run>" (the analysis window's runs); a one-word label as it is ("EM", "model")
const runTag = (l) => (/\s/.test(l) ? l.split(' ').slice(1).join(' ') : l);
// MEASUREMENTS model: measures [{ id, expr, kind }] and datasets -> { cols, rows }. One column per dataset that has the
// analysis of at least one measure (headed by its run, "Value" when there is one column; a single "Value" column when no
// dataset has any); one row per measure with a cell per column: { v } the number, { err } why there is none (no analysis
// of the measure's kind in that dataset, or the evaluation failed). value(m, ds) returns the number or throws.
function measureTable(measures, datasets, value) {
  const kinds = new Set(measures.map((m) => m.kind));
  const dss = datasets.filter((d) => Object.keys(d.plots).some((k) => kinds.has(k)));
  const cols = dss.length ? dss.map((d) => ({ ds: d, head: dss.length > 1 ? runTag(d.label) : 'Value', title: d.label })) : [{ ds: null, head: 'Value', title: 'no results' }];
  const rows = measures.map((m) => ({ m, cells: cols.map((c) => {
    if (!c.ds || !c.ds.plots[m.kind]) return { err: `${c.ds ? c.ds.label : 'The results'}: no ${KIND_LABEL[m.kind] || m.kind} results` };
    try { return { v: value(m, c.ds) }; } catch (e) { return { err: e.message }; }
  }) }));
  return { cols, rows };
}

const Wave = {
  datasets: [],   // { id, label, dir, plots: { kind: plot }, vars }
  graphs: [],     // { id, kind, xy, xname, xunit, pname, strips: [{ id, traces: [ids], ylog, yr, h }], xr, xlog, hist: [] }
  traces: new Map(),
  active: null,
  selTrace: null,
  cursors: { a: null, b: null },
  hoverX: null,
  overlay: store.get('wv.overlay', false),
  showGrid: store.get('wv.grid', true),
  showPoints: store.get('wv.points', false),
  showTable: store.get('wv.table', true),
  showNav: store.get('wv.nav', true),
  tableH: store.get('wv.tableH', 190),
  showInternal: false,
  treeW: store.get('wv.treeW', 270),
  calcHist: store.get('wv.calcHist', []),
  measures: [],   // numbers of the calculator: { id, expr, kind }; their values are evaluated on the datasets (measureValue)
  mVals: new Map(),   // measureValue cache, `${measure id}|${dataset id}` -> { v } | { err }; cleared when the datasets change
  seq: 1,

  init() {
    applyTheme();
    this.root = document.getElementById('app');
    this.render();
    const a = Host.launch.args || {};
    if (a.load) this.load(a.load);
    if (a.files) for (const f of a.files) this.openFile(f);
    Host.on('open-args', (x) => { if (x.load) this.load(x.load); if (x.files) for (const f of x.files) this.openFile(f); Host.focus(); });
    Host.on('settings-changed', () => { applyTheme(); this.navCache = null; this.render(); });
    Host.on('close-requested', () => Host.closeConfirmed());
    document.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => { this.fitPanels(); this.requestDraw(); });
  },
  // small windows: the tree and the trace table give up space so the plot keeps at least about half the height
  fitPanels() {
    if (this.treeEl) this.treeEl.style.width = Math.round(Math.min(this.treeW, Math.max(160, window.innerWidth * 0.3))) + 'px';
    const ch = this.centerEl ? this.centerEl.clientHeight || window.innerHeight : window.innerHeight;
    this.sizeMeasures();
    const mh = this.measEl && this.measEl.isConnected ? this.measEl.offsetHeight : 0;
    if (this.tableEl) this.tableEl.style.height = Math.round(Math.max(56, Math.min(this.tableH, ch * 0.3, ch - 330 - mh))) + 'px';
  },

  // ------------------------------------------------------------ data
  addDataset(label, dir, files, vars = {}) {
    const plots = {};
    for (const f of files) {
      const p = Host.path.isAbsolute(f) ? f : Host.path.join(dir, f);
      const u8 = Host.fs.readBinary(p);
      if (!u8) continue;
      try {
        const ts = TOUCHSTONE.test(p);
        const pls = ts ? [Touchstone.toPlot(Touchstone.parse(new TextDecoder().decode(u8), { name: p }), { title: Host.path.basename(p) })] : Raw.parse(u8);
        if (ts) for (const pl of pls) pl.touchstone = true;
        for (const pl of pls) { const k = Raw.kind(pl); if (!plots[k]) plots[k] = pl; else plots[k + '_' + Object.keys(plots).length] = pl; }
      } catch (e) { toast(`cannot read ${f}: ${e.message}`, 'error'); }
    }
    const ds = { id: 'd' + this.seq++, label, dir, plots, vars };
    this.datasets.push(ds);
    this.mVals.clear();
    return ds;
  },
  openFile(f) {
    const ds = this.addDataset(Host.path.basename(f), Host.path.dirname(f), [f]);
    const k = Object.keys(ds.plots).find((x) => x !== 'op');
    if (k === 'sp') this.plotTouchstone(ds);
    else if (k) {
      const p = ds.plots[k];
      const sigs = p.vars.slice(1).filter((v) => !/[.#]/.test(v.name) || /branch/.test(v.name)).slice(0, 4);
      for (const v of sigs) this.addTrace(ds, k, this.exprOf(v.name), { newStrip: true });
    }
    this.render();
  },
  // Touchstone defaults: dB20 of the S-parameters in one strip (at most 16; above 4 ports the first row and column),
  // then the inductor quantities (1-port l, q; 2-port ldiff, qdiff) each in its own strip
  plotTouchstone(ds) {
    const p = ds.plots.sp, has = new Set(p.vars.map((v) => v.name));
    const sv = p.vars.filter((v) => v.type === 'sparam').map((v) => v.name);
    const N = Math.round(Math.sqrt(sv.length));
    const pick = N <= 4 ? sv : sv.filter((nm, i) => Math.floor(i / N) === 0 || i % N === 0);
    let strip = null;
    for (const nm of pick.slice(0, 16)) {
      const id = this.addTrace(ds, 'sp', `db20(${nm})`, { newStrip: !strip, strip });
      if (id && !strip) strip = this.stripOf(id);
    }
    for (const nm of ['l', 'q', 'ldiff', 'qdiff']) if (has.has(nm)) this.addTrace(ds, 'sp', nm, { newStrip: true });
  },
  // from the analysis window: { datasets: [{ label, dir, files }], plot: [{ name, expr, analysis }], replace, vars, title }
  // the measurements stay and are evaluated on the new datasets
  load(m) {
    if (m.replace) this.clearAll(false, true);
    const dss = m.datasets.map((d) => this.addDataset(d.label, d.dir, d.files, m.vars || {}));
    const multi = dss.length > 1;
    for (const o of m.plot || []) {
      let strip = null;
      dss.forEach((ds, i) => {
        if (!ds.plots[o.analysis]) return;
        const id = this.addTrace(ds, o.analysis, o.expr, { label: multi ? `${o.name} ${runTag(ds.label)}` : o.name, newStrip: !strip, strip, slot: multi ? i : null });
        if (id && !strip) strip = this.stripOf(id);
      });
    }
    if (this.graphs.length && (!this.active || !this.graphs.includes(this.active))) this.active = this.graphs[0];
    if (m.title) { this.docTitle = m.title; Host.setTitle(`Waveforms — ${m.title}`); }
    this.render();
  },
  // File › Clear All also removes the measurements; replacing the results (load with replace) keeps them
  clearAll(rerender = true, keepMeasures = false) {
    this.datasets = [];
    this.mVals.clear();
    if (!keepMeasures) this.measures = [];
    this.graphs = [];
    this.traces.clear();
    this.active = null;
    this.curStrip = null;
    this.selTrace = null;
    this.cursors = { a: null, b: null };
    this.hoverX = null;
    this.hoverPx = null;
    this.statCache = new Map();
    this.navCache = null;
    if (rerender) this.render();
  },
  exprOf(name) { return /^[vi]\(/.test(name) ? name : /#branch$/.test(name) ? `i(${name.replace(/#branch$/, '')})` : name; },

  // the graph for waveforms of an analysis kind: ordinary (xy == null) or X-Y with the abscissa named xy
  // sweep: { xname, touchstone } of the trace's plot: an ordinary graph holds one abscissa (a small-signal result against
  // frequency and one against a swept bias are two graphs); log x for frequency sweeps of simulations (Touchstone files
  // stay linear), linear for a swept bias or temperature
  graphFor(kind, xy = null, create = true, sweep = null) {
    const xn = sweep && sweep.xname ? sweep.xname : null;
    const match = (x) => x.kind === kind && (xy == null ? !x.xy && (!x.xn || !xn || x.xn === xn) : x.xy && x.xname === xy.xname);
    let g = this.active && this.graphs.includes(this.active) && match(this.active) ? this.active : this.graphs.find(match);
    if (!g && create) {
      const flog = ['ac', 'noise', 'nf', 'sp', 'sens'].includes(kind) && (xn == null ? kind !== 'sp' : xn === 'frequency') && !(sweep && sweep.touchstone);
      g = xy ? { id: 'g' + this.seq++, kind, xy: true, xname: xy.xname, xunit: xy.xunit, pname: xy.pname, strips: [], xr: null, xlog: false, hist: [] }
        : { id: 'g' + this.seq++, kind, xn, strips: [], xr: null, xlog: flog, hist: [] };
      this.graphs.push(g);
    }
    return g;
  },
  newStrip(g, kind = g.kind) { const s = { id: 's' + this.seq++, traces: [], ylog: kind === 'noise' && !g.xy, yr: null, h: 1 }; return s; },
  graphLabel(g) {
    if (!g.xy) return (KIND_LABEL[g.kind] || g.kind) + (g.xn && ['ac', 'noise', 'nf', 'sp'].includes(g.kind) && g.xn !== 'frequency' ? ` vs ${g.xn}` : '');
    const dup = this.graphs.some((o) => o !== g && o.xy && o.xname === g.xname);
    return `X-Y · ${g.xname}${dup ? ` (${KIND_LABEL[g.kind] || g.kind})` : ''}`;
  },
  // unit of the sweep parameter (cursors and hover of X-Y graphs)
  paramUnit(g) { return g.xy ? XUNIT[g.pname] || (g.kind === 'dc' ? 'V' : '') : this.xUnitOf(g); },
  stripOf(traceId) {
    for (const g of this.graphs) for (const s of g.strips) if (s.traces.includes(traceId)) return s;
    return null;
  },
  graphOf(traceId) { return this.graphs.find((g) => g.strips.some((s) => s.traces.includes(traceId))) || null; },
  activeStrip() {
    const g = this.active;
    if (!g) return null;
    return g.strips.includes(this.curStrip) ? this.curStrip : g.strips[g.strips.length - 1] || null;
  },
  graphTraces(g) { return g ? g.strips.flatMap((s) => s.traces).map((id) => this.traces.get(id)).filter(Boolean) : []; },

  // expression on a dataset's plot -> trace. slot: colour slot (run index of multi-run plots), else the lowest free one
  addTrace(ds, kind, expr, { label = null, newStrip = false, strip = null, slot = null, mode = null } = {}) {
    const plot = ds.plots[kind];
    if (!plot) { toast(`${ds.label} has no ${kind} results`, 'warn'); return null; }
    let w;
    try { w = Expr.run(expr, Expr.plotContext(plot, ds.vars || {})); } catch (e) { toast(`${expr}: ${e.message}`, 'error'); this.calcError(`${expr}: ${e.message}`); return null; }
    if (!Expr.isW(w)) { this.addMeasure(expr, kind); this.renderMeasures(); return null; }
    // X-Y waveforms (yvsy) go to the X-Y graph of their abscissa; the analysis kind stays the one evaluated on
    const xyInfo = w.xy ? { xname: w.xname || 'x', xunit: this.varUnit(plot, w.xname) ?? w.xunit ?? '', pname: w.pname || plot.vars[0].name } : null;
    const g = this.graphFor(kind, xyInfo, true, { xname: w.xname, touchstone: !!plot.touchstone });
    let s = strip && g.strips.includes(strip) ? strip : (newStrip || !g.strips.length ? null : (this.curStrip && g.strips.includes(this.curStrip) ? this.curStrip : g.strips[g.strips.length - 1]));
    if (!s) { s = this.newStrip(g, kind); g.strips.push(s); }
    const id = 't' + this.seq++;
    if (slot == null) slot = PM.lowestFreeSlot(new Set(this.graphTraces(g).map((t) => t.slot)));
    this.traces.set(id, { id, label: label || expr, expr, ds: ds.id, kind, xy: !!w.xy, slot, color: null, cslot: null, style: null, width: 'normal', visible: true,
      mode: mode || (w.im ? 'db' : 'real'), wave: w, unit: this.unitFor(plot, expr, w), xunit: w.xname === plot.vars[0].name ? Raw.unitOf(plot.vars[0].type) : null });
    s.traces.push(id);
    this.curStrip = s;
    this.active = g;
    return id;
  },
  varUnit(plot, name) { const v = plot.vars.find((x) => x.name === String(name || '').toLowerCase()); return v ? Raw.unitOf(v.type) : null; },
  unitFor(plot, expr, w) {
    if (w && w.xy) {
      // y of an X-Y waveform: the unit of yvsy's first operand
      let ast = null;
      try { ast = Expr.parse(expr); } catch { /* evaluated already */ }
      const find = (a) => (!a ? null : a.k === 'call' && a.f === 'yvsy' ? a : find(a.a) || find(a.b) || (a.args || []).map(find).find(Boolean) || null);
      const c = find(ast);
      if (!c) return '';
      const yn = Expr.unparse(c.args[0]);
      return this.varUnit(plot, yn) ?? Expr.nameUnit(yn);
    }
    const v = plot.vars.find((x) => x.name === expr.toLowerCase());
    if (v) return Raw.unitOf(v.type);
    // per-cycle functions: frequency, period, duty cycle against time
    const pc = Expr.nameUnit(expr);
    if (pc === 'Hz' || pc === 's' || pc === '%') return pc;
    if (/^(v|vm|vr|vi)\(/i.test(expr)) return 'V';
    if (/^(i|im)\(/i.test(expr)) return 'A';
    if (w && w.name) { const u = plot.vars.find((x) => x.name === w.name); if (u) return Raw.unitOf(u.type); }
    return '';
  },
  // displayed y of a trace (complex traces: the selected mode), cached per mode
  traceY(t) {
    const w = t.wave;
    if (!w.im) return w.re;
    if (t._y && t._y.mode === t.mode) return t._y.arr;
    let arr;
    if (t.mode === 'db') arr = Expr.FN.db20(w).re;
    else if (t.mode === 'phase') arr = Expr.phaseDeg(w);
    else if (t.mode === 'mag') arr = Expr.mag(w);
    else if (t.mode === 'imag') arr = w.im;
    else arr = w.re;
    t._y = { mode: t.mode, arr };
    return arr;
  },
  traceUnit(t) {
    if (t.wave.im) return { db: 'dB', phase: '°', mag: t.unit, real: t.unit, imag: t.unit }[t.mode] || '';
    if (/^db/i.test(t.expr) || /^vdb/i.test(t.expr)) return 'dB';
    if (/^(ph|phase|vp)\(/i.test(t.expr)) return '°';
    return t.unit;
  },
  traceColor(t, dark = currentTheme().dark) { return t.color || PM.slotColor(t.cslot != null ? t.cslot : t.slot, dark); },
  traceStyle(t) { return t.style || PM.slotStyle(t.slot); },
  traceDash(t) { return PM.DASH[this.traceStyle(t)] || []; },
  traceWidth(t) { return WIDTH[t.width] || 1.5; },
  dsLabel(t) { return (this.datasets.find((d) => d.id === t.ds) || {}).label || ''; },
  removeTrace(id) {
    for (const g of this.graphs) for (const s of g.strips) s.traces = s.traces.filter((x) => x !== id);
    this.traces.delete(id);
    for (const g of this.graphs) g.strips = g.strips.filter((s) => s.traces.length);
    this.graphs = this.graphs.filter((g) => g.strips.length);
    if (!this.graphs.includes(this.active)) this.active = this.graphs[0] || null;
    if (this.selTrace === id) this.selTrace = null;
    this.render();
  },
  removeStrip(g, s) {
    for (const id of s.traces) this.traces.delete(id);
    g.strips = g.strips.filter((x) => x !== s);
    if (!g.strips.length) { this.graphs = this.graphs.filter((x) => x !== g); this.active = this.graphs[0] || null; }
    if (this.selTrace && !this.traces.has(this.selTrace)) this.selTrace = null;
    this.render();
  },
  mergeStrip(g, s, dir) {
    const i = g.strips.indexOf(s), j = i + dir;
    if (j < 0 || j >= g.strips.length) return;
    const t = g.strips[j];
    t.traces.push(...s.traces); t.yr = null;
    g.strips.splice(i, 1);
    this.curStrip = t;
    this.render();
  },
  closeGraph(g) {
    for (const s of g.strips) for (const t of s.traces) this.traces.delete(t);
    this.graphs = this.graphs.filter((x) => x !== g);
    if (this.active === g) this.active = this.graphs[0] || null;
    if (this.selTrace && !this.traces.has(this.selTrace)) this.selTrace = null;
    this.render();
  },
  setVisible(id, alt) {
    const g = this.graphOf(id);
    const tr = this.traces.get(id);
    if (!g || !tr) return;
    if (alt) { const solo = this.graphTraces(g).every((t) => t.visible === (t.id === id)); for (const t of this.graphTraces(g)) t.visible = solo ? true : t.id === id; } else tr.visible = !tr.visible;
    this.drawAll();
  },

  // ------------------------------------------------------------ layout
  render() {
    const filtFocus = this.filtEl && document.activeElement === this.filtEl ? [this.filtEl.selectionStart, this.filtEl.selectionEnd] : null;
    const calcFocus = this.calcIn && document.activeElement === this.calcIn ? [this.calcIn.value, this.calcIn.selectionStart] : null;
    clear(this.root);
    this.statCache = this.statCache || new Map();
    this.bar = titleBar({
      appIcon: 'graph-line',
      menus: [
        { label: 'File', items: () => this.fileMenu() },
        { label: 'Graph', items: () => this.graphMenu() },
        { label: 'Trace', items: () => this.traceMenu() },
        { label: 'Cursors', items: () => this.cursorMenu() },
      ],
      title: this.active ? this.graphLabel(this.active) : 'Waveforms',
    });
    this.root.append(this.bar);
    const main = h('div', { class: 'wv-main' });
    this.treeEl = h('div', { class: 'wv-tree', style: `width:${this.treeW}px` });
    const center = h('div', { class: 'wv-center' });
    this.centerEl = center;
    main.append(this.treeEl, splitter('v', () => this.treeEl.offsetWidth, (v) => { this.treeW = Math.max(160, Math.min(560, v)); this.treeEl.style.width = this.treeW + 'px'; store.set('wv.treeW', this.treeW); this.requestDraw(); }), center);
    this.root.append(main);
    // graph tabs
    const tabs = h('div', { class: 'tabbar' }, h('div', { class: 'tab-strip' }, this.graphs.map((g) => h('div', {
      class: 'tab' + (g === this.active ? ' active' : ''), onmousedown: () => { this.active = g; this.render(); },
    }, icon(g.xy ? 'graph-scatter' : 'graph-line', 'ficon'), h('span', { class: 'tab-name' }, this.graphLabel(g)), h('span', { class: 'tab-count' }, String(g.strips.reduce((n, s) => n + s.traces.length, 0))),
      h('div', { class: 'tab-close', title: 'Close graph', onclick: (e) => { e.stopPropagation(); this.closeGraph(g); } }, icon('close'))))));
    this.toolbarEl = this.buildToolbar();
    this.plotEl = h('div', { class: 'wv-plot' });
    this.cv = h('canvas', { tabindex: 0 });
    this.tipEl = h('div', { class: 'wv-tip' });
    this.plotEl.append(this.cv, this.tipEl);
    if (!this.graphs.length) this.plotEl.append(this.emptyState());
    center.append(tabs, this.toolbarEl, this.plotEl);
    this.navEl = null;
    if (this.showNav && this.graphs.length && !(this.active && this.active.xy)) {
      this.navCv = h('canvas');
      this.navEl = h('div', { class: 'wv-nav', title: 'Navigator: drag the window to pan, its edges to resize, click to centre' }, this.navCv);
      center.append(this.navEl);
      this.bindNav();
    }
    this.tableEl = null;
    if (this.showTable && this.graphs.length) {
      center.append(splitter('h', () => this.tableEl.offsetHeight, (v) => { this.tableH = Math.max(56, Math.min(Math.max(80, this.centerEl.clientHeight - 200), v)); this.tableEl.style.height = this.tableH + 'px'; store.set('wv.tableH', this.tableH); this.requestDraw(); }, true));
      this.tableEl = h('div', { class: 'wv-table', style: `height:${this.tableH}px` });
      center.append(this.tableEl);
      this.buildTable();
    }
    center.append(this.buildMeasures(), this.buildCalc());
    this.root.append(this.buildStatus());
    this.renderTree();
    this.fitPanels();
    this.bindCanvas();
    this.layoutToolbar();
    if (filtFocus && this.filtEl) { this.filtEl.focus(); this.filtEl.setSelectionRange(filtFocus[0], filtFocus[1]); }
    if (calcFocus) { this.calcIn.value = calcFocus[0]; this.calcIn.focus(); this.calcIn.setSelectionRange(calcFocus[1], calcFocus[1]); }
    this.tableKey = null;
    this.drawAll();
  },
  emptyState() {
    const k = (...keys) => h('span', null, keys.map((x) => h('span', { class: 'kbd' }, x)));
    return h('div', { class: 'sim-empty wv-empty' }, icon('graph-line', 'icon'), h('div', { class: 'title' }, 'No waveforms'),
      h('div', { class: 'hint' }, 'Run a simulation in the Analysis window: outputs marked Plot open here.'),
      h('div', { class: 'hint' }, 'File › Open File… loads an ngspice raw file or a Touchstone file (.s1p, .s2p, …); ', h('span', { class: 'link', onclick: () => this.openDialog() }, 'open one now'), '.'),
      h('div', { class: 'hint' }, 'Double-click a signal in the Results tree (or drag it here) to plot it.'),
      h('div', { class: 'keys' }, k('Wheel'), h('span', null, 'zoom x · Ctrl: y · Shift: pan'), k('Drag'), h('span', null, 'zoom box · middle: pan'),
        k('A', 'B'), h('span', null, 'cursors at the mouse'), k('F'), h('span', null, 'fit · Shift+F previous zoom'), k('Esc'), h('span', null, 'clear cursors and selection')));
  },

  // ------------------------------------------------------------ toolbar
  toolGroups() {
    const g = () => this.active;
    const hasCur = () => this.cursors.a != null || this.cursors.b != null;
    return [
      { id: 'view', keep: true, items: [
        { id: 'fit', icon: 'screen-full', tip: 'Fit (F, double-click)', act: () => this.fit(), en: g },
        { id: 'zoomIn', icon: 'zoom-in', tip: 'Zoom in (+)', act: () => this.zoomBy(0.5), en: g },
        { id: 'zoomOut', icon: 'zoom-out', tip: 'Zoom out (−)', act: () => this.zoomBy(2), en: g },
        { id: 'zoomAB', icon: 'arrow-both', tip: 'Zoom to cursors A–B (Z)', act: () => this.zoomToCursors(), en: () => g() && this.cursors.a != null && this.cursors.b != null && this.cursors.a !== this.cursors.b },
        { id: 'zoomPrev', icon: 'discard', tip: 'Previous zoom (Shift+F or [)', act: () => this.prevZoom(), en: () => g() && g().hist && g().hist.length },
      ] },
      { id: 'cursors', items: [
        { id: 'curA', txt: 'A', tip: 'Cursor A (A places it at the mouse; drag it on the plot)', act: () => this.toggleCursor('a'), on: () => this.cursors.a != null, en: g },
        { id: 'curB', txt: 'B', tip: 'Cursor B (B places it at the mouse; drag it on the plot)', act: () => this.toggleCursor('b'), on: () => this.cursors.b != null, en: g },
        { id: 'curClear', icon: 'clear-all', tip: 'Clear cursors (Esc)', act: () => { this.cursors = { a: null, b: null }; this.drawAll(); }, en: hasCur },
      ] },
      { id: 'layout', items: [
        { id: 'stackSeg', seg: [{ v: false, icon: 'split-vertical', label: 'Stacked', tip: 'New traces get their own strip' }, { v: true, icon: 'layers', label: 'Overlay', tip: 'New traces overlay the active strip' }],
          get: () => this.overlay, set: (v) => this.setOverlay(v) },
      ] },
      { id: 'toggles', items: [
        { id: 'logX', txt: 'log X', tip: 'Logarithmic x axis (X)', act: () => this.toggleLogX(), on: () => !!(g() && g().xlog), en: g },
        { id: 'logY', txt: 'log Y', tip: 'Logarithmic y axis of the active strip (Y)', act: () => this.toggleLogY(), on: () => !!(this.activeStrip() && this.activeStrip().ylog), en: () => this.activeStrip() },
        { id: 'grid', txt: 'Grid', tip: 'Grid lines (G)', act: () => this.toggleOpt('showGrid', 'wv.grid'), on: () => this.showGrid },
        { id: 'points', icon: 'graph-scatter', tip: 'Sample points where sparse enough (P)', act: () => this.toggleOpt('showPoints', 'wv.points'), on: () => this.showPoints },
      ] },
      { id: 'panels', items: [
        { id: 'table', icon: 'table', tip: 'Trace table (T)', act: () => this.toggleOpt('showTable', 'wv.table', true), on: () => this.showTable },
        { id: 'nav', icon: 'map', tip: 'Navigator (N)', act: () => this.toggleNav(), on: () => this.showNav,
          unavail: () => (this.active && this.active.xy ? 'Navigator: not available in an X-Y graph (its x is not a sweep)' : null) },
      ] },
      { id: 'spacer' },
      { id: 'export', items: [
        { id: 'csv', icon: 'export', tip: 'Export CSV of the visible traces', act: () => this.exportCSV(), en: g },
        { id: 'png', icon: 'device-camera', tip: 'Save PNG (2×)', act: () => this.savePNG(), en: g },
      ] },
    ];
  },
  buildToolbar() {
    const bar = h('div', { class: 'sim-toolbar wv-toolbar' });
    this.tools = [];
    this.toolGroupEls = [];
    for (const grp of this.toolGroups()) {
      if (grp.id === 'spacer') { bar.append(h('div', { class: 'tspacer' })); continue; }
      const els = [];
      if (this.toolGroupEls.length) els.push(h('div', { class: 'tsep' }));
      for (const it of grp.items) {
        let el;
        if (it.seg) {
          el = h('div', { class: 'seg', 'data-tool': it.id }, it.seg.map((o) => {
            const b = h('button', { title: o.tip, 'data-v': String(o.v), onclick: () => { it.set(o.v); } }, icon(o.icon), h('span', { class: 'lbl' }, o.label));
            return b;
          }));
        } else {
          el = h('button', { class: 'tool' + (it.txt ? ' txt' : ''), title: it.tip, 'data-tool': it.id, onclick: () => it.act() }, it.icon ? icon(it.icon) : it.txt);
        }
        it.el = el;
        this.tools.push(it);
        els.push(el);
      }
      bar.append(...els);
      this.toolGroupEls.push({ grp, els });
    }
    this.moreSep = h('div', { class: 'tsep hidden' });
    this.moreBtn = h('button', { class: 'tool wv-more hidden', title: 'More tools', 'data-tool': 'more', onclick: (e) => this.moreMenu(e) }, icon('ellipsis'), h('span', { class: 'wv-more-n' }));
    bar.append(this.moreSep, this.moreBtn);
    new ResizeObserver(() => this.layoutToolbar()).observe(bar);
    return bar;
  },
  // narrow windows: first drop the segment labels, then move whole groups into the "…" menu
  layoutToolbar() {
    const bar = this.toolbarEl;
    if (!bar || !bar.isConnected) return;
    for (const { els } of this.toolGroupEls) for (const el of els) el.classList.remove('hidden');
    this.moreBtn.classList.add('hidden');
    this.moreSep.classList.add('hidden');
    this.hiddenGroups = [];
    const seg = bar.querySelector('.seg');
    if (seg) seg.classList.remove('compact');
    const over = () => bar.scrollWidth > bar.clientWidth + 1;
    if (!over()) return;
    if (seg) seg.classList.add('compact');
    if (!over()) return;
    this.moreBtn.classList.remove('hidden');
    this.moreSep.classList.remove('hidden');
    for (const id of ['panels', 'export', 'toggles', 'layout', 'cursors']) {
      const ge = this.toolGroupEls.find((x) => x.grp.id === id);
      if (!ge) continue;
      for (const el of ge.els) el.classList.add('hidden');
      this.hiddenGroups.push(ge.grp);
      if (!over()) break;
    }
    const items = this.moreMenuItems().filter((x) => x.label);
    this.moreBtn.querySelector('.wv-more-n').textContent = String(items.length);
    this.moreBtn.title = 'More tools: ' + items.map((x) => x.label).join(', ');
  },
  moreMenu(e) { Menus.popup(this.moreMenuItems(), e); },
  // the tools of the groups moved out of a narrow toolbar, with their checked / enabled state
  moreMenuItems() {
    const items = [];
    for (const grp of this.toolGroups().filter((x) => (this.hiddenGroups || []).some((y) => y.id === x.id))) {
      if (items.length) items.push({ type: 'separator' });
      for (const it of grp.items) {
        if (it.seg) for (const o of it.seg) items.push({ label: o.label, tool: `${it.id}:${o.v}`, checked: it.get() === o.v, action: () => it.set(o.v) });
        else items.push({ label: it.tip.replace(/ \(.*\)$/, ''), tool: it.id, checked: it.on ? !!it.on() : undefined, enabled: (it.en ? !!it.en() : true) && !(it.unavail && it.unavail()), action: it.act });
      }
    }
    return items;
  },
  syncToolbar() {
    for (const it of this.tools || []) {
      if (it.seg) { for (const b of it.el.children) b.classList.toggle('on', b.dataset.v === String(it.get())); continue; }
      if (it.on) it.el.classList.toggle('on', !!it.on());
      if (it.en) it.el.classList.toggle('disabled', !it.en());
      // unavailable here (but still hoverable, so its tooltip can say why)
      if (it.unavail) { const why = it.unavail(); it.el.classList.toggle('unavail', !!why); it.el.title = why || it.tip; }
    }
  },
  setOverlay(v) { this.overlay = !!v; store.set('wv.overlay', this.overlay); this.syncToolbar(); },
  toggleOpt(key, storeKey, layout = false) {
    this[key] = !this[key];
    store.set(storeKey, this[key]);
    if (layout) this.render(); else this.drawAll();
  },
  toggleNav() {
    if (this.active && this.active.xy) { toast('The navigator is not available in an X-Y graph'); return; }
    this.toggleOpt('showNav', 'wv.nav', true);
  },
  toggleLogX() { const g = this.active; if (!g) return; this.pushZoom(g); g.xlog = !g.xlog; g.xr = null; this.navCache = null; this.drawAll(); },
  toggleLogY() { const s = this.activeStrip(); if (!s) return; s.ylog = !s.ylog; s.yr = null; this.drawAll(); },

  // ------------------------------------------------------------ results tree
  renderTree() {
    if (!this.treeEl) return;
    clear(this.treeEl);
    const filt = h('input', { class: 'vs-input', placeholder: 'Filter signals', value: this.treeFilter || '', spellcheck: 'false' });
    filt.addEventListener('input', () => { this.treeFilter = filt.value; this.renderTreeBody(); });
    filt.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { filt.value = ''; this.treeFilter = ''; this.renderTreeBody(); } });
    this.filtEl = filt;
    this.treeBody = h('div', { class: 'scroll' });
    this.treeEl.append(h('div', { class: 'sb-title' }, 'RESULTS', h('div', { class: 'grow' }),
      h('button', { class: 'icon-btn' + (this.showInternal ? ' on' : ''), title: this.showInternal ? 'Hide device-internal nodes' : 'Show device-internal nodes', onclick: () => { this.showInternal = !this.showInternal; this.renderTree(); } }, icon('symbol-variable')),
      h('button', { class: 'icon-btn', title: 'Open raw or Touchstone file', onclick: () => this.openDialog() }, icon('folder-opened'))),
    h('div', { class: 'pad-x' }, filt), this.treeBody);
    this.renderTreeBody();
  },
  renderTreeBody() {
    const body = this.treeBody;
    if (!body) return;
    clear(body);
    const f = (this.treeFilter || '').toLowerCase();
    this.open = this.open || {};
    // plotted signals: dataset|kind|expr -> first trace
    const plotted = new Map();
    for (const t of this.traces.values()) { const k = `${t.ds}|${t.kind}|${t.expr}`; if (!plotted.has(k)) plotted.set(k, t); }
    for (const ds of this.datasets) {
      const k = ds.id;
      const isOpen = this.open[k] !== false;
      body.append(h('div', { class: 'tree-row', style: 'padding-left:6px', title: ds.dir, onclick: () => { this.open[k] = !isOpen; this.renderTreeBody(); } },
        h('span', { class: 'chev codicon codicon-chevron-' + (isOpen ? 'down' : 'right') }), icon('database'), h('span', { class: 'nm' }, ds.label), h('span', { class: 'tag' }, Object.keys(ds.plots).length + '')));
      if (!isOpen) continue;
      for (const [kind, p] of Object.entries(ds.plots)) {
        const kk = k + '/' + kind;
        const pOpen = this.open[kk] !== false && kind !== 'op';
        body.append(h('div', { class: 'tree-row', style: 'padding-left:20px', onclick: () => { this.open[kk] = !pOpen; this.renderTreeBody(); } },
          h('span', { class: 'chev codicon codicon-chevron-' + (pOpen ? 'down' : 'right') }), icon('pulse'), h('span', { class: 'nm' }, KIND_LABEL[kind.split('_')[0]] || kind),
          h('span', { class: 'pill muted tree-pts' }, `${p.n} pts`)));
        if (!pOpen) continue;
        p.vars.forEach((v, i) => {
          if (i === 0 && kind !== 'op') return;
          if (!this.showInternal && /[.#]/.test(v.name) && !/#branch$/.test(v.name)) return;
          if (f && !v.name.toLowerCase().includes(f)) return;
          const unit = Raw.unitOf(v.type);
          const opVal = kind === 'op' ? ' = ' + PM.fmtVal(p.re[i][0], unit, 4) : '';
          const tr = kind !== 'op' && plotted.get(`${ds.id}|${kind}|${this.exprOf(v.name)}`);
          body.append(h('div', {
            class: 'tree-row sig', style: 'padding-left:46px', title: `${v.name} (${v.type})`, draggable: kind !== 'op' ? 'true' : null,
            ondblclick: () => this.plotVector(ds, kind, v.name),
            ondragstart: (e) => { this.dragSig = { ds, kind, name: v.name }; e.dataTransfer.setData('text/plain', v.name); e.dataTransfer.effectAllowed = 'copy'; },
            ondragend: () => { this.dragSig = null; this.dropTarget = null; this.requestDraw(); },
            oncontextmenu: (e) => Menus.popup([
              { label: 'Plot in New Strip', action: () => this.plotVector(ds, kind, v.name, { newStrip: true }) },
              { label: 'Plot in Active Strip', action: () => this.plotVector(ds, kind, v.name, { newStrip: false }) },
              { label: 'Plot for All Runs', action: () => this.plotAllRuns(kind, v.name) },
              { type: 'separator' },
              this.treeXYItem(ds, kind, v.name),
              { label: 'Use as X for New X-Y Plot…', enabled: kind !== 'op', action: () => this.useAsXDialog(ds, kind, v.name) },
              { type: 'separator' },
              { label: 'Copy Name', action: () => Host.clipboard.write(v.name) },
            ], e),
          }, icon(v.type === 'current' ? 'arrow-right' : 'symbol-numeric'), h('span', { class: 'nm' }, v.name + opVal),
          tr ? this.sampleEl(tr) : null,
          h('span', { class: 'tag' }, unit),
          kind !== 'op' ? h('button', { class: 'icon-btn acts', title: 'Plot (double-click)', onclick: (e) => { e.stopPropagation(); this.plotVector(ds, kind, v.name); } }, icon('graph-line')) : null));
        });
      }
    }
    if (!this.datasets.length) body.append(h('div', { class: 'dim-pad' }, 'No results loaded.'));
  },
  // tree: the selected trace (same dataset and analysis) against this signal
  treeXYItem(ds, kind, name) {
    const sel = this.traces.get(this.selTrace);
    const ok = !!(sel && !sel.xy && sel.ds === ds.id && sel.kind === kind);
    return { label: ok ? `Plot ${sel.label} Against This` : 'Plot Selected Trace Against This', enabled: ok,
      action: () => this.plotXY([{ ds: ds.id, kind, y: sel.expr, label: `${sel.label} vs ${this.exprOf(name)}`, slot: null }], this.exprOf(name)) };
  },
  sampleEl(t, w = 16) {
    const lw = Math.max(1.5, Math.min(3, this.traceWidth(t) + 0.5));
    return h('span', { class: 'sim-sample', style: `width:${w}px;border-top:${lw}px ${this.traceStyle(t)} ${this.traceColor(t)}` });
  },
  plotVector(ds, kind, name, { newStrip = !this.overlay, strip = null } = {}) {
    if (kind === 'op') return;
    const expr = this.exprOf(name);
    if (this.addTrace(ds, kind, expr, { newStrip, strip, label: this.datasets.length > 1 ? `${expr} ${ds.label}` : expr })) this.render();
  },
  plotAllRuns(kind, name) {
    let strip = null;
    const expr = this.exprOf(name);
    this.datasets.forEach((ds, i) => {
      if (!ds.plots[kind]) return;
      const id = this.addTrace(ds, kind, expr, { newStrip: !strip, strip, label: `${expr} ${ds.label}`, slot: i });
      if (id && !strip) strip = this.stripOf(id);
    });
    this.render();
  },

  // ------------------------------------------------------------ drawing
  requestDraw() { if (this.raf) return; this.raf = requestAnimationFrame(() => { this.raf = null; this.drawAll(); }); },
  drawAll() {
    if (this.active && !this.graphs.includes(this.active)) this.active = this.graphs[0] || null;
    this.draw();
    this.drawNav();
    this.updateTable();
    this.updateStatus();
    this.syncToolbar();
  },
  colors() {
    const t = currentTheme();
    const bg = drawColors(t).bg;
    return { t, dark: !!t.dark, bg, fg: t.fg, dim: t.dimFG, ink: t.fg, accent: t.focusBorder, frame: mix(t.fg, bg, 0.30), grid: mix(t.fg, bg, 0.13), gridMinor: mix(t.fg, bg, 0.065),
      hair: mix(t.dimFG, bg, 0.8), chipBG: alpha(bg, 0.86), chipBorder: mix(t.fg, bg, 0.16), band: alpha(t.fg, t.dark ? 0.06 : 0.05), rubber: drawColors(t).rubber, sel: drawColors(t).select };
  },
  // fit range of the visible traces
  dataXRange(g) {
    let a = Infinity, b = -Infinity;
    if (g.xy) return this.xyXRange(g);
    for (const t of this.graphTraces(g)) {
      if (!t.visible) continue;
      const x = t.wave.x;
      if (!x.length) continue;
      a = Math.min(a, x[0], x[x.length - 1]); b = Math.max(b, x[0], x[x.length - 1]);
    }
    if (!(b > a)) { if (Number.isFinite(a)) { const d = Math.abs(a) * 0.1 || 1; b = a + d; a -= d; } else { a = 0; b = 1; } }
    if (g.xlog && a <= 0) a = b / 1e6;
    return [a, b];
  },
  // X-Y graph: min/max of x over all samples (cached per trace), 2 % margin on a linear axis
  xyXRange(g) {
    let a = Infinity, b = -Infinity;
    for (const t of this.graphTraces(g)) {
      if (!t.visible) continue;
      const k = g.xlog ? 'pos' : 'all';
      t._xe = t._xe || {};
      if (!(k in t._xe)) t._xe[k] = PM.extent(t.wave.x, g.xlog);
      const e = t._xe[k];
      if (e) { a = Math.min(a, e[0]); b = Math.max(b, e[1]); }
    }
    if (!(b >= a)) return g.xlog ? [1e-3, 1] : [0, 1];
    if (g.xlog) return b > a ? [a, b] : [a / 2, b * 2];
    if (b === a) { const d = Math.abs(a) * 0.1 || 1; return [a - d, b + d]; }
    const pad = (b - a) * 0.02;
    return [a - pad, b + pad];
  },
  xRange(g) { return g.xr || this.dataXRange(g); },
  // auto y range over the visible x window: O(log n + k) per trace, cached until the window or the traces change
  yRange(g, s, xr) {
    if (s.yr) return s.yr;
    const key = `${xr[0]},${xr[1]},${s.ylog},` + s.traces.map((id) => { const t = this.traces.get(id); return t ? `${id}:${t.mode}:${t.visible}` : ''; }).join(';');
    if (s._yc && s._yc.key === key) return s._yc.val;
    let a = Infinity, b = -Infinity;
    for (const id of s.traces) {
      const t = this.traces.get(id);
      if (!t || !t.visible) continue;
      if (t.xy) {     // X-Y: the samples whose x lies in the window, in any order
        const x = t.wave.x, y = this.traceY(t);
        for (let i = 0; i < x.length; i++) { const v = y[i]; if (x[i] >= xr[0] && x[i] <= xr[1] && Number.isFinite(v) && (!s.ylog || v > 0)) { if (v < a) a = v; if (v > b) b = v; } }
        continue;
      }
      for (const [p, q] of this.segmentsOf(t)) {
        const [x, y] = PM.ascending(...this.segArrays(t, p, q));
        const st = PM.windowStats(x, y, xr[0], xr[1]);
        if (!st) continue;
        if (s.ylog) {
          const [i0, i1] = PM.indexRange(x, xr[0], xr[1]);
          for (let i = i0; i <= i1; i++) { const v = y[i]; if (v > 0 && Number.isFinite(v) && x[i] >= xr[0] && x[i] <= xr[1]) { if (v < a) a = v; if (v > b) b = v; } }
        } else { if (st.min < a) a = st.min; if (st.max > b) b = st.max; }
      }
    }
    let val;
    if (!(b >= a)) val = s.ylog ? [1e-3, 1] : [0, 1];
    else if (s.ylog) val = b <= a ? [a / 2, b * 2] : [a / 1.15, b * 1.15];
    else {
      // a span below 1e-12 of the value is rounding noise of a constant (e.g. an ideal L from S-parameters): treat as flat
      if (b - a <= 1e-12 * Math.max(Math.abs(a), Math.abs(b))) { const m = (a + b) / 2, d = Math.abs(m) * 0.1 || 1; a = m - d; b = m + d; }
      const pad = (b - a) * 0.06;
      val = [a - pad, b + pad];
    }
    s._yc = { key, val };
    return val;
  },
  mapX(g, xr, L) { const [a, b] = xr; if (g.xlog) { const la = Math.log10(a), lb = Math.log10(b); return (x) => L.x0 + ((Math.log10(x) - la) / (lb - la)) * (L.x1 - L.x0); } return (x) => L.x0 + ((x - a) / (b - a)) * (L.x1 - L.x0); },
  unmapX(g, xr, L, px) { const [a, b] = xr; const f = (px - L.x0) / (L.x1 - L.x0); if (g.xlog) return 10 ** (Math.log10(a) + f * (Math.log10(b) - Math.log10(a))); return a + f * (b - a); },
  mapY(s, yr, L) { const [a, b] = yr; if (s.ylog) { const la = Math.log10(a), lb = Math.log10(b); return (y) => L.y1 - ((Math.log10(y) - la) / (lb - la)) * (L.y1 - L.y0); } return (y) => L.y1 - ((y - a) / (b - a)) * (L.y1 - L.y0); },
  unmapY(s, yr, L, py) { const [a, b] = yr; const f = (L.y1 - py) / (L.y1 - L.y0); if (s.ylog) return 10 ** (Math.log10(a) + f * (Math.log10(b) - Math.log10(a))); return a + f * (b - a); },
  stripUnits(s) { return s.traces.map((id) => this.traces.get(id)).filter(Boolean).map((t) => this.traceUnit(t)); },
  yAxis(s, yr, hpx) {
    const units = this.stripUnits(s);
    const mixed = new Set(units).size > 1;
    const unit = mixed ? '' : units[0] || '';
    if (s.ylog) {
      const lt = PM.logTicks(yr[0], yr[1], hpx / Math.max(1e-9, Math.log10(yr[1] / yr[0])));
      return { major: lt.major, minor: lt.minor, labels: lt.labels.map((v) => [v, PM.siTick(v)]), title: PM.axisTitle(units, unit), log: true };
    }
    const ax = PM.linAxis(yr[0], yr[1], unit, Math.max(2, Math.floor(hpx / 22)));
    const fmt = mixed ? (v) => PM.siTick(v) : ax.fmt;
    return { major: ax.ticks, minor: PM.minorTicks(yr[0], yr[1], ax.step), labels: ax.ticks.map((v) => [v, fmt(v)]), title: PM.axisTitle(units, mixed ? '' : ax.unitLabel) };
  },
  // index ranges [a, b) of the monotonic sweeps of a trace's abscissa (one, except for a nested DC sweep), cached
  segmentsOf(t) {
    if (!t._segs || t._segs.x !== t.wave.x) t._segs = { x: t.wave.x, s: PM.sweepSegments(t.wave.x) };
    return t._segs.s;
  },
  // x and displayed y of samples [a, b) of a trace (the arrays themselves for the whole trace)
  segArrays(t, a, b) {
    const x = t.wave.x, y = this.traceY(t);
    if (a === 0 && b === x.length) return [x, y];
    const cut = (v) => (v.subarray ? v.subarray(a, b) : v.slice(a, b));
    return [cut(x), cut(y)];
  },
  xNameOf(g) { const t = this.graphTraces(g)[0]; return t ? t.wave.xname : ''; },
  xUnitOf(g) { if (g.xy) return g.xunit || ''; const n = this.xNameOf(g), t = this.graphTraces(g)[0]; return XUNIT[n] || (t && t.xunit) || (g.kind === 'dc' ? 'V' : ''); },
  // x axis quantity; X-Y graphs name the signal too: "voltage v(in)"
  xQuantity(g) {
    if (g.xy) return `${PM.QUANTITY[g.xunit] || 'value'} ${g.xname}`;
    const n = this.xNameOf(g); return XUNIT[n] ? n : g.kind === 'dc' ? (n.replace(/^v\((.*)\)$/, '$1') || 'sweep') : n || 'x';
  },
  xAxis(g, xr, wpx, ctx) {
    const unit = this.xUnitOf(g), q = this.xQuantity(g);
    if (g.xlog) {
      const lt = PM.logTicks(xr[0], xr[1], wpx / Math.max(1e-9, Math.log10(xr[1] / xr[0])));
      return { major: lt.major, minor: lt.minor, labels: lt.labels.map((v) => [v, PM.siTick(v)]), title: unit ? `${q} (${unit})` : q, log: true };
    }
    let n = Math.max(2, Math.floor(wpx / 70)), ax;
    for (let k = 0; k < 6; k++) {
      ax = PM.linAxis(xr[0], xr[1], unit, n);
      const lw = Math.max(0, ...ax.ticks.map((v) => ctx.measureText(ax.fmt(v)).width));
      const spacing = ax.step > 0 ? (ax.step / (xr[1] - xr[0])) * wpx : wpx;
      if (lw + 16 <= spacing || n <= 2) break;
      n = Math.max(2, Math.floor(n * 0.7));
    }
    return { major: ax.ticks, minor: PM.minorTicks(xr[0], xr[1], ax.step), labels: ax.ticks.map((v) => [v, ax.fmt(v)]), title: PM.axisTitle([unit], ax.unitLabel, q) };
  },
  layout(g, W, H, ctx) {
    const xr = this.xRange(g);
    const n = Math.max(1, g.strips.length);
    const m = { t: 22, b: 38, r: 16 };
    const gap = 10;
    const avail = Math.max(n * 24, H - m.t - m.b - gap * (n - 1));
    const wsum = g.strips.reduce((a, s) => a + (s.h || 1), 0) || 1;
    ctx.font = '11px ' + Draw.MONO;
    let lw = 0;
    const pre = g.strips.map((s) => {
      const hs = (avail * (s.h || 1)) / wsum;
      const yr = this.yRange(g, s, xr);
      const ax = this.yAxis(s, yr, hs);
      for (const [, l] of ax.labels) lw = Math.max(lw, ctx.measureText(l).width);
      return { s, hs, yr, ax };
    });
    const x0 = Math.round(Math.max(44, 22 + lw + 8)), x1 = W - m.r;
    let y = m.t;
    const strips = pre.map((p) => { const L = { s: p.s, x0, x1, y0: Math.round(y), y1: Math.round(y + p.hs), yr: p.yr, ax: p.ax }; y += p.hs + gap; return L; });
    const xax = this.xAxis(g, xr, x1 - x0, ctx);
    return { g, xr, m, gap, strips, xax, W, H };
  },

  draw() {
    if (!this.cv || !this.cv.isConnected) return;
    const { ctx, w: W, h: H } = Draw.prepCanvas(this.cv);
    this.chipRects = [];
    const lay = this.paint(ctx, W, H, {});
    this.lastLayout = lay;
  },
  // the whole plot on ctx (screen or PNG export). Returns the layout used.
  paint(ctx, W, H, { exporting = false } = {}) {
    const C = this.colors();
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
    const g = this.active;
    if (!g || !g.strips.length) return null;
    const lay = this.layout(g, W, H, ctx);
    const { xr, strips, xax } = lay;
    const last = strips[strips.length - 1];
    const sel = this.traces.get(this.selTrace);
    const selStrip = sel ? this.stripOf(sel.id) : null;
    const act = g.strips.length > 1 ? this.activeStrip() : null;
    // axis value pills first: tick labels they would cover are not drawn (the tick marks stay)
    this.pillRects = this.layoutPills(ctx, lay, exporting);
    this.tickLabelRects = [];
    const underPill = (axis, si, x, y, w, hh) => this.pillRects.some((p) => p.axis === axis && (axis === 'x' || p.si === si) && x < p.x + p.w && p.x < x + w && y < p.y + p.h && p.y < y + hh);
    strips.forEach((L, si) => {
      const s = L.s, X = this.mapX(g, xr, L), Y = this.mapY(s, L.yr, L);
      const inX = (v) => v >= xr[0] && v <= xr[1], inY = (v) => v >= Math.min(...L.yr) && v <= Math.max(...L.yr);
      // grid: minor log lines lighter than the decades; linear minors are short marks on the frame
      ctx.lineWidth = 1;
      if (this.showGrid) {
        ctx.strokeStyle = C.gridMinor; ctx.beginPath();
        if (xax.log) for (const v of xax.minor) if (inX(v)) { const x = Math.round(X(v)) + 0.5; ctx.moveTo(x, L.y0); ctx.lineTo(x, L.y1); }
        if (L.ax.log) for (const v of L.ax.minor) if (inY(v)) { const y = Math.round(Y(v)) + 0.5; ctx.moveTo(L.x0, y); ctx.lineTo(L.x1, y); }
        ctx.stroke();
        ctx.strokeStyle = C.grid; ctx.beginPath();
        for (const v of xax.major) if (inX(v)) { const x = Math.round(X(v)) + 0.5; ctx.moveTo(x, L.y0); ctx.lineTo(x, L.y1); }
        for (const v of L.ax.major) if (inY(v)) { const y = Math.round(Y(v)) + 0.5; ctx.moveTo(L.x0, y); ctx.lineTo(L.x1, y); }
        ctx.stroke();
      }
      ctx.strokeStyle = C.frame; ctx.beginPath();
      for (const v of xax.log ? [] : xax.minor) if (inX(v)) { const x = Math.round(X(v)) + 0.5; ctx.moveTo(x, L.y1); ctx.lineTo(x, L.y1 - 3); }
      for (const v of xax.major) if (inX(v)) { const x = Math.round(X(v)) + 0.5; ctx.moveTo(x, L.y1); ctx.lineTo(x, L.y1 - 5); }
      for (const v of L.ax.log ? [] : L.ax.minor) if (inY(v)) { const y = Math.round(Y(v)) + 0.5; ctx.moveTo(L.x0, y); ctx.lineTo(L.x0 + 3, y); }
      for (const v of L.ax.major) if (inY(v)) { const y = Math.round(Y(v)) + 0.5; ctx.moveTo(L.x0, y); ctx.lineTo(L.x0 + 5, y); }
      ctx.stroke();
      ctx.strokeRect(L.x0 + 0.5, L.y0 + 0.5, L.x1 - L.x0 - 1, L.y1 - L.y0 - 1);
      if (act === s) { ctx.fillStyle = C.accent; ctx.fillRect(L.x0 - 2, L.y0, 2, L.y1 - L.y0); }
      // y labels and title
      ctx.font = '11px ' + Draw.MONO; ctx.fillStyle = C.dim; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (const [v, lab] of L.ax.labels) {
        if (!inY(v)) continue;
        const y = Math.max(L.y0 + 5, Math.min(L.y1 - 5, Y(v))), w = ctx.measureText(lab).width;
        if (underPill('y', si, L.x0 - 6 - w, y - 6, w, 12)) continue;
        ctx.fillText(lab, L.x0 - 6, y);
        this.tickLabelRects.push({ axis: 'y', si, x: L.x0 - 6 - w, y: y - 6, w, h: 12, txt: lab });
      }
      ctx.save();
      ctx.font = '11px ' + Draw.FONT; ctx.fillStyle = C.dim; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.translate(9, (L.y0 + L.y1) / 2); ctx.rotate(-Math.PI / 2);
      ctx.fillText(this.elide(ctx, L.ax.title, L.y1 - L.y0 - 4), 0, 0);
      ctx.restore();
      // traces
      ctx.save();
      ctx.beginPath(); ctx.rect(L.x0, L.y0, L.x1 - L.x0, L.y1 - L.y0); ctx.clip();
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      const order = s.traces.filter((id) => id !== this.selTrace).concat(s.traces.includes(this.selTrace) ? [this.selTrace] : []);
      for (const id of order) {
        const t = this.traces.get(id);
        if (!t || !t.visible) continue;
        const pc = this.tracePath(g, L, t, xr, X, Y);
        const color = this.traceColor(t, C.dark);
        ctx.globalAlpha = selStrip === s && sel && id !== sel.id ? 0.7 : 1;     // dashes of the others stay readable
        ctx.strokeStyle = color;
        ctx.lineWidth = sel && id === sel.id ? Math.max(2.5, this.traceWidth(t) + 1) : this.traceWidth(t);
        ctx.setLineDash(this.traceDash(t).map((d) => d * Math.max(1, ctx.lineWidth / 1.5)));
        ctx.stroke(pc.path);
        ctx.setLineDash([]);
        if (this.showPoints && pc.sparse) {
          ctx.fillStyle = color;
          for (let k = 0; k < pc.pts.length; k += 2) { if (Number.isNaN(pc.pts[k])) continue; ctx.beginPath(); ctx.arc(pc.pts[k], pc.pts[k + 1], 2.2, 0, 2 * Math.PI); ctx.fill(); }
        }
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    });
    // x labels and title under the last strip
    ctx.font = '11px ' + Draw.MONO; ctx.fillStyle = C.dim; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    {
      const X = this.mapX(g, xr, last);
      for (const [v, lab] of xax.labels) {
        if (v < xr[0] || v > xr[1]) continue;
        const w2 = ctx.measureText(lab).width / 2, cx = Math.max(last.x0 + w2, Math.min(last.x1 - w2, X(v)));
        if (underPill('x', -1, cx - w2, last.y1 + 4, 2 * w2, 13)) continue;
        ctx.fillText(lab, cx, last.y1 + 5);
        this.tickLabelRects.push({ axis: 'x', x: cx - w2, y: last.y1 + 4, w: 2 * w2, h: 13, txt: lab });
      }
      ctx.font = '11px ' + Draw.FONT;
      ctx.fillText(xax.title, (last.x0 + last.x1) / 2, last.y1 + 21);
    }
    this.labelRects = [];
    this.droppedLabels = 0;
    const chips = this.layoutLegends(ctx, lay, exporting);
    this.paintCursors(ctx, lay, C);
    if (!exporting) this.paintHover(ctx, lay, C);
    this.paintPills(ctx, this.pillRects, C);
    this.paintLegends(ctx, chips, C, exporting);
    if (!exporting && this.zoomBox) {
      const [a, b, c, d] = this.zoomBox;
      ctx.fillStyle = C.rubber; ctx.strokeStyle = C.sel; ctx.lineWidth = 1;
      ctx.fillRect(Math.min(a, c), Math.min(b, d), Math.abs(c - a), Math.abs(d - b));
      ctx.strokeRect(Math.min(a, c) + 0.5, Math.min(b, d) + 0.5, Math.abs(c - a), Math.abs(d - b));
    }
    if (!exporting && this.dropTarget) {
      const dt = this.dropTarget;
      ctx.strokeStyle = C.accent; ctx.lineWidth = 2; ctx.setLineDash([5, 3]);
      if (dt.strip) { const L = strips.find((x) => x.s === dt.strip); if (L) ctx.strokeRect(L.x0 + 1, L.y0 + 1, L.x1 - L.x0 - 2, L.y1 - L.y0 - 2); }
      else { ctx.beginPath(); ctx.moveTo(last.x0, last.y1 + 4); ctx.lineTo(last.x1, last.y1 + 4); ctx.stroke(); }
      ctx.setLineDash([]);
    }
    return lay;
  },
  // decimated path of a trace for one strip layout, cached until the view, the layout or the mode changes
  tracePath(g, L, t, xr, X, Y) {
    const dpr = window.devicePixelRatio || 1;
    const key = `${xr[0]},${xr[1]},${L.yr[0]},${L.yr[1]},${L.x0},${L.x1},${L.y0},${L.y1},${g.xlog},${L.s.ylog},${t.mode},${dpr}`;
    if (t._pc && t._pc.key === key) return t._pc;
    if (t.xy) return (t._pc = this.xyPath(g, L, t, xr, X, Y, key));
    const wpx = (L.x1 - L.x0) * dpr;
    let pts = [], i0 = 0, i1 = -1;
    // a nested DC sweep (an outer source) is several sweeps one after the other: one curve each, no retrace lines
    for (const [a, b] of this.segmentsOf(t)) {
      const [x, y] = PM.ascending(...this.segArrays(t, a, b));     // a downward sweep is drawn from its ascending view
      const [j0, j1] = PM.indexRange(x, xr[0], xr[1]);
      const xlog = g.xlog, ylog = L.s.ylog;
      const ok = (i) => Number.isFinite(y[i]) && (!ylog || y[i] > 0) && (!xlog || x[i] > 0);
      if (pts.length) pts.push(NaN, NaN);
      pts = pts.concat(PM.polyline(x, y, j0, j1, X, Y, wpx, ok));
      i1 += j1 - j0 + 1;
    }
    i0 = 0;
    const path = new Path2D();
    let pen = false;
    for (let k = 0; k < pts.length; k += 2) {
      if (Number.isNaN(pts[k])) { pen = false; continue; }
      if (pen) path.lineTo(pts[k], pts[k + 1]); else { path.moveTo(pts[k], pts[k + 1]); pen = true; }
    }
    t._pc = { key, path, pts, sparse: i1 - i0 + 1 <= (L.x1 - L.x0) / 6, count: Math.max(0, i1 - i0 + 1) };
    return t._pc;
  },
  // X-Y trace: the polyline in sample order, reduced by the order-preserving 0.5 px filter (no column decimation)
  xyPath(g, L, t, xr, X, Y, key) {
    const x = t.wave.x, y = this.traceY(t);
    const xlog = g.xlog, ylog = L.s.ylog;
    const ok = (i) => Number.isFinite(x[i]) && Number.isFinite(y[i]) && (!xlog || x[i] > 0) && (!ylog || y[i] > 0);
    const red = PM.xyPolyline(x, y, X, Y, ok, 0.5);
    const path = new Path2D();
    let pen = false, inView = 0;
    for (let k = 0; k < red.pts.length; k += 2) {
      if (Number.isNaN(red.pts[k])) { pen = false; continue; }
      if (pen) path.lineTo(red.pts[k], red.pts[k + 1]); else { path.moveTo(red.pts[k], red.pts[k + 1]); pen = true; }
    }
    for (let i = 0; i < x.length; i++) if (x[i] >= xr[0] && x[i] <= xr[1]) inView++;
    return { key, path, pts: red.pts, red, sparse: inView <= (L.x1 - L.x0) / 6, count: inView };
  },
  elide(ctx, s, maxW) {
    if (ctx.measureText(s).width <= maxW) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.measureText(s.slice(0, m) + '…').width <= maxW) lo = m; else hi = m - 1; }
    return s.slice(0, lo) + '…';
  },
  roundRect(ctx, x, y, w, hh, r) { ctx.beginPath(); ctx.roundRect(x, y, w, hh, r); },
  // cursor A/B: line through all strips, flag with the letter at the top, value pill on the x axis, band and Δx
  paintCursors(ctx, lay, C) {
    if (lay.g.xy) { this.paintCursorsXY(ctx, lay, C); return; }
    const { g, xr, strips } = lay;
    const first = strips[0], last = strips[strips.length - 1];
    const X = this.mapX(g, xr, first);
    const u = this.xUnitOf(g);
    const vis = (v) => v != null && v >= xr[0] && v <= xr[1];
    const { a, b } = this.cursors;
    const top = first.y0 - 17;
    if (vis(a) && vis(b)) {
      const xa = X(a), xb = X(b);
      ctx.fillStyle = C.band;
      for (const L of strips) ctx.fillRect(Math.min(xa, xb), L.y0, Math.abs(xb - xa), L.y1 - L.y0);
    }
    if (a != null && b != null) {
      const d = b - a;
      const txt = `Δx ${PM.fmtVal(d, u, 4)}` + (u === 's' && d !== 0 ? `   1/Δx ${PM.fmtVal(1 / Math.abs(d), 'Hz', 4)}` : '');
      ctx.font = '11px ' + Draw.MONO;
      const tw = ctx.measureText(txt).width + 12;
      // between the flags when there is room, else beside the outer one
      const fx = [a, b].filter(vis).map(X).sort((p, q) => p - q);
      let x0;
      if (fx.length === 2 && fx[1] - fx[0] > tw + 24) x0 = (fx[0] + fx[1]) / 2 - tw / 2;
      else if (fx.length && fx[fx.length - 1] + 12 + tw <= first.x1) x0 = fx[fx.length - 1] + 12;
      else if (fx.length) x0 = fx[0] - 12 - tw;
      else x0 = (first.x0 + first.x1) / 2 - tw / 2;
      x0 = Math.max(first.x0, Math.min(first.x1 - tw, x0));
      ctx.fillStyle = C.fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(txt, x0 + 6, top + 7.5);
    }
    const reqs = [];
    for (const k of ['a', 'b']) {
      const v = this.cursors[k];
      if (!vis(v)) continue;
      const x = Math.round(X(v)) + 0.5;
      // labels go on the side away from the other cursor (right when alone)
      const o = this.cursors[k === 'a' ? 'b' : 'a'];
      const side = vis(o) && X(o) > x ? -1 : 1;
      ctx.strokeStyle = C.ink; ctx.lineWidth = 1; ctx.setLineDash(k === 'b' ? [4, 3] : []);
      ctx.beginPath(); ctx.moveTo(x, top + 14); ctx.lineTo(x, last.y1); ctx.stroke(); ctx.setLineDash([]);
      // flag
      ctx.fillStyle = C.ink; this.roundRect(ctx, x - 7, top, 14, 14, 3); ctx.fill();
      ctx.fillStyle = C.bg; ctx.font = 'bold 10px ' + Draw.FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(k.toUpperCase(), x, top + 7.5);
      // (its value pill on the x axis is laid out with the others in layoutPills)
      // crossings: dots on every trace, values of the selected trace (or all when a strip has <= 3)
      strips.forEach((L, si) => {
        const Y = this.mapY(L.s, L.yr, L);
        const ts = L.s.traces.map((id) => this.traces.get(id)).filter((t) => t && t.visible);
        const mine = [];
        for (const t of ts) {
          const yv = PM.valueAt(t.wave.x, this.traceY(t), v);
          if (!Number.isFinite(yv) || (L.s.ylog && yv <= 0)) continue;
          const py = Y(yv);
          if (py < L.y0 || py > L.y1) continue;
          this.dot(ctx, x, py, this.traceColor(t, C.dark), C.bg);
          if (ts.length <= 3 || t.id === this.selTrace) mine.push({ k, x, py, side, si, L, id: t.id, txt: PM.fmtVal(yv, this.traceUnit(t), 4) });
        }
        mine.sort((p, q) => p.py - q.py);
        reqs.push(...mine);
      });
    }
    // labels after all dots: one group per cursor and strip (A before B), each laid out keeping the dots' order
    const groups = new Map();
    for (const r of reqs) { const key = r.k + r.si; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(r); }
    for (const grp of groups.values()) this.placeLabels(ctx, grp, C);
  },
  dot(ctx, x, y, color, ring) {
    ctx.fillStyle = ring; ctx.beginPath(); ctx.arc(x, y, 5, 0, 2 * Math.PI); ctx.fill();
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 2 * Math.PI); ctx.fill();
  },
  // Value labels of one cursor in one strip, as a group: the top-to-bottom order of the labels is the order of
  // their dots. Exact 1-D layout by dynamic programming over integer y (O(n·H)): minimise Σ|y_i − ideal_i| with
  // y_{i+1} >= y_i + label height + 2, every label inside the strip and clear of the legend chips and of labels
  // already placed. Preferred side (away from the other cursor) first, then the other side; if the group cannot
  // fit, labels are dropped from the end farther from the selected trace (whose label is kept) — never reordered.
  // The trace table still shows any dropped value. Placed rects go to this.labelRects.
  placeLabels(ctx, grp, C) {
    const L = grp[0].L, si = grp[0].si, x = grp[0].x, th = 15, gap = 8, sp = th + 2;
    ctx.font = '11px ' + Draw.MONO;
    for (const r of grp) r.tw = Math.ceil(ctx.measureText(r.txt).width) + 8;
    const obst = (this.labelRects || []).filter((o) => o.si === si);
    const yTop = Math.ceil(L.y0 + 1), yBot = Math.floor(L.y1 - 1 - th), H = yBot - yTop + 1;
    const solve = (list, side) => {
      if (H < 1) return null;
      const n = list.length;
      const rx = list.map((r) => (side > 0 ? x + gap : x - gap - r.tw));
      if (rx.some((v, i) => v < L.x0 + 1 || v + list[i].tw > L.x1 - 1)) return null;
      const free = (i, y) => !obst.some((o) => rx[i] < o.x + o.w + 2 && rx[i] + list[i].tw + 2 > o.x && y < o.y + o.h + 1 && y + th + 1 > o.y);
      const INF = Infinity;
      let prev = null;
      const back = [];
      for (let i = 0; i < n; i++) {
        const ideal = Math.round(list[i].py - th / 2);
        const cost = new Float64Array(H).fill(INF), arg = new Int32Array(H).fill(-1);
        // best predecessor among positions <= y - sp: running minimum over the previous row
        let bm = INF, ba = -1;
        for (let k = 0; k < H; k++) {
          if (i > 0) { const j = k - sp; if (j >= 0 && prev[j] < bm) { bm = prev[j]; ba = j; } }
          if (!free(i, yTop + k)) continue;
          const base = i === 0 ? 0 : bm;
          if (base === INF) continue;
          cost[k] = base + Math.abs(yTop + k - ideal); arg[k] = ba;
        }
        back.push(arg); prev = cost;
      }
      let best = INF, k = -1;
      for (let j = 0; j < H; j++) if (prev[j] < best) { best = prev[j]; k = j; }
      if (k < 0) return null;
      const ys = new Array(n);
      for (let i = n - 1; i >= 0; i--) { ys[i] = yTop + k; k = back[i][k]; }
      return list.map((r, i) => ({ r, x: rx[i], y: ys[i] }));
    };
    let list = grp.slice();
    let placed = null;
    while (list.length && !placed) {
      placed = solve(list, grp[0].side) || solve(list, -grp[0].side);
      if (placed) break;
      // drop from the end farther from the selected trace's label (the bottom end when none is selected)
      const s = list.findIndex((r) => r.id === this.selTrace);
      const dropTop = s >= 0 && s > (list.length - 1) / 2;
      list = dropTop ? list.slice(1) : list.slice(0, -1);
      this.droppedLabels = (this.droppedLabels || 0) + 1;
    }
    for (const p of placed || []) {
      const { r } = p, lx = p.x, ly = p.y, tw = r.tw;
      (this.labelRects = this.labelRects || []).push({ si, kind: 'label', x: lx, y: ly, w: tw, h: th, id: r.id, k: r.k, py: r.py });
      if (Math.abs(ly + th / 2 - r.py) > th) {     // displaced by more than a label height: a leader keeps the link
        ctx.strokeStyle = C.chipBorder; ctx.lineWidth = 1; ctx.beginPath();
        ctx.moveTo(r.x, r.py); ctx.lineTo(lx < r.x ? lx + tw : lx, ly + th / 2); ctx.stroke();
      }
      ctx.fillStyle = C.chipBG; this.roundRect(ctx, lx, ly, tw, th, 3); ctx.fill();
      ctx.strokeStyle = C.chipBorder; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = C.fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(r.txt, lx + 4, ly + 8);
    }
  },
  paintHover(ctx, lay, C) {
    if (lay.g.xy) { this.paintHoverXY(ctx, lay, C); return; }
    const { g, xr, strips } = lay;
    const hx = this.hoverX;
    if (hx == null || hx < xr[0] || hx > xr[1]) return;
    const x = Math.round(this.mapX(g, xr, strips[0])(hx)) + 0.5;
    ctx.strokeStyle = C.hair; ctx.lineWidth = 1;
    ctx.beginPath();
    for (const L of strips) { ctx.moveTo(x, L.y0); ctx.lineTo(x, L.y1); }
    ctx.stroke();
    for (const L of strips) {
      const Y = this.mapY(L.s, L.yr, L);
      for (const id of L.s.traces) {
        const t = this.traces.get(id);
        if (!t || !t.visible) continue;
        const yv = PM.valueAt(t.wave.x, this.traceY(t), hx);
        if (!Number.isFinite(yv) || (L.s.ylog && yv <= 0)) continue;
        const py = Y(yv);
        if (py >= L.y0 && py <= L.y1) this.dot(ctx, x, py, this.traceColor(t, C.dark), C.bg);
      }
    }
  },
  // ---- X-Y graphs: readouts are parametric (a vertical line can cut the curve many times)
  // point of an X-Y trace at the sweep parameter par (linear in the parameter between samples)
  xyAt(t, par) {
    const p = t.wave.p, y = this.traceY(t);
    if (!p || par == null) return { x: NaN, y: NaN };
    return { x: PM.valueAt(p, t.wave.x, par), y: PM.valueAt(p, y, par) };
  },
  // Axis value pills of the cursors (and of the X-Y hover point): x pills below the last strip, y pills (X-Y
  // graphs) over the y labels of their strip. Laid out side by side in the order of their lines (PM.packIntervals:
  // each as close to its line as possible, touching instead of overlapping, clamped to the axis).
  // -> [{ axis, si, x, y, w, h, txt, solid }]
  layoutPills(ctx, lay, exporting) {
    const { g, xr, strips } = lay;
    const last = strips[strips.length - 1];
    ctx.font = '11px ' + Draw.MONO;
    const req = [];     // { axis, si, c (centre on the axis), txt, solid, ord }
    const add = (axis, si, c, txt, solid, ord) => req.push({ axis, si, c, txt, solid, ord, w: ctx.measureText(txt).width + 10 });
    const inside = (L, sx, sy) => sx >= L.x0 && sx <= L.x1 && sy >= L.y0 && sy <= L.y1;
    if (!g.xy) {
      const X = this.mapX(g, xr, strips[0]), u = this.xUnitOf(g);
      ['a', 'b'].forEach((k, n) => { const v = this.cursors[k]; if (v != null && v >= xr[0] && v <= xr[1]) add('x', -1, X(v), PM.fmtVal(v, u, 5), true, n); });
    } else {
      const point = (t, L, pt) => { const X = this.mapX(g, xr, L), Y = this.mapY(L.s, L.yr, L); if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || (g.xlog && pt.x <= 0) || (L.s.ylog && pt.y <= 0)) return null; const sx = X(pt.x), sy = Y(pt.y); return inside(L, sx, sy) ? [sx, sy] : null; };
      strips.forEach((L, si) => {
        const sel = L.s.traces.includes(this.selTrace) && this.traces.get(this.selTrace);
        if (sel && sel.visible && sel.xy) ['a', 'b'].forEach((k, n) => {
          const v = this.cursors[k]; if (v == null) return;
          const pt = this.xyAt(sel, v), q = point(sel, L, pt);
          if (q) { add('x', -1, q[0], `${k.toUpperCase()} ${PM.fmtVal(pt.x, g.xunit, 4)}`, true, n); add('y', si, q[1], PM.fmtVal(pt.y, this.traceUnit(sel), 4), true, n); }
        });
        const fid = (this.hoverPt && this.hoverPt.id) || this.selTrace, ft = !exporting && this.hoverX != null && L.s.traces.includes(fid) && this.traces.get(fid);
        if (ft && ft.visible && ft.xy) {
          const hp = this.hoverPt && this.hoverPt.id === fid ? this.hoverPt : null;
          const pt = hp ? { x: ft.wave.x[hp.i], y: this.traceY(ft)[hp.i] } : this.xyAt(ft, this.hoverX), q = point(ft, L, pt);
          if (q) { add('x', -1, q[0], PM.fmtVal(pt.x, g.xunit, 5), false, 2); add('y', si, q[1], PM.fmtVal(pt.y, this.traceUnit(ft), 5), false, 2); }
        }
      });
    }
    const out = [];
    const byLine = (p, q) => p.c - q.c || p.ord - q.ord;
    const xs = req.filter((r) => r.axis === 'x').sort(byLine);
    const px = PM.packIntervals(xs.map((r) => r.c - r.w / 2), xs.map((r) => r.w), last.x0, last.x1);
    xs.forEach((r, i) => out.push({ axis: 'x', si: -1, x: px[i], y: last.y1 + 3, w: r.w, h: 15, txt: r.txt, solid: r.solid }));
    strips.forEach((L, si) => {
      const ys = req.filter((r) => r.axis === 'y' && r.si === si).sort(byLine);
      const py = PM.packIntervals(ys.map((r) => r.c - 7.5), ys.map(() => 16), L.y0, L.y1 + 1);
      ys.forEach((r, i) => out.push({ axis: 'y', si, x: Math.max(19, L.x0 - 3 - r.w), y: py[i], w: r.w, h: 15, txt: r.txt, solid: r.solid }));     // clear of the axis title
    });
    return out;
  },
  paintPills(ctx, pills, C) {
    ctx.font = '11px ' + Draw.MONO;
    for (const p of pills) {
      ctx.fillStyle = p.solid ? C.ink : C.chipBG; this.roundRect(ctx, p.x, p.y, p.w, p.h, 3); ctx.fill();
      if (!p.solid) { ctx.strokeStyle = C.chipBorder; ctx.lineWidth = 1; ctx.stroke(); }
      ctx.fillStyle = p.solid ? C.bg : C.fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(p.txt, p.x + 5, p.y + 8);
    }
  },
  dropLines(ctx, L, sx, sy, color) {
    ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx, L.y1); ctx.moveTo(sx, sy); ctx.lineTo(L.x0, sy); ctx.stroke();
    ctx.setLineDash([]);
  },
  // cursors A/B of an X-Y graph: lettered markers on every curve at the parameter; drop lines, axis pills and a
  // value label for the selected trace (labels for every trace when a strip has <= 3)
  paintCursorsXY(ctx, lay, C) {
    const { g, xr, strips } = lay;
    const pu = this.paramUnit(g);
    const { a, b } = this.cursors;
    this.xyMarkers = [];
    if (a != null && b != null) {
      const d = b - a, first = strips[0];
      const txt = `Δ${g.pname || 'p'} ${PM.fmtVal(d, pu, 4)}` + (pu === 's' && d !== 0 ? `   1/Δ ${PM.fmtVal(1 / Math.abs(d), 'Hz', 4)}` : '');
      ctx.font = '11px ' + Draw.MONO; ctx.fillStyle = C.fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(txt, (first.x0 + first.x1) / 2, first.y0 - 10);
    }
    for (const k of ['a', 'b']) {
      const v = this.cursors[k];
      if (v == null) continue;
      strips.forEach((L, si) => {
        const X = this.mapX(g, xr, L), Y = this.mapY(L.s, L.yr, L);
        const ts = L.s.traces.map((id) => this.traces.get(id)).filter((t) => t && t.visible && t.xy);
        for (const t of ts) {
          const pt = this.xyAt(t, v);
          if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || (g.xlog && pt.x <= 0) || (L.s.ylog && pt.y <= 0)) continue;
          const sx = X(pt.x), sy = Y(pt.y);
          if (sx < L.x0 || sx > L.x1 || sy < L.y0 || sy > L.y1) continue;
          const focus = t.id === this.selTrace;
          if (focus) this.dropLines(ctx, L, sx, sy, C.ink);     // pills: layoutPills
          ctx.fillStyle = C.bg; ctx.beginPath(); ctx.arc(sx, sy, 8, 0, 2 * Math.PI); ctx.fill();
          ctx.fillStyle = C.ink; ctx.beginPath(); ctx.arc(sx, sy, 6.5, 0, 2 * Math.PI); ctx.fill();
          ctx.fillStyle = this.traceColor(t, C.dark); ctx.beginPath(); ctx.arc(sx, sy, 6.5, -Math.PI / 2, Math.PI / 2, true); ctx.lineTo(sx, sy); ctx.fill();
          ctx.fillStyle = C.bg; ctx.font = 'bold 9px ' + Draw.FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(k.toUpperCase(), sx + 0.5, sy + 0.5);
          this.xyMarkers.push({ k, id: t.id, si, sx, sy });
          if (focus || ts.length <= 3) this.markerLabel(ctx, L, si, sx, sy, PM.fmtPair(pt.x, g.xunit, pt.y, this.traceUnit(t), 4), C, t.id, k);
        }
      });
    }
  },
  // label beside a marker on a curve: right, left, above or below it, whichever avoids chips and labels; else dropped
  markerLabel(ctx, L, si, sx, sy, txt, C, id, k) {
    ctx.font = '11px ' + Draw.MONO;
    const tw = Math.ceil(ctx.measureText(txt).width) + 8, th = 15;
    const cands = [[sx + 11, sy - th / 2], [sx - 11 - tw, sy - th / 2], [sx - tw / 2, sy - 11 - th], [sx - tw / 2, sy + 11]];
    const obst = (this.labelRects || []).filter((o) => o.si === si);
    const pos = cands.find(([x, y]) => x >= L.x0 + 1 && x + tw <= L.x1 - 1 && y >= L.y0 + 1 && y + th <= L.y1 - 1 &&
      !obst.some((o) => x < o.x + o.w + 2 && x + tw + 2 > o.x && y < o.y + o.h + 1 && y + th + 1 > o.y) &&
      !(this.xyMarkers || []).some((m) => m.si === si && m.sx + 8 > x && m.sx - 8 < x + tw && m.sy + 8 > y && m.sy - 8 < y + th));
    if (!pos) { this.droppedLabels = (this.droppedLabels || 0) + 1; return; }
    const [lx, ly] = pos;
    this.labelRects.push({ si, kind: 'label', x: lx, y: ly, w: tw, h: th, id, k, py: sy });
    ctx.fillStyle = C.chipBG; this.roundRect(ctx, lx, ly, tw, th, 3); ctx.fill();
    ctx.strokeStyle = C.chipBorder; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = C.fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(txt, lx + 4, ly + 8);
  },
  // hover of an X-Y graph: a dot on every visible curve at the hover parameter; the focus trace (nearest to the
  // mouse, else the selected one) gets a ring, drop lines to both axes and value pills
  paintHoverXY(ctx, lay, C) {
    const { g, xr, strips } = lay;
    const hx = this.hoverX;
    if (hx == null) return;
    const focusId = (this.hoverPt && this.hoverPt.id) || this.selTrace;
    strips.forEach((L) => {
      const X = this.mapX(g, xr, L), Y = this.mapY(L.s, L.yr, L);
      for (const id of L.s.traces) {
        const t = this.traces.get(id);
        if (!t || !t.visible || !t.xy) continue;
        // the mouse snaps to a sample: draw exactly that sample
        const hp = this.hoverPt && this.hoverPt.id === id ? this.hoverPt : null;
        const pt = hp ? { x: t.wave.x[hp.i], y: this.traceY(t)[hp.i] } : this.xyAt(t, hx);
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || (g.xlog && pt.x <= 0) || (L.s.ylog && pt.y <= 0)) continue;
        const sx = X(pt.x), sy = Y(pt.y);
        if (sx < L.x0 || sx > L.x1 || sy < L.y0 || sy > L.y1) continue;
        if (id === focusId) {
          this.dropLines(ctx, L, sx, sy, C.hair);     // pills: layoutPills
          ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(sx, sy, 7, 0, 2 * Math.PI); ctx.stroke();
        }
        this.dot(ctx, sx, sy, this.traceColor(t, C.dark), C.bg);
      }
    });
  },
  // legend chips at each strip's top-left: line sample, name, [mode], live value at the hover x
  layoutLegends(ctx, lay, exporting) {
    const hx = exporting ? null : this.hoverX;
    const rowH = 18, out = [];
    lay.strips.forEach((L, si) => {
      const ts = L.s.traces.map((id) => this.traces.get(id)).filter(Boolean);
      if (!ts.length) return;
      const left = L.x0 + 6, right = L.x1 - 6, maxW = right - left;
      const maxRows = Math.max(1, Math.floor((L.y1 - L.y0 - 8) / 2 / (rowH + 3)));
      // measure every chip, then place them in rows; the last allowed row ends with "+N more" if needed
      const chips = ts.map((t) => {
        let name = t.label + (t.wave.im ? ` [${t.mode}]` : '');
        let val = '';
        if (hx != null && t.xy) { const pt = this.xyAt(t, hx); val = Number.isFinite(pt.x) && Number.isFinite(pt.y) ? PM.fmtPair(pt.x, lay.g.xunit, pt.y, this.traceUnit(t), 4) : ''; }
        else if (hx != null) { const v = PM.valueAt(t.wave.x, this.traceY(t), hx); if (Number.isFinite(v)) val = PM.fmtVal(v, this.traceUnit(t), 4); }
        ctx.font = '11px ' + Draw.MONO;
        const vw = val ? ctx.measureText(val).width + 8 : 0;
        ctx.font = '11.5px ' + Draw.FONT;
        const fixed = 6 + 18 + 6 + vw + 7;
        if (fixed + ctx.measureText(name).width > maxW) name = this.elide(ctx, name, Math.max(30, maxW - fixed));
        const nw = ctx.measureText(name).width;
        return { t, name, val, nw, w: fixed + nw, h: rowH };
      });
      const more = (n, mx, my) => { out.push({ more: n, x: mx, y: my }); this.labelRects.push({ si, kind: 'chip', x: mx, y: my, w: 66, h: rowH }); };
      let x = left, y = L.y0 + 5, row = 0;
      for (let i = 0; i < chips.length; i++) {
        const c = chips[i];
        if (x + c.w > right && x > left) {
          if (row + 1 >= maxRows) { more(chips.length - i, x, y); break; }
          row++; x = left; y += rowH + 3;
        }
        if (row === maxRows - 1 && i < chips.length - 1) {
          let xx = x + c.w + 4, fits = true;
          for (let j = i + 1; j < chips.length; j++) { if (xx + chips[j].w > right) { fits = false; break; } xx += chips[j].w + 4; }
          if (!fits && x + c.w + 4 + 66 > right) { more(chips.length - i, x, y); break; }
        }
        c.x = x; c.y = y;
        out.push(c);
        this.labelRects.push({ si, kind: 'chip', x, y, w: c.w, h: rowH, id: c.t.id });
        x += c.w + 4;
      }
    });
    return out;
  },
  // legend chips at each strip's top-left: line sample, name, [mode], live value at the hover x
  paintLegends(ctx, chips, C, exporting) {
    for (const c of chips) {
      if (c.more) { this.moreChip(ctx, c.x, c.y, c.more, C); continue; }
      const t = c.t, { x, y, w } = c, rowH = c.h;
      ctx.globalAlpha = t.visible ? 1 : 0.45;
      ctx.fillStyle = C.chipBG; this.roundRect(ctx, x, y, w, rowH, 4); ctx.fill();
      ctx.strokeStyle = t.id === this.selTrace ? C.accent : C.chipBorder; ctx.lineWidth = 1; ctx.stroke();
      ctx.strokeStyle = this.traceColor(t, C.dark); ctx.lineWidth = Math.min(3, this.traceWidth(t) + 0.5); ctx.setLineDash(this.traceDash(t));
      ctx.beginPath(); ctx.moveTo(x + 6, y + rowH / 2); ctx.lineTo(x + 24, y + rowH / 2); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = '11.5px ' + Draw.FONT; ctx.fillStyle = C.fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(c.name, x + 30, y + rowH / 2 + 0.5);
      if (c.val) { ctx.font = '11px ' + Draw.MONO; ctx.fillStyle = C.dim; ctx.fillText(c.val, x + 30 + c.nw + 8, y + rowH / 2 + 0.5); }
      ctx.globalAlpha = 1;
      if (!exporting) this.chipRects.push({ x, y, w, h: rowH, id: t.id });
    }
  },
  moreChip(ctx, x, y, n, C) {
    ctx.font = '11.5px ' + Draw.FONT;
    const txt = `+${n} more`, w = ctx.measureText(txt).width + 12;
    ctx.fillStyle = C.chipBG; this.roundRect(ctx, x, y, w, 18, 4); ctx.fill();
    ctx.strokeStyle = C.chipBorder; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = C.dim; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(txt, x + 6, y + 9.5);
  },

  // ------------------------------------------------------------ navigator
  drawNav() {
    const g = this.active;
    if (!this.navCv || !this.navCv.isConnected || !g) return;
    const { ctx, w: W, h: H } = Draw.prepCanvas(this.navCv);
    const C = this.colors();
    const L = this.lastLayout;
    const x0 = L ? L.strips[0].x0 : 50, x1 = L ? L.strips[0].x1 : W - 16;
    const full = this.dataXRange(g), xr = this.xRange(g);
    const NL = { x0, x1 };
    this.navLayout = { g, full, NL };
    const X = this.mapX(g, full, NL);
    // envelope of the selected (else first visible) trace: one O(n) pass, cached as an image
    const t = (this.traces.get(this.selTrace) && this.graphOf(this.selTrace) === g && this.traces.get(this.selTrace)) || this.graphTraces(g).find((x) => x.visible);
    const dpr = window.devicePixelRatio || 1;
    const key = t ? `${t.id},${t.mode},${t.visible},${full},${g.xlog},${W},${H},${x0},${x1},${dpr},${C.t.id},${t.cslot},${t.color}` : '';
    if (!this.navCache || this.navCache.key !== key) {
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(W * dpr)); off.height = Math.max(1, Math.round(H * dpr));
      const c2 = off.getContext('2d');
      c2.setTransform(dpr, 0, 0, dpr, 0, 0);
      c2.fillStyle = C.bg; c2.fillRect(0, 0, W, H);
      if (t) {
        const y = this.traceY(t);
        const cols = Math.max(1, Math.round(x1 - x0));
        // columns of the strip width (x0..x1 -> 0..cols): the last sample maps to cols exactly
        const env = PM.envelope(t.wave.x, y, cols, (v) => (g.xlog && v <= 0 ? -1 : ((X(v) - x0) * cols) / Math.max(1e-9, x1 - x0)));
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < cols; i++) { if (env.mn[i] < lo) lo = env.mn[i]; if (env.mx[i] > hi) hi = env.mx[i]; }
        if (hi === lo) { hi += 1; lo -= 1; }
        const Yn = (v) => H - 4 - ((v - lo) / (hi - lo)) * (H - 8);
        const col = this.traceColor(t, C.dark);
        c2.fillStyle = alpha(col.startsWith('#') ? col : '#888888', 0.22); c2.strokeStyle = col; c2.lineWidth = 1;
        c2.beginPath();
        let started = false;
        for (let i = 0; i < cols; i++) { if (Number.isNaN(env.mx[i])) continue; if (!started) { c2.moveTo(x0 + i, Yn(env.mx[i])); started = true; } else c2.lineTo(x0 + i, Yn(env.mx[i])); }
        for (let i = cols - 1; i >= 0; i--) { if (Number.isNaN(env.mn[i])) continue; c2.lineTo(x0 + i, Yn(env.mn[i])); }
        c2.closePath(); c2.fill(); c2.stroke();
      }
      this.navCache = { key, img: off };
    }
    ctx.drawImage(this.navCache.img, 0, 0, W, H);
    // brush: the visible window; outside it dimmed
    const bx0 = Math.max(x0, X(Math.max(xr[0], full[0]))), bx1 = Math.min(x1, X(Math.min(xr[1], full[1])));
    ctx.fillStyle = alpha(C.bg, 0.6);
    ctx.fillRect(x0, 0, Math.max(0, bx0 - x0), H); ctx.fillRect(bx1, 0, Math.max(0, x1 - bx1), H);
    ctx.fillStyle = alpha(C.t.focusBorder, 0.10); ctx.fillRect(bx0, 0, Math.max(1, bx1 - bx0), H);
    ctx.strokeStyle = C.accent; ctx.lineWidth = 1; ctx.strokeRect(Math.round(bx0) + 0.5, 0.5, Math.max(1, Math.round(bx1 - bx0) - 1), H - 1);
    ctx.fillStyle = C.accent; ctx.fillRect(Math.round(bx0) - 1, H / 2 - 7, 3, 14); ctx.fillRect(Math.round(bx1) - 2, H / 2 - 7, 3, 14);
    ctx.strokeStyle = C.frame; ctx.beginPath(); ctx.moveTo(x0 - 0.5, 0); ctx.lineTo(x0 - 0.5, H); ctx.moveTo(x1 + 0.5, 0); ctx.lineTo(x1 + 0.5, H); ctx.stroke();
    this.navLayout.brush = [bx0, bx1];
  },
  bindNav() {
    const cv = this.navCv;
    const where = (e) => { const r = cv.getBoundingClientRect(); return e.clientX - r.left; };
    cv.addEventListener('mousemove', (e) => {
      const nl = this.navLayout;
      if (!nl || !nl.brush) return;
      const px = where(e), [b0, b1] = nl.brush;
      cv.style.cursor = Math.abs(px - b0) <= 5 || Math.abs(px - b1) <= 5 ? 'ew-resize' : px > b0 && px < b1 ? 'grab' : 'pointer';
    });
    cv.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const nl = this.navLayout;
      if (!nl || !nl.brush) return;
      e.preventDefault();
      const { g, full, NL } = nl;
      const U = (px) => this.unmapX(g, full, NL, Math.max(NL.x0, Math.min(NL.x1, px)));
      const X = this.mapX(g, full, NL);
      const px0 = where(e);
      let [b0, b1] = nl.brush;
      this.pushZoom(g);
      let mode;
      if (Math.abs(px0 - b0) <= 5) mode = 'l';
      else if (Math.abs(px0 - b1) <= 5) mode = 'r';
      else if (px0 > b0 && px0 < b1) mode = 'pan';
      else { const w = b1 - b0; b0 = px0 - w / 2; b1 = px0 + w / 2; mode = 'pan'; this.navSet(g, U, X, b0, b1, NL); }
      const sb0 = b0, sb1 = b1;
      const move = (ev) => {
        const d = where(ev) - px0;
        if (mode === 'l') this.navSet(g, U, X, Math.min(sb0 + d, sb1 - 4), sb1, NL);
        else if (mode === 'r') this.navSet(g, U, X, sb0, Math.max(sb1 + d, sb0 + 4), NL);
        else { const w = sb1 - sb0; let n0 = sb0 + d; n0 = Math.max(NL.x0, Math.min(NL.x1 - w, n0)); this.navSet(g, U, X, n0, n0 + w, NL); }
      };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    });
  },
  navSet(g, U, X, p0, p1, NL) {
    const a = U(Math.max(NL.x0, p0)), b = U(Math.min(NL.x1, p1));
    if (b > a) { g.xr = [a, b]; this.requestDraw(); }
  },

  // ------------------------------------------------------------ trace table
  tableCols() {
    const g = this.active;
    const multi = this.datasets.length > 1;
    const tran = g && g.kind === 'tran' && !g.xy;     // Mean/RMS need a monotonic abscissa: not in X-Y graphs
    const cols = [['vis', ''], ['sample', ''], ['name', 'Name']];
    if (multi) cols.push(['run', 'Run']);
    if (g && g.xy) cols.push(['hov', '@hover  x ; y'], ['a', 'A  x ; y'], ['b', 'B  x ; y'], ['d', 'Δx ; Δy · slope'], ['min', 'Min'], ['max', 'Max'], ['pp', 'Pk-Pk']);
    else cols.push(['hov', '@hover'], ['a', 'A'], ['b', 'B'], ['d', 'Δ (B−A)'], ['min', 'Min'], ['max', 'Max'], ['pp', 'Pk-Pk']);
    if (tran) cols.push(['mean', 'Mean'], ['rms', 'RMS']);
    return cols;
  },
  buildTable() {
    const el = this.tableEl;
    clear(el);
    this.tPills = { a: h('span', { class: 'pill', title: 'Cursor A' }), b: h('span', { class: 'pill', title: 'Cursor B' }), d: h('span', { class: 'pill', title: 'B − A' }), f: h('span', { class: 'pill', title: '1 / (B − A)' }),
      win: h('span', { class: 'pill muted', title: 'Statistics window: the visible x range' }) };
    el.append(h('div', { class: 'sim-panel-head' }, h('span', { class: 'title' }, 'TRACES'), this.tPills.a, this.tPills.b, this.tPills.d, this.tPills.f, h('div', { class: 'grow' }), this.tPills.win,
      h('button', { class: 'icon-btn', title: 'Hide the trace table (T)', onclick: () => this.toggleOpt('showTable', 'wv.table', true) }, icon('chevron-down'))));
    this.tBody = h('tbody');
    this.tHead = h('thead');
    this.tableScroll = h('div', { class: 'body' }, h('table', { class: 'sim-table wv-tt' }, this.tHead, this.tBody));
    el.append(this.tableScroll);
    this.tableKey = null;
  },
  // rebuilds the rows when the set of traces changes, otherwise only rewrites the value cells
  updateTable() {
    if (!this.tableEl || !this.tableEl.isConnected) return;
    const g = this.active;
    const cols = this.tableCols();
    const key = !g ? '' : g.id + '|' + cols.map((c) => c[0]).join(',') + '|' + this.selTrace + '|' + (this.activeStrip() || {}).id + '|' + g.strips.map((s) => s.id + ':' + s.traces.map((id) => {
      const t = this.traces.get(id); return t ? `${id}/${t.label}/${t.visible}/${t.mode}/${t.slot}/${t.cslot}/${t.color}/${t.style}/${t.width}` : '';
    }).join(',')).join(';') + '|' + currentTheme().id;
    if (key !== this.tableKey) { this.tableKey = key; this.buildRows(g, cols); }
    // header pills
    // cursors are sweep values: x itself in an ordinary graph, the parameter (time, frequency, ...) in an X-Y graph
    const u = g ? this.paramUnit(g) : '', xu = g ? this.xUnitOf(g) : '';
    const dk = g && g.xy ? 'Δ' : 'Δx';
    const { a, b } = this.cursors;
    const pill = (el, k, v) => { clear(el); el.append(h('span', { class: 'k' }, k), v); el.classList.toggle('hidden', v == null); };
    pill(this.tPills.a, 'A', a != null ? PM.fmtVal(a, u, 5) : null);
    pill(this.tPills.b, 'B', b != null ? PM.fmtVal(b, u, 5) : null);
    pill(this.tPills.d, dk, a != null && b != null ? PM.fmtVal(b - a, u, 5) : null);
    pill(this.tPills.f, `1/${dk}`, a != null && b != null && u === 's' && a !== b ? PM.fmtVal(1 / Math.abs(b - a), 'Hz', 5) : null);
    if (g) { const xr = this.xRange(g); clear(this.tPills.win); this.tPills.win.append(h('span', { class: 'k' }, 'window'), `${PM.fmtVal(xr[0], xu, 4)} … ${PM.fmtVal(xr[1], xu, 4)}`); }
    if (!g) return;
    const xr = this.xRange(g);
    for (const r of this.tRows || []) {
      const t = this.traces.get(r.id);
      if (!t) continue;
      const x = t.wave.x, y = this.traceY(t), un = this.traceUnit(t);
      if (t.xy) {     // pairs "x ; y" at the parameter values, chord slope between A and B
        const set = (k, txt) => { if (r.c[k]) r.c[k].textContent = txt; };
        const pa = this.xyAt(t, a), pb = this.xyAt(t, b), ph = this.xyAt(t, this.hoverX);
        set('hov', PM.fmtPair(ph.x, xu, ph.y, un)); set('a', PM.fmtPair(pa.x, xu, pa.y, un)); set('b', PM.fmtPair(pb.x, xu, pb.y, un));
        const dx = pb.x - pa.x, dy = pb.y - pa.y;
        set('d', Number.isFinite(dx) && Number.isFinite(dy) ? `${PM.fmtPair(dx, xu, dy, un)} · ${PM.fmtSlope(dy, dx, un, xu)}` : '—');
        const st = this.statsOf(t, xr);
        set('min', PM.fmtVal(st ? st.min : NaN, un, 5)); set('max', PM.fmtVal(st ? st.max : NaN, un, 5)); set('pp', PM.fmtVal(st ? st.pp : NaN, un, 5));
        continue;
      }
      const at = (v) => (v == null ? NaN : PM.valueAt(x, y, v));
      const ya = at(a), yb = at(b);
      const st = this.statsOf(t, xr);
      const set = (k, v, unit = un) => { if (r.c[k]) r.c[k].textContent = PM.fmtVal(v, unit, 5); };
      set('hov', at(this.hoverX)); set('a', ya); set('b', yb); set('d', yb - ya);
      set('min', st ? st.min : NaN); set('max', st ? st.max : NaN); set('pp', st ? st.pp : NaN);
      if (r.c.mean) { const cplx = !!t.wave.im; set('mean', st && !cplx ? st.mean : NaN); set('rms', st && !cplx ? st.rms : NaN); }
    }
  },
  // window statistics per (trace, displayed mode, x window): recomputed only when one of them changes
  statsOf(t, xr) {
    this.statCache = this.statCache || new Map();
    const key = `${t.mode}|${xr[0]}|${xr[1]}`;
    const c = this.statCache.get(t.id);
    if (c && c.key === key && c.wave === t.wave) return c.val;
    const val = t.xy ? PM.xyStats(t.wave.x, this.traceY(t), xr[0], xr[1]) : PM.windowStats(t.wave.x, this.traceY(t), xr[0], xr[1]);
    this.statCache.set(t.id, { key, wave: t.wave, val });
    this.statComputes = (this.statComputes || 0) + 1;
    return val;
  },
  buildRows(g, cols) {
    clear(this.tHead); clear(this.tBody);
    this.tRows = [];
    if (!g) return;
    this.tHead.append(h('tr', null, cols.map(([k, lab]) => h('th', { class: ['vis', 'sample', 'name', 'run'].includes(k) ? k : 'num' }, lab))));
    const act = this.activeStrip();
    g.strips.forEach((s, si) => {
      const units = [...new Set(this.stripUnits(s).map((x) => x || '—'))].join(', ');
      this.tBody.append(h('tr', { class: 'grp' + (s === act ? ' act' : ''), title: 'Make this the active strip', onclick: () => { this.curStrip = s; this.drawAll(); } },
        h('td', { colspan: cols.length }, `Strip ${si + 1}`, h('span', { class: 'grp-u' }, units), s === act && g.strips.length > 1 ? h('span', { class: 'grp-act' }, 'active') : null)));
      for (const id of s.traces) {
        const t = this.traces.get(id);
        if (!t) continue;
        const c = {};
        const cells = cols.map(([k]) => {
          if (k === 'vis') return h('td', { class: 'vis', title: 'Show / hide (Alt+click: solo)', onclick: (e) => { e.stopPropagation(); this.setVisible(id, e.altKey); } }, icon(t.visible ? 'eye' : 'eye-closed'));
          if (k === 'sample') return h('td', { class: 'sample' }, this.sampleEl(t, 18));
          if (k === 'name') { c.name = h('td', { class: 'name', title: `${t.expr} — ${this.dsLabel(t)} (double-click to rename)`, ondblclick: (e) => { e.stopPropagation(); this.renameInline(t, c.name); } }, t.label + (t.wave.im ? ` [${t.mode}]` : '')); return c.name; }
          if (k === 'run') return h('td', { class: 'run dim' }, this.dsLabel(t));
          c[k] = h('td', { class: 'num' }, '—');
          return c[k];
        });
        const tr = h('tr', { class: (id === this.selTrace ? 'sel' : '') + (t.visible ? '' : ' off'), 'data-id': id,
          onclick: () => { this.selTrace = id; this.curStrip = s; this.drawAll(); },
          oncontextmenu: (e) => { this.selTrace = id; this.drawAll(); Menus.popup(this.traceItems(t), e); } }, cells);
        this.tBody.append(tr);
        this.tRows.push({ id, tr, c });
      }
    });
  },
  renameInline(t, td) {
    const inp = h('input', { class: 'vs-input rename', value: t.label, spellcheck: 'false' });
    clear(td); td.append(inp);
    inp.focus(); inp.select();
    let done = false;
    const end = (ok) => { if (done) return; done = true; if (ok && inp.value.trim()) t.label = inp.value.trim(); this.tableKey = null; this.drawAll(); this.renderTreeBody(); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); });
    inp.addEventListener('blur', () => end(true));
    inp.addEventListener('click', (e) => e.stopPropagation());
  },

  // ------------------------------------------------------------ status bar
  buildStatus() {
    this.sb = { xy: h('div', { class: 'sb-item mono' }), view: h('div', { class: 'sb-item mono' }), count: h('div', { class: 'sb-item' }), pts: h('div', { class: 'sb-item' }),
      hint: h('div', { class: 'sb-item right dim-sb' }, 'Wheel zoom · Drag box · A/B cursors · F fit · Shift+F back') };
    return h('div', { class: 'statusbar wv-status' }, this.sb.xy, this.sb.view, this.sb.count, this.sb.pts, h('div', { class: 'sb-spacer' }), this.sb.hint);
  },
  updateStatus() {
    if (!this.sb) return;
    const g = this.active;
    const set = (el, s) => { el.textContent = s; el.classList.toggle('hidden', !s); };
    if (!g) { set(this.sb.xy, ''); set(this.sb.view, ''); set(this.sb.count, ''); set(this.sb.pts, ''); return; }
    const u = this.xUnitOf(g);
    const xr = this.xRange(g);
    const hp = this.hoverPx, L = hp && this.lastLayout && this.lastLayout.strips[hp.si];
    if (L && this.hoverX != null) {
      const yv = this.unmapY(L.s, L.yr, L, hp.y);
      const units = [...new Set(this.stripUnits(L.s))];
      set(this.sb.xy, `x ${PM.fmtVal(this.hoverX, u, 5)}   y ${PM.fmtVal(yv, units.length === 1 ? units[0] : '', 4)}`);
    } else set(this.sb.xy, '');
    set(this.sb.view, `view ${PM.fmtVal(xr[0], u, 4)} … ${PM.fmtVal(xr[1], u, 4)}`);
    const n = this.graphTraces(g).length;
    set(this.sb.count, `${n} trace${n === 1 ? '' : 's'}`);
    const t = this.traces.get(this.selTrace);
    set(this.sb.pts, t ? `${t.label}: ${t.wave.x.length.toLocaleString('en-US')} points` : '');
  },

  // ------------------------------------------------------------ interaction
  bindCanvas() {
    const cv = this.cv;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { px: e.clientX - r.left, py: e.clientY - r.top }; };
    const hit = (e) => {
      const { px, py } = pos(e);
      const ll = this.lastLayout;
      if (!ll) return { px, py };
      const si = ll.strips.findIndex((s) => py >= s.y0 && py <= s.y1);
      const L = si >= 0 ? ll.strips[si] : null;
      return { px, py, L, si, g: ll.g, xr: ll.xr, inX: !!ll.strips.length && px >= ll.strips[0].x0 && px <= ll.strips[0].x1 };
    };
    const cursorNear = (h0) => {
      const ll = this.lastLayout;
      if (!ll || !ll.strips.length) return null;
      if (ll.g.xy) {     // X-Y: the lettered markers on the curves
        let best = null, bd = 8;
        for (const m of this.xyMarkers || []) { const d = Math.hypot(m.sx - h0.px, m.sy - h0.py); if (d < bd) { bd = d; best = m; } }
        return best;
      }
      const X = this.mapX(ll.g, ll.xr, ll.strips[0]);
      const top = ll.strips[0].y0 - 18, bot = ll.strips[ll.strips.length - 1].y1 + 18;
      if (h0.py < top || h0.py > bot) return null;
      let best = null, bd = 5.5;
      for (const k of ['a', 'b']) { const v = this.cursors[k]; if (v == null || v < ll.xr[0] || v > ll.xr[1]) continue; const d = Math.abs(X(v) - h0.px); if (d < bd) { bd = d; best = k; } }
      return best;
    };
    const gapAt = (h0) => {
      const ll = this.lastLayout;
      if (!ll || !h0.inX) return -1;
      for (let i = 0; i < ll.strips.length - 1; i++) if (h0.py > ll.strips[i].y1 && h0.py < ll.strips[i + 1].y0) return i;
      return -1;
    };
    const chipAt = (h0) => (this.chipRects || []).find((c) => h0.px >= c.x && h0.px <= c.x + c.w && h0.py >= c.y && h0.py <= c.y + c.h);
    cv.addEventListener('mousemove', (e) => {
      if (this.dragging) return;
      const h0 = hit(e);
      this.hoverPt = null;
      if (h0.L && h0.inX && h0.g.xy) {
        // X-Y: snap to the nearest sample of the hovered strip's curves; hoverX is its parameter
        const r = this.nearestXY(h0.L, h0.px, h0.py);
        this.hoverPx = { x: h0.px, y: h0.py, si: h0.si };
        if (r) { this.hoverPt = { id: r.id, i: r.i, si: h0.si }; this.hoverX = this.traces.get(r.id).wave.p[r.i]; } else this.hoverX = null;
      } else if (h0.L && h0.inX) { this.hoverX = this.unmapX(h0.g, h0.xr, h0.L, h0.px); this.hoverPx = { x: h0.px, y: h0.py, si: h0.si }; } else { this.hoverPx = null; this.hoverX = null; }
      const cn = cursorNear(h0);
      cv.style.cursor = cn ? (cn.sx != null ? 'move' : 'ew-resize') : gapAt(h0) >= 0 ? 'row-resize' : chipAt(h0) ? 'pointer' : h0.L && h0.inX ? 'crosshair' : 'default';
      this.showTip();
      this.requestDraw();
    });
    cv.addEventListener('mouseleave', () => { if (this.dragging) return; this.hoverPx = null; this.hoverX = null; this.hoverPt = null; this.showTip(); this.requestDraw(); });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const h0 = hit(e);
      if (!h0.L) return;
      const g = h0.g;
      const now = Date.now();
      if (!this.lastWheel || now - this.lastWheel > 400) this.pushZoom(g);
      this.lastWheel = now;
      const f = Math.pow(1.0015, e.deltaY);
      if (e.ctrlKey) {
        const s = h0.L.s, yr = h0.L.yr;
        const yc = this.unmapY(s, yr, h0.L, h0.py);
        s.yr = s.ylog ? [yc * Math.pow(yr[0] / yc, f), yc * Math.pow(yr[1] / yc, f)] : [yc + (yr[0] - yc) * f, yc + (yr[1] - yc) * f];
      } else if (e.shiftKey) {
        const xr = h0.xr, d = (e.deltaY / 1000);
        this.setXR(g, g.xlog ? [xr[0] * 10 ** (d * Math.log10(xr[1] / xr[0])), xr[1] * 10 ** (d * Math.log10(xr[1] / xr[0]))] : [xr[0] + d * (xr[1] - xr[0]), xr[1] + d * (xr[1] - xr[0])]);
      } else {
        const xr = h0.xr;
        const xc = this.unmapX(g, xr, h0.L, h0.px);
        this.setXR(g, g.xlog ? [xc * Math.pow(xr[0] / xc, f), xc * Math.pow(xr[1] / xc, f)] : [xc + (xr[0] - xc) * f, xc + (xr[1] - xc) * f]);
      }
      this.requestDraw();
    }, { passive: false });
    cv.addEventListener('mousedown', (e) => {
      cv.focus();
      const h0 = hit(e);
      const ll = this.lastLayout;
      if (!ll) return;
      const drag = (move, up) => {
        this.dragging = true;
        const mv = (ev) => move(ev, pos(ev));
        const done = (ev) => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', done); this.dragging = false; if (up) up(ev, pos(ev)); this.drawAll(); };
        window.addEventListener('mousemove', mv); window.addEventListener('mouseup', done);
      };
      if (e.button === 1 && h0.L) {
        e.preventDefault();
        let lx = e.clientX;
        const g = h0.g;
        this.pushZoom(g);
        drag((ev) => {
          const xr = this.xRange(g), L = h0.L;
          const dpx = ev.clientX - lx; lx = ev.clientX;
          this.setXR(g, [this.unmapX(g, xr, L, L.x0 - dpx), this.unmapX(g, xr, L, L.x1 - dpx)]); this.requestDraw();
        });
        return;
      }
      if (e.button !== 0) return;
      // drag a cursor
      const ck = cursorNear(h0);
      if (ck && ck.sx != null) {
        // X-Y: the marker follows the nearest point of its trace to the mouse (near-ties: the closest parameter)
        e.preventDefault();
        const t = this.traces.get(ck.id), k = ck.k;
        drag((ev, p) => {
          const ll2 = this.lastLayout, L = ll2 && ll2.strips[ck.si];
          if (!L || !t) return;
          const pp = t.wave.p, cur = this.cursors[k];
          const r = this.nearestXY(L, p.px, p.py, t.id, (i) => Math.abs(pp[i] - cur));
          if (r) { this.cursors[k] = pp[r.i]; this.draw(); this.updateTable(); }
        });
        return;
      }
      if (ck) {
        e.preventDefault();
        const g = ll.g, L0 = ll.strips[0];
        drag((ev, p) => { const xr = this.xRange(g); this.cursors[ck] = this.unmapX(g, xr, L0, Math.max(L0.x0, Math.min(L0.x1, p.px))); this.requestDraw(); });
        return;
      }
      // resize two neighbouring strips
      const gi = gapAt(h0);
      if (gi >= 0) {
        e.preventDefault();
        const A = ll.strips[gi], B = ll.strips[gi + 1];
        const ha = A.y1 - A.y0, hb = B.y1 - B.y0, wa = A.s.h || 1, wb = B.s.h || 1;
        drag((ev, p) => {
          const d = Math.max(24 - ha, Math.min(hb - 24, p.py - h0.py));
          A.s.h = (wa + wb) * (ha + d) / (ha + hb); B.s.h = (wa + wb) * (hb - d) / (ha + hb);
          this.requestDraw();
        });
        return;
      }
      const chip = chipAt(h0);
      if (chip) {
        if (e.altKey) this.setVisible(chip.id, true);
        else { this.selTrace = chip.id; this.curStrip = this.stripOf(chip.id); this.drawAll(); }
        return;
      }
      if (!h0.L) return;
      // select the nearest trace in the strip, or drag a zoom box
      const x0 = h0.px, y0 = h0.py;
      let moved = false;
      drag((ev, p) => { if (Math.abs(p.px - x0) + Math.abs(p.py - y0) > 5) moved = true; if (moved) { this.zoomBox = [x0, y0, p.px, p.py]; this.requestDraw(); } }, () => {
        const zb = this.zoomBox; this.zoomBox = null;
        if (moved && zb) {
          const L = h0.L, g = h0.g, xr = h0.xr;
          this.pushZoom(g);
          const xa = this.unmapX(g, xr, L, Math.max(L.x0, Math.min(zb[0], zb[2]))), xb = this.unmapX(g, xr, L, Math.min(L.x1, Math.max(zb[0], zb[2])));
          if (Math.abs(zb[2] - zb[0]) > 4 && xb > xa) this.setXR(g, [xa, xb]);
          if (Math.abs(zb[3] - zb[1]) > 12) { const ya = this.unmapY(L.s, L.yr, L, Math.min(L.y1, Math.max(zb[1], zb[3]))), yb = this.unmapY(L.s, L.yr, L, Math.max(L.y0, Math.min(zb[1], zb[3]))); if (yb > ya) L.s.yr = [ya, yb]; }
        } else this.pickTrace(h0);
      });
    });
    cv.addEventListener('dblclick', (e) => { const h0 = hit(e); if (cursorNear(h0) || chipAt(h0)) return; this.fit(); });
    cv.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const h0 = hit(e);
      const s = h0.L ? h0.L.s : null;
      const g = this.active;
      if (s) this.curStrip = s;
      const tr = this.traces.get(this.selTrace);
      const si = g && s ? g.strips.indexOf(s) : -1;
      Menus.popup([
        { label: 'Fit', accelerator: 'F', action: () => this.fit() },
        { label: 'Previous Zoom', enabled: !!(g && g.hist && g.hist.length), action: () => this.prevZoom() },
        { label: 'Zoom to Cursors A–B', enabled: this.cursors.a != null && this.cursors.b != null, action: () => this.zoomToCursors() },
        { type: 'separator' },
        { label: 'Log X', checked: !!(g && g.xlog), enabled: !!g, action: () => this.toggleLogX() },
        s ? { label: 'Log Y (this strip)', checked: !!s.ylog, action: () => { s.ylog = !s.ylog; s.yr = null; this.drawAll(); } } : null,
        s ? { label: 'Fit Y (this strip)', action: () => { s.yr = null; this.drawAll(); } } : null,
        s && si > 0 ? { label: 'Merge with Strip Above', action: () => this.mergeStrip(g, s, -1) } : null,
        s && si >= 0 && si < g.strips.length - 1 ? { label: 'Merge with Strip Below', action: () => this.mergeStrip(g, s, 1) } : null,
        s ? { label: 'Delete Strip', action: () => this.removeStrip(g, s) } : null,
        { type: 'separator' },
        ...(tr ? this.traceItems(tr) : []),
      ], e);
    });
    // drop a signal from the results tree: onto a strip (overlay) or below the last strip (new strip)
    const dropAt = (e) => {
      const h0 = hit(e), ll = this.lastLayout, ds = this.dragSig;
      if (!ds) return null;
      if (!ll || ll.g.kind !== ds.kind || ll.g.xy) return { newStrip: true };     // a plain signal never lands in an X-Y graph
      if (h0.L) return { strip: h0.L.s };
      if (h0.py > ll.strips[ll.strips.length - 1].y1) return { newStrip: true };
      return null;
    };
    cv.addEventListener('dragover', (e) => { const t = dropAt(e); if (!t) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; const k = t.strip ? t.strip.id : 'new'; if (!this.dropTarget || this.dropTarget.k !== k) { this.dropTarget = { ...t, k }; this.requestDraw(); } });
    cv.addEventListener('dragleave', () => { this.dropTarget = null; this.requestDraw(); });
    cv.addEventListener('drop', (e) => {
      e.preventDefault();
      const t = dropAt(e), sig = this.dragSig;
      this.dropTarget = null; this.dragSig = null;
      if (!t || !sig) { this.requestDraw(); return; }
      this.plotVector(sig.ds, sig.kind, sig.name, t.strip ? { newStrip: false, strip: t.strip } : { newStrip: true });
    });
    new ResizeObserver(() => this.requestDraw()).observe(this.plotEl);
  },
  // floating readout at the mouse: x and the values of the hovered strip (DOM, follows a real mouse only)
  showTip() {
    const tip = this.tipEl;
    if (!tip) return;
    const hp = this.hoverPx, ll = this.lastLayout;
    const L = hp && ll && ll.strips[hp.si];
    if (!L || this.hoverX == null || this.dragging) { tip.classList.remove('show'); return; }
    const g = ll.g, u = this.xUnitOf(g);
    clear(tip);
    const ts = L.s.traces.map((id) => this.traces.get(id)).filter((t) => t && t.visible);
    if (g.xy) {     // the parameter, then "x ; y" of every curve of the strip at it
      tip.append(h('div', { class: 'tx num' }, `${g.pname || 'parameter'} ${PM.fmtVal(this.hoverX, this.paramUnit(g), 6)}`));
      for (const t of ts) {
        const pt = this.xyAt(t, this.hoverX);
        tip.append(h('div', { class: 'row' }, this.sampleEl(t, 14), h('span', { class: 'v num' }, PM.fmtPair(pt.x, g.xunit, pt.y, this.traceUnit(t), 5)), h('span', { class: 'n' }, t.label)));
      }
    } else tip.append(h('div', { class: 'tx num' }, PM.fmtVal(this.hoverX, u, 6)));
    for (const t of g.xy ? [] : ts) {
      const v = PM.valueAt(t.wave.x, this.traceY(t), this.hoverX);
      tip.append(h('div', { class: 'row' }, this.sampleEl(t, 14), h('span', { class: 'v num' }, PM.fmtVal(v, this.traceUnit(t), 5)), h('span', { class: 'n' }, t.label)));
    }
    tip.classList.add('show');
    const pw = this.plotEl.clientWidth, ph = this.plotEl.clientHeight;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = hp.x + 14, y = hp.y + 14;
    if (x + tw > pw - 4) x = hp.x - 14 - tw;
    if (y + th > ph - 4) y = hp.y - 14 - th;
    tip.style.left = Math.max(4, x) + 'px'; tip.style.top = Math.max(4, y) + 'px';
  },
  // nearest sample (screen distance) among the visible X-Y traces of strip L, or of trace onlyId; exact and
  // independent of the sample count beyond the reduced polyline (see PlotMath.nearestSample). -> { id, i, d } | null
  nearestXY(L, mx, my, onlyId = null, pick = null) {
    const ll = this.lastLayout;
    if (!ll) return null;
    const g = ll.g, X = this.mapX(g, ll.xr, L), Y = this.mapY(L.s, L.yr, L);
    let best = null;
    for (const id of L.s.traces) {
      if (onlyId && id !== onlyId) continue;
      const t = this.traces.get(id);
      if (!t || !t.visible || !t.xy) continue;
      const pc = this.tracePath(g, L, t, ll.xr, X, Y);
      const r = PM.nearestSample(t.wave.x, this.traceY(t), pc.red, X, Y, mx, my, pick ? { tol: 1, pick } : {});
      if (r.i >= 0 && (!best || r.d < best.d)) best = { id, i: r.i, d: r.d };
    }
    return best;
  },
  pickTrace(h0) {
    if (h0.g && h0.g.xy) { const r = this.nearestXY(h0.L, h0.px, h0.py); this.selTrace = r && r.d <= 8 ? r.id : null; this.curStrip = h0.L.s; return; }
    const L = h0.L;
    let best = null, bd = 8;
    const Y = this.mapY(L.s, L.yr, L);
    const xv = this.unmapX(h0.g, h0.xr, L, h0.px);
    for (const id of L.s.traces) {
      const tr = this.traces.get(id);
      if (!tr || !tr.visible) continue;
      const y = PM.valueAt(tr.wave.x, this.traceY(tr), xv);
      if (!Number.isFinite(y)) continue;
      const d = Math.abs(Y(y) - h0.py);
      if (d < bd) { bd = d; best = id; }
    }
    this.selTrace = best;
    this.curStrip = L.s;
  },
  traceItems(tr) {
    const items = [{ label: `${tr.label}`, enabled: false }];
    if (tr.wave.im) for (const m of ['db', 'phase', 'mag', 'real', 'imag']) items.push({ label: { db: 'dB20', phase: 'Phase', mag: 'Magnitude', real: 'Real', imag: 'Imaginary' }[m], checked: tr.mode === m, action: () => { tr.mode = m; const s = this.stripOf(tr.id); if (s) s.yr = null; this.drawAll(); } });
    items.push({ label: 'Style…', action: () => this.styleDialog(tr) });
    items.push({ label: 'Plot Against…', enabled: !tr.xy, action: () => this.plotAgainstDialog(tr) });
    items.push({ label: tr.visible ? 'Hide' : 'Show', action: () => this.setVisible(tr.id, false) });
    items.push({ label: 'Solo', action: () => this.setVisible(tr.id, true) });
    items.push({ label: 'Rename…', action: () => { const r = this.tRows && this.tRows.find((x) => x.id === tr.id); if (r) this.renameInline(tr, r.c.name); } });
    items.push({ label: 'Move to New Strip', action: () => { const g = this.graphOf(tr.id); const s = this.stripOf(tr.id); s.traces = s.traces.filter((x) => x !== tr.id); g.strips = g.strips.filter((x) => x.traces.length); const n = this.newStrip(g); n.traces.push(tr.id); g.strips.push(n); this.curStrip = n; this.render(); } });
    items.push({ label: 'Delete Trace', accelerator: 'Delete', action: () => this.removeTrace(tr.id) });
    return items;
  },
  // ---- X-Y entry points
  // the runs of the same output: traces of the graph with the same expression, one per dataset (dataset order)
  runsOf(tr) {
    const g = this.graphOf(tr.id);
    const rs = this.graphTraces(g).filter((t) => t.expr === tr.expr && t.kind === tr.kind && !t.xy);
    const byDs = new Map();
    for (const t of rs) if (!byDs.has(t.ds)) byDs.set(t.ds, t);
    return this.datasets.map((d) => byDs.get(d.id)).filter(Boolean);
  },
  // yvsy(y, x) as new X-Y traces, one per (dataset, y expression, label, slot); a new strip unless Overlay is on
  plotXY(items, xExpr) {
    let strip = null, n = 0;
    for (const it of items) {
      const ds = this.datasets.find((d) => d.id === it.ds);
      const id = ds && this.addTrace(ds, it.kind, `yvsy(${it.y}, ${xExpr})`, { label: it.label, slot: it.slot, newStrip: !strip && !this.overlay, strip });
      if (id) { n++; if (!strip) strip = this.stripOf(id); }
    }
    if (n) this.render();
    return n;
  },
  // a signal of a dataset's analysis, picked from a filterable list or typed as an expression
  // opts: { title, msg, ds, kind, runs (count; >1 shows "for all runs"), onOK(expr, allRuns) -> error text | null }
  signalDialog(opts) {
    const plot = opts.ds.plots[opts.kind];
    const names = plot.vars.slice(1).filter((v) => this.showInternal || !/[.#]/.test(v.name) || /#branch$/.test(v.name)).map((v) => ({ e: this.exprOf(v.name), u: Raw.unitOf(v.type) }));
    const filt = h('input', { class: 'vs-input', placeholder: 'Filter signals', spellcheck: 'false' });
    const expr = h('input', { class: 'vs-input mono', placeholder: 'signal or expression, e.g. v(in)  or  real(v(out))', spellcheck: 'false' });
    const list = h('div', { class: 'pick-list wv-sig-list' });
    const err = h('div', { class: 'form-error' });
    const all = opts.runs > 1 ? h('input', { type: 'checkbox', checked: true }) : null;
    let close = null;
    const ok = () => { const x = expr.value.trim(); if (!x) { err.textContent = 'Choose a signal or type an expression'; return false; } const e = opts.onOK(x, all ? all.checked : false); if (e) { err.textContent = e; return false; } return true; };
    const fill = () => {
      clear(list);
      const f = filt.value.toLowerCase();
      for (const n of names) {
        if (f && !n.e.toLowerCase().includes(f)) continue;
        list.append(h('div', { class: 'pick-row' + (expr.value === n.e ? ' sel' : ''), onclick: () => { expr.value = n.e; fill(); }, ondblclick: () => { expr.value = n.e; if (ok() && close) close(); } }, n.e, h('span', { class: 'tag' }, n.u)));
      }
      if (!list.children.length) list.append(h('div', { class: 'dim-pad' }, 'No signal matches'));
    };
    filt.addEventListener('input', fill);
    fill();
    const body = h('div', { class: 'form' }, filt, list, h('div', { class: 'form-row' }, h('label', { class: 'form-label' }, 'Expression'), expr),
      all ? h('label', { class: 'vs-check' }, all, h('span', null, `for all runs (${opts.runs}); each run keeps its colour`)) : null, err);
    close = modal(opts.title, body, [{ label: 'Cancel' }, { label: 'Plot', primary: true, action: ok }], { msg: opts.msg, width: 520 });
    this.dialog = { filt, list, expr, all, err, ok: () => { if (ok()) close(); }, fill, close };
    return this.dialog;
  },
  // "Plot Against…": the trace's expression as y against a chosen x
  plotAgainstDialog(tr) {
    const ds = this.datasets.find((d) => d.id === tr.ds);
    if (!ds || tr.xy) return null;
    const runs = this.runsOf(tr);
    return this.signalDialog({ title: `Plot ${tr.label} Against…`, msg: `X-Y graph: ${tr.expr} (y) against the chosen signal (x), over the ${KIND_LABEL[tr.kind] || tr.kind} sweep`, ds, kind: tr.kind, runs: runs.length,
      onOK: (x, allRuns) => {
        const ts = allRuns ? runs : [tr];
        this.calcErr = null;
        const n = this.plotXY(ts.map((t) => ({ ds: t.ds, kind: t.kind, y: t.expr, label: `${t.label} vs ${x}`, slot: ts.length > 1 ? t.slot : null })), x);
        return n ? null : this.calcErr || 'Nothing plotted';
      } });
  },
  // results tree: the signal as x for a y chosen in a dialog
  useAsXDialog(ds, kind, name) {
    const x = this.exprOf(name);
    return this.signalDialog({ title: `New X-Y Plot Against ${x}…`, msg: `Choose y; x = ${x}, over the ${KIND_LABEL[kind] || kind} sweep`, ds, kind, runs: 1,
      onOK: (y) => { this.calcErr = null; return this.plotXY([{ ds: ds.id, kind, y, label: `${y} vs ${x}`, slot: null }], x) ? null : this.calcErr || 'Nothing plotted'; } });
  },
  // colour (8 theme slots or a custom colour), width and dash
  styleDialog(tr) {
    const dark = currentTheme().dark;
    let cslot = tr.cslot != null ? tr.cslot : (tr.color ? null : tr.slot % PM.NSLOT), color = tr.color, width = tr.width || 'normal', style = this.traceStyle(tr);
    const sw = [];
    const custom = h('input', { type: 'color', class: 'wv-color', value: tr.color || PM.slotColor(tr.slot, dark), title: 'Custom colour' });
    const preview = h('canvas', { class: 'wv-style-preview', width: 240, height: 24 });
    const paint = () => {
      sw.forEach((el, k) => el.classList.toggle('on', color == null && cslot === k));
      custom.classList.toggle('on', color != null);
      const c = preview.getContext('2d'), col = color || PM.slotColor(cslot, dark);
      c.clearRect(0, 0, 240, 24); c.strokeStyle = col; c.lineWidth = WIDTH[width]; c.setLineDash(PM.DASH[style]); c.beginPath(); c.moveTo(8, 12); c.lineTo(232, 12); c.stroke();
      segs.forEach(([el, val, get]) => { for (const b of el.children) b.classList.toggle('on', b.dataset.v === get()); void val; });
    };
    for (let k = 0; k < PM.NSLOT; k++) sw.push(h('button', { class: 'wv-swatch', title: `Slot ${k + 1}`, style: `background:${PM.slotColor(k, dark)}`, onclick: () => { cslot = k; color = null; paint(); } }));
    custom.addEventListener('input', () => { color = custom.value; paint(); });
    const seg = (opts, get, set) => h('div', { class: 'seg' }, opts.map((o) => h('button', { 'data-v': o, onclick: () => { set(o); paint(); } }, o)));
    const wSeg = seg(['thin', 'normal', 'bold'], () => width, (v) => { width = v; });
    const sSeg = seg(['solid', 'dashed', 'dotted'], () => style, (v) => { style = v; });
    const segs = [[wSeg, null, () => width], [sSeg, null, () => style]];
    const body = h('div', { class: 'form' },
      h('div', { class: 'form-row' }, h('label', { class: 'form-label' }, 'Colour'), h('div', { class: 'wv-swatches' }, sw, custom)),
      h('div', { class: 'form-row' }, h('label', { class: 'form-label' }, 'Width'), wSeg),
      h('div', { class: 'form-row' }, h('label', { class: 'form-label' }, 'Style'), sSeg),
      h('div', { class: 'form-row' }, h('label', { class: 'form-label' }, 'Preview'), preview),
      h('div', { class: 'form-hint', style: 'margin-left:0' }, 'Slot colours follow the theme; a custom colour stays fixed.'));
    paint();
    modal(`Trace Style — ${tr.label}`, body, [
      { label: 'Reset', action: () => { tr.color = null; tr.cslot = null; tr.style = null; tr.width = 'normal'; this.navCache = null; this.drawAll(); this.renderTreeBody(); } },
      { label: 'Cancel' },
      { label: 'OK', primary: true, action: () => { tr.color = color || null; tr.cslot = color ? null : cslot; tr.style = style === PM.slotStyle(tr.slot) ? null : style; tr.width = width; this.navCache = null; this.drawAll(); this.renderTreeBody(); } },
    ], { width: 440 });
  },

  // ------------------------------------------------------------ zoom and cursors
  setXR(g, r) {
    if (!(r[1] > r[0]) || !Number.isFinite(r[0]) || !Number.isFinite(r[1])) return;
    if (g.xlog && !(r[0] > 0)) return;
    g.xr = r;
  },
  pushZoom(g) {
    if (!g) return;
    g.hist = g.hist || [];
    g.hist.push({ xr: g.xr ? [...g.xr] : null, yr: g.strips.map((s) => [s.id, s.yr ? [...s.yr] : null]), xlog: g.xlog });
    if (g.hist.length > 50) g.hist.shift();
  },
  prevZoom() {
    const g = this.active;
    if (!g || !g.hist || !g.hist.length) return;
    const z = g.hist.pop();
    g.xr = z.xr; g.xlog = z.xlog;
    for (const [id, yr] of z.yr) { const s = g.strips.find((x) => x.id === id); if (s) s.yr = yr; }
    this.navCache = null;
    this.drawAll();
  },
  fit() {
    const g = this.active;
    if (!g) return;
    if (g.xr || g.strips.some((s) => s.yr)) this.pushZoom(g);
    g.xr = null;
    for (const s of g.strips) s.yr = null;
    this.drawAll();
  },
  zoomBy(f) {
    const g = this.active;
    if (!g) return;
    const xr = this.xRange(g);
    const hx = this.hoverX;
    this.pushZoom(g);
    if (g.xlog) { const c = hx != null && hx >= xr[0] && hx <= xr[1] ? hx : Math.sqrt(xr[0] * xr[1]); this.setXR(g, [c * Math.pow(xr[0] / c, f), c * Math.pow(xr[1] / c, f)]); }
    else { const c = hx != null && hx >= xr[0] && hx <= xr[1] ? hx : (xr[0] + xr[1]) / 2; this.setXR(g, [c + (xr[0] - c) * f, c + (xr[1] - c) * f]); }
    this.drawAll();
  },
  zoomToCursors() {
    const g = this.active;
    const { a, b } = this.cursors;
    if (!g || a == null || b == null || a === b) return;
    if (g.xy) {     // X-Y: the x span of the A and B markers on the visible curves
      const xs = [];
      for (const t of this.graphTraces(g)) if (t.visible) for (const v of [a, b]) { const x = this.xyAt(t, v).x; if (Number.isFinite(x) && (!g.xlog || x > 0)) xs.push(x); }
      if (xs.length < 2 || Math.min(...xs) === Math.max(...xs)) return;
      this.pushZoom(g);
      const lo = Math.min(...xs), hi = Math.max(...xs);
      if (g.xlog) { const p = Math.pow(hi / lo, 0.05); this.setXR(g, [lo / p, hi * p]); } else { const p = (hi - lo) * 0.05; this.setXR(g, [lo - p, hi + p]); }
      this.drawAll();
      return;
    }
    this.pushZoom(g);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    if (g.xlog) { const p = Math.pow(hi / lo, 0.05); this.setXR(g, [lo / p, hi * p]); } else { const p = (hi - lo) * 0.05; this.setXR(g, [lo - p, hi + p]); }
    this.drawAll();
  },
  setCursor(k) { if (this.hoverX == null) { toast('Point at the graph, then press a or b'); return; } this.cursors[k] = this.hoverX; this.drawAll(); },
  // toolbar: remove a placed cursor, or place it at 1/3 (A) or 2/3 (B) of the view
  toggleCursor(k) {
    const g = this.active;
    if (!g) return;
    if (this.cursors[k] != null) { this.cursors[k] = null; this.drawAll(); return; }
    const f = k === 'a' ? 1 / 3 : 2 / 3;
    const t0 = g.xy && this.graphTraces(g).find((t) => t.visible && t.wave.p);
    if (t0) {     // X-Y: a third of the way along the sweep parameter of the first visible curve
      const p = t0.wave.p, lo = p[0], hi = p[p.length - 1];
      this.cursors[k] = lo + f * (hi - lo);
      this.drawAll();
      return;
    }
    const xr = this.xRange(g);
    this.cursors[k] = g.xlog ? 10 ** (Math.log10(xr[0]) + f * Math.log10(xr[1] / xr[0])) : xr[0] + f * (xr[1] - xr[0]);
    this.drawAll();
  },

  // ------------------------------------------------------------ calculator
  buildCalc() {
    const inp = h('input', { class: 'vs-input mono', placeholder: 'calculator: db20(v(out)/v(in))   cross(v(out), 0.9, 1, "rise")   deriv(v(out))   ↑↓ history', spellcheck: 'false' });
    this.calcIn = inp;
    this.histPos = null;
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') this.calc(inp.value);
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const hs = this.calcHist;
        if (!hs.length) return;
        e.preventDefault();
        let p = this.histPos == null ? hs.length : this.histPos;
        p = e.key === 'ArrowUp' ? Math.max(0, p - 1) : Math.min(hs.length, p + 1);
        this.histPos = p;
        inp.value = p < hs.length ? hs[p] : '';
        inp.setSelectionRange(inp.value.length, inp.value.length);
      } else if (e.key === 'Escape') { inp.value = ''; this.histPos = null; this.calcError(null); }
    });
    inp.addEventListener('input', () => { this.histPos = null; });
    this.calcErrEl = h('div', { class: 'wv-calc-err hidden' });
    const fx = h('button', { class: 'vs-button secondary small wv-fx', title: 'Insert a function', onclick: (e) => this.funcMenu(e) }, 'ƒx');
    this.calcError(this.calcErr);
    return h('div', { class: 'calc-row' }, fx, inp, h('button', { class: 'vs-button small', onclick: () => this.calc(inp.value) }, 'Evaluate'), this.calcErrEl);
  },
  funcMenu(e) {
    const groups = {};
    for (const [grp, name, sig, what] of FUNCS) {
      if (grp !== 'Signals' && !Expr.FN[name]) continue;
      (groups[grp] = groups[grp] || []).push({ label: `${sig}  —  ${what}`, action: () => this.insertCalc(name + '(') });
    }
    Menus.popup(Object.entries(groups).map(([label, submenu]) => ({ label, submenu })), e);
  },
  insertCalc(s) {
    const inp = this.calcIn;
    const a = inp.selectionStart != null ? inp.selectionStart : inp.value.length, b = inp.selectionEnd != null ? inp.selectionEnd : a;
    const close = s.endsWith('(') && !(inp.value[b] === ')') ? ')' : '';
    inp.value = inp.value.slice(0, a) + s + close + inp.value.slice(b);
    inp.focus();
    inp.setSelectionRange(a + s.length, a + s.length);
  },
  calc(text) {
    const t = (text || '').trim();
    if (!t) return;
    this.calcHist = this.calcHist.filter((x) => x !== t).concat([t]).slice(-50);
    store.set('wv.calcHist', this.calcHist);
    this.histPos = null;
    this.calcError(null);
    const g = this.active;
    const kind = g ? g.kind : (this.datasets[0] && Object.keys(this.datasets[0].plots).find((k) => k !== 'op'));
    const dss = this.datasets.filter((d) => d.plots[kind]);
    if (!dss.length) { this.calcError('No results to evaluate on'); return; }
    const errs = [];
    let strip = null, nums = 0;
    dss.forEach((ds, i) => {
      try {
        const v = Expr.run(t, Expr.plotContext(ds.plots[kind], ds.vars || {}));
        if (Expr.isW(v)) {
          const id = this.addTrace(ds, kind, t, { newStrip: !strip && !this.overlay, strip, label: dss.length > 1 ? `${t} ${ds.label}` : t, slot: dss.length > 1 ? i : null });
          if (id && !strip) strip = this.stripOf(id);
        } else nums++;
      } catch (e) { errs.push(`${dss.length > 1 ? ds.label + ': ' : ''}${e.message}`); }
    });
    // a number on at least one dataset: one measurement row, with a value per dataset (a failing one shows —)
    if (nums) this.addMeasure(t, kind);
    if (errs.length) this.calcError(errs.join('   '));
    this.render();
  },
  calcError(msg) {
    this.calcErr = msg;
    if (!this.calcErrEl) return;
    this.calcErrEl.textContent = msg || '';
    this.calcErrEl.title = msg || '';
    this.calcErrEl.classList.toggle('hidden', !msg);
  },

  // ------------------------------------------------------------ measurements
  // one row per expression and analysis kind: an expression already listed is not added again, its row is highlighted
  addMeasure(expr, kind) {
    let m = this.measures.find((x) => x.expr === expr && x.kind === kind);
    if (!m) { m = { id: 'm' + this.seq++, expr, kind }; this.measures.push(m); }
    this.flashMeasure = m.id;
    return m;
  },
  removeMeasure(id) { this.measures = this.measures.filter((m) => m.id !== id); this.renderMeasures(); },
  clearMeasures() { this.measures = []; this.renderMeasures(); },
  // the number of a measure on a dataset (throws with the reason when there is none), cached until the datasets change
  measureValue(m, ds) {
    const key = `${m.id}|${ds.id}`;
    let c = this.mVals.get(key);
    if (!c) {
      try {
        const v = Expr.run(m.expr, Expr.plotContext(ds.plots[m.kind], ds.vars || {}));
        c = typeof v === 'number' ? { v } : { err: Expr.isW(v) ? 'the result is a waveform, not a number' : 'the result is not a number' };
      } catch (e) { c = { err: e.message }; }
      this.mVals.set(key, c);
    }
    if (c.err != null) throw new Error(c.err);
    return c.v;
  },
  measureTable() { return measureTable(this.measures, this.datasets, (m, ds) => this.measureValue(m, ds)); },
  buildMeasures() {
    this.measEl = h('div', { class: 'wv-meas hidden' });
    this.renderMeasures();
    return this.measEl;
  },
  // the MEASUREMENTS panel: shown while there is a measure, rebuilt from measureTable() on every change
  renderMeasures() {
    const el = this.measEl;
    if (!el) return;
    clear(el);
    el.classList.toggle('hidden', !this.measures.length);
    if (!this.measures.length) { this.flashMeasure = null; if (el.isConnected) this.relayout(); return; }
    const { cols, rows } = this.measureTable();
    const fmt = (c) => (c.v != null ? PM.fmtSI(c.v, '', 6) : '—');
    const copyText = (r) => r.cells.map((c) => (c.v != null ? String(c.v) : '')).join('\t');
    const items = (r) => [
      { label: r.cells.length > 1 ? 'Copy Values' : 'Copy Value', enabled: r.cells.some((c) => c.v != null), action: () => { Host.clipboard.write(copyText(r)); toast('Copied ' + r.cells.map(fmt).join('  '), 'ok'); } },
      { label: 'Copy Expression', action: () => { Host.clipboard.write(r.m.expr); toast('Copied ' + r.m.expr, 'ok'); } },
      { label: 'Edit in Calculator', action: () => { const inp = this.calcIn; if (!inp) return; inp.value = r.m.expr; this.histPos = null; inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } },
      { type: 'separator' },
      { label: 'Delete', action: () => this.removeMeasure(r.m.id) },
      { label: 'Delete All', action: () => this.clearMeasures() },
    ];
    let flashTr = null;
    const tbody = h('tbody', null, rows.map((r) => {
      const tr = h('tr', { 'data-id': r.m.id, oncontextmenu: (e) => Menus.popup(items(r), e) },
        h('td', { class: 'expr', title: r.m.expr }, r.m.expr),
        h('td', { class: 'an' }, h('span', { class: 'pill muted' }, KIND_LABEL[r.m.kind] || r.m.kind)),
        r.cells.map((c) => (c.v != null
          ? h('td', { class: 'num val', title: `${String(c.v)}  (click to copy)`, onclick: () => { Host.clipboard.write(String(c.v)); toast('Copied ' + fmt(c), 'ok'); } }, fmt(c))
          : h('td', { class: 'num val none', title: c.err || '' }, '—'))),
        h('td', { class: 'fill' }),
        h('td', { class: 'del' }, h('button', { class: 'icon-btn', title: 'Delete this measurement', onclick: () => this.removeMeasure(r.m.id) }, icon('close'))));
      if (r.m.id === this.flashMeasure) { tr.classList.add('flash'); flashTr = tr; }
      return tr;
    }));
    const thead = h('thead', null, h('tr', null, h('th', { class: 'expr' }, 'Expression'), h('th', { class: 'an' }, 'Analysis'),
      cols.map((c) => h('th', { class: 'num val', title: c.title }, c.head)), h('th', { class: 'fill' }), h('th', { class: 'del' })));
    const body = h('div', { class: 'body' }, h('table', { class: 'sim-table wv-mt' }, thead, tbody));
    el.append(h('div', { class: 'sim-panel-head' }, h('span', { class: 'title' }, 'MEASUREMENTS'), h('span', { class: 'pill muted' }, String(rows.length)), h('div', { class: 'grow' }),
      h('button', { class: 'vs-button secondary small wv-meas-clear', title: 'Remove all measurements', onclick: () => this.clearMeasures() }, 'Clear all')), body);
    this.flashMeasure = null;
    // scroll the highlighted row into view inside the panel (not the window), once the panel is laid out
    const reveal = () => {
      if (!flashTr || !flashTr.isConnected) return;
      const top = flashTr.offsetTop - thead.offsetHeight, bot = flashTr.offsetTop + flashTr.offsetHeight;
      if (top < body.scrollTop) body.scrollTop = top; else if (bot > body.scrollTop + body.clientHeight) body.scrollTop = bot - body.clientHeight;
    };
    if (el.isConnected) { reveal(); this.relayout(); } else requestAnimationFrame(reveal);
  },
  // the Expression column is elided only when the panel is too narrow: it leaves room for the analysis tag, up to three
  // value columns and the delete button
  sizeMeasures() {
    const el = this.measEl;
    if (!el || !el.isConnected || el.classList.contains('hidden')) return;
    const n = el.querySelectorAll('thead th.val').length;
    el.style.setProperty('--wv-expr-max', Math.max(160, el.clientWidth - 110 - 100 * Math.min(n, 3)) + 'px');
  },
  // the panel changed its height: the trace table and the plot take the new space
  relayout() { this.fitPanels(); this.requestDraw(); },

  // ------------------------------------------------------------ files
  async openDialog() {
    const ts = Array.from({ length: 16 }, (_, i) => `s${i + 1}p`);
    const r = await Host.openDialog({ title: 'Open results file (ngspice raw or Touchstone)', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Results (raw, Touchstone)', extensions: ['raw', ...ts] }, { name: 'ngspice raw', extensions: ['raw'] }, { name: 'Touchstone', extensions: ts }, { name: 'All', extensions: ['*'] }] });
    for (const f of r || []) this.openFile(f);
  },
  async exportCSV() {
    const g = this.active;
    if (!g) return;
    const f = await Host.saveDialog({ title: 'Export CSV', defaultPath: 'waveforms.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!f) return;
    const n = this.graphTraces(g).filter((t) => t.visible).length;
    const e = Host.fs.writeText(f, this.csvText(g));
    toast(e || `Exported ${n} traces`, e ? 'error' : 'ok');
  },
  // CSV of the visible traces of a graph: x and y columns per trace; X-Y traces: parameter, x, y in sample order
  csvText(g) {
    const trs = this.graphTraces(g).filter((t) => t.visible);
    const cols = [];
    for (const tr of trs) {
      if (tr.xy) cols.push({ h: `${tr.wave.pname || 'parameter'} (${tr.label})`, d: tr.wave.p }, { h: `${tr.wave.xname} (${tr.label})`, d: tr.wave.x });
      else cols.push({ h: `${tr.wave.xname} (${tr.label})`, d: tr.wave.x });
      cols.push({ h: tr.label + (tr.wave.im ? ` [${tr.mode}]` : ''), d: this.traceY(tr) });
    }
    if (!cols.length) return '';
    const n = Math.max(...cols.map((c) => c.d.length));
    const lines = [cols.map((c) => `"${c.h}"`).join(',')];
    for (let i = 0; i < n; i++) lines.push(cols.map((c) => (i < c.d.length ? c.d[i] : '')).join(','));
    return lines.join('\n') + '\n';
  },
  // the plot at 2x on the theme background, with a title line (graph kind, title, date)
  renderPNG(scale = 2) {
    const g = this.active;
    if (!g) return null;
    const W = this.cv.clientWidth, H = this.cv.clientHeight, TH = 26;
    const off = document.createElement('canvas');
    off.width = Math.round(W * scale); off.height = Math.round((H + TH) * scale);
    const ctx = off.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const C = this.colors();
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H + TH);
    const d = new Date(), pad = (n) => String(n).padStart(2, '0');
    const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    ctx.font = '600 12px ' + Draw.FONT; ctx.fillStyle = C.fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const title = `${this.graphLabel(g)}${this.docTitle ? ' — ' + this.docTitle : ''}`;
    ctx.fillText(title, 12, TH / 2 + 2);
    ctx.font = '11px ' + Draw.FONT; ctx.fillStyle = C.dim; ctx.textAlign = 'right'; ctx.fillText(when, W - 14, TH / 2 + 2);
    ctx.translate(0, TH);
    this.paint(ctx, W, H, { exporting: true });
    return off;
  },
  async savePNG() {
    if (!this.active) return;
    const f = await Host.saveDialog({ title: 'Save PNG', defaultPath: 'waveforms.png', filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (!f) return;
    const e = this.writePNG(f);
    toast(e || 'Saved', e ? 'error' : 'ok');
  },
  writePNG(f) {
    const off = this.renderPNG(2);
    if (!off) return 'nothing to save';
    const bin = atob(off.toDataURL('image/png').split(',')[1]);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return Host.fs.writeBinary(f, u8);
  },

  // ------------------------------------------------------------ menus and keys
  fileMenu() {
    return [
      { label: 'Open File…', action: () => this.openDialog() },
      { label: 'Export CSV…', enabled: !!this.active, action: () => this.exportCSV() },
      { label: 'Save PNG…', enabled: !!this.active, action: () => this.savePNG() },
      { type: 'separator' },
      { label: 'Clear All', action: () => this.clearAll() },
      { label: 'Close Window', action: () => window.close() },
    ];
  },
  graphMenu() {
    const g = this.active;
    const s = this.activeStrip();
    return [
      { label: 'Fit', accelerator: 'F', action: () => this.fit() },
      { label: 'Zoom In', accelerator: '+', enabled: !!g, action: () => this.zoomBy(0.5) },
      { label: 'Zoom Out', accelerator: '-', enabled: !!g, action: () => this.zoomBy(2) },
      { label: 'Zoom to Cursors A–B', accelerator: 'Z', enabled: !!g && this.cursors.a != null && this.cursors.b != null, action: () => this.zoomToCursors() },
      { label: 'Previous Zoom', accelerator: 'Shift+F', enabled: !!(g && g.hist && g.hist.length), action: () => this.prevZoom() },
      { type: 'separator' },
      { label: 'Log X', accelerator: 'X', checked: !!(g && g.xlog), enabled: !!g, action: () => this.toggleLogX() },
      { label: 'Log Y (Active Strip)', accelerator: 'Y', checked: !!(s && s.ylog), enabled: !!s, action: () => this.toggleLogY() },
      { label: 'Grid', accelerator: 'G', checked: this.showGrid, action: () => this.toggleOpt('showGrid', 'wv.grid') },
      { label: 'Sample Points', accelerator: 'P', checked: this.showPoints, action: () => this.toggleOpt('showPoints', 'wv.points') },
      { type: 'separator' },
      { label: 'Overlay New Traces', checked: this.overlay, action: () => this.setOverlay(!this.overlay) },
      { label: 'Merge All Strips', enabled: !!(g && g.strips.length > 1), action: () => { const all = g.strips.flatMap((x) => x.traces); const n = this.newStrip(g); n.traces = all; g.strips = [n]; this.curStrip = n; this.render(); } },
      { label: 'One Strip per Trace', enabled: !!g, action: () => { const all = g.strips.flatMap((x) => x.traces); g.strips = all.map((id) => { const n = this.newStrip(g); n.traces = [id]; return n; }); this.render(); } },
      { type: 'separator' },
      { label: 'Trace Table', accelerator: 'T', checked: this.showTable, action: () => this.toggleOpt('showTable', 'wv.table', true) },
      { label: 'Navigator', accelerator: 'N', checked: this.showNav, enabled: !(g && g.xy), action: () => this.toggleNav() },
    ];
  },
  traceMenu() {
    const tr = this.traces.get(this.selTrace);
    return tr ? this.traceItems(tr) : [{ label: '(click a trace to select it)', enabled: false }];
  },
  cursorMenu() {
    return [
      { label: 'Cursor A at Mouse', accelerator: 'A', action: () => this.setCursor('a') }, { label: 'Cursor B at Mouse', accelerator: 'B', action: () => this.setCursor('b') },
      { label: 'Zoom to Cursors A–B', accelerator: 'Z', enabled: this.cursors.a != null && this.cursors.b != null, action: () => this.zoomToCursors() },
      { label: 'Clear Cursors', accelerator: 'Esc', action: () => { this.cursors = { a: null, b: null }; this.drawAll(); } },
    ];
  },
  onKey(e) {
    if (isTyping(e) || document.querySelector('.modal-overlay')) return;
    const k = keyName(e);
    if (k === 'F') this.fit();
    else if (k === 'Shift+F' || k === '[') this.prevZoom();
    else if (k === '+' || k === '=') this.zoomBy(0.5);
    else if (k === '-') this.zoomBy(2);
    else if (k === 'Z') this.zoomToCursors();
    else if (k === 'A') this.setCursor('a');
    else if (k === 'B') this.setCursor('b');
    else if (k === 'X') this.toggleLogX();
    else if (k === 'Y') this.toggleLogY();
    else if (k === 'G') this.toggleOpt('showGrid', 'wv.grid');
    else if (k === 'P') this.toggleOpt('showPoints', 'wv.points');
    else if (k === 'T') this.toggleOpt('showTable', 'wv.table', true);
    else if (k === 'N') this.toggleNav();
    else if ((k === 'Delete' || k === 'Backspace') && this.selTrace) this.removeTrace(this.selTrace);
    else if (k === 'Escape') { this.cursors = { a: null, b: null }; this.selTrace = null; this.drawAll(); }
    else return;
    e.preventDefault();
  },
};

window.Wave = Wave;
Wave.init();
