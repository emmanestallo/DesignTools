'use strict';
/* global Geom, Tech, parseSI, spiceNum, VerilogA, VerilogD, Vacask */
// Schematic connectivity and SPICE netlisting.
//
// Connectivity: wires connect at their vertices; a vertex, instance pin, port or label lying on a wire
// segment connects to it (T junction); crossing wires without a vertex do not connect. Nets are named by
// ports, then labels, then global symbols (gnd -> 0, vdd -> its net name); equal names connect.
//
// Netlisting walks the hierarchy from a top cellview. For each cell instance the view comes from the view
// list (or a config binding): a schematic becomes a .subckt; a cell bound to its layout uses the netlist
// extracted from the layout (opts.extracted); a veriloga view becomes an OSDI instance (N line) of the
// compiled module, with one .model per parameter set and pre_osdi in the deck; a verilog view becomes a block
// of the design that Icarus Verilog runs (see below). Devices give their own lines (Tech), standard
// cells call the PDK's subcircuits.
//
// Digital nets: a net whose connections are all digital pins (pins of Verilog blocks, the D pins of the
// A2D/D2A bridges) and that is not a pin of the schematic is an XSPICE event node. Every other net is
// analog: a Verilog block pin on it gets a bridge (adc_bridge for an input, dac_bridge for an output) with
// the block's logic levels (instance parameters ms.*).
//
// One Icarus simulation per run: ngspice's d_cosim loads libvvp with RTLD_GLOBAL, and one libvvp runs one
// simulation. So the netlister writes a wrapper module (icd_cosim) that instantiates every Verilog block of
// the hierarchy (one per occurrence, with its parameters), and one d_cosim element at the top connects the
// wrapper's ports to the blocks' digital nodes by their hierarchical names (xsub.node). The bridges stay in
// the subcircuit of their block. ngspice lowercases the line, so the files are named relative to the run
// folder: icd_cosim.vvp, libvvp.so and ivlng.vpi (the Analysis window puts them there).
//
// opts.sim: 'ngspice' (default), 'xyce' or 'vacask'. Xyce netlists Verilog-A views as ADMS plugin devices (Y lines) and
// has no Verilog co-simulation. VACASK (its own netlist syntax, see vacask.js) takes analogLib devices (their vacask
// lines), Verilog-A views (compiled by VACASK from the staged sources) and subcircuits; PDK devices, standard cells,
// extracted layouts and Verilog blocks are netlist errors there.

