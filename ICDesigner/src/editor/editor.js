'use strict';
/* global Host, h, icon, clear, applyTheme, currentTheme, drawColors, titleBar, tbButton, Menus, formDialog, toast, splitter, store,
   keyName, isTyping, installCloseHandler, tilde, logMsg, Workspace, Tech, Draw, Geom, Netlist, THEMES,
   SchematicEditor, LayoutEditor, ConfigEditor, VerilogAEditor */
// Editor window: tabs of cellviews (schematic, symbol, layout, config, veriloga), with a navigator or layer panel on the
// left, an inspector on the right, and panels (problems, output, DRC, LVS, EM) at the bottom.

const Shell = {
  ws: null,
  tabs: [],          // { key, doc: { lib, cell, view, type }, ed, parent }
  active: null,
  clipboard: null,
  panel: { open: store.get('ed.panelOpen', false), h: store.get('ed.panelH', 200), tab: 'problems' },
  panels: new Map(), // id -> { title, el, badge }
  insp: { w: store.get('ed.inspW', 290), open: store.get('ed.inspOpen', true) },
  side: { w: store.get('ed.sideW', 240), open: store.get('ed.sideOpen', true) },
  statusVals: {},

  init() {
    applyTheme();
    this.root = document.getElementById('app');
    const a = Host.launch.args || {};
    const dir = a.workspace || Host.launch.workspace;
    if (dir && Workspace.exists(dir)) this.ws = new Workspace(dir);
    this.panels.set('problems', { title: 'PROBLEMS', el: h('div', { class: 'dim-pad' }, 'Check and Save (x) lists the problems of a schematic here.'), badge: 0 });
    this.outputEl = h('div', { class: 'panel-lines' });
    this.panels.set('output', { title: 'OUTPUT', el: this.outputEl, badge: 0 });
    this.render();
    if (a.open) this.open(a.open.lib, a.open.cell, a.open.view);
    Host.on('open-args', (x) => {
      if (x.workspace && (!this.ws || this.ws.dir !== x.workspace) && Workspace.exists(x.workspace)) { this.ws = new Workspace(x.workspace); }
      if (x.open) this.open(x.open.lib, x.open.cell, x.open.view);
    });
    Host.on('db-changed', (m) => this.onDbChanged(m));
    Host.on('settings-changed', () => { applyTheme(); this.render(); });
    Host.on('workspace-changed', (d) => { if (!this.ws && Workspace.exists(d)) { this.ws = new Workspace(d); this.render(); } });
    Host.on('annotate', (m) => {
      const t = this.tabs.find((x) => x.doc.lib === m.lib && x.doc.cell === m.cell && x.doc.type === 'schematic');
      if (t) { t.ed.setAnnotation(m.values); if (this.active !== t) this.activate(t); toast('DC operating point annotated', 'ok'); }
    });
    Host.on('select-net', (m) => {
      const t = this.tabs.find((x) => x.doc.lib === m.lib && x.doc.cell === m.cell && x.doc.type === 'schematic');
      if (t) { t.ed.highlightNet = m.net; t.ed.requestDraw(); this.activate(t); }
    });
    installCloseHandler(() => this.tabs.some((t) => t.ed.dirty), () => this.saveAll());
    document.addEventListener('keydown', (e) => this.onKey(e));
  },

  // ------------------------------------------------------------ layout
  render() {
    clear(this.root);
    this.bar = titleBar({
      appIcon: 'circuit-board',
      menus: [
        { label: 'File', items: () => this.fileMenu() },
        { label: 'Edit', items: () => this.edMenu('Edit') },
        { label: 'View', items: () => this.viewMenu() },
        { label: 'Create', items: () => this.edMenu('Create') },
        { label: 'Check', items: () => this.edMenu('Check') },
        { label: 'Tools', items: () => this.toolsMenu() },
      ],
      title: 'ICDesigner',
      right: [
        tbButton('library', 'Library Manager', () => Host.openWindow('libmgr', {})),
        tbButton('pulse', 'Analysis (ANA)', () => this.active && this.openANA(this.active.doc)),
        tbButton('graph-line', 'Waveform Viewer', () => Host.openWindow('wave', {})),
        tbButton('layout-sidebar-right', 'Toggle Inspector', () => { this.insp.open = !this.insp.open; store.set('ed.inspOpen', this.insp.open); this.layoutBody(); }),
        tbButton('layout-panel', 'Toggle Panel (Ctrl+J)', () => this.togglePanel()),
      ],
    });
    this.root.append(this.bar);
    this.toolbarEl = h('div', { class: 'ed-toolbar' });
    this.mainEl = h('div', { class: 'ed-main' });
    this.statusEl = h('div', { class: 'statusbar' });
    this.root.append(this.mainEl, this.statusEl);
    this.layoutBody();
  },

  layoutBody() {
    clear(this.mainEl);
    const t = this.active;
    // left
    if (t && this.side.open) {
      const sp = t.ed.sidePanel ? t.ed.sidePanel() : null;
      if (sp) {
        sp.style.width = this.side.w + 'px';
        this.mainEl.append(sp, splitter('v', () => this.side.w, (v) => { this.side.w = Math.max(160, Math.min(520, v)); sp.style.width = this.side.w + 'px'; store.set('ed.sideW', this.side.w); }));
      }
    }
    // center
    const center = h('div', { class: 'ed-center' });
    this.tabbarEl = h('div', { class: 'tabbar' });
    this.stageEl = h('div', { class: 'ed-stage' });
    center.append(this.tabbarEl, this.toolbarEl, this.stageEl);
    this.panelWrap = h('div', { class: 'panel' + (this.panel.open ? '' : ' hidden'), style: `height:${this.panel.h}px;border-top:1px solid var(--border)` });
    this.panelSplit = splitter('h', () => this.panel.h, (v) => { this.panel.h = Math.max(80, Math.min(700, v)); this.panelWrap.style.height = this.panel.h + 'px'; store.set('ed.panelH', this.panel.h); }, true);
    if (!this.panel.open) this.panelSplit.classList.add('hidden');
    center.append(this.panelSplit, this.panelWrap);
    this.mainEl.append(center);
    // right
    if (this.insp.open) {
      this.inspEl = h('div', { class: 'ed-insp', style: `width:${this.insp.w}px` });
      this.mainEl.append(splitter('v', () => this.insp.w, (v) => { this.insp.w = Math.max(200, Math.min(560, v)); this.inspEl.style.width = this.insp.w + 'px'; store.set('ed.inspW', this.insp.w); }, true), this.inspEl);
    } else this.inspEl = null;
    this.updateTabs();
    this.updateToolbar();
    this.renderPanel();
    this.refreshInspector();
    this.renderStatus();
    if (t) {
      t.ed.mount(this.stageEl);
      setTimeout(() => t.ed.focus(), 0);
    } else this.stageEl.append(this.emptyState());
  },

  emptyState() {
    return h('div', { class: 'ed-empty' }, icon('circuit-board', '', null), h('div', null, this.ws ? 'Open a cellview from the Library Manager (double-click a view).' : 'No workspace: open one in the Library Manager.'),
      h('button', { class: 'vs-button secondary', onclick: () => Host.openWindow('libmgr', {}) }, icon('library'), 'Library Manager'));
  },

  updateTabs() {
    if (!this.tabbarEl) return;
    clear(this.tabbarEl);
    const strip = h('div', { class: 'tab-strip' });
    for (const t of this.tabs) {
      const ic = { schematic: 'circuit-board', symbol: 'symbol-class', layout: 'layers', config: 'settings-gear', veriloga: 'code', verilog: 'file-binary' }[t.doc.type] || 'file';
      const el = h('div', {
        class: 'tab' + (t === this.active ? ' active' : '') + (t.ed.dirty ? ' dirty' : ''), title: `${t.doc.lib} / ${t.doc.cell} / ${t.doc.view}`,
        onmousedown: (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(t); } else if (e.button === 0) this.activate(t); },
      }, icon(ic, 'ficon'), h('span', { class: 'tab-name' }, `${t.doc.cell}`), h('span', { class: 'tab-count' }, t.doc.view),
        h('div', { class: 'tab-close', onmousedown: (e) => { e.stopPropagation(); }, onclick: (e) => { e.stopPropagation(); this.closeTab(t); } }, icon('close'), h('div', { class: 'dot' })));
      strip.append(el);
    }
    this.tabbarEl.append(strip);
    const t = this.active;
    Host.setTitle(t ? `${t.doc.lib} ${t.doc.cell} ${t.doc.view}${t.ed.dirty ? ' •' : ''} — ICDesigner` : 'ICDesigner');
    if (this.bar) this.bar.setTitle(t ? `${t.doc.lib} / ${t.doc.cell} / ${t.doc.view}${t.ed.readOnly ? '  (read only)' : ''}` : (this.ws ? tilde(this.ws.dir) : 'ICDesigner'));
  },

  updateToolbar() {
    if (!this.toolbarEl) return;
    clear(this.toolbarEl);
    const t = this.active;
    this.toolbarEl.classList.toggle('hidden', !t);
    if (t) this.toolbarEl.append(...t.ed.toolbar());
  },

  refreshInspector() {
    if (this.inspEl) {
      clear(this.inspEl);
      const t = this.active;
      this.inspEl.append(h('div', { class: 'sb-title' }, 'PROPERTIES'));
      if (t) this.inspEl.append(h('div', { class: 'scroll' }, t.ed.inspector()));
    }
    if (this.active && this.active.ed.refreshSide) this.active.ed.refreshSide();
    this.renderStatus();
  },

  setStatus(k, v) { this.statusVals[k] = v; this.renderStatus(); },
  renderStatus() {
    if (!this.statusEl) return;
    clear(this.statusEl);
    const t = this.active;
    const st = t ? t.ed.status() : {};
    const tech = t ? (Tech.get(t.ed.tech) || {}).short : '';
    this.statusEl.append(...[
      h('div', { class: 'sb-item' }, icon('symbol-ruler'), this.statusVals.xy || ''),
      st.mode ? h('div', { class: 'sb-item' }, icon('tools'), st.mode) : null,
      st.sel ? h('div', { class: 'sb-item' }, st.sel) : null,
      st.extra ? h('div', { class: 'sb-item' }, st.extra) : null,
      h('div', { class: 'sb-item' }, this.statusVals.msg || ''),
      h('div', { class: 'sb-item right' }, tech ? icon('chip') : null, tech || ''),
      h('div', { class: 'sb-item' }, this.ws ? tilde(this.ws.dir) : '')].filter(Boolean));
  },

  // ------------------------------------------------------------ panels
  togglePanel(force = null) {
    this.panel.open = force == null ? !this.panel.open : force;
    store.set('ed.panelOpen', this.panel.open);
    this.panelWrap.classList.toggle('hidden', !this.panel.open);
    this.panelSplit.classList.toggle('hidden', !this.panel.open);
    if (this.active) this.active.ed.requestDraw();
  },
  setPanel(id, title, el, badge = 0) { this.panels.set(id, { title, el, badge }); if (this.panel.tab === id || !this.panels.has(this.panel.tab)) this.renderPanel(); else this.renderPanel(); },
  showPanel(id) { this.panel.tab = id; this.togglePanel(true); this.renderPanel(); },
  renderPanel() {
    if (!this.panelWrap) return;
    clear(this.panelWrap);
    const head = h('div', { class: 'panel-header' });
    for (const [id, p] of this.panels) {
      head.append(h('div', { class: 'panel-tab' + (this.panel.tab === id ? ' active' : ''), onclick: () => { this.panel.tab = id; this.renderPanel(); } },
        p.title, p.badge ? h('span', { class: 'count-pill' + (p.err ? ' err' : '') }, String(p.badge)) : null));
    }
    head.append(...[h('div', { class: 'grow' }),
      this.panel.tab === 'output' ? h('button', { class: 'icon-btn', title: 'Clear', onclick: () => clear(this.outputEl) }, icon('clear-all')) : null,
      h('button', { class: 'icon-btn', title: 'Close panel', onclick: () => this.togglePanel(false) }, icon('close'))].filter(Boolean));
    const p = this.panels.get(this.panel.tab) || this.panels.get('problems');
    this.panelWrap.append(head, h('div', { class: 'panel-body' }, p.el));
  },
  log(text, kind = '') {
    const line = h('div', { class: kind ? 'console-line ' + kind : '' }, text);
    this.outputEl.append(line);
    if (this.outputEl.childElementCount > 5000) this.outputEl.firstChild.remove();
    const body = this.outputEl.parentElement;
    if (body) body.scrollTop = body.scrollHeight;
  },

  showProblems(ed, diags) {
    const list = h('div');
    if (!diags.length) list.append(h('div', { class: 'prob-row' }, icon('pass', 'ok'), 'No problems'));
    for (const d of diags) {
      list.append(h('div', {
        class: 'prob-row', onclick: () => {
          if (ed.gotoDiag) ed.gotoDiag(d);
          else if (d.ref) { ed.selectOnly([d.ref]); const o = ed.objById(d.ref); if (o) ed.zoomTo(ed.bboxOf(o[0], o[1])); }
          else if (d.at) ed.zoomTo([d.at[0] - 20, d.at[1] - 20, d.at[0] + 20, d.at[1] + 20]);
        },
      }, icon(d.kind === 'error' ? 'error' : d.kind === 'warning' ? 'warning' : 'info', d.kind), h('span', null, d.msg), h('span', { class: 'src' }, `${ed.doc.cell} ${ed.doc.view}`)));
    }
    const ne = diags.filter((d) => d.kind === 'error').length;
    this.panels.set('problems', { title: 'PROBLEMS', el: list, badge: diags.length, err: ne > 0 });
    this.panel.tab = 'problems';
    if (diags.length) this.togglePanel(true);
    this.renderPanel();
  },

  // ------------------------------------------------------------ tabs
  open(lib, cell, view, { parent = null } = {}) {
    if (!this.ws) { toast('No workspace', 'warn'); return null; }
    let t = this.tabs.find((x) => x.doc.lib === lib && x.doc.cell === cell && x.doc.view === view);
    if (t) { if (parent) t.parent = parent; this.activate(t); return t; }
    const type = this.ws.viewType(lib, cell, view);
    if (!type) { toast(`${lib} ${cell} ${view} not found`, 'error'); return null; }
    const doc = { lib, cell, view, type };
    let ed;
    try {
      if (type === 'schematic' || type === 'symbol') ed = new SchematicEditor(this, doc);
      else if (type === 'layout') ed = new LayoutEditor(this, doc);
      else if (type === 'config') ed = new ConfigEditor(this, doc);
      else if (type === 'veriloga' || type === 'verilog') ed = new VerilogAEditor(this, doc);
      else { toast(`${type} views open in the Analysis window`); return null; }
    } catch (e) { console.error(e); toast(`cannot open ${cell} ${view}: ${e.message}`, 'error'); return null; }
    t = { key: `${lib}/${cell}/${view}`, doc, ed, parent };
    this.tabs.push(t);
    this.activate(t);
    return t;
  },
  activate(t) {
    if (this.active && this.active !== t) this.active.ed.unmount();
    this.active = t;
    this.layoutBody();
  },
  async closeTab(t) {
    if (t.ed.dirty) {
      const r = Host.messageBox({ type: 'warning', message: `Save changes to ${t.doc.cell} ${t.doc.view}?`, buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2 });
      if (r === 2) return;
      if (r === 0 && !(await t.ed.save())) return;
    }
    if (t.ed.beforeClose && !t.ed.beforeClose()) return;
    t.ed.unmount();
    if (t.ed.dispose) t.ed.dispose();
    const i = this.tabs.indexOf(t);
    this.tabs.splice(i, 1);
    if (this.active === t) { this.active = null; const n = this.tabs[Math.max(0, i - 1)]; if (n) this.activate(n); else this.layoutBody(); }
    else this.updateTabs();
  },
  returnUp() {
    const t = this.active;
    if (!t || !t.parent) { toast('Top of the hierarchy'); return; }
    const p = t.parent;
    this.open(p.lib, p.cell, p.view);
  },
  async saveAll() {
    for (const t of this.tabs) if (t.ed.dirty && !(await t.ed.save())) return false;
    return true;
  },
  onDbChanged(m) {
    if (!this.ws) return;
    this.ws.cache.clear();
    for (const t of this.tabs) if (t.ed.refreshSymbols) t.ed.refreshSymbols();
    void m;
  },
  symbolsChanged() { for (const t of this.tabs) if (t.ed.refreshSymbols) t.ed.refreshSymbols(); },

  // ------------------------------------------------------------ cell picker (Add Instance)
  // opts: { tech, title, forSchematic, forLayout }
  pickCell(opts) {
    return new Promise((resolve) => {
      const ws = this.ws;
      const libs = ws.libs().filter((l) => {
        if (opts.forSchematic) {
          if (l.kind === 'analog') return true;
          if (l.ref) return !opts.tech || l.tech === opts.tech;
          return !opts.tech || !l.tech || l.tech === opts.tech;
        }
        if (l.kind === 'analog') return false;
        if (l.ref) return !opts.tech || l.tech === opts.tech;
        return !opts.tech || !l.tech || l.tech === opts.tech;
      });
      let lib = store.get('pick.lib.' + (opts.forLayout ? 'l' : 's'), null);
      if (!libs.some((l) => l.name === lib)) lib = (libs.find((l) => l.kind === 'devices') || libs[0] || {}).name;
      let cell = null;
      const params = {};
      const nameIn = h('input', { class: 'vs-input', placeholder: 'automatic' });
      const cellFilter = h('input', { class: 'vs-input', placeholder: 'Filter cells', style: 'height:24px;font-size:12px;margin-bottom:4px' });
      const libList = h('div', { class: 'pick-list' }), cellList = h('div', { class: 'pick-list' }), paramBox = h('div', { class: 'prop-grid', style: 'margin-top:6px' });
      const preview = h('canvas', { class: 'lm-preview', style: 'height:130px;margin:6px 0 0' });
      const cellsOf = (ln) => {
        const all = ws.cells(ln);
        if (opts.forLayout) {
          const l = ws.lib(ln);
          if (l.ref && l.kind === 'devices') return all.filter((c) => (Tech.device(ln, c) || {}).layout);
          if (!l.ref) return all.filter((c) => ws.views(ln, c).some((v) => v.type === 'layout'));
          return all;
        }
        const l = ws.lib(ln);
        if (l.ref) return all.filter((c) => { const d = Tech.device(ln, c); return !d || d.sym; });
        return all.filter((c) => ws.hasView(ln, c, 'symbol'));
      };
      const renderLibs = () => {
        clear(libList);
        for (const l of libs) libList.append(h('div', { class: 'pick-row' + (l.name === lib ? ' sel' : ''), onclick: () => { lib = l.name; cell = null; renderLibs(); renderCells(); renderParams(); } },
          icon(l.ref ? 'chip' : 'library'), l.name, h('span', { class: 'tag' }, l.tech ? Tech.get(l.tech).short : '')));
      };
      const renderCells = () => {
        clear(cellList);
        const f = cellFilter.value.toLowerCase();
        for (const c of cellsOf(lib).filter((x) => !f || x.toLowerCase().includes(f))) {
          const d = Tech.device(lib, c);
          cellList.append(h('div', { class: 'pick-row' + (c === cell ? ' sel' : ''), onclick: () => { cell = c; renderCells(); renderParams(); }, ondblclick: () => { cell = c; done(); } },
            h('span', null, c), h('span', { class: 'tag' }, d ? (d.label || '') : '')));
        }
      };
      const renderParams = () => {
        clear(paramBox);
        for (const k of Object.keys(params)) delete params[k];
        const d = cell ? Tech.device(lib, cell) : null;
        if (d) for (const p of d.params || []) {
          params[p.n] = p.def;
          const inp = h('input', { class: 'vs-input mono', value: p.def });
          inp.addEventListener('input', () => { params[p.n] = inp.value; });
          paramBox.append(h('div', { class: 'k' }, p.label || p.n), inp);
        }
        // preview
        setTimeout(() => {
          const { ctx, w, h: hh } = Draw.prepCanvas(preview);
          const col = drawColors();
          ctx.fillStyle = col.bg; ctx.fillRect(0, 0, w, hh);
          const sym = cell ? ws.symbol(lib, cell) : null;
          if (sym) Draw.symbol(ctx, Draw.fit(sym.bbox, w, hh, 16), sym, Geom.T0, { color: col.symbol, pinColor: col.pin, inst: { name: '', lib, cell, params } });
          else if (cell) { ctx.fillStyle = col.dim; ctx.font = '12px ' + Draw.FONT; ctx.textAlign = 'center'; ctx.fillText(opts.forLayout ? `${cell} (layout)` : 'no symbol', w / 2, hh / 2); }
        }, 0);
      };
      cellFilter.addEventListener('input', renderCells);
      let result = null;
      const done = () => {
        if (!cell) { toast('Pick a cell'); return false; }
        store.set('pick.lib.' + (opts.forLayout ? 'l' : 's'), lib);
        result = { lib, cell, params: Object.keys(params).length ? { ...params } : null, name: nameIn.value.trim() || null };
        close();
        return true;
      };
      const body = h('div', null,
        h('div', { class: 'pick-cols' }, h('div', null, h('div', { class: 'pick-head' }, 'Library'), libList), h('div', null, h('div', { class: 'pick-head' }, 'Cell'), cellFilter, cellList)),
        preview, h('div', { class: 'prop-grid', style: 'margin-top:6px' }, h('div', { class: 'k' }, 'Instance name'), nameIn), paramBox);
      const close = (() => {
        const overlay = h('div', { class: 'modal-overlay' });
        const box = h('div', { class: 'modal', style: 'width:640px' }, h('div', { class: 'modal-title' }, opts.title || 'Add Instance'), h('div', { class: 'modal-body' }, body),
          h('div', { class: 'modal-buttons' }, h('button', { class: 'vs-button secondary', onclick: () => c() }, 'Cancel'), h('button', { class: 'vs-button', onclick: () => done() }, opts.forLayout ? 'Place' : 'Place')));
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); c(); } else if (e.key === 'Enter') { e.preventDefault(); done(); } e.stopPropagation(); };
        const c = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve(result); };
        overlay.append(box);
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) c(); });
        document.addEventListener('keydown', onKey, true);
        document.body.append(overlay);
        setTimeout(() => cellFilter.focus(), 0);
        return c;
      })();
      renderLibs(); renderCells(); renderParams();
    });
  },

  // ------------------------------------------------------------ netlist, ANA
  showNetlist(doc) {
    const nl = Netlist.build(this.ws, doc, { mode: 'sim', top: 'tb' });
    const techId = this.ws.techOf(doc.lib);
    const t = Tech.get(techId);
    // with the PDK's nominal models and the Analysis window's variables, when it has saved some
    const st = this.ws.read(doc.lib, doc.cell, 'anastate');
    const vars = Object.fromEntries(((st && st.vars) || []).filter((v) => v.name).map((v) => [v.name, v.value]));
    const text = Netlist.simDeck(this.ws, doc, { tech: techId, models: t ? t.models() : [], vars, temp: 27,
      control: ['* analyses are added by the Analysis window'] }, nl);
    const el = h('div', { class: 'panel-lines' }, [...nl.errors.map((e) => 'ERROR ' + e), ...nl.warnings.map((w) => 'warning ' + w)].join('\n') + (nl.errors.length + nl.warnings.length ? '\n\n' : '') + text);
    this.setPanel('netlist', 'NETLIST', el, nl.errors.length);
    this.showPanel('netlist');
  },
  openANA(doc) {
    if (!doc) return;
    let view = doc.view;
    if (doc.type !== 'schematic' && doc.type !== 'config') {
      const v = this.ws.views(doc.lib, doc.cell).find((x) => x.type === 'schematic');
      if (!v) { toast('No schematic for this cell', 'warn'); return; }
      view = v.name;
    }
    Host.openWindow('ana', { key: `${doc.lib}/${doc.cell}`, lib: doc.lib, cell: doc.cell, view, workspace: this.ws.dir });
  },

  // ------------------------------------------------------------ menus and keys
  edMenu(name) {
    const t = this.active;
    if (!t) return [{ label: '(no cellview open)', enabled: false }];
    const m = t.ed.menus()[name];
    return m && m.length ? m : [{ label: '(nothing here)', enabled: false }];
  },
  fileMenu() {
    const t = this.active;
    return [
      { label: 'Library Manager', action: () => Host.openWindow('libmgr', {}) },
      { type: 'separator' },
      { label: 'Save', accelerator: 'Ctrl+S', enabled: !!t, action: () => t && t.ed.save().then((ok) => ok && toast('Saved', 'ok')) },
      { label: 'Save All', accelerator: 'Ctrl+Shift+S', action: () => this.saveAll().then((ok) => ok && toast('Saved', 'ok')) },
      { label: 'Reload from Disk', enabled: !!t, action: () => this.reload(t) },
      { type: 'separator' },
      ...(t && t.ed.fileMenu ? t.ed.fileMenu() : []),
      { label: 'Close Tab', accelerator: 'Ctrl+W', enabled: !!t, action: () => t && this.closeTab(t) },
      { label: 'Close Window', action: () => window.close() },
    ];
  },
  viewMenu() {
    const items = this.edMenu('View').filter(Boolean);
    return [
      ...(this.active ? items : []),
      { type: 'separator' },
      { label: 'Navigator / Layers Panel', checked: this.side.open, action: () => { this.side.open = !this.side.open; store.set('ed.sideOpen', this.side.open); this.layoutBody(); } },
      { label: 'Inspector', checked: this.insp.open, action: () => { this.insp.open = !this.insp.open; store.set('ed.inspOpen', this.insp.open); this.layoutBody(); } },
      { label: 'Panel', accelerator: 'Ctrl+J', checked: this.panel.open, action: () => this.togglePanel() },
      { label: 'Theme', submenu: Object.values(THEMES).map((x) => ({ label: x.name, checked: currentTheme().id === x.id, action: () => Host.setSettings({ themeID: x.id }) })) },
      { label: 'Toggle Developer Tools', action: () => Host.toggleDevTools() },
    ];
  },
  toolsMenu() {
    const t = this.active;
    return [
      { label: 'Analysis (ANA)', enabled: !!t, action: () => this.openANA(t.doc) },
      { label: 'Waveform Viewer', action: () => Host.openWindow('wave', {}) },
      ...(t && t.ed.toolsMenu ? [{ type: 'separator' }, ...t.ed.toolsMenu()] : []),
    ];
  },
  reload(t) {
    if (!t) return;
    if (t.ed.dirty && Host.messageBox({ type: 'warning', message: 'Discard changes and reload?', buttons: ['Reload', 'Cancel'], defaultId: 1, cancelId: 1 }) !== 0) return;
    if (t.ed.beforeClose && !t.ed.beforeClose()) return;
    this.ws.cache.clear();
    const doc = t.doc;
    t.ed.unmount();
    if (t.ed.dispose) t.ed.dispose();
    const i = this.tabs.indexOf(t);
    const Cls = t.ed.constructor;
    t.ed = new Cls(this, doc);
    this.tabs[i] = t;
    this.activate(t);
  },
  onKey(e) {
    if (isTyping(e) || document.querySelector('.modal-overlay')) return;
    const k = keyName(e);
    const t = this.active;
    if (k === 'Ctrl+W') { e.preventDefault(); if (t) this.closeTab(t); return; }
    if (k === 'Ctrl+J') { e.preventDefault(); this.togglePanel(); return; }
    if (k === 'Ctrl+Shift+S') { e.preventDefault(); this.saveAll().then((ok) => ok && toast('Saved', 'ok')); return; }
    if (k === 'Ctrl+Tab' && this.tabs.length > 1) { e.preventDefault(); const i = this.tabs.indexOf(t); this.activate(this.tabs[(i + 1) % this.tabs.length]); return; }
    if (/^Ctrl\+[1-9]$/.test(k)) { const i = +k.slice(-1) - 1; if (this.tabs[i]) { e.preventDefault(); this.activate(this.tabs[i]); } return; }
    if (t && t.ed.onKey(e)) { this.renderStatus(); }
  },
};

window.Shell = Shell;
Shell.init();
