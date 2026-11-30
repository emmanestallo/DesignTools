'use strict';
/* global Host, Tech, LayoutDB, Netlist, EM */
// Tool flows run through flow/icd_flow.py: device generation, DRC, LVS and extraction.
// Results of DRC/LVS go to <workspace>/verify/<lib>/<cell>/<drc|lvs>/. EM simulation (Flow.em) runs
// flow/em/icd_openems.py under the openEMS Python; results in <workspace>/em/<lib>/<cell>/<view>/.

const Flow = {
  pyScript() { return Host.path.join(Host.launch.flow, 'icd_flow.py'); },

  // run one icd_flow.py job; onLine gets the tool output; resolves the result object
  async job(ws, cmd, techId, payload, onLine = null, work = null) {
    const t = Host.tools();
    const dir = work || Host.path.join(ws.dir, '.icd_cache', 'jobs', `${cmd}_${Date.now()}`);
    Host.fs.mkdir(dir);
    const job = { cmd, tech: techId, pdk_root: t.pdkRoot, tools: t.tools, work: dir, ...payload };
    const jf = Host.path.join(dir, 'job.json');
    Host.fs.writeJSON(jf, job);
    let res = null;
    const r = await Host.proc.run({ cmd: t.tools.python3 || 'python3', args: [this.pyScript(), jf], cwd: dir, timeout: 7200 }, (line) => {
      if (line.startsWith('##ICD ')) { try { res = JSON.parse(line.slice(6)); } catch { /* ignore */ } } else if (onLine) onLine(line);
    });
    if (!res) res = { ok: false, error: `flow exited with code ${r.code}${r.stderr ? ': ' + r.stderr.slice(-400) : ''}` };
    res.work = dir;
    return res;
  },

  // generate the device layouts that are missing; pcs: from LayoutDB.pcellOf
  // key -> promise of a generation in progress (a second caller waits for it)
  pending: new Map(),
  async ensurePcells(ws, pcs, onLine = null) {
    const all = { ok: true, done: {}, errors: {} };
    const waits = new Set();
    const todo = [];
    for (const p of pcs) {
      if (!p || p.error || Host.fs.exists(p.gds) || todo.some((x) => x.key === p.key)) continue;
      if (this.pending.has(p.key)) waits.add(this.pending.get(p.key)); else todo.push(p);
    }
    const byTech = new Map();
    for (const p of todo) { if (!byTech.has(p.tech)) byTech.set(p.tech, []); byTech.get(p.tech).push(p); }
    for (const [techId, list] of byTech) {
      Host.fs.mkdir(LayoutDB.pcellDir(ws, techId));
      const jobs = list.map((p) => (p.gen.gen === 'magic'
        ? { gen: 'magic', type: p.gen.type, params: p.gparams, cell: p.cellName, gds: p.gds }
        : { gen: 'klayout', pcell: p.gen.pcell, params: p.gparams, cell: p.cellName, gds: p.gds }));
      const run = this.job(ws, 'pcell', techId, { jobs }, onLine, Host.path.join(ws.dir, '.icd_cache', 'jobs', `pcell_${techId}_${Date.now()}`));
      for (const p of list) this.pending.set(p.key, run);
      waits.add(run.then((r) => {
        for (const p of list) this.pending.delete(p.key);
        Object.assign(all.done, r.done || {});
        Object.assign(all.errors, r.errors || {});
        if (!r.ok) all.ok = false;
        if (r.error) all.errors['*'] = r.error;
        return r;
      }));
    }
    const res = await Promise.all([...waits]);
    for (const r of res) if (r && r.ok === false) all.ok = false;
    for (const p of pcs) if (p && !p.error && !Host.fs.exists(p.gds)) { all.ok = false; all.errors[p.key] = all.errors[p.key] || 'not generated'; }
    return all;
  },

  verifyDir(ws, lib, cell, kind) { return Host.path.join(ws.dir, 'verify', lib, cell, kind); },

  // export the layout (generating missing devices first)
  async export(ws, lib, cell, view, outPath, onLine = null, data = null) {
    const missing = LayoutDB.missingPcells(ws, lib, cell, view, new Set(), data);
    if (missing.length) {
      if (onLine) onLine(`generating ${missing.length} device layouts…`);
      const r = await this.ensurePcells(ws, missing, onLine);
      if (!r.ok) return { ok: false, errors: Object.entries(r.errors).map(([k, v]) => `${k}: ${v}`) };
    }
    return LayoutDB.exportGds(ws, lib, cell, view, outPath, { data });
  },

  async drc(ws, lib, cell, view, { engines = null, onLine = null, data = null } = {}) {
    const techId = ws.techOf(lib);
    const dir = this.verifyDir(ws, lib, cell, 'drc');
    Host.fs.rm(dir); Host.fs.mkdir(dir);
    const gds = Host.path.join(dir, cell + '.gds');
    const ex = await this.export(ws, lib, cell, view, gds, onLine, data);
    if (!ex.ok) return { ok: false, error: 'GDS export: ' + ex.errors.join('; ') };
    const eng = engines || (techId === 'sky130A' ? ['klayout', 'magic'] : ['klayout']);
    const r = await this.job(ws, 'drc', techId, { gds, top: cell, engines: eng, threads: 4, run_mode: 'deep' }, onLine, dir);
    r.markers = {};
    for (const [k, e] of Object.entries(r.engines || {})) if (e.json) r.markers[k] = Host.fs.readJSON(e.json);
    r.gds = gds;
    return r;
  },

  // LVS of the layout against a schematic view of the same cell
  async lvs(ws, lib, cell, view, schView = 'schematic', { onLine = null, data = null, vars = {} } = {}) {
    const techId = ws.techOf(lib);
    const dir = this.verifyDir(ws, lib, cell, 'lvs');
    Host.fs.rm(dir); Host.fs.mkdir(dir);
    if (!ws.hasView(lib, cell, schView)) return { ok: false, error: `${cell} has no ${schView} view` };
    const nl = Netlist.build(ws, { lib, cell, view: schView }, { mode: 'lvs', top: 'subckt', vars, viewList: Netlist.LVS_VIEW_LIST });
    if (nl.errors.length) return { ok: false, error: 'schematic netlist: ' + nl.errors.join('; ') };
    const net = Host.path.join(dir, cell + (techId === 'sky130A' ? '.spice' : '.cir'));
    Host.fs.writeText(net, Netlist.lvsDeck(ws, { lib, cell, view: schView }, nl, techId));
    const gds = Host.path.join(dir, cell + '.gds');
    const ex = await this.export(ws, lib, cell, view, gds, onLine, data);
    if (!ex.ok) return { ok: false, error: 'GDS export: ' + ex.errors.join('; ') };
    const extra = techId === 'sky130A' && nl.stdcellsUsed.size ? [Tech.get(techId).stdcell().spice] : [];
    const r = await this.job(ws, 'lvs', techId, { gds, top: cell, netlist: net, extra_spice: extra, run_mode: 'flat' }, onLine, dir);
    r.netlist = net;
    r.warnings = nl.warnings;
    return r;
  },

  // version of the extraction recipes in icd_flow.py: a cached netlist from another version is extracted again
  // (2: IHP with parasitic capacitance through Magic; before, IHP '_c' caches held KLayout's devices only;
  // 3: IHP "devices only" names the ports by the top cell's labels, not by the joined labels of flattened subcells;
  // IHP with parasitic capacitance ties floating conductors to ground through 1 TOhm;
  // 4: IHP top-level nets named by the top cell's labels by position (a net with sub-cell labels only stays internal),
  // bent poly resistors with the PCell's leg length;
  // 5: IHP MOSFETs with their finger count ng and the diffusion of each net; inductors and black-box cells as calls of
  // their model views; the MOS varactor kept from KLayout on the Magic path; dummy poly resistors left out; warning texts;
  // 6: black-box cells: wiring on a conductor with one pin reaches that pin, wiring on other black-box metal is refused)
  extractVersion: 6,
  // the black boxes of an extraction (icd_flow.py job fields), from the layout hierarchy and the extraction settings
  // ext = { inductorView (default em_model), blackboxes: [{ lib, cell, view }] }:
  //   inductor_models: { <GDS cell>: model } for each layout cell with a PDK inductor (inductor2, inductor3) whose
  //                    inductorView exists; blackboxes: { <GDS cell>: model + abstract (its layout pins) }
  //   model = { file (SPICE subcircuit of the view, written into dir), subckt, pins (port names in order), lib, cell, view }
  // names: 'lib/cell/view' -> GDS cell name (LayoutDB.exportGds). Returns { job, errors }.
  blackboxJob(ws, lib, cell, view, ext, names, dir) {
    const errors = [];
    const indView = (ext && ext.inductorView) || 'em_model';
    const bbs = (ext && Array.isArray(ext.blackboxes)) ? ext.blackboxes : [];
    const job = { inductor_models: {}, blackboxes: {} };
    const model = (l, c, v) => {
      if (!ws.hasView(l, c, v)) return null;
      const t = ws.viewType(l, c, v);
      if (t !== 'schematic') { errors.push(`${l} ${c} ${v}: a black box needs a schematic-type view (an EM model or a schematic), not ${t}`); return null; }
      const nl = Netlist.build(ws, { lib: l, cell: c, view: v }, { mode: 'sim', top: 'subckt', sim: 'ngspice' });
      if (nl.errors.length) { errors.push(`${l} ${c} ${v}: ${nl.errors.join('; ')}`); return null; }
      const text = nl.subckts.join('\n');
      const m = /^\.subckt\s+(\S+)/im.exec(nl.subckts[nl.subckts.length - 1] || '');
      if (!m) { errors.push(`${l} ${c} ${v}: no subcircuit`); return null; }
      const file = Host.path.join(dir, `bb_${l}_${c}_${v}.cir`.replace(/[^A-Za-z0-9_.-]/g, '_'));
      Host.fs.writeText(file, `* ${l} ${c} ${v}: black-box model for the extraction (ICDesigner)\n${text}\n`);
      return { file, subckt: m[1], pins: nl.topPorts, lib: l, cell: c, view: v };
    };
    const bbKeys = new Set(bbs.map((b) => `${b.lib}/${b.cell}`));
    // inductors: the layout cells of the hierarchy that hold one (not inside a black-box cell)
    const seen = new Set();
    const walk = (l, c, v, depth) => {
      const k = `${l}/${c}/${v}`;
      if (seen.has(k) || depth > 40) return;
      seen.add(k);
      const d = ws.read(l, c, v);
      if (!d) return;
      let hasInd = false;
      for (const i of d.instances || []) {
        const dev = Tech.device(i.lib, i.cell);
        if (dev) { if (dev.model === 'inductor2' || dev.model === 'inductor3') hasInd = true; continue; }
        if (ws.isStdcell(i.lib) || bbKeys.has(`${i.lib}/${i.cell}`)) continue;
        walk(i.lib, i.cell, i.view || 'layout', depth + 1);
      }
      if (hasInd && names[k]) {
        const mdl = model(l, c, indView);
        if (mdl) job.inductor_models[names[k]] = mdl;
      }
    };
    walk(lib, cell, view, 0);
    for (const b of bbs) {
      const lv = Object.keys(names).find((k) => k.startsWith(`${b.lib}/${b.cell}/`));
      if (!lv) { errors.push(`black box ${b.lib} ${b.cell}: not in the layout of ${cell}`); continue; }
      if (lv === `${lib}/${cell}/${view}`) { errors.push(`black box ${b.cell}: the extracted cell itself cannot be a black box`); continue; }
      const d = ws.read(...lv.split('/'));
      const techId = ws.techOf(b.lib);
      const abstract = [];
      for (const p of (d && d.pins) || []) {
        const met = Tech.metal(techId, p.metal);
        if (!met) { errors.push(`black box ${b.cell}: pin ${p.name} on unknown layer ${p.metal}`); continue; }
        const [x1, y1, x2, y2] = p.b;
        abstract.push({ name: p.name, layer: met.d, text: met.text, box: [Math.min(x1, x2) / 1000, Math.min(y1, y2) / 1000, Math.max(x1, x2) / 1000, Math.max(y1, y2) / 1000] });
      }
      if (!abstract.length) { errors.push(`black box ${b.cell}: its layout has no pins (the black box connects through its layout pins)`); continue; }
      const mdl = model(b.lib, b.cell, b.view || 'em_model');
      if (!mdl) { if (!errors.length) errors.push(`black box ${b.cell}: no view ${b.view || 'em_model'}`); continue; }
      job.blackboxes[names[lv]] = { ...mdl, abstract };
    }
    return { job, errors };
  },
  // netlist of the layout for simulation (cached while the layout, its devices, its black-box models and the extraction
  // settings are unchanged). extraction: the config's settings ({ inductorView, blackboxes }, see blackboxJob).
  async extractForSim(ws, lib, cell, view, { parasitics = 'none', log = null, extraction = null } = {}) {
    const techId = ws.techOf(lib);
    const dir = Host.path.join(ws.dir, '.icd_cache', 'extract', lib, cell, view + '_' + parasitics);
    const out = Host.path.join(dir, cell + (techId === 'sky130A' ? '.spice' : '.cir'));
    const stamp = Host.path.join(dir, 'stamp.json');
    const ext = { inductorView: (extraction && extraction.inductorView) || 'em_model', blackboxes: (extraction && extraction.blackboxes) || [] };
    const key = JSON.stringify(ext);
    const lt = this.layoutStamp(ws, lib, cell, view);
    // the cache: same recipe, settings, layout and model views (and a model view that has since appeared, for an
    // inductor that had none, is caught by the layout's time only when the extraction failed: failures are not cached)
    const prev = Host.fs.readJSON(stamp);
    const modelTime = (list) => Math.max(0, ...(list || []).map((m) => (ws.hasView(m.lib, m.cell, m.view) ? ws.mtime(m.lib, m.cell, m.view) || 0 : -1)));
    // (a cache copied with a moved workspace names the old folder in rec.file: extracted again)
    if (prev && prev.v === this.extractVersion && prev.key === key && prev.rec && prev.rec.file === out && Host.fs.exists(out)
      && prev.mtime === Math.max(lt, modelTime(prev.models))) return prev.rec;
    Host.fs.mkdir(dir);
    const gds = Host.path.join(dir, cell + '.gds');
    const ex = await this.export(ws, lib, cell, view, gds, log);
    if (!ex.ok) return { ok: false, error: 'GDS export: ' + ex.errors.join('; ') };
    const bb = techId === 'sky130A' ? { job: {}, errors: [] } : this.blackboxJob(ws, lib, cell, view, ext, ex.names || {}, dir);
    if (bb.errors.length) return { ok: false, error: 'black boxes: ' + bb.errors.join('; ') };
    const models = [...Object.values(bb.job.inductor_models || {}), ...Object.values(bb.job.blackboxes || {})].map((m) => ({ lib: m.lib, cell: m.cell, view: m.view }));
    const r = await this.job(ws, 'extract', techId, { gds, top: cell, out, parasitics, ...bb.job }, log, dir);
    if (r.ok) Host.fs.writeJSON(stamp, { v: this.extractVersion, mtime: Math.max(lt, modelTime(models)), key, models, rec: r });
    return r;
  },
  // ------------------------------------------------------------ EM simulation (openEMS, src/shared/em.js)
  // Results go to <workspace>/em/<lib>/<cell>/<view>/: <cell>.gds (export), model.gds (what the solver sees), mesh.json,
  // <cell>.s<N>p, result.json, em_mesh.log and em_run.log (the runner's output per mode: a mesh keeps the run's log),
  // sim/ (openEMS data per excitation); the files of the last Create Model (model.json,
  // <cell>_model.s<N>p, <cell>_model.cir, see emClean) survive a run.
  emDir(ws, lib, cell, view) { return Host.path.join(ws.dir, 'em', lib, cell, view); },
  emScript() { return Host.path.join(Host.launch.flow, 'em', 'icd_openems.py'); },
  // before a run: everything in the EM folder goes except the record of the last Create Model (model.json,
  // <cell>_model.s<N>p, <cell>_model.cir), so that a model fitted to an earlier result stays recognizable as such.
  // Returns the names kept.
  emClean(dir, cell) {
    const keep = new RegExp(`^(model\\.json|${String(cell).replace(/[^A-Za-z0-9_]/g, '\\$&')}_model\\.(s\\d+p|cir))$`);
    const kept = [];
    for (const e of Host.fs.list(dir)) {
      if (!e.isDir && keep.test(e.name)) kept.push(e.name);
      else Host.fs.rm(Host.path.join(dir, e.name));
    }
    return kept.sort();
  },
  // [{ name, path, dir }]: the PDK's stackup files, parameterized (latest) first, then legacy, by name within each
  emStackups(techId) {
    const t = Tech.get(techId);
    if (!t || !t.em) return [];
    const out = [], seen = new Set();
    for (const d of t.em.stackupDirs()) {
      const names = Host.fs.list(d).filter((e) => !e.isDir && /\.xml$/i.test(e.name)).map((e) => e.name).sort();
      for (const n of names) if (!seen.has(n)) { seen.add(n); out.push({ name: n, path: Host.path.join(d, n), dir: d }); }
    }
    return out;
  },
  // parsed stackup ({ layers, byName, name, path }) or null
  emStackup(techId, name) {
    const s = this.emStackups(techId).find((x) => x.name === name);
    const text = s ? Host.fs.readText(s.path) : null;
    return text == null ? null : { ...EM.parseStackup(text), name: s.name, path: s.path };
  },
  // hash of the exported layout (without the GDS dates) and of what in the setup and ports decides the result; a
  // result whose stamp differs from the current one is stale
  emStampOf(u8, setup, ports) { return LayoutDB.hash(EM.gdsDigest(u8) + '|' + EM.stampText(setup, ports)); },
  async emStamp(ws, lib, cell, view, setup, ports, data = null) {
    const tmp = Host.path.join(ws.dir, '.icd_cache', 'em_stamp', `${lib}__${cell}__${view}.gds`);
    const ex = await this.export(ws, lib, cell, view, tmp, null, data);
    const u8 = ex.ok ? Host.fs.readBinary(tmp) : null;
    Host.fs.rm(tmp);
    return u8 ? this.emStampOf(u8, setup, ports) : null;
  },
  // mode 'mesh': model and mesh only (seconds); 'run': the S-parameters (one solve per port, minutes to hours).
  // onProgress gets the runner's events ({ event: 'excitation', k, of, port }, { event: 'excitation_end', k, of, port,
  // timesteps, converged, energyDb, reason }) and the solver's progress ({ event: 'progress', timestep, energyDb, speed,
  // energy, elapsed, secPerTs }); onLine the other output lines; onStart the
  // process id (Host.proc.kill(id) cancels: the runner and the solver stop at once). python: the runner's Python
  // instead of the tool setting. Resolves the runner's result plus { dir, snp, mesh (mesh.json content) }; a job refused
  // by the gap check carries gap ({ layer, gap, geff (the effective gap: any cell up to geff resolves the gap where the
  // mesh cells are no larger than the cell), angle, cell, at, p1, p2 µm, port, level }).
  async em(ws, lib, cell, view, { setup, ports, mode = 'mesh', data = null, onLine = null, onProgress = null, onStart = null, python } = {}) {
    const techId = ws.techOf(lib);
    const t = Tech.get(techId);
    if (!t || !t.em) return { ok: false, error: `no EM stackup for this PDK (${techId || 'no PDK'})` };
    if (mode !== 'mesh' && mode !== 'run') return { ok: false, error: `unknown EM mode ${mode}` };
    const stk = setup && setup.stackup ? this.emStackup(techId, setup.stackup) : null;
    const errors = EM.validate(setup, ports, stk);
    if (errors.length) return { ok: false, error: errors.join('; '), errors };
    const py = python !== undefined ? python : Host.tools().tools.openemsPython;
    if (!py || !Host.fs.exists(py)) return { ok: false, error: 'openEMS is not installed: run ICDesigner/install_dependencies.sh (installs it into ~/eda/tools/openems)' };
    const wf = t.em.workflow();
    if (!Host.fs.exists(Host.path.join(wf, 'modules'))) return { ok: false, error: `the PDK's gds2openEMS workflow is missing: ${wf}` };
    const dir = this.emDir(ws, lib, cell, view);
    if (mode === 'run') this.emClean(dir, cell);       // a run replaces all earlier results (not the model files); a mesh keeps them
    Host.fs.mkdir(dir);
    const gds = Host.path.join(dir, cell + '.gds');
    const ex = await this.export(ws, lib, cell, view, gds, onLine, data);
    if (!ex.ok) return { ok: false, error: 'GDS export: ' + ex.errors.join('; '), dir };
    const stamp = this.emStampOf(Host.fs.readBinary(gds), setup, ports);
    const job = EM.job(setup, ports, stk, { mode, workflow: wf, stackup: stk.path, gds, top: cell, work: dir, stamp });
    const jf = Host.path.join(dir, `job_${mode}.json`);
    Host.fs.writeJSON(jf, job);
    let res = null;
    const r = await Host.proc.run({
      cmd: py, args: [this.emScript(), jf], cwd: dir, env: { MPLBACKEND: 'Agg', PYTHONDONTWRITEBYTECODE: '1' },
      timeout: 7 * 24 * 3600, onStart: (id) => { if (onStart) onStart(id); },
    }, (line) => {
      if (line.startsWith('##ICD ')) { try { res = JSON.parse(line.slice(6)); } catch { /* ignore */ } return; }
      if (line.startsWith('##EM ')) { try { const e = JSON.parse(line.slice(5)); if (onProgress) onProgress(e); } catch { /* ignore */ } return; }
      const p = EM.parseProgress(line);
      if (p) { if (onProgress) onProgress({ event: 'progress', ...p }); return; }
      if (onLine) onLine(line);
    });
    if (!res) {
      const why = r.timedOut ? 'timed out' : r.signal ? `cancelled (${r.signal})` : `EM runner exited with code ${r.code}${r.stderr ? ': ' + r.stderr.slice(-400) : ''}`;
      res = { ok: false, error: why, cancelled: !!r.signal && !r.timedOut };
    }
    const meshFile = Host.path.join(dir, 'mesh.json');
    return { ...res, dir, snp: res.ok && res.snp ? res.snp : null, mesh: Host.fs.readJSON(meshFile), meshFile, stamp: res.stamp || stamp };
  },

  // newest modification time in a layout hierarchy
  layoutStamp(ws, lib, cell, view, seen = new Set()) {
    const k = `${lib}/${cell}/${view}`;
    if (seen.has(k)) return 0;
    seen.add(k);
    let m = ws.mtime(lib, cell, view);
    const d = ws.read(lib, cell, view);
    if (!d) return m;
    if (d.gds) { const s = Host.fs.stat(Host.path.join(ws.viewDir(lib, cell, view), d.gds)); if (s) m = Math.max(m, s.mtime); }
    for (const i of d.instances || []) if (!Tech.device(i.lib, i.cell) && !ws.isStdcell(i.lib)) m = Math.max(m, this.layoutStamp(ws, i.lib, i.cell, i.view || 'layout', seen));
    return m;
  },
};

if (typeof module !== 'undefined') module.exports = { Flow };