const Conn = (() => {
  const key = (x, y) => x + ',' + y;

  function instTransform(i) { return { o: i.orient || 'R0', x: i.x, y: i.y }; }
  function instPins(ws, inst) {
    const sym = ws.symbol(inst.lib, inst.cell, inst.view || 'symbol');
    if (!sym) return [];
    const T = instTransform(inst);
    return sym.pins.map((p) => { const [x, y] = Geom.tx(T, p.x, p.y); return { name: p.name, dir: p.dir, x: Math.round(x), y: Math.round(y) }; });
  }

  // returns { nets: Map(name -> { name, conns: [...] }), instNets: Map(instId -> { pin: net }), portNet, diagnostics }
  function extract(ws, sch) {
    const parent = new Map();
    const find = (a) => { let r = a; while (parent.get(r) !== r) r = parent.get(r); let c = a; while (parent.get(c) !== r) { const n = parent.get(c); parent.set(c, r); c = n; } return r; };
    const add = (k) => { if (!parent.has(k)) parent.set(k, k); return k; };
    const union = (a, b) => { const ra = find(add(a)), rb = find(add(b)); if (ra !== rb) parent.set(ra, rb); };

    const points = [];   // { x, y, kind, ref }
    const addPoint = (x, y, kind, ref) => { points.push({ x, y, kind, ref }); add(key(x, y)); };
    const diagnostics = [];

    // wires
    const segs = [];
    for (const w of sch.wires || []) {
      const pts = w.pts || [];
      for (let i = 0; i < pts.length; i++) {
        addPoint(pts[i][0], pts[i][1], i === 0 || i === pts.length - 1 ? 'wireEnd' : 'wireVertex', w);
        if (i > 0) { union(key(pts[i - 1][0], pts[i - 1][1]), key(pts[i][0], pts[i][1])); segs.push({ a: pts[i - 1], b: pts[i], w }); }
      }
    }
    // instance pins
    const instPinList = new Map();
    for (const inst of sch.instances || []) {
      const pins = instPins(ws, inst);
      if (!pins.length && !ws.symbol(inst.lib, inst.cell, inst.view || 'symbol')) diagnostics.push({ kind: 'error', msg: `${inst.name}: no symbol for ${inst.lib} ${inst.cell}`, ref: inst.id });
      instPinList.set(inst.id, pins);
      for (const p of pins) addPoint(p.x, p.y, 'pin', { inst, pin: p });
    }
    for (const p of sch.pins || []) addPoint(p.x, p.y, 'port', p);
    for (const l of sch.labels || []) addPoint(l.x, l.y, 'label', l);

    // points on segment interiors (bucketed by row and column)
    const onSegment = new Set();
    const byY = new Map(), byX = new Map();
    for (const p of points) {
      if (!byY.has(p.y)) byY.set(p.y, []); byY.get(p.y).push(p);
      if (!byX.has(p.x)) byX.set(p.x, []); byX.get(p.x).push(p);
    }
    for (const s of segs) {
      const [x1, y1] = s.a, [x2, y2] = s.b;
      let cands;
      if (y1 === y2) cands = (byY.get(y1) || []).filter((p) => p.x > Math.min(x1, x2) && p.x < Math.max(x1, x2));
      else if (x1 === x2) cands = (byX.get(x1) || []).filter((p) => p.y > Math.min(y1, y2) && p.y < Math.max(y1, y2));
      else cands = points.filter((p) => Geom.onSeg(p.x, p.y, x1, y1, x2, y2, 0.5) && !(p.x === x1 && p.y === y1) && !(p.x === x2 && p.y === y2));
      for (const p of cands) { union(key(p.x, p.y), key(x1, y1)); onSegment.add(p); }
    }

    // names per set
    const names = new Map();   // root -> [{ name, prio, src }]
    const addName = (k, name0, prio, src) => {
      const name = /^gnd!$/i.test(name0) ? '0' : name0;
      const r = find(k); if (!names.has(r)) names.set(r, []); names.get(r).push({ name, prio, src });
    };
    for (const p of points) {
      const k = key(p.x, p.y);
      if (p.kind === 'port') addName(k, p.ref.name, 1, p.ref);
      else if (p.kind === 'label') addName(k, p.ref.text, 2, p.ref);
      else if (p.kind === 'pin') {
        const d = Tech.device(p.ref.inst.lib, p.ref.inst.cell);
        if (d && d.global) addName(k, d.global(p.ref.inst.params || {}), 0, p.ref.inst);
      }
    }
    // labels that are not on any wire, pin or port
    for (const l of sch.labels || []) {
      const k = key(l.x, l.y);
      const others = points.filter((p) => find(key(p.x, p.y)) === find(k) && p.kind !== 'label');
      if (!others.length) diagnostics.push({ kind: 'warning', msg: `label "${l.text}" is not on a wire or pin`, ref: l.id });
    }

    // merge sets that share a name
    const byName = new Map();
    for (const [r, list] of names) for (const n of list) {
      if (byName.has(n.name)) union(byName.get(n.name), r); else byName.set(n.name, r);
    }
    // final name of each root
    const rootName = new Map();
    const conflicts = new Map();
    for (const [r, list] of names) {
      const fr = find(r);
      const cur = rootName.get(fr);
      for (const n of list) {
        if (!cur || n.prio < cur.prio) rootName.set(fr, n);
        const prev = conflicts.get(fr) || new Set();
        prev.add(n.name); conflicts.set(fr, prev);
      }
    }
    for (const [r, set] of conflicts) {
      const ports = [...set].filter((n) => (sch.pins || []).some((p) => p.name === n));
      if (set.size > 1) {
        const globals = [...set].filter((n) => n === '0');
        diagnostics.push({ kind: ports.length > 1 || globals.length ? 'error' : 'warning', msg: `net ${rootName.get(r).name} has several names: ${[...set].join(', ')} (shorted)` });
      }
    }
    // unnamed nets, numbered in a stable order (by lowest point)
    const roots = new Map();
    for (const p of points) {
      const r = find(key(p.x, p.y));
      if (!roots.has(r)) roots.set(r, { minX: p.x, minY: p.y, points: [] });
      const e = roots.get(r);
      e.points.push(p);
      if (p.y < e.minY || (p.y === e.minY && p.x < e.minX)) { e.minX = p.x; e.minY = p.y; }
    }
    const unnamed = [...roots.entries()].filter(([r]) => !rootName.has(r)).sort((a, b) => a[1].minY - b[1].minY || a[1].minX - b[1].minX);
    const used = new Set([...rootName.values()].map((n) => n.name));
    let n = 0;
    for (const [r] of unnamed) {
      let nm;
      do { nm = 'net' + (n++); } while (used.has(nm));
      rootName.set(r, { name: nm, prio: 9, auto: true });
    }

    const nets = new Map();
    const instNets = new Map();
    const netOfPoint = (x, y) => (rootName.get(find(key(x, y))) || {}).name;
    for (const [r, e] of roots) {
      const nm = rootName.get(r).name;
      if (!nets.has(nm)) nets.set(nm, { name: nm, auto: !!rootName.get(r).auto, conns: [], points: [] });
      const net = nets.get(nm);
      for (const p of e.points) {
        net.points.push([p.x, p.y]);
        if (p.kind === 'pin') net.conns.push({ inst: p.ref.inst.name, instId: p.ref.inst.id, pin: p.ref.pin.name });
        else if (p.kind === 'port') net.conns.push({ port: p.ref.name });
      }
    }
    for (const inst of sch.instances || []) {
      const m = {};
      for (const p of instPinList.get(inst.id) || []) m[p.name] = netOfPoint(p.x, p.y);
      instNets.set(inst.id, m);
    }
    // floating instance pins and dangling wire ends
    for (const inst of sch.instances || []) {
      const d = Tech.device(inst.lib, inst.cell);
      if (d && (d.global || d.noconn)) continue;
      for (const p of instPinList.get(inst.id) || []) {
        const r = find(key(p.x, p.y));
        const e = roots.get(r);
        const others = e.points.filter((q) => !(q.kind === 'pin' && q.ref.inst === inst && q.ref.pin.name === p.name));
        if (!others.length) diagnostics.push({ kind: 'warning', msg: `${inst.name}.${p.name} is not connected`, ref: inst.id, at: [p.x, p.y] });
      }
    }
    for (const w of sch.wires || []) {
      const ends = [];
      for (const p of points) if (p.ref === w && p.kind === 'wireEnd') ends.push(p);
      for (const end of ends) {
        const here = (byY.get(end.y) || []).some((q) => q.x === end.x && q.ref !== w);
        if (!here && !onSegment.has(end)) diagnostics.push({ kind: 'warning', msg: 'dangling wire end', ref: w.id, at: [end.x, end.y] });
      }
    }
    // duplicate instance names
    const seen = new Map();
    for (const inst of sch.instances || []) {
      const d = Tech.device(inst.lib, inst.cell);
      if (d && (d.global || d.noconn)) continue;
      if (seen.has(inst.name)) diagnostics.push({ kind: 'error', msg: `two instances are named ${inst.name}`, ref: inst.id });
      seen.set(inst.name, inst);
    }
    const portNet = {};
    for (const p of sch.pins || []) portNet[p.name] = netOfPoint(p.x, p.y);
    return { nets, instNets, portNet, diagnostics, netOfPoint, instPins: instPinList };
  }

  return { extract, instPins, instTransform };
})();

