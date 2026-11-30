'use strict';
/* global Host, h, icon, clear, toast, keyName, deepCopy, Tech, Workspace, Flow, logMsg, Netlist */
// Config view (hierarchy editor): which view of each cell, or of each instance, is used for simulation.
// A cell bound to "layout" is simulated with the netlist extracted from its layout: devices only (Magic for
// SKY130, KLayout for IHP) or devices + parasitic capacitance (Magic with the PDK's tech file; for IHP flat, with
// its devices cross-checked against KLayout's). A cell bound to a veriloga view is simulated from its compiled
// Verilog-A module. Everything else follows the view list.

const BINDABLE = new Set(['schematic', 'layout', 'veriloga', 'verilog']);

class ConfigEditor {
  constructor(shell, doc) {
    this.shell = shell;
    this.ws = shell.ws;
    this.doc = doc;
    this.tech = this.ws.techOf(doc.lib);
    this.readOnly = !!(this.ws.lib(doc.lib) || {}).ref;
    const d = this.ws.read(doc.lib, doc.cell, doc.view);
    this.data = d ? deepCopy(d) : Workspace.emptyView('config');
    this.data.cellBindings = this.data.cellBindings || {};
    this.data.instBindings = this.data.instBindings || {};
    this.data.viewList = this.data.viewList || [...Netlist.DEFAULT_VIEW_LIST];
    this.data.extraction = this.data.extraction || { parasitics: 'none' };
    if (!this.data.top) this.data.top = { lib: doc.lib, cell: doc.cell, view: 'schematic' };
    this.dirty = false;
    this.open = new Set(['']);
  }
  mount(stage) {
    this.stage = stage;
    this.el = h('div', { class: 'scroll', style: 'position:absolute;inset:0;background:var(--editor);padding:14px 18px' });
    stage.append(this.el);
    this.render();
  }
  unmount() {}
  focus() {}
  requestDraw() {}
  refreshSymbols() { if (this.el) this.render(); }
  setDirty(v = true) { if (this.dirty !== v) { this.dirty = v; this.shell.updateTabs(); } }

  // view that the netlister will use for (lib, cell) at an instance path
  viewFor(lib, cell, path) {
    const d = this.data;
    if (d.instBindings[path]) return { view: d.instBindings[path], by: 'instance' };
    if (d.cellBindings[lib + '/' + cell]) return { view: d.cellBindings[lib + '/' + cell], by: 'cell' };
    for (const v of d.viewList) if (this.ws.hasView(lib, cell, v)) return { view: v, by: 'view list' };
    return { view: null, by: 'none' };
  }
  // hierarchy below the top: [{ path, depth, inst, lib, cell, views, use }]
  hierarchy() {
    const out = [];
    const t = this.data.top;
    if (!t || !this.ws.hasView(t.lib, t.cell, t.view)) return out;
    const walk = (lib, cell, view, path, depth) => {
      if (depth > 30) return;
      const sch = this.ws.read(lib, cell, view);
      if (!sch || !sch.instances) return;
      for (const i of sch.instances) {
        if (Tech.device(i.lib, i.cell) || this.ws.isStdcell(i.lib)) continue;
        const p = path + '/' + i.name;
        const views = this.ws.views(i.lib, i.cell);
        const use = this.viewFor(i.lib, i.cell, p);
        const vt = use.view ? this.ws.viewType(i.lib, i.cell, use.view) : null;
        out.push({ path: p, depth, inst: i.name, lib: i.lib, cell: i.cell, views, use, type: vt });
        if (vt === 'schematic') walk(i.lib, i.cell, use.view, p, depth + 1);
      }
    };
    walk(t.lib, t.cell, t.view, '', 0);
    return out;
  }

