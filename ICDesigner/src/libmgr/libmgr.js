'use strict';
/* global Host, h, icon, clear, applyTheme, currentTheme, drawColors, titleBar, tbButton, Menus, formDialog, promptText, confirmBox,
   toast, splitter, tilde, store, Workspace, Tech, Draw, Geom, THEMES, Importers, keyName, isTyping */
// Library Manager: libraries, cells and views of a workspace, and the console (messages of all windows).

const VIEW_ICONS = { schematic: 'circuit-board', symbol: 'symbol-class', layout: 'layers', config: 'settings-gear', veriloga: 'code', verilog: 'file-binary', ana: 'pulse' };
const LIB_KIND_ICONS = { analog: 'symbol-event', devices: 'chip', stdcells: 'symbol-structure' };
// the name of a new project folder below a PDK folder
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const LM = {
  ws: null,
  sel: { lib: null, cell: null, view: null },
  filter: { lib: '', cell: '', view: '' },
  log: [],
  consoleH: store.get('lm.consoleH', 150),
  detailsOpen: store.get('lm.details', true),
  // the Design folder of the welcome page: Host.launch.designDir (main.js designDir); a scripted run may set another
  designDir: Host.launch.designDir || null,

  init() {
    applyTheme();
    this.root = document.getElementById('app');
    const dir = Host.launch.workspace;
    const exists = dir && Workspace.exists(dir);
    if (exists) this.openWorkspace(dir, false);
    this.render();
    // started in a PDK tree (a .pdk file in the folder or a parent) in a folder that is not a workspace: offer to create
    // one there, or, in a PDK folder itself, a project folder below it; after the first paint so that the question has
    // a window
    if (!exists && dir && (Host.launch.offerWorkspace || Host.launch.offerProject)) setTimeout(() => this.openWorkspace(dir, false), 300);
    Host.on('log', (m) => this.addLog(m.text, m.kind, m.from));
    Host.on('db-changed', () => this.refresh());
    Host.on('open-workspace', (d) => this.openWorkspace(d));
    Host.on('open-args', () => Host.focus());
    Host.on('settings-changed', () => { applyTheme(); this.render(); });
    Host.on('workspace-changed', (d) => { if (!this.ws || this.ws.dir !== d) this.openWorkspace(d, false); });
    Host.on('close-requested', () => Host.closeConfirmed());
    document.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => this.drawPreview());
    this.addLog(`ICDesigner ${Host.launch.version}. PDK_ROOT ${tilde(Host.launch.pdkRoot)}`, 'info', 'libmgr');
    const t = Host.launch.tools;
    const missing = Object.entries(t).filter(([k, v]) => !v && !['xschem', 'openvaf', 'iverilog', 'xyce', 'buildxyceplugin', 'admsXml'].includes(k)).map(([k]) => k);
    if (missing.length) this.addLog(`Not found: ${missing.join(', ')} (see Tools > Settings)`, 'warn', 'libmgr');
  },

  openWorkspace(dir, note = true) {
    if (!Workspace.exists(dir)) {
      // a PDK folder holds the PDK setup files and the projects, never a workspace: offer a project below it instead
      if (Workspace.isPdkFolder(dir)) { this.offerProject(dir); return; }
      if (!confirmBox(`${dir} is not an ICDesigner workspace.`, 'Create a workspace there (icd.json)?', ['Create', 'Cancel'])) return;
      Workspace.create(dir);
    }
    // one app instance per workspace (a lock file in the workspace; see main.js)
    const lk = Host.lockWorkspace(dir);
    if (lk && !lk.ok) { this.addLog(lk.error, 'error', 'libmgr'); toast(lk.error, 'error'); this.render(); return; }
    if (lk && lk.warning) this.addLog(lk.warning, 'warn', 'libmgr');
    this.ws = new Workspace(dir);
    this.sel = { lib: null, cell: null, view: null };
    if (note) Host.noteWorkspace(dir); else Host.noteWorkspace(dir);
    const n = this.ws.data.libraries.length;
    this.addLog(`Workspace ${tilde(dir)}: ${n} ${n === 1 ? 'library' : 'libraries'}, PDK ${this.ws.techs().map((id) => Tech.get(id).short).join(' + ')}`, 'ok', 'libmgr');
    this.render();
  },

  addLog(text, kind = 'info', from = '') {
    this.log.push({ text, kind, from, time: new Date() });
    if (this.log.length > 3000) this.log.splice(0, 500);
    if (this.consoleBody) {
      this.consoleBody.append(this.logLine(this.log[this.log.length - 1]));
      this.consoleBody.scrollTop = this.consoleBody.scrollHeight;
    }
  },
  logLine(e) {
    const t = e.time.toTimeString().slice(0, 8);
    return h('div', { class: 'console-line ' + (e.kind || '') }, h('span', { class: 't' }, t + (e.from ? ' ' + e.from : '')), e.text);
  },

  refresh() { if (this.ws) { this.ws.cache.clear(); this.renderCols(); this.renderDetails(); } },
  // a library of a workspace that takes new cells and views (not a reference, built-in or read-only library)
  writable(l) { return !!(l && !l.ref && !l.readOnly); },

  // ------------------------------------------------------------ layout
  render() {
    clear(this.root);
    const title = this.ws ? `Library Manager — ${tilde(this.ws.dir)}` : 'Library Manager';
    Host.setTitle(title);
    this.bar = titleBar({
      menus: [
        { label: 'File', items: () => this.fileMenu() },
        { label: 'Edit', items: () => this.editMenu() },
        { label: 'View', items: () => this.viewMenu() },
        { label: 'Tools', items: () => this.toolsMenu() },
        { label: 'Help', items: () => this.helpMenu() },
      ],
      title,
      right: [
        tbButton('add', 'New Cell View… (Ctrl+N)', () => this.newCellView()),
        tbButton('library', 'New Library…', () => this.newLibrary()),
        tbButton('pulse', 'Analysis (ANA)', () => this.openANA()),
        tbButton('graph-line', 'Waveform Viewer', () => Host.openWindow('wave', {})),
        tbButton('refresh', 'Refresh (F5)', () => this.refresh()),
      ],
    });
    this.root.append(this.bar);
    if (!this.ws) { this.root.append(this.welcome()); this.renderConsole(); this.root.append(this.statusBar()); return; }
    const main = h('div', { class: 'lm-main' });
    this.colsEl = h('div', { class: 'lm-cols' });
    this.detailsEl = h('div', { class: 'lm-details' + (this.detailsOpen ? '' : ' hidden') });
    main.append(this.colsEl, this.detailsEl);
    this.root.append(main);
    this.renderConsole();
    this.root.append(this.statusBar());
    this.renderCols();
    this.renderDetails();
  },

  statusBar() {
    const own = this.ws ? this.ws.libs({ refs: false }) : [];
    const techs = this.ws ? this.ws.techs(own) : [];
    const marker = this.ws ? this.ws.folderTech() : null;
    const why = marker ? `PDK of the workspace folder (.pdk file): ${Tech.get(marker).name}` + (techs.length > 1 ? '; other PDKs: used by its libraries' : '')
      : own.some((l) => Tech.get(l.tech)) ? 'PDKs of the workspace libraries (no .pdk file in the workspace folder or above)' : 'No .pdk file and no libraries: all PDKs';
    this.sbEl = h('div', { class: 'statusbar' },
      h('div', { class: 'sb-item' }, icon('folder-library'), this.ws ? `${own.length} ${own.length === 1 ? 'library' : 'libraries'}` : 'no workspace'),
      this.ws ? h('div', { class: 'sb-item lm-pdks', title: why }, icon('chip'), techs.map((id) => Tech.get(id).short).join(' + ')) : null,
      h('div', { class: 'sb-item' }, icon('database'), 'PDK_ROOT ' + tilde(Host.launch.pdkRoot)),
      h('div', { class: 'sb-item right' }, 'ICDesigner ' + Host.launch.version));
    return this.sbEl;
  },

  renderConsole() {
    const wrap = h('div', { class: 'console', style: `height:${this.consoleH}px` });
    const sp = splitter('h', () => this.consoleH, (v) => { this.consoleH = Math.max(60, Math.min(600, v)); wrap.style.height = this.consoleH + 'px'; store.set('lm.consoleH', this.consoleH); }, true);
    this.consoleBody = h('div', { class: 'console-body' }, this.log.map((e) => this.logLine(e)));
    wrap.append(h('div', { class: 'panel-header' }, h('div', { class: 'panel-tab active' }, 'CONSOLE'), h('div', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: 'Clear', onclick: () => { this.log = []; clear(this.consoleBody); } }, icon('clear-all'))), this.consoleBody);
    this.root.append(sp, wrap);
    setTimeout(() => { this.consoleBody.scrollTop = this.consoleBody.scrollHeight; }, 0);
  },

  welcome() {
    const recent = (Host.settings().recentWorkspaces || []).filter((d) => Workspace.exists(d));
    const pdkDirs = this.repoPdkDirs();
    return h('div', { class: 'welcome-pane' }, h('div', { class: 'welcome-card' },
      h('h1', null, 'ICDesigner'),
      h('div', { class: 'sub' }, 'Schematic, layout, DRC/LVS and ngspice analysis for SKY130 and IHP SG13G2'),
      h('div', { class: 'lm-actions' },
        h('button', { class: 'vs-button', onclick: () => this.chooseWorkspace(true) }, icon('new-folder'), 'New Workspace…'),
        h('button', { class: 'vs-button secondary', onclick: () => this.chooseWorkspace(false) }, icon('folder-opened'), 'Open Workspace…')),
      pdkDirs.map((p) => this.pdkFolderEntry(p)),
      recent.length ? h('div', null, h('div', { class: 'insp-section' }, 'RECENT'),
        recent.map((d) => h('div', { class: 'link-row' }, icon('folder'), h('span', { class: 'link', onclick: () => this.openWorkspace(d) }, tilde(d))))) : null,
      h('div', { class: 'insp-note' }, 'A workspace is a folder with an icd.json file that lists its libraries. Each library is bound to one PDK. ',
        'A PDK folder (Design/SKY130, Design/IHP130: its .pdk file names the PDK) holds the PDK setup files and the projects; each project is a folder below it with its own workspace, in which ICDesigner lists only that PDK\'s libraries.')));
  },
  // a PDK folder of the Design folder on the welcome page: the project workspaces found below it, and New Project
  pdkFolderEntry(p) {
    const t = Tech.get(p.tech);
    const rel = (d) => (d === p.dir ? '.' : d.slice(p.dir.length + 1));
    const rows = p.workspaces.map((d) => h('div', { class: 'link-row lm-pdk-ws', title: d }, icon('folder'),
      h('span', { class: 'link', onclick: () => this.openWorkspace(d) }, d === p.dir ? `${Host.path.basename(d)} (workspace in the PDK folder, older setup)` : rel(d))));
    return h('div', { class: 'lm-pdk-folder', 'data-pdk': p.tech },
      h('div', { class: 'insp-section', title: `${p.dir} (${t.name})` }, `${t.short} PDK FOLDER  ·  ${tilde(p.dir)}`),
      rows.length ? rows : h('div', { class: 'dim small' }, 'No project workspace below it yet.'),
      h('div', { class: 'lm-actions', style: 'margin:6px 0 0' }, h('button', { class: 'vs-button small secondary', title: `Create a project folder below ${p.dir} with its workspace`, onclick: () => this.newProject(p.dir) },
        icon('new-folder'), `New ${t.short} Project…`)));
  },
  // the PDK folders of the repository's Design folder (main.js designDir: $ICD_DESIGN_DIR, else beside the source
  // tree; none: []): its sub-folders holding a .pdk file, in Tech.list() order, each with the workspaces found below it
  // -> [{ dir, tech, workspaces }]
  repoPdkDirs() {
    const d = this.designDir;
    if (!d) return [];
    return Host.fs.list(d).filter((e) => e.isDir).map((e) => Host.path.join(d, e.name)).sort()
      .map((dir) => ({ dir, tech: (Host.fs.readText(Host.path.join(dir, '.pdk')) || '').trim() })).filter((p) => Tech.get(p.tech))
      .sort((a, b) => Tech.list().indexOf(Tech.get(a.tech)) - Tech.list().indexOf(Tech.get(b.tech)))
      .map((p) => ({ ...p, workspaces: Workspace.findBelow(p.dir) }));
  },
  async chooseWorkspace(create) {
    const r = await Host.openDialog({ title: create ? 'New workspace folder' : 'Open workspace', properties: ['openDirectory', 'createDirectory'] });
    if (!r || !r[0]) return;
    if (create && Workspace.isPdkFolder(r[0]) && !Workspace.exists(r[0])) { this.offerProject(r[0]); return; }
    if (create && !Workspace.exists(r[0])) Workspace.create(r[0]);
    this.openWorkspace(r[0]);
  },
  // a PDK folder without a workspace was opened (or ICDesigner started in it): offer a new project below it
  offerProject(pdkDir) {
    const t = Tech.techOfFolder(pdkDir);
    if (!confirmBox(`${pdkDir} is a PDK folder${t ? ' (' + Tech.get(t).name + ')' : ''}.`,
      'A PDK folder holds the PDK setup files and the projects; each project is a folder below it with its own workspace. Create a new project folder below it?',
      ['New Project…', 'Cancel'])) return;
    this.newProject(pdkDir);
  },
  // a new project below a PDK folder: <pdkDir>/<name>/ with its workspace (icd.json), opened. Resolves the project
  // folder, or null (cancelled or refused).
  async newProject(pdkDir, name = null) {
    const ok = (v) => (!PROJECT_RE.test(v) ? 'letters, digits, _ . - (starting with a letter or digit)' : Workspace.exists(Host.path.join(pdkDir, v)) ? 'this project has a workspace: open it' : null);
    const n = name != null ? name : await promptText('New Project', '', { label: 'Project name', validate: ok, msg: `The project folder ${tilde(pdkDir)}/<name> is created with its workspace (icd.json) and opened. The PDK of the folder (${Tech.techOfFolder(pdkDir) || 'none'}) applies to it.` });
    if (n == null || n === '') return null;
    const why = ok(n);
    if (why) { toast(`${n}: ${why}`, 'error'); return null; }
    const dir = Host.path.join(pdkDir, n);
    if (Host.fs.exists(dir) && !confirmBox(`${dir} exists.`, 'Create the workspace (icd.json) in that folder?', ['Create', 'Cancel'])) return null;
    const e = Host.fs.mkdir(dir);
    if (e) { toast(e, 'error'); return null; }
    Workspace.create(dir);
    this.addLog(`project ${n} created in ${tilde(pdkDir)}`, 'ok', 'libmgr');
    this.openWorkspace(dir);
    return dir;
  },

  // ------------------------------------------------------------ columns
  renderCols() {
    if (!this.colsEl) return;
    clear(this.colsEl);
    const libs = this.ws.libs();
    if (this.sel.lib && !libs.some((l) => l.name === this.sel.lib)) this.sel = { lib: null, cell: null, view: null };
    const cells = this.sel.lib ? this.ws.cells(this.sel.lib) : [];
    if (this.sel.cell && !cells.includes(this.sel.cell)) { this.sel.cell = null; this.sel.view = null; }
    const views = this.sel.lib && this.sel.cell ? this.ws.views(this.sel.lib, this.sel.cell) : [];
    if (this.sel.view && !views.some((v) => v.name === this.sel.view)) this.sel.view = null;

    // groups: the workspace's own libraries; the default ones (analogLib, the built-in vaLib); the PDK libraries
    const groupOf = (l) => (l.builtin || l.kind === 'analog' ? 'default' : l.ref ? 'pdk' : 'own');
    const libRow = (l) => h('div', {
      class: 'lm-row' + (l.ref || l.builtin ? ' ref' : '') + (l.missing ? ' missing' : '') + (this.sel.lib === l.name ? ' sel' : ''),
      onclick: () => this.select(l.name, null, null),
      oncontextmenu: (e) => { this.select(l.name, null, null); Menus.popup(this.libMenu(l), e); },
      title: l.path || (l.tech ? Tech.get(l.tech).name : 'all technologies'),
    }, icon(l.ref ? LIB_KIND_ICONS[l.kind] || 'library' : l.builtin ? 'code' : 'library'), h('span', { class: 'nm' }, l.name), h('span', { class: 'tag' }, l.tech ? Tech.get(l.tech).short : (l.ref || l.builtin ? 'any' : '?')));
    const f = (s, k) => !this.filter[k] || s.toLowerCase().includes(this.filter[k].toLowerCase());
    const shown = (g) => libs.filter((l) => groupOf(l) === g && f(l.name, 'lib')).map(libRow);
    const own = shown('own'), def = shown('default'), pdk = shown('pdk');
    const caption = (text, rows) => (rows.length ? [h('div', { class: 'lm-group' }, text), ...rows] : []);
    const libItems = [...own, own.length && def.length + pdk.length ? h('div', { class: 'lm-sep' }) : null, ...caption('Default', def), ...caption('PDK', pdk)].filter(Boolean);
    const cellItems = cells.filter((c) => f(c, 'cell')).map((c) => h('div', {
      class: 'lm-row' + (this.sel.cell === c ? ' sel' : ''),
      onclick: () => this.select(this.sel.lib, c, null),
      ondblclick: () => { const v = this.ws.views(this.sel.lib, c); const pick = v.find((x) => x.type === 'schematic') || v.find((x) => x.type === 'veriloga') || v.find((x) => x.type === 'verilog') || v.find((x) => x.type === 'layout') || v[0]; if (pick) this.openView(this.sel.lib, c, pick.name); },
      oncontextmenu: (e) => { this.select(this.sel.lib, c, null); Menus.popup(this.cellMenu(this.sel.lib, c), e); },
    }, icon('symbol-misc'), h('span', { class: 'nm' }, c)));
    const viewItems = views.filter((v) => f(v.name, 'view')).map((v) => h('div', {
      class: 'lm-row' + (this.sel.view === v.name ? ' sel' : ''),
      onclick: () => this.select(this.sel.lib, this.sel.cell, v.name),
      ondblclick: () => this.openView(this.sel.lib, this.sel.cell, v.name),
      oncontextmenu: (e) => { this.select(this.sel.lib, this.sel.cell, v.name); Menus.popup(this.viewMenu2(this.sel.lib, this.sel.cell, v), e); },
    }, icon(VIEW_ICONS[v.type] || 'file'), h('span', { class: 'nm' }, v.name), h('span', { class: 'tag' }, v.type)));

    const col = (title, key, items, actions, empty) => {
      const input = h('input', { class: 'vs-input', placeholder: 'Filter', value: this.filter[key], oninput: (e) => { this.filter[key] = e.target.value; this.renderCols(); setTimeout(() => { const el = this.colsEl.querySelector(`input[data-k=${key}]`); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 0); } });
      input.dataset.k = key;
      return h('div', { class: 'lm-col', style: 'flex:1' },
        h('div', { class: 'lm-col-head' }, title, h('div', { class: 'grow' }), actions),
        h('div', { class: 'lm-filter' }, input),
        h('div', { class: 'lm-list' }, items.length ? items : h('div', { class: 'dim-pad' }, empty)));
    };
    const selLib = this.sel.lib ? this.ws.lib(this.sel.lib) : null;
    this.colsEl.append(
      col('LIBRARY', 'lib', libItems, h('button', { class: 'icon-btn', title: 'New Library…', onclick: () => this.newLibrary() }, icon('add')), 'No libraries yet: File > New Library…'),
      col('CELL', 'cell', cellItems, this.writable(selLib) ? h('button', { class: 'icon-btn', title: 'New Cell View…', onclick: () => this.newCellView() }, icon('add')) : null, this.sel.lib ? 'No cells' : 'Select a library'),
      col('VIEW', 'view', viewItems, this.sel.cell && this.writable(selLib) ? h('button', { class: 'icon-btn', title: 'New View…', onclick: () => this.newCellView({ lib: this.sel.lib, cell: this.sel.cell }) }, icon('add')) : null, this.sel.cell ? 'No views' : 'Select a cell'));
    for (const el of this.colsEl.querySelectorAll('.lm-row.sel')) el.scrollIntoView({ block: 'nearest' });
    // the status bar follows attach, detach, new library and technology changes
    if (this.sbEl && this.sbEl.isConnected) this.sbEl.replaceWith(this.statusBar());
  },

  select(lib, cell, view) {
    this.sel = { lib, cell, view };
    this.renderCols();
    this.renderDetails();
  },

  renderDetails() {
    if (!this.detailsEl) return;
    clear(this.detailsEl);
    const { lib, cell, view } = this.sel;
    const body = h('div', { class: 'scroll' });
    this.detailsEl.append(h('div', { class: 'lm-col-head' }, 'DETAILS'), body);
    if (!lib) { body.append(h('div', { class: 'insp-note' }, 'Select a library, a cell and a view. Double-click a view to open it.')); return; }
    const l = this.ws.lib(lib);
    const kv = (rows) => h('div', { class: 'lm-kv' }, rows.filter(Boolean).flatMap(([k, v]) => [h('div', { class: 'k' }, k), h('div', { class: 'v selectable' }, v)]));
    if (!cell) {
      body.append(kv([['Library', lib], ['Technology', l.tech ? Tech.get(l.tech).name : (l.ref || l.builtin ? 'any' : 'not set')], ['Location', l.path ? tilde(l.path) : 'built in'],
        ['Cells', String(this.ws.cells(lib).length)], l.ref ? ['Access', 'read-only reference library'] : l.builtin ? ['Access', 'read-only, built into ICDesigner'] : null]));
      if (this.writable(l)) body.append(h('div', { class: 'lm-actions' }, h('button', { class: 'vs-button small', onclick: () => this.newCellView() }, 'New Cell View…'),
        h('button', { class: 'vs-button small secondary', onclick: () => Host.showInFolder(l.path) }, 'Show in Folder')));
      return;
    }
    // preview of the symbol (or note)
    this.previewCanvas = h('canvas', { class: 'lm-preview' });
    body.append(this.previewCanvas);
    const views = this.ws.views(lib, cell);
    const dev = this.ws.device(lib, cell);
    const rows = [['Cell', cell], ['Library', lib], ['Views', views.map((v) => v.name).join(', ') || '—']];
    if (dev) { rows.push(['Device', dev.label || cell]); if (dev.model) rows.push(['Model', dev.model]); if (dev.note) rows.push(['Note', dev.note]); }
    if (view) {
      const f = this.ws.viewFile(lib, cell, view);
      const st = f && Host.fs.stat(f);
      rows.push(['View', `${view} (${this.ws.viewType(lib, cell, view)})`]);
      if (st) rows.push(['Modified', new Date(st.mtime).toLocaleString()]);
    }
    body.append(kv(rows));
    const acts = h('div', { class: 'lm-actions' });
    const pick = view || (views.find((v) => v.type === 'schematic') || views[0] || {}).name;
    if (pick) acts.append(h('button', { class: 'vs-button small', onclick: () => this.openView(lib, cell, pick) }, icon('go-to-file'), 'Open ' + pick));
    if (views.some((v) => v.type === 'schematic') && !l.ref) acts.append(h('button', { class: 'vs-button small secondary', onclick: () => this.openANA(lib, cell) }, icon('pulse'), 'Analysis'));
    body.append(acts);
    setTimeout(() => this.drawPreview(), 0);
  },

  drawPreview() {
    const cv = this.previewCanvas;
    if (!cv || !cv.isConnected) return;
    const { ctx, w, h: hh } = Draw.prepCanvas(cv);
    const col = drawColors();
    ctx.fillStyle = col.bg; ctx.fillRect(0, 0, w, hh);
    const { lib, cell } = this.sel;
    const sym = lib && cell ? this.ws.symbol(lib, cell) : null;
    if (!sym) {
      ctx.fillStyle = col.dim; ctx.font = '12px ' + Draw.FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('no symbol', w / 2, hh / 2);
      return;
    }
    const v = Draw.fit(sym.bbox, w, hh, 28);
    const dev = this.ws.device(lib, cell);
    const inst = { name: dev ? (dev.prefix || 'I') + '0' : 'I0', lib, cell, params: dev ? Tech.defaultParams(dev) : {} };
    Draw.symbol(ctx, v, sym, Geom.T0, { color: col.symbol, pinColor: col.pin, nameColor: col.instName, paramColor: col.param, textColor: col.symbol, inst });
    // pin names next to the pins of device symbols (box symbols carry them inside)
    if (!sym.shapes.some((s) => s.t === 'text')) {
      ctx.fillStyle = col.dim; ctx.font = '10px ' + Draw.FONT; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      sym.pins.forEach((p) => { const x = Draw.sx(v, p.x), y = Draw.sy(v, p.y); ctx.fillText(p.name, x + 4, y + 3); });
    }
  },

  // ------------------------------------------------------------ actions
  openView(lib, cell, view) {
    if (!lib || !cell || !view) return;
    const type = this.ws.viewType(lib, cell, view);
    if (type === 'ana') { this.openANA(lib, cell, view); return; }
    Host.openWindow('editor', { open: { lib, cell, view }, workspace: this.ws.dir });
    this.addLog(`open ${lib} ${cell} ${view}`, 'info', 'libmgr');
  },
  openANA(lib = this.sel.lib, cell = this.sel.cell, state = null) {
    if (!this.ws) return;
    if (!lib || !cell) { toast('Select a cell with a schematic first'); return; }
    const views = this.ws.views(lib, cell);
    const sch = views.find((v) => v.type === 'schematic' || v.type === 'config');
    if (!sch) { toast(`${cell} has no schematic`, 'warn'); return; }
    Host.openWindow('ana', { key: `${lib}/${cell}`, lib, cell, view: sch.name, state, workspace: this.ws.dir });
  },

  async newLibrary() {
    if (!this.ws) { toast('Open a workspace first'); return; }
    const techs = Tech.list();
    const guess = Tech.techOfFolder(this.ws.dir) || 'sky130A';
    const r = await formDialog('New Library', [
      { key: 'name', label: 'Name', value: '', placeholder: 'e.g. ota_lib', validate: (v) => (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v) ? 'letters, digits and _, starting with a letter' : this.ws.lib(v) ? 'exists' : null),
        onChange: (el, inputs) => { inputs.path.value = this.ws.defaultLibPath(el.value || 'lib', inputs.tech.value); } },
      { key: 'tech', label: 'Technology', type: 'select', value: guess, options: techs.map((t) => ({ value: t.id, label: t.name })),
        onChange: (el, inputs) => { inputs.path.value = this.ws.defaultLibPath(inputs.name.value || 'lib', el.value); } },
      { key: 'path', label: 'Location', type: 'dir', value: this.ws.defaultLibPath('lib', guess), mono: true },
    ], { ok: 'Create', msg: 'The library is bound to one PDK: its devices, standard cells, models, layers and DRC/LVS rules.' });
    if (!r) return;
    const e = this.ws.createLib(r.name, r.tech, r.path);
    if (e) { toast(e, 'error'); return; }
    this.addLog(`library ${r.name} (${r.tech}) created in ${tilde(r.path)}`, 'ok', 'libmgr');
    this.select(r.name, null, null);
  },
  async attachLibrary() {
    const r = await Host.openDialog({ title: 'Attach library (folder with lib.json)', properties: ['openDirectory'] });
    if (!r || !r[0]) return;
    const e = this.ws.attachLib(r[0]);
    if (e) toast(e, 'error'); else { this.addLog(`attached ${tilde(r[0])}`, 'ok', 'libmgr'); this.refresh(); }
  },

  async newCellView(pre = {}) {
    if (!this.ws) { toast('Open a workspace first'); return; }
    const libs = this.ws.libs({ refs: false });
    if (!libs.length) { await this.newLibrary(); return; }
    const lib0 = [pre.lib, this.sel.lib].find((n) => libs.some((l) => l.name === n && this.writable(l))) || libs[0].name;
    const r = await formDialog('New Cell View', [
      { key: 'lib', label: 'Library', type: 'select', value: lib0, options: libs.map((l) => ({ value: l.name, label: `${l.name} (${l.tech ? Tech.get(l.tech).short : '?'})` })) },
      { key: 'cell', label: 'Cell', value: pre.cell || (this.sel.lib === lib0 && this.sel.cell) || '', validate: (v) => (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v) ? 'letters, digits and _' : null) },
      { key: 'type', label: 'Type', type: 'select', value: pre.type || 'schematic', options: ['schematic', 'symbol', 'layout', 'config', { value: 'veriloga', label: 'veriloga (Verilog-A)' }, { value: 'verilog', label: 'verilog (digital Verilog)' }],
        onChange: (el, inputs) => { inputs.view.value = el.value; } },
      { key: 'view', label: 'View', value: pre.type || 'schematic', validate: (v, all) => (this.ws.hasView(all.lib, all.cell, v) ? 'this view exists' : !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(v) ? 'invalid name' : null) },
    ], { ok: 'Create' });
    if (!r) return;
    let data = null;
    if (r.type === 'config') data = { ...Workspace.emptyView('config'), top: { lib: r.lib, cell: r.cell, view: this.ws.hasView(r.lib, r.cell, 'schematic') ? 'schematic' : 'schematic' } };
    const e = this.ws.createView(r.lib, r.cell, r.view, r.type, data);
    if (e) { toast(e, 'error'); return; }
    this.addLog(`created ${r.lib} ${r.cell} ${r.view} (${r.type})`, 'ok', 'libmgr');
    // a new Verilog-A view starts from a template module named after the cell, with its symbol
    if ((r.type === 'veriloga' || r.type === 'verilog') && !this.ws.hasView(r.lib, r.cell, 'symbol')) {
      const e2 = this.ws.hdlSymbol(r.lib, r.cell, r.view);
      if (e2) this.addLog(`symbol of ${r.cell}: ${e2}`, 'warn', 'libmgr'); else this.addLog(`created ${r.lib} ${r.cell} symbol from the template module`, 'ok', 'libmgr');
    }
    this.select(r.lib, r.cell, r.view);
    this.openView(r.lib, r.cell, r.view);
  },

  async copyCell(lib, cell) {
    const libs = this.ws.libs({ refs: false });
    const r = await formDialog(`Copy ${cell}`, [
      { key: 'lib', label: 'To library', type: 'select', value: lib, options: libs.map((l) => l.name) },
      { key: 'cell', label: 'New name', value: cell + '_copy' },
    ], { ok: 'Copy' });
    if (!r) return;
    const e = this.ws.copyCell(lib, cell, r.lib, r.cell);
    if (e) toast(e, 'error'); else { this.addLog(`copied ${lib} ${cell} -> ${r.lib} ${r.cell}`, 'ok', 'libmgr'); this.select(r.lib, r.cell, null); }
  },
  async renameCell(lib, cell) {
    const n = await promptText(`Rename ${cell}`, cell, { label: 'New name', msg: 'Instances of the cell in the same library are updated.' });
    if (!n || n === cell) return;
    const e = this.ws.renameCell(lib, cell, n);
    if (e) toast(e, 'error'); else { this.addLog(`renamed ${lib} ${cell} -> ${n}`, 'ok', 'libmgr'); this.select(lib, n, null); }
  },
  async deleteCell(lib, cell) {
    const used = this.ws.usages(lib, cell).filter((u) => !(u.lib === lib && u.cell === cell));
    if (!confirmBox(`Delete cell ${lib} ${cell}?`, (used.length ? `It is used in: ${used.map((u) => u.cell).join(', ')}.\n` : '') + 'The folder goes to the trash.', ['Delete', 'Cancel'])) return;
    const e = await this.ws.deleteCell(lib, cell);
    if (e) toast(e, 'error'); else { this.addLog(`deleted ${lib} ${cell}`, 'warn', 'libmgr'); this.select(lib, null, null); }
  },
  async deleteView(lib, cell, view) {
    if (!confirmBox(`Delete view ${lib} ${cell} ${view}?`, 'The folder goes to the trash.', ['Delete', 'Cancel'])) return;
    const e = await this.ws.deleteView(lib, cell, view);
    if (e) toast(e, 'error'); else { this.addLog(`deleted ${lib} ${cell} ${view}`, 'warn', 'libmgr'); this.select(lib, cell, null); }
  },
  async copyView(lib, cell, view) {
    const n = await promptText(`Copy view ${view}`, view + '_copy', { label: 'New view name' });
    if (!n) return;
    const e = this.ws.copyView(lib, cell, view, n);
    if (e) toast(e, 'error'); else this.select(lib, cell, n);
  },

  async settings() {
    const s = Host.settings();
    const t = Host.tools();
    const r = await formDialog('Settings', [
      { key: 'themeID', label: 'Theme', type: 'select', value: s.themeID || 'darkModern', options: Object.values(THEMES).map((x) => ({ value: x.id, label: x.name })) },
      { key: 'pdkRoot', label: 'PDK_ROOT', type: 'dir', value: s.pdkRoot || t.pdkRoot, mono: true, hint: 'Folder with sky130A and ihp-sg13g2 (default ~/eda/pdks or $PDK_ROOT).' },
      { key: 'ngspice', label: 'ngspice', type: 'file', value: (s.tools || {}).ngspice || '', placeholder: t.tools.ngspice || 'not found', mono: true },
      { key: 'magic', label: 'magic', type: 'file', value: (s.tools || {}).magic || '', placeholder: t.tools.magic || 'not found', mono: true },
      { key: 'netgen', label: 'netgen', type: 'file', value: (s.tools || {}).netgen || '', placeholder: t.tools.netgen || 'not found', mono: true },
      { key: 'klayout', label: 'klayout', type: 'file', value: (s.tools || {}).klayout || '', placeholder: t.tools.klayout || 'not found', mono: true },
      { key: 'openvaf', label: 'openvaf-r', type: 'file', value: (s.tools || {}).openvaf || '', placeholder: t.tools.openvaf || 'not found (Verilog-A views need it)', mono: true },
      { key: 'iverilog', label: 'iverilog', type: 'file', value: (s.tools || {}).iverilog || '', placeholder: t.tools.iverilog || 'not found (Verilog blocks need it, with libvvp)', mono: true },
      { key: 'xyce', label: 'Xyce', type: 'file', value: (s.tools || {}).xyce || '', placeholder: t.tools.xyce || 'not found (optional simulator)', mono: true },
      { key: 'openemsPython', label: 'openEMS Python', type: 'file', value: (s.tools || {}).openemsPython || '', placeholder: t.tools.openemsPython || 'not found (EM simulation needs it: install_dependencies.sh)', mono: true, hint: 'Empty fields: found automatically (~/eda/tools/<tool>/bin, then PATH).' },
    ], { ok: 'Save', width: 560 });
    if (!r) return;
    // other tool overrides (vacask) are kept
    await Host.setSettings({ themeID: r.themeID, pdkRoot: r.pdkRoot, tools: { ...(s.tools || {}), ngspice: r.ngspice, magic: r.magic, netgen: r.netgen, klayout: r.klayout, openvaf: r.openvaf, iverilog: r.iverilog, xyce: r.xyce, openemsPython: r.openemsPython } });
    toast('Settings saved', 'ok');
  },

  toolCheck() {
    const t = Host.tools();
    const lines = Object.entries(t.tools).map(([k, v]) => `${k.padEnd(8)} ${v || 'NOT FOUND'}`);
    for (const tech of Tech.list()) lines.push(`${tech.id.padEnd(12)} ${Host.fs.exists(Host.path.join(t.pdkRoot, tech.id)) ? 'ok' : 'NOT FOUND'} (${t.pdkRoot})`);
    for (const l of lines) this.addLog(l, /NOT FOUND/.test(l) ? 'warn' : 'info', 'tools');
  },

  // ------------------------------------------------------------ menus
  fileMenu() {
    const recent = (Host.settings().recentWorkspaces || []).filter((d) => Workspace.exists(d));
    const ws = !!this.ws;
    return [
      { label: 'New Workspace…', action: () => this.chooseWorkspace(true) },
      { label: 'Open Workspace…', action: () => this.chooseWorkspace(false) },
      { label: 'Open Recent', submenu: recent.length ? recent.map((d) => ({ label: tilde(d), action: () => this.openWorkspace(d) })) : [{ label: '(none)', enabled: false }] },
      { type: 'separator' },
      { label: 'New Library…', enabled: ws, action: () => this.newLibrary() },
      { label: 'Attach Library…', enabled: ws, action: () => this.attachLibrary() },
      { label: 'New Cell View…', accelerator: 'Ctrl+N', enabled: ws, action: () => this.newCellView() },
      { type: 'separator' },
      { label: 'Import', enabled: ws, submenu: [
        { label: 'GDS as Layout View…', action: () => Importers.gdsDialog(this.ws, this) },
        { label: 'Verilog-A File (veriloga + symbol)…', action: () => Importers.verilogaDialog(this.ws, this) },
        { label: 'Verilog File (digital block: verilog + symbol)…', action: () => Importers.verilogaDialog(this.ws, this, null, 'verilog') },
        { label: 'HDLPhy Design (schematic + layout + symbol)…', action: () => Importers.hdlphyDialog(this.ws, this) },
      ] },
      { type: 'separator' },
      { label: 'Close Window', accelerator: 'Ctrl+W', action: () => window.close() },
    ];
  },
  editMenu() {
    const { lib, cell, view } = this.sel;
    const l = lib && this.ws ? this.ws.lib(lib) : null;
    const rw = this.writable(l);
    return [
      { label: 'Copy Cell…', enabled: !!(l && !l.ref && cell), action: () => this.copyCell(lib, cell) },
      { label: 'Rename Cell…', enabled: !!(rw && cell), action: () => this.renameCell(lib, cell) },
      { label: 'Delete Cell…', enabled: !!(rw && cell), action: () => this.deleteCell(lib, cell) },
      { type: 'separator' },
      { label: 'Copy View…', enabled: !!(rw && view), action: () => this.copyView(lib, cell, view) },
      { label: 'Delete View…', enabled: !!(rw && view), action: () => this.deleteView(lib, cell, view) },
    ];
  },
  viewMenu() {
    return [
      { label: 'Refresh', accelerator: 'F5', action: () => this.refresh() },
      { label: 'Details Pane', checked: this.detailsOpen, action: () => { this.detailsOpen = !this.detailsOpen; store.set('lm.details', this.detailsOpen); this.render(); } },
      { label: 'Theme', submenu: Object.values(THEMES).map((t) => ({ label: t.name, checked: currentTheme().id === t.id, action: () => Host.setSettings({ themeID: t.id }) })) },
      { type: 'separator' },
      { label: 'Toggle Developer Tools', action: () => Host.toggleDevTools() },
    ];
  },
  toolsMenu() {
    return [
      { label: 'Analysis (ANA) for Selected Cell', action: () => this.openANA() },
      { label: 'Waveform Viewer', action: () => Host.openWindow('wave', {}) },
      { label: 'Editor Window', action: () => Host.openWindow('editor', { workspace: this.ws && this.ws.dir }) },
      { type: 'separator' },
      { label: 'Check Tools and PDKs', action: () => this.toolCheck() },
      { label: 'Settings…', action: () => this.settings() },
    ];
  },
  helpMenu() {
    return [
      { label: 'Keyboard Shortcuts', action: () => this.shortcuts() },
      { label: 'About ICDesigner', action: () => Host.messageBox({ type: 'info', message: 'ICDesigner ' + Host.launch.version, detail: 'Custom IC design for SKY130 and IHP SG13G2 with the open-source tools: ngspice, Xyce, Magic, netgen, KLayout, OpenVAF, Icarus Verilog.\nPDK_ROOT: ' + Host.launch.pdkRoot }) },
    ];
  },
  shortcuts() {
    const rows = [
      ['Schematic', 'i instance, w wire, p pin, l label, n note, q properties, m move, c copy, r rotate, Shift+X / Shift+Y mirror, Del delete'],
      ['', 'e descend, Ctrl+E return, x or Ctrl+S check and save, u / Ctrl+Z undo, Shift+U / Ctrl+Y redo, f fit, z / Shift+Z zoom'],
      ['Layout', 'r rectangle, Shift+P polygon, p path, o via, Shift+L pin, l label, i instance, k ruler, Shift+K clear rulers, q properties'],
      ['', 'm move, c copy, Del delete, f fit, Shift+F all levels, Ctrl+F top level, F7 DRC, F8 LVS'],
      ['Verilog-A / Verilog', 'Ctrl+S save, F7 compile, Ctrl+G go to line, Tab / Shift+Tab indent'],
      ['ANA', 'F5 netlist and run, Ctrl+S save state'],
      ['Waveforms', 'f fit, a / b cursors, wheel zoom, drag box zoom, Del delete trace'],
    ];
    formDialog('Keyboard Shortcuts', rows.map(([k, v]) => ({ type: 'static', value: (k ? k + ':  ' : '        ') + v })), { ok: 'Close', width: 720 });
  },
  libMenu(l) {
    const items = [];
    if (l.builtin) items.push({ label: 'Built-in library (read-only)', enabled: false });
    else if (!l.ref) {
      items.push({ label: 'New Cell View…', enabled: this.writable(l), action: () => this.newCellView({ lib: l.name }) });
      items.push({ label: 'Technology…', action: async () => {
        const r = await formDialog(`Technology of ${l.name}`, [{ key: 'tech', label: 'Technology', type: 'select', value: l.tech, options: Tech.list().map((t) => ({ value: t.id, label: t.name })) }]);
        if (r) { this.ws.setLibTech(l.name, r.tech); this.refresh(); }
      } });
      items.push({ label: 'Show in File Manager', action: () => Host.showInFolder(l.path) });
      items.push({ type: 'separator' }, { label: 'Detach from Workspace', action: () => { if (confirmBox(`Detach ${l.name}?`, 'The files stay where they are; Attach Library adds it again.', ['Detach', 'Cancel'])) { this.ws.detachLib(l.name); this.refresh(); } } });
    } else items.push({ label: 'Reference library (read-only)', enabled: false });
    return items;
  },
  cellMenu(lib, cell) {
    const l = this.ws.lib(lib);
    const rw = this.writable(l);
    const views = this.ws.views(lib, cell);
    return [
      ...views.map((v) => ({ label: `Open ${v.name}`, action: () => this.openView(lib, cell, v.name) })),
      { type: 'separator' },
      { label: 'New View…', enabled: rw, action: () => this.newCellView({ lib, cell }) },
      { label: 'Analysis (ANA)…', enabled: !l.ref && views.some((v) => v.type === 'schematic'), action: () => this.openANA(lib, cell) },
      { type: 'separator' },
      { label: 'Copy…', enabled: !l.ref, action: () => this.copyCell(lib, cell) },
      { label: 'Rename…', enabled: rw, action: () => this.renameCell(lib, cell) },
      { label: 'Delete…', enabled: rw, action: () => this.deleteCell(lib, cell) },
      { label: 'Show in File Manager', enabled: !l.ref, action: () => Host.showInFolder(Host.path.join(l.path, cell)) },
    ];
  },
  viewMenu2(lib, cell, v) {
    const rw = this.writable(this.ws.lib(lib));
    const onDisk = !this.ws.lib(lib).ref;
    return [
      { label: 'Open', action: () => this.openView(lib, cell, v.name) },
      { label: 'Open in New Window', action: () => Host.openWindow('editor', { open: { lib, cell, view: v.name }, newWindow: true, workspace: this.ws.dir }) },
      v.type === 'schematic' ? { label: 'Analysis (ANA)…', action: () => this.openANA(lib, cell) } : null,
      { type: 'separator' },
      { label: 'Copy View…', enabled: rw, action: () => this.copyView(lib, cell, v.name) },
      { label: 'Delete View…', enabled: rw, action: () => this.deleteView(lib, cell, v.name) },
      { label: 'Show in File Manager', enabled: onDisk, action: () => Host.showInFolder(this.ws.viewFile(lib, cell, v.name)) },
    ];
  },

  onKey(e) {
    if (isTyping(e)) return;
    const k = keyName(e);
    if (k === 'Ctrl+N') { e.preventDefault(); this.newCellView(); }
    else if (k === 'F5') { e.preventDefault(); this.refresh(); }
    else if (k === 'Ctrl+W') { e.preventDefault(); window.close(); }
    else if (k === 'Enter' && this.sel.view) this.openView(this.sel.lib, this.sel.cell, this.sel.view);
    else if (k === 'Delete' && this.sel.cell && this.writable(this.ws.lib(this.sel.lib))) { if (this.sel.view) this.deleteView(this.sel.lib, this.sel.cell, this.sel.view); else this.deleteCell(this.sel.lib, this.sel.cell); }
  },
};

window.LM = LM;
LM.init();
