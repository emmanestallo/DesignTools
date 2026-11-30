'use strict';
/* global Host, Tech, Symbols, VerilogA, VerilogD */
// Workspace and libraries on disk.
//
//   <workspace>/icd.json                 { version, libraries: [{ name, path }] }   (the libraries of the workspace)
//   <library>/lib.json                   { name, tech }
//   <library>/<cell>/<view>/<type>.json  type = schematic | symbol | layout | config | veriloga | verilog | ana
//   <library>/<cell>/<view>/veriloga.va  the source of a veriloga view (veriloga.json holds the chosen module)
//   <library>/<cell>/<view>/verilog.v    the source of a verilog (digital) view
//
// Reference libraries (analogLib, the device and standard-cell libraries of each PDK) are not on disk
// in the workspace: their cells and symbols come from Tech. A workspace lists those of its PDKs (techs()).
//
// Paths in workspace files (StoredPath, applied by Workspace.write and Workspace.read, so the rule is in one place):
//   a path under the PDK root           $PDK_ROOT/<rest>        (resolved under the PDK root in use when it is read)
//   a path inside the workspace         <rest>, relative to the workspace folder
//   any other path                      absolute, as given
// Reading also accepts ${PDK_ROOT}/<rest> and absolute paths (files of older versions); a view is rewritten in the
// stored form when it is next saved. The fields (PATH_FIELDS): icd.json libraries[].path; ana.json models[].file and
// includes[]. Records of where a view was imported from (layout, veriloga and verilog views: source), which nothing
// reads, hold the workspace-relative path when the file lies inside the workspace, else its file name only.
// Run outputs (simulation/, verify/, em/, .icd_cache/) keep absolute paths.

const StoredPath = (() => {
  const VAR = /^\$(?:\{PDK_ROOT\}|PDK_ROOT)(?=\/|$)/;
  const isAbs = (p) => p.charAt(0) === '/';
  // an absolute POSIX path without '.', '..', repeated and trailing slashes
  function norm(p) {
    const out = [];
    for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); }
    return '/' + out.join('/');
  }
  // the part of p (normalized, absolute) below the folder root: '' for the folder itself, null when p is not in it
  function below(p, root) {
    if (typeof root !== 'string' || !isAbs(root)) return null;
    const r = norm(root);
    if (p === r) return '';
    const pre = r === '/' ? '/' : r + '/';
    return p.startsWith(pre) ? p.slice(pre.length) : null;
  }
  // stored form of a path. ctx: { pdkRoot, wsDir } (absolute folders; either may be missing; ctx.pdkRoot is read only
  // for an absolute path). A path that is not absolute (already stored, or a Windows path) is returned unchanged. When
  // both folders contain the path, the deeper one is used.
  function toStored(p, ctx = {}) {
    if (typeof p !== 'string' || !isAbs(p)) return p;
    const a = norm(p), pdkRoot = ctx.pdkRoot, wsDir = ctx.wsDir;
    const inPdk = below(a, pdkRoot), inWs = below(a, wsDir);
    const usePdk = inPdk != null && (inWs == null || norm(pdkRoot).length >= norm(wsDir).length);
    if (usePdk) return inPdk ? '$PDK_ROOT/' + inPdk : '$PDK_ROOT';
    if (inWs != null) return inWs === '' ? '.' : inWs.charAt(0) === '$' ? './' + inWs : inWs;
    return p;
  }
  // absolute form of a stored path: $PDK_ROOT/<rest> and ${PDK_ROOT}/<rest> under ctx.pdkRoot (read only for such a
  // path), a relative path under ctx.wsDir; absolute and Windows paths unchanged (also when the folder needed is missing)
  function toAbs(p, ctx = {}) {
    if (typeof p !== 'string' || !p || isAbs(p) || /^([A-Za-z]:)?\\|^[A-Za-z]:\//.test(p)) return p;
    const m = VAR.exec(p);
    if (m) { const r = ctx.pdkRoot; return typeof r === 'string' && isAbs(r) ? norm(r + '/' + p.slice(m[0].length)) : p; }
    const w = ctx.wsDir;
    return typeof w === 'string' && isAbs(w) ? norm(w + '/' + p) : p;
  }
  // an informational record of a file (where a view was imported from): workspace-relative inside the workspace, else
  // the file name only
  function record(p, ctx = {}) {
    if (typeof p !== 'string' || !isAbs(p)) return p;
    const inWs = below(norm(p), ctx.wsDir);
    return inWs ? inWs : norm(p).split('/').pop();
  }
  return { toStored, toAbs, record };
})();