  render() {
    clear(this.el);
    const d = this.data;
    const libs = this.ws.libs({ refs: false });
    const top = d.top;
    const sel = (value, options, onChange, attrs = {}) => {
      const s = h('select', { class: 'vs-select', disabled: this.readOnly, ...attrs }, options.map((o) => h('option', { value: o.value != null ? o.value : o, selected: String(o.value != null ? o.value : o) === String(value) }, o.label || o)));
      s.addEventListener('change', () => onChange(s.value));
      return s;
    };
    const cells = top.lib ? this.ws.cells(top.lib) : [];
    const views = top.lib && top.cell ? this.ws.views(top.lib, top.cell).filter((v) => v.type === 'schematic') : [];
    const vl = h('input', { class: 'vs-input mono', value: d.viewList.join(' '), disabled: this.readOnly });
    vl.addEventListener('change', () => { d.viewList = vl.value.split(/[\s,]+/).filter(Boolean); this.setDirty(); this.render(); });
    vl.addEventListener('keydown', (e) => e.stopPropagation());
    // extraction with black boxes (icd_flow.py): the view each PDK inductor is simulated with (of the cell it is drawn in),
    // and sub-cells kept as calls of a view instead of being flattened ("cell:view" or "lib/cell:view")
    const indView = h('input', { class: 'vs-input mono', value: d.extraction.inductorView || 'em_model', disabled: this.readOnly,
      title: 'View of the cell an inductor is drawn in that the extracted inductor calls (default em_model: EM panel > Create Model)' });
    indView.addEventListener('change', () => { const v = indView.value.trim(); if (v && v !== 'em_model') d.extraction.inductorView = v; else delete d.extraction.inductorView; this.setDirty(); });
    indView.addEventListener('keydown', (e) => e.stopPropagation());
    const bbInput = h('input', { class: 'vs-input mono', value: ConfigEditor.blackboxText(d.extraction.blackboxes, top.lib), disabled: this.readOnly,
      placeholder: 'cell:view …  (e.g. dco_ind:em_model)', title: 'Sub-cells kept as black boxes: netlisted as calls of the view. Wiring connects on a pin shape, or on a piece of the cell\'s metal that carries exactly one pin' });
    bbInput.addEventListener('change', () => {
      const r = ConfigEditor.parseBlackboxes(bbInput.value, top.lib);
      if (r.error) { toast(r.error, 'error'); return; }
      if (r.list.length) d.extraction.blackboxes = r.list; else delete d.extraction.blackboxes;
      this.setDirty();
    });
    bbInput.addEventListener('keydown', (e) => e.stopPropagation());
    this.el.append(
      h('div', { class: 'insp-section' }, 'TOP CELLVIEW'),
      h('div', { class: 'mini-form', style: 'max-width:760px;grid-template-columns:120px 1fr 1fr 1fr' },
        h('div', { class: 'k' }, 'Top'),
        sel(top.lib, libs.map((l) => l.name), (v) => { top.lib = v; top.cell = this.ws.cells(v)[0] || ''; top.view = 'schematic'; this.setDirty(); this.render(); }),
        sel(top.cell, cells, (v) => { top.cell = v; top.view = 'schematic'; this.setDirty(); this.render(); }),
        sel(top.view, views.length ? views.map((v) => v.name) : ['schematic'], (v) => { top.view = v; this.setDirty(); this.render(); }),
        h('div', { class: 'k' }, 'View list'), h('div', { style: 'grid-column: span 3' }, vl),
        h('div', { class: 'k' }, 'Layout extraction'), h('div', { style: 'grid-column: span 3' },
          sel(d.extraction.parasitics, [{ value: 'none', label: 'devices only' }, { value: 'c', label: 'devices + parasitic capacitance (Magic)' }],
            (v) => { d.extraction.parasitics = v; this.setDirty(); })),
        h('div', { class: 'k' }, 'Inductor model'), h('div', { style: 'grid-column: span 3' }, indView),
        h('div', { class: 'k' }, 'Black boxes'), h('div', { style: 'grid-column: span 3' }, bbInput)),
      h('div', { class: 'insp-note', style: 'max-width:760px;margin:4px 0 14px' },
        'Each cell instance is netlisted from the first view of the view list it has, unless a binding below says otherwise. ',
        'An em_model view is the lumped model fitted to the cell\'s EM result (EM panel of the layout editor, Create Model…). ',
        'A cell bound to "layout" is simulated from its extracted layout netlist; the layout ports must have the names of the symbol pins. ',
        'IHP: each PDK inductor of an extracted layout calls the inductor model view (default em_model) of the cell it is drawn in; a black box is a sub-cell netlisted as a call of its view instead of being flattened; wiring connects to a pin on its pin shape, or anywhere on a piece of the cell\'s metal that carries exactly one pin (on a piece without a pin, or with several pins away from their shapes, the extraction stops). ',
        'A cell bound to a veriloga view is simulated from its Verilog-A module (compiled by OpenVAF), one bound to a verilog view runs in Icarus Verilog with bridges to the analog nets (ngspice). ',
        'Simulate this config in the Analysis window (view "', this.doc.view, '").'));
    // cell bindings
    const hier = this.hierarchy();
    const byCell = new Map();
    for (const r of hier) if (!byCell.has(r.lib + '/' + r.cell)) byCell.set(r.lib + '/' + r.cell, r);
    const viewOpts = (r) => [{ value: '', label: `(view list: ${(this.viewForDefault(r.lib, r.cell) || 'none')})` },
      ...r.views.filter((v) => BINDABLE.has(v.type)).map((v) => ({ value: v.name, label: `${v.name} (${v.type === 'layout' ? 'extracted layout' : v.type === 'veriloga' ? 'Verilog-A' : v.type === 'verilog' ? 'Verilog, digital' : v.type})` }))];
    const ctab = h('table', { class: 'tbl', style: 'max-width:900px' }, h('tr', null, h('th', null, 'Library'), h('th', null, 'Cell'), h('th', null, 'Views'), h('th', null, 'Use'), h('th', null, '')),
      [...byCell.values()].map((r) => {
        const k = r.lib + '/' + r.cell;
        return h('tr', null, h('td', null, r.lib), h('td', null, r.cell), h('td', { class: 'dim' }, r.views.map((v) => v.name).join(' ')),
          h('td', null, sel(d.cellBindings[k] || '', viewOpts(r), (v) => { if (v) d.cellBindings[k] = v; else delete d.cellBindings[k]; this.setDirty(); this.render(); }, { style: 'height:22px;font-size:12px' })),
          h('td', null, d.cellBindings[k] && this.ws.viewType(r.lib, r.cell, d.cellBindings[k]) === 'layout'
            ? h('span', { class: 'link small', onclick: () => this.testExtract(r.lib, r.cell, d.cellBindings[k]) }, 'extract now') : ''));
      }));
    this.el.append(h('div', { class: 'insp-section' }, 'CELL BINDINGS'), byCell.size ? ctab : h('div', { class: 'dim-pad' }, 'The top schematic has no cell instances (only devices).'));
    // instance tree
    const itab = h('table', { class: 'tbl', style: 'max-width:900px;margin-top:6px' }, h('tr', null, h('th', null, 'Instance'), h('th', null, 'Cell'), h('th', null, 'Used view'), h('th', null, 'By'), h('th', null, 'Override')),
      hier.map((r) => h('tr', null,
        h('td', { style: `padding-left:${8 + r.depth * 18}px` }, icon(r.type === 'layout' ? 'layers' : r.type === 'schematic' ? 'circuit-board' : r.type === 'veriloga' ? 'code' : r.type === 'verilog' ? 'file-binary' : 'warning'), ' ', r.path),
        h('td', null, `${r.lib} / ${r.cell}`),
        h('td', { class: r.use.view ? '' : 'fail' }, r.use.view ? `${r.use.view}${r.type === 'layout' ? ' (extracted)' : r.type === 'veriloga' ? ' (Verilog-A)' : r.type === 'verilog' ? ' (Verilog)' : ''}` : 'no view'),
        h('td', { class: 'dim' }, r.use.by),
        h('td', null, sel(d.instBindings[r.path] || '', [{ value: '', label: '—' }, ...r.views.filter((v) => BINDABLE.has(v.type)).map((v) => ({ value: v.name, label: v.name }))],
          (v) => { if (v) d.instBindings[r.path] = v; else delete d.instBindings[r.path]; this.setDirty(); this.render(); }, { style: 'height:22px;font-size:12px' })))));
    this.el.append(h('div', { class: 'insp-section', style: 'margin-top:16px' }, 'HIERARCHY'), hier.length ? itab : h('div', { class: 'dim-pad' }, 'No cell instances.'));
  }
  // "cell:view lib/cell:view" <-> [{ lib, cell, view }] (lib defaults to the top cell's library, view to em_model)
  static parseBlackboxes(text, defLib) {
    const list = [];
    for (const tok of String(text || '').split(/[\s,;]+/).filter(Boolean)) {
      const m = /^(?:([^/:]+)\/)?([^/:]+)(?::([^/:]+))?$/.exec(tok);
      if (!m) return { error: `black box "${tok}": write cell:view or lib/cell:view` };
      list.push({ lib: m[1] || defLib, cell: m[2], view: m[3] || 'em_model' });
    }
    return { list };
  }
  static blackboxText(list, defLib) {
    return (list || []).map((b) => `${b.lib && b.lib !== defLib ? b.lib + '/' : ''}${b.cell}:${b.view || 'em_model'}`).join(' ');
  }
  viewForDefault(lib, cell) { for (const v of this.data.viewList) if (this.ws.hasView(lib, cell, v)) return v; return null; }

