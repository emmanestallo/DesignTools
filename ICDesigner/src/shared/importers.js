'use strict';
/* global Host, Tech, Symbols, GDS, Geom, formDialog, toast, tilde, uid, VerilogA, VerilogD, StoredPath */
// Importers: a GDS file as a layout view, a Verilog-A file as a veriloga view, and an HDLPhy design (placed and routed on SKY130) as a cell with
// layout (final.gds), schematic (final_pg.v, the power-aware netlist that matches the layout) and symbol.

const Verilog = {
  // structural Verilog (one netlist module) -> { name, ports: [{ name, dir, bits: [names] }], insts: [{ cell, name, conns: { pin: net } }], assigns: [[a, b]] }
  parseNetlist(text, top = null) {
    const src = text.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/`[a-z_]+[^\n]*/g, '');
    const mods = [];
    const re = /\bmodule\s+(\\\S+|\w+)\s*(#\s*\([\s\S]*?\))?\s*\(([\s\S]*?)\)\s*;([\s\S]*?)\bendmodule/g;
    let m;
    while ((m = re.exec(src))) mods.push({ name: m[1].replace(/^\\/, ''), head: m[3], body: m[4] });
    const mod = (top && mods.find((x) => x.name === top)) || mods[mods.length - 1];
    if (!mod) return null;
    const ports = [];
    const order = mod.head.split(',').map((s) => s.replace(/\b(input|output|inout|wire|reg|logic)\b|\[[^\]]*\]/g, '').trim()).filter(Boolean);
    const decl = {};
    const dre = /\b(input|output|inout)\b\s*(?:wire|reg|logic)?\s*(?:\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\])?\s*([^;]+);/g;
    const scan = (s) => { let d; while ((d = dre.exec(s))) for (const n of d[4].split(',').map((x) => x.trim()).filter(Boolean)) decl[n.replace(/^\\/, '').trim()] = { dir: d[1], msb: d[2], lsb: d[3] }; };
    scan(mod.head); scan(mod.body);
    for (const n0 of order) {
      const n = n0.replace(/^\\/, '').trim();
      const d = decl[n] || { dir: 'inout' };
      const bits = [];
      if (d.msb != null) { const a = +d.msb, b = +d.lsb, st = a >= b ? -1 : 1; for (let i = a; st < 0 ? i >= b : i <= b; i += st) bits.push(`${n}[${i}]`); } else bits.push(n);
      ports.push({ name: n, dir: d.dir === 'input' ? 'in' : d.dir === 'output' ? 'out' : 'inout', bits });
    }
    // instances: <cell> <name> ( .PIN(net), ... );
    const insts = [];
    const body = mod.body.replace(/\b(input|output|inout|wire|reg|supply0|supply1)\b[^;]*;/g, '');
    const ire = /(\\\S+|[A-Za-z_][\w$]*)\s+(\\\S+|[A-Za-z_][\w$\[\]]*)\s*\(\s*(\.[\s\S]*?)\)\s*;/g;
    while ((m = ire.exec(body))) {
      if (['assign', 'module', 'endmodule'].includes(m[1])) continue;
      const conns = {};
      const cre = /\.\s*(\\\S+|[\w$]+)\s*\(\s*([^()]*?)\s*\)/g;
      let c;
      while ((c = cre.exec(m[3]))) conns[c[1].replace(/^\\/, '')] = c[2].replace(/^\\/, '').replace(/\s+$/, '').replace(/\s+\[/, '[');
      insts.push({ cell: m[1].replace(/^\\/, ''), name: m[2].replace(/^\\/, '').trim(), conns });
    }
    const assigns = [];
    const are = /\bassign\s+([^=]+?)\s*=\s*([^;]+?)\s*;/g;
    while ((m = are.exec(mod.body))) assigns.push([m[1].replace(/^\\/, '').trim(), m[2].replace(/^\\/, '').trim()]);
    return { name: mod.name, ports, insts, assigns };
  },
};

const Importers = {
  // ------------------------------------------------------------ GDS -> layout view
  // file: a GDS path (skips the file chooser, e.g. for a dropped file)
  async gdsDialog(ws, lm, file = null) {
    const r = file ? [file] : await Host.openDialog({ title: 'Import GDS', properties: ['openFile'], filters: [{ name: 'GDS', extensions: ['gds', 'gds2', 'gdsii'] }, { name: 'All', extensions: ['*'] }] });
    if (!r || !r[0]) return;
    const u8 = Host.fs.readBinary(r[0]);
    let lib;
    try { lib = GDS.read(u8); } catch (e) { toast('Not a GDS file: ' + e.message, 'error'); return; }
    const tops = GDS.topCells(lib);
    const libs = ws.libs({ refs: false });
    if (!libs.length) { toast('Create a library first', 'warn'); return; }
    const f = await formDialog('Import GDS', [
      { type: 'static', value: `${tilde(r[0])}: ${lib.cells.size} cells, top: ${tops.join(', ')}` },
      { key: 'top', label: 'Top cell', type: 'select', value: tops[0], options: tops },
      { key: 'lib', label: 'Library', type: 'select', value: lm.sel.lib && !ws.lib(lm.sel.lib).ref ? lm.sel.lib : libs[0].name, options: libs.map((l) => l.name) },
      { key: 'cell', label: 'Cell', value: tops[0].replace(/[^A-Za-z0-9_]/g, '_'), validate: (v) => (/^[A-Za-z_]\w*$/.test(v) ? null : 'invalid name') },
      { key: 'view', label: 'View', value: 'layout' },
    ], { ok: 'Import', msg: 'The GDS is copied into the view and drawn below its editable shapes.' });
    if (!f) return;
    const e = this.gdsView(ws, f.lib, f.cell, f.view, r[0], f.top);
    if (e) { toast(e, 'error'); return; }
    lm.addLog(`imported ${tilde(r[0])} as ${f.lib} ${f.cell} ${f.view}`, 'ok', 'import');
    lm.select(f.lib, f.cell, f.view);
  },
  gdsView(ws, lib, cell, view, gdsPath, top) {
    if (ws.hasView(lib, cell, view)) return `${lib} ${cell} ${view} exists`;
    const e = ws.createView(lib, cell, view, 'layout', { dbu: 0.001, shapes: [], instances: [], pins: [], gds: 'layout.gds', gdsTop: top, source: gdsPath });
    if (e) return e;
    return Host.fs.copyFile(gdsPath, Host.path.join(ws.viewDir(lib, cell, view), 'layout.gds'));
  },

  // ------------------------------------------------------------ Verilog-A
  // a .va file as a veriloga view, or a .v file as a verilog (digital) view (with the files it includes from
  // its folder), and a symbol from its ports
  async verilogaDialog(ws, lm, file = null, type = 'veriloga') {
    const va = type === 'veriloga';
    const lang = va ? VerilogA : VerilogD;
    const r = file ? [file] : await Host.openDialog({ title: va ? 'Import Verilog-A' : 'Import Verilog', properties: ['openFile'],
      filters: [va ? { name: 'Verilog-A', extensions: ['va', 'vams'] } : { name: 'Verilog', extensions: ['v', 'sv'] }, { name: 'All', extensions: ['*'] }] });
    if (!r || !r[0]) return;
    const text = Host.fs.readText(r[0]);
    if (text == null) { toast('Cannot read ' + r[0], 'error'); return; }
    const parsed = lang.parse(text);
    if (!parsed.modules.length) { toast('No module in ' + Host.path.basename(r[0]), 'error'); return; }
    const libs = ws.libs({ refs: false });
    if (!libs.length) { toast('Create a library first', 'warn'); return; }
    const mods = parsed.modules.map((m) => m.name);
    const top = mods[mods.length - 1];
    const f = await formDialog(va ? 'Import Verilog-A' : 'Import Verilog', [
      { type: 'static', value: `${tilde(r[0])}: module${mods.length > 1 ? 's' : ''} ${mods.join(', ')}` },
      { key: 'module', label: 'Module', type: 'select', value: top, options: mods, onChange: (el, inputs) => { inputs.cell.value = el.value.replace(/[^A-Za-z0-9_]/g, '_'); } },
      { key: 'lib', label: 'Library', type: 'select', value: lm.sel.lib && !ws.lib(lm.sel.lib).ref ? lm.sel.lib : libs[0].name, options: libs.map((l) => l.name) },
      { key: 'cell', label: 'Cell', value: top.replace(/[^A-Za-z0-9_]/g, '_'), validate: (v) => (/^[A-Za-z_]\w*$/.test(v) ? null : 'invalid name') },
      { key: 'view', label: 'View', value: type },
      { key: 'includes', label: 'Copy includes', type: 'check', value: true },
      { key: 'symbol', label: 'Create symbol', type: 'check', value: true },
    ], { ok: 'Import', msg: `The source is copied into the view (${lang.SRC}). "Copy includes" also copies the files it includes with relative paths. The symbol is a box with the module ports${va ? '' : ' (one pin per bit)'}.` });
    if (!f) return;
    const e = this.verilogaView(ws, f.lib, f.cell, f.view, r[0], text, { module: f.module, includes: f.includes, symbol: f.symbol, type });
    if (e) { toast(e, 'error'); return; }
    lm.addLog(`imported ${tilde(r[0])} as ${f.lib} ${f.cell} ${f.view} (module ${f.module})`, 'ok', 'import');
    lm.select(f.lib, f.cell, f.view);
  },
  verilogaView(ws, lib, cell, view, srcPath, text, { module = null, includes = true, symbol = true, type = 'veriloga' } = {}) {
    if (ws.hasView(lib, cell, view)) return `${lib} ${cell} ${view} exists`;
    const e = ws.createView(lib, cell, view, type, { module, source: srcPath }, text);
    if (e) return e;
    if (includes) {
      const dir = ws.viewDir(lib, cell, view);
      const seen = new Set();
      const copy = (file, txt) => {
        for (const m of VerilogA.stripComments(txt).matchAll(/`include\s+"([^"]+)"/g)) {
          const inc = m[1];
          if (Host.path.isAbsolute(inc) || inc.includes('..') || seen.has(inc)) continue;
          const from = Host.path.join(Host.path.dirname(file), inc);
          if (!Host.fs.exists(from)) continue;   // constants.vams, disciplines.vams: built into OpenVAF
          seen.add(inc);
          Host.fs.copyFile(from, Host.path.join(dir, inc));
          copy(from, Host.fs.readText(from) || '');
        }
      };
      copy(srcPath, text);
    }
    if (symbol && !ws.hasView(lib, cell, 'symbol')) {
      const e2 = ws.hdlSymbol(lib, cell, view);
      if (e2) return `the view was imported, but not the symbol: ${e2}`;
    }
    return null;
  },

  // ------------------------------------------------------------ HDLPhy
  // runs of an HDLPhy project folder (with hdlphy.json) or a run folder (hdlphy_run/<top>)
  hdlphyRuns(dir) {
    const runs = [];
    const add = (rd) => {
      const cfg = Host.fs.readJSON(Host.path.join(rd, 'config.json')) || {};
      const res = Host.path.join(rd, 'results');
      if (!Host.fs.exists(Host.path.join(res, 'final.gds'))) return;
      const top = cfg.top || Host.path.basename(rd);
      const pg = ['final_pg.v', 'final.v', 'netlist.v'].map((f) => Host.path.join(res, f)).find((f) => Host.fs.exists(f));
      runs.push({ dir: rd, top, pdk: cfg.pdk || 'sky130A', gds: Host.path.join(res, 'final.gds'), netlist: pg, lvs: Host.fs.readJSON(Host.path.join(rd, 'reports', 'metrics.json')) });
    };
    if (Host.fs.exists(Host.path.join(dir, 'results', 'final.gds'))) add(dir);
    const rr = Host.path.join(dir, 'hdlphy_run');
    for (const e of Host.fs.list(rr)) if (e.isDir) add(Host.path.join(rr, e.name));
    return runs;
  },
  // dir: the HDLPhy folder (skips the folder chooser)
  async hdlphyDialog(ws, lm, dir = null) {
    const r = dir ? [dir] : await Host.openDialog({ title: 'HDLPhy design (project folder with hdlphy.json, or hdlphy_run/<top>)', properties: ['openDirectory'] });
    if (!r || !r[0]) return;
    const runs = this.hdlphyRuns(r[0]);
    if (!runs.length) { toast('No finished HDLPhy run (results/final.gds) in that folder', 'warn'); return; }
    const libs = ws.libs({ refs: false });
    const pdk0 = runs[0].pdk;
    const fit = libs.filter((l) => l.tech === pdk0);
    if (!fit.length) { toast(`Create a ${Tech.get(pdk0) ? Tech.get(pdk0).short : pdk0} library first (the design is ${pdk0})`, 'warn'); return; }
    const f = await formDialog('Import HDLPhy Design', [
      { key: 'run', label: 'Run', type: 'select', value: runs[0].dir, options: runs.map((x) => ({ value: x.dir, label: `${x.top} (${x.pdk})` })) },
      { key: 'lib', label: 'Library', type: 'select', value: fit[0].name, options: fit.map((l) => l.name) },
      { key: 'cell', label: 'Cell', value: runs[0].top, validate: (v) => (/^[A-Za-z_]\w*$/.test(v) ? null : 'invalid name') },
      { key: 'layout', label: 'Layout view (final.gds)', type: 'check', value: true },
      { key: 'schematic', label: 'Schematic view (final_pg.v, standard cells)', type: 'check', value: true },
      { key: 'symbol', label: 'Symbol view', type: 'check', value: true },
      { key: 'physical', label: 'Keep decap cells in the schematic (they are in the layout; LVS compares them)', type: 'check', value: true },
      { key: 'replace', label: 'Replace existing views', type: 'check', value: false },
    ], { ok: 'Import', width: 560, msg: 'The schematic uses the PDK standard cells (simulated at transistor level) and connects them by net labels; place its symbol in an analog schematic, or bind it to the layout in a config.' });
    if (!f) return;
    const run = runs.find((x) => x.dir === f.run);
    const res = this.hdlphy(ws, run, f.lib, f.cell, { layout: f.layout, schematic: f.schematic, symbol: f.symbol, decap: f.physical, replace: f.replace });
    for (const m of res.messages) lm.addLog(m.text, m.kind, 'hdlphy');
    if (res.ok) { toast(`Imported ${f.cell}`, 'ok'); lm.select(f.lib, f.cell, null); } else toast('Import failed: ' + res.messages.filter((m) => m.kind === 'error').map((m) => m.text).join('; '), 'error');
  },
  // returns { ok, messages }
  hdlphy(ws, run, lib, cell, opts = {}) {
    const msgs = [];
    const say = (text, kind = 'info') => msgs.push({ text, kind });
    const techId = ws.techOf(lib);
    if (techId !== run.pdk) { say(`${lib} is ${techId}, the design is ${run.pdk}`, 'error'); return { ok: false, messages: msgs }; }
    const T = Tech.get(techId);
    ws.createCell(lib, cell);
    const drop = (view) => { if (ws.hasView(lib, cell, view)) { if (!opts.replace) { say(`${cell} ${view} exists (not replaced)`, 'warn'); return false; } Host.fs.rm(ws.viewDir(lib, cell, view)); } return true; };
    if (opts.layout !== false && drop('layout')) {
      const e = this.gdsView(ws, lib, cell, 'layout', run.gds, run.top);
      if (e) say('layout: ' + e, 'error'); else say(`layout: ${tilde(run.gds)} (top ${run.top})`, 'ok');
    }
    let net = null;
    if ((opts.schematic !== false || opts.symbol !== false) && run.netlist) {
      net = Verilog.parseNetlist(Host.fs.readText(run.netlist) || '', run.top);
      if (!net) say('cannot parse ' + run.netlist, 'error');
    }
    if (net && opts.schematic !== false && drop('schematic')) {
      const sch = this.schematicFromNetlist(ws, techId, net, opts, say);
      // the note names the netlist without a machine path (StoredPath.record: workspace-relative, else the file name)
      sch.notes.push({ id: uid('n'), text: `${run.top}: imported from HDLPhy (${StoredPath.record(run.netlist, { wsDir: ws.dir })})`, x: -200, y: 120, size: 9 });
      const e = ws.createView(lib, cell, 'schematic', 'schematic', sch);
      if (e) say('schematic: ' + e, 'error'); else say(`schematic: ${sch.instances.length} standard cells, ${sch.pins.length} pins`, 'ok');
    }
    if (net && opts.symbol !== false && drop('symbol')) {
      const pins = net.ports.flatMap((p) => p.bits.map((b) => ({ name: b, dir: p.dir })));
      const s = Symbols.boxSymbol(pins, { title: cell, minWidth: 120 });
      const e = ws.createView(lib, cell, 'symbol', 'symbol', { shapes: s.shapes.map((x) => ({ id: uid('s'), ...x })), pins: s.pins.map((x) => ({ id: uid('p'), ...x })), labels: s.labels.map((x) => ({ id: uid('b'), kind: x.kind, x: x.x, y: x.y, anchor: x.anchor })) });
      if (e) say('symbol: ' + e, 'error'); else say(`symbol: ${pins.length} pins`, 'ok');
    }
    void T;
    return { ok: !msgs.some((m) => m.kind === 'error'), messages: msgs };
  },

  // standard cells in a grid; each pin gets a short wire and a label with its net
  schematicFromNetlist(ws, techId, net, opts, say) {
    const T = Tech.get(techId);
    const stdLib = T.stdcellLib;
    const cells = Tech.stdcells(techId).cells;
    const skip = (c) => /__(fill|tapvpwrvgnd|tap)_?\d*$|__fill_|_fill_|_tap_/i.test(c) || (!opts.decap && /decap/i.test(c));
    // net aliases from assign statements (the port name wins)
    const alias = new Map();
    const portBits = new Set(net.ports.flatMap((p) => p.bits));
    const root = (n) => { let r = n; while (alias.has(r)) r = alias.get(r); return r; };
    for (const [a, b] of net.assigns) { const ra = root(a), rb = root(b); if (ra !== rb) { if (portBits.has(rb) && !portBits.has(ra)) alias.set(ra, rb); else alias.set(rb, ra); } }
    const gndPort = net.ports.find((p) => /^(VGND|VSS|vss|gnd)$/i.test(p.name));
    const pwrPort = net.ports.find((p) => /^(VPWR|VDD|vdd)$/i.test(p.name));
    const netName = (s) => {
      if (!s) return null;
      if (/^1'b0$|^1'h0$/.test(s)) return gndPort ? gndPort.name : null;
      if (/^1'b1$|^1'h1$/.test(s)) return pwrPort ? pwrPort.name : null;
      return root(s.replace(/\s+/g, ''));
    };
    const insts = [], wires = [], labels = [], pins = [];
    const used = net.insts.filter((i) => !skip(i.cell));
    const skipped = net.insts.length - used.length;
    if (skipped) say(`schematic: ${skipped} fill/tap${opts.decap ? '' : '/decap'} cells left out (no devices to compare)`);
    const unknown = new Set();
    // grid sized by the largest symbol
    let maxW = 60, maxH = 60;
    for (const i of used) { const s = Tech.stdcellSymbol(techId, i.cell); if (s) { maxW = Math.max(maxW, s.bbox[2] - s.bbox[0]); maxH = Math.max(maxH, s.bbox[3] - s.bbox[1]); } }
    const dx = Math.ceil((maxW + 120) / 10) * 10, dy = Math.ceil((maxH + 60) / 10) * 10;
    const cols = Math.max(1, Math.ceil(Math.sqrt(used.length * (dy / dx))));
    used.sort((a, b) => a.cell.localeCompare(b.cell) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    used.forEach((inst, k) => {
      if (!cells.has(inst.cell)) unknown.add(inst.cell);
      const sym = Tech.stdcellSymbol(techId, inst.cell);
      const x = (k % cols) * dx, y = -Math.floor(k / cols) * dy;
      const name = inst.name.replace(/[^A-Za-z0-9_]/g, '_');
      insts.push({ id: uid('i'), name, lib: stdLib, cell: inst.cell, view: 'symbol', x, y, orient: 'R0', params: {} });
      if (!sym) return;
      for (const p of sym.pins) {
        const n = netName(inst.conns[p.name]);
        if (!n) continue;
        const px = x + p.x, py = y + p.y;
        const [ox, oy] = { left: [-10, 0], right: [10, 0], top: [0, 10], bottom: [0, -10] }[p.side] || [0, 0];
        if (ox || oy) wires.push({ id: uid('w'), pts: [[px, py], [px + ox, py + oy]] });
        labels.push({ id: uid('l'), text: n, x: px + ox, y: py + oy, ...(p.side === 'left' ? { anchor: 'end' } : {}) });
      }
    });
    if (unknown.size) say(`schematic: not in the PDK library: ${[...unknown].join(', ')}`, 'warn');
    // ports: inputs left, outputs right, supplies above
    const H = Math.ceil(used.length / cols) * dy;
    let li = 0, ri = 0, ti = 0;
    for (const p of net.ports) for (const b of p.bits) {
      if (p.dir === 'in' && !/^(VPWR|VGND|VPB|VNB|VDD|VSS)$/i.test(b)) pins.push({ id: uid('p'), name: b, dir: 'in', x: -160, y: -(li++) * 20, orient: 'R0' });
      else if (p.dir === 'out') pins.push({ id: uid('p'), name: b, dir: 'out', x: cols * dx + 60, y: -(ri++) * 20, orient: 'R0' });
      else pins.push({ id: uid('p'), name: b, dir: 'inout', x: (ti++) * 80, y: 80, orient: 'R90' });
    }
    void H;
    return { instances: insts, wires, pins, labels, notes: [] };
  },
};

if (typeof module !== 'undefined') module.exports = { Importers, Verilog };
