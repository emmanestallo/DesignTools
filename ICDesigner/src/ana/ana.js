'use strict';
/* global VerilogA, VerilogD, Host, h, icon, clear, applyTheme, titleBar, tbButton, Menus, modal, formDialog, promptText, confirmBox, toast, splitter, store, keyName, isTyping,
   installCloseHandler, tilde, logMsg, deepCopy, Workspace, VIEW_RE, Tech, Netlist, Raw, Expr, Flow, fmtSI, parseSI, spiceNum, Conn, Vacask, AnaView, Analyses, Syntax, currentTheme */
// Analysis environment (ANA): design, models and corners, design variables, analyses, outputs,
// parametric sweeps; runs ngspice, Xyce or VACASK and hands the results to the waveform viewer.
// Layout: run bar (simulator, run matrix, progress, run map) / setup panel | list of chosen analyses + outputs table /
// log, netlist and results tabs / status bar. Pure helpers (texts, summaries, sorting, CSV, line classes) are in anaview.js;
// the analyses (fields, checks, control lines, result files, post-processing) are in the registry, analyses.js.

const AN = Analyses;
const ANALYSIS_LABEL = Object.fromEntries(AN.ORDER.map((k) => [k, AN.get(k).label]));
const SIMS = [['ngspice', 'ngspice', 'OSDI models, Verilog co-simulation'], ['xyce', 'Xyce', 'ADMS plugins, no Verilog'], ['vacask', 'VACASK', 'Verilog-A, vaLib, transient noise']];
const RUNMAP_MAX = 200;     // more runs: progress bar and counters only
// outputs table column widths (px, as in ana.css): fixed columns without results / one run / several runs
const OUT_W = { none: 18 + 30 + 70 + 120 + 74 + 88 + 92 + 28, single: 18 + 30 + 70 + 120 + 74 + 88 + 92 + 72 + 28, multi: 18 + 30 + 70 + 120 + 74 + 88 + 92 + 92 + 72 + 28, run: 104, more: 84, expr: 170 };
const AV = AnaView;
// the analysis of an output: auto, or one of the result kinds (raw files)
const OUT_KINDS = ['auto', 'tran', 'dc', 'ac', 'noise', 'nf', 'sp', 'tf', 'pz', 'sens', 'op'];
const SPEC_RULE = 'An output counts as passing only when its spec passes in every run; a failed run fails every spec.';
// append children, skipping null (Element.append would insert the text "null")
const put = (el, ...kids) => { for (const c of kids.flat()) if (c != null && c !== false) el.append(c); return el; };