const Netlist = (() => {
  // view list of netlisting without a config (the views tried in order): a cell's schematic, else the lumped model
  // fitted to its EM result (em_model, a schematic view written by the layout editor's EM panel), else its Verilog-A
  // model. LVS leaves em_model out: it compares the layout with the cell's devices, not with an EM model.
  const DEFAULT_VIEW_LIST = ['schematic', 'em_model', 'veriloga', 'verilog', 'symbol'];
  const LVS_VIEW_LIST = DEFAULT_VIEW_LIST.filter((v) => v !== 'em_model');

  // SPICE-safe net name
  // the global ground is "0" or "gnd!"; a pin called gnd stays a pin
  function net(name) {
    if (name === '0' || /^gnd!$/i.test(name)) return '0';
    // bus bits keep their brackets (a[3]), as in the layout pin labels; ngspice and netgen accept them
    let s = String(name).replace(/!$/, '').replace(/<(\d+)>/g, '[$1]').replace(/^\\/, '').replace(/[^A-Za-z0-9_.:$#[\]]/g, '_');
    if (/^[0-9]/.test(s) && s !== '0') s = 'n' + s;
    return s;
  }
  const elemName = (prefix, inst) => {
    const s = String(inst).replace(/[^A-Za-z0-9_]/g, '_');
    if (!prefix) return s;
    return s.toUpperCase().startsWith(prefix.toUpperCase()) && prefix !== 'X' ? s : prefix + s;
  };

  // numeric value of a parameter for LVS: plain numbers stay, design variables are looked up
  function numeric(v, vars) {
    const s = String(v == null ? '' : v).trim();
    if (s === '') return '0';
    if (!Number.isNaN(parseSI(s))) return s;
    const id = s.replace(/^\{|\}$/g, '');
    if (vars && vars[id] != null && !Number.isNaN(parseSI(vars[id]))) return String(vars[id]);
    return s;
  }

  // Netlist a cellview hierarchy.
  // opts: { mode: 'sim'|'lvs', top: 'tb'|'subckt', viewList, cellBindings, instBindings, extracted: { 'lib/cell': rec },
  //         vars, sim: 'ngspice'|'xyce', portMap: { port number: deck port number } (RF ports, analyses.js) }
  // rec (extracted layout): { file, subckt, ports: [names] }
  function build(ws, top, opts = {}) {
    const mode = opts.mode || 'sim';
    const viewList = opts.viewList || (mode === 'lvs' ? LVS_VIEW_LIST : DEFAULT_VIEW_LIST);
    const cellBindings = opts.cellBindings || {};
    const instBindings = opts.instBindings || {};
    const errors = [], warnings = [];
    const subckts = [];          // text blocks
    const done = new Map();      // 'lib/cell/view' -> subckt name
    const usedNames = new Map(); // subckt name -> 'lib/cell'
    const includes = new Set();
    const globals = new Set();
    const models = [];
    const extractedUsed = new Map();
    const missingExtract = new Set();
    const stdcellsUsed = new Set();
    const techs = new Set();
    const vaUsed = new Map();    // 'lib/cell/view' -> { lib, cell, view, module, osdi }
    const vaModels = new Map();  // module + parameters -> model name
    const vaModuleOf = new Map(); // module name -> 'lib/cell/view'
    const sim = opts.sim || 'ngspice';
    const vk = sim === 'vacask';
    const vacaskLoads = new Set();   // VACASK: OSDI files the devices need (load lines)
    const vacaskIcs = [];            // VACASK: initial conditions of top-level capacitors/inductors { p, m, v }
    const vacaskSources = {};        // VACASK: top-level independent sources by lower-case name { name, variable }
    const vacaskPdks = new Set();    // VACASK: PDKs whose converted models the deck includes ('ihp-sg13g2')
    const vacaskStdcells = new Set(); // VACASK: PDKs whose converted standard cells the deck includes
    const cmt = (t) => (vk ? '// ' : '* ') + t;
    const vlUsed = new Map();    // 'lib/cell/view' -> { lib, cell, view, module, src }
    const owners = new Map();    // subckt name ('' for the top) -> { vl: [Verilog blocks], kids: [{ x, sub }] }
    const ownerOf = (k) => { if (!owners.has(k)) owners.set(k, { vl: [], kids: [] }); return owners.get(k); };
    let cosimDelay = null;
    const msModels = new Map();  // bridge / d_cosim model text -> name
    const libTech = (lib) => ws.techOf(lib) || (Tech.refLib(lib) || {}).tech || null;
    const used = new Set();      // 'lib/cell/view' of every cellview the netlist reads (schematics, symbols, HDL views)

    const subcktName = (lib, cell) => {
      let n = cell;
      if (usedNames.has(n) && usedNames.get(n) !== lib + '/' + cell) n = lib + '__' + cell;
      usedNames.set(n, lib + '/' + cell);
      return n;
    };
    const viewFor = (lib, cell, path) => {
      if (instBindings[path]) return instBindings[path];
      if (cellBindings[lib + '/' + cell]) return cellBindings[lib + '/' + cell];
      for (const v of viewList) if (ws.hasView(lib, cell, v)) return v;
      return null;
    };

    // returns the element lines of a schematic (and netlists its subcells)
    function body(lib, cell, view, path, owner = '') {
      used.add(`${lib}/${cell}/${view}`);
      const sch = ws.read(lib, cell, view);
      if (!sch) { errors.push(`cannot read ${lib} ${cell} ${view}`); return { lines: [], conn: null }; }
      const t = libTech(lib);
      if (t) techs.add(t);
      const conn = Conn.extract(ws, sch);
      for (const d of conn.diagnostics) {
        const where = `${lib} ${cell}`;
        if (d.kind === 'error') errors.push(`${where}: ${d.msg}`); else if (!/dangling|not connected/.test(d.msg) || opts.verbose) warnings.push(`${where}: ${d.msg}`);
      }
      const lines = [];
      // views of the cell instances, and the digital nets
      const cellView = new Map();   // inst.id -> { v, vtype }
      const byId = new Map();
      for (const inst of sch.instances || []) {
        byId.set(inst.id, inst);
        if (Tech.device(inst.lib, inst.cell) || ws.isStdcell(inst.lib)) continue;
        const v = viewFor(inst.lib, inst.cell, path + '/' + inst.name);
        cellView.set(inst.id, { v, vtype: v ? ws.viewType(inst.lib, inst.cell, v) : null });
      }
      const digitalPin = (c) => {
        const inst = byId.get(c.instId);
        if (!inst) return false;
        const d = Tech.device(inst.lib, inst.cell);
        if (d) return !!(d.digital && d.digital.includes(c.pin));
        return (cellView.get(inst.id) || {}).vtype === 'verilog';
      };
      const digitalNets = new Set();
      for (const [name, nt] of conn.nets) {
        if (name === '0' || !nt.conns.length || nt.conns.some((c) => c.port || c.instId == null)) continue;
        if (nt.conns.every(digitalPin)) digitalNets.add(name);
      }
      // bridges cannot take bracketed net names (a[3]) inside their port vectors: those get an alias tied by 0 V
      const aliases = new Map();
      const analogNode = (n) => {
        if (!/[[\]]/.test(n)) return n;
        if (!aliases.has(n)) {
          const a = dnet(n) + '_a';
          aliases.set(n, a);
          lines.push(`V${a}_tie ${n} ${a} dc 0`);
        }
        return aliases.get(n);
      };
      for (const inst of sch.instances || []) {
        const nets = conn.instNets.get(inst.id) || {};
        const dev = Tech.device(inst.lib, inst.cell);
        const ipath = path + '/' + inst.name;
        if (dev) {
          if (dev.global) { const g = dev.global(inst.params || {}); if (net(g) !== '0') globals.add(net(g)); continue; }
          if (dev.noconn) continue;
          if (dev.tech) techs.add(dev.tech);
          if (dev.digital && mode === 'lvs') { errors.push(`${inst.name}: ${inst.cell} is a mixed-signal bridge: it has no devices to compare`); continue; }
          const fn = mode === 'lvs' ? (dev.lvs || dev.spice) : vk ? dev.vacask : dev.spice;
          if (!fn && vk) { errors.push(`${inst.name}: ${inst.lib} ${inst.cell} cannot be simulated with VACASK${dev.tech ? ` (VACASK has no ${dev.tech} models: simulate with ngspice or Xyce)` : dev.digital ? ' (XSPICE bridges: simulate with ngspice)' : ''}`); continue; }
          if (vk && dev.tech) vacaskPdks.add(dev.tech);
          if (!fn) { warnings.push(`${inst.name}: ${inst.cell} has no ${mode} netlist (layout only)`); continue; }
          const p = { ...Tech.defaultParams(dev), ...(inst.params || {}) };
          const n = {};
          let bad = false;
          for (const pin of dev.pins) {
            const dig = dev.digital && dev.digital.includes(pin);
            n[pin] = nets[pin] != null ? net(nets[pin]) : null;
            if (n[pin] == null) {
              n[pin] = dig ? dnet(`nc_${inst.name}_${pin}`) : net(`nc_${inst.name}_${pin}`);
              warnings.push(`${lib} ${cell}: ${inst.name}.${pin} is not connected`);
            } else if (dig) {
              if (!digitalNets.has(nets[pin])) { errors.push(`${lib} ${cell}: ${inst.name}.${pin} is digital, but net ${nets[pin]} is analog (it reaches an analog pin or a schematic pin): connect it only to Verilog block pins or bridge D pins`); bad = true; }
              n[pin] = dnet(nets[pin]);
            } else if (dev.digital) n[pin] = analogNode(n[pin]);
          }
          if (bad) continue;
          if (vk) for (const pin of dev.pins) n[pin] = Vacask.node(n[pin]);
          const ctx = {
            elem: (pre) => elemName(pre, inst.name), n, p, inst: inst.name, models, sim,
            num: (k) => numeric(p[k], opts.vars), ref: (v, pre = 'V') => elemName(pre, v),
            loads: vacaskLoads, top: owner === '',
            // RF port number in the deck: opts.portMap renumbers (the S-parameter analysis' input 1, output 2)
            portnum: (v) => { const k = String(parseInt(String(v).trim(), 10)); return opts.portMap && opts.portMap[k] != null ? String(opts.portMap[k]) : String(v).trim(); },
            hier: (path) => { if (owner !== '') throw new Error(`hierarchical net connection to ${path}: allowed in the top cell (the testbench) only`); return hierNode(path); },
            ic: (pn, mn, v) => { if (owner === '') vacaskIcs.push({ p: pn, m: mn, v }); else warnings.push(`${lib} ${cell}: ${inst.name}: VACASK takes initial conditions at the top level only (ignored)`); },
            source: (name, value) => {
              if (owner !== '') return;
              const id = String(value == null ? '' : value).trim().replace(/^\{|\}$/g, '');
              vacaskSources[name.toLowerCase()] = { name, variable: /^[A-Za-z_][A-Za-z0-9_]*$/.test(id) ? id : null };
            },
          };
          try { lines.push(fn(ctx)); } catch (e) { errors.push(`${inst.name}: ${e.message}`); }
          continue;
        }
        if (ws.isStdcell(inst.lib)) {
          if (vk && libTech(inst.lib) !== 'ihp-sg13g2') { errors.push(`${inst.name}: standard cell ${inst.cell}: VACASK has no ${libTech(inst.lib)} standard cells (simulate with ngspice or Xyce)`); continue; }
          const sc = Tech.stdcells(libTech(inst.lib)).cells.get(inst.cell);
          if (!sc) { errors.push(`${inst.name}: unknown standard cell ${inst.cell}`); continue; }
          techs.add(libTech(inst.lib));
          stdcellsUsed.add(libTech(inst.lib));
          const ns = sc.pins.map((p) => (nets[p.name] != null ? net(nets[p.name]) : net(`nc_${inst.name}_${p.name}`)));
          if (vk) { vacaskPdks.add(libTech(inst.lib)); vacaskStdcells.add(libTech(inst.lib)); lines.push(Vacask.inst(elemName('X', inst.name), ns, inst.cell)); continue; }
          lines.push(`${elemName('X', inst.name)} ${ns.join(' ')} ${inst.cell}`);
          continue;
        }
        // cell instance
        const { v, vtype } = cellView.get(inst.id) || {};
        used.add(`${inst.lib}/${inst.cell}/${inst.view || 'symbol'}`);
        if (v) used.add(`${inst.lib}/${inst.cell}/${v}`);
        const sym = ws.symbol(inst.lib, inst.cell, inst.view || 'symbol');
        if (!sym) { errors.push(`${inst.name}: no symbol for ${inst.lib} ${inst.cell}`); continue; }
        if (vtype === 'layout') {
          if (vk) { errors.push(`${inst.name}: ${inst.cell} is bound to its layout: extracted netlists are SPICE, simulate with ngspice`); continue; }
          const rec = opts.extracted && opts.extracted[inst.lib + '/' + inst.cell];
          if (!rec) {
            missingExtract.add(`${inst.lib}/${inst.cell}/${v}`);
            errors.push(`${inst.name}: ${inst.cell} is bound to its layout, but no extracted netlist is available`);
            continue;
          }
          extractedUsed.set(inst.lib + '/' + inst.cell, rec);
          const byLower = new Map(sym.pins.map((p) => [p.name.toLowerCase(), p.name]));
          const ns = rec.ports.map((pn) => {
            const sp = byLower.get(String(pn).toLowerCase());
            if (!sp) { warnings.push(`${inst.name}: layout port ${pn} is not a symbol pin (left open)`); return net(`nc_${inst.name}_${pn}`); }
            return nets[sp] != null ? net(nets[sp]) : net(`nc_${inst.name}_${pn}`);
          });
          for (const p of sym.pins) if (!rec.ports.some((x) => String(x).toLowerCase() === p.name.toLowerCase())) warnings.push(`${inst.name}: pin ${p.name} has no port in the layout of ${inst.cell}`);
          lines.push(`${elemName('X', inst.name)} ${ns.join(' ')} ${rec.subckt}`);
          continue;
        }
        if (vtype === 'veriloga') {
          const line = vaInstance(inst, v, sym, nets);
          if (line) lines.push(line);
          continue;
        }
        if (vtype === 'verilog') {
          lines.push(...vlInstance(inst, v, sym, nets, digitalNets, analogNode, owner));
          continue;
        }
        if (vtype !== 'schematic') { errors.push(`${inst.name}: ${inst.lib} ${inst.cell} has no view to netlist (view list: ${viewList.join(' ')})`); continue; }
        const name = subckt(inst.lib, inst.cell, v, sym, ipath);
        if (!name) continue;
        const ns = sym.pins.map((p) => (nets[p.name] != null ? net(nets[p.name]) : net(`nc_${inst.name}_${p.name}`)));
        lines.push(vk ? Vacask.inst(elemName('X', inst.name), ns, name) : `${elemName('X', inst.name)} ${ns.join(' ')} ${name}`);
        ownerOf(owner).kids.push({ x: elemName('X', inst.name).toLowerCase(), sub: name });
      }
      return { lines, conn, sch };
    }

    const hierNode = (path) => resolveHier(ws, top, path, viewFor, sim);

    // OSDI instance of a Verilog-A view
    function vaInstance(inst, view, sym, nets) {
      const where = `${inst.name}: ${inst.lib} ${inst.cell} ${view}`;
      if (mode === 'lvs') { errors.push(`${where} is a Verilog-A model: it has no devices to compare (bind the cell to a schematic for LVS)`); return null; }
      const info = ws.vaInfo(inst.lib, inst.cell, view);
      if (!info || !info.module) { errors.push(`${where}: no module in the Verilog-A source${info && info.errors.length ? ' (' + info.errors[0].msg + ')' : ''}`); return null; }
      for (const e of info.errors) errors.push(`${where}: ${e.msg}`);
      const mod = info.module;
      const k = `${inst.lib}/${inst.cell}/${view}`;
      const other = vaModuleOf.get(mod.name.toLowerCase());
      if (other && other !== k) { errors.push(`${where}: module ${mod.name} is also defined by ${other.replace(/\//g, ' ')} (ngspice needs distinct module names)`); return null; }
      vaModuleOf.set(mod.name.toLowerCase(), k);
      vaUsed.set(k, { lib: inst.lib, cell: inst.cell, view, module: mod.name, osdi: info.osdi, plugin: VerilogA.pluginFile(ws, inst.lib, inst.cell, view, mod.name) });
      // ports in module order, connected through the symbol pins of the same name
      const byLower = new Map(sym.pins.map((p) => [p.name.toLowerCase(), p.name]));
      const ns = mod.ports.map((pt) => {
        const sp = byLower.get(pt.name.toLowerCase());
        if (!sp) { warnings.push(`${where}: port ${pt.name} is not a symbol pin (left open)`); return net(`nc_${inst.name}_${pt.name}`); }
        return nets[sp] != null ? net(nets[sp]) : net(`nc_${inst.name}_${pt.name}`);
      });
      for (const p of sym.pins) if (!mod.ports.some((pt) => pt.name.toLowerCase() === p.name.toLowerCase())) warnings.push(`${where}: symbol pin ${p.name} is not a port of module ${mod.name}`);
      // instance parameters: the ones set on the instance (empty means the module default)
      const pars = [], ipars = [];
      for (const [pk, pv] of Object.entries(inst.params || {})) {
        const s = String(pv == null ? '' : pv).trim();
        if (s === '') continue;
        const decl = mod.params.find((p) => p.n.toLowerCase() === pk.toLowerCase());
        if (!decl) { warnings.push(`${where}: module ${mod.name} has no parameter ${pk} (ignored)`); continue; }
        // Xyce (ADMS) and VACASK take instance parameters on the instance line, model parameters on the model line;
        // ngspice (OSDI) takes both on the .model line
        const pval = vk ? (decl.type === 'string' ? Vacask.str(s.replace(/^"|"$/g, '')) : Vacask.val(s)) : vaValue(s, decl);
        ((sim === 'xyce' || vk) && decl.inst ? ipars : pars).push(`${decl.n}=${pval}`);
      }
      const key = mod.name + '\u0000' + pars.join(' ');
      if (!vaModels.has(key)) {
        let n = 0;
        const base = 'va_' + mod.name.replace(/[^A-Za-z0-9_]/g, '_');
        const used = new Set(vaModels.values());
        let name = base;
        while (used.has(name)) name = `${base}_${++n}`;
        vaModels.set(key, name);
        models.push(`${vk ? 'model' : '.model'} ${name} ${mod.name}${pars.length ? ' ' + pars.join(' ') : ''}`);
      }
      if (vk) return Vacask.inst(inst.name, ns, vaModels.get(key), ipars);
      if (sim === 'xyce') return `Y${mod.name} ${elemName('', inst.name)} ${ns.join(' ')} ${vaModels.get(key)}${ipars.length ? ' ' + ipars.join(' ') : ''}`;
      return `${elemName('N', inst.name)} ${ns.join(' ')} ${vaModels.get(key)}`;
    }

    // Verilog block: bridges on its analog nets here; the block itself joins the icd_cosim wrapper
    function vlInstance(inst, view, sym, nets, digitalNets, analogNode, owner) {
      const where = `${inst.name}: ${inst.lib} ${inst.cell} ${view}`;
      if (mode === 'lvs') { errors.push(`${where} is a Verilog block: it has no devices to compare (bind the cell to a schematic for LVS)`); return []; }
      if (sim === 'xyce' || vk) { errors.push(`${where} is a Verilog block: ${vk ? 'VACASK' : 'Xyce'} has no Verilog co-simulation (simulate with ngspice, or bind the cell to a schematic or Verilog-A view)`); return []; }
      const info = ws.vlInfo(inst.lib, inst.cell, view);
      if (!info || !info.module) { errors.push(`${where}: no module in the Verilog source${info && info.errors.length ? ' (' + info.errors[0].msg + ')' : ''}`); return []; }
      for (const e of info.errors) errors.push(`${where}: ${e.msg}`);
      const mod = info.module;
      const p = inst.params || {};
      // module parameters (fixed when Icarus compiles): literals, or design variables with a numeric value
      const vparams = [];
      for (const decl of mod.params.filter((x) => !x.local)) {
        const s = String(p[decl.n] == null ? '' : p[decl.n]).trim();
        if (s === '') continue;
        let v = s;
        if (!/^(-?\d[\w.']*|"[^"]*")$/.test(s)) {
          const id = s.replace(/^\{|\}$/g, '');
          if (opts.vars && opts.vars[id] != null && Number.isFinite(parseSI(opts.vars[id]))) v = String(parseSI(opts.vars[id]));
          else { errors.push(`${where}: parameter ${decl.n}=${s} must be a number (Verilog parameters are fixed at compilation) or a design variable with a value`); continue; }
        }
        vparams.push([decl.n, v]);
      }
      vlUsed.set(`${inst.lib}/${inst.cell}/${view}`, { lib: inst.lib, cell: inst.cell, view, module: mod.name, src: info.src });
      // bridge models of this instance's logic levels
      const tech = Tech.get(libTech(inst.lib)) || { vdd: 1.8 };
      const bp = Object.fromEntries(VerilogD.bridgeParams(tech.vdd).map((x) => [x.n.slice(3), String(p[x.n] == null || String(p[x.n]).trim() === '' ? x.def : p[x.n]).trim()]));
      const vth = bp.vth || `((${bp.vlo})+(${bp.vhi}))/2`;
      const model = (kind, text) => {
        const key = kind + ' ' + text;
        if (!msModels.has(key)) { const name = `ms_${kind}${msModels.size}`; msModels.set(key, name); models.push(`.model ${name} ${text}`); }
        return msModels.get(key);
      };
      const ex = (v) => (Number.isFinite(parseSI(v)) ? v : `{${v}}`);
      let adc = null, dac = null;
      // every bridge parameter is written: XSPICE's defaults (A/D delay 1 ns, D/A edges 1 ns) would delay each input
      // change by 1 ns and swallow shorter pulses without a word
      const adcM = () => adc || (adc = model('adc', `adc_bridge(in_low=${ex(vth)} in_high=${ex(vth)} rise_delay=${ex(bp.idelay)} fall_delay=${ex(bp.idelay)})`));
      const dacM = () => dac || (dac = model('dac', `dac_bridge(out_low=${ex(bp.vlo)} out_high=${ex(bp.vhi)} out_undef=${ex(`((${bp.vlo})+(${bp.vhi}))/2`)} input_load=1e-12 t_rise=${ex(bp.tr)} t_fall=${ex(bp.tf)})`));
      const dl = parseSI(bp.delay);
      if (Number.isFinite(dl) && (cosimDelay == null || dl < cosimDelay)) cosimDelay = dl;
      // each bit on a digital node: the net's own (digital nets) or the bridge's
      const byLower = new Map(sym.pins.map((q) => [q.name.toLowerCase(), q.name]));
      const out = [];
      const base = elemName('', inst.name);
      const nodeOf = new Map();
      for (const b of VerilogD.cosimBits(mod)) {
        const sp = byLower.get(b.pin.toLowerCase());
        const nn = sp != null ? nets[sp] : null;
        const tag = dnet(b.pin);
        if (sp == null) warnings.push(`${where}: port bit ${b.pin} is not a symbol pin (left open)`);
        if (nn == null) { nodeOf.set(b.pin, dnet(`nc_${inst.name}_${b.pin}`)); if (sp != null && b.dir === 'in') warnings.push(`${where}: input ${b.pin} is not connected (unknown)`); continue; }
        if (digitalNets.has(nn)) { nodeOf.set(b.pin, dnet(nn)); continue; }
        if (b.dir === 'inout') { errors.push(`${where}: inout ${b.pin} is on the analog net ${nn}: inouts can only connect Verilog blocks (digital nets)`); continue; }
        const d = dnet(`${inst.name}_${b.pin}`);
        const a = analogNode(net(nn));
        if (b.dir === 'in') out.push(`A${base}_a2d_${tag} [${a}] [${d}] ${adcM()}`);
        else out.push(`A${base}_d2a_${tag} [${d}] [${a}] ${dacM()}`);
        nodeOf.set(b.pin, d);
      }
      for (const pn of sym.pins) if (!VerilogD.cosimBits(mod).some((b) => b.pin.toLowerCase() === pn.name.toLowerCase())) warnings.push(`${where}: symbol pin ${pn.name} is not a port bit of module ${mod.name}`);
      ownerOf(owner).vl.push({ inst: inst.name, module: mod, params: vparams, ports: mod.ports.map((pt) => ({ ...pt, nodes: VerilogD.bits(pt).map((b) => nodeOf.get(b.pin) || dnet(`nc_${inst.name}_${b.pin}`)) })) });
      return out;
    }

    // the icd_cosim wrapper of all Verilog block occurrences, and the d_cosim element that connects it
    function cosim(topOwner) {
      const occ = [];
      const walk = (o, prefix, depth) => {
        const e = owners.get(o);
        if (!e || depth > 64) return;
        for (const v of e.vl) occ.push({ prefix, v });
        for (const k of e.kids) walk(k.sub, prefix + k.x + '.', depth + 1);
      };
      walk(topOwner, '', 0);
      if (!occ.length) return null;
      const decl = [], body = [], groups = { in: [], out: [], inout: [] };
      const vdir = { in: 'input', out: 'output', inout: 'inout' };
      // inputs reach the blocks through a register that is unknown (X) until time 0 and then takes the input's value
      // after a #0, when every block waits on its events: a level present from t = 0 (a reset held low) is an edge
      // (X -> 0) for an always @(negedge ...), as at the start of a mixed-signal simulator. ngspice's VPI sets the
      // inputs before the processes start, so a direct connection would show no edge
      const held = [];
      occ.forEach(({ prefix, v }, k) => {
        const u = `u${k}`;
        const conns = [];
        for (const pt of v.ports) {
          const w = pt.msb != null ? `[${pt.width - 1}:0] ` : '';
          decl.push(`  ${vdir[pt.dir]} wire ${w}${u}_${pt.name}`);
          if (pt.dir === 'in') {
            held.push(`  reg ${w}${u}_${pt.name}_q;`, `  always @(${u}_${pt.name}) ${u}_${pt.name}_q = ${u}_${pt.name};`, `  initial #0 ${u}_${pt.name}_q = ${u}_${pt.name};`);
            conns.push(`.${pt.name}(${u}_${pt.name}_q)`);
          } else conns.push(`.${pt.name}(${u}_${pt.name})`);
          groups[pt.dir].push(...pt.nodes.map((n) => prefix + n));
        }
        const ps = v.params.length ? ` #(${v.params.map(([n, val]) => `.${n}(${val})`).join(', ')})` : '';
        body.push(`  // ${(prefix + v.inst.toLowerCase()).replace(/\./g, '/')}`, `  ${v.module.name}${ps} ${u} (${conns.join(', ')});`);
      });
      const wrapper = ['// generated by ICDesigner: the Verilog blocks of one simulation, simulated together by Icarus Verilog',
        '`timescale 1ns/1ps', 'module icd_cosim (', decl.join(',\n'), ');', ...(held.length ? ['  // inputs: X until #0 at time 0, then the analog side\'s value (an edge at t = 0)', ...held] : []), ...body, 'endmodule', ''].join('\n');
      const vec = (g) => (g.length ? `[${g.join(' ')}]` : 'NULL');
      models.push(`.model icd_cosim d_cosim simulation="ivlng" sim_args=["icd_cosim.vvp"] lib_args=["./libvvp.so" "./ivlng.vpi"] delay=${cosimDelay != null ? cosimDelay : 1e-12}`);
      const line = `Aicd_cosim ${vec(groups.in)} ${vec(groups.out)}${groups.inout.length ? ' ' + vec(groups.inout) : ''} icd_cosim`;
      const sources = [...new Set([...vlUsed.values()].map((u) => u.src))];
      return { wrapper, line, sources, blocks: occ.length };
    }

    function subckt(lib, cell, view, sym, path) {
      const k = `${lib}/${cell}/${view}`;
      if (done.has(k)) return done.get(k);
      if (path.split('/').length > 64) { errors.push(`hierarchy too deep at ${lib} ${cell} (recursive instance?)`); return null; }
      const name = subcktName(lib, cell);
      done.set(k, name);
      const b = body(lib, cell, view, path, name);
      if (!b.conn) return null;
      const ports = sym.pins.map((p) => {
        if (b.conn.portNet[p.name] == null) { errors.push(`${lib} ${cell}: symbol pin ${p.name} has no pin in the schematic`); return net(p.name); }
        return net(b.conn.portNet[p.name]);
      });
      for (const pn of Object.keys(b.conn.portNet)) if (!sym.pins.some((p) => p.name === pn)) warnings.push(`${lib} ${cell}: schematic pin ${pn} is not on the symbol`);
      subckts.push(vk ? [cmt(`${lib} ${cell} ${view}`), `subckt ${name} (${ports.map(Vacask.node).join(' ')})`, ...b.lines.map((l) => '  ' + l), 'ends'].join('\n')
        : [`* ${lib} ${cell} ${view}`, `.subckt ${name} ${ports.join(' ')}`, ...b.lines, `.ends ${name}`].join('\n'));
      return name;
    }

    let topText = '';
    let topPorts = [];
    const topType = ws.viewType(top.lib, top.cell, top.view);
    if (topType !== 'schematic') errors.push(`${top.lib} ${top.cell} ${top.view} is not a schematic`);
    else if (opts.top === 'subckt') {
      const sch = ws.read(top.lib, top.cell, top.view);
      const sym = ws.symbol(top.lib, top.cell, 'symbol') || { pins: (sch.pins || []).map((p) => ({ name: p.name })) };
      const name = subckt(top.lib, top.cell, top.view, sym, '');
      topPorts = sym.pins.map((p) => p.name);
      topText = '';
      if (name !== top.cell) warnings.push(`top cell netlisted as ${name}`);
    } else {
      const b = body(top.lib, top.cell, top.view, '', '');
      topText = b.lines.join('\n');
    }
    const cs = mode === 'sim' && opts.top !== 'subckt' && !vk ? cosim('') : null;
    if (cs) topText += `\n* the Verilog blocks (one Icarus Verilog simulation: icd_cosim.v)\n${cs.line}`;
    return { topText, subckts, includes, globals, models, errors, warnings, extractedUsed, missingExtract, stdcellsUsed, techs, topPorts, vaUsed, vlUsed, cosim: cs, sim, used,
      vacaskLoads: [...vacaskLoads], vacaskIcs, vacaskSources, vacaskPdks: [...vacaskPdks], vacaskStdcells: [...vacaskStdcells] };
  }

  // a net inside a cell of the top schematic, from an instance path "dut/x1/n3" (or dut.x1.n3; schematic instance names,
  // then the net): the simulator's hierarchical node name, ngspice Xdut.Xx1.n3, Xyce Xdut:Xx1:n3. A net that is a pin of
  // its cell is the net it connects to in the parent (a subcircuit has no node of its own for a pin), a global net
  // (ground, a supply symbol) its global name. Errors name the part of the path that does not resolve.
  // viewFor(lib, cell, instPath): the view an instance is netlisted from
  function resolveHier(ws, top, path, viewFor, sim) {
    const parts = String(path == null ? '' : path).trim().split(/[/.]/).filter(Boolean);
    const what = `hierarchical net ${String(path || '').trim() || '(empty)'}`;
    if (parts.length < 2) throw new Error(`${what}: give the instance path and the net, e.g. dut/tp`);
    const netName = parts.pop();
    const ci = (list, n) => list.find((x) => x === n) || list.find((x) => x.toLowerCase() === n.toLowerCase());
    const level = (lib, cell, view, inst) => {
      const sch = ws.read(lib, cell, view);
      if (!sch) throw new Error(`${what}: cannot read ${lib} ${cell} ${view}`);
      return { lib, cell, view, sch, conn: Conn.extract(ws, sch), inst };
    };
    const levels = [level(top.lib, top.cell, top.view, null)];
    let ipath = '';
    for (const name of parts) {
      const L = levels[levels.length - 1];
      const insts = L.sch.instances || [];
      const iname = ci(insts.map((i) => i.name), name);
      const inst = insts.find((i) => i.name === iname);
      if (!inst) throw new Error(`${what}: ${L.lib} ${L.cell} has no instance ${name}`);
      if (Tech.device(inst.lib, inst.cell) || ws.isStdcell(inst.lib)) throw new Error(`${what}: ${inst.name} is a device (${inst.cell}), not a cell with nets inside`);
      ipath += '/' + inst.name;
      const v = viewFor(inst.lib, inst.cell, ipath);
      if (!v || ws.viewType(inst.lib, inst.cell, v) !== 'schematic') throw new Error(`${what}: ${inst.name} (${inst.lib} ${inst.cell}) is netlisted from its ${v || 'missing'} view, which has no nets to reach`);
      levels.push(level(inst.lib, inst.cell, v, inst));
    }
    let k = levels.length - 1;
    let nm = ci([...levels[k].conn.nets.keys()], netName);
    if (nm == null) throw new Error(`${what}: ${levels[k].lib} ${levels[k].cell} has no net ${netName}`);
    const isGlobal = (L, n) => n === '0' || (L.sch.instances || []).some((i) => { const d = Tech.device(i.lib, i.cell); return d && d.global && d.global(i.params || {}) === n; });
    while (k > 0) {
      if (isGlobal(levels[k], nm)) return net(nm);
      const pinName = Object.keys(levels[k].conn.portNet).find((p) => levels[k].conn.portNet[p] === nm);
      if (pinName == null) break;
      const up = levels[k - 1].conn.instNets.get(levels[k].inst.id) || {};
      if (up[pinName] == null) throw new Error(`${what}: pin ${pinName} of ${levels[k].inst.name} is not connected`);
      nm = up[pinName];
      k--;
    }
    if (k === 0) return net(nm);
    const xs = levels.slice(1, k + 1).map((L) => elemName('X', L.inst.name));
    return [...xs, net(nm)].join(sim === 'xyce' ? ':' : '.');
  }

  // the hierarchical node name of a net path (see resolveHier) for a top cellview, with the default view list or opts
  // { viewList, cellBindings, instBindings, sim }; throws with the reason when the path does not resolve
  function hierNet(ws, top, path, opts = {}) {
    const viewList = opts.viewList || DEFAULT_VIEW_LIST, cb = opts.cellBindings || {}, ib = opts.instBindings || {};
    const viewFor = (lib, cell, p) => ib[p] || cb[lib + '/' + cell] || viewList.find((v) => ws.hasView(lib, cell, v)) || null;
    return resolveHier(ws, top, path, viewFor, opts.sim || 'ngspice');
  }

  // XSPICE event node name: no brackets (they delimit port vectors)
  function dnet(name) { return net(name).replace(/\[/g, '_').replace(/\]/g, '').replace(/[^A-Za-z0-9_]/g, '_'); }

  // a parameter value on a .model line: numbers and strings as given, expressions (design variables) in braces
  function vaValue(s, decl) {
    if (decl && decl.type === 'string') return /^".*"$/.test(s) ? s : `"${s}"`;
    if (/^\{.*\}$/.test(s) || /^".*"$/.test(s) || !Number.isNaN(parseSI(s))) return s;
    return `{${s}}`;
  }
  // ngspice's OSDI loader: one pre_osdi per compiled file (in its own .control block, read before the circuit)
  function osdiLoads(nl) {
    const files = [...new Set([...(nl.vaUsed || new Map()).values()].map((u) => u.osdi))];
    if (!files.length) return [];
    return ['* compiled Verilog-A models (OpenVAF)', '.control', ...files.map((f) => `pre_osdi ${/\s/.test(f) ? '"' + f + '"' : f}`), '.endc', ''];
  }

  // Simulation deck for ngspice. setup: { title, tech, models: [{file, section}], vars: {}, temp, options, control: [lines] }
  function simDeck(ws, top, setup, nl) {
    const t = Tech.get(setup.tech);
    const L = [`* ${setup.title || `${top.lib} ${top.cell} ${top.view}`}`, `* netlisted by ICDesigner ${new Date().toISOString()}`, ''];
    const vars = Object.entries(setup.vars || {}).filter(([k, v]) => k && String(v).trim() !== '');
    if (vars.length) L.push('* design variables', ...vars.map(([k, v]) => `.param ${k}=${Tech.value(v)}`), '');
    L.push('* models');
    for (const m of setup.models || []) if (m.enabled !== false && m.file) L.push(m.section ? `.lib "${m.file}" ${m.section}` : `.include "${m.file}"`);
    for (const techId of nl.stdcellsUsed) L.push(`.include "${Tech.get(techId).stdcell().spice}"`);
    for (const rec of nl.extractedUsed.values()) L.push(`.include "${rec.file}"`);
    for (const inc of setup.includes || []) if (inc) L.push(`.include "${inc}"`);
    L.push('');
    if (nl.globals.size) L.push(`.global ${[...nl.globals].join(' ')}`, '');
    if (nl.models.length) L.push(...nl.models, '');
    if (nl.subckts.length) L.push(...nl.subckts, '');
    L.push(`* top cell ${top.lib} ${top.cell}`, nl.topText, '');
    if (setup.temp != null && String(setup.temp) !== '') L.push(`.temp ${setup.temp}`);
    if (setup.options) L.push(`.options ${setup.options}`);
    if (setup.extraLines) L.push(setup.extraLines);
    L.push('', ...osdiLoads(nl), '.control', ...(setup.control || []), '.endc', '', '.end', '');
    void t;
    return L.join('\n');
  }

  // Xyce deck for one analysis. setup: as for simDeck, with analysis (the statement, e.g. ".tran 1p 10n") and the
  // models already mapped to the PDK's Xyce model files. Results go to a raw file (Xyce -r).
  function xyceDeck(ws, top, setup, nl) {
    const L = [`* ${setup.title || `${top.lib} ${top.cell} ${top.view}`}`, `* netlisted by ICDesigner for Xyce ${new Date().toISOString()}`, ''];
    const vars = Object.entries(setup.vars || {}).filter(([k, v]) => k && String(v).trim() !== '');
    if (vars.length) L.push('* design variables', ...vars.map(([k, v]) => `.param ${k}=${Tech.value(v)}`), '');
    L.push('* models');
    for (const m of setup.models || []) if (m.enabled !== false && m.file) L.push(m.section ? `.lib "${m.file}" ${m.section}` : `.include "${m.file}"`);
    for (const techId of nl.stdcellsUsed) L.push(`.include "${Tech.get(techId).stdcell().spice}"`);
    for (const rec of nl.extractedUsed.values()) L.push(`.include "${rec.file}"`);
    for (const inc of setup.includes || []) if (inc) L.push(`.include "${inc}"`);
    L.push('');
    if (nl.globals.size) L.push(`.global ${[...nl.globals].join(' ')}`, '');
    if (nl.models.length) L.push(...nl.models, '');
    if (nl.subckts.length) L.push(...nl.subckts, '');
    L.push(`* top cell ${top.lib} ${top.cell}`, nl.topText, '');
    if (setup.temp != null && String(setup.temp) !== '') L.push(`.options device temp=${setup.temp}`);
    if (setup.options) L.push(`.options ${setup.options}`);
    if (setup.extraLines) L.push(setup.extraLines);
    L.push('', setup.analysis, '', '.end', '');
    return L.join('\n');
  }

  // LVS netlist of a cell (schematic side). For IHP (KLayout) the standard cells are read from the PDK's CDL.
  function lvsDeck(ws, top, nl, techId) {
    const L = [`* LVS netlist of ${top.lib} ${top.cell} (ICDesigner)`];
    if (techId === 'ihp-sg13g2' && nl.stdcellsUsed.size) L.push(`.include "${Tech.pdkRoot()}/ihp-sg13g2/libs.ref/sg13g2_stdcell/cdl/sg13g2_stdcell.cdl"`);
    for (const rec of nl.extractedUsed.values()) L.push(`.include "${rec.file}"`);
    L.push(...nl.subckts, '.end', '');
    return L.join('\n');
  }

  return { build, simDeck, xyceDeck, lvsDeck, net, dnet, elemName, numeric, hierNet, DEFAULT_VIEW_LIST, LVS_VIEW_LIST };
})();

if (typeof module !== 'undefined') module.exports = { Conn, Netlist };