  async testExtract(lib, cell, view) {
    this.shell.showPanel('output');
    this.shell.log(`extracting ${lib} ${cell} ${view}…`);
    const r = await Flow.extractForSim(this.ws, lib, cell, view, { parasitics: this.data.extraction.parasitics, extraction: this.data.extraction, log: (l) => this.shell.log(l) });
    if (r.ok) {
      this.shell.log(`extracted ${cell}: subckt ${r.subckt} (${r.ports.join(' ')}) → ${r.file}`, 'ok');
      // each warning with its text (ICDesigner's and Magic's own)
      for (const w of r.warning_list || []) this.shell.log(`extraction warning: ${w}`, 'warn');
      toast(`Extracted ${cell}${(r.warning_list || []).length ? ` (${r.warning_list.length} warnings, see the output)` : ''}`, (r.warning_list || []).length ? 'warn' : 'ok');
    }
    else { this.shell.log('extraction failed: ' + r.error, 'error'); toast('Extraction failed', 'error'); }
  }

  async save() {
    if (this.readOnly) return true;
    const e = this.ws.write(this.doc.lib, this.doc.cell, this.doc.view, 'config', deepCopy(this.data));
    if (e) { toast(e, 'error'); return false; }
    this.setDirty(false);
    logMsg(`config ${this.doc.lib} ${this.doc.cell} ${this.doc.view} saved`, 'ok');
    return true;
  }
  toolbar() {
    return [
      h('button', { class: 'tool', title: 'Save (Ctrl+S)', onclick: () => this.save().then((ok) => ok && toast('Saved', 'ok')) }, icon('save')),
      h('button', { class: 'tool', title: 'Rescan the hierarchy', onclick: () => { this.ws.cache.clear(); this.render(); } }, icon('refresh')),
      h('div', { class: 'tsep' }),
      h('button', { class: 'vs-button small', onclick: async () => { if (this.dirty) await this.save(); Host.openWindow('ana', { key: `${this.doc.lib}/${this.doc.cell}`, lib: this.doc.lib, cell: this.doc.cell, view: this.doc.view, workspace: this.ws.dir }); } }, icon('pulse'), 'Simulate this config'),
    ];
  }
  sidePanel() { return null; }
  inspector() {
    const n = Object.keys(this.data.cellBindings).length + Object.keys(this.data.instBindings).length;
    return h('div', { class: 'insp-body' }, h('div', { class: 'insp-section' }, 'CONFIG'),
      h('div', { class: 'prop-grid' }, h('div', { class: 'k' }, 'Top'), h('div', { class: 'small' }, `${this.data.top.lib} / ${this.data.top.cell} / ${this.data.top.view}`),
        h('div', { class: 'k' }, 'Bindings'), h('div', null, String(n))),
      h('div', { class: 'insp-note' }, 'Mixed views: bind the blocks you have laid out to "layout" to simulate them with their extracted netlists (and parasitics), and keep the rest as schematics.'));
  }
  menus() { return { Edit: [{ label: 'Clear All Bindings', action: () => { this.data.cellBindings = {}; this.data.instBindings = {}; this.setDirty(); this.render(); } }] }; }
  onKey(e) {
    const k = keyName(e);
    if (k === 'Ctrl+S') { e.preventDefault(); this.save().then((ok) => ok && toast('Saved', 'ok')); return true; }
    return false;
  }
  status() { return { mode: 'config' }; }
}

if (typeof module !== 'undefined') module.exports = { ConfigEditor };