const ANA = {
  ws: null,
  state: null,
  dirty: false,
  runs: [],          // results of the last run: [{ name, dir, ok, values: {output: value}, plots, log }]
  running: null,     // { total, done, procs: [] }
  bottom: store.get('ana.bottom', 'log'),
  bottomH: store.get('ana.bottomH', 220),
  leftW: store.get('ana.leftW', 330),
  collapsed: store.get('ana.collapsed', {}),
  logSev: 'all',
  logText: '',
  logFollow: store.get('ana.logFollow', true),
  sort: { key: null, dir: 0 },
  plan: null,        // the runs of the current/last run (runList()), aligned with runStat
  runStat: null,     // [{ s: queued|running|ok|fail|skip, t0, ms }]
  outSel: new Set(),
  resSel: new Set(),

  init() {
    applyTheme();
    this.root = document.getElementById('app');
    const a = Host.launch.args || {};
    const dir = a.workspace || Host.launch.workspace;
    if (!dir || !Workspace.exists(dir)) { this.root.append(this.noWorkspace()); return; }
    this.ws = new Workspace(dir);
    this.load(a.lib, a.cell, a.view, a.state);
    // another cell, or another state view of this cell (a Library Manager double-click on it), is loaded
    Host.on('open-args', (x) => {
      const other = x.lib && (x.lib !== this.state.design.lib || x.cell !== this.state.design.cell);
      const otherState = x.lib && !other && x.state && x.state !== this.stateView();
      if ((other || otherState) && (!this.dirty || confirmBox(`Discard the unsaved changes of the state ${this.stateView()}?`, `${x.cell} ${x.state || this.defaultStateView()} is loaded instead.`, ['Discard', 'Cancel']))) this.load(x.lib, x.cell, x.view, x.state);
      Host.focus();
    });
    Host.on('settings-changed', () => { applyTheme(); this.render(); });
    installCloseHandler(() => this.dirty, () => this.saveState());
    document.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => this.fit());
    window.addEventListener('beforeunload', () => this.stopTimer());
  },
  noWorkspace() {
    return h('div', { class: 'ana-nows' }, h('div', { class: 'sim-empty' }, icon('pulse', 'icon'), h('div', { class: 'title' }, 'No workspace'),
      h('div', { class: 'hint' }, 'The Analysis window works on a testbench of a workspace. Open it from the Library Manager (a cell\'s context menu) or from the schematic editor.')));
  },

  // the state views of a cell are its views of type ana; the default one is named anastate. The window keeps the one it
  // loaded (loadedState): every save writes there (Save, Ctrl+S, saveState() without a name, the save before a run and
  // the one on close); Save State As… writes another view and makes it the loaded one.
  defaultStateView() { return 'anastate'; },
  stateView() { return this.loadedState || this.defaultStateView(); },
  // the ana views of the loaded cell, sorted (the default one first)
  stateViews() {
    const d = this.state.design;
    const names = this.ws.views(d.lib, d.cell).filter((v) => v.type === 'ana').map((v) => v.name);
    return names.sort((a, b) => (a === this.defaultStateView() ? -1 : b === this.defaultStateView() ? 1 : a.localeCompare(b)));
  },
  load(lib, cell, view, stateView = null) {
    const sv = stateView || this.defaultStateView();
    this.loadedState = sv;
    const saved = this.ws.read(lib, cell, sv);
    this.state = saved && saved.design ? deepCopy(saved) : this.defaultState(lib, cell, view);
    this.state.design = this.state.design || { lib, cell, view };
    if (view && this.ws.hasView(lib, cell, view)) this.state.design.view = view;
    this.tech = this.ws.techOf(lib) || 'sky130A';
    // a state of an older version: the analyses it does not know get their defaults, the known ones their new fields
    this.state.analyses = AN.migrate(this.state.analyses, Tech.get(this.tech));
    // version 1: freq(w) and period(w) were numbers; they are per-cycle waveforms now, so those outputs keep their values
    // as frequency(w) and 1/frequency(w). Every loaded state is version 2 from here on (Workspace.write stamps a state
    // without a version as 1, which would convert it again on its next load). Loading does not make the state dirty.
    if (!(this.state.version >= 2)) for (const o of this.state.outputs || []) if (o && typeof o.expr === 'string') o.expr = Expr.migrateV1(o.expr);
    this.state.version = 2;
    if (!this.state.models || !this.state.models.length) this.state.models = Tech.get(this.tech).models().map((m) => ({ ...m, enabled: true }));
    this.runs = [];
    this.dirty = false;
    this.lines = [];
    this.plan = null; this.runStat = null; this.lastElapsed = null;
    this.sort = { key: null, dir: 0 };
    this.outSel = new Set(); this.resSel = new Set();
    this.render();
    if (!saved) this.copyVarsFromDesign(true);
  },
  defaultState(lib, cell, view) {
    const t = Tech.get(this.ws.techOf(lib) || 'sky130A');
    return {
      version: 2,
      design: { lib, cell, view: view || 'schematic' },
      models: t.models().map((m) => ({ ...m, enabled: true })),
      corners: [], temps: '27', vars: [],
      analyses: AN.migrate({}, t),
      outputs: [], sweep: { var: '', values: '' }, options: '', controlPre: '', control: '', includes: [], annotateOp: true, parallel: 4,
      threads: '', runLimit: '', simulator: 'ngspice',
    };
  },
  setDirty() { this.dirty = true; this.updateTitle(); this.renderRunBar(); },
  sim() { const s = this.state && this.state.simulator; return s === 'xyce' || s === 'vacask' ? s : 'ngspice'; },
  simLabel() { return { ngspice: 'ngspice', xyce: 'Xyce', vacask: 'VACASK' }[this.sim()]; },
  simPath() { const t = Host.tools().tools; return { ngspice: t.ngspice, xyce: t.xyce, vacask: t.vacask }[this.sim()]; },
  setSim(v) {
    if (this.running || v === this.sim()) return;
    this.state.simulator = v;
    this.setDirty(); this.updateTitle(); this.renderStatus();
  },
  // the title names the state view that Save writes
  updateTitle() {
    const d = this.state.design;
    Host.setTitle(`Analysis — ${d.lib} ${d.cell} ${d.view} — state ${this.stateView()}${this.dirty ? ' •' : ''}`);
    if (this.bar) this.bar.setTitle(`${d.lib} / ${d.cell} / ${d.view}   ·   state ${this.stateView()}   ·   ${this.simLabel()}   ·   ${Tech.get(this.tech).short}`);
  },
  // why a state view name cannot be used ('' : it can): view-name rules, and no view of another type of that name
  stateNameError(name) {
    const d = this.state.design;
    if (!VIEW_RE.test(name || '')) return 'View names start with a letter and use letters, digits, _ . -';
    const t = this.ws.viewType(d.lib, d.cell, name);
    return t && t !== 'ana' ? `${d.cell} ${name} is a ${t} view` : '';
  },
  // write the state into the loaded state view, or, with a name, into that view, which becomes the loaded one.
  // true if written; a failure is reported with the view and the reason (Workspace.write: temporary file, then rename,
  // so the existing file stays as it was)
  saveState(name = null) {
    const d = this.state.design;
    const sv = name || this.stateView();
    const bad = name ? this.stateNameError(name) : '';
    const e = bad || this.ws.write(d.lib, d.cell, sv, 'ana', deepCopy(this.state));
    if (e) { toast(`State ${d.cell} ${sv} not saved: ${e}`, 'error'); this.log(`state ${d.cell} ${sv} not saved: ${e}`, 'error'); return false; }
    this.loadedState = sv;
    this.dirty = false;
    this.updateTitle();
    return true;
  },
  // Save State As…: a new or another state view of the cell (an existing one is replaced only when confirmed)
  async saveStateAs() {
    const d = this.state.design;
    const name = await promptText('Save State As', this.stateView() === this.defaultStateView() ? 'anastate_1' : this.stateView() + '_1',
      { label: 'State view', validate: (v) => this.stateNameError(v) || null, msg: `A view of type ana of ${d.cell}. The window then saves into it.` });
    if (!name) return false;
    if (name !== this.stateView() && this.ws.hasView(d.lib, d.cell, name)
      && !confirmBox(`Replace the state ${d.cell} ${name}?`, 'The state view exists; it is overwritten with this state.', ['Replace', 'Cancel'])) return false;
    const ok = this.saveState(name);
    if (ok) toast(`State saved as ${name}`, 'ok');
    return ok;
  },
  // Load State…: one of the ana views of the cell
  async loadStateDialog() {
    const d = this.state.design;
    const list = this.stateViews();
    if (!list.length) { toast(`${d.cell} has no saved state`, 'warn'); return; }
    const r = await formDialog('Load State', [{ key: 'view', label: 'State view', type: 'select', value: list.includes(this.stateView()) ? this.stateView() : list[0], options: list }], { ok: 'Load' });
    if (!r) return;
    if (this.dirty && !confirmBox(`Discard the unsaved changes of the state ${this.stateView()}?`, `${d.cell} ${r.view} is loaded instead.`, ['Discard', 'Cancel'])) return;
    this.load(d.lib, d.cell, d.view, r.view);
  },

  // ------------------------------------------------------------ rendering
  render() {
    clear(this.root);
    this.bar = titleBar({
      appIcon: 'pulse',
      menus: [
        { label: 'Session', items: () => this.sessionMenu() },
        { label: 'Setup', items: () => this.setupMenu() },
        { label: 'Analyses', items: () => this.analysesMenu() },
        { label: 'Variables', items: () => [{ label: 'Copy from Cellview', action: () => this.copyVarsFromDesign() }, { label: 'Add Variable…', action: () => this.addVar() }] },
        { label: 'Outputs', items: () => this.outputsMenu() },
        { label: 'Simulation', items: () => this.simMenu() },
        { label: 'Results', items: () => this.resultsMenu() },
      ],
      title: '',
      right: [
        h('button', { class: 'run-button' + (this.running ? ' running' : ''), title: 'Netlist and Run (F5)', onclick: () => (this.running ? this.stop() : this.run()) },
          icon(this.running ? 'debug-stop' : 'play'), this.running ? 'Stop' : 'Run'),
        tbButton('graph-line', 'Plot Outputs', () => this.plotOutputs()),
        tbButton('circuit-board', 'Open Schematic', () => this.openSchematic()),
        tbButton('save', 'Save State (Ctrl+S)', () => this.saveState() && toast(`State saved (${this.stateView()})`, 'ok')),
      ],
    });
    this.root.append(this.bar);
    this.updateTitle();
    this.runBarEl = h('div', { class: 'sim-toolbar ana-runbar' });
    this.runMapEl = h('div', { class: 'ana-runmap hidden' });
    const main = h('div', { class: 'ana-main' });
    const top = h('div', { class: 'ana-top' });
    this.leftEl = h('div', { class: 'ana-left' });
    this.rightEl = h('div', { class: 'ana-right' });
    top.append(this.leftEl, splitter('v', () => this.leftEl.getBoundingClientRect().width, (v) => {
      this.leftW = Math.round(Math.max(220, Math.min(620, v)));
      store.set('ana.leftW', this.leftW);
      this.fit();
    }), this.rightEl);
    this.bottomEl = h('div', { class: 'ana-bottom' });
    main.append(top, splitter('h', () => this.bottomEl.getBoundingClientRect().height, (v) => {
      this.bottomH = Math.max(80, Math.min(700, Math.round(v)));
      store.set('ana.bottomH', this.bottomH);
      this.fit();
    }, true), this.bottomEl);
    this.statusEl = h('div', { class: 'statusbar ana-status' });
    this.root.append(this.runBarEl, this.runMapEl, main, this.statusEl);
    this.fit();
    this.renderLeft();
    this.renderRight();
    this.renderBottom();
    this.renderStatus();
    this.renderRunBar();
    this.renderRunMap();
  },
  // small windows: the setup panel and the bottom panel give up space first
  // (the stored widths/heights are kept and apply again when the window grows)
  fit() {
    if (this.leftEl) this.leftEl.style.width = Math.round(Math.min(this.leftW, window.innerWidth * 0.34)) + 'px';
    if (this.bottomEl) this.bottomEl.style.height = Math.round(Math.min(this.bottomH, Math.max(90, (window.innerHeight - 150) * 0.48))) + 'px';
    this.fitVars();
  },
  // design variables: at most 40% of the setup panel, at least about three rows; the sections above give way first
  fitVars() {
    if (!this.varsScroll || !this.leftEl) return;
    const ph = this.leftEl.clientHeight || window.innerHeight * 0.6;
    this.varsScroll.style.maxHeight = Math.round(Math.max(100, ph * 0.4)) + 'px';
  },
  openSchematic() { Host.openWindow('editor', { open: this.state.design, workspace: this.ws.dir }); },

  // ------------------------------------------------------------ run bar
  matrix() {
    const s = this.state;
    const runs = this.runList();
    const temps = String(s.temps || '27').split(/[\s,]+/).filter(Boolean);
    const sweep = s.sweep.var && s.sweep.values.trim() ? expandValues(s.sweep.values).length : null;
    return { ...AV.runMatrix({ corners: s.corners.length, temps: temps.length, sweep, total: runs.length, label: runs[0] && runs[0].label }), runs };
  },
  renderRunBar() {
    const el = this.runBarEl;
    if (!el || !this.state) return;
    clear(el);
    const tools = Host.tools().tools;
    const cur = this.sim();
    el.append(h('div', { class: 'seg ana-simseg' }, SIMS.map(([v, l, what]) => {
      const have = !!tools[v];
      const off = (!have && v !== cur) || (this.running && v !== cur);
      return h('button', { class: (v === cur ? 'on' : '') + (off ? ' disabled' : ''), 'data-sim': v, 'aria-disabled': off ? 'true' : null,
        title: have ? `${l}: ${what}\n${tilde(tools[v])}` : `${l} is not installed (Library Manager › Tools › Settings sets its path)`,
        onclick: () => { if (!off) this.setSim(v); } }, l, have ? null : icon('warning', 'nf'));
    })), h('div', { class: 'tsep' }));
    const m = this.matrix();
    el.append(h('button', { class: 'pill ana-matrix' + (m.total ? '' : ' warn'), title: 'Corners × temperatures × sweep values (click: the list of runs)', onclick: (e) => this.matrixMenu(e, m.runs) },
      icon('layers'), m.text));
    const pills = AV.analysisPills(this.state.analyses, this.anaCtx());
    const issues = pills.filter((p) => p.issue);
    el.append(h('div', { class: 'ana-anpills' }, pills.length ? pills.map((p) => h('span', { class: 'pill' + (p.issue ? ' warn' : ' muted'), title: p.issue || ANALYSIS_LABEL[p.k] }, p.issue ? icon('warning') : null, p.text))
      : h('span', { class: 'pill warn', title: 'Choose an analysis (ANALYSES › Choose…) and enable it' }, icon('warning'), 'no analysis')));
    if (issues.length) el.append(h('span', { class: 'pill warn ana-incomplete', title: issues.map((p) => p.issue).join('\n') }, `${issues.length} incomplete`));
    el.append(h('div', { class: 'tspacer' }));
    const st = h('div', { class: 'ana-runstate' });
    this.rb = null;
    if (this.running) {
      const fill = h('div', { class: 'fill' });
      const txt = h('span', { class: 'ana-rtext' });
      const el2 = h('span', { class: 'num dim ana-elapsed' });
      st.append(h('div', { class: 'progress ana-prog', title: 'runs finished' }, fill), txt, el2, h('span', { class: 'kbd', title: 'Stop' }, 'Esc'));
      this.rb = { fill, txt, elapsed: el2 };
      this.updateProgress();
    } else if (this.runs.length) {
      const ok = this.runs.filter((x) => x.ok).length, n = this.runs.length;
      st.append(h('span', { class: 'pill ' + (ok === n ? 'ok' : 'err'), title: ok === n ? 'all runs finished' : `${n - ok} run${n - ok > 1 ? 's' : ''} failed (see the log)` }, icon(ok === n ? 'check' : 'error'), `${ok}/${n} ok`));
      const sp = AV.specTotals(this.summary(), this.state.outputs);
      if (sp.total) st.append(h('span', { class: 'pill ana-specs ' + (sp.pass === sp.total ? 'ok' : 'err'), title: this.specTip() }, icon(sp.pass === sp.total ? 'pass' : 'close'), `specs ${sp.pass}/${sp.total} pass`));
      if (this.lastElapsed != null) st.append(h('span', { class: 'pill muted', title: 'total run time' }, icon('watch'), AV.fmtDuration(this.lastElapsed)));
    } else {
      st.append(h('span', { class: 'dim ana-ready' }, 'ready'), h('span', { class: 'kbd', title: 'Netlist and Run' }, 'F5'));
    }
    el.append(st);
  },
  // tooltip of the specs pill: the counting rule and the failing outputs with their worst value and run
  specTip() {
    const fails = AV.specFailures(this.runs, this.state.outputs, this.summary());
    const lines = [`Specs: outputs whose spec passes / outputs with a spec. ${SPEC_RULE}`];
    if (!fails.length) lines.push('All specs pass in every run.');
    else {
      lines.push('Failing:');
      for (const f of fails) {
        const w = f.worst != null ? `worst ${fmtValue(this.runs[f.worst].values[f.name])} (${this.runs[f.worst].label})` : 'no value';
        lines.push(`  ${f.name} ${f.spec}: ${w}, ${f.pass}/${f.total} runs pass${f.failedRuns ? `, ${f.failedRuns} failed run${f.failedRuns > 1 ? 's' : ''}` : ''}`);
      }
    }
    return lines.join('\n');
  },
  matrixMenu(e, runs) {
    const items = runs.slice(0, 40).map((r) => ({ label: r.label === r.name ? r.label : `${r.label}    (${r.name})`, enabled: false, action: () => {} }));
    if (runs.length > 40) items.push({ label: `… and ${runs.length - 40} more`, enabled: false, action: () => {} });
    if (!runs.length) items.push({ label: 'no runs: the sweep values give nothing', enabled: false, action: () => {} });
    Menus.popup(items, e);
  },
  updateProgress() {
    const r = this.running;
    if (!r || !this.rb) return;
    const nRun = this.runStat ? this.runStat.filter((x) => x.s === 'running').length : 0;
    this.rb.fill.style.width = (r.total ? (100 * r.done) / r.total : 0) + '%';
    this.rb.txt.textContent = `running ${r.done}/${r.total}` + (nRun > 1 ? ` · ${nRun} active` : '');
    this.tick();
  },
  startTimer() { this.stopTimer(); this.timer = setInterval(() => this.tick(), 1000); },
  stopTimer() { if (this.timer) clearInterval(this.timer); this.timer = null; },
  tick() {
    if (!this.running || this.runT0 == null) return;
    const t = AV.fmtDuration(Math.floor((Date.now() - this.runT0) / 1000) * 1000).replace('.0 s', ' s');
    if (this.rb) this.rb.elapsed.textContent = t;
    if (this.sbElapsed) this.sbElapsed.textContent = t;
  },

  // run map: one cell per run (queued / running / ok / failed), shape and glyph as well as colour
  renderRunMap() {
    const el = this.runMapEl;
    if (!el) return;
    clear(el);
    const plan = this.plan;
    const show = plan && plan.length > 1 && plan.length <= RUNMAP_MAX && this.runStat;
    el.classList.toggle('hidden', !show);
    this.cellEls = [];
    if (!show) return;
    el.append(h('span', { class: 'ana-rm-label' }, 'RUNS'));
    const cells = h('div', { class: 'ana-cells' });
    plan.forEach((r, i) => {
      const c = h('button', { class: 'ana-cell', 'data-i': String(i), onclick: (e) => this.runMenu(i, e), oncontextmenu: (e) => { e.preventDefault(); this.runMenu(i, e); } });
      this.cellEls.push(c);
      cells.append(c);
      this.updateCell(i);
    });
    el.append(cells);
  },
  updateCell(i) {
    const c = this.cellEls && this.cellEls[i];
    if (!c) return;
    const st = this.runStat[i] || { s: 'queued' };
    const r = this.plan[i];
    const glyph = { ok: 'check', fail: 'close', running: 'circle-small-filled', skip: 'dash' }[st.s];
    c.className = 'ana-cell ' + st.s;
    clear(c);
    if (glyph) c.append(icon(glyph));
    const what = { queued: 'queued', running: 'running', ok: 'ok', fail: 'failed', skip: 'not run (stopped)' }[st.s];
    const run = this.runs.find((x) => x.name === r.name);
    c.title = `${r.label}: ${what}${st.ms != null ? ' in ' + AV.fmtDuration(st.ms) : ''}${st.s === 'fail' && run && run.error ? ' (' + run.error + ')' : ''}`;
  },
  setRunStat(i, st) {
    if (!this.runStat) return;
    this.runStat[i] = st;
    this.updateCell(i);
    this.updateProgress();
  },
  runMenu(i, e) {
    const p = this.plan[i];
    const r = this.runs.find((x) => x.name === p.name);
    const dir = r ? r.dir : Host.path.join(this.simDir(), p.name);
    Menus.popup([
      { label: `Plot ${p.label}`, enabled: !!(r && r.ok), action: () => this.plotSubset([r]) },
      { label: 'Open Run Folder', enabled: Host.fs.exists(dir), action: () => Host.openPath(dir) },
      { label: 'Show Its Log Lines', action: () => this.showRunLog(p.label) },
    ], e);
  },
  showRunLog(label) {
    this.bottom = 'log';
    this.logSev = 'all';
    this.logText = this.plan && this.plan.length > 1 ? `[${label}]` : '';
    this.renderBottom();
  },

  // ------------------------------------------------------------ status bar
  renderStatus(msg = null) {
    if (msg != null) this.statusMsg = msg;
    if (!this.statusEl) return;
    clear(this.statusEl);
    const r = this.running;
    const ok = this.runs.filter((x) => x.ok).length, n = this.runs.length;
    const dot = h('span', { class: 'state-dot' + (r ? ' run' : n ? (ok === n ? ' ok' : ' err') : '') });
    const path = this.simPath();
    this.sbElapsed = r ? h('div', { class: 'sb-item mono', title: 'elapsed' }, '') : null;
    put(this.statusEl, h('div', { class: 'sb-item' }, dot, r ? `running ${r.done}/${r.total}` : n ? `${ok}/${n} ok` : 'ready'),
      this.sbElapsed,
      h('div', { class: 'sb-item ana-sbmsg', title: this.statusMsg || '' }, this.statusMsg || ''),
      h('div', { class: 'sb-spacer' }),
      h('div', { class: 'sb-item' }, icon('chip'), Tech.get(this.tech).name),
      h('div', { class: 'sb-item' + (path ? '' : ' ana-sb-err'), title: path || `${this.simLabel()} not found (Library Manager › Tools › Settings)` },
        path ? null : icon('error'), this.simLabel() + ' ' + (path ? tilde(path) : 'NOT FOUND')));
    this.tick();
  },

  // ------------------------------------------------------------ setup panel (left)
  // collapsible section; open/closed state is remembered per id
  section(id, title, body, { actions = null, badge = null, cls = '' } = {}) {
    const sec = h('div', { class: 'ana-sec ' + cls + (this.collapsed[id] ? ' closed' : ''), 'data-sec': id });
    const chev = icon(this.collapsed[id] ? 'chevron-right' : 'chevron-down', 'chev');
    const head = h('div', { class: 'ana-sec-head', title: 'Click to collapse or expand', onclick: (e) => {
      if (e.target.closest('button, input, select, a')) return;
      this.collapsed[id] = !this.collapsed[id];
      store.set('ana.collapsed', this.collapsed);
      sec.classList.toggle('closed', !!this.collapsed[id]);
      chev.className = `codicon codicon-${this.collapsed[id] ? 'chevron-right' : 'chevron-down'} chev`;
    } }, chev, h('span', { class: 'title' }, title), badge, h('div', { class: 'grow' }), actions);
    sec.append(head, h('div', { class: 'ana-sec-body' }, body));
    return sec;
  },
  input(value, onChange, opts = {}) {
    const el = h('input', { class: opts.cls || (opts.cell ? 'ana-cellin' + (opts.mono ? ' mono' : '') : 'vs-input' + (opts.mono ? ' mono' : '')), value: value == null ? '' : value, placeholder: opts.placeholder || '', spellcheck: 'false', title: opts.title || null });
    el.addEventListener('change', () => { onChange(el.value); this.setDirty(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); e.stopPropagation(); });
    return el;
  },
  sw(on, onToggle, title) {
    return h('button', { class: 'switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(!!on), title, onclick: (e) => { e.stopPropagation(); onToggle(!on); } });
  },

  renderLeft() {
    const el = this.leftEl;
    if (!el) return;
    const keep = this.leftScroll ? this.leftScroll.scrollTop : 0;
    const keepV = this.varsScroll ? this.varsScroll.scrollTop : 0;
    clear(el);
    this.leftScroll = h('div', { class: 'ana-left-scroll' }, this.secDesign(), this.secConditions(), this.secModels(), this.secSweep());
    el.append(h('div', { class: 'sim-panel-head' }, h('span', { class: 'title' }, 'SETUP'), h('div', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: 'Collapse all sections', onclick: () => this.collapseAll(true) }, icon('collapse-all')),
      h('button', { class: 'icon-btn', title: 'Expand all sections', onclick: () => this.collapseAll(false) }, icon('expand-all'))), this.leftScroll, this.secVars());
    this.leftScroll.scrollTop = keep;
    this.varsScroll.scrollTop = keepV;
    this.fitVars();
    this.renderRunBar();
  },
  collapseAll(c) {
    for (const id of ['design', 'cond', 'models', 'sweep', 'vars']) this.collapsed[id] = c;
    store.set('ana.collapsed', this.collapsed);
    this.renderLeft();
  },
  secDesign() {
    const d = this.state.design;
    const views = this.ws.views(d.lib, d.cell).filter((v) => v.type === 'schematic' || v.type === 'config');
    const viewSel = h('select', { class: 'vs-select', onchange: (e) => { d.view = e.target.value; this.setDirty(); this.updateTitle(); } }, views.map((v) => h('option', { value: v.name, selected: v.name === d.view }, `${v.name} (${v.type})`)));
    return this.section('design', 'DESIGN', h('div', { class: 'ana-form' },
      h('div', { class: 'k' }, 'Library'), h('div', { class: 'v' }, d.lib),
      h('div', { class: 'k' }, 'Cell'), h('div', { class: 'v' }, d.cell),
      h('div', { class: 'k' }, 'View'), viewSel,
      h('div', null), h('div', null, h('span', { class: 'link ana-link', onclick: () => this.openSchematic() }, icon('circuit-board'), 'Open schematic'))));
  },
  secConditions() {
    const s = this.state;
    const temps = String(s.temps || '').split(/[\s,]+/).filter(Boolean);
    const tchips = temps.map((x, i) => {
      const bad = Number.isNaN(parseSI(x));
      return h('span', { class: 'ana-chip on' + (bad ? ' bad' : ''), 'data-temp': x, title: bad ? `"${x}" is not a number` : `${x} °C` },
        bad ? icon('warning') : null, h('span', { class: 'num' }, x), h('button', { class: 'x', title: 'Remove', onclick: () => { temps.splice(i, 1); s.temps = temps.join(' '); this.setDirty(); this.renderLeft(); } }, icon('close')));
    });
    if (!temps.length) tchips.push(h('span', { class: 'ana-chip ghost', title: 'No temperature given: the runs use 27 °C' }, h('span', { class: 'num' }, '27'), 'default'));
    const add = h('input', { class: 'vs-input mono ana-add', placeholder: 'add  -40 27 125', spellcheck: 'false', title: 'Temperatures in °C, separated by spaces (Enter adds them)' });
    const commit = () => { if (add.value.trim()) this.addTemps(add.value); };
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } e.stopPropagation(); });
    add.addEventListener('change', commit);
    const corners = Object.keys(Tech.get(this.tech).corners);
    const cchips = corners.map((c) => {
      const on = s.corners.includes(c);
      return h('button', { class: 'ana-chip' + (on ? ' on' : ''), 'data-corner': c, 'aria-pressed': String(on), title: on ? `${c}: selected` : `${c}: not selected`, onclick: () => {
        s.corners = s.corners.includes(c) ? s.corners.filter((x) => x !== c) : [...s.corners, c];
        this.setDirty(); this.renderLeft();
      } }, on ? icon('check') : null, c);
    });
    const setAll = (list) => { s.corners = list; this.setDirty(); this.renderLeft(); };
    return this.section('cond', 'CONDITIONS', [
      h('div', { class: 'ana-sub' }, h('span', null, 'Temperatures'), h('span', { class: 'dim' }, '°C')),
      h('div', { class: 'ana-chips' }, tchips, add),
      h('div', { class: 'ana-sub' }, h('span', null, 'Corners'), h('div', { class: 'grow' }),
        h('span', { class: 'link ana-qa', onclick: () => setAll([...corners]) }, 'All'), h('span', { class: 'link ana-qa', onclick: () => setAll([]) }, 'None')),
      h('div', { class: 'ana-chips' }, cchips),
      h('div', { class: 'ana-note' }, s.corners.length ? `${s.corners.length} corner${s.corners.length > 1 ? 's' : ''}: each one sets the sections of the model files.` : 'No corner selected: the model sections below are used as they are.'),
    ], { badge: h('span', { class: 'pill muted ana-badge' }, AV.plural(this.runList().length, 'run')) });
  },
  addTemps(text) {
    const s = this.state;
    const toks = text.split(/[\s,]+/).filter(Boolean);
    const bad = toks.filter((x) => Number.isNaN(parseSI(x)));
    if (bad.length) { toast(`Not a temperature: ${bad.join(' ')}`, 'error'); return; }
    const cur = String(s.temps || '').split(/[\s,]+/).filter(Boolean);
    for (const x of toks) if (!cur.includes(x)) cur.push(x);
    s.temps = cur.join(' ');
    this.setDirty(); this.renderLeft();
    const inp = this.leftEl.querySelector('.ana-add');
    if (inp) inp.focus();
  },
  secModels() {
    const s = this.state;
    const t = Tech.get(this.tech);
    const cs = s.corners;
    const rows = s.models.map((m) => {
      const byCorner = cs.length && cs.every((c) => (t.corners[c] || {})[m.role]);
      let ctl;
      if (byCorner) {
        const secs = [...new Set(cs.map((c) => t.corners[c][m.role]))];
        ctl = h('span', { class: 'pill muted ana-bycorner', title: `The selected corners set this section (${cs.map((c) => `${c}: ${t.corners[c][m.role]}`).join(', ')}).\nThe section select applies when no corner is selected (now: ${m.section}).` },
          h('span', { class: 'k' }, 'corner'), secs.length > 3 ? `${secs.length} sections` : secs.join(' '));
      } else {
        ctl = h('select', { class: 'vs-select ana-secsel', title: cs.length ? 'Not every selected corner sets this file: this section is used where a corner does not' : 'Library section', onchange: (e) => { m.section = e.target.value; this.setDirty(); } },
          [m.section, ...t.sections.filter((x) => x !== m.section && sectionFits(m, x))].map((x) => h('option', { value: x, selected: x === m.section }, x)));
      }
      const on = m.enabled !== false;
      return h('div', { class: 'ana-mrow' + (on ? '' : ' off') },
        this.sw(on, (v) => { m.enabled = v; this.setDirty(); this.renderLeft(); }, on ? 'Included (click to leave out)' : 'Left out (click to include)'),
        h('span', { class: 'nm', title: m.file }, Host.path.basename(m.file)), ctl);
    });
    const n = s.models.filter((m) => m.enabled !== false).length;
    return this.section('models', 'MODEL LIBRARIES', rows.length ? rows : h('div', { class: 'ana-note' }, 'No model library.'), { badge: h('span', { class: 'pill muted ana-badge' }, `${n}/${s.models.length}`) });
  },
  secSweep() {
    const s = this.state;
    const sw = s.sweep;
    const prev = h('div', { class: 'ana-preview' });
    const paint = (text) => {
      clear(prev);
      const has = sw.var && s.vars.some((v) => v.name === sw.var);
      if (!sw.var && !text.trim()) { prev.append(h('span', { class: 'dim' }, 'No sweep: one run per corner and temperature.')); return; }
      if (!sw.var) { prev.append(h('span', { class: 'pill muted' }, icon('info'), 'choose a variable to sweep')); return; }
      if (!has) prev.append(h('span', { class: 'pill warn', title: 'The swept variable is not among the design variables: it is set as a parameter anyway' }, icon('warning'), `${sw.var} is not a design variable`));
      if (!text.trim()) { prev.append(h('span', { class: 'pill muted' }, icon('info'), 'no values: not swept')); return; }
      const vals = expandValues(text);
      if (!vals.length) { prev.append(h('span', { class: 'pill warn', title: 'start:step:stop needs a positive step and start ≤ stop' }, icon('warning'), 'the values give no run')); return; }
      const bad = vals.filter((x) => Number.isNaN(parseSI(x)));
      prev.append(h('span', { class: 'pill info ana-sweepprev', title: vals.join(' ') }, AV.sweepPreview(vals)));
      if (bad.length) prev.append(h('span', { class: 'pill warn', title: bad.join(' ') }, icon('warning'), `not numbers: ${bad.slice(0, 3).join(' ')}${bad.length > 3 ? ' …' : ''}`));
    };
    const vin = this.input(sw.values, (v) => { sw.values = v; paint(v); }, { placeholder: '1.6 1.8 2.0  or  0:0.1:1', mono: true });
    vin.classList.add('ana-sweepvals');
    vin.addEventListener('input', () => paint(vin.value));
    const sel = h('select', { class: 'vs-select', onchange: (e) => { sw.var = e.target.value; this.setDirty(); paint(vin.value); } },
      h('option', { value: '' }, '(none)'), s.vars.map((v) => h('option', { value: v.name, selected: v.name === sw.var }, v.name)),
      sw.var && !s.vars.some((v) => v.name === sw.var) ? h('option', { value: sw.var, selected: true }, sw.var + ' (missing)') : null);
    paint(sw.values);
    return this.section('sweep', 'PARAMETRIC SWEEP', [h('div', { class: 'ana-form' }, h('div', { class: 'k' }, 'Variable'), sel, h('div', { class: 'k' }, 'Values'), vin), prev]);
  },
  secVars() {
    const s = this.state;
    const empty = s.vars.filter((v) => v.name && !String(v.value || '').trim()).length;
    // pinned below the scrolling sections: its own scroll area (fitVars sets the height cap)
    const table = s.vars.length ? h('table', { class: 'sim-table ana-vars' }, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Value'), h('th', { class: 'del' }, ''))),
      h('tbody', null, s.vars.map((v, i) => {
        const bad = v.name && !String(v.value || '').trim();
        const vin = this.input(v.value, (x) => { v.value = x.trim(); this.renderLeft(); }, { cell: true, mono: true, placeholder: 'empty', title: bad ? `${v.name} has no value: it netlists as an empty .param` : null });
        if (bad) vin.classList.add('invalid');
        return h('tr', { class: bad ? 'bad' : '' },
          h('td', null, this.input(v.name, (x) => { v.name = x.trim(); }, { cell: true })),
          h('td', null, h('div', { class: 'ana-vcell' }, bad ? icon('warning', 'ana-warnic', `${v.name} has no value: it netlists as an empty .param`) : null, vin)),
          h('td', { class: 'del' }, h('button', { class: 'icon-btn', title: 'Delete', onclick: () => { s.vars.splice(i, 1); this.setDirty(); this.renderLeft(); } }, icon('close'))));
      }))) : h('div', { class: 'ana-note' }, 'No design variables. ', h('span', { class: 'link', onclick: () => this.copyVarsFromDesign() }, 'Copy from the cellview'), ' or add one.');
    this.varsScroll = h('div', { class: 'ana-vars-scroll' }, table);
    return this.section('vars', 'DESIGN VARIABLES', this.varsScroll, { cls: 'ana-varsec',
      badge: [h('span', { class: 'pill muted ana-badge' }, String(s.vars.length)), empty ? h('span', { class: 'pill warn ana-badge', title: 'variables without a value netlist as an empty .param' }, icon('warning'), `${empty} empty`) : null],
      actions: [h('button', { class: 'icon-btn', title: 'Copy from cellview', onclick: () => this.copyVarsFromDesign() }, icon('sync')),
        h('button', { class: 'icon-btn', title: 'Add variable', onclick: () => this.addVar() }, icon('add'))],
    });
  },

  // ------------------------------------------------------------ analyses and outputs (right)
  renderRight() {
    const el = this.rightEl;
    if (!el) return;
    const keep = this.outBody ? [this.outBody.scrollTop, this.outBody.scrollLeft] : [0, 0];
    clear(el);
    el.append(this.analysesSection(), this.outputsSection());
    this.outBody.scrollTop = keep[0]; this.outBody.scrollLeft = keep[1];
    // keyboard work on the list (Space, Delete) keeps the focus on the row (or the next one) across the re-render
    if (this.focusRow) {
      const r = el.querySelector(`.ana-row[data-an="${this.focusRow}"]`) || el.querySelector('.ana-row') || el.querySelector('.ana-choose-btn');
      if (r) r.focus();
      this.focusRow = null;
    }
    this.renderRunBar();
  },
  // the list of chosen analyses (state.analyses[k].added): one row each with its switch, name, argument summary, issue,
  // set-up and remove buttons. Double-click or Enter sets it up, Space switches it, Delete removes it (its settings are
  // kept for the next time it is chosen); arrow keys move between the rows
  analysesSection() {
    const s = this.state;
    const ctx = this.anaCtx();
    const keys = AN.chosen(s.analyses);
    const rows = keys.map((k, i) => {
      const a = s.analyses[k];
      const issue = AV.analysisIssue(k, a, ctx);
      const text = AV.cardLines(k, a).filter(Boolean).join(' · ');
      const open = () => this.openAnalysis(k);
      const toggle = (v = !a.enabled) => { a.enabled = v; this.setDirty(); this.focusRow = k; this.renderRight(); };
      const row = h('div', { class: 'ana-row' + (a.enabled ? '' : ' off') + (issue ? ' warn' : ''), 'data-an': k, tabindex: '0', role: 'listitem',
        'aria-label': `${ANALYSIS_LABEL[k]}, ${a.enabled ? 'enabled' : 'disabled'}${issue ? ', ' + issue : ''}`,
        title: `${ANALYSIS_LABEL[k]}: double-click or Enter sets it up, Space switches it on or off, Delete removes it`,
        ondblclick: (e) => { if (!e.target.closest('button')) open(); },
        onkeydown: (e) => {
          if (e.target !== row) return;
          if (e.key === 'Enter') { e.preventDefault(); open(); }
          else if (e.key === ' ') { e.preventDefault(); toggle(); }
          else if (e.key === 'Delete') { e.preventDefault(); this.removeAnalysis(k); }
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const n = this.rightEl.querySelector(`.ana-row[data-an="${keys[i + (e.key === 'ArrowDown' ? 1 : -1)]}"]`);
            if (n) n.focus();
          }
        } },
        this.sw(a.enabled, (v) => toggle(v), a.enabled ? 'Enabled (click to disable)' : 'Disabled (click to enable)'),
        h('span', { class: 'nm', title: AN.get(k).desc }, ANALYSIS_LABEL[k]),
        h('span', { class: 'args mono', title: text }, text),
        issue ? h('span', { class: 'pill warn ana-row-issue', title: issue }, icon('warning'), h('span', { class: 't' }, issue.replace(/:.*$/, ''))) : null,
        h('button', { class: 'icon-btn ana-row-edit', title: 'Set up', onclick: (e) => { e.stopPropagation(); open(); } }, icon('edit')),
        h('button', { class: 'icon-btn ana-row-del', title: 'Remove from the list (its settings are kept)', onclick: (e) => { e.stopPropagation(); this.removeAnalysis(k); } }, icon('close')));
      return row;
    });
    const en = keys.filter((k) => s.analyses[k].enabled).length;
    const inc = keys.filter((k) => AV.analysisIssue(k, s.analyses[k], ctx)).length;
    const choose = h('button', { class: 'vs-button secondary small ana-choose-btn', title: 'Choose an analysis and set it up', onclick: (e) => { e.stopPropagation(); this.openAnalysis(null); } }, icon('add'), 'Choose…');
    const body = rows.length ? h('div', { class: 'ana-list', role: 'list' }, rows)
      : h('div', { class: 'ana-list-empty' }, h('span', null, 'No analysis chosen: choose the analyses to run and set them up.'),
        h('button', { class: 'vs-button secondary small ana-choose-btn', onclick: () => this.openAnalysis(null) }, icon('add'), 'Choose…'));
    return this.section('an', 'ANALYSES', body, { cls: 'ana-ansec', actions: choose,
      badge: [h('span', { class: 'pill muted ana-badge' }, `${en} enabled`), inc ? h('span', { class: 'pill warn ana-badge' }, icon('warning'), `${inc} incomplete`) : null] });
  },
  // take an analysis out of the list (its settings stay for the next time it is chosen)
  removeAnalysis(k) {
    const keys = AN.chosen(this.state.analyses);
    const i = keys.indexOf(k);
    AN.removeFrom(this.state.analyses, k);
    this.focusRow = keys[i + 1] || keys[i - 1] || null;
    if (!this.focusRow && this.rightEl && this.rightEl.contains(document.activeElement)) this.focusRow = '-';
    this.setDirty();
    this.renderRight();
  },
  // the Analyses menu: Choose…, then the chosen analyses (checked: enabled)
  analysesMenu() {
    const keys = AN.chosen(this.state.analyses);
    return [{ label: 'Choose…', action: () => this.openAnalysis(null) }, ...(keys.length ? [{ type: 'separator' }] : []),
      ...keys.map((k) => ({ label: ANALYSIS_LABEL[k] + '…', checked: !!this.state.analyses[k].enabled, action: () => this.openAnalysis(k) }))];
  },
  // the dialog opens on the first click of a button; the second click of a double-click must not reach the dialog's
  // backdrop (which closes it). k null: the first analysis not yet in the list
  openAnalysis(k) {
    if (document.querySelector('.modal-overlay')) return null;
    const p = this.chooseAnalyses(k);
    const until = Date.now() + 450;
    const guard = (e) => { window.removeEventListener('mousedown', guard, true); if (Date.now() < until) e.stopPropagation(); };
    window.addEventListener('mousedown', guard, true);
    return p;
  },
  summary() { return AV.summarize(this.runs, this.state.outputs, specCheck); },
  // type of an output's value in the first successful run
  outType(o) {
    const r = this.runs.find((x) => x.ok);
    if (!r) return null;
    const v = r.values[o.name];
    return AV.valueType(v, AV.isNum(v) ? this.analysisFor(o, r) : null);
  },
  outputsSection() {
    const s = this.state;
    const sel = s.outputs.filter((o) => this.outSel.has(o.name));
    const head = h('div', { class: 'sim-panel-head ana-outhead' }, h('span', { class: 'title' }, 'OUTPUTS'), h('span', { class: 'pill muted ana-badge' }, String(s.outputs.length)),
      sel.length ? h('span', { class: 'pill info ana-badge' }, `${sel.length} selected`) : null, h('div', { class: 'grow' }),
      sel.length ? h('button', { class: 'icon-btn', title: 'Plot the selected outputs', onclick: () => this.plotSubset(null, sel) }, icon('graph-line')) : null,
      this.runs.length > 1 ? h('button', { class: 'vs-button secondary small ana-allruns', title: 'The full run × output matrix', onclick: () => this.showResults() }, icon('table'), `All ${this.runs.length} runs`) : null,
      h('button', { class: 'icon-btn', title: 'Add signals from the schematic', onclick: () => this.addSignals() }, icon('symbol-event')),
      h('button', { class: 'icon-btn', title: 'Add a measurement (delay, gain, bandwidth, …)', onclick: (e) => Menus.popup(this.templates(), e) }, icon('beaker')),
      h('button', { class: 'icon-btn', title: 'Add expression', onclick: () => this.addOutput() }, icon('add')));
    this.outBody = h('div', { class: 'ana-outbody' });
    this.renderOutputs();
    if (this.outRO) this.outRO.disconnect();
    this.outRO = new ResizeObserver(() => { if (this.fitRunCols() !== this.nfit) this.renderOutputs(); });
    this.outRO.observe(this.outBody);
    return h('div', { class: 'ana-outsec' }, head, this.outBody);
  },
  // run columns of the outputs table that fit beside the fixed columns (the full matrix is in the Results tab)
  fitRunCols() {
    const n = this.runs.length;
    if (n <= 1) return 0;
    const w = this.outBody && this.outBody.clientWidth ? this.outBody.clientWidth : 0;
    return Math.max(0, Math.min(6, n, Math.floor((w - OUT_W.multi - OUT_W.expr - OUT_W.more) / OUT_W.run)));
  },
  renderOutputs() {
    const body = this.outBody;
    if (!body) return;
    clear(body);
    const s = this.state;
    if (!s.outputs.length) {
      body.append(h('div', { class: 'sim-empty' }, icon('symbol-event', 'icon'), h('div', { class: 'title' }, 'No outputs'),
        h('div', { class: 'hint' }, 'Outputs are signals (v(out), i(V0)) and expressions: ymax(v(out)), cross(v(out), 0.9, 1, "rise"), db20(v(out)/v(in)), bw(v(out)), ugf(v(out)), pm(v(out)).'),
        h('div', { class: 'hint' }, 'Waveform outputs with Plot on go to the waveform viewer; scalar results appear in the table. Spec: "< 1n", "> 60", "40 60".'),
        h('div', { class: 'ana-empty-acts' }, h('button', { class: 'vs-button secondary small', onclick: () => this.addSignals() }, icon('symbol-event'), 'Add signals'),
          h('button', { class: 'vs-button secondary small', onclick: (e) => Menus.popup(this.templates(), e) }, icon('beaker'), 'Measurement'),
          h('button', { class: 'vs-button secondary small', onclick: () => this.addOutput() }, icon('add'), 'Expression'))));
      this.nfit = 0;
      return;
    }
    const runs = this.runs;
    const multi = runs.length > 1;
    const sum = this.summary();
    this.nfit = this.fitRunCols();
    const showRuns = runs.slice(0, this.nfit);
    const th = (t, cls = '', title = null) => h('th', { class: cls, title }, t);
    const cols = [th('', 'c-grip'), th('', 'c-plot', 'Plot: waveform outputs go to the waveform viewer'), th('Type', 'c-type'), th('Name', 'c-name'), th('Expression', 'c-expr'), th('Analysis', 'c-an'), th('Spec', 'c-spec')];
    if (!runs.length) cols.push(th('Value', 'num c-val'));
    else if (!multi) cols.push(th('Value', 'num c-val'), th('Pass', 'c-pass', `pass/fail of the spec in this run. ${SPEC_RULE}`));
    else {
      cols.push(th('Min', 'num c-val', 'over the successful runs'), th('Max', 'num c-val', 'over the successful runs'), th('Pass', 'c-pass', `runs that meet the spec / all runs. ${SPEC_RULE}`));
      for (const r of showRuns) cols.push(th(r.label, 'num c-run', r.name));
      if (runs.length > showRuns.length) cols.push(h('th', { class: 'c-more' }, h('span', { class: 'link', title: 'The full matrix is in the Results tab', onclick: () => this.showResults() }, showRuns.length ? `+${runs.length - showRuns.length} runs` : `${runs.length} runs`, icon('arrow-right'))));
    }
    cols.push(th('', 'c-del'));
    const tbody = h('tbody');
    s.outputs.forEach((o, i) => tbody.append(this.outputRow(o, i, sum[o.name], showRuns, multi, runs.length > showRuns.length)));
    // fixed layout: the expression column takes what is left, never less than OUT_W.expr (then the body scrolls)
    const minW = (!runs.length ? OUT_W.none : multi ? OUT_W.multi + showRuns.length * OUT_W.run + (runs.length > showRuns.length ? OUT_W.more : 0) : OUT_W.single) + OUT_W.expr;
    body.append(h('table', { class: 'sim-table ana-outs' + (multi ? ' multi' : ''), style: `min-width:${minW}px` }, h('thead', null, h('tr', null, cols)), tbody));
  },
  outputRow(o, i, sm, showRuns, multi, more) {
    const s = this.state;
    const runs = this.runs;
    const type = this.outType(o);
    const typeLabel = { waveform: 'wave', scalar: 'scalar', op: 'op', error: 'error', 'n/a': 'n/a' }[type] || '—';
    const typePill = h('span', { class: 'pill ana-type ' + ({ error: 'err', 'n/a': 'warn', waveform: 'info' }[type] || 'muted'), title: type ? `${type} value` : 'known after a run' },
      type === 'waveform' ? icon('pulse') : null, typeLabel);
    const grip = h('span', { class: 'ana-grip', draggable: 'true', title: 'Drag to reorder (the order of the strips in the waveform viewer)' }, icon('gripper'));
    grip.addEventListener('dragstart', (e) => { this.dragOut = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); });
    grip.addEventListener('dragend', () => { this.dragOut = null; for (const x of this.outBody.querySelectorAll('.drop-above, .drop-below')) x.classList.remove('drop-above', 'drop-below'); });
    const plot = h('button', { class: 'ana-plot', onclick: () => { o.plot = o.plot === false; paintPlot(); this.setDirty(); } });
    const paintPlot = () => {
      const on = o.plot !== false;
      plot.classList.toggle('on', on); plot.setAttribute('aria-pressed', String(on));
      plot.title = on ? 'Plot: on (a waveform output goes to the waveform viewer)' : 'Plot: off';
      clear(plot).append(icon(on ? 'eye' : 'eye-closed'));
    };
    paintPlot();
    const spec = this.input(o.spec || '', (x) => { o.spec = x.trim(); this.renderRight(); }, { cell: true, mono: true, placeholder: '—' });
    const flag = () => { const p = AV.parseSpec(spec.value); spec.classList.toggle('invalid', !!(p && p.error)); spec.title = p && p.error ? p.error : p ? `spec ${spec.value.trim()}` : 'Spec: "< 1n", "> 60" or "40 60"'; };
    spec.addEventListener('input', flag);
    flag();
    const expr = this.input(o.expr, (x) => { o.expr = x.trim(); expr.title = o.expr; this.reevaluate(); }, { cell: true, mono: true, title: o.expr });
    const cells = [h('td', { class: 'c-grip' }, grip), h('td', { class: 'c-plot' }, plot), h('td', { class: 'c-type' }, typePill),
      h('td', { class: 'c-name' }, this.input(o.name, (x) => { o.name = x.trim(); }, { cell: true })), h('td', { class: 'c-expr' }, expr),
      h('td', { class: 'c-an' }, h('select', { class: 'vs-select ana-ansel', onchange: (e) => { o.analysis = e.target.value; this.setDirty(); this.reevaluate(); } },
        OUT_KINDS.map((x) => h('option', { value: x, selected: (o.analysis || 'auto') === x }, x)))),
      h('td', { class: 'c-spec' }, spec)];
    if (!runs.length) cells.push(h('td', { class: 'num c-val dim' }, ''));
    else if (!multi) {
      const v = runs[0].values[o.name];
      cells.push(h('td', { class: 'num c-val' }, this.valueNode(v, runs[0])), h('td', { class: 'c-pass' }, this.passPill(o.spec, specCheck(o.spec, v), sm)));
    } else {
      cells.push(h('td', { class: 'num c-val' }, sm.min == null ? h('span', { class: 'dim' }, '—') : fmtValue(sm.min)),
        h('td', { class: 'num c-val' }, sm.max == null ? h('span', { class: 'dim' }, '—') : fmtValue(sm.max)),
        h('td', { class: 'c-pass' }, o.spec ? (sm.spec && sm.spec.error ? h('span', { class: 'pill warn', title: sm.spec.error }, icon('warning'), 'spec?')
          : h('span', { class: 'pill ' + (sm.pass === sm.total ? 'ok' : 'err'), title: `${sm.pass} of ${sm.total} runs meet ${o.spec}${sm.fail ? `, ${sm.fail} fail` : ''}` }, icon(sm.pass === sm.total ? 'check' : 'close'), `${sm.pass}/${sm.total}`)) : null));
      for (const r of showRuns) {
        const v = r.values[o.name];
        const pf = specCheck(o.spec, v);
        cells.push(h('td', { class: 'num c-run', title: `${r.label}${pf === true ? ': pass' : pf === false ? ': FAIL' : ''}` }, this.valueNode(v, r), this.passMark(pf)));
      }
      if (more) cells.push(h('td', { class: 'c-more' }));
    }
    cells.push(h('td', { class: 'c-del' }, h('button', { class: 'icon-btn', title: 'Delete', onclick: () => { s.outputs.splice(i, 1); this.outSel.delete(o.name); this.setDirty(); this.renderRight(); } }, icon('close'))));
    const tr = h('tr', { class: this.outSel.has(o.name) ? 'sel' : '', 'data-out': o.name }, cells);
    // selection: click the grip, plot or type cell (Ctrl toggles); right-click: plot and order actions
    tr.addEventListener('click', (e) => {
      if (!e.target.closest('td.c-grip, td.c-type') || e.target.closest('button')) return;
      if (e.ctrlKey || e.metaKey) { if (this.outSel.has(o.name)) this.outSel.delete(o.name); else this.outSel.add(o.name); } else this.outSel = this.outSel.has(o.name) && this.outSel.size === 1 ? new Set() : new Set([o.name]);
      this.renderRight();
    });
    tr.addEventListener('contextmenu', (e) => {
      if (e.target.closest('input, select')) return;
      e.preventDefault();
      const selected = s.outputs.filter((x) => this.outSel.has(x.name));
      Menus.popup([
        { label: `Plot ${o.name}`, enabled: this.runs.some((r) => r.ok), action: () => this.plotSubset(null, [o]) },
        { label: `Plot Selected Outputs (${selected.length})`, enabled: selected.length > 0 && this.runs.some((r) => r.ok), action: () => this.plotSubset(null, selected) },
        { type: 'separator' },
        { label: 'Move Up', enabled: i > 0, action: () => this.moveOutput(i, i - 1) },
        { label: 'Move Down', enabled: i < s.outputs.length - 1, action: () => this.moveOutput(i, i + 1) },
        { type: 'separator' },
        { label: 'Delete', action: () => { s.outputs.splice(i, 1); this.outSel.delete(o.name); this.setDirty(); this.renderRight(); } },
      ], e);
    });
    tr.addEventListener('dragover', (e) => {
      if (this.dragOut == null) return;
      e.preventDefault();
      const r = tr.getBoundingClientRect();
      const below = e.clientY > r.top + r.height / 2;
      tr.classList.toggle('drop-below', below); tr.classList.toggle('drop-above', !below);
    });
    tr.addEventListener('dragleave', () => tr.classList.remove('drop-above', 'drop-below'));
    tr.addEventListener('drop', (e) => {
      if (this.dragOut == null) return;
      e.preventDefault();
      const r = tr.getBoundingClientRect();
      const below = e.clientY > r.top + r.height / 2;
      const from = this.dragOut;
      let to = i + (below ? 1 : 0);
      if (from < to) to--;
      this.dragOut = null;
      this.moveOutput(from, to);
    });
    return tr;
  },
  moveOutput(from, to) {
    const o = this.state.outputs;
    if (from === to || from < 0 || to < 0 || from >= o.length || to >= o.length) { this.renderRight(); return; }
    const [x] = o.splice(from, 1);
    o.splice(to, 0, x);
    this.setDirty(); this.renderRight();
  },
  // a result value as DOM: numbers as text, waveforms as a tag, n/a and expression errors as pills (message in the tooltip)
  valueNode(v, r) {
    if (r && !r.ok) return h('span', { class: 'dim', title: `run failed: ${r.error || ''}` }, '—');
    if (v == null) return h('span', { class: 'dim' }, '');
    if (AV.isNum(v) || typeof v === 'number') return fmtValue(v);
    if (AV.isWave(v)) return h('span', { class: 'dim ana-wave', title: `waveform (${v.analysis}): plotted in the waveform viewer` }, icon('pulse'), v.analysis);
    if (AV.isErr(v)) return h('span', { class: 'pill err', title: v }, icon('error'), 'error');
    if (v === 'n/a') return h('span', { class: 'pill muted', title: 'no analysis of this run has the signals of the expression' }, 'n/a');
    return String(v);
  },
  passMark(pf) { return pf === true ? icon('check', 'ana-pm ok', 'pass') : pf === false ? icon('close', 'ana-pm err', 'fail') : null; },
  passPill(spec, pf, sm) {
    if (!spec) return null;
    if (sm && sm.spec && sm.spec.error) return h('span', { class: 'pill warn', title: sm.spec.error }, icon('warning'), 'spec?');
    if (pf === true) return h('span', { class: 'pill ok', title: `meets ${spec}` }, icon('check'), 'pass');
    if (pf === false) return h('span', { class: 'pill err', title: `does not meet ${spec}` }, icon('close'), 'fail');
    return h('span', { class: 'pill muted', title: 'no number to check' }, 'n/a');
  },

  // ------------------------------------------------------------ bottom panel: log, netlist, results
  showResults() { this.bottom = 'results'; store.set('ana.bottom', 'results'); this.renderBottom(); },
  renderBottom() {
    const el = this.bottomEl;
    if (!el) return;
    clear(el);
    this.logEl = null;
    if (this.flushT) { clearTimeout(this.flushT); this.flushT = null; }
    this.logPending = [];
    this.logDirty = false;
    this.recountLog();
    this.logTabBadge = h('span', { class: 'ana-tabbadge' });
    const tabs = [['log', 'LOG', this.logTabBadge], ['netlist', 'NETLIST', null], ['results', 'RESULTS', this.runs.length ? h('span', { class: 'ana-tabcount' }, String(this.runs.length)) : null]];
    const tools = h('div', { class: 'ana-btools' });
    const head = h('div', { class: 'panel-header ana-bhead' }, tabs.map(([k, t, extra]) => h('div', { class: 'panel-tab' + (this.bottom === k ? ' active' : ''), 'data-tab': k, onclick: () => { this.bottom = k; store.set('ana.bottom', k); this.renderBottom(); } }, t, extra)),
      h('div', { class: 'grow' }), tools);
    const body = h('div', { class: 'panel-body ana-bbody' });
    el.append(head, body);
    if (this.bottom === 'log') this.renderLog(body, tools);
    else if (this.bottom === 'netlist') this.renderNetlist(body, tools);
    else this.renderResults(body, tools);
    this.paintLogCounts();
  },

  // log: ANA.lines is the source of truth; log() appends in O(1) (batched DOM appends), filters re-render
  recountLog() { this.logC = AV.logCounts(this.lines || []); this.logCRef = this.lines; },
  logFilterSpec() { return { sev: this.logSev, text: this.logText }; },
  renderLog(body, tools) {
    const c = this.logC;
    this.logSeg = {};
    const seg = h('div', { class: 'seg compact-num ana-logseg' }, [['all', 'All', null], ['warn', 'Warnings', 'warning'], ['error', 'Errors', 'error']].map(([k, l, ic]) => {
      const n = h('span', { class: 'n num' }, String(k === 'all' ? c.all : c[k]));
      this.logSeg[k] = n;
      return h('button', { class: this.logSev === k ? 'on' : '', 'data-sev': k, title: { all: 'All lines', warn: 'Warnings only', error: 'Errors only' }[k], onclick: () => { this.logSev = k; this.renderBottom(); } }, ic ? icon(ic, 'sev-' + k) : null, l, n);
    }));
    const filt = h('input', { class: 'vs-input ana-logfilt', placeholder: 'Filter', value: this.logText, spellcheck: 'false', title: 'Show lines containing this text' });
    filt.addEventListener('input', () => { this.logText = filt.value; this.renderLogRows(); this.paintLogCounts(); });
    filt.addEventListener('keydown', (e) => { if (e.key === 'Escape' && filt.value) { filt.value = ''; this.logText = ''; this.renderLogRows(); } e.stopPropagation(); });
    const follow = h('button', { class: 'icon-btn ana-tog' + (this.logFollow ? ' on' : ''), title: 'Auto-scroll to new lines', 'aria-pressed': String(this.logFollow), onclick: () => {
      this.logFollow = !this.logFollow; store.set('ana.logFollow', this.logFollow);
      follow.classList.toggle('on', this.logFollow); follow.setAttribute('aria-pressed', String(this.logFollow));
      if (this.logFollow) body.scrollTop = body.scrollHeight;
    } }, icon('fold-down'));
    this.logShown = h('span', { class: 'dim ana-shown' });
    tools.append(seg, filt, this.logShown, follow,
      h('button', { class: 'icon-btn', title: 'Copy the shown lines', onclick: () => { const t = AV.logFilter(this.lines || [], this.logFilterSpec()).map((l) => l.text).join('\n'); Host.clipboard.write(t); toast('Log copied', 'ok'); } }, icon('copy')),
      h('button', { class: 'icon-btn', title: 'Clear', onclick: () => { this.lines = []; this.renderBottom(); } }, icon('clear-all')));
    this.logBody = body;
    this.logEl = h('div', { class: 'ana-log selectable' });
    body.append(this.logEl);
    this.renderLogRows();
  },
  logRow(l) {
    const [run, rest] = AV.splitRunPrefix(l.text);
    const g = l.kind === 'error' ? icon('error') : l.kind === 'warn' ? icon('warning') : l.kind === 'ok' ? icon('pass') : null;
    return h('div', { class: 'ana-ll' + (l.kind ? ' ' + l.kind : '') }, h('span', { class: 'g' }, g), run ? h('span', { class: 'pill muted rp' }, run) : null, h('span', { class: 't' }, rest));
  },
  renderLogRows() {
    const el = this.logEl;
    if (!el) return;
    clear(el);
    this.logPending = [];
    this.logDirty = false;
    const f = this.logFilterSpec();
    const lines = this.lines || [];
    const frag = document.createDocumentFragment();
    let n = 0;
    for (const l of lines) if (AV.logMatch(l, f)) { frag.append(this.logRow(l)); n++; }
    el.append(frag);
    this.logN = n;
    if (!lines.length) el.append(h('div', { class: 'ana-log-empty dim' }, 'No messages yet. Run (F5) netlists the design and simulates it; messages of the simulator appear here.'));
    else if (!n) el.append(h('div', { class: 'ana-log-empty dim' }, 'No line matches the filter.'));
    this.paintLogCounts();
    if (this.logFollow && this.logBody) this.logBody.scrollTop = this.logBody.scrollHeight;
  },
  paintLogCounts() {
    const c = this.logC || { all: 0, warn: 0, error: 0 };
    if (this.logSeg && this.logEl) { this.logSeg.all.textContent = String(c.all); this.logSeg.warn.textContent = String(c.warn); this.logSeg.error.textContent = String(c.error); }
    if (this.logShown && this.logEl) this.logShown.textContent = this.logSev !== 'all' || this.logText ? `${this.logN || 0} shown` : '';
    if (this.logTabBadge) {
      clear(this.logTabBadge);
      if (c.error) this.logTabBadge.append(h('span', { class: 'count-pill err', title: `${c.error} error lines` }, String(c.error)));
      else if (c.warn) this.logTabBadge.append(h('span', { class: 'ana-tabcount', title: `${c.warn} warning lines` }, String(c.warn)));
    }
  },
  log(text, kind = '') {
    this.lines = this.lines || [];
    const l = { text, kind };
    this.lines.push(l);
    if (this.logCRef !== this.lines) this.recountLog();
    else { this.logC.all++; if (kind === 'warn') this.logC.warn++; else if (kind === 'error') this.logC.error++; }
    if (this.lines.length > 8000) { this.lines.splice(0, 2000); this.recountLog(); this.logDirty = true; }
    if (this.bottom === 'log' && this.logEl && !this.logDirty && AV.logMatch(l, this.logFilterSpec())) this.logPending.push(l);
    if (!this.flushT) this.flushT = setTimeout(() => this.flushLog(), 30);
  },
  flushLog() {
    this.flushT = null;
    if (this.bottom === 'log' && this.logEl) {
      if (this.logDirty) this.renderLogRows();
      else if (this.logPending.length) {
        const empty = this.logEl.querySelector('.ana-log-empty');
        if (empty) empty.remove();
        const frag = document.createDocumentFragment();
        for (const l of this.logPending) frag.append(this.logRow(l));
        this.logN = (this.logN || 0) + this.logPending.length;
        this.logPending = [];
        this.logEl.append(frag);
        if (this.logFollow && this.logBody) this.logBody.scrollTop = this.logBody.scrollHeight;
      }
    }
    this.logPending = [];
    this.paintLogCounts();
  },

  // netlist: line numbers and light colouring with DOM spans (never innerHTML from the deck)
  renderNetlist(body, tools) {
    const deck = this.lastDeck;
    const dir = this.runs.length ? this.runs[0].dir : this.lastDeck ? Host.path.join(this.simDir(), 'netlist') : null;
    const nlines = deck ? deck.split('\n').length : 0;
    put(tools, deck ? h('span', { class: 'pill muted' }, `${nlines} lines`) : null,
      h('button', { class: 'icon-btn' + (deck ? '' : ' disabled'), title: 'Copy the netlist', onclick: () => { Host.clipboard.write(deck); toast('Netlist copied', 'ok'); } }, icon('copy')),
      h('button', { class: 'icon-btn' + (dir && Host.fs.exists(dir) ? '' : ' disabled'), title: dir ? `Open the run folder (${tilde(dir)})` : 'Open the run folder', onclick: () => Host.openPath(dir) }, icon('folder-opened')));
    if (!deck) {
      body.append(h('div', { class: 'sim-empty' }, icon('list-flat', 'icon'), h('div', { class: 'title' }, 'No netlist yet'),
        h('div', { class: 'hint' }, 'Run (F5) or Simulation › Netlist (show) writes the netlist of the first run.')));
      return;
    }
    const sc = Syntax.colors(currentTheme());
    const view = h('div', { class: 'ana-nl selectable', style: `--nl-cmt:${sc.comment};--nl-dir:${sc.directive};--nl-el:${sc.ident};--nl-cont:${sc.keyword};--nl-ctl:${sc.system}` });
    const frag = document.createDocumentFragment();
    AV.netlistLines(deck).forEach((ln, i) => {
      frag.append(h('div', { class: 'ana-nl-line ' + ln.cls }, h('span', { class: 'ln' }, String(i + 1)), h('span', { class: 'code' }, ln.segs.map((sg) => (sg.c ? h('span', { class: sg.c }, sg.t) : sg.t)))));
    });
    view.append(frag);
    body.append(view);
  },

  // results: one row per run, sortable output columns, pinned min/max/mean, worst case of each spec marked
  renderResults(body, tools) {
    const runs = this.runs;
    const outs = this.state.outputs;
    const ok = runs.filter((r) => r.ok).length;
    put(tools, runs.length ? h('span', { class: 'pill ' + (ok === runs.length ? 'ok' : 'err') }, icon(ok === runs.length ? 'check' : 'error'), `${ok}/${runs.length} ok`) : null,
      this.sort.key ? h('button', { class: 'vs-button secondary small', title: 'Back to run order', onclick: () => { this.sort = { key: null, dir: 0 }; this.renderBottom(); } }, icon('list-ordered'), 'Run order') : null,
      h('button', { class: 'icon-btn' + (this.resSel.size ? '' : ' disabled'), title: 'Plot the selected runs', onclick: () => this.plotSubset(runs.filter((r) => this.resSel.has(r.name))) }, icon('graph-line')),
      h('button', { class: 'vs-button secondary small ana-csv' + (runs.length ? '' : ' disabled'), title: 'Export the results as CSV (runs × outputs)', disabled: !runs.length, onclick: () => this.exportCSV() }, icon('export'), 'CSV'));
    if (!runs.length) {
      body.append(h('div', { class: 'sim-empty' }, icon('table', 'icon'), h('div', { class: 'title' }, 'No results yet'),
        h('div', { class: 'hint' }, 'Run (F5) to simulate: each run (corner × temperature × sweep value) gets a row with its output values.'),
        h('div', { class: 'keys' }, h('span', null, h('span', { class: 'kbd' }, 'F5')), h('span', null, 'netlist and run'), h('span', null, h('span', { class: 'kbd' }, 'Esc')), h('span', null, 'stop a run'))));
      return;
    }
    const sum = this.summary();
    const order = AV.sortOrder(runs, this.sort.key, this.sort.dir);
    const head = [h('th', { class: 'c-run' }, 'Run'), h('th', { class: 'c-status' }, 'Status')];
    for (const o of outs) {
      const on = this.sort.key === o.name;
      head.push(h('th', { class: 'num sortable' + (on ? ' sorted' : ''), 'data-out': o.name, title: `${o.expr}${o.spec ? '\nspec ' + o.spec : ''}\nclick: sort (ascending, descending, run order)`, onclick: () => { this.sort = AV.nextSort(this.sort, o.name); this.renderBottom(); } },
        on ? icon(this.sort.dir > 0 ? 'triangle-up' : 'triangle-down', 'sorti') : null, o.name, o.spec ? h('span', { class: 'spec' }, o.spec) : null));
    }
    head.push(h('th', { class: 'c-folder' }, 'Folder'));
    const tbody = h('tbody');
    for (const i of order) {
      const r = runs[i];
      const tds = [h('td', { class: 'c-run', title: r.name }, r.label),
        h('td', { class: 'c-status' }, r.ok ? h('span', { class: 'pill ok' }, icon('check'), 'ok') : h('span', { class: 'pill err', title: r.error || 'failed' }, icon('error'), r.error || 'failed'))];
      for (const o of outs) {
        const v = r.values[o.name];
        const sm = sum[o.name];
        const pf = specCheck(o.spec, v);
        const worst = sm.worst === i && sm.n > 1;
        const bar = AV.isNum(v) && sm.n >= 3 && sm.max > sm.min ? h('span', { class: 'ana-range', title: `${fmtValue(v)} within ${fmtValue(sm.min)} … ${fmtValue(sm.max)}` }, h('span', { class: 'dot', style: `left:${(100 * (v - sm.min)) / (sm.max - sm.min)}%` })) : null;
        tds.push(h('td', { class: 'num' + (worst ? ' worst' : '') + (pf === false ? ' failv' : ''), title: `${o.name} · ${r.label}${pf === true ? ' · pass' : pf === false ? ' · FAIL' : ''}${worst ? ' · worst case of the spec' : ''}` },
          bar, this.valueNode(v, r), this.passMark(pf), worst ? h('span', { class: 'ana-worst' }, 'worst') : null));
      }
      const fd = tilde(r.dir);
      tds.push(h('td', { class: 'c-folder' }, h('span', { class: 'link', title: r.dir, onclick: () => Host.openPath(r.dir) }, fd.length > 56 ? '…' + fd.slice(fd.length - 55) : fd)));
      const tr = h('tr', { class: (this.resSel.has(r.name) ? 'sel' : '') + (r.ok ? '' : ' failed'), 'data-run': r.name }, tds);
      tr.addEventListener('click', (e) => {
        if (e.target.closest('.link')) return;
        if (e.ctrlKey || e.metaKey) { if (this.resSel.has(r.name)) this.resSel.delete(r.name); else this.resSel.add(r.name); } else this.resSel = new Set([r.name]);
        this.renderBottom();
      });
      tr.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const sel = runs.filter((x) => this.resSel.has(x.name));
        Menus.popup([
          { label: 'Plot This Run', enabled: r.ok, action: () => this.plotSubset([r]) },
          { label: `Plot Selected Runs (${sel.length})`, enabled: sel.some((x) => x.ok), action: () => this.plotSubset(sel) },
          { label: 'Open Folder', action: () => Host.openPath(r.dir) },
          { label: 'Show Its Log Lines', action: () => this.showRunLog(r.label) },
        ], e);
      });
      tbody.append(tr);
    }
    const foot = h('tfoot');
    for (const [k, lab] of [['min', 'Min'], ['max', 'Max'], ['mean', 'Mean']]) {
      foot.append(h('tr', { class: 'sum-' + k }, h('td', { class: 'c-run' }, lab), h('td', { class: 'c-status dim' }, k === 'min' ? `${ok} ok` : ''),
        outs.map((o) => h('td', { class: 'num' }, sum[o.name][k] == null ? '' : fmtValue(sum[o.name][k]))), h('td', { class: 'c-folder' })));
    }
    body.append(h('table', { class: 'sim-table ana-res' }, h('thead', null, h('tr', null, head)), tbody, foot));
  },
  async exportCSV() {
    if (!this.runs.length) { toast('No results to export'); return; }
    const d = this.state.design;
    const f = await Host.saveDialog({ title: 'Export Results CSV', defaultPath: Host.path.join(this.simDir(), `${d.cell}_results.csv`), filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!f) return;
    const e = Host.fs.writeText(f, AV.csv(this.runs, this.state.outputs));
    if (e) toast(e, 'error'); else toast(`Saved ${tilde(f)}`, 'ok');
  },
  // the payload of plotOutputs() for some runs (null: all) and outputs (null: those with Plot on)
  plotSubset(runs = null, outputs = null) {
    const okRuns = (runs || this.runs).filter((r) => r && r.ok);
    if (!okRuns.length) { toast('No results to plot'); return; }
    const many = this.runs.filter((r) => r.ok).length > 1;
    const datasets = okRuns.map((r) => ({ label: `${this.state.design.cell}${many ? ' ' + r.label : ''}`, dir: r.dir, files: Object.keys(r.plots || {}).map((k) => k + '.raw') }));
    const plot = [];
    for (const o of outputs || this.state.outputs) {
      if (!outputs && o.plot === false) continue;
      const r0 = okRuns[0];
      const k = this.analysisFor(o, r0);
      if (!k || AN.scalarKind(k, this.state.analyses)) continue;
      const v = r0.values[o.name];
      if (v && typeof v === 'object' && v.wave) plot.push({ name: o.name, expr: o.expr, analysis: k });
    }
    if (outputs && !plot.length) { toast('The selected outputs have no waveform to plot'); return; }
    const vars = Object.fromEntries(this.state.vars.filter((v) => v.name && !Number.isNaN(parseSI(v.value))).map((v) => [v.name, parseSI(v.value)]));
    Host.openWindow('wave', { load: { datasets, plot, replace: true, vars, title: `${this.state.design.lib} ${this.state.design.cell}` } });
  },

  // ------------------------------------------------------------ editing
  // the setup of one analysis: the Choose Analyses dialog on it
  editAnalysis(k) { return this.chooseAnalyses(k); },
  // The Choose Analyses dialog, one dialog to choose analyses and to set them up: the types grouped as in the registry
  // (one selected; arrow keys move the selection) and the form of the selected type, generated from its fields
  // (when-conditions live, select options from the design, required fields marked, the issue of the draft below the
  // form). Each type keeps a draft while the dialog is open, so switching types loses nothing. OK commits the shown
  // type and every edited one into the list and closes; Apply commits the shown type and stays; Cancel or Esc
  // discards the drafts. k0: the type shown first (null: the first one not yet in the list). opts.ask: { k, keys,
  // text } from Analyses.askList (Run asks for the missing fields: the message on top, the fields marked; OK only when
  // they are set). Resolves true after OK, false after Cancel.
  chooseAnalyses(k0 = null, opts = {}) {
    return new Promise((resolve) => {
      const S = this.state, tech = Tech.get(this.tech), ctx = this.anaCtx();
      const order = AN.CHOOSE_ORDER, ask = opts.ask || null;
      const SIM_NAME = { ngspice: 'ngspice', xyce: 'Xyce', vacask: 'VACASK' };
      let cur = k0 && AN.get(k0) ? k0 : AN.firstNotAdded(S.analyses);
      const drafts = {}, edited = new Set();
      let result = false, refresh = () => {};
      const isState = (k, key) => AN.get(k).fields.some((f) => f.key === key && f.scope === 'state');
      // the draft of a type: its stored settings with the defaults of the fields it lacks; a type not yet in the list
      // starts enabled (choosing it means running it)
      const draftOf = (k) => {
        if (!drafts[k]) {
          const d = deepCopy(AN.args(k, S.analyses[k], tech));
          if (!AN.isAdded(S.analyses[k])) d.enabled = true;
          delete d.added;
          for (const f of AN.get(k).fields) if (f.scope === 'state') d[f.key] = S[f.key] !== false;
          drafts[k] = d;
        }
        return drafts[k];
      };
      const asRun = (k) => ({ ...draftOf(k), added: true });
      const commit = (k) => {
        const d = draftOf(k), a = {};
        for (const [key, v] of Object.entries(d)) {
          if (isState(k, key)) S[key] = v; else a[key] = typeof v === 'string' ? v.trim() : v;
        }
        AN.addTo(S.analyses, k, a);
        drafts[k] = null; edited.delete(k);
      };
      const committed = () => { this.setDirty(); this.renderRight(); };

      // ---- the types
      const items = {};
      const typeList = h('div', { class: 'ana-ch-types', role: 'radiogroup', 'aria-label': 'Analysis types' });
      for (const g of AN.GROUPS) {
        typeList.append(h('div', { class: 'ana-ch-group' }, g));
        for (const k of order.filter((x) => AN.get(x).group === g)) {
          const mk = h('span', { class: 'mk' });
          items[k] = { el: h('div', { class: 'ana-ch-type', role: 'radio', 'data-an': k, tabindex: '-1', onclick: () => select(k, true) }, h('span', { class: 'nm' }, ANALYSIS_LABEL[k]), mk), mk };
          typeList.append(items[k].el);
        }
      }
      const paintTypes = () => {
        for (const k of order) {
          const { el, mk } = items[k], e = AN.get(k);
          const sel = k === cur, inList = AN.isAdded(S.analyses[k]), na = !e.sims.includes(ctx.sim);
          el.classList.toggle('sel', sel); el.classList.toggle('na', na); el.classList.toggle('in', inList);
          el.setAttribute('aria-checked', String(sel)); el.tabIndex = sel ? 0 : -1;
          el.title = na ? `${e.label}: not available with ${SIM_NAME[ctx.sim]} (${e.sims.map((x) => SIM_NAME[x]).join(', ')} only)` : e.desc;
          clear(mk);
          if (edited.has(k)) mk.append(h('span', { class: 'ed', title: 'edited (OK keeps it)' }, '•'));
          if (inList) mk.append(icon('check', 'inl', 'in the list'));
        }
      };

      // ---- the form of the selected type
      const pane = h('div', { class: 'ana-ch-pane' });
      const touched = () => { edited.add(cur); refresh(); paintTypes(); };
      const buildForm = () => {
        clear(pane);
        const k = cur, e = AN.get(k), d = draftOf(k);
        const rows = [];
        const en = h('input', { type: 'checkbox', checked: !!d.enabled, 'data-key': 'enabled' });
        en.addEventListener('change', () => { d.enabled = en.checked; touched(); });
        const form = h('div', { class: 'form ana-ch-form' });
        for (const f of e.fields) {
          if (!f.key) { const st = h('div', { class: 'form-static' }, f.value); form.append(st); rows.push({ f, row: st }); continue; }
          const type = f.type || 'text';
          const v = d[f.key];
          let ctl;
          if (type === 'select') {
            const sv = v == null ? '' : String(v);
            const list = AN.optionsFor(f, ctx);
            if (sv !== '' && !list.some((o) => String(o.value) === sv)) list.push({ value: sv, label: `${sv} (${f.options === 'vars' ? 'not a design variable' : 'not in the schematic'})` });
            ctl = h('select', { class: 'vs-select' }, list.map((o) => h('option', { value: o.value, selected: String(o.value) === sv }, o.label)));
            ctl.value = sv;
            ctl.addEventListener('change', () => { d[f.key] = ctl.value; touched(); });
          } else if (type === 'check') {
            ctl = h('input', { type: 'checkbox', checked: !!v });
            ctl.addEventListener('change', () => { d[f.key] = ctl.checked; touched(); });
          } else {
            ctl = h('input', { class: 'vs-input' + (f.mono !== false ? ' mono' : ''), type: 'text', value: v == null ? '' : String(v), placeholder: f.placeholder || '', spellcheck: 'false' });
            ctl.addEventListener('input', () => { d[f.key] = ctl.value; touched(); });
          }
          ctl.setAttribute('data-key', f.key);
          const lab = type === 'check' ? null : h('label', { class: 'form-label' }, f.label);
          const row = type === 'check' ? h('label', { class: 'vs-check form-check', 'data-key': f.key }, ctl, h('span', null, f.label)) : h('div', { class: 'form-row', 'data-key': f.key }, lab, ctl);
          form.append(row);
          const hint = f.hint ? h('div', { class: 'form-hint' }, f.hint) : null;
          if (hint) form.append(hint);
          rows.push({ f, row, ctl, lab, hint });
        }
        const issueEl = h('div', { class: 'ana-ch-issue', 'aria-live': 'polite' });
        pane.append(h('div', { class: 'ana-ch-head' }, h('div', { class: 'ana-ch-title' }, e.label), h('div', { class: 'ana-ch-desc' }, e.desc),
          h('label', { class: 'vs-check ana-ch-en' }, en, h('span', null, 'Enabled'))), h('div', { class: 'ana-ch-scroll' }, form), issueEl);
        // when-conditions, required marks, the marks of the fields Run asks for, the issue of the draft
        refresh = () => {
          const x = AN.args(k, d);
          const miss = AN.missing(k, asRun(k), ctx);
          for (const r of rows) {
            const shown = !r.f.when || r.f.when(x, ctx);
            r.row.hidden = !shown;
            if (r.hint) r.hint.hidden = !shown;
            if (!r.ctl) continue;
            const req = shown && (!!(r.f.required && r.f.required(x, ctx)) || miss.includes(r.f.key));
            if (r.lab) { r.lab.classList.toggle('req', req); r.lab.title = req ? 'required to run' : ''; }
            const asked = !!ask && ask.k === k && miss.includes(r.f.key);
            r.ctl.classList.toggle('invalid', asked);
            r.row.classList.toggle('ana-ch-asked', asked);
          }
          clear(issueEl);
          const is = AN.issue(k, asRun(k), ctx);
          if (is) { issueEl.className = 'ana-ch-issue warn'; issueEl.append(icon('warning'), h('span', null, is)); }
          else if (!d.enabled) { issueEl.className = 'ana-ch-issue'; issueEl.append(icon('info'), h('span', null, 'Not enabled: it stays in the list and does not run.')); }
          else { issueEl.className = 'ana-ch-issue ok'; issueEl.append(icon('check'), h('span', null, `Complete: it runs with ${SIM_NAME[ctx.sim]}.`)); }
          if (askEl) paintAsk();
        };
        refresh();
      };
      const select = (k, focus = false) => {
        if (k !== cur) { cur = k; paintTypes(); buildForm(); }
        if (focus) items[k].el.focus();
      };

      // ---- Run asks: the message on top
      const askEl = ask ? h('div', { class: 'ana-ch-ask', role: 'alert' }) : null;
      const askMissing = () => (ask ? AN.missing(ask.k, asRun(ask.k), ctx) : []);
      const paintAsk = (flash = false) => {
        const m = askMissing();
        clear(askEl).append(icon(m.length ? 'warning' : 'check'), h('span', null, m.length ? AN.askText(ask.k, m) : `${ANALYSIS_LABEL[ask.k]}: complete. OK continues the run.`));
        askEl.classList.toggle('done', !m.length);
        if (flash) { askEl.classList.remove('flash'); void askEl.offsetWidth; askEl.classList.add('flash'); }
      };
      const focusMissing = () => {
        if (cur !== ask.k) select(ask.k);
        const key = askMissing()[0];
        const c = key && pane.querySelector(`[data-key="${key}"]:is(input, select)`);
        if (c) c.focus();
      };

      paintTypes(); buildForm();
      const body = h('div', { class: 'ana-ch-body' }, askEl, h('div', { class: 'ana-ch-cols' }, typeList, pane));
      modal('Choose Analyses', body, [
        { label: 'Cancel' },
        { label: 'Apply', action: () => { commit(cur); committed(); paintTypes(); buildForm(); return false; } },
        { label: 'OK', primary: true, action: () => {
          if (ask && askMissing().length) { paintAsk(true); focusMissing(); return false; }
          commit(cur);
          for (const k of [...edited]) commit(k);
          result = true;
          committed();
          return true;
        } },
      ], { cls: 'ana-choose', onClose: () => resolve(result), keys: (e) => {
        if (!typeList.contains(e.target)) return false;
        const i = order.indexOf(cur);
        const j = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: order.length - 1 }[e.key];
        if (j == null) return false;
        e.preventDefault();
        select(order[Math.max(0, Math.min(order.length - 1, j))], true);
        return true;
      } });
      setTimeout(() => { if (ask) { paintAsk(); focusMissing(); } else items[cur].el.focus(); }, 0);
    });
  },
  // Run asks for the required fields that the analyses to run leave unset (Analyses.askList), one analysis after the
  // other; a field the design cannot fill (sp with fewer than two ports) gets a message box instead of the form.
  // false: the run is cancelled (before any simulator starts), with a log line that says why
  async askAtRun() {
    const skip = [];
    this.asking = true;
    try {
      for (let guard = 0; guard < 40; guard++) {
        const n = AN.askList(this.state.analyses, this.anaCtx(), skip)[0];
        if (!n) return true;
        const label = ANALYSIS_LABEL[n.k];
        if (n.cannot) {
          if (confirmBox(n.text, n.cannot, [`Run without ${label}`, 'Cancel'])) { skip.push(n.k); continue; }
          this.runCancelled(`${n.text} (${n.cannot})`);
          return false;
        }
        if (!(await this.chooseAnalyses(n.k, { ask: n }))) { this.runCancelled(n.text); return false; }
      }
      return true;
    } finally { this.asking = false; }
  },
  runCancelled(why) {
    this.bottom = 'log';
    this.log(`run cancelled, no simulator started: ${why}`, 'warn');
    this.renderBottom();
    toast('Run cancelled', 'warn');
  },
  // the elements of the top schematic the analyses refer to: independent sources (with the RF ports), the RF ports
  // (number, z0) and the analogLib resistors (netlist element names). A config view: its top cellview
  topElems() {
    const d = this.design();
    let top = d;
    if (this.ws.viewType(d.lib, d.cell, d.view) === 'config') { const cfg = this.ws.read(d.lib, d.cell, d.view); if (cfg && cfg.top) top = cfg.top; }
    const sch = this.ws.read(top.lib, top.cell, top.view);
    const out = { sources: [], ports: [], resistors: [] };
    if (!sch || !sch.instances) return out;
    const byName = (x, y) => x.elem.localeCompare(y.elem, undefined, { numeric: true });
    for (const i of sch.instances) {
      const dev = Tech.device(i.lib, i.cell);
      if (!dev || dev.hier) continue;
      const p = { ...Tech.defaultParams(dev), ...(i.params || {}) };
      if (dev.prefix === 'V' || dev.prefix === 'I') {
        const elem = Netlist.elemName(dev.prefix, i.name);
        const isPort = i.lib === 'analogLib' && i.cell === 'port';
        out.sources.push({ elem, kind: dev.prefix, port: isPort, acm: (dev.params || []).some((x) => x.n === 'acm') ? String(p.acm == null ? '' : p.acm).trim() : null });
        if (isPort) out.ports.push({ elem, inst: i.name, num: parseInt(String(p.num).trim(), 10), z0: String(p.z0).trim() });
      } else if (i.lib === 'analogLib' && i.cell === 'res') out.resistors.push(Netlist.elemName('R', i.name));
    }
    out.sources.sort(byName); out.ports.sort(byName);
    out.resistors.sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
    return out;
  },
  // independent sources of the top schematic (netlist element names)
  sources() { return this.topElems().sources.map((x) => x.elem); },
  // the design uses PDK device models, standard cells, extracted layouts or Verilog-A/Verilog views somewhere below the
  // top (the sensitivity analysis fails on those models)
  usesModels() {
    const seen = new Set();
    const walk = (lib, cell, view, depth) => {
      const key = `${lib}/${cell}/${view}`;
      if (seen.has(key) || depth > 30) return false;
      seen.add(key);
      const sch = this.ws.read(lib, cell, view);
      if (!sch || !sch.instances) return false;
      for (const i of sch.instances) {
        const dev = Tech.device(i.lib, i.cell);
        if (dev) { if (dev.tech) return true; continue; }
        if (this.ws.isStdcell(i.lib)) return true;
        if (this.ws.hasView(i.lib, i.cell, 'schematic')) { if (walk(i.lib, i.cell, 'schematic', depth + 1)) return true; } else return true;
      }
      return false;
    };
    const d = this.design();
    if (this.ws.viewType(d.lib, d.cell, d.view) === 'config') return true;
    return walk(d.lib, d.cell, d.view, 0);
  },
  // the context of the registry's checks and control lines (analyses.js): simulator, the top schematic's elements, the
  // design variables and temperature of a run (default: the first run)
  anaCtx(run = null) {
    const r = run || this.runList()[0] || { temp: '27', sweep: null };
    const vars = Object.fromEntries(this.state.vars.filter((v) => v.name).map((v) => [v.name, v.value]));
    if (r.sweep != null && this.state.sweep.var) vars[this.state.sweep.var] = r.sweep;
    // the hierarchy walk is cached for a few seconds (the run bar and the cards ask on every edit)
    const d = this.state.design, key = `${d.lib}/${d.cell}/${d.view}`, now = Date.now();
    if (!this.modelsMemo || this.modelsMemo.key !== key || now - this.modelsMemo.t > 3000) {
      let v = false;
      try { v = this.usesModels(); } catch { v = false; }
      this.modelsMemo = { key, t: now, v };
    }
    const models = this.modelsMemo.v;
    return { sim: this.sim(), net: Netlist.net, ...this.topElems(), vars, temp: r.temp, models };
  },
  async addVar() {
    const r = await formDialog('Design Variable', [{ key: 'name', label: 'Name', value: '' }, { key: 'value', label: 'Value', value: '', mono: true }]);
    if (!r || !r.name.trim()) return;
    this.state.vars.push({ name: r.name.trim(), value: r.value.trim() });
    this.setDirty(); this.renderLeft();
  },
  // variables used in instance parameters of the design hierarchy
  copyVarsFromDesign(quiet = false) {
    const found = new Set();
    const seen = new Set();
    const reserved = new Set(['int', 'sqrt', 'exp', 'log', 'ln', 'abs', 'min', 'max', 'pow', 'sin', 'cos', 'tan', 'temper', 'pi', 'e', 'if', 'floor', 'ceil', 'u', 'n', 'p', 'f', 'm', 'k', 'meg', 'g']);
    const walk = (lib, cell, view, depth) => {
      const key = `${lib}/${cell}/${view}`;
      if (seen.has(key) || depth > 30) return;
      seen.add(key);
      const sch = this.ws.read(lib, cell, view);
      if (!sch || !sch.instances) return;
      const scan = (v) => {
        for (const m of v.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
          const id = m[0];
          const before = v.slice(0, m.index);
          if (/[0-9.]$/.test(before)) continue;   // unit suffix like 10n, 1.5meg
          if (!reserved.has(id.toLowerCase())) found.add(id);
        }
      };
      for (const i of sch.instances) {
        const dev = Tech.device(i.lib, i.cell);
        if (dev) {
          for (const p of dev.params || []) {
            if (['vname', 'net', 'pwl', 'path'].includes(p.n)) continue;
            scan(String((i.params || {})[p.n] == null ? p.def : i.params[p.n]));
          }
          continue;
        }
        // Verilog-A parameters set on the instance (strings are not expressions)
        const cp = this.ws.cellParams(i.lib, i.cell);
        for (const p of cp) {
          const v = (i.params || {})[p.n];
          if (v != null && p.type !== 'string' && !/^\s*"/.test(String(v))) scan(String(v));
        }
        if (!this.ws.isStdcell(i.lib) && this.ws.hasView(i.lib, i.cell, 'schematic')) walk(i.lib, i.cell, 'schematic', depth + 1);
      }
    };
    const d = this.design();
    walk(d.lib, d.cell, d.view, 0);
    let added = 0;
    for (const n of found) {
      if (!this.state.vars.some((v) => v.name === n)) {
        const t = Tech.get(this.tech);
        this.state.vars.push({ name: n, value: /^v?dd$/i.test(n) ? String(t.vdd) : '' });
        added++;
      }
    }
    if (added) this.setDirty();
    if (!quiet) toast(added ? `${added} variables added` : 'No new variables');
    this.renderLeft();
  },
  async addOutput(pre = {}) {
    const r = await formDialog('Output', [
      { key: 'name', label: 'Name', value: pre.name || '' },
      { key: 'expr', label: 'Expression', value: pre.expr || '', mono: true, placeholder: 'v(out)   or   cross(v(out), 0.9, 1, "fall")' },
      { key: 'analysis', label: 'Analysis', type: 'select', value: pre.analysis || 'auto', options: OUT_KINDS },
      { key: 'spec', label: 'Spec', value: '', placeholder: '< 1n   > 60   40 60', mono: true },
    ]);
    if (!r || !r.expr.trim()) return;
    this.state.outputs.push({ name: r.name.trim() || r.expr.trim(), expr: r.expr.trim(), analysis: r.analysis, plot: true, spec: r.spec.trim() });
    this.setDirty(); this.renderRight(); this.reevaluate();
  },
  // pick nets and pins of the top schematic as v(...) outputs
  async addSignals() {
    const d = this.design();
    const sch = this.ws.read(d.lib, d.cell, d.view);
    if (!sch) return;
    const conn = Conn.extract(this.ws, sch);
    const nets = [...conn.nets.keys()].filter((n) => n !== '0').sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const srcs = this.sources();
    const fields = [...nets.map((n) => ({ key: 'v:' + n, label: `v(${Netlist.net(n)})`, type: 'check', value: false })), ...srcs.filter((s) => /^V/i.test(s)).map((s) => ({ key: 'i:' + s, label: `i(${s})`, type: 'check', value: false })),
      { key: 'hier', label: 'Nets inside cells', type: 'textarea', rows: 3, value: '', mono: true, placeholder: 'one per line: instance path / net, e.g. dut/tp or dut/x1/n3' }];
    const r = await formDialog('Add Signals', fields, { ok: 'Add', width: 420 });
    if (!r) return;
    // nets inside cells: the netlister's hierarchical node name (ngspice saves every node, subcircuit nodes too)
    const cfg = this.ws.viewType(d.lib, d.cell, d.view) === 'config' ? this.ws.read(d.lib, d.cell, d.view) || {} : null;
    for (const path of String(r.hier || '').split('\n').map((x) => x.trim()).filter(Boolean)) {
      try {
        const node = Netlist.hierNet(this.ws, cfg ? cfg.top : d, path, cfg ? { viewList: cfg.viewList, cellBindings: cfg.cellBindings, instBindings: cfg.instBindings } : {}).toLowerCase();
        const expr = node === '0' ? null : `v(${node})`;
        if (expr && !this.state.outputs.some((o) => o.expr === expr)) this.state.outputs.push({ name: path, expr, analysis: 'auto', plot: true, spec: '' });
      } catch (e) { toast(e.message, 'error'); }
    }
    for (const [k, on] of Object.entries(r)) {
      if (k === 'hier' || !on) continue;
      const [t, n] = [k[0], k.slice(2)];
      const expr = t === 'v' ? `v(${Netlist.net(n)})` : `i(${n})`;
      if (!this.state.outputs.some((o) => o.expr === expr)) this.state.outputs.push({ name: expr, expr, analysis: 'auto', plot: true, spec: '' });
    }
    this.setDirty(); this.renderRight(); this.reevaluate();
  },

  design() {
    const d = this.state.design;
    return { lib: d.lib, cell: d.cell, view: d.view };
  },

  // ------------------------------------------------------------ netlisting and running
  // runs from corners x temperatures x sweep values
  runList() {
    const s = this.state;
    const corners = s.corners.length ? s.corners : [null];
    const temps = String(s.temps || '27').split(/[\s,]+/).filter(Boolean);
    let sweepVals = [null];
    if (s.sweep.var && s.sweep.values.trim()) sweepVals = expandValues(s.sweep.values);
    const out = [];
    for (const c of corners) for (const t of temps) for (const v of sweepVals) {
      const parts = [];
      if (c) parts.push(c);
      if (temps.length > 1) parts.push(t + 'C');
      if (v != null) parts.push(`${s.sweep.var}=${v}`);
      out.push({ corner: c, temp: t, sweep: v, label: parts.join(' ') || 'nominal', name: (parts.join('_') || 'nominal').replace(/[^A-Za-z0-9_.=-]/g, '_') });
    }
    return out;
  },
  simDir() { const d = this.state.design; return Host.path.join(this.ws.dir, 'simulation', d.lib, d.cell, d.view); },

  modelsFor(corner) {
    const t = Tech.get(this.tech);
    return this.state.models.filter((m) => m.enabled !== false).map((m) => {
      if (!corner) return m;
      const map = t.corners[corner] || {};
      return { ...m, section: map[m.role] || m.section };
    });
  },
  // OpenMP threads of one ngspice run, or null: leave ngspice's own setting (the installed spinit's num_threads). The
  // Simulator Options value when set; else 1 when several runs go in parallel (measured on an IHP inverter chain, 16
  // cores, 4 runs: 1 thread each costs 5 % more CPU than four sequential runs, cores/runs threads 104 % more, for 17 %
  // less wall time); a single run keeps ngspice's setting. The deck sets num_threads itself because the spinit's value
  // overrides OMP_NUM_THREADS
  threadsPerRun() {
    const n = parseInt(this.state.threads, 10);
    if (n > 0) return n;
    const par = Math.max(1, Math.min(parseInt(this.state.parallel, 10) || 4, this.runList().length));
    return par > 1 ? 1 : null;
  },
  // the run time limit of a simulator process (s), or 0: none (Simulator Options; empty by default)
  runLimit() { const v = parseFloat(this.state.runLimit); return Number.isFinite(v) && v > 0 ? v : 0; },
  // environment of the simulator processes: the thread count, and waiting threads that sleep instead of spinning
  procEnv(base = {}) { const n = this.threadsPerRun(); return n ? { ...base, OMP_NUM_THREADS: String(n), OMP_WAIT_POLICY: 'passive' } : { ...base }; },
  // ngspice runs in the run folder; raw files get bare names (its write command keeps quotes in file names). The extra
  // control lines of Simulator Options go before the analyses (controlPre) and after them (control)
  controlLines(rdir, run = null) {
    const L = ['set filetype=binary', ...(this.threadsPerRun() ? [`set num_threads=${this.threadsPerRun()}`] : [])];
    void rdir;
    if (this.state.controlPre) L.push(...this.state.controlPre.split('\n'));
    L.push(...AN.ngspiceLines(this.state.analyses, this.anaCtx(run)));
    if (this.state.control) L.push(...this.state.control.split('\n'));
    L.push('quit');
    return L;
  },

  // netlist of a run: { text (what the netlist panel shows), decks: { analysis: deck } (Xyce: one per analysis), nl }
  async netlist(run = null, rdir = null) {
    const d = this.design();
    const type = this.ws.viewType(d.lib, d.cell, d.view);
    const sim = this.sim();
    const vars = Object.fromEntries(this.state.vars.filter((v) => v.name).map((v) => [v.name, v.value]));
    if (run && run.sweep != null) vars[this.state.sweep.var] = run.sweep;
    // the S-parameter analysis' input and output ports are numbered 1 and 2 in the deck (its post step renames back)
    const portMap = sim === 'ngspice' ? AN.deckPortMap(this.state.analyses, this.anaCtx(run)) : null;
    let top = d, opts = { mode: 'sim', top: 'tb', sim, vars, portMap };
    if (type === 'config') {
      const cfg = this.ws.read(d.lib, d.cell, d.view);
      if (!cfg || !cfg.top) throw new Error('the config has no top cellview');
      top = cfg.top;
      opts = { ...opts, viewList: cfg.viewList, cellBindings: cfg.cellBindings || {}, instBindings: cfg.instBindings || {}, extracted: {} };
      // cells bound to their layouts are extracted, then the netlist is built again
      let nl0 = Netlist.build(this.ws, top, opts);
      if (nl0.missingExtract.size) {
        opts.extracted = await this.extractBound([...nl0.missingExtract], cfg);
        nl0 = null;
      }
    }
    const nl = Netlist.build(this.ws, top, opts);
    for (const e of nl.errors) this.log('netlist error: ' + e, 'error');
    for (const w of nl.warnings) this.log('netlist warning: ' + w, 'warn');
    if (nl.errors.length) throw new Error(`${nl.errors.length} netlist errors (see the log)`);
    if (sim === 'vacask') {
      // VACASK compiles the Verilog-A sources itself (its own OpenVAF): they are staged in the run folder
      const vaLoads = rdir ? (Host.fs.mkdir(rdir), Vacask.stage(this.ws, nl, rdir)) : [...nl.vaUsed.values()].map((u) => `va/${u.module}/${u.module}.va`);
      if (this.state.control || this.state.controlPre) this.log('the extra control lines are ngspice commands: not used with VACASK', 'warn');
      const temp = run ? run.temp : (this.state.temps || '27').split(/[\s,]+/)[0];
      const deck = Vacask.deck(top, { title: `${top.lib} ${top.cell} ${top.view}${run ? ' - ' + run.label : ''}`, vars, temp, options: this.state.options, analyses: this.state.analyses, vaLoads,
        models: this.modelsFor(run && run.corner) }, nl);
      return { text: deck, decks: { input: deck }, nl };
    }
    await this.compileVerilogA(nl, sim);
    await this.compileVerilog(nl, rdir);
    const setup = {
      title: `${top.lib} ${top.cell} ${top.view}${run ? ' — ' + run.label : ''}`, tech: this.tech, models: this.modelsFor(run && run.corner), vars,
      temp: run ? run.temp : (this.state.temps || '27').split(/[\s,]+/)[0], options: this.state.options, includes: this.state.includes,
    };
    if (sim === 'xyce') {
      const t = Tech.get(this.tech);
      if (!t.xyce) throw new Error(`${t.name}: ICDesigner has no Xyce model library for this PDK`);
      setup.models = setup.models.map((m) => ({ ...m, file: t.xyce.model(m.file) }));
      for (const m of setup.models) if (!Host.fs.exists(m.file)) throw new Error(`Xyce model file not found: ${m.file}`);
      if (this.state.control || this.state.controlPre) this.log('the extra control lines are ngspice commands: not used with Xyce', 'warn');
      const decks = {};
      for (const [k, line] of Object.entries(this.xyceAnalyses(run))) decks[k] = Netlist.xyceDeck(this.ws, top, { ...setup, analysis: line }, nl);
      return { text: Object.entries(decks).map(([k, v]) => `* ======== ${k}.cir ========\n${v}`).join('\n'), decks, nl };
    }
    const deck = Netlist.simDeck(this.ws, top, { ...setup, control: this.controlLines(rdir || this.simDir(), run) }, nl);
    return { text: deck, decks: { input: deck }, nl };
  },

  // Xyce analysis statements, one deck each (Xyce runs one analysis per netlist)
  xyceAnalyses(run = null) { return AN.xyceStatements(this.state.analyses, { ...this.anaCtx(run), sim: 'xyce' }); },

  // Icarus Verilog: the Verilog blocks of the netlist, compiled as one design (icd_cosim) and staged in the run folder
  async compileVerilog(nl, rdir) {
    if (!nl.cosim) return;
    const tl = VerilogD.tools();
    if (!tl.iverilog) throw new Error('Icarus Verilog (iverilog) not found: install_dependencies.sh builds it into ~/eda/tools/iverilog');
    if (!tl.libvvp) throw new Error(`Icarus Verilog at ${tl.iverilog} has no libvvp.so: it must be built with --enable-libvvp (install_dependencies.sh does)`);
    if (!tl.vpi) throw new Error('ngspice has no ivlng.vpi (ngspice must be built with XSPICE and Icarus support)');
    const r = await VerilogD.compileCosim(this.ws, nl.cosim, { log: (t, kind) => this.log(t, kind) });
    for (const dg of r.diags || []) this.log(`${Host.path.basename(dg.file || '')}${dg.line ? ':' + dg.line : ''}: ${dg.kind} ${dg.msg}`, dg.kind === 'error' ? 'error' : 'warn');
    if (!r.ok) throw new Error(`Verilog blocks: ${r.error || 'compilation failed'}`);
    if (r.compiled) this.log(`compiled ${nl.cosim.blocks} Verilog block${nl.cosim.blocks > 1 ? 's' : ''} (${[...nl.vlUsed.values()].map((u) => u.module).join(', ')}) → ${tilde(r.vvp)}`, 'ok');
    if (rdir) {
      Host.fs.mkdir(rdir);
      const e = VerilogD.stage(nl.cosim, r, rdir);
      if (e) throw new Error(`cannot stage the Verilog simulation in ${rdir}: ${e}`);
    }
  },

  // compile the Verilog-A views the netlist uses (OpenVAF; skipped when the OSDI file is up to date)
  async compileVerilogA(nl, sim = 'ngspice') {
    for (const u of nl.vaUsed.values()) {
      const r = await VerilogA.ensure(this.ws, u.lib, u.cell, u.view, { log: (t, kind) => this.log(t, kind), sim });
      for (const d of r.diags || []) this.log(`${u.cell} ${u.view}${d.line ? ':' + d.line : ''}: ${d.kind} ${d.msg}`, d.kind === 'error' ? 'error' : 'warn');
      if (!r.ok) throw new Error(`Verilog-A ${u.lib} ${u.cell} ${u.view}: ${r.error || 'compilation failed'}`);
      if (r.compiled) this.log(`compiled ${u.cell} ${u.view} (module ${u.module}) → ${tilde(r.osdi || r.plugin)}`, 'ok');
    }
  },

  // extracted netlists of the cells a config binds to their layouts
  async extractBound(list, cfg) {
    const out = {};
    for (const key of list) {
      const [lib, cell, view] = key.split('/');
      const k = lib + '/' + cell;
      if (!Flow.extractForSim) throw new Error('layout extraction is not available');
      this.log(`extracting the layout of ${lib} ${cell} (${view})…`);
      const rec = await Flow.extractForSim(this.ws, lib, cell, view, { parasitics: (cfg.extraction || {}).parasitics || 'none', extraction: cfg.extraction || null, log: (t, kind) => this.log(t, kind) });
      if (!rec.ok) throw new Error(`extraction of ${cell} failed: ${rec.error}`);
      this.log(`extracted ${cell}: subckt ${rec.subckt} (${rec.ports.join(' ')})`, 'ok');
      // each warning of the extraction with its text (ICDesigner's and Magic's own), also from a cached netlist
      for (const w of rec.warning_list || []) this.log(`extraction warning (${cell}): ${w}`, 'warn');
      out[k] = rec;
    }
    return out;
  },

  // the files of the cellviews the design's netlist reads, with their modification times: a campaign takes this snapshot
  // when it starts and stops when a cell changes (a schematic saved or a cell rebuilt while runs are queued), so that
  // no run mixes two states of the design. { files: Map(path -> stamp), owner: Map(path -> 'lib cell view') }
  designSnapshot() {
    const d = this.design();
    const keys = new Set([`${d.lib}/${d.cell}/${d.view}`]);
    try {
      let top = d, opts = { mode: 'sim', top: 'tb', sim: this.sim() };
      if (this.ws.viewType(d.lib, d.cell, d.view) === 'config') {
        const cfg = this.ws.read(d.lib, d.cell, d.view);
        if (cfg && cfg.top) { top = cfg.top; opts = { ...opts, viewList: cfg.viewList, cellBindings: cfg.cellBindings || {}, instBindings: cfg.instBindings || {} }; }
      }
      for (const k of Netlist.build(this.ws, top, opts).used || []) keys.add(k);
    } catch { /* the runs report netlist errors themselves */ }
    const files = new Map(), owner = new Map();
    for (const k of [...keys].sort()) {
      const [lib, cell, view] = k.split('/');
      const dir = this.ws.viewDir(lib, cell, view);
      if (!dir) continue;
      for (const e of Host.fs.list(dir)) {
        if (e.isDir) continue;
        const f = Host.path.join(dir, e.name);
        const st = Host.fs.stat(f);
        if (st) { files.set(f, `${st.mtime}:${st.size}`); owner.set(f, `${lib} ${cell} ${view}`); }
      }
    }
    return { files, owner, dirs: [...keys].map((k) => k.split('/')).map(([l, c, v]) => [this.ws.viewDir(l, c, v), `${l} ${c} ${v}`]).filter(([x]) => x) };
  },
  // the first cellview of a snapshot that changed since (a file modified, added or removed), or null
  designChanged(snap) {
    if (!snap) return null;
    for (const [f, stamp] of snap.files) {
      const st = Host.fs.stat(f);
      if (!st || `${st.mtime}:${st.size}` !== stamp) return snap.owner.get(f);
    }
    for (const [dir, name] of snap.dirs) for (const e of Host.fs.list(dir)) if (!e.isDir && !snap.files.has(Host.path.join(dir, e.name))) return name;
    return null;
  },

  async showNetlist() {
    try {
      this.lastDeck = (await this.netlist(this.runList()[0], Host.path.join(this.simDir(), 'netlist'))).text;
      this.bottom = 'netlist';
      this.renderBottom();
    } catch (e) { toast(e.message, 'error'); this.bottom = 'log'; this.renderBottom(); }
  },

  async run() {
    if (this.running || this.asking) return;
    const sim = this.sim();
    const ng = this.simPath();
    if (!ng) { toast(`${this.simLabel()} not found (Library Manager > Tools > Settings)`, 'error'); return; }
    // the analyses to run with a required field unset: asked for now (Cancel: no run)
    if (!(await this.askAtRun())) return;
    if (this.running) return;
    this.saveState();
    const runs = this.runList();
    const base = this.simDir();
    this.lines = [];
    this.bottom = 'log';
    this.renderBottom();
    this.runs = [];
    const t0 = Date.now();
    this.running = { total: runs.length, done: 0, procs: new Set(), stopped: false };
    // run map / progress bookkeeping (display only)
    this.plan = runs; this.runStat = runs.map(() => ({ s: 'queued' })); this.runT0 = t0; this.lastElapsed = null;
    this.sort = { key: null, dir: 0 }; this.resSel = new Set();
    this.render();
    this.startTimer();
    this.log(`${runs.length} run${runs.length > 1 ? 's' : ''} in ${tilde(base)}`);
    // the chosen and enabled analyses that do not run (an issue: unset or wrong arguments, not with this simulator)
    for (const p of AV.analysisPills(this.state.analyses, this.anaCtx())) if (p.issue) this.log(`${ANALYSIS_LABEL[p.k]} is not run: ${p.issue}`, 'warn');
    const env = this.procEnv(Tech.spiceEnv(this.tech));
    // no time limit unless Simulator Options sets one (Stop ends a run at any time)
    const limit = this.runLimit() || undefined;
    if (sim === 'ngspice') { const nt = this.threadsPerRun(); this.log(`ngspice: ${nt ? `${nt} thread${nt > 1 ? 's' : ''} per run` : 'threads as set by ngspice (spinit)'}`, 'dim'); }
    const results = new Array(runs.length);
    // the design as it is now: a cell that changes during the campaign stops it (see designSnapshot)
    const snap = runs.length > 1 ? this.designSnapshot() : null;
    const changedStop = (i, ti, when) => {
      const c = this.designChanged(snap);
      if (!c) return false;
      if (!this.running.changed) {
        this.running.changed = c;
        this.running.stopped = true;
        this.log(`${c} changed ${when}: the campaign stops so that no run mixes two states of the design (${this.running.done} of ${runs.length} runs done; run again for the rest)`, 'error');
      }
      this.setRunStat(i, { s: 'skip', ms: Date.now() - ti });
      return true;
    };
    let next = 0;
    const worker = async () => {
      while (next < runs.length && !this.running.stopped) {
        const i = next++;
        const r = runs[i];
        const dir = Host.path.join(base, r.name);
        const ti = Date.now();
        this.setRunStat(i, { s: 'running', t0: ti });
        if (changedStop(i, ti, 'before this run was netlisted')) break;
        Host.fs.rm(dir);
        Host.fs.mkdir(dir);
        let nlr;
        try { nlr = await this.netlist(r, dir); } catch (e) { this.log(e.message, 'error'); results[i] = { ...r, dir, ok: false, error: 'netlist', values: {} }; this.running.done++; this.setRunStat(i, { s: 'fail', ms: Date.now() - ti }); continue; }
        if (changedStop(i, ti, `while run ${r.label} was netlisted`)) break;
        if (i === 0) this.lastDeck = nlr.text;
        const logLines = [];
        const pre = runs.length > 1 ? `[${r.label}] ` : '';
        const show = (line, stream) => {
          if (runs.length === 1 || /error|warning|abort|fail/i.test(line)) this.log(pre + line, /error|abort|fail/i.test(line) ? 'error' : /warning/i.test(line) ? 'warn' : stream === 'err' ? 'dim' : '');
        };
        // Xyce: a message is a header line ("Netlist warning in file") and indented continuation lines, joined
        // here into one log line; its solver statistics and timing table stay in xyce.log
        let xmsg = null;
        const flushX = () => { if (xmsg) { if (!/No print specified/.test(xmsg)) show(xmsg); xmsg = null; } };
        const onLine = (line, stream) => {
          logLines.push(line);
          if (/Reference value\s*:|Percent complete|Current simulation time/.test(line)) return;   // progress counters
          if (/^Running analysis|^\s*Elapsed time/.test(line) && sim === 'vacask') return;
          if (sim !== 'xyce') { show(line, stream); return; }
          if (xmsg && /^\s+\S/.test(line) && !/^\s*(Number [A-Za-z ]+:|Failed Steps|Successful Step)/.test(line)) { xmsg += ' ' + line.trim(); return; }
          flushX();
          if (/^\s*(Number [A-Za-z ]+:|Failed Steps|Successful Step)/.test(line)) return;
          if (/error|warning|abort/i.test(line)) xmsg = line.trim();
        };
        let res;
        if (sim === 'xyce') {
          // one Xyce run per analysis; the PDK's and the design's Verilog-A models are plugins
          const plugins = [...((Tech.get(this.tech).xyce && Tech.get(this.tech).xyce.plugins()) || []), ...[...nlr.nl.vaUsed.values()].map((u) => u.plugin)];
          if (Tech.get(this.tech).xyce && !Tech.get(this.tech).xyce.plugins()) this.log('the PDK\'s Xyce plugins (PSP 103, R3, MOSVAR) are not built: install_dependencies.sh builds them', 'warn');
          for (const [k, deck] of Object.entries(nlr.decks)) {
            const cir = Host.path.join(dir, k + '.cir');
            Host.fs.writeText(cir, deck);
            this.log(`${pre}Xyce ${tilde(cir)}`);
            const args = [...(plugins.length ? ['-plugin', plugins.join(',')] : []), '-r', k + '.raw', k + '.cir'];
            res = await Host.proc.run({ cmd: ng, args, cwd: dir, env: this.procEnv(), timeout: limit, onStart: (id) => this.running.procs.add(id) }, onLine);
            flushX();
            if (res.code !== 0 || this.running.stopped) break;
          }
          Host.fs.writeText(Host.path.join(dir, 'xyce.log'), logLines.join('\n'));
          this.xyceNames(dir, Object.keys(nlr.decks));
        } else if (sim === 'vacask') {
          const cir = Host.path.join(dir, 'input.sim');
          Host.fs.writeText(cir, nlr.decks.input);
          const ee = Vacask.writeEmbeds(dir, nlr.decks.input);
          if (ee) this.log(`${pre}${ee}`, 'error');
          this.log(`${pre}VACASK ${tilde(cir)}`);
          res = await Host.proc.run({ cmd: ng, args: ['input.sim'], cwd: dir, env: this.procEnv(Vacask.env(this.tech)), timeout: limit, onStart: (id) => this.running.procs.add(id) }, onLine);
          Host.fs.writeText(Host.path.join(dir, 'vacask.log'), logLines.join('\n'));
          const an0 = this.state.analyses;
          const ran = AN.runnable(an0, { ...this.anaCtx(r), sim: 'vacask' }, ['op', 'dc', 'ac', 'noise', 'tran']);
          const dcScale = an0.dc.src === 'temp' ? 'temp-sweep' : /^i/i.test(an0.dc.src || '') ? 'i-sweep' : 'v-sweep';
          for (const e of Vacask.convertResults(dir, ran, { dcScale })) this.log(`${pre}${e}`, 'error');
        } else {
          const cir = Host.path.join(dir, 'input.cir');
          Host.fs.writeText(cir, nlr.decks.input);
          this.log(`${pre}ngspice ${tilde(cir)}`);
          res = await Host.proc.run({ cmd: ng, args: ['-b', cir], cwd: dir, env, timeout: limit, onStart: (id) => this.running.procs.add(id) }, onLine);
          Host.fs.writeText(Host.path.join(dir, 'ngspice.log'), logLines.join('\n'));
        }
        const an = this.state.analyses;
        const actx = this.anaCtx(r);
        // the registry's JS steps: sweeps assembled into one plot, the noise figure, port numbers, result names
        const postErr = sim === 'ngspice' && res && !this.running.stopped ? this.postProcess(dir, actx) : [];
        for (const e of postErr) this.log(`${pre}${e}`, 'error');
        const expected = AN.expectedFiles(an, actx);
        const missing = expected.filter((k) => !Host.fs.exists(Host.path.join(dir, k + '.raw')));
        const fatal = sim === 'xyce' ? /^\s*(Error|Netlist error|Xyce Abort)|Simulation aborted/i : sim === 'vacask' ? Vacask.FATAL : /^Error|simulation\(s\) aborted|fatal/i;
        const ok = res && res.code === 0 && !res.timedOut && !missing.length && !postErr.length && !logLines.some((l) => fatal.test(l.trim()));
        if (missing.length) this.log(`[${r.label}] no results for: ${missing.join(', ')}`, 'error');
        if (res && res.timedOut) this.log(`[${r.label}] stopped at the run time limit of ${limit} s (Setup > Simulator Options)`, 'error');
        results[i] = { ...r, dir, ok, error: ok ? null : res.timedOut ? 'timeout' : missing.length ? `no ${missing.join('/')} results` : postErr.length ? 'post-processing' : `exit ${res.code}`, values: {} };
        this.running.done++;
        this.setRunStat(i, { s: ok ? 'ok' : 'fail', ms: res.ms });
        this.renderStatus(`${r.label}: ${ok ? 'done' : 'failed'} (${(res.ms / 1000).toFixed(1)} s)`);
        this.log(`[${r.label}] ${ok ? 'done' : 'FAILED'} in ${(res.ms / 1000).toFixed(1)} s`, ok ? 'ok' : 'error');
      }
    };
    const n = Math.max(1, Math.min(this.state.parallel || 4, runs.length));
    await Promise.all(Array.from({ length: n }, worker));
    const stopped = this.running.stopped;
    const changed = this.running.changed;
    this.running = null;
    this.stopTimer();
    this.lastElapsed = Date.now() - t0;
    for (const st of this.runStat || []) if (st.s === 'queued' || st.s === 'running') st.s = 'skip';
    this.runs = results.filter(Boolean);
    this.loadResults();
    this.reevaluate(false);
    // several runs, all fine: the results matrix is the interesting view; a failure keeps the log in front
    if (this.runs.length > 1 && !stopped && this.runs.every((x) => x.ok)) this.bottom = 'results';
    this.render();
    this.log(`${stopped ? 'stopped' : 'finished'}: ${this.runs.filter((x) => x.ok).length}/${this.runs.length} ok in ${((Date.now() - t0) / 1000).toFixed(1)} s`, this.runs.every((x) => x.ok) ? 'ok' : 'error');
    logMsg(`simulation of ${this.state.design.cell}: ${this.runs.filter((x) => x.ok).length}/${this.runs.length} runs ok`, this.runs.every((x) => x.ok) ? 'ok' : 'error');
    if (changed) { logMsg(`simulation of ${this.state.design.cell} stopped: ${changed} changed during the campaign`, 'error'); toast(`Stopped: ${changed} changed during the runs`, 'error'); }
    if (this.runs.some((x) => x.ok)) {
      this.plotOutputs();
      if (AN.isOn(this.state.analyses.op) && this.state.annotateOp !== false) this.annotate();
    }
  },
  // Xyce names the nodes inside subcircuits xdut:mid; its raw files are rewritten with ngspice's names (xdut.mid), so
  // that signals of nets inside cells (Add Signals) and the waveform viewer read them alike for both simulators
  xyceNames(dir, kinds) {
    for (const k of kinds) {
      const f = Host.path.join(dir, k + '.raw');
      const u8 = Host.fs.readBinary(f);
      if (!u8) continue;
      try {
        const p = Raw.parse(u8)[0];
        if (!p || !p.vars.some((v) => v.name.includes(':'))) continue;
        const vars = p.vars.map((v) => ({ ...v, name: v.name.replace(/:/g, '.') }));
        const e = Host.fs.writeBinary(f, Raw.write({ title: p.title, date: p.date, plotname: p.plotname, complex: p.complex, vars, n: p.n, re: p.re, im: p.im }));
        if (e) this.log(`cannot rewrite ${f}: ${e}`, 'warn');
      } catch (err) { this.log(`cannot read ${f}: ${err.message}`, 'warn'); }
    }
  },
  // the registry's post steps in a run folder (raw files read and written there)
  postProcess(dir, ctx) {
    const io = {
      read: (name) => { const u8 = Host.fs.readBinary(Host.path.join(dir, name + '.raw')); return u8 ? Raw.parse(u8) : null; },
      write: (name, plot) => { if (!plot) throw new Error(`no results for ${name}.raw`); const e = Host.fs.writeBinary(Host.path.join(dir, name + '.raw'), Raw.write(plot)); if (e) throw new Error(`cannot write ${name}.raw: ${e}`); },
    };
    return AN.postProcess(this.state.analyses, ctx, io);
  },
  stop() {
    if (!this.running) return;
    this.running.stopped = true;
    for (const id of this.running.procs) Host.proc.kill(id);
    this.log('stopping…', 'warn');
  },

  loadResults() {
    for (const r of this.runs) {
      r.plots = {};
      for (const k of AN.ALL_KINDS) {
        const f = Host.path.join(r.dir, k + '.raw');
        const u8 = Host.fs.readBinary(f);
        if (!u8) continue;
        try { const p = Raw.parse(u8)[0]; if (p) r.plots[k] = p; } catch (e) { this.log(`cannot read ${f}: ${e.message}`, 'error'); }
      }
    }
  },
  // the result kind an output is evaluated on: its own, or the first (in AN.KINDS order) whose plot has every signal of
  // the expression and every bare vector name it uses (nf, s_2_1; design variables excluded); without such a plot the
  // signals alone decide (as before bare names were looked at)
  analysisFor(o, r) {
    if (o.analysis && o.analysis !== 'auto') return o.analysis;
    const sigs = Expr.signals(o.expr);
    const vars = new Set(this.state.vars.map((v) => v.name));
    const ids = Expr.names(o.expr).filter((n) => !vars.has(n));
    const pick = (useIds) => {
      for (const k of AN.KINDS) {
        const p = r.plots[k];
        if (!p) continue;
        const names = new Set(p.vars.map((v) => v.name));
        const ok = sigs.every((s) => s.names.every((n) => {
          const nm = n.toLowerCase();
          if (nm === '0') return true;
          return s.f[0] === 'i' ? names.has(`i(${nm})`) || names.has(`${nm}#branch`) : names.has(`v(${nm})`) || names.has(nm);
        })) && (!useIds || ids.every((n) => names.has(n.toLowerCase())));
        if (ok && (sigs.length || (useIds && ids.length) || k !== 'op')) return k;
      }
      return null;
    };
    return (ids.length ? pick(true) : null) || pick(false);
  },
  reevaluate(render = true) {
    const vars = Object.fromEntries(this.state.vars.filter((v) => v.name && !Number.isNaN(parseSI(v.value))).map((v) => [v.name, parseSI(v.value)]));
    for (const r of this.runs) {
      r.values = {};
      if (!r.ok || !r.plots) continue;
      const rv = { ...vars };
      if (r.sweep != null) rv[this.state.sweep.var] = parseSI(r.sweep);
      for (const o of this.state.outputs) {
        const k = this.analysisFor(o, r);
        if (!k) { r.values[o.name] = 'n/a'; continue; }
        try {
          const v = Expr.run(o.expr, Expr.plotContext(r.plots[k], rv));
          // one-point results (op, tf, pz, DC sensitivity) are numbers; a complex one (a pole) its real part unless
          // the expression takes real/imag/mag itself
          r.values[o.name] = Expr.isW(v) ? (AN.scalarKind(k, this.state.analyses) ? v.re[0] : { wave: true, analysis: k }) : v;
        } catch (e) { r.values[o.name] = 'error: ' + e.message; }
      }
    }
    if (render) { this.renderRight(); if (this.bottom === 'results') this.renderBottom(); }
  },

  plotOutputs() {
    const okRuns = this.runs.filter((r) => r.ok);
    if (!okRuns.length) { toast('No results to plot'); return; }
    const datasets = okRuns.map((r) => ({ label: `${this.state.design.cell}${okRuns.length > 1 ? ' ' + r.label : ''}`, dir: r.dir, files: Object.keys(r.plots || {}).map((k) => k + '.raw') }));
    const plot = [];
    for (const o of this.state.outputs) {
      if (o.plot === false) continue;
      const r0 = okRuns[0];
      const k = this.analysisFor(o, r0);
      if (!k || AN.scalarKind(k, this.state.analyses)) continue;
      const v = r0.values[o.name];
      if (v && typeof v === 'object' && v.wave) plot.push({ name: o.name, expr: o.expr, analysis: k });
    }
    const vars = Object.fromEntries(this.state.vars.filter((v) => v.name && !Number.isNaN(parseSI(v.value))).map((v) => [v.name, parseSI(v.value)]));
    Host.openWindow('wave', { load: { datasets, plot, replace: true, vars, title: `${this.state.design.lib} ${this.state.design.cell}` } });
  },
  annotate() {
    const r = this.runs.find((x) => x.ok && x.plots && x.plots.op);
    if (!r) return;
    const p = r.plots.op;
    const values = {};
    p.vars.forEach((v, i) => { const m = /^v\(([^.#()]+)\)$/.exec(v.name) || (!/[.#()]/.test(v.name) ? [null, v.name] : null); if (m) values[m[1]] = p.re[i][0]; });
    const d = this.state.design;
    const type = this.ws.viewType(d.lib, d.cell, d.view);
    let top = d;
    if (type === 'config') { const cfg = this.ws.read(d.lib, d.cell, d.view); if (cfg && cfg.top) top = cfg.top; }
    Host.sendTo('editor', 'annotate', { lib: top.lib, cell: top.cell, view: top.view, values });
  },

  // ------------------------------------------------------------ menus, keys
  sessionMenu() {
    return [
      { label: `Save State (${this.stateView()})`, accelerator: 'Ctrl+S', action: () => this.saveState() && toast(`State saved (${this.stateView()})`, 'ok') },
      { label: 'Save State As…', action: () => this.saveStateAs() },
      { label: 'Load State…', action: () => this.loadStateDialog() },
      { label: `Reload State (${this.stateView()})`, action: () => this.load(this.state.design.lib, this.state.design.cell, this.state.design.view, this.stateView()) },
      { label: 'Reset to Defaults', action: () => { const d = this.state.design; this.state = this.defaultState(d.lib, d.cell, d.view); this.setDirty(); this.render(); } },
      { type: 'separator' },
      { label: 'Open Simulation Folder', action: () => { Host.fs.mkdir(this.simDir()); Host.openPath(this.simDir()); } },
      { label: 'Close', action: () => window.close() },
    ];
  },
  setupMenu() {
    return [
      { label: 'Simulator Options…', action: async () => {
        const r = await formDialog('Simulator Options', [
          { key: 'options', label: '.options', value: this.state.options || '', placeholder: 'reltol=1e-4 gmin=1e-15', mono: true },
          { key: 'parallel', label: 'Parallel runs', value: String(this.state.parallel || 4), mono: true },
          { key: 'threads', label: 'ngspice threads per run', value: this.state.threads || '', mono: true, placeholder: 'auto: 1 with parallel runs, ngspice\'s own setting for a single run' },
          { key: 'runLimit', label: 'Run time limit (s)', value: this.state.runLimit || '', mono: true, placeholder: 'none' },
          { key: 'includes', label: 'Extra .include files', type: 'textarea', rows: 3, value: (this.state.includes || []).join('\n'), mono: true, placeholder: 'one file per line: absolute, $PDK_ROOT/..., or relative to the workspace folder' },
          { key: 'controlPre', label: 'Control lines before the analyses', type: 'textarea', rows: 3, value: this.state.controlPre || '', mono: true, placeholder: 'ngspice commands run before op, dc, ac, noise, tran (set, option, alter)' },
          { key: 'control', label: 'Control lines after the analyses', type: 'textarea', rows: 3, value: this.state.control || '', mono: true, placeholder: 'ngspice commands run after the analyses (meas, print, write)' },
        ], { width: 560 });
        if (!r) return;
        this.state.options = r.options.trim(); this.state.parallel = parseInt(r.parallel, 10) || 4;
        this.state.threads = parseInt(r.threads, 10) > 0 ? String(parseInt(r.threads, 10)) : '';
        this.state.runLimit = parseFloat(r.runLimit) > 0 ? String(parseFloat(r.runLimit)) : '';
        // $PDK_ROOT/... and workspace-relative entries are resolved here: the state and the decks hold absolute paths
        this.state.includes = r.includes.split('\n').map((x) => x.trim()).filter(Boolean).map((x) => this.ws.abs(x));
        this.state.controlPre = r.controlPre.trim(); this.state.control = r.control.trim();
        this.setDirty();
      } },
      { label: 'Reset Model Libraries', action: () => { this.state.models = Tech.get(this.tech).models().map((m) => ({ ...m, enabled: true })); this.setDirty(); this.renderLeft(); } },
    ];
  },
  outputsMenu() {
    return [
      { label: 'Add Expression…', action: () => this.addOutput() },
      { label: 'Add Signals from the Schematic…', action: () => this.addSignals() },
      { type: 'separator' },
      ...this.templates(),
      { type: 'separator' },
      { label: 'Delete All Outputs', action: () => { this.state.outputs = []; this.setDirty(); this.renderRight(); } },
    ];
  },
  // measurement templates (Outputs menu and the beaker button of the outputs panel)
  templates() {
    return [
      { label: 'Delay (in → out, 50%)', action: () => this.addOutput({ name: 'tpd', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")' }) },
      { label: 'Gain in dB (AC)', action: () => this.addOutput({ name: 'gain_db', expr: 'db20(v(out))', analysis: 'ac' }) },
      { label: 'Bandwidth −3 dB (AC)', action: () => this.addOutput({ name: 'bw', expr: 'bw(v(out), 3)', analysis: 'ac' }) },
      { label: 'Unity-gain frequency (AC)', action: () => this.addOutput({ name: 'ugf', expr: 'ugf(v(out))', analysis: 'ac' }) },
      { label: 'Phase margin (AC)', action: () => this.addOutput({ name: 'pm', expr: 'pm(v(out))', analysis: 'ac' }) },
      { label: 'Supply power (tran)', action: () => this.addOutput({ name: 'power', expr: '-average(i(V0))*vdd', analysis: 'tran' }) },
    ];
  },
  simMenu() {
    return [
      { label: 'Netlist and Run', accelerator: 'F5', action: () => this.run() },
      { label: 'Stop', enabled: !!this.running, action: () => this.stop() },
      { label: 'Netlist (show)', action: () => this.showNetlist() },
    ];
  },
  resultsMenu() {
    return [
      { label: 'Plot Outputs', action: () => this.plotOutputs() },
      { label: 'Annotate DC Operating Point', enabled: this.runs.some((r) => r.plots && r.plots.op), action: () => this.annotate() },
      { label: 'Results Table', action: () => { this.bottom = 'results'; this.renderBottom(); } },
      { label: 'Export Results CSV…', enabled: this.runs.length > 0, action: () => this.exportCSV() },
      { label: 'Open Waveform Viewer', action: () => Host.openWindow('wave', {}) },
    ];
  },
  onKey(e) {
    if (isTyping(e) || document.querySelector('.modal-overlay')) return;
    const k = keyName(e);
    if (k === 'F5') { e.preventDefault(); this.run(); }
    else if (k === 'Ctrl+S') { e.preventDefault(); if (this.saveState()) toast(`State saved (${this.stateView()})`, 'ok'); }
    else if (k === 'Escape' && this.running) this.stop();
  },
};

function sectionFits(m, s) {
  const r = m.role;
  if (!r || r === 'mos') return !/^(res|cap|hbt|dio)_/.test(s);
  return s.startsWith(r + '_') || s.startsWith(r);
}
function expandValues(s) {
  const t = s.trim();
  const m = /^(\S+):(\S+):(\S+)$/.exec(t);
  if (m) {
    const a = parseSI(m[1]), st = parseSI(m[2]), b = parseSI(m[3]);
    const out = [];
    if (st > 0) for (let v = a; v <= b + st * 1e-9; v += st) out.push(spiceNum(+v.toPrecision(10)));
    return out.slice(0, 500);
  }
  return t.split(/[\s,]+/).filter(Boolean);
}
function fmtValue(v) {
  if (v == null) return '';
  if (typeof v === 'number') return fmtSI(v, '', 5);
  if (typeof v === 'object' && v.wave) return '〰 ' + v.analysis;
  return String(v);
}
function specCheck(spec, v) {
  if (!spec || typeof v !== 'number' || Number.isNaN(v)) return null;
  const s = spec.trim();
  let m;
  if ((m = /^<\s*(\S+)$/.exec(s))) return v < parseSI(m[1]);
  if ((m = /^>\s*(\S+)$/.exec(s))) return v > parseSI(m[1]);
  if ((m = /^(\S+)\s+(\S+)$/.exec(s))) return v >= parseSI(m[1]) && v <= parseSI(m[2]);
  return null;
}

window.ANA = ANA;
ANA.init();