// path fields per view type: paths (stored form on disk, absolute in memory) and records (shortened on write only)
const PATH_FIELDS = {
  ana: { paths: (d, f) => { for (const m of d.models || []) if (m && m.file) m.file = f(m.file); if (Array.isArray(d.includes)) d.includes = d.includes.map(f); } },
  layout: { records: ['source'] },
  veriloga: { records: ['source'] },
  verilog: { records: ['source'] },
};

const VIEW_TYPES = ['schematic', 'veriloga', 'verilog', 'symbol', 'layout', 'config', 'ana'];
// the text views: their language modules
const HDL = () => ({ veriloga: VerilogA, verilog: VerilogD });
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VIEW_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

class Workspace {
  constructor(dir) {
    this.dir = dir;
    this.file = Host.path.join(dir, 'icd.json');
    this.data = Host.fs.readJSON(this.file) || { version: 1, libraries: [] };
    this.cache = new Map();
  }
  static exists(dir) { return Host.fs.exists(Host.path.join(dir, 'icd.json')); }
  // a PDK folder: it holds a .pdk file itself (its setup files and the projects below it; the Library Manager never
  // creates icd.json in one, an existing one still opens)
  static isPdkFolder(dir) { return !!dir && Host.fs.exists(Host.path.join(dir, '.pdk')); }
  // the workspaces below a folder (folders holding icd.json; the folder itself included), searched to maxDepth folder
  // levels, not into a workspace below it, hidden folders or run-output folders; sorted by path. O(folders visited).
  static findBelow(dir, maxDepth = 4, limit = 200) {
    const out = [];
    const skip = new Set(['simulation', 'verify', 'em', 'node_modules', 'hdlphy_run']);
    const walk = (d, depth) => {
      if (out.length >= limit) return;
      if (Workspace.exists(d)) { out.push(d); if (depth > 0) return; }
      if (depth >= maxDepth) return;
      for (const e of Host.fs.list(d).filter((x) => x.isDir && !x.name.startsWith('.') && !skip.has(x.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) walk(Host.path.join(d, e.name), depth + 1);
    };
    walk(dir, 0);
    return out.sort();
  }
  static create(dir) {
    Host.fs.mkdir(dir);
    const ws = new Workspace(dir);
    if (!Host.fs.exists(ws.file)) ws.save();
    return ws;
  }
  save() { return Host.fs.writeJSON(this.file, this.data); }
  // the PDK root in use (the settings, else $PDK_ROOT, else the default: main.js pdkRoot)
  static pdkRoot() { try { return Host.tools().pdkRoot || null; } catch { return null; } }
  // the folders of StoredPath; the PDK root is asked for (main process) only when a path needs it
  pathCtx() {
    let root;
    return { wsDir: this.dir, get pdkRoot() { if (root === undefined) root = Workspace.pdkRoot(); return root; } };
  }
  // a path as written into a workspace file, and back (StoredPath)
  abs(p) { return StoredPath.toAbs(p, this.pathCtx()); }
  rel(p) { return StoredPath.toStored(p, this.pathCtx()); }
  // view data with its path fields in the stored form (to: 'stored') or absolute (to: 'abs'); a copy where they change
  convertPaths(type, data, to) {
    const spec = PATH_FIELDS[type];
    if (!spec || !data || typeof data !== 'object') return data;
    const ctx = this.pathCtx();
    const out = { ...data };
    if (spec.paths) {
      if (Array.isArray(out.models)) out.models = out.models.map((m) => (m && typeof m === 'object' ? { ...m } : m));
      spec.paths(out, (p) => (to === 'stored' ? StoredPath.toStored(p, ctx) : StoredPath.toAbs(p, ctx)));
    }
    if (to === 'stored') for (const k of spec.records || []) if (out[k]) out[k] = StoredPath.record(out[k], ctx);
    return out;
  }

  // ------------------------------------------------------------ libraries
  // The workspace's own libraries (icd.json), then the default libraries: analogLib, vaLib, and the device and
  // standard-cell libraries of the workspace's PDKs (techs()). refs: false = the workspace's own libraries only
  // (the destinations for new cells). all: the PDK libraries of every technology, so that lib() still resolves a
  // device of a PDK the workspace does not list (an existing design opens, draws and netlists as before).
  libs({ refs = true, all = false } = {}) {
    const out = [];
    for (const e of this.data.libraries) {
      const path = e.path === '' ? this.dir : this.abs(e.path);   // '': the workspace folder itself (older files)
      const meta = Host.fs.readJSON(Host.path.join(path, 'lib.json')) || {};
      out.push({ name: e.name, path, tech: meta.tech || null, readOnly: !!e.readOnly, ref: false, missing: !Host.fs.exists(path) });
    }
    if (!refs) return out;
    const ref = Tech.referenceLibs(all ? null : this.techs(out));
    // built-in libraries shipped with ICDesigner (vaLib): on disk in the app folder, read-only, in every workspace
    // beside analogLib, unless the workspace has a library of the same name
    const builtin = Workspace.builtinLibs().filter((b) => !out.some((l) => l.name === b.name));
    return [...out, ...ref.filter((l) => l.kind === 'analog'), ...builtin, ...ref.filter((l) => l.kind !== 'analog')];
  }
  // the PDKs of the workspace (ids in Tech.list() order): the one of its folder (a .pdk file in it or a parent) and
  // those of its libraries; none of either: all. own: the result of libs({ refs: false }) when the caller has it.
  techs(own = null) {
    const ids = new Set([this.folderTech(), ...(own || this.libs({ refs: false })).map((l) => l.tech)]);
    const all = Tech.list().map((t) => t.id);
    const out = all.filter((id) => ids.has(id));
    return out.length ? out : all;
  }
  // the PDK named by the .pdk file of the workspace folder or a parent, or null. Read once per cache generation
  // (Refresh and db-changed clear the cache).
  folderTech() {
    if (!this.cache.has('pdk:')) this.cache.set('pdk:', Tech.techOfFolder(this.dir));
    return this.cache.get('pdk:');
  }
  // vaLib: Verilog-A blocks tied to circuits (state on nodes), for VACASK (and ngspice through OpenVAF)
  static builtinLibs() {
    const app = Host.launch && Host.launch.appDir;
    if (!app) return [];
    const path = Host.path.join(app, 'libs', 'vaLib');
    return Host.fs.exists(Host.path.join(path, 'lib.json')) ? [{ name: 'vaLib', path, tech: null, readOnly: true, ref: false, builtin: true, missing: false }] : [];
  }
  lib(name) { return this.libs({ all: true }).find((l) => l.name === name) || null; }
  techOf(libName) { const l = this.lib(libName); return l ? l.tech : null; }
  createLib(name, tech, path) {
    if (!NAME_RE.test(name)) return 'Library names start with a letter and use letters, digits and _.';
    if (this.lib(name)) return `A library named ${name} exists.`;
    const dir = path || this.defaultLibPath(name, tech);
    if (Host.fs.exists(Host.path.join(dir, 'lib.json'))) return `${dir} is already a library (use Attach).`;
    const err = Host.fs.mkdir(dir) || Host.fs.writeJSON(Host.path.join(dir, 'lib.json'), { name, tech, created: new Date().toISOString() });
    if (err) return err;
    this.data.libraries.push({ name, path: this.rel(dir) });
    return this.save();
  }
  // libraries go in <workspace>/<SKY130|IHP130>/<name> when the workspace holds the folder of that PDK (a workspace
  // in a Design folder above the PDK folders, an older setup), else in <workspace>/<name>
  defaultLibPath(name, tech) {
    const t = Tech.get(tech);
    const sub = t ? Host.path.join(this.dir, t.folder) : null;
    if (sub && Host.fs.exists(sub)) return Host.path.join(sub, name);
    return Host.path.join(this.dir, name);
  }
  attachLib(dir, name = null) {
    const meta = Host.fs.readJSON(Host.path.join(dir, 'lib.json'));
    if (!meta) return `${dir} has no lib.json.`;
    const n = name || meta.name || Host.path.basename(dir);
    if (this.lib(n)) return `A library named ${n} exists.`;
    this.data.libraries.push({ name: n, path: this.rel(dir) });
    return this.save();
  }
  detachLib(name) {
    this.data.libraries = this.data.libraries.filter((l) => l.name !== name);
    return this.save();
  }
  setLibTech(name, tech) {
    const l = this.lib(name);
    if (!l || l.ref) return 'not a workspace library';
    const meta = Host.fs.readJSON(Host.path.join(l.path, 'lib.json')) || { name };
    meta.tech = tech;
    return Host.fs.writeJSON(Host.path.join(l.path, 'lib.json'), meta);
  }

  // ------------------------------------------------------------ cells and views
  cells(libName) {
    const l = this.lib(libName);
    if (!l) return [];
    if (l.ref) {
      if (l.kind === 'stdcells') return [...Tech.stdcells(l.tech).cells.keys()].sort();
      return Tech.deviceCells(libName);
    }
    return Host.fs.list(l.path).filter((e) => e.isDir && !e.name.startsWith('.') && NAME_RE.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b));
  }
  views(libName, cell) {
    const l = this.lib(libName);
    if (!l) return [];
    if (l.ref) {
      if (l.kind === 'stdcells') return [{ name: 'symbol', type: 'symbol' }, { name: 'layout', type: 'layout' }];
      const d = Tech.device(libName, cell);
      const v = [];
      if (d && d.sym) v.push({ name: 'symbol', type: 'symbol' });
      if (d && d.layout) v.push({ name: 'layout', type: 'layout' });
      return v;
    }
    const dir = Host.path.join(l.path, cell);
    const out = [];
    for (const e of Host.fs.list(dir)) {
      if (!e.isDir || e.name.startsWith('.')) continue;
      const type = this.viewTypeAt(Host.path.join(dir, e.name));
      if (type) out.push({ name: e.name, type });
    }
    const order = (t) => VIEW_TYPES.indexOf(t);
    return out.sort((a, b) => order(a.type) - order(b.type) || a.name.localeCompare(b.name));
  }
  viewTypeAt(dir) {
    for (const t of VIEW_TYPES) if (Host.fs.exists(Host.path.join(dir, t + '.json'))) return t;
    return null;
  }
  viewDir(lib, cell, view) { const l = this.lib(lib); return l && !l.ref ? Host.path.join(l.path, cell, view) : null; }
  viewType(lib, cell, view) {
    const v = this.views(lib, cell).find((x) => x.name === view);
    return v ? v.type : null;
  }
  viewFile(lib, cell, view) {
    const dir = this.viewDir(lib, cell, view);
    if (!dir) return null;
    const t = this.viewTypeAt(dir);
    return t ? Host.path.join(dir, t + '.json') : null;
  }
  hasView(lib, cell, view) { return this.views(lib, cell).some((v) => v.name === view); }

  // cellview data (parsed JSON, cached by mtime), its path fields absolute (PATH_FIELDS; resolved under the PDK root
  // in use, which is part of the cache key of a view that has such paths). Callers must not modify the result.
  read(lib, cell, view) {
    const f = this.viewFile(lib, cell, view);
    if (!f) return null;
    const st = Host.fs.stat(f);
    const key = f;
    const type = Host.path.basename(f, '.json');
    const root = PATH_FIELDS[type] && PATH_FIELDS[type].paths ? Workspace.pdkRoot() : null;
    const c = this.cache.get(key);
    if (c && st && c.mtime === st.mtime && c.root === root) return c.data;
    const raw = Host.fs.readJSON(f);
    const data = raw ? this.convertPaths(type, raw, 'abs') : raw;
    if (data) this.cache.set(key, { mtime: st ? st.mtime : 0, root, data });
    return data;
  }
  mtime(lib, cell, view) { const f = this.viewFile(lib, cell, view); const s = f && Host.fs.stat(f); return s ? s.mtime : 0; }
  write(lib, cell, view, type, data) {
    const l = this.lib(lib);
    if (!l || l.ref) return `${lib} is read-only.`;
    if (l.readOnly) return `${lib} is attached read-only.`;
    const dir = Host.path.join(l.path, cell, view);
    const f = Host.path.join(dir, type + '.json');
    // a view has one type: remove files of other types
    for (const t of VIEW_TYPES) if (t !== type && Host.fs.exists(Host.path.join(dir, t + '.json'))) return `View ${view} is a ${t} view.`;
    data.type = type;
    data.version = data.version || 1;
    const err = Host.fs.writeJSON(f, this.convertPaths(type, data, 'stored'));
    this.cache.delete(f);
    if (!err) Host.sendTo('*', 'db-changed', { lib, cell, view, type });
    return err;
  }
  createCell(lib, cell) {
    const l = this.lib(lib);
    if (!l || l.ref || l.readOnly) return `${lib} is read-only.`;
    if (!NAME_RE.test(cell)) return 'Cell names start with a letter and use letters, digits and _.';
    return Host.fs.mkdir(Host.path.join(l.path, cell));
  }
  createView(lib, cell, view, type, data = null, text = null) {
    if (!VIEW_RE.test(view)) return 'View names start with a letter and use letters, digits, _ . -';
    if (this.hasView(lib, cell, view)) return `${lib} ${cell} ${view} exists.`;
    const e = this.createCell(lib, cell);
    if (e) return e;
    // a Verilog-A or Verilog view gets its source first, so that the view is complete when db-changed goes out
    const lang = HDL()[type];
    if (lang) {
      const l = this.lib(lib);
      const e2 = Host.fs.writeText(Host.path.join(l.path, cell, view, lang.SRC), text != null ? text : lang.template(cell));
      if (e2) return e2;
    }
    return this.write(lib, cell, view, type, data || Workspace.emptyView(type));
  }
  static emptyView(type) {
    switch (type) {
      case 'schematic': return { instances: [], wires: [], pins: [], labels: [], notes: [] };
      case 'symbol': return { shapes: [], pins: [], labels: [{ kind: 'name', x: -40, y: 40, anchor: 'start' }, { kind: 'cell', x: 0, y: 0, anchor: 'middle' }] };
      case 'layout': return { dbu: 0.001, shapes: [], instances: [], pins: [] };
      // the view list: Netlist.DEFAULT_VIEW_LIST (netlist.js is not loaded in every page)
      case 'config': return { top: null, viewList: ['schematic', 'em_model', 'veriloga', 'verilog', 'symbol'], cellBindings: {}, instBindings: {}, extraction: { parasitics: 'none' } };
      case 'veriloga': return { module: null };
      case 'verilog': return { module: null };
      case 'ana': return {};
      default: return {};
    }
  }
  async deleteView(lib, cell, view) {
    const d = this.viewDir(lib, cell, view);
    if (!d || this.lib(lib).readOnly) return 'read-only';
    const e = await Host.trash(d);
    Host.sendTo('*', 'db-changed', { lib, cell, view, op: 'delete' });
    return e;
  }
  async deleteCell(lib, cell) {
    const l = this.lib(lib);
    if (!l || l.ref || l.readOnly) return 'read-only';
    const e = await Host.trash(Host.path.join(l.path, cell));
    Host.sendTo('*', 'db-changed', { lib, cell, op: 'delete' });
    return e;
  }
  copyCell(lib, cell, toLib, toCell) {
    const a = this.lib(lib), b = this.lib(toLib);
    if (!a || a.ref || !b || b.ref) return 'Only workspace libraries can be copied from and to.';
    if (b.readOnly) return `${toLib} is read-only.`;
    if (!NAME_RE.test(toCell)) return 'invalid cell name';
    const dst = Host.path.join(b.path, toCell);
    if (Host.fs.exists(dst)) return `${toLib} ${toCell} exists.`;
    const e = Host.fs.copyDir(Host.path.join(a.path, cell), dst);
    if (!e && (lib !== toLib || cell !== toCell)) this.renameRefs(toLib, toCell, lib, cell, toLib, toCell);
    Host.sendTo('*', 'db-changed', { lib: toLib, cell: toCell, op: 'copy' });
    return e;
  }
  renameCell(lib, cell, newName) {
    const l = this.lib(lib);
    if (!l || l.ref || l.readOnly) return 'read-only';
    if (!NAME_RE.test(newName)) return 'invalid cell name';
    const e = Host.fs.rename(Host.path.join(l.path, cell), Host.path.join(l.path, newName));
    if (!e) {
      // instances of the cell in this library follow the new name
      for (const c of this.cells(lib)) this.renameRefs(lib, c, lib, cell, lib, newName);
    }
    Host.sendTo('*', 'db-changed', { lib, cell: newName, op: 'rename' });
    return e;
  }
  copyView(lib, cell, view, toView) {
    const d = this.viewDir(lib, cell, view);
    if (!d || this.lib(lib).readOnly) return 'read-only';
    if (!VIEW_RE.test(toView) || this.hasView(lib, cell, toView)) return 'invalid or existing view name';
    const e = Host.fs.copyDir(d, Host.path.join(Host.path.dirname(d), toView));
    Host.sendTo('*', 'db-changed', { lib, cell, view: toView, op: 'copy' });
    return e;
  }
  // in cell (inLib, inCell): references to (oldLib, oldCell) -> (newLib, newCell)
  renameRefs(inLib, inCell, oldLib, oldCell, newLib, newCell) {
    for (const v of this.views(inLib, inCell)) {
      if (v.type !== 'schematic' && v.type !== 'layout') continue;
      const f = this.viewFile(inLib, inCell, v.name);
      const d = Host.fs.readJSON(f);
      if (!d) continue;
      let changed = false;
      for (const i of d.instances || []) {
        if (i.lib === oldLib && i.cell === oldCell) { i.lib = newLib; i.cell = newCell; changed = true; }
      }
      if (changed) { Host.fs.writeJSON(f, d); this.cache.delete(f); }
    }
  }

  // ------------------------------------------------------------ symbols, devices
  // the symbol of a cell: device or stdcell symbol for reference libraries, else the 'symbol' view
  symbol(lib, cell, view = 'symbol') {
    const l = this.lib(lib);
    if (!l) return null;
    if (l.ref) {
      if (l.kind === 'stdcells') return Tech.stdcellSymbol(l.tech, cell);
      return Tech.deviceSymbol(Tech.device(lib, cell));
    }
    const d = this.read(lib, cell, view);
    if (!d) return null;
    if (!d.bbox) Symbols.finish(d);
    return d;
  }
  device(lib, cell) { return Tech.device(lib, cell); }

  // ------------------------------------------------------------ Verilog-A and Verilog views
  hdlLang(type) { return HDL()[type] || null; }
  hdlSource(lib, cell, view) {
    const lang = this.hdlLang(this.viewType(lib, cell, view));
    const f = lang && lang.srcFile(this, lib, cell, view);
    return f ? Host.fs.readText(f) : null;
  }
  writeHdlSource(lib, cell, view, text, meta = null) {
    const l = this.lib(lib);
    if (!l || l.ref) return `${lib} is read-only.`;
    if (l.readOnly) return `${lib} is attached read-only.`;
    const type = this.viewType(lib, cell, view);
    const lang = this.hdlLang(type);
    if (!lang) return `${lib} ${cell} ${view} is not a Verilog-A or Verilog view`;
    const f = lang.srcFile(this, lib, cell, view);
    const e = Host.fs.writeText(f, text);
    if (e) return e;
    this.cache.delete('hdl:' + f);
    // <type>.json is rewritten too: it carries the module choice and tells the other windows (db-changed)
    return this.write(lib, cell, view, type, { ...(this.read(lib, cell, view) || {}), ...(meta || {}) });
  }
  // parsed text view: { type, src, modules, module (the one used), errors, osdi (Verilog-A) }, cached by mtime
  hdlInfo(lib, cell, view) {
    const type = this.viewType(lib, cell, view);
    const lang = this.hdlLang(type);
    if (!lang) return null;
    const f = lang.srcFile(this, lib, cell, view);
    const meta = this.read(lib, cell, view) || {};
    const st = Host.fs.stat(f);
    const key = 'hdl:' + f;
    const c = this.cache.get(key);
    if (c && st && c.mtime === st.mtime && c.chosen === (meta.module || null)) return c.data;
    const text = Host.fs.readText(f);
    const parsed = text == null ? { modules: [], errors: [{ msg: `cannot read ${f}`, line: 1 }] } : lang.parse(text);
    const module = lang.pickModule(parsed, meta.module, cell);
    const data = { type, src: f, modules: parsed.modules, module, errors: parsed.errors,
      osdi: module && type === 'veriloga' ? VerilogA.osdiFile(this, lib, cell, view, module.name) : null };
    this.cache.set(key, { mtime: st ? st.mtime : 0, chosen: meta.module || null, data });
    return data;
  }
  vaInfo(lib, cell, view) { const i = this.hdlInfo(lib, cell, view); return i && i.type === 'veriloga' ? i : null; }
  vlInfo(lib, cell, view) { const i = this.hdlInfo(lib, cell, view); return i && i.type === 'verilog' ? i : null; }
  vaSource(lib, cell, view) { return this.hdlSource(lib, cell, view); }
  writeVaSource(lib, cell, view, text, meta = null) { return this.writeHdlSource(lib, cell, view, text, meta); }
  // the view of a type of a cell (the one named like the type, else the first), or null
  hdlView(lib, cell, type) {
    const l = this.lib(lib);
    if (!l || l.ref) return null;
    const vs = this.views(lib, cell).filter((v) => v.type === type);
    return (vs.find((v) => v.name === type) || vs[0] || {}).name || null;
  }
  vaView(lib, cell) { return this.hdlView(lib, cell, 'veriloga'); }
  // instance parameters of a cell: those of its Verilog-A module, of its Verilog module (with the bridge
  // parameters ms.*), else []. [{ n, def, label, kind: 'veriloga'|'verilog'|'bridge' }]
  cellParams(lib, cell) {
    const out = [];
    const seen = new Set();
    const add = (p) => { if (!seen.has(p.n)) { seen.add(p.n); out.push(p); } };
    const va = this.vaView(lib, cell);
    const ia = va ? this.hdlInfo(lib, cell, va) : null;
    if (ia && ia.module) for (const p of ia.module.params) if (p.type !== 'array') add({ n: p.n, def: p.def, label: p.n, range: p.range, type: p.type, kind: 'veriloga' });
    const vl = this.hdlView(lib, cell, 'verilog');
    const il = vl ? this.hdlInfo(lib, cell, vl) : null;
    if (il && il.module) {
      for (const p of il.module.params) if (!p.local) add({ n: p.n, def: p.def, label: p.n, kind: 'verilog' });
      for (const p of VerilogD.bridgeParams((Tech.get(this.techOf(lib)) || { vdd: 1.8 }).vdd)) add({ ...p, kind: 'bridge' });
    }
    return out;
  }
  // (re)generate the symbol view of a cell from its Verilog-A or Verilog module
  hdlSymbol(lib, cell, view) {
    const info = this.hdlInfo(lib, cell, view);
    if (!info || !info.module) return 'no module in the source';
    if (!info.module.ports.length) return `module ${info.module.name} has no ports`;
    const d = this.hdlLang(info.type).symbolData(info.module, cell);
    let n = 0;
    const id = (p) => p + Date.now().toString(36) + (n++).toString(36);
    return this.write(lib, cell, 'symbol', 'symbol', Symbols.finish({ shapes: d.shapes.map((s) => ({ id: id('s'), ...s })), pins: d.pins.map((p) => ({ id: id('p'), ...p })), labels: d.labels.map((l) => ({ id: id('b'), ...l })) }));
  }
  vaSymbol(lib, cell, view) { return this.hdlSymbol(lib, cell, view); }
  isStdcell(lib) { const l = this.lib(lib); return !!(l && l.ref && l.kind === 'stdcells'); }

  // all cells of the workspace that instantiate (lib, cell) in a schematic
  usages(lib, cell) {
    const out = [];
    for (const l of this.libs({ refs: false })) {
      for (const c of this.cells(l.name)) {
        for (const v of this.views(l.name, c)) {
          if (v.type !== 'schematic') continue;
          const d = this.read(l.name, c, v.name);
          if (d && (d.instances || []).some((i) => i.lib === lib && i.cell === cell)) out.push({ lib: l.name, cell: c, view: v.name });
        }
      }
    }
    return out;
  }
}

if (typeof module !== 'undefined') module.exports = { Workspace, StoredPath, PATH_FIELDS, VIEW_TYPES, NAME_RE };
