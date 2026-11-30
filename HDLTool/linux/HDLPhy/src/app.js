'use strict';
/* global Host, PathUtil, Paths, Prefs, store, IS_MAC, MOD, REVEAL_LABEL, h, icon, Menus, showToast, modal, splitter, Fmt,
   currentTheme, THEMES, SchematicView, LayoutView */
// HDLPhy: Verilog -> standard cells of the chosen PDK (yosys) -> placed and routed layout (OpenROAD) -> GDS (KLayout)
// -> DRC and LVS. A project is a folder: its settings live in hdlphy.json, results in hdlphy_run/<top>/.
// The PDKs, their libraries, corners and sign-off tools come from the flow (`hdlphy_flow.py check`).

// Stages; the DRC and LVS tools and the PDK names in the descriptions follow the PDK (App.stageText)
const STAGES = [
  { id: 'synth', title: 'Synthesis', tool: 'yosys', icon: 'symbol-structure', desc: 'RTL to standard cells' },
  { id: 'floorplan', title: 'Floorplan', tool: 'OpenROAD', icon: 'layout', desc: 'Die, rows, tracks, power grid' },
  { id: 'place', title: 'Placement', tool: 'OpenROAD', icon: 'symbol-namespace', desc: 'Global and detailed placement, I/O pins' },
  { id: 'cts', title: 'Clock Tree', tool: 'OpenROAD', icon: 'git-merge', desc: 'Clock buffering, timing repair' },
  { id: 'route', title: 'Routing', tool: 'OpenROAD', icon: 'type-hierarchy-sub', desc: 'Global and detailed routing, fill' },
  { id: 'gds', title: 'GDS', tool: 'KLayout', icon: 'file-binary', desc: 'Stream out with the cell layouts' },
  { id: 'drc', title: 'DRC', tool: 'KLayout + Magic', icon: 'checklist', desc: 'Full design rule check of the GDS' },
  { id: 'lvs', title: 'LVS', tool: '', icon: 'git-compare', desc: 'Layout vs. the power-aware netlist' },
];
const LAST_STAGE = STAGES[STAGES.length - 1].id;
const TOOL_NAMES = { yosys: 'yosys', openroad: 'OpenROAD', klayout: 'KLayout', magic: 'Magic', netgen: 'netgen' };
const DEFAULT_PDK = 'sky130A';            // the flow's default: a project without "pdk" is SKY130
// Results written before the flow recorded the technology are SKY130 sky130_fd_sc_hd, corner unknown
const LEGACY_RUN = { pdk: 'sky130A', scl: 'sky130_fd_sc_hd', corner: null };
const TECH_KEYS = ['pdk', 'scl', 'corner'];
// What a finished routing (sign-off timing), DRC or LVS stage found (null when clean), from its metrics
function signoffIssue(id, m) {
  if (id === 'route' && m.route && m.route.signoff && (m.route.signoff.violations || []).length) {
    return 'Timing not met: ' + m.route.signoff.violations.map((x) => `${x.check} slack ${Fmt.num(x.slack_ns, 3)} ns at ${x.corner}`).join('; ');
  }
  if (id === 'drc' && m.drc && Number(m.drc.drc_clean) !== 1) return `${Fmt.num(m.drc.drc_klayout, 0)} KLayout and ${Fmt.num(m.drc.drc_magic, 0)} Magic DRC violations`;
  if (id === 'lvs' && m.lvs && Number(m.lvs.lvs_match) !== 1) {
    const split = (m.lvs.lvs_split_pins || []).length ? `, ${m.lvs.lvs_split_pins.join(', ')} labelled on unconnected pieces` : '';
    return `LVS mismatch: ${m.lvs.lvs_bad_nets} bad nets, ${m.lvs.lvs_bad_devices} bad devices, ${m.lvs.lvs_pin_mismatches} unmatched pins${split}`;
  }
  return null;
}
const BUS_ORDERS = [['free', 'Free (shortest wires)'], ['ascending', 'Bit 0 at bottom / left'], ['descending', 'Bit 0 at top / right']];
// A clock uncertainty from the project (0 is a valid value)
const nsOr = (v, d) => (v === '' || v == null || Number.isNaN(Number(v)) ? d : Math.max(0, Number(v)));
const PIN_SIDES = [['any', 'Any edge (automatic)'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom']];

const App = {
  project: null,       // { dir, files: [paths], cfg: {...} }
  modules: [],         // [{ name, file, ports: [{ name, dir, width }] }]
  running: false,
  stageState: {},      // id -> { status: 'idle'|'running'|'done'|'failed'|'skipped', seconds }
  metrics: {},
  tools: null,
  output: [],
  tab: 'schematic',
  sidebarView: 'design',
  panelTab: 'output',
  panelOpen: true,

  // ---------------------------------------------------------------- start-up

  start() {
    const L = Host.launch;
    document.body.classList.add(IS_MAC ? 'mac' : 'win');
    if (Host.platform === 'linux') document.body.classList.add('linux');
    if (L.theme && THEMES[L.theme]) Prefs.set('themeID', L.theme);
    this.applyTheme();
    this.build();
    Host.flow.onOutput((lines) => this.onFlowLines(lines));
    Host.flow.onExit((r) => this.onFlowExit(r));
    Host.onOpenPaths((paths) => this.openPaths(paths));
    Host.onCloseRequested(() => this.requestClose());
    this.checkTools();
    if (L.paths.length) this.openPaths(L.paths);
    else if (!L.dev && Prefs.get('restoreProject')) { const last = store.get('lastProject'); if (last && Host.fs.exists(last)) this.openPaths([last]); }
    if (L.tab) this.showTab(L.tab);
    this.render();
    document.addEventListener('keydown', (e) => this.onKey(e));
  },

  applyTheme() {
    const t = currentTheme();
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries(t)) if (typeof v === 'string') root.setProperty('--' + k, v);
    // layout canvas: background (the editor's in light themes), cell outlines, hovered cell
    root.setProperty('--layoutBG', t.dark ? '#0B0B0D' : t.editor);
    root.setProperty('--cellOutline', t.dark ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.3)');
    root.setProperty('--layoutHover', t.dark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.75)');
    root.colorScheme = t.dark ? 'dark' : 'light';
    document.body.classList.toggle('light', !t.dark);
    Host.setTheme({ dark: t.dark, editor: t.editor, titleBar: t.titleBar, titleFG: t.titleFG });
    if (this.layout) { this.layout.renderLayers(); this.layout.draw(); }     // layer swatches follow the canvas colors
  },

  // Tools, the selected PDK's files and the list of supported PDKs, from the flow (`check --pdk <selected>`).
  async checkTools() {
    const seq = (this.checkSeq = (this.checkSeq || 0) + 1);
    const want = this.project ? this.selectedTech().pdk : null;
    const r = await Host.flow.check(want);
    if (seq !== this.checkSeq) return;     // a newer check (another PDK) is on its way
    this.tools = r;
    this.render();
    // a project opened (or its PDK changed) while this check ran
    if (this.project && this.selectedTech().pdk !== want) this.checkTools();
  },
  // The check describes another PDK than the one now selected (PDK changed, project opened)
  checkStale() {
    const sel = this.tools && this.tools.selected;
    return !!(this.project && sel && sel.pdk !== this.selectedTech().pdk);
  },

  // ---------------------------------------------------------------- layout of the window

  build() {
    const root = document.getElementById('app');
    this.tabBtns = {
      schematic: h('button', { class: 'app-tab', onclick: () => this.showTab('schematic'), title: 'Schematic after synthesis' }, icon('circuit-board'), 'Schematic'),
      layout: h('button', { class: 'app-tab', onclick: () => this.showTab('layout'), title: 'Layout after place and route' }, icon('layers'), 'Layout'),
    };
    this.runBtn = h('button', { class: 'run-button', onclick: () => (this.running ? this.stop() : this.run('synth', LAST_STAGE)) });
    this.titleEl = h('span', null, 'HDLPhy');
    const titlebar = h('div', { class: 'titlebar' },
      h('span', { class: 'codicon codicon-chip app-logo' }),
      h('div', { class: 'tab-switcher' }, this.tabBtns.schematic, this.tabBtns.layout),
      h('div', { class: 'tb-spacer' }),
      h('div', { class: 'command-center', onclick: () => this.openFolderDialog(), title: 'Open a folder of Verilog files' }, icon('folder-opened'), this.titleEl),
      h('div', { class: 'tb-spacer' }),
      this.runBtn,
      (this.signoffBtn = h('button', { class: 'tb-btn', title: 'Run DRC + LVS on the GDS (F6)', onclick: () => this.runSignoff() }, icon('checklist'))),
      h('button', { class: 'tb-btn', title: 'Run one stage…', onclick: (e) => this.stageMenu(e) }, icon('debug-step-over')),
      h('div', { class: 'tb-sep' }),
      h('button', { class: 'tb-btn', title: 'Toggle side bar', onclick: () => { this.sidebarEl.classList.toggle('hidden'); this.sideSplit.classList.toggle('hidden'); } }, icon('layout-sidebar-left')),
      h('button', { class: 'tb-btn', title: 'Toggle panel', onclick: () => this.togglePanel() }, icon('layout-panel')),
      h('button', { class: 'tb-btn', title: 'Menu', onclick: (e) => this.appMenu(e) }, icon('menu')),
      h('div', { class: 'tb-overlay-space' }));
    titlebar.addEventListener('dblclick', (e) => { if (e.target === titlebar || e.target.classList.contains('tb-spacer')) Host.toggleMaximize(); });

    this.abItems = {};
    const ab = (id, ic, title) => (this.abItems[id] = h('div', { class: 'ab-item', title, onclick: () => this.showSidebar(id) }, icon(ic)));
    const activity = h('div', { class: 'activitybar' }, ab('design', 'files', 'Design'), ab('flow', 'run-all', 'Flow'), ab('reports', 'graph', 'Reports'),
      h('div', { class: 'ab-spacer' }), h('div', { class: 'ab-item', title: 'Settings', onclick: () => this.openSettings() }, icon('settings-gear')));

    this.sidebarEl = h('div', { class: 'sidebar', style: `width:${store.get('sidebarWidth', 300)}px` });
    this.sideSplit = splitter('v', () => this.sidebarEl.getBoundingClientRect().width, (w) => {
      w = Math.max(220, Math.min(560, w)); this.sidebarEl.style.width = w + 'px'; store.set('sidebarWidth', w);
    });

    this.schemRoot = h('div', { class: 'view-root' });
    this.layoutRoot = h('div', { class: 'view-root hidden' });
    this.panelEl = h('div', { class: 'panel', style: `height:${store.get('panelHeight', 200)}px` });
    this.panelSplit = splitter('h', () => this.panelEl.getBoundingClientRect().height, (v) => {
      v = Math.max(80, Math.min(window.innerHeight - 200, v)); this.panelEl.style.height = v + 'px'; store.set('panelHeight', v);
    }, true);
    const editor = h('div', { class: 'editor-col' }, this.schemRoot, this.layoutRoot, this.panelSplit, this.panelEl);
    this.statusEl = h('div', { class: 'statusbar' });
    root.append(titlebar, h('div', { class: 'main' }, activity, this.sidebarEl, this.sideSplit, editor), this.statusEl);

    this.schematic = new SchematicView(this.schemRoot, this);
    this.layout = new LayoutView(this.layoutRoot, this);
    this.showSidebar(store.get('sidebarView', 'design'));
    this.showTab(store.get('tab', 'schematic'));
    this.renderPanel();

    // drop a folder or Verilog files on the window
    root.addEventListener('dragover', (e) => { e.preventDefault(); });
    root.addEventListener('drop', (e) => {
      e.preventDefault();
      const paths = [...e.dataTransfer.files].map((f) => Host.pathForFile(f)).filter(Boolean);
      if (paths.length) this.openPaths(paths);
    });
  },

  showTab(t) {
    if (t !== 'schematic' && t !== 'layout') return;
    this.tab = t;
    store.set('tab', t);
    this.tabBtns.schematic.classList.toggle('on', t === 'schematic');
    this.tabBtns.layout.classList.toggle('on', t === 'layout');
    this.schemRoot.classList.toggle('hidden', t !== 'schematic');
    this.layoutRoot.classList.toggle('hidden', t !== 'layout');
    if (t === 'schematic') this.schematic.load(this.schematic.module);
    else { this.layout.resize(); this.layout.load(); }
  },

  showSidebar(v) {
    this.sidebarView = v;
    store.set('sidebarView', v);
    for (const [k, el] of Object.entries(this.abItems)) el.classList.toggle('active', k === v);
    this.sidebarEl.classList.remove('hidden');
    this.sideSplit.classList.remove('hidden');
    this.renderSidebar();
  },

  togglePanel() {
    this.panelOpen = !this.panelOpen;
    this.panelEl.classList.toggle('hidden', !this.panelOpen);
    this.panelSplit.classList.toggle('hidden', !this.panelOpen);
  },

  render() {
    this.titleEl.textContent = this.project ? `${PathUtil.basename(this.project.dir)} — ${this.project.cfg.top || 'no top module'}` : 'Open a folder of Verilog files…';
    Host.setTitle(this.project ? `${this.project.cfg.top || PathUtil.basename(this.project.dir)} — HDLPhy` : 'HDLPhy');
    this.runBtn.innerHTML = '';
    this.runBtn.append(icon(this.running ? 'debug-stop' : 'play'), this.running ? 'Stop' : 'Run Flow');
    this.runBtn.classList.toggle('running', this.running);
    this.runBtn.classList.toggle('disabled', !this.running && !(this.project && this.project.cfg.top));
    this.signoffBtn.classList.toggle('disabled', this.running || !this.project || !this.partialAllowed());
    this.renderSidebar();
    this.renderStatus();
    this.updateNotices();
  },

  // The notice in the Schematic and Layout tabs when the results belong to another technology
  updateNotices() {
    for (const v of [this.schematic, this.layout]) {
      if (!v || !v.noticeBox) continue;
      const n = this.mismatchNotice('banner tech-notice');
      v.noticeBox.replaceChildren(...(n ? [n] : []));
    }
    if (this.schematic) this.schematic.updateLabels();
  },

  // ---------------------------------------------------------------- projects

  async openFolderDialog() {
    const r = await Host.openDialog({ properties: ['openDirectory'], title: 'Open a folder with Verilog sources' });
    if (r.length) this.openPaths(r);
  },
  async openFilesDialog() {
    const r = await Host.openDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'Verilog / SystemVerilog', extensions: ['v', 'sv', 'vh', 'svh'] }] });
    if (r.length) this.openPaths(r);
  },

  openPaths(paths) {
    if (this.running) { showToast('Stop the current run first'); return; }
    let dir = paths[0];
    let files = null;
    const st = Host.fs.stat(dir);
    if (!st) return;
    if (!st.isDir) {
      if (PathUtil.basename(dir) === 'hdlphy.json') { dir = PathUtil.dirname(dir); } else {
        files = paths.filter((p) => /\.(v|sv)$/i.test(p));
        dir = PathUtil.dirname(dir);
      }
    }
    const saved = this.readProjectFile(dir);
    const all = Host.fs.hdlFiles(dir);
    const cfg = Object.assign({ sources: null, top: null, clock_port: null, clock_period_ns: 10, utilization: 40, aspect_ratio: 1,
      core_margin_um: 5, place_density: 0.6, pin_input_side: 'any', pin_output_side: 'any', pin_clock_side: 'inputs',
      pin_bus_order: 'free', defines: {}, include_dirs: [], clock_uncertainty_setup_ns: 0.25, clock_uncertainty_hold_ns: 0.25 }, saved || {});
    // pdk / scl / corner: absent = the flow's defaults (SKY130, its library and that library's default corner)
    // extra_sdc (SDC file appended to the constraints), dont_use (null: the PDK's list), signoff_corners
    // (null: the library's slow/typical/fast set), repair_corners (null: the sign-off corners) and
    // repair_hold_margin_ns (0.05): absent = the flow's defaults
    // sources are stored relative to the project folder
    // explicitly opened files win, then the saved list, then every non-testbench file in the folder
    let sources = files || (cfg.sources ? cfg.sources.map((s) => PathUtil.resolve(dir, s)) : all.filter((f) => !/(^|[/_])tb_|_tb\.s?v$|testbench/i.test(PathUtil.basename(f))));
    if (files && saved && saved.top) cfg.top = null;
    sources = sources.filter((s) => Host.fs.exists(s));
    this.project = { dir, all, cfg };
    this.project.cfg.sources = sources;
    this.scanModules();
    if (!cfg.top || !this.modules.some((m) => m.name === cfg.top)) cfg.top = this.guessTop();
    this.applyTopDefaults(!saved);
    this.saveProject();
    store.set('lastProject', dir);
    const recent = store.get('recentProjects', []).filter((p) => p !== dir);
    recent.unshift(dir);
    store.set('recentProjects', recent.slice(0, 10));
    this.loadRunState();
    if (this.checkStale()) this.checkTools();
    this.render();
    this.schematic.loadedKey = null;
    this.layout.loadedKey = null;
    if (this.tab === 'schematic') this.schematic.load(null); else this.layout.load();
  },

  readProjectFile(dir) {
    const t = Host.fs.readText(PathUtil.join(dir, 'hdlphy.json'));
    if (!t) return null;
    try { return JSON.parse(t); } catch { return null; }
  },

  saveProject() {
    if (!this.project) return;
    const c = this.project.cfg;
    const out = Object.assign({}, c, { sources: c.sources.map((s) => PathUtil.relative(this.project.dir, s) || s) });
    Host.fs.writeText(PathUtil.join(this.project.dir, 'hdlphy.json'), JSON.stringify(out, null, 1) + '\n');
  },

  runDir() {
    if (!this.project || !this.project.cfg.top) return null;
    return PathUtil.join(this.project.dir, 'hdlphy_run', this.project.cfg.top);
  },
  // KLayout layer properties for the shown layout: those of the PDK the results were made with
  lypPath() {
    const t = this.resultTech() || this.selectedTech();
    const info = this.pdkInfo(t.pdk);
    if (info && info.lyp) return info.lyp;
    return this.tools && this.tools.pdk && this.tools.selected && this.tools.selected.pdk === t.pdk ? this.tools.pdk.lyp : null;
  },
  layoutAvailable() { return this.layout.available(); },

  // ---------------------------------------------------------------- PDKs and the technology of the results

  pdkList() { return this.tools && Array.isArray(this.tools.pdks) ? this.tools.pdks : []; },
  pdkInfo(name) { return this.pdkList().find((p) => p.name === name) || null; },
  pdkShort(name) { const p = this.pdkInfo(name); return p ? p.short || p.name : name; },
  libInfo(t) { const p = this.pdkInfo(t.pdk); return p ? p.libraries.find((l) => l.name === t.scl) || null : null; },
  cornerLabel(t) {
    const lib = this.libInfo(t);
    const c = lib && lib.corners.find((x) => x.name === t.corner);
    return c ? c.label : t.corner || '';
  },
  // Why a PDK cannot be selected (null when it can)
  pdkProblem(p) {
    if (!p.installed) return `not installed in ${Paths.tilde(PathUtil.dirname(p.pdk_dir || ''))}`;
    if (!p.complete) {
      const lib = p.libraries.find((l) => l.name === p.default_scl);
      return `missing PDK files: ${(lib ? lib.missing_files : []).join(', ')}`;
    }
    return null;
  },
  // The technology the design is set to, with the PDK's default library and corner filled in
  selectedTech() {
    const c = this.project ? this.project.cfg : {};
    const pdk = c.pdk || DEFAULT_PDK;
    const info = this.pdkInfo(pdk);
    const scl = c.scl || (info ? info.default_scl : null);
    const lib = info && info.libraries.find((l) => l.name === scl);
    return { pdk, scl, corner: c.corner || (lib ? lib.default_corner : null) };
  },
  // Standard-cell name without the library prefix (sky130_fd_sc_hd__nand2_1, sg13g2_nand2_1 -> nand2_1)
  cellShort(name) {
    for (const p of this.pdkList()) for (const l of p.libraries) if (l.cell_prefix && name.startsWith(l.cell_prefix)) return name.slice(l.cell_prefix.length);
    return name.split('__').pop();
  },
  hasResults() { return Object.values(this.stageState).some((s) => s.status === 'done'); },
  // The technology the results in the run folder were made with (metrics.json "run"); null without results
  resultTech() {
    if (!this.hasResults()) return null;
    const r = this.metrics && this.metrics.run;
    return r && r.pdk ? { pdk: r.pdk, scl: r.scl || null, corner: r.corner || null } : Object.assign({}, LEGACY_RUN);
  },
  // The PDK the shown results belong to (the selected one when there are none)
  shownPdk() { return (this.resultTech() || this.selectedTech()).pdk; },
  // The results were made with another PDK, library or corner than the one selected: only a run from synthesis
  // may use them (the flow refuses the rest). Same rule as the flow's check_record: unknown values do not count.
  techMismatch() {
    if (this.running) return null;
    const r = this.resultTech();
    if (!r) return null;
    const s = this.selectedTech();
    const diff = TECH_KEYS.filter((k) => r[k] != null && s[k] != null && r[k] !== s[k]);
    return diff.length ? { result: r, selected: s, diff } : null;
  },
  // A technology as text, naming what differs: "SKY130 (sky130_fd_sc_hd, tt_025C_1v80)", "library ...", "corner ..."
  techText(t, diff) {
    if (diff.includes('pdk')) {
      const sub = [t.scl, t.corner].filter(Boolean);
      return this.pdkShort(t.pdk) + (sub.length ? ` (${sub.join(', ')})` : '');
    }
    if (diff.includes('scl')) return `library ${t.scl}` + (t.corner ? `, corner ${t.corner}` : '');
    return `corner ${this.cornerLabel(t)}`;
  },
  // "The results shown were made with SKY130 (...); the design is now set to IHP SG13G2 (...)."
  mismatchText(m) {
    return `The results shown were made with ${this.techText(m.result, m.diff)}; the design is now set to ${this.techText(m.selected, m.diff)}.`;
  },
  mismatchAdvice() { return 'Run the full flow (from Synthesis) to rebuild them; DRC + LVS, single stages and layout exports are off until then.'; },
  explainMismatch(m) {
    modal('Results of another technology', h('div', { class: 'vstack small' }, h('div', null, this.mismatchText(m)),
      h('div', null, 'A run folder holds the results of one PDK, library and corner, so a run that starts after Synthesis cannot use them.')),
    [{ label: 'Run Full Flow', primary: true, action: () => { setTimeout(() => this.run('synth', LAST_STAGE), 0); } }, { label: 'Cancel' }]);
  },
  // Notice element for the side bar views and the tabs (null when the results match the selection)
  mismatchNotice(cls) {
    const m = this.techMismatch();
    if (!m) return null;
    return h('div', { class: cls, title: this.mismatchText(m) + ' ' + this.mismatchAdvice() }, icon('warning', 'warn-icon'),
      h('span', { class: 'grow notice-text' }, this.mismatchText(m), ' ', h('span', { class: 'dim' }, 'Run the full flow to rebuild them.')),
      h('button', { class: 'vs-button small', onclick: () => this.run('synth', LAST_STAGE) }, icon('play'), 'Run Full Flow'));
  },
  // Changes the PDK: library and corner to that PDK's defaults, and the dont-use list back to the PDK's own
  // (a list names the cells of one library); everything else in the design is kept
  setPdk(name) {
    if (!this.project || this.running) return;
    const info = this.pdkInfo(name);
    if (!info || this.pdkProblem(info)) { this.render(); return; }     // not available: the selector shows the PDK in use again
    const c = this.project.cfg;
    c.pdk = name;
    c.scl = info.default_scl;
    c.corner = info.default_corner;
    delete c.dont_use;
    this.saveProject();
    this.checkTools();
    this.render();
    this.refreshViews();
  },
  // Re-draws the open tab after the technology or the results changed (notices, labels)
  refreshViews() {
    this.schematic.updateLabels();
    if (this.tab === 'schematic') this.schematic.load(this.schematic.module); else this.layout.load();
  },
  // DRC and LVS tool names and the stage descriptions for a PDK
  stageText(s, pdk) {
    const p = this.pdkInfo(pdk);
    const names = (ids) => ids.map((t) => TOOL_NAMES[t] || t).join(' + ');
    const lib = p && p.libraries.find((l) => l.name === p.default_scl);
    if (s.id === 'synth') return { tool: s.tool, desc: p ? `RTL to ${p.short} standard cells` : s.desc };
    if (s.id === 'floorplan') return { tool: s.tool, desc: lib && lib.tap_cells ? 'Die, rows, tracks, taps, power grid' : s.desc };
    if (s.id === 'drc') return { tool: p ? names(p.drc_engines) : s.tool, desc: p ? `Full ${p.short} design rule check of the GDS` : s.desc };
    if (s.id === 'lvs') return { tool: p ? names(p.lvs_tools || []) : s.tool, desc: s.desc };
    return { tool: s.tool, desc: s.desc };
  },

  // Module declarations and ports, read from the sources with a light parser (enough for picking the top and the clock).
  scanModules() {
    const mods = [];
    for (const f of this.project.all) {
      let text = Host.fs.readText(f);
      if (!text) continue;
      text = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
      const re = /\bmodule\s+(\w+)\s*(#\s*\([\s\S]*?\)\s*)?\(([\s\S]*?)\)\s*;([\s\S]*?)\bendmodule\b/g;
      let m;
      while ((m = re.exec(text))) {
        const ports = [];
        const head = m[3], body = m[4];
        const decl = /\b(input|output|inout)\b\s*(?:wire|reg|logic|signed|\s)*\s*(\[[^\]]+\])?\s*([\w\s,]+?)(?=[;)]|,\s*(?:input|output|inout)\b|$)/g;
        let d;
        for (const src of [head, body]) {
          decl.lastIndex = 0;
          while ((d = decl.exec(src))) {
            for (const n of d[3].split(',').map((s) => s.trim()).filter((s) => /^\w+$/.test(s))) {
              if (!ports.some((p) => p.name === n)) ports.push({ name: n, dir: d[1], width: d[2] || '' });
            }
          }
        }
        const insts = [];
        const instRe = /^\s*(\w+)\s*(?:#\s*\([^;]*?\)\s*)?(\w+)\s*\(/gm;
        let k;
        while ((k = instRe.exec(body))) if (!/^(if|for|while|case|assign|always|initial|function|task|module|begin|end|else|wire|reg|logic|input|output|inout|parameter|localparam|generate|genvar|integer|return)$/.test(k[1])) insts.push(k[1]);
        mods.push({ name: m[1], file: f, ports, insts, included: this.project.cfg.sources.includes(f) });
      }
    }
    this.modules = mods;
  },

  guessTop() {
    const inc = this.modules.filter((m) => m.included);
    const used = new Set(inc.flatMap((m) => m.insts));
    const tops = inc.filter((m) => !used.has(m.name) && !/^tb|_tb$|testbench/i.test(m.name));
    const pick = tops.find((m) => m.ports.length) || tops[0] || inc[0];
    return pick ? pick.name : null;
  },

  topModule() { return this.project && this.modules.find((m) => m.name === this.project.cfg.top); },

  applyTopDefaults(fresh) {
    const top = this.topModule();
    const c = this.project.cfg;
    if (!top) return;
    const inputs = top.ports.filter((p) => p.dir === 'input');
    if (fresh || c.clock_port == null || (c.clock_port && !inputs.some((p) => p.name === c.clock_port))) {
      const clk = inputs.find((p) => /^(clk|clock|clk_i|i_clk|sys_clk|clk_in)$/i.test(p.name)) || inputs.find((p) => /cl(oc)?k/i.test(p.name));
      c.clock_port = clk ? clk.name : '';
    }
  },

  setCfg(k, v) {
    if (!this.project) return;
    this.project.cfg[k] = v;
    if (k === 'top') { this.applyTopDefaults(false); this.loadRunState(); this.schematic.loadedKey = null; this.layout.loadedKey = null; }
    if (k === 'sources') {
      this.scanModules();
      const inc = this.modules.filter((m) => m.included);
      if (!inc.some((m) => m.name === this.project.cfg.top)) { this.project.cfg.top = this.guessTop(); this.applyTopDefaults(false); this.loadRunState(); }
    }
    this.saveProject();
    this.render();
    if (k === 'top') { if (this.tab === 'schematic') this.schematic.load(null); else this.layout.load(); }
    if (k === 'corner' || k === 'scl') this.refreshViews();
  },

  // Restores stage status and metrics from an earlier run of this top module.
  loadRunState() {
    this.stageState = {};
    this.metrics = {};
    const run = this.runDir();
    if (!run) return;
    const m = Host.fs.readText(PathUtil.join(run, 'reports', 'metrics.json'));
    if (m) { try { this.metrics = JSON.parse(m); } catch { /* ignore */ } }
    const marks = { synth: 'results/gate.json', floorplan: 'results/2_floorplan.odb', place: 'results/3_place.odb', cts: 'results/4_cts.odb',
      route: 'results/5_route.odb', gds: 'results/final.gds', drc: 'reports/signoff_drc.rpt', lvs: 'reports/lvs.rpt' };
    for (const s of STAGES) {
      if (Host.fs.exists(PathUtil.join(run, ...marks[s.id].split('/')))) this.stageState[s.id] = { status: 'done', seconds: null, old: true, warn: signoffIssue(s.id, this.metrics) };
    }
  },

  // ---------------------------------------------------------------- running the flow

  writeRunConfig() {
    const c = this.project.cfg;
    const run = this.runDir();
    const cfg = {
      design: c.top, top: c.top, sources: c.sources, include_dirs: (c.include_dirs || []).map((d) => PathUtil.resolve(this.project.dir, d)),
      defines: c.defines || {}, clock_port: c.clock_port || '', clock_period_ns: Number(c.clock_period_ns) || 10,
      utilization: Number(c.utilization) || 40, aspect_ratio: Number(c.aspect_ratio) || 1, core_margin_um: Number(c.core_margin_um) || 5,
      place_density: Number(c.place_density) || 0.6, pin_input_side: c.pin_input_side || 'any', pin_output_side: c.pin_output_side || 'any',
      pin_clock_side: c.pin_clock_side || 'inputs', pin_bus_order: c.pin_bus_order || 'free', threads: Prefs.get('threads'), run_dir: run,
      clock_uncertainty_setup_ns: nsOr(c.clock_uncertainty_setup_ns, 0.25), clock_uncertainty_hold_ns: nsOr(c.clock_uncertainty_hold_ns, 0.25),
    };
    // the run config lives in the run folder: the SDC file as an absolute path
    if (c.extra_sdc) cfg.extra_sdc = PathUtil.resolve(this.project.dir, c.extra_sdc);
    if (Array.isArray(c.dont_use)) cfg.dont_use = c.dont_use;
    if (Array.isArray(c.signoff_corners)) cfg.signoff_corners = c.signoff_corners;
    if (Array.isArray(c.repair_corners)) cfg.repair_corners = c.repair_corners;
    if (c.repair_hold_margin_ns != null && c.repair_hold_margin_ns !== '') cfg.repair_hold_margin_ns = nsOr(c.repair_hold_margin_ns, 0.05);
    // the technology; an unknown library or corner is left to the flow's defaults
    const t = this.selectedTech();
    cfg.pdk = t.pdk;
    if (t.scl) cfg.scl = t.scl;
    if (t.corner) cfg.corner = t.corner;
    const p = PathUtil.join(run, 'config.json');
    const err = Host.fs.writeText(p, JSON.stringify(cfg, null, 1) + '\n');
    if (err) { showToast('Could not write the run configuration: ' + err); return null; }
    return p;
  },

  async run(from, to) {
    if (this.running || !this.project) return;
    const c = this.project.cfg;
    if (!c.top) { showToast('Choose a top module first'); this.showSidebar('design'); return; }
    if (!c.sources.length) { showToast('Add Verilog sources first'); return; }
    // results of another PDK, library or corner: only a run from synthesis (the flow refuses the rest)
    const mm = from !== STAGES[0].id && this.techMismatch();
    if (mm) { this.explainMismatch(mm); return; }
    const t = this.selectedTech();
    const pinfo = this.pdkInfo(t.pdk);
    if (pinfo && this.pdkProblem(pinfo)) {
      modal('PDK not available', h('div', { class: 'vstack small' }, h('div', null, `${pinfo.title}: ${this.pdkProblem(pinfo)}.`),
        h('div', { class: 'dim' }, 'Install it in $PDK_ROOT (~/eda/pdks), or choose another PDK in the Design view.')), [{ label: 'OK', primary: true }]);
      return;
    }
    const missing = this.missingTools(from, to);
    if (missing.length) {
      modal('Tools not found', h('div', { class: 'vstack small' }, ...missing.map((m) => h('div', null, h('b', null, m.name), ' — ', m.hint))), [{ label: 'OK', primary: true }],
        'HDLPhy runs yosys, OpenROAD, KLayout, Magic and netgen. These were not found:');
      return;
    }
    const cfgPath = this.writeRunConfig();
    if (!cfgPath) return;
    const i0 = STAGES.findIndex((s) => s.id === from), i1 = STAGES.findIndex((s) => s.id === to);
    for (let i = i0; i < STAGES.length; i++) { delete this.stageState[STAGES[i].id]; delete this.metrics[STAGES[i].id]; }
    for (let i = i0; i <= i1; i++) this.stageState[STAGES[i].id] = { status: 'queued' };
    // a run from synthesis rebuilds the folder with the selected technology (the flow records it)
    if (i0 === 0) this.metrics = { run: { pdk: t.pdk, scl: t.scl, corner: t.corner } };
    this.output = [];
    this.flowArgs = ['run', cfgPath, '--from', from, '--to', to];
    this.lastRange = [from, to];
    const r = await Host.flow.start(this.flowArgs);
    if (!r.ok) { showToast(r.error); return; }
    this.running = true;
    this.runStart = Date.now();
    this.panelTab = 'output';
    if (!this.panelOpen) this.togglePanel();
    this.showSidebar('flow');
    this.render();
    this.renderPanel();
    if (this.tab === 'schematic' && i0 === 0) this.schematic.showEmpty();
    if (this.tab === 'layout' && i0 <= 5) this.layout.showEmpty();
  },

  stop() { Host.flow.stop(); },

  // DRC and LVS check the GDS of the last run, so they need final.gds (and the routed final_pg.v)
  signoffReady() {
    const run = this.runDir();
    return !!(run && Host.fs.exists(PathUtil.join(run, 'results', 'final.gds')) && Host.fs.exists(PathUtil.join(run, 'results', 'final_pg.v')));
  },

  runSignoff() {
    if (this.running) return;
    const mm = this.techMismatch();
    if (mm) { this.explainMismatch(mm); return; }
    if (!this.signoffReady()) { showToast('DRC and LVS check the GDS: run the full flow first'); return; }
    this.run('drc', 'lvs');
  },
  // Partial runs (from a stage after synthesis) need results of the selected technology
  partialAllowed() { return !this.techMismatch(); },

  missingTools(from, to) {
    if (!this.tools || !this.tools.tools) return [];
    const i0 = STAGES.findIndex((s) => s.id === from), i1 = STAGES.findIndex((s) => s.id === to);
    const need = new Set();
    const p = this.pdkInfo(this.selectedTech().pdk);
    const uses = { synth: ['yosys'], gds: ['klayout'], drc: p ? p.drc_engines : ['klayout', 'magic'], lvs: p ? p.lvs_tools || [] : ['magic', 'netgen'] };
    for (let i = i0; i <= i1; i++) for (const t of uses[STAGES[i].id] || ['openroad']) need.add(t);
    const hints = { yosys: 'build it with setup/install-eda-tools.sh build (into ~/eda/tools/yosys) or install the OSS CAD Suite',
      openroad: 'build it with setup/install-eda-tools.sh build (into ~/eda/tools/openroad)', klayout: 'sudo apt install klayout',
      magic: 'build it with setup/install-eda-tools.sh build (into ~/eda/tools/magic)', netgen: 'build it with setup/install-eda-tools.sh build (into ~/eda/tools/netgen)' };
    return [...need].filter((t) => !this.tools.tools[t]).map((t) => ({ name: t, hint: hints[t] }));
  },

  // Exports an intermediate layout view (floorplan / place / cts) through the flow driver.
  exportView(stage) {
    return new Promise(async (resolve) => {
      if (this.techMismatch()) { resolve(false); return; }   // the flow refuses it too (another PDK's DEF)
      const cfgPath = this.writeRunConfig();
      if (!cfgPath) { resolve(false); return; }
      this.viewResolve = resolve;
      const r = await Host.flow.start(['view', cfgPath, stage]);
      if (!r.ok) { this.viewResolve = null; resolve(false); return; }
      this.exporting = true;
      this.renderStatus();
    });
  },

  onFlowLines(lines) {
    const add = [];
    for (const line of lines) {
      if (line.startsWith('##HDLPHY ')) {
        let ev;
        try { ev = JSON.parse(line.slice(9)); } catch { continue; }
        this.onFlowEvent(ev);
        if (ev.event === 'stage' || ev.event === 'error' || (ev.event === 'log' && ev.text)) add.push({ kind: ev.warn || (ev.event === 'log' && /^sign-off:/.test(ev.text)) ? 'error' : 'event', text: this.describeEvent(ev), ev });
      } else add.push({ kind: /\b(ERROR|Error|error:)/.test(line) ? 'error' : /\b(WARNING|Warning)\b/.test(line) ? 'warning' : 'text', text: line });
    }
    this.output.push(...add);
    if (this.output.length > 20000) this.output.splice(0, this.output.length - 20000);
    this.appendOutput(add);
  },

  describeEvent(ev) {
    if (ev.event === 'stage') {
      const s = STAGES.find((x) => x.id === ev.stage);
      const name = s ? s.title : ev.stage;
      if (ev.status === 'start') return `▶ ${name}`;
      if (ev.status === 'done' && ev.warn) return `⚠ ${name} finished in ${Fmt.secs(ev.seconds)} and found errors: ${ev.warn}`;
      return ev.status === 'done' ? `✔ ${name} finished in ${Fmt.secs(ev.seconds)}` : `✖ ${name} failed after ${Fmt.secs(ev.seconds)}`;
    }
    if (ev.event === 'error') return '✖ ' + ev.message;
    return ev.text;
  },

  onFlowEvent(ev) {
    if (ev.event === 'stage') {
      this.stageState[ev.stage] = { status: ev.status === 'start' ? 'running' : ev.status, seconds: ev.seconds, started: ev.status === 'start' ? Date.now() : null, warn: ev.warn || null };
      if (ev.status === 'start' && ev.stage === STAGES[0].id) this.runIssues = [];
      if (ev.status === 'done' && ev.stage === 'synth') { this.schematic.loadedKey = null; if (this.tab === 'schematic') this.schematic.load(null); }
      if (ev.status === 'done' && ev.stage === 'gds') { this.layout.loadedKey = null; this.layout.stageId = 'route'; if (this.tab === 'layout') this.layout.load(); }
      if (ev.status === 'done' && ev.stage === 'cts') {
        const cts = this.metrics.synth && this.metrics.synth.has_clock === false;
        if (cts) this.stageState.cts.note = 'no clock';
      }
      this.renderSidebar();
      this.renderStatus();
    } else if (ev.event === 'run' && ev.pdk && ev.stages && ev.stages[0] === STAGES[0].id) {
      this.metrics.run = { pdk: ev.pdk, scl: ev.scl || null, corner: ev.corner || null };
    } else if (ev.event === 'metrics') {
      this.metrics[ev.stage] = Object.assign(this.metrics[ev.stage] || {}, ev.values);
      if (this.sidebarView !== 'design') this.renderSidebar();
    } else if (ev.event === 'error') {
      showToast(ev.message, 5000);
    } else if (ev.event === 'finished') {
      this.runIssues = ev.issues || [];
    }
  },

  onFlowExit(r) {
    if (this.exporting) {
      this.exporting = false;
      const res = this.viewResolve;
      this.viewResolve = null;
      this.renderStatus();
      if (res) res(r.code === 0);
      return;
    }
    this.running = false;
    for (const [k, s] of Object.entries(this.stageState)) if (s.status === 'running' || s.status === 'queued') this.stageState[k] = { status: s.status === 'running' ? 'failed' : 'idle', note: r.signal ? 'stopped' : '' };
    const failed = Object.entries(this.stageState).find(([, s]) => s.status === 'failed');
    const issues = !r.signal && !failed ? this.runIssues || [] : [];
    // exit code 3: DRC or LVS errors (and maybe a timing violation too); 4: only the sign-off timing is not met.
    // Either way every stage finished and the results are complete.
    const timingOnly = r.code === 4;
    const done = `Done in ${Fmt.secs((Date.now() - this.runStart) / 1000)}`;
    const msg = r.signal ? 'Run stopped' : failed ? `${STAGES.find((s) => s.id === failed[0]).title} failed — see the Output panel`
      : issues.length ? `${done}, ${timingOnly ? 'timing not met' : 'with sign-off errors'} — ${issues.join('; ')}` : done;
    this.output.push({ kind: failed || issues.length ? 'error' : 'event', text: (failed || issues.length ? '✖ ' : '✔ ') + msg });
    this.appendOutput([this.output[this.output.length - 1]]);
    showToast(msg, issues.length ? 8000 : 4000);
    this.runIssues = [];
    const ran = this.stageState;
    this.loadRunState();
    // keep this run's times and failures; the files only tell which stages have results
    for (const [k, st] of Object.entries(ran)) if (st.status === 'done' || st.status === 'failed') this.stageState[k] = st;
    this.render();
    this.schematic.loadedKey = null;
    this.layout.loadedKey = null;
    if (this.tab === 'schematic') this.schematic.load(this.schematic.module); else this.layout.load();
  },

  // ---------------------------------------------------------------- cross-probing

  findInLayout(name) {
    this.showTab('layout');
    const go = () => { if (!this.layout.find(name)) showToast(`${name} is not in the layout (it may have been removed or renamed by optimization)`); };
    if (this.layout.data) go(); else setTimeout(go, 600);
  },
  findInSchematic(name) {
    this.showTab('schematic');
    const go = () => {
      if (this.schematic.view !== 'gate') { this.schematic.setView('gate'); setTimeout(go, 800); return; }
      if (this.schematic.result && this.schematic.result.cellInfo[name]) this.schematic.select(name);
      else showToast(`${name} is not in the synthesized netlist (added during place and route)`);
    };
    setTimeout(go, 300);
  },

  // ---------------------------------------------------------------- sidebar

  renderSidebar() {
    if (!this.sidebarEl) return;
    const v = this.sidebarView;
    this.sidebarEl.innerHTML = '';
    if (v === 'design') this.renderDesign();
    else if (v === 'flow') this.renderFlow();
    else this.renderReports();
  },

  section(title, ...rest) { return h('div', { class: 'section-header' }, icon('chevron-down'), title, ...rest); },

  renderDesign() {
    const sb = this.sidebarEl;
    sb.append(h('div', { class: 'sb-title' }, 'DESIGN', h('div', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: 'Open folder…', onclick: () => this.openFolderDialog() }, icon('folder-opened')),
      h('button', { class: 'icon-btn', title: 'Reload sources', onclick: () => this.project && this.openPaths([this.project.dir]) }, icon('refresh'))));
    if (!this.project) {
      const recent = store.get('recentProjects', []).filter((p) => Host.fs.exists(p));
      sb.append(h('div', { class: 'sidebar-empty' },
        h('div', { class: 'dim' }, `Open a folder with Verilog sources (for example one made in HDL Simulator). HDLPhy synthesizes it to ${this.pdkList().length ? this.pdkList().map((p) => p.short).join(' or ') + ' standard cells' : 'standard cells'}, places and routes it, and checks it with DRC and LVS.`),
        h('button', { class: 'vs-button full', onclick: () => this.openFolderDialog() }, 'Open Folder'),
        h('button', { class: 'vs-button secondary full', onclick: () => this.openFilesDialog() }, 'Open Files'),
        h('button', { class: 'vs-button secondary full', onclick: () => this.openExample() }, 'Open Example (counter, UART)'),
        recent.length ? h('div', { class: 'small-dim', style: 'margin:8px 0 0' }, 'Recent') : null,
        ...recent.map((p) => h('div', { class: 'recent-row link', onclick: () => this.openPaths([p]) }, icon('folder'), h('span', null, PathUtil.basename(p)), h('span', { class: 'dim small' }, Paths.tilde(PathUtil.dirname(p)))))));
      return;
    }
    const c = this.project.cfg;
    const scroll = h('div', { class: 'scroll form' });
    sb.append(scroll);
    // sources
    scroll.append(...this.foldSection('sources', 'SOURCES', () => this.project.all.map((f) => {
      const on = c.sources.includes(f);
      const mods = this.modules.filter((m) => m.file === f).map((m) => m.name).join(', ');
      return h('label', { class: 'trow src-row', title: f },
        h('input', { type: 'checkbox', checked: on, onchange: (e) => this.setCfg('sources', e.target.checked ? [...c.sources, f] : c.sources.filter((s) => s !== f)) }),
        icon('file-code', 'ficon'), h('span', { class: 'nm' }, PathUtil.relative(this.project.dir, f)), h('span', { class: 'detail' }, mods));
    }), h('span', { class: 'sub' }, `${c.sources.length} of ${this.project.all.length}`), h('div', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: 'Add files…', onclick: async () => {
        const r = await Host.openDialog({ properties: ['openFile', 'multiSelections'], defaultPath: this.project.dir, filters: [{ name: 'Verilog', extensions: ['v', 'sv', 'vh', 'svh'] }] });
        if (r.length) { for (const f of r) if (!this.project.all.includes(f)) this.project.all.push(f); this.setCfg('sources', [...new Set([...c.sources, ...r])]); }
      } }, icon('add'))));
    // top & clock
    const included = this.modules.filter((m) => c.sources.includes(m.file));
    const top = this.topModule();
    // one row per setting: label on the left, control on the right; a short note under the control only where
    // it depends on the value, the static explanations are tooltips (title) of the row
    const field = (label, ctl, hint, tip) => h('div', { class: 'form-row', title: tip || null }, h('div', { class: 'form-label' }, label),
      h('div', { class: 'form-ctl' }, ctl, hint ? h('div', { class: 'set-hint' }, hint) : null));
    const num = (k, step, min, max, unit, def) => h('div', { class: 'hstack' }, h('input', { class: 'vs-input', type: 'number', step, min, max, value: c[k] != null ? c[k] : def,
      onchange: (e) => { const v = parseFloat(e.target.value); if (!Number.isNaN(v)) this.setCfg(k, Math.max(min, Math.min(max, v))); } }), unit ? h('span', { class: 'dim small ellipsis' }, unit) : null);
    const form = (...rows) => h('div', { class: 'form compact' }, ...rows);
    scroll.append(...this.foldSection('top', 'TOP MODULE', () => form(
      field('Top', h('select', { class: 'vs-select full', onchange: (e) => this.setCfg('top', e.target.value) },
        included.length ? included.map((m) => h('option', { value: m.name, selected: m.name === c.top }, m.name)) : h('option', null, 'No modules in the sources')),
      top ? h('span', { class: 'ellipsis', style: 'display:block' }, `${top.ports.filter((p) => p.dir === 'input').length} inputs, ${top.ports.filter((p) => p.dir === 'output').length} outputs · ${PathUtil.basename(top.file)}`) : null,
      top ? `Defined in ${top.file}` : null),
      field('Clock', h('select', { class: 'vs-select full', onchange: (e) => this.setCfg('clock_port', e.target.value) },
        h('option', { value: '', selected: !c.clock_port }, 'None (combinational)'),
        (top ? top.ports.filter((p) => p.dir === 'input' && !p.width) : []).map((p) => h('option', { value: p.name, selected: p.name === c.clock_port }, p.name)))),
      field('Clock period', num('clock_period_ns', 0.5, 1, 1000, c.clock_period_ns ? `ns · ${Fmt.num(1000 / c.clock_period_ns, 1)} MHz` : 'ns'), null,
        c.clock_port ? null : 'Virtual clock: times the paths from the inputs to the outputs'))));
    scroll.append(...this.foldSection('floorplan', 'FLOORPLAN', () => form(
      field('Utilization', num('utilization', 5, 5, 90, '%'), null, 'Cell area / core area'),
      field('Aspect ratio', num('aspect_ratio', 0.1, 0.2, 5, 'H / W')),
      field('Core margin', num('core_margin_um', 1, 2, 100, 'µm'), null, 'Space between the core and the die edge'),
      field('Density', num('place_density', 0.05, 0.2, 1, ''), null, 'Placement density: target density for global placement'))));
    // I/O pin edges (applied by the floorplan, which sizes the die for them, and the placement)
    const sideSel = (k, extra) => h('select', { class: 'vs-select full', onchange: (e) => this.setCfg(k, e.target.value) },
      [...(extra || []), ...PIN_SIDES].map(([v, l]) => h('option', { value: v, selected: v === (c[k] || (extra ? extra[0][0] : 'any')) }, l)));
    const pinLayers = (this.pdkInfo(this.selectedTech().pdk) || {}).pin_layers;
    const sideTip = (v) => (!pinLayers ? null : v === 'left' || v === 'right' ? `${pinLayers.h} pins` : v === 'top' || v === 'bottom' ? `${pinLayers.v} pins` : null);
    const clkSide = c.pin_clock_side === 'inputs' || !c.pin_clock_side ? c.pin_input_side : c.pin_clock_side;
    const pinsTip = 'The die grows if an edge is too short for its pins. Takes effect from Floorplan.';
    scroll.append(...this.foldSection('pins', 'PINS', () => form(
      field('Inputs', sideSel('pin_input_side'), null, [sideTip(c.pin_input_side), pinsTip].filter(Boolean).join('. ')),
      field('Outputs', sideSel('pin_output_side'), null, [sideTip(c.pin_output_side), pinsTip].filter(Boolean).join('. ')),
      c.clock_port ? field('Clock', sideSel('pin_clock_side', [['inputs', 'With the inputs']]), null, [sideTip(clkSide), pinsTip].filter(Boolean).join('. ')) : null,
      field('Bus order', h('select', { class: 'vs-select full', onchange: (e) => this.setCfg('pin_bus_order', e.target.value) },
        BUS_ORDERS.map(([v, l]) => h('option', { value: v, selected: v === (c.pin_bus_order || 'free') }, l))), null,
      c.pin_bus_order && c.pin_bus_order !== 'free' ? 'Each bus kept together, in bit-index order along its edge' : 'The pin placer orders the bits for the shortest wires'))));
    scroll.append(...this.foldSection('timing', 'TIMING', () => this.renderTiming(field, num, form)));
    scroll.append(...this.foldSection('technology', 'TECHNOLOGY', () => this.renderTechnology(field)));
    scroll.append(h('div', { class: 'pad-x', style: 'padding-top:10px' },
      h('button', { class: 'vs-button full', disabled: this.running || !c.top, onclick: () => this.run('synth', LAST_STAGE) }, icon('play'), 'Run Full Flow'),
      h('div', { class: 'btn-pair' },
        h('button', { class: 'vs-button secondary', disabled: this.running || !c.top, onclick: () => this.run('synth', 'synth') }, icon('symbol-structure'), 'Synthesis Only'),
        this.signoffButton())));
    scroll.append(h('div', { class: 'sidebar-foot' }, 'Settings are saved in ', h('span', { class: 'mono' }, 'hdlphy.json'), ', results in ', h('span', { class: 'link mono', onclick: () => this.runDir() && Host.openPath(this.runDir()) }, PathUtil.join('hdlphy_run', c.top || '…'))));
  },

  // A section of the Design view that folds: [header] when folded, [header, ...body] when open. The open/closed
  // state of each section is kept in the app settings. Clicks on the header's buttons do not fold it.
  foldSection(id, title, body, ...rest) {
    const folded = store.get('designFolded', {});
    const open = !folded[id];
    const header = h('div', { class: 'section-header foldable', title: open ? 'Fold' : 'Unfold',
      onclick: (e) => {
        if (e.target.closest('button')) return;
        store.set('designFolded', Object.assign({}, store.get('designFolded', {}), { [id]: open }));
        this.renderSidebar();
      } }, icon(open ? 'chevron-down' : 'chevron-right'), title, ...rest);
    if (!open) return [header];
    const b = body();
    return [header, ...(Array.isArray(b) ? b : [b])];
  },

  // TIMING: clock uncertainty of setup and hold checks, and an SDC file appended to the generated constraints
  renderTiming(field, num, form) {
    const c = this.project.cfg;
    const sdc = c.extra_sdc ? PathUtil.resolve(this.project.dir, c.extra_sdc) : null;
    const missing = sdc && !Host.fs.exists(sdc);
    const pick = async () => {
      const r = await Host.openDialog({ properties: ['openFile'], defaultPath: sdc ? PathUtil.dirname(sdc) : this.project.dir,
        filters: [{ name: 'SDC', extensions: ['sdc', 'tcl'] }, { name: 'All files', extensions: ['*'] }] });
      if (r.length) this.setCfg('extra_sdc', PathUtil.relative(this.project.dir, r[0]) || r[0]);
    };
    const sdcCtl = h('div', { class: 'hstack sdc-pick' },
      h('span', { class: 'mono small ellipsis grow' + (missing ? ' bad' : sdc ? '' : ' dim'), title: sdc || '' }, sdc ? c.extra_sdc : 'None'),
      h('button', { class: 'icon-btn', title: 'Choose an SDC file…', onclick: pick }, icon('folder-opened')),
      sdc ? h('button', { class: 'icon-btn', title: 'Remove the SDC file', onclick: () => this.setCfg('extra_sdc', null) }, icon('close')) : null);
    return form(
      field('Setup uncert.', num('clock_uncertainty_setup_ns', 0.05, 0, 10, 'ns', 0.25), null, 'Clock uncertainty of setup checks (jitter, margin)'),
      field('Hold uncert.', num('clock_uncertainty_hold_ns', 0.05, 0, 10, 'ns', 0.25), null, 'Clock uncertainty of hold checks (same-edge: skew is already in the propagated clock tree)'),
      field('Extra SDC', sdcCtl, missing ? 'File not found' : null,
        'SDC appended to the generated constraints, e.g. set_input_delay / set_output_delay for the real pin timing (default: 20 % of the period). Takes effect from Floorplan.'));
  },

  // TECHNOLOGY: PDK, standard-cell library and timing corner, as the flow lists them; the dont-use cells
  renderTechnology(field) {
    const pdks = this.pdkList();
    const t = this.selectedTech();
    const form = h('div', { class: 'form compact' });
    if (!pdks.length) {
      form.append(h('div', { class: 'set-hint' }, this.tools && this.tools.error ? 'Could not ask the flow for the PDKs: ' + this.tools.error : 'Looking for PDKs…'));
      return form;
    }
    const cur = this.pdkInfo(t.pdk);
    // a PDK whose files are missing is listed but cannot be chosen (unless the design already uses it)
    const pdkSel = h('select', { class: 'vs-select full', disabled: this.running, onchange: (e) => this.setPdk(e.target.value) },
      cur ? null : h('option', { value: t.pdk, selected: true, disabled: true }, `${t.pdk} (not supported by this flow)`),
      pdks.map((p) => {
        const bad = this.pdkProblem(p);
        return h('option', { value: p.name, selected: p.name === t.pdk, disabled: !!bad && p.name !== t.pdk, title: p.title }, (p.short || p.title) + (bad ? ' — not available' : ''));
      }));
    const hints = pdks.filter((p) => this.pdkProblem(p)).map((p) => h('div', { class: 'set-hint pdk-missing' }, icon('warning', 'warn-icon'), h('span', null, `${p.short}: ${this.pdkProblem(p)}`)));
    const dir = cur && (cur.pdk_dir || (this.tools.pdk && !this.checkStale() ? this.tools.pdk.pdk_dir : null));
    form.append(field('PDK', pdkSel, null, cur ? cur.title + (dir ? ` in ${Paths.tilde(dir)}` : '') : null), ...hints);
    if (!cur) return form;
    // standard-cell library: a choice when the PDK has several, otherwise shown
    const libs = cur.libraries;
    const lib = libs.find((l) => l.name === t.scl);
    form.append(field('Library', libs.length > 1
      ? h('select', { class: 'vs-select full', disabled: this.running, onchange: (e) => { const l = libs.find((x) => x.name === e.target.value); this.project.cfg.corner = l ? l.default_corner : null; delete this.project.cfg.dont_use; this.setCfg('scl', e.target.value); } },
        libs.map((l) => h('option', { value: l.name, selected: l.name === t.scl }, l.name)))
      : h('div', { class: 'mono small ellipsis' }, t.scl || '—'), null, lib ? lib.title : null));
    // timing corners with a liberty file: the library's default first
    const corners = lib ? [...lib.corners].sort((a, b) => (b.name === lib.default_corner) - (a.name === lib.default_corner)) : [];
    const known = corners.some((x) => x.name === t.corner);
    const set = lib && (lib.signoff_sets || []).find((s) => s.includes(t.corner));
    form.append(field('Corner', h('select', { class: 'vs-select full', disabled: this.running, onchange: (e) => this.setCfg('corner', e.target.value) },
      known || !t.corner ? null : h('option', { value: t.corner, selected: true }, `${t.corner} (no liberty file)`),
      corners.map((x) => h('option', { value: x.name, selected: x.name === t.corner, title: x.label }, x.name + (x.name === lib.default_corner ? ' — default' : '')))),
    null, `Timing corner of synthesis and placement: ${t.corner || '—'}` + (set ? `. Timing repair (clock tree, after global routing) and sign-off timing: ${set.join(', ')}` : '')));
    if (lib && lib.dont_use) form.append(...this.renderDontUse(field, lib));
    const notice = this.mismatchNotice('side-notice');
    if (notice) form.append(notice);
    return form;
  },

  // Dont-use cells: empty = the PDK's list; for a library with a set/reset flip-flop that the PDK lists
  // (IHP: sg13g2_sdfbbp_1), a check box that takes it off the list
  renderDontUse(field, lib) {
    const c = this.project.cfg;
    const custom = Array.isArray(c.dont_use);
    const list = custom ? c.dont_use : lib.dont_use;
    const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
    const apply = (cells) => this.setCfg('dont_use', same(cells, lib.dont_use) ? null : cells);
    const rows = [field('Dont-use', h('input', { class: 'vs-input' + (custom ? ' mono' : ''), type: 'text', value: custom ? c.dont_use.join(' ') : '', spellcheck: 'false',
      placeholder: `PDK list (${lib.dont_use.length} cells)`,
      onchange: (e) => { const v = e.target.value.trim(); apply(v ? v.split(/[\s,]+/) : lib.dont_use); } }), null,
    `Cells synthesis and placement must not use; empty: the PDK's list (${lib.dont_use.join(' ')}). Takes effect from Synthesis.`)];
    const sr = lib.set_reset_cell;
    if (sr && lib.dont_use.includes(sr)) {
      const allowed = !list.includes(sr);
      rows.push(field('Set/reset FF', h('label', { class: 'hstack check-row' },
        h('input', { type: 'checkbox', checked: allowed, onchange: (e) => apply(e.target.checked ? list.filter((x) => x !== sr) : [...list, sr]) }),
        h('span', { class: 'small ellipsis' }, `Use ${this.cellShort(sr)}`)), null,
      `Registers with an asynchronous set become one ${sr} instead of a reset flip-flop and inverters. The PDK lists the cell as dont-use (IHP: obsolete, not recommended).`));
    }
    return rows;
  },

  // "Run DRC + LVS": needs the GDS and results of the selected technology
  signoffButton() {
    const mm = this.techMismatch();
    const ready = this.signoffReady();
    const p = this.pdkInfo(this.shownPdk());
    const tools = p ? `DRC (${p.drc_engines.map((x) => TOOL_NAMES[x] || x).join(', ')}) and LVS (${(p.lvs_tools || []).map((x) => TOOL_NAMES[x] || x).join(', ')})` : 'DRC and LVS';
    return h('button', { class: 'vs-button secondary full', disabled: this.running || !ready || !!mm,
      title: mm ? 'Off: the results are from another technology; run the full flow first' : ready ? `Full ${tools} of the GDS` : 'Needs the GDS: run the full flow first',
      onclick: () => this.runSignoff() }, icon('checklist'), 'Run DRC + LVS');
  },

  renderFlow() {
    const sb = this.sidebarEl;
    sb.append(h('div', { class: 'sb-title' }, 'FLOW', h('div', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: 'Run all stages', onclick: () => this.run('synth', LAST_STAGE) }, icon('run-all'))));
    const scroll = h('div', { class: 'scroll' });
    sb.append(scroll);
    if (!this.project) { scroll.append(h('div', { class: 'dim-pad' }, 'Open a design first.')); return; }
    const mm = this.techMismatch();
    // the rows describe the results shown: their PDK's tools (the selected PDK's when there are none)
    const tech = this.resultTech() || this.selectedTech();
    const pdk = tech.pdk;
    scroll.append(h('div', { class: 'flow-pdk small', title: this.resultTech() ? 'Technology of the results in the run folder' : 'Technology the design is set to' },
      icon('chip'), h('span', null, this.pdkShort(pdk)), h('span', { class: 'dim ellipsis' }, [tech.scl, tech.corner].filter(Boolean).join(' · '))));
    if (mm) scroll.append(this.mismatchNotice('side-notice'));
    STAGES.forEach((s, i) => {
      const st = this.stageState[s.id] || { status: 'idle' };
      const tx = this.stageText(s, pdk);
      const ic = st.status === 'done' && st.warn ? 'warning warn-icon' : { running: 'loading spin', done: 'pass-filled', failed: 'error', queued: 'circle-large-outline', idle: 'circle-large-outline' }[st.status] || 'circle-large-outline';
      const prevDone = i === 0 || (this.stageState[STAGES[i - 1].id] || {}).status === 'done';
      const blocked = i > 0 && !!mm;     // a partial run needs results of the selected technology
      const why = blocked ? ' (off: the results are from another technology)' : '';
      const row = h('div', { class: 'stage-row ' + st.status },
        h('span', { class: `codicon codicon-${ic} stage-icon` }),
        h('div', { class: 'stage-text' },
          h('div', { class: 'stage-name' }, s.title, tx.tool ? h('span', { class: 'dim small' }, ' · ' + tx.tool) : null),
          h('div', { class: 'dim small' }, st.status === 'running' ? 'Running…' : st.status === 'failed' ? (st.note === 'stopped' ? 'Stopped' : 'Failed') : st.status === 'done' ? this.stageSummary(s.id, st) : tx.desc)),
        h('button', { class: 'icon-btn hover-only', title: `Run ${s.title} only${why}`, disabled: this.running || !prevDone || blocked, onclick: () => this.run(s.id, s.id) }, icon('play')),
        h('button', { class: 'icon-btn hover-only', title: `Run from ${s.title} to the end${why}`, disabled: this.running || !prevDone || blocked, onclick: () => this.run(s.id, LAST_STAGE) }, icon('run-all')),
        h('button', { class: 'icon-btn hover-only', title: 'Show the log', onclick: () => this.showLog(s.id) }, icon('output')));
      scroll.append(row);
    });
    scroll.append(h('div', { class: 'pad-x', style: 'padding-top:12px' },
      this.running ? h('button', { class: 'vs-button full', style: 'background:var(--error)', onclick: () => this.stop() }, icon('debug-stop'), 'Stop')
        : [h('button', { class: 'vs-button full', onclick: () => this.run('synth', LAST_STAGE) }, icon('play'), 'Run Full Flow'),
          h('div', { style: 'height:6px' }),
          this.signoffButton()]));
    scroll.append(h('div', { class: 'sidebar-foot' }, 'Each stage reads the previous stage\'s result, so a stage can be re-run after changing its settings. Logs: ',
      h('span', { class: 'link mono', onclick: () => this.runDir() && Host.openPath(PathUtil.join(this.runDir(), 'logs')) }, 'logs/')));
  },

  stageSummary(id, st) {
    const m = this.metrics;
    const t = st.seconds != null ? Fmt.secs(st.seconds) : 'earlier run';
    if (id === 'synth' && m.synth) return `${m.synth.cells} cells · ${Fmt.num(m.synth.cell_area_um2, 1)} µm² · ${t}`;
    if (id === 'floorplan' && m.floorplan) return `${Fmt.num(m.floorplan.die_width_um, 1)} × ${Fmt.num(m.floorplan.die_height_um, 1)} µm · ${t}`;
    if (id === 'place' && m.place) return `WNS ${Fmt.num(m.place.place_wns, 3)} ns · ${t}`;
    if (id === 'cts' && m.cts) return (m.synth && m.synth.has_clock === false ? 'no clock · ' : '') + `WNS ${Fmt.num(m.cts.cts_wns, 3)} ns · ${t}`;
    if (id === 'route' && m.route) {
      // worst setup / hold slack over the sign-off corners, when the run made the multi-corner report
      const so = m.route.signoff;
      const v = (x) => h('span', { class: Number(x) < 0 ? 'bad' : '' }, Fmt.num(x, 3));
      const sl = so && (so.setup_wns != null || so.hold_whs != null)
        ? h('span', { title: `Sign-off over ${(so.corners || []).map((x) => x.corner).join(', ')}` }, 'setup ', v(so.setup_wns), ' / hold ', v(so.hold_whs), ' ns · ') : null;
      return h('span', null, sl, `${Fmt.num(m.route.drc_violations, 0)} router DRC · ${Fmt.num(m.route.wirelength_um, 0)} µm wire · ${t}`);
    }
    if (id === 'gds' && m.gds) return `${Fmt.num(m.gds.gds_bytes / 1024, 0)} KiB · ${t}`;
    if (id === 'drc' && m.drc) {
      const n = Number(m.drc.drc_klayout) + Number(m.drc.drc_magic);
      return h('span', { class: n ? 'bad' : '' }, n ? `${Fmt.num(m.drc.drc_klayout, 0)} KLayout · ${Fmt.num(m.drc.drc_magic, 0)} Magic violations · ${t}` : `Clean (KLayout, Magic) · ${t}`);
    }
    if (id === 'lvs' && m.lvs) {
      const ok = Number(m.lvs.lvs_match) === 1;
      return h('span', { class: ok ? '' : 'bad' }, ok ? `Match · ${Fmt.num(m.lvs.lvs_layout_devices, 0)} devices, ${Fmt.num(m.lvs.lvs_layout_nets, 0)} nets · ${t}`
        : `Mismatch · ${(m.lvs.lvs_split_pins || []).length ? m.lvs.lvs_split_pins.join(', ') + ' on unconnected metal' : m.lvs.lvs_bad_nets + ' bad nets'} · ${t}`);
    }
    return t;
  },

  renderReports() {
    const sb = this.sidebarEl;
    sb.append(h('div', { class: 'sb-title' }, 'REPORTS'));
    const scroll = h('div', { class: 'scroll' });
    sb.append(scroll);
    const m = this.metrics;
    if (!this.project || !STAGES.some((s) => m[s.id])) { scroll.append(h('div', { class: 'dim-pad' }, 'Run the flow to see area, timing, power and routing results.')); return; }
    const row = (k, v, cls) => h('div', { class: 'kv-row' }, h('span', { class: 'dim' }, k), h('span', { class: 'mono ' + (cls || '') }, v));
    // the technology of these results, and a notice when the design is now set to another one
    const tech = this.resultTech() || this.selectedTech();
    const tp = this.pdkInfo(tech.pdk);
    scroll.append(h('div', { class: 'flow-pdk small' }, icon('chip'), h('span', null, this.pdkShort(tech.pdk)), h('span', { class: 'dim ellipsis' }, [tech.scl, tech.corner].filter(Boolean).join(' · '))));
    const notice = this.mismatchNotice('side-notice');
    if (notice) scroll.append(notice);
    const slackCls = (v) => (v == null || v === '' ? '' : Number(v) < 0 ? 'bad' : 'good');
    const s = m.synth || {}, f = m.floorplan || {}, r = m.route || {}, c = m.cts || {};
    const final = m.route ? r : c.cts_wns != null ? c : m.place || {};
    const prefix = m.route ? 'route' : c.cts_wns != null ? 'cts' : 'place';
    scroll.append(this.section('SYNTHESIS'),
      row('Cells', Fmt.num(s.cells, 0)), row('Flip-flops', Fmt.num(s.flops, 0)), row('Cell area', `${Fmt.num(s.cell_area_um2, 2)} µm²`));
    if (s.cells_by_type) {
      const top = Object.entries(s.cells_by_type).sort((a, b) => b[1] - a[1]).slice(0, 12);
      scroll.append(h('div', { class: 'cell-bars' }, top.map(([k, v]) => h('div', { class: 'cell-bar', title: k },
        h('span', { class: 'mono small ellipsis' }, this.cellShort(k)), h('span', { class: 'bar', style: `width:${Math.max(4, 100 * v / top[0][1])}%` }), h('span', { class: 'dim small' }, v)))));
    }
    if (m.floorplan) scroll.append(this.section('FLOORPLAN'), row('Die', `${Fmt.num(f.die_width_um, 2)} × ${Fmt.num(f.die_height_um, 2)} µm`));
    if (final[prefix + '_wns'] != null || m.route) {
      // with several timing-repair corners the stage slacks are the worst over them (estimated parasitics)
      const rc = (prefix === 'place' ? null : final.repair_corners) || [];
      const at = rc.length > 1 ? `${rc.length} corners` : rc[0] || tech.corner || 'flow corner';
      scroll.append(this.section(m.route ? 'AFTER ROUTING' : 'TIMING'),
        row('Design area', `${Fmt.num(final[prefix + '_design_area'], 1)} µm²`),
        row('Instances', Fmt.num(final[prefix + '_instances'], 0)),
        row(m.route && r.signoff ? `Setup slack, ${at}` : 'Worst setup slack', `${Fmt.num(final[prefix + '_wns'], 3)} ns`, slackCls(final[prefix + '_wns'])),
        row(m.route && r.signoff ? `Hold slack, ${at}` : 'Worst hold slack', `${Fmt.num(final[prefix + '_whs'], 3)} ns`, slackCls(final[prefix + '_whs'])),
        row('Total negative slack', `${Fmt.num(final[prefix + '_tns'], 3)} ns`, slackCls(final[prefix + '_tns'])));
      if (m.route) scroll.append(row('Wire length', `${Fmt.num(r.wirelength_um, 0)} µm`), row('Router DRC', Fmt.num(r.drc_violations, 0), Number(r.drc_violations) > 0 ? 'bad' : 'good'), row('Power (est.)', Fmt.power(r.power_total_w)));
      if (m.route && r.pdn_vpwr_connected != null) {
        const pgOk = Number(r.pdn_vpwr_connected) === 1 && Number(r.pdn_vgnd_connected) === 1 && Number(r.pg_unconnected_pins) === 0;
        scroll.append(row('Power grid', pgOk ? 'VPWR, VGND connected' : `${Fmt.num(r.pg_unconnected_pins, 0)} open cell pins${Number(r.pdn_vpwr_connected) === 1 && Number(r.pdn_vgnd_connected) === 1 ? '' : ', grid not connected'}`, pgOk ? 'good' : 'bad'));
      }
    }
    // sign-off timing after routing: the worst setup and hold slack over the corners, then each corner
    const so = r.signoff;
    if (m.route && so && Array.isArray(so.corners) && so.corners.length) {
      const ns = (v) => (v == null ? '—' : `${Fmt.num(v, 3)}`);
      const corner = (n) => (n ? ` (${n.split('_')[0]})` : '');     // slow_1p08V_125C -> (slow); full name in the table
      scroll.append(h('div', { title: `Parasitics: ${so.parasitics}. Clock uncertainty: setup ${so.uncertainty_setup_ns} ns, hold ${so.uncertainty_hold_ns} ns. Paths: reports/timing_signoff.rpt` },
        this.section('SIGN-OFF TIMING', h('span', { class: 'sub' }, `${so.corners.length} corners`)),
        so.timing_met != null ? row('Timing', so.timing_met ? 'met at every corner' : `not met: ${so.violations.length} violation${so.violations.length === 1 ? '' : 's'}`, so.timing_met ? 'good' : 'bad') : null,
        row('Worst setup slack', `${ns(so.setup_wns)} ns${corner(so.setup_corner)}`, slackCls(so.setup_wns)),
        row('Worst hold slack', `${ns(so.hold_whs)} ns${corner(so.hold_corner)}`, slackCls(so.hold_whs)),
        h('div', { class: 'corner-table' },
          h('span', { class: 'hd' }, 'Corner'), h('span', { class: 'hd num' }, 'Setup'), h('span', { class: 'hd num' }, 'Hold'),
          ...so.corners.flatMap((x) => [
            h('span', { class: 'mono small ellipsis', title: `${x.corner}: checked for ${x.role}` }, x.corner),
            h('span', { class: 'mono num ' + slackCls(x.setup_wns) }, ns(x.setup_wns)),
            h('span', { class: 'mono num ' + slackCls(x.hold_whs) }, ns(x.hold_whs))])),
        h('div', { class: 'set-hint pad-x', style: 'padding:0 14px 4px 20px' }, `ns · ${/OpenRCX/.test(so.parasitics || '') ? 'extracted parasitics' : 'estimated parasitics'} · uncertainty ${so.uncertainty_setup_ns} / ${so.uncertainty_hold_ns} ns`)));
    }
    if (m.drc || m.lvs) {
      scroll.append(this.section('SIGN-OFF'));
      if (m.drc) {
        const d = m.drc;
        // each engine's count, then its most frequent rules
        const rules = (byRule) => Object.entries(byRule || {}).sort((a, b) => b[1] - a[1]).slice(0, 5)
          .map(([k, v]) => h('div', { class: 'kv-row', style: 'padding-left:28px' }, h('span', { class: 'dim small ellipsis', title: k }, k), h('span', { class: 'mono small bad' }, v)));
        // one row per engine that ran (both PDKs: KLayout and Magic), then the rules checked when recorded
        if (d.drc_klayout != null) scroll.append(row('DRC, KLayout', Fmt.num(d.drc_klayout, 0), Number(d.drc_klayout) ? 'bad' : 'good'), ...rules(d.drc_klayout_rules));
        if (d.drc_klayout_rules_checked != null) scroll.append(row('KLayout rules checked', Fmt.num(d.drc_klayout_rules_checked, 0)));
        if (d.drc_magic != null) scroll.append(row('DRC, Magic', Fmt.num(d.drc_magic, 0), Number(d.drc_magic) ? 'bad' : 'good'), ...rules(d.drc_magic_rules));
      }
      if (m.lvs) {
        const l = m.lvs, ok = Number(l.lvs_match) === 1;
        const lvsTool = tp ? (tp.lvs_tools || []).map((x) => TOOL_NAMES[x] || x).join(' + ') : '';
        scroll.append(row(lvsTool ? `LVS, ${lvsTool}` : 'LVS', ok ? 'Match' : 'Mismatch', ok ? 'good' : 'bad'),
          row('Devices (layout / netlist)', `${Fmt.num(l.lvs_layout_devices, 0)} / ${Fmt.num(l.lvs_source_devices, 0)}`, l.lvs_layout_devices === l.lvs_source_devices ? '' : 'bad'),
          // IHP: an unconnected cell pin (e.g. a flip-flop's Q_N) is a net of its own in the netlist, and in the
          // layout only for some cells
          row('Nets (layout / netlist)', `${Fmt.num(l.lvs_layout_nets, 0)} / ${Fmt.num(l.lvs_source_nets, 0)}` + (l.lvs_source_unconnected_pins ? ` (${l.lvs_source_unconnected_pins} open pins)` : ''),
            l.lvs_layout_nets <= l.lvs_source_nets && l.lvs_layout_nets >= l.lvs_source_nets - (l.lvs_source_unconnected_pins || 0) ? '' : 'bad'));
        // IHP (KLayout LVS) also counts the transistors of the flattened circuits
        if (l.lvs_layout_transistors != null) scroll.append(row('Transistors (layout / netlist)', `${Fmt.num(l.lvs_layout_transistors, 0)} / ${Fmt.num(l.lvs_source_transistors, 0)}`, l.lvs_layout_transistors === l.lvs_source_transistors ? '' : 'bad'));
        if (!ok) scroll.append(row('Bad nets / devices / pins', `${l.lvs_bad_nets} / ${l.lvs_bad_devices} / ${l.lvs_pin_mismatches}`, 'bad'));
        if ((l.lvs_split_pins || []).length) scroll.append(row('Pins on unconnected metal', l.lvs_split_pins.join(', '), 'bad'));
      }
    }
    const rep = this.runDir() && PathUtil.join(this.runDir(), 'reports');
    if (rep) {
      scroll.append(this.section('REPORT FILES'));
      for (const e of Host.fs.list(rep).filter((x) => !x.isDir).sort((a, b) => a.name.localeCompare(b.name))) {
        scroll.append(h('div', { class: 'trow', style: 'padding-left:20px', onclick: () => this.showReport(PathUtil.join(rep, e.name)) }, icon('file', 'ficon'), h('span', { class: 'nm' }, e.name)));
      }
    }
  },

  // ---------------------------------------------------------------- bottom panel (output, report viewer)

  renderPanel() {
    const p = this.panelEl;
    p.innerHTML = '';
    const tab = (id, label) => h('button', { class: 'panel-tab' + (this.panelTab === id ? ' active' : ''), onclick: () => { this.panelTab = id; this.renderPanel(); } }, label);
    p.append(h('div', { class: 'panel-header' }, tab('output', 'OUTPUT'), tab('report', this.reportPath ? 'REPORT · ' + PathUtil.basename(this.reportPath) : 'REPORT'), h('div', { class: 'grow' }),
      this.panelTab === 'output' ? h('button', { class: 'icon-btn', title: 'Clear', onclick: () => { this.output = []; this.renderPanel(); } }, icon('clear-all')) : null,
      h('button', { class: 'icon-btn', title: 'Close panel', onclick: () => this.togglePanel() }, icon('close'))));
    this.outBody = h('div', { class: 'panel-body output selectable' });
    p.append(this.outBody);
    if (this.panelTab === 'output') {
      if (!this.output.length) this.outBody.append(h('div', { class: 'dim' }, 'Tool output appears here when the flow runs.'));
      this.appendOutput(this.output.slice(-4000), true);
    } else {
      const text = this.reportPath ? (Host.fs.readText(this.reportPath) || '(empty)') : 'Pick a report in the Reports view.';
      this.outBody.append(h('pre', { class: 'report-text' }, text));
    }
  },

  appendOutput(items, initial = false) {
    if (this.panelTab !== 'output' || !this.outBody) return;
    const atEnd = initial || this.outBody.scrollTop + this.outBody.clientHeight >= this.outBody.scrollHeight - 30;
    const frag = document.createDocumentFragment();
    for (const it of items) frag.append(h('div', { class: 'out-line ' + it.kind }, it.text));
    this.outBody.append(frag);
    while (this.outBody.childElementCount > 6000) this.outBody.firstElementChild.remove();
    if (atEnd) this.outBody.scrollTop = this.outBody.scrollHeight;
  },

  showLog(stage) {
    const i = STAGES.findIndex((s) => s.id === stage) + 1;
    const p = this.runDir() && PathUtil.join(this.runDir(), 'logs', `${i}_${stage}.log`);
    if (!p || !Host.fs.exists(p)) { showToast('No log for this stage yet'); return; }
    this.showReport(p);
  },
  showReport(p) {
    this.reportPath = p;
    this.panelTab = 'report';
    if (!this.panelOpen) this.togglePanel();
    this.renderPanel();
  },

  // ---------------------------------------------------------------- status bar

  renderStatus() {
    if (!this.statusEl) return;
    const s = this.statusEl;
    s.innerHTML = '';
    const t = this.tools && this.tools.tools;
    const tool = (name, label) => h('span', { class: 'sb-item', title: t && t[name] ? t[name] : `${label} not found` },
      icon(t && t[name] ? 'check' : 'warning'), label);
    // the selected PDK; a second item when the results shown belong to another technology
    const sel = this.selectedTech();
    const sp = this.project ? this.pdkInfo(sel.pdk) : null;
    if (sp) s.append(h('span', { class: 'sb-item sb-accent', title: `${sp.title} · ${sel.scl || ''} · ${this.cornerLabel(sel)}` }, icon('chip'), sp.short));
    else if (!this.project && this.pdkList().length) s.append(h('span', { class: 'sb-item sb-accent', title: 'Supported PDKs' }, icon('chip'), this.pdkList().map((p) => p.short).join(' · ')));
    const mm = this.techMismatch();
    if (mm) s.append(h('span', { class: 'sb-item', title: this.mismatchText(mm) + ' ' + this.mismatchAdvice() }, icon('warning', 'warn-icon'), `Results: ${this.techText(mm.result, mm.diff)}`));
    if (this.running) {
      const cur = STAGES.find((x) => (this.stageState[x.id] || {}).status === 'running');
      s.append(h('span', { class: 'sb-item' }, h('span', { class: 'codicon codicon-loading spin' }), cur ? cur.title + '…' : 'Starting…'));
    } else if (this.exporting) s.append(h('span', { class: 'sb-item' }, h('span', { class: 'codicon codicon-loading spin' }), 'Exporting layout…'));
    s.append(h('span', { class: 'sb-spacer' }));
    if (t) s.append(tool('yosys', 'yosys'), tool('openroad', 'OpenROAD'), tool('klayout', 'KLayout'), tool('magic', 'Magic'), tool('netgen', 'netgen'));
  },

  // ---------------------------------------------------------------- menus, settings, keys

  stageMenu(e) {
    if (!this.project) return;
    const ok = this.partialAllowed();
    Menus.popup([{ type: 'header', label: ok ? 'Run one stage' : 'Run one stage (results of another technology: from Synthesis only)' },
      ...STAGES.map((s, i) => ({ label: s.title, enabled: !this.running && (i === 0 || (ok && (this.stageState[STAGES[i - 1].id] || {}).status === 'done')), action: () => this.run(s.id, s.id) })),
      { type: 'separator' }, { label: 'Synthesis Only', enabled: !this.running, action: () => this.run('synth', 'synth') }, { label: 'Up to Routing (no GDS)', enabled: !this.running, action: () => this.run('synth', 'route') },
      { label: 'Up to GDS (no DRC, LVS)', enabled: !this.running, action: () => this.run('synth', 'gds') },
      { label: 'DRC + LVS', accelerator: 'F6', enabled: !this.running && ok && this.signoffReady(), action: () => this.runSignoff() }], e);
  },

  appMenu(e) {
    const recent = store.get('recentProjects', []).filter((p) => Host.fs.exists(p));
    Menus.popup([
      { label: 'Open Folder…', accelerator: 'Ctrl+O', action: () => this.openFolderDialog() },
      { label: 'Open Files…', action: () => this.openFilesDialog() },
      { label: 'Open Recent', submenu: recent.length ? recent.map((p) => ({ label: Paths.tilde(p), action: () => this.openPaths([p]) })) : [{ label: 'None', enabled: false }] },
      { label: 'Open Example', action: () => this.openExample() },
      { type: 'separator' },
      { label: 'Run Full Flow', accelerator: 'F5', enabled: !this.running && !!this.project, action: () => this.run('synth', LAST_STAGE) },
      { label: 'Run DRC + LVS', accelerator: 'F6', enabled: !this.running && this.partialAllowed() && this.signoffReady(), action: () => this.runSignoff() },
      { label: 'Stop', enabled: this.running, action: () => this.stop() },
      { type: 'separator' },
      { label: 'Schematic', accelerator: 'Ctrl+1', action: () => this.showTab('schematic') },
      { label: 'Layout', accelerator: 'Ctrl+2', action: () => this.showTab('layout') },
      { label: 'Open Results Folder', enabled: !!(this.runDir() && Host.fs.exists(this.runDir())), action: () => Host.openPath(this.runDir()) },
      { label: 'Open GDS in KLayout', enabled: this.layout.available(), action: () => this.layout.openKLayout() },
      { type: 'separator' },
      { label: 'Theme', submenu: Object.values(THEMES).map((t) => ({ label: t.name, checked: Prefs.get('themeID') === t.id, action: () => { Prefs.set('themeID', t.id); this.applyTheme(); } })) },
      { label: 'Settings…', accelerator: 'Ctrl+,', action: () => this.openSettings() },
      { label: 'Toggle Developer Tools', action: () => Host.toggleDevTools() },
      { type: 'separator' },
      { label: 'Quit', accelerator: 'Ctrl+Q', action: () => this.requestClose() },
    ], e);
  },

  openExample() {
    const dir = Host.launch.examples;
    if (!Host.fs.exists(dir)) { showToast('Examples not found'); return; }
    // work on a copy so results never land inside the app
    const dest = PathUtil.join(Host.launch.documents || Host.launch.home, 'HDLPhy Examples');
    Host.fs.mkdir(dest);
    for (const e of Host.fs.list(dir)) {
      if (e.isDir) continue;
      const target = PathUtil.join(dest, e.name);
      if (!Host.fs.exists(target)) Host.fs.writeText(target, Host.fs.readText(PathUtil.join(dir, e.name)) || '');
    }
    if (!Host.fs.exists(PathUtil.join(dest, 'hdlphy.json'))) {
      Host.fs.writeText(PathUtil.join(dest, 'hdlphy.json'), JSON.stringify({ sources: ['counter.v'], top: 'counter', clock_port: 'clk', clock_period_ns: 10 }, null, 1));
    }
    this.openPaths([dest]);
  },

  openSettings() {
    const theme = h('select', { class: 'vs-select', onchange: (e) => { Prefs.set('themeID', e.target.value); this.applyTheme(); } },
      Object.values(THEMES).map((t) => h('option', { value: t.id, selected: Prefs.get('themeID') === t.id }, t.name)));
    const threads = h('input', { class: 'vs-input', type: 'number', min: 1, max: 64, value: Prefs.get('threads'), onchange: (e) => Prefs.set('threads', Math.max(1, parseInt(e.target.value, 10) || 1)) });
    const maxCells = h('input', { class: 'vs-input', type: 'number', min: 100, max: 100000, step: 100, value: Prefs.get('schematicMaxCells'), onchange: (e) => Prefs.set('schematicMaxCells', Math.max(100, parseInt(e.target.value, 10) || 2500)) });
    const restore = h('input', { type: 'checkbox', checked: Prefs.get('restoreProject'), onchange: (e) => Prefs.set('restoreProject', e.target.checked) });
    const t = this.tools || {};
    const tl = (k, label) => h('div', { class: 'tool-row' }, icon(t.tools && t.tools[k] ? 'pass-filled' : 'error', t.tools && t.tools[k] ? 'ok' : ''), h('b', null, label),
      h('span', { class: 'dim mono small ellipsis' }, t.tools && t.tools[k] ? Paths.tilde(t.tools[k]) + (t.versions && t.versions[k] ? '  ·  ' + t.versions[k] : '') : 'not found'));
    modal('Settings', h('div', { class: 'settings' },
      h('div', { class: 'set-row' }, h('div', { class: 'set-label' }, 'Color theme'), h('div', { class: 'set-control' }, theme)),
      h('div', { class: 'set-row' }, h('div', { class: 'set-label' }, 'Tool threads'), h('div', { class: 'set-control' }, threads, h('div', { class: 'set-hint' }, 'OpenROAD threads (placement, routing).'))),
      h('div', { class: 'set-row' }, h('div', { class: 'set-label' }, 'Schematic size limit'), h('div', { class: 'set-control' }, maxCells, h('div', { class: 'set-hint' }, 'Larger netlists ask before drawing.'))),
      h('div', { class: 'set-row' }, h('div', { class: 'set-label' }, 'Start-up'), h('label', { class: 'vs-check' }, restore, 'Reopen the last design')),
      h('div', { class: 'set-section' }, 'Tools'),
      h('div', { class: 'set-tools' }, ...Object.entries(TOOL_NAMES).map(([k, label]) => tl(k, label))),
      h('div', { class: 'set-section' }, 'PDKs'),
      h('div', { class: 'set-tools' }, ...this.pdkList().map((p) => {
        const bad = this.pdkProblem(p);
        const sel = this.project && p.name === this.selectedTech().pdk;
        return h('div', { class: 'tool-row' }, icon(bad ? 'error' : 'pass-filled', bad ? '' : 'ok'), h('b', null, p.short + (sel ? ' (selected)' : '')),
          h('span', { class: 'dim mono small ellipsis', title: p.pdk_dir }, bad || `${Paths.tilde(p.pdk_dir)}  ·  ${p.default_scl}`));
      }), this.pdkList().length ? null : h('div', { class: 'dim' }, t.error ? 'Could not run the flow check: ' + t.error : 'Detecting…')),
      h('div', { class: 'set-hint' }, 'Tools are looked up in ~/eda/tools/<tool>/bin, the OSS CAD Suite and PATH; $HDLPHY_YOSYS, $HDLPHY_OPENROAD, $HDLPHY_KLAYOUT, $HDLPHY_MAGIC and $HDLPHY_NETGEN override them, $PDK_ROOT the PDK location (~/eda/pdks).')),
    [{ label: 'Detect Again', action: () => { this.checkTools(); } }, { label: 'Close', primary: true }]);
  },

  onKey(e) {
    const mod = IS_MAC ? e.metaKey : e.ctrlKey;
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (mod && e.key === 'o') { e.preventDefault(); this.openFolderDialog(); } else if (mod && e.key === '1') { e.preventDefault(); this.showTab('schematic'); } else if (mod && e.key === '2') { e.preventDefault(); this.showTab('layout'); } else if (mod && e.key === ',') { e.preventDefault(); this.openSettings(); } else if (mod && e.key === 'q') { e.preventDefault(); this.requestClose(); } else if (e.key === 'F5') { e.preventDefault(); if (!this.running) this.run('synth', LAST_STAGE); } else if (e.key === 'F6') { e.preventDefault(); this.runSignoff(); }
  },

  requestClose() {
    if (this.running) {
      const r = Host.messageBox({ type: 'question', buttons: ['Stop and Quit', 'Cancel'], defaultId: 1, message: 'A run is in progress.', detail: 'Quitting stops it.' });
      if (r !== 0) return;
      this.stop();
    }
    Host.quitConfirmed();
  },
};

window.addEventListener('DOMContentLoaded', () => App.start());
void MOD; void REVEAL_LABEL;
