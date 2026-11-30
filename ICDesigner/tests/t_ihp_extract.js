// ICD_TEST_JS (Library Manager): IHP extraction for simulation through the app's own paths (LayoutDB, Flow.extractForSim,
// Flow.lvs, Netlist.build) on both extraction paths, "devices only" (KLayout) and "devices + parasitic capacitance" (Magic,
// cross-checked against KLayout). tests/run.sh tests/t_ihp_extract.js <out>. Scratch workspace <out>/ws, library ext_ihp.
//   fingers   one MOSFET wired as one transistor (poly bar, Metal2 source and drain bars, tap): nmos 44u/16
//             fingers, 2u/1, 4u/2, pmos 6u/3. Drain and source capacitance at 2.4 GHz (off, 0.6 V) from the extracted
//             netlist against the schematic's device line (ng, no as/ad): within 1 % on both paths (Magic: without its
//             wiring capacitors; the total with them is reported); the single-finger line carries no ng; the 16-finger
//             cell matches its schematic in plain LVS
//   inductor  tank = cell ind (inductor3 20u/2.1u/244u, 2 turns, pins la lb ct; em_model view: the fitted model of
//             LCDCO dco_ind, tests/fixtures/em/dco_ind_em_model.json) + a 20x20 MIM from la to cm. Resonance at la (lb, ct,
//             cm, sub grounded) and impedance at ct (la, lb grounded, the planted asymmetric check: centre tap against the
//             ends) from the extracted netlist against the tank schematic netlisted with the em_model view: f0 within
//             0.1 % (devices only); swapping la and ct in the extracted call moves both by more than 1 %. The same with
//             ind as a black-box cell. Without an em_model view the extraction is refused with "Create Model" in the text.
//             With parasitic capacitance: extracts in one step, the shift of f0 by the wiring is reported
//   varactor  varactor 3.74u/0.3u + nmos 4u/2 (its drain on the varactor's well, an unlabelled net) + MIM 7u: with
//             parasitic capacitance in one step, device tally equal to KLayout's, the varactor line from KLayout on Magic's
//             nodes; C at g1 for three gate biases from the extracted netlist against the schematic lines: devices only
//             equal, with wiring = schematic + Magic's capacitors on g1 (reported)
//   dummy     a real rppd, a dummy drawn on GatPoly without PolyRes (Magic: a shorted rppd) and a dummy of plain
//             GatPoly (no device for either tool): with parasitic capacitance the shorted one is left out with a warning
//             that names it and its position; the warning list also holds Magic's own warning (two labels on one net)
//   bbtouch   black box bbx (plain shapes: a Metal2/Via2/Metal3 lead with pin a, a Metal3 U with pins p and n, a
//             Metal2 piece without a pin; model a -1k- p -2k- n), on both paths: a wire onto pin a's shape (a) and onto
//             its lead away from the pin shape (b; b2 from Metal3 through a Via2) connects to a; a wire on the pinless
//             piece (c) is refused with cell, placement, layer and position, a wire on the U away from p and n (d) with
//             the pins named; a strap over pin a's shape along the lead (e) gives the netlist of (a); two placements,
//             the second MXR90 (f), each with a wire on its lead; net wp on p's shape that also touches the U (g)
//             accepted; wa on the pin shape and wb on the lead (h) end on one node; pin n left without wiring (o): one
//             warning that names it, a and p connected (no other case warns of an open pin)
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  for (const [g, f] of [['Netlist', '../shared/netlist.js'], ['LayoutDB', '../shared/layoutdb.js'], ['Flow', '../shared/flow.js']]) if (typeof window[g] === 'undefined') await load(f);
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  const lib = 'ext_ihp', T = 'ihp-sg13g2', DEV = 'sg13g2_pr';
  ws.createLib(lib, T, dir + '/' + lib);
  LM.openWorkspace(dir);
  const t = Tech.get(T);
  const tools = Host.tools().tools;
  const R = { groups: {} };
  const group = (name, pass, detail) => { R.groups[name] = { pass: !!pass, ...detail }; };
  const M = `${Tech.pdkRoot()}/ihp-sg13g2/libs.tech/ngspice/models`;
  const rel = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b ? Math.abs(a / b - 1) : null);
  const r4 = (x) => (Number.isFinite(x) ? +x.toPrecision(6) : x);

  // ---------------------------------------------------------------- helpers
  const inst = (cell, params, name, x = 0, y = 0, l = DEV, view = 'layout') => ({ id: 'i_' + name, name, lib: l, cell, view, x, y, orient: 'R0', params });
  async function devGeom(i) {
    const pc = LayoutDB.pcellOf(ws, i);
    const g0 = await Flow.ensurePcells(ws, [pc]);
    if (!g0.ok) throw new Error(`${i.cell}: ${JSON.stringify(g0.errors)}`);
    const src = LayoutDB.readGds(pc.gds);
    const c = src.cells.get(pc.cellName);
    const s = LayoutDB.gdsScale(src);
    const polys = (l, d) => c.boundaries.filter((b) => b.l === l && b.d === d).map((b) => { const p = []; for (let k = 0; k < b.xy.length; k += 2) p.push([b.xy[k] * s, b.xy[k + 1] * s]); return p; });
    const box = (p) => [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))];
    return { polys, box, c, s, texts: c.texts.map((x) => ({ l: x.l, t: x.t, s: x.s, x: x.x * s, y: x.y * s })) };
  }
  // the pin box (metal pin purpose) under a text of the given layer and string
  function textPin(g, layer, str) {
    const x = g.texts.find((q) => q.l === layer[0] && q.t === layer[1] && q.s === str);
    if (!x) return null;
    for (const m of t.metals) for (const p of g.polys(m.pin[0], m.pin[1])) {
      const b = g.box(p).map(Math.round);
      if (x.x >= b[0] && x.x <= b[2] && x.y >= b[1] && x.y <= b[3]) return { metal: m.name, b };
    }
    return null;
  }
  const off = (b, dx, dy) => [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
  // MOSFET fingers wired into one transistor: gate bar with a contact pad, sources (even strips) on a Metal2 bar at the
  // bottom, drains (odd strips) on a Metal2 bar at the top, through Via1 (as tests/t_ihp_lvs.js)
  function mosRouting(g, id) {
    const act = g.polys(1, 0).map(g.box).reduce((a, x) => [Math.min(a[0], x[0]), Math.min(a[1], x[1]), Math.max(a[2], x[2]), Math.max(a[3], x[3])]);
    // the PCell draws some Metal1 strips twice (pmos): one per position
    const strips = [...new Map(g.polys(8, 0).map(g.box).filter((b) => b[1] <= act[1] + 1 && b[3] >= act[3] - 1).map((b) => [b.map(Math.round).join(','), b])).values()].sort((a, b) => a[0] - b[0]);
    const gates = g.polys(5, 0).map(g.box).sort((a, b) => a[0] - b[0]);
    const shapes = [];
    const rect = (l, b) => shapes.push({ id: `${id}r${shapes.length}`, t: 'rect', l, b: b.map(Math.round) });
    const y0 = act[3] + 100, y1 = act[3] + 300;
    rect([5, 0], [gates[0][0], y0, gates[gates.length - 1][2], y1]);
    const cx = (gates[0][0] + gates[0][2]) / 2, cy = (y0 + y1) / 2;
    rect([6, 0], [cx - 80, cy - 80, cx + 80, cy + 80]);
    const pad = [cx - 130, cy - 90, cx + 130, cy + 90];
    rect([8, 0], pad);
    const bars = {};
    for (const [k, y, n] of [[0, act[1] + 300, 'S'], [1, act[3] - 300, 'D']]) {
      const mine = strips.filter((_, i) => i % 2 === k);
      for (const b of mine) { const x = (b[0] + b[2]) / 2; rect([19, 0], [x - 95, y - 95, x + 95, y + 95]); }
      bars[n] = [mine[0][0] - 100, y - 150, mine[mine.length - 1][2] + 100, y + 150].map(Math.round);
      rect([10, 0], bars[n]);
    }
    return { shapes, act, term: { S: { metal: 'Metal2', b: bars.S }, D: { metal: 'Metal2', b: bars.D }, G: { metal: 'Metal1', b: pad.map(Math.round) } } };
  }
  const TAP_M1 = [140, 90, 640, 690];       // Metal1 of ptap1 / ntap1 (0.78u x 0.78u)
  const pin = (name, metal, b) => ({ id: 'p_' + name, name, metal, dir: 'inout', b: b.map(Math.round) });
  // schematic: instances with their pins on nets; a net named in ports gets a pin (once), the others a label
  function schematic(cell, insts, nets, ports) {
    const pins = [], labels = [], done = new Set();
    for (const i of insts) {
      for (const p of Conn.instPins(ws, i)) {
        const n = nets[i.name] && nets[i.name][p.name];
        if (!n) continue;
        if (ports.includes(n) && !done.has(n)) { done.add(n); pins.push({ id: `p_${n}`, name: n, dir: 'inout', x: p.x, y: p.y, orient: 'R0' }); }
        else labels.push({ id: `l_${i.name}_${p.name}`, text: n, x: p.x, y: p.y });
      }
    }
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'schematic', 'schematic', { instances: insts, wires: [], pins, labels, notes: [] });
    ws.write(lib, cell, 'symbol', 'symbol', ICDDemo.symbolFor(ports.map((n) => ({ name: n, dir: 'inout' })), cell));
  }
  // ngspice batch run; returns { vals: { KEY: number }, log }
  async function spice(name, lines) {
    const rdir = `${OUT}/runs/${name}`;
    Host.fs.rm(rdir); Host.fs.mkdir(rdir);
    Host.fs.writeText(rdir + '/in.cir', lines.join('\n') + '\n');
    const log = [];
    await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'in.cir'], cwd: rdir, env: { ...Tech.spiceEnv(T), OMP_NUM_THREADS: '1' }, timeout: 600 }, (l) => log.push(l));
    const vals = {};
    for (const l of log) { const m = /^(\w+)\s+(-?[\d.]+(?:e[+-]?\d+)?)\s*$/i.exec(l.trim()); if (m && /^[A-Z][A-Z0-9_]*$/.test(m[1])) vals[m[1]] = +m[2]; }
    return { vals, log: log.slice(-12) };
  }
  // the extracted subcircuit's ports mapped to node names of the test deck
  const call = (e, map, name = 'XE') => `${name} ${e.ports.map((p) => map[p] || `nc_${p}`).join(' ')} ${e.subckt}`;
  const noCaps = (file) => { const out = file.replace(/\.cir$/, '_nocap.cir'); Host.fs.writeText(out, (Host.fs.readText(file) || '').split('\n').filter((l) => !/^C\d/i.test(l)).join('\n')); return out; };
  const extract = async (cell, parasitics, extraction = null) => {
    const lines = [];
    const e = await Flow.extractForSim(ws, lib, cell, 'layout', { parasitics, extraction, log: (l) => lines.push(String(l)) });
    e.logLines = lines;
    e.text = e.ok ? Host.fs.readText(e.file) || '' : '';
    return e;
  };
  const xlines = (e) => e.text.split('\n').filter((l) => /^X/i.test(l));

  // ---------------------------------------------------------------- fingers
  const fing = {};
  const MOS = [{ key: 'n16', cell: 'sg13_lv_nmos', w: '44u', ng: 16 }, { key: 'n1', cell: 'sg13_lv_nmos', w: '2u', ng: 1 },
    { key: 'n2', cell: 'sg13_lv_nmos', w: '4u', ng: 2 }, { key: 'p3', cell: 'sg13_lv_pmos', w: '6u', ng: 3 }];
  for (const d of MOS) {
    const r = { };
    try {
      const params = { w: d.w, l: '0.13u', ng: String(d.ng), m: '1' };
      const mi = inst(d.cell, params, 'M1');
      const g = await devGeom(mi);
      const rt = mosRouting(g, 'm');
      const pm = d.cell.includes('pmos');
      const tap = inst(pm ? 'ntap1' : 'ptap1', { w: '0.78u', l: '0.78u' }, 'T1', -1300, 0);
      const cell = 'mos_' + d.key;
      ws.createCell(lib, cell);
      ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, instances: [mi, tap], shapes: rt.shapes,
        pins: [pin('d', 'Metal2', rt.term.D.b), pin('s', 'Metal2', rt.term.S.b), pin('g', 'Metal1', rt.term.G.b), pin('b', 'Metal1', off(TAP_M1, -1300, 0))] });
      schematic(cell, [inst(d.cell, params, 'M1', 0, 0, DEV, 'symbol')], { M1: { D: 'd', G: 'g', S: 's', B: 'b' } }, ['d', 'g', 's', 'b']);
      const vg = pm ? '1.2' : '0';
      for (const side of ['d', 's']) {
        const other = side === 'd' ? 's' : 'd';
        const bias = [`VD ${side} 0 dc 0.6 ac 1`, `VO ${other} 0 dc 0.6`, `VG g 0 ${vg}`, `VB b 0 ${vg}`];
        const ctl = ['.control', 'ac lin 1 2.4g 2.4g', 'let c = imag(-i(VD))/(2*pi*2.4e9)*1e15', 'echo CAPF $&c', 'quit', '.endc', '.end'];
        const lib0 = `.lib "${M}/cornerMOSlv.lib" mos_tt`;
        const s0 = await spice(`${cell}_${side}_sch`, [`* ${cell} schematic`, lib0, ...bias, `XA d g s b ${d.cell} w=${d.w} l=0.13u ng=${d.ng} m=1`, ...ctl]);
        r[`${side}_schematic_fF`] = r4(s0.vals.CAPF);
        for (const par of ['none', 'c']) {
          const e = await extract(cell, par);
          if (!e.ok) { r[`${par}_error`] = e.error; continue; }
          if (side === 'd') r[`line_${par}`] = xlines(e)[0];
          const map = { d: 'd', g: 'g', s: 's', b: 'b' };
          const s1 = await spice(`${cell}_${side}_${par}`, [`* ${cell} extracted ${par}`, lib0, ...bias, `.include "${e.file}"`, call(e, map), ...ctl]);
          r[`${side}_${par}_fF`] = r4(s1.vals.CAPF);
          if (par === 'c') {
            const s2 = await spice(`${cell}_${side}_cdev`, [`* ${cell} extracted c, devices only`, lib0, ...bias, `.include "${noCaps(e.file)}"`, call(e, map), ...ctl]);
            r[`${side}_c_devices_fF`] = r4(s2.vals.CAPF);
          }
        }
        r[`${side}_err_klayout`] = rel(r[`${side}_none_fF`], r[`${side}_schematic_fF`]);
        r[`${side}_err_magic_devices`] = rel(r[`${side}_c_devices_fF`], r[`${side}_schematic_fF`]);
      }
      if (d.key === 'n16') {
        const l = await Flow.lvs(ws, lib, cell, 'layout', 'schematic');
        r.lvs = { ok: l.ok, match: l.match, error: l.error, devices: l.details ? [l.details.layout_devices, l.details.schematic_devices] : null };
      }
      const ngOk = d.ng === 1 ? !/\bng=/.test(r.line_none || '') && !/\bng=/.test(r.line_c || '') : new RegExp(`\\bng=${d.ng}\\b`).test(r.line_none || '') && new RegExp(`\\bng=${d.ng}\\b`).test(r.line_c || '');
      r.pass = ['d', 's'].every((sd) => r[`${sd}_err_klayout`] != null && r[`${sd}_err_klayout`] < 0.01 && r[`${sd}_err_magic_devices`] != null && r[`${sd}_err_magic_devices`] < 0.01)
        && ngOk && (!r.lvs || r.lvs.match === true);
    } catch (err) { r.error = String(err && err.stack || err); r.pass = false; }
    fing[d.key] = r;
  }
  group('fingers', Object.values(fing).every((x) => x.pass), fing);

  // ---------------------------------------------------------------- inductor
  const ind = {};
  try {
    const IND = { w: '20u', s: '2.1u', d: '244u', nr_r: '2', l: '', r: '', blockqrc: '1', subE: '0' };
    const li = inst('inductor3', IND, 'L1');
    const g = await devGeom(li);
    const tp = { LA: textPin(g, [27, 25], 'LA'), LB: textPin(g, [27, 25], 'LB'), LC: textPin(g, [27, 25], 'LC') };
    if (!tp.LA || !tp.LB || !tp.LC) throw new Error('inductor terminals not found: ' + JSON.stringify(tp));
    ws.createCell(lib, 'ind');
    ws.write(lib, 'ind', 'layout', 'layout', { dbu: 0.001, instances: [li], shapes: [], pins: [pin('la', tp.LA.metal, tp.LA.b), pin('lb', tp.LB.metal, tp.LB.b), pin('ct', tp.LC.metal, tp.LC.b)] });
    ws.write(lib, 'ind', 'symbol', 'symbol', ICDDemo.symbolFor(['la', 'lb', 'ct', 'sub'].map((n) => ({ name: n, dir: 'inout' })), 'ind'));
    // the tank: ind, a MIM from la (TopMetal1 wire onto the la lead) to cm, a substrate tap
    const MIM = { w: '20u', l: '20u', m: '1' };
    const mx = -80000, my = -60000;
    const tank = { dbu: 0.001, instances: [inst('ind', {}, 'XL', 0, 0, lib), inst('cap_cmim', MIM, 'C1', mx, my), inst('ptap1', { w: '0.78u', l: '0.78u' }, 'T1', 40000, -40000)],
      shapes: [{ id: 'w1', t: 'rect', l: [126, 0], b: [-70000, -50000, -60000, -8000] }, { id: 'w2', t: 'rect', l: [126, 0], b: [-70000, -10000, -22000, 0] }],
      pins: [pin('la', 'TopMetal1', [-50000, -10000, -40000, -5000]), pin('lb', tp.LB.metal, tp.LB.b), pin('ct', tp.LC.metal, tp.LC.b),
        pin('cm', 'Metal5', [mx - 500, my - 500, mx + 500, my + 500]), pin('sub', 'Metal1', off(TAP_M1, 40000, -40000))] };
    ws.createCell(lib, 'tank');
    ws.write(lib, 'tank', 'layout', 'layout', tank);
    schematic('tank', [inst('ind', {}, 'XL', 0, 0, lib, 'symbol'), inst('cap_cmim', MIM, 'C1', 400, 0, DEV, 'symbol')],
      { XL: { la: 'la', lb: 'lb', ct: 'ct', sub: 'sub' }, C1: { P: 'la', M: 'cm' } }, ['la', 'lb', 'ct', 'cm', 'sub']);
    // without a model view: refused, with the way to make one
    const e0 = await extract('tank', 'none');
    ind.refusal = { ok: e0.ok, error: e0.error, pass: e0.ok === false && /Create Model/.test(e0.error || '') && /no simulation model for inductors/.test(e0.error || '') };
    // the model view (EM fit of LCDCO dco_ind: pins la lb ct sub)
    const fx = Host.fs.readJSON(Host.path.join(Host.launch.flow, '..', 'tests', 'fixtures', 'em', 'dco_ind_em_model.json'));
    ws.write(lib, 'ind', 'em_model', 'schematic', fx);
    // reference: the tank schematic with ind from its em_model view (ind has no schematic view)
    const nl = Netlist.build(ws, { lib, cell: 'tank', view: 'schematic' }, { mode: 'sim', top: 'subckt', sim: 'ngspice' });
    if (nl.errors.length) throw new Error('tank schematic: ' + nl.errors.join('; '));
    const refFile = `${OUT}/runs/tank_ref.cir`;
    Host.fs.mkdir(`${OUT}/runs`);
    Host.fs.writeText(refFile, nl.subckts.join('\n') + '\n');
    const refPorts = nl.topPorts;
    // la: the resonance (phase of the impedance through zero, coarse then fine sweep); ct: the inductance seen at the centre
    // tap at 2.4 GHz, Im(Z)/w (the MIM is shorted there)
    const ctl = (node) => (node === 'la'
      ? ['.control', 'ac lin 4001 0.5g 40g', `meas ac f0 when vp(${node})=0 fall=1`, 'let lo = f0*0.98', 'let hi = f0*1.02', 'echo FC $&f0',
        'ac lin 4001 $&lo $&hi', `meas ac f1 when vp(${node})=0 fall=1`, 'echo FF $&f1', 'quit', '.endc', '.end']
      : ['.control', 'ac lin 1 2.4g 2.4g', `let lx = imag(v(${node}))/(2*pi*2.4e9)`, 'echo FF $&lx', 'quit', '.endc', '.end']);
    const capLib = `.lib "${M}/cornerCAP.lib" cap_typ`;
    // at la: lb, ct, cm, sub grounded; at ct: la, lb grounded (the MIM shorted)
    const drive = { la: ['I1 0 la ac 1', 'Vlb lb 0 0', 'Vct ct 0 0', 'Vcm cm 0 0', 'Vsb sub 0 0'], ct: ['I1 0 ct ac 1', 'Vla la 0 0', 'Vlb lb 0 0', 'Vcm cm 0 0', 'Vsb sub 0 0'] };
    const f0 = async (tag, file, ports, sub, node) => {
      const s = await spice(`tank_${tag}_${node}`, [`* tank ${tag} at ${node}`, capLib, ...drive[node], `.include "${file}"`, `XT ${ports.join(' ')} ${sub}`, ...ctl(node)]);
      return { f: s.vals.FF, log: s.vals.FF ? undefined : s.log };
    };
    const ref = { la: await f0('ref', refFile, refPorts, 'tank', 'la'), ct: await f0('ref', refFile, refPorts, 'tank', 'ct') };
    ind.schematic = { f0_la_GHz: r4(ref.la.f / 1e9), L_ct_nH: r4(ref.ct.f * 1e9), log: ref.la.log || ref.ct.log };
    for (const [tag, par, ext] of [['device', 'none', null], ['device_c', 'c', null], ['cell', 'none', { blackboxes: [{ lib, cell: 'ind', view: 'em_model' }] }],
      ['cell_c', 'c', { blackboxes: [{ lib, cell: 'ind', view: 'em_model' }] }]]) {
      const e = await extract('tank', par, ext);
      const r = { ok: e.ok, error: e.error, ports: e.ports, lines: e.ok ? xlines(e) : null, warnings: e.warning_list };
      if (e.ok) {
        const la = await f0(tag, e.file, e.ports, e.subckt, 'la');
        const ct = await f0(tag, e.file, e.ports, e.subckt, 'ct');
        r.f0_la_GHz = r4(la.f / 1e9); r.L_ct_nH = r4(ct.f * 1e9);
        r.err_la = rel(la.f, ref.la.f); r.err_ct = rel(ct.f, ref.ct.f);
        if (tag === 'device') {
          // planted: la and ct swapped in the model call
          const sw = e.file.replace(/\.cir$/, '_swapped.cir');
          const txt = e.text.split('\n').map((l) => {
            if (!/^XL/i.test(l)) return l;
            const tk = l.split(/\s+/);
            const a = tk.indexOf('la'), c = tk.indexOf('ct');
            if (a > 0 && c > 0) [tk[a], tk[c]] = [tk[c], tk[a]];
            return tk.join(' ');
          }).join('\n');
          Host.fs.writeText(sw, txt);
          const sla = await f0('swapped', sw, e.ports, e.subckt, 'la'), sct = await f0('swapped', sw, e.ports, e.subckt, 'ct');
          r.swapped = { f0_la_GHz: r4(sla.f / 1e9), L_ct_nH: r4(sct.f * 1e9), shift_la: rel(sla.f, ref.la.f), shift_ct: rel(sct.f, ref.ct.f) };
        }
        const tol = par === 'none' ? 0.001 : 0.05;
        r.pass = r.err_la != null && r.err_la < tol && r.err_ct != null && r.err_ct < tol && (!r.swapped || (r.swapped.shift_la > 0.01 || !Number.isFinite(r.swapped.shift_la)) && (r.swapped.shift_ct > 0.01 || !Number.isFinite(r.swapped.shift_ct)));
      } else r.pass = false;
      ind[tag] = r;
    }
  } catch (err) { ind.error = String(err && err.stack || err); }
  group('inductor', !ind.error && ['refusal', 'device', 'device_c', 'cell', 'cell_c'].every((k) => ind[k] && ind[k].pass), ind);

  // ---------------------------------------------------------------- varactor
  const vr = {};
  try {
    const VAR = { w: '3.74u', l: '0.3u', Nx: '1' };
    const vi = inst('sg13_hv_svaricap', VAR, 'C1');
    const gv = await devGeom(vi);
    const vt = { G1: textPin(gv, [63, 0], 'G1'), G2: textPin(gv, [63, 0], 'G2'), W: textPin(gv, [63, 0], 'W') };
    if (!vt.G1 || !vt.G2 || !vt.W) throw new Error('varactor terminals not found: ' + JSON.stringify(vt));
    const MOSP = { w: '4u', l: '0.13u', ng: '2', m: '1' };
    const DX = 6000;
    const mi = inst('sg13_lv_nmos', MOSP, 'M1', DX, 0);
    const gm = await devGeom(mi);
    const rt = mosRouting(gm, 'm');
    const shapes = rt.shapes.map((s) => ({ ...s, b: off(s.b, DX, 0) }));
    // the varactor's well (W) onto the MOS drain bar: Via1 on the W strip, Metal2 across
    const wx = Math.round((vt.W.b[0] + vt.W.b[2]) / 2), wy = Math.round((vt.W.b[1] + vt.W.b[3]) / 2);
    const dbar = off(rt.term.D.b, DX, 0);
    shapes.push({ id: 'v1', t: 'via', via: 'via1', x: wx, y: wy, cols: 1, rows: 1 });
    shapes.push({ id: 'w1', t: 'rect', l: [10, 0], b: [wx - 150, wy - 150, dbar[0] + 300, wy + 150] });
    shapes.push({ id: 'w2', t: 'rect', l: [10, 0], b: [dbar[0], dbar[1], dbar[0] + 300, wy + 150] });
    const CM = { w: '7u', l: '7u', m: '1' };
    const cx0 = 12000;
    const cell = 'vmos';
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, instances: [vi, mi, inst('cap_cmim', CM, 'C2', cx0, 0), inst('ptap1', { w: '0.78u', l: '0.78u' }, 'T1', DX - 1300, 0)], shapes,
      pins: [pin('g1', vt.G1.metal, vt.G1.b), pin('g2', vt.G2.metal, vt.G2.b), pin('vg', 'Metal1', off(rt.term.G.b, DX, 0)), pin('s', 'Metal2', off(rt.term.S.b, DX, 0)),
        pin('sub', 'Metal1', off(TAP_M1, DX - 1300, 0)), pin('cp', 'TopMetal1', [cx0 + 3000, 3000, cx0 + 4000, 4000]), pin('cm', 'Metal5', [cx0 - 500, -500, cx0 + 500, 500])] });
    const ek = await extract(cell, 'none');
    const ec = await extract(cell, 'c');
    const tally = (e, who) => ((e.logLines || []).find((l) => l.startsWith(`device cross-check, ${who}:`)) || '').replace(/^device cross-check, \w+: /, '');
    vr.devices_only = { ok: ek.ok, error: ek.error, lines: ek.ok ? xlines(ek) : null };
    vr.with_c = { ok: ec.ok, error: ec.error, lines: ec.ok ? xlines(ec) : null, tally_magic: tally(ec, 'Magic'), tally_klayout: tally(ec, 'KLayout'), warnings: ec.warning_list };
    // C at g1 (g2 at the same DC, AC ground), well through the MOS (on) at 0.3 V, three gate biases
    const lv = [`.lib "${M}/cornerMOSlv.lib" mos_tt`, `.lib "${M}/cornerMOShv.lib" mos_tt`, `.lib "${M}/cornerCAP.lib" cap_typ`];
    const cv = {};
    const capsOn = (e, node) => {     // Magic's capacitors on node, in fF
      let sum = 0;
      for (const l of e.text.split('\n')) { const tk = l.split(/\s+/); if (/^C\d/i.test(l) && (tk[1] === node || tk[2] === node)) sum += parseSI(tk[3]) * 1e15; }
      return sum;
    };
    for (const vgs of ['0', '0.6', '1.2']) {
      const bias = [`VG1 g1 0 dc ${vgs} ac 1`, `VG2 g2 0 dc ${vgs}`, 'VVG vg 0 1.2', 'VS s 0 0.3', 'VSB sub 0 0', 'VCP cp 0 0', 'VCM cm 0 0'];
      const ctl = ['.control', 'op', 'ac lin 1 2.4g 2.4g', 'let c = imag(-i(VG1))/(2*pi*2.4e9)*1e15', 'echo CAPF $&c', 'quit', '.endc', '.end'];
      const sch = await spice(`vmos_sch_${vgs}`, ['* vmos schematic lines', ...lv, ...bias, 'XV g1 w g2 sub sg13_hv_svaricap w=3.74u l=0.3u Nx=1', 'XM w vg s sub sg13_lv_nmos w=4u l=0.13u ng=2 m=1',
        'XC cp cm cap_cmim w=7u l=7u m=1', ...ctl]);
      const map = { g1: 'g1', g2: 'g2', vg: 'vg', s: 's', sub: 'sub', cp: 'cp', cm: 'cm' };
      const k = ek.ok ? await spice(`vmos_none_${vgs}`, ['* vmos devices only', ...lv, ...bias, `.include "${ek.file}"`, call(ek, map), ...ctl]) : { vals: {} };
      const c = ec.ok ? await spice(`vmos_c_${vgs}`, ['* vmos with C', ...lv, ...bias, `.include "${ec.file}"`, call(ec, map), ...ctl]) : { vals: {} };
      cv[vgs] = { schematic_fF: r4(sch.vals.CAPF), devices_only_fF: r4(k.vals.CAPF), with_c_fF: r4(c.vals.CAPF), err_devices_only: rel(k.vals.CAPF, sch.vals.CAPF),
        wiring_fF: r4(c.vals.CAPF - sch.vals.CAPF), log: sch.vals.CAPF ? undefined : sch.log };
    }
    vr.cv = cv;
    vr.magic_caps_on_g1_fF = ec.ok ? r4(capsOn(ec, 'g1')) : null;
    const varLine = (vr.with_c.lines || []).find((l) => /sg13_hv_svaricap/.test(l)) || '';
    vr.pass = ek.ok && ec.ok && !!varLine && vr.with_c.tally_magic !== '' && vr.with_c.tally_magic === vr.with_c.tally_klayout
      && Object.values(cv).every((x) => x.err_devices_only != null && x.err_devices_only < 1e-3 && x.wiring_fF > 0 && Math.abs(x.wiring_fF - vr.magic_caps_on_g1_fF) < 0.25 * vr.magic_caps_on_g1_fF);
  } catch (err) { vr.error = String(err && err.stack || err); vr.pass = false; }
  group('varactor', vr.pass, vr);

  // ---------------------------------------------------------------- dummy poly resistors and warning texts
  const dm = {};
  try {
    const RP = { w: '0.5u', l: '2u', b: '0', m: '1' };
    const ri = inst('rppd', RP, 'R1', 3000, 0);
    const gr = await devGeom(ri);
    // a copy of the PCell's shapes as plain shapes: PolyRes (128/0) drawn as GatPoly (dummy 1, Magic: shorted rppd); dummy
    // 2 keeps GatPoly, contacts and Metal1 only (no SalBlock, pSD, PolyRes: plain silicided poly, no device for either tool)
    const shapes = [];
    let k = 0;
    const plain = new Set(['5/0', '6/0', '8/0']);
    for (const b of gr.c.boundaries) {
      const key = `${b.l}/${b.d}`;
      if (key === '63/0' || key === '52/0' || key === '8/2') continue;
      const p = []; for (let q = 0; q < b.xy.length; q += 2) p.push([b.xy[q] * gr.s, b.xy[q + 1] * gr.s]);
      const bx = [Math.min(...p.map((v) => v[0])), Math.min(...p.map((v) => v[1])), Math.max(...p.map((v) => v[0])), Math.max(...p.map((v) => v[1]))].map(Math.round);
      const l1 = key === '128/0' ? [5, 0] : [b.l, b.d];
      shapes.push({ id: `d1_${k++}`, t: 'rect', l: l1, b: off(bx, -3000, 0) });
      if (plain.has(key) || key === '128/0') shapes.push({ id: `d2_${k++}`, t: 'rect', l: key === '128/0' ? [5, 0] : [b.l, b.d], b: off(bx, -6000, 0) });
    }
    // both heads of each dummy on one Metal1 strip
    for (const x0 of [-3000, -6000]) {
      shapes.push({ id: `s${x0}a`, t: 'rect', l: [8, 0], b: [x0 + 400, -430, x0 + 900, -130] }, { id: `s${x0}b`, t: 'rect', l: [8, 0], b: [x0 + 400, 2130, x0 + 900, 2430] },
        { id: `s${x0}c`, t: 'rect', l: [8, 0], b: [x0 + 700, -430, x0 + 900, 2430] });
    }
    // two labels on the first dummy's strip: Magic warns that the ports are shorted
    const cell = 'dummy';
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, instances: [ri, inst('ptap1', { w: '0.78u', l: '0.78u' }, 'T1', 6000, 0)], shapes,
      pins: [pin('a', 'Metal1', [3020, -430, 3480, -130]), pin('b', 'Metal1', [3020, 2130, 3480, 2430]), pin('dm1', 'Metal1', [-2200, 0, -2100, 100]), pin('dm2', 'Metal1', [-2200, 1000, -2100, 1100]),
        pin('sub', 'Metal1', off(TAP_M1, 6000, 0))] });
    const ek = await extract(cell, 'none');
    const ec = await extract(cell, 'c');
    dm.devices_only = { ok: ek.ok, error: ek.error, lines: ek.ok ? xlines(ek) : null };
    dm.with_c = { ok: ec.ok, error: ec.error, lines: ec.ok ? xlines(ec) : null, warnings: ec.warning_list, count: ec.warnings };
    const w = ec.warning_list || [];
    const dummyW = w.filter((x) => /dummy resistor/.test(x));
    dm.pass = ek.ok && ec.ok && (dm.devices_only.lines || []).filter((l) => /rppd/.test(l)).length === 1 && (dm.with_c.lines || []).filter((l) => /rppd/.test(l)).length === 1
      && dummyW.length === 1 && /at \(-3, 0\) um/.test(dummyW[0]) && w.some((x) => /electrically shorted/i.test(x) && /dm1|dm2/.test(x)) && ec.warnings === w.length;
  } catch (err) { dm.error = String(err && err.stack || err); dm.pass = false; }
  group('dummy', dm.pass, dm);

  // ---------------------------------------------------------------- wiring on a black box's conductors
  const bt = {};
  try {
    // black box bbx: conductor A (pin a: a Metal2 lead with a Via2 and Metal3 at its far end), conductor U (pins p and n:
    // one Metal3 U), conductor Z (no pin); its model: a -1k- p -2k- n (analogLib resistors)
    const rc = (l, b) => ({ t: 'rect', l, b });
    const M2 = [10, 0], M3 = [30, 0], V2 = [29, 0];
    const bbShapes = [rc(M2, [0, 0, 10000, 1000]), rc(V2, [8600, 350, 8900, 650]), rc(M3, [8000, 0, 10000, 1000]), rc(M3, [0, 5000, 1000, 15000]),
      rc(M3, [0, 14000, 10000, 15000]), rc(M3, [9000, 5000, 10000, 15000]), rc(M2, [4000, 20000, 6000, 22000])].map((s, k) => ({ id: 'bs' + k, ...s }));
    ws.createCell(lib, 'bbx');
    ws.write(lib, 'bbx', 'layout', 'layout', { dbu: 0.001, instances: [], shapes: bbShapes,
      pins: [pin('a', 'Metal2', [0, 0, 1000, 1000]), pin('p', 'Metal3', [0, 5000, 1000, 6000]), pin('n', 'Metal3', [9000, 5000, 10000, 6000])] });
    schematic('bbx', [inst('res', { r: '1k' }, 'R1', 0, 0, 'analogLib', 'symbol'), inst('res', { r: '2k' }, 'R2', 400, 0, 'analogLib', 'symbol')],
      { R1: { P: 'a', M: 'p' }, R2: { P: 'p', M: 'n' } }, ['a', 'p', 'n']);
    // the layout around: rectangles in the black box's coordinates, placed with its placement (R0 or MXR90: (x, y) -> (y, x))
    const place = (o, dx, dy) => (b) => { const q = o === 'MXR90' ? [b[1], b[0], b[3], b[2]] : b; return [q[0] + dx, q[1] + dy, q[2] + dx, q[3] + dy]; };
    const wire = (tf, l, b, net, at) => [{ t: 'rect', l, b: tf(b) }, ...(net ? [{ t: 'label', l: [l[0], 25], text: net, at: tf([...at, ...at]) }] : [])];
    const PN = (tf, s = '') => [...wire(tf, M3, [-5000, 5200, 500, 5800], 'wp' + s, [-4500, 5500]), ...wire(tf, M3, [9500, 5200, 15000, 5800], 'wn' + s, [14500, 5500])];
    const onPin = (tf) => wire(tf, M2, [-5000, 200, 500, 800], 'wa', [-4500, 500]);
    const onLead = (tf, s = '', net = 'wa') => wire(tf, M2, [5000, -5000, 5500, 500], net + s, [5250, -4500]);
    const I = place('R0', 0, 0);
    const CASES = {
      a: [[I], [...onPin(I), ...PN(I)]],
      b: [[I], [...onLead(I), ...PN(I)]],
      b2: [[I], [...wire(I, M3, [3000, -5000, 3600, 800], 'wa', [3300, -4500]), { t: 'rect', l: V2, b: [3150, 350, 3450, 650] }, ...PN(I)]],
      c: [[I], [...onPin(I), ...PN(I), ...wire(I, M2, [5000, 21500, 5500, 30000], 'wz', [5250, 29500])]],
      d: [[I], [...onPin(I), ...PN(I), ...wire(I, M3, [5000, 14500, 5500, 30000], 'wd', [5250, 29500])]],
      e: [[I], [...wire(I, M2, [-5000, 200, 6000, 800], 'wa', [-4500, 500]), ...PN(I)]],
      f: [[I, place('MXR90', 60000, 0)], []],
      g: [[I], [...onPin(I), ...PN(I), rc(M3, [-5000, 5200, -4400, 20000]), rc(M3, [-5000, 19400, 5500, 20000]), rc(M3, [5000, 14500, 5500, 20000])]],
      h: [[I], [...onPin(I), ...PN(I), ...onLead(I, '', 'wb')]],
      o: [[I], [...onPin(I), ...wire(I, M3, [-5000, 5200, 500, 5800], 'wp', [-4500, 5500])]],
    };
    const f1 = place('MXR90', 60000, 0);
    CASES.f[1] = [...onLead(I, '0'), ...PN(I, '0'), ...onLead(f1, '1'), ...PN(f1, '1')];
    const EXT = { blackboxes: [{ lib, cell: 'bbx', view: 'schematic' }] };
    // the node of each model pin in the call, and whether two nodes are one (Magic: joined by the 1 mOhm Ricd_bb shorts)
    // { model pin: node } of call XBB<k>, by the port order of the model's subcircuit
    const callOf = (e, k) => {
      const l = xlines(e).find((x) => x.startsWith(`XBB${k}_bbx `));
      if (!l) return null;
      const t = l.split(/\s+/), sub = t[t.length - 1];
      const h = e.text.split('\n').find((x) => x.toLowerCase().startsWith(`.subckt ${sub.toLowerCase()} `));
      return h ? Object.fromEntries(h.split(/\s+/).slice(2).map((p, i) => [p, t[1 + i]])) : null;
    };
    const same = (e, a, b) => {
      const up = {}; const find = (x) => { while (up[x] && up[x] !== x) x = up[x]; return x; };
      for (const l of e.text.split('\n')) { const t = l.split(/\s+/); if (/^Ricd_bb/.test(l)) up[find(t[1])] = find(t[2]); }
      return find(a) === find(b);
    };
    // the netlist without comments (and without Magic's wiring capacitors, which depend on the wire), cell name neutral
    const norm = (e, c, par) => e.text.split('\n').filter((l) => l && !l.startsWith('*') && !(par === 'c' && /^C/i.test(l))).map((l) => l.replace(new RegExp(`bt_${c}(?![0-9A-Za-z])`, 'g'), 'bt_X'));
    for (const [c, [places, shapes]] of Object.entries(CASES)) {
      const cell = 'bt_' + c;
      const sh = [], pins = [];
      for (const s of shapes) {
        if (s.t === 'label') pins.push(pin(s.text, s.l[0] === 10 ? 'Metal2' : 'Metal3', [s.at[0] - 100, s.at[1] - 100, s.at[2] + 100, s.at[3] + 100]));
        else sh.push({ id: `${cell}_${sh.length}`, ...s, b: [Math.min(s.b[0], s.b[2]), Math.min(s.b[1], s.b[3]), Math.max(s.b[0], s.b[2]), Math.max(s.b[1], s.b[3])] });
      }
      const insts = places.map((tf, k) => ({ ...inst('bbx', {}, 'X' + k, tf([0, 0, 0, 0])[0], tf([0, 0, 0, 0])[1], lib), orient: k ? 'MXR90' : 'R0' }));
      ws.createCell(lib, cell);
      ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, instances: insts, shapes: sh, pins });
      for (const par of ['none', 'c']) {
        const e = await extract(cell, par, EXT);
        bt[`${c}_${par}`] = { ok: e.ok, error: e.error, calls: e.ok ? xlines(e).filter((l) => /^XBB/.test(l)) : null, shorts: e.ok ? e.text.split('\n').filter((l) => /^Ricd_bb/.test(l)) : null,
          open: (e.warning_list || []).filter((w) => /connects to nothing/.test(w)), e };
      }
    }
    const ok3 = (r, k, want) => { const n = r.e.ok ? callOf(r.e, k) : null; return !!n && ['a', 'p', 'n'].every((p, i) => want[i] === null || (n[p] && same(r.e, n[p], want[i]))); };
    for (const par of ['none', 'c']) {
      const g = (c) => bt[`${c}_${par}`];
      g('a').pass = ok3(g('a'), 0, ['wa', 'wp', 'wn']);
      g('b').pass = ok3(g('b'), 0, ['wa', 'wp', 'wn']);
      g('b2').pass = ok3(g('b2'), 0, ['wa', 'wp', 'wn']);
      g('c').pass = g('c').ok === false && /black box bbx \(placement 0 at \(0, 0\) um\)/.test(g('c').error) && /Metal2 at \(5\.25, 21\.75\) um/.test(g('c').error) && /has no pin/.test(g('c').error);
      g('d').pass = g('d').ok === false && /pins n, p \(Metal3\)/.test(g('d').error) && /Metal3 at \(5\.25, 14\.75\) um/.test(g('d').error) && /land the wire on a pin shape or extend the pin/.test(g('d').error);
      g('e').pass = ok3(g('e'), 0, ['wa', 'wp', 'wn']) && JSON.stringify(norm(g('e').e, 'e', par)) === JSON.stringify(norm(g('a').e, 'a', par));
      g('f').pass = ok3(g('f'), 0, ['wa0', 'wp0', 'wn0']) && ok3(g('f'), 1, ['wa1', 'wp1', 'wn1']);
      g('g').pass = ok3(g('g'), 0, ['wa', 'wp', 'wn']);
      // two wires on conductor A, wa on the pin shape and wb on the lead: one node (KLayout: one net; Magic: joined)
      // o: pin n left unconnected: one warning naming it, a and p stay connected
      const o = g('o'); o.pass = ok3(o, 0, ['wa', 'wp', null]) && !same(o.e, callOf(o.e, 0).n, 'wa') && !same(o.e, callOf(o.e, 0).n, 'wp') && o.open.length === 1
        && /^black box bbx \(placement 0 at \(0, 0\) um\): pin n at \(9\.5, 5\.5\) um connects to nothing/.test(o.open[0]) && /left unconnected in the netlist/.test(o.open[0]);
      const h = g('h'); h.pass = ok3(h, 0, [null, 'wp', 'wn']) && (par === 'c' ? same(h.e, callOf(h.e, 0).a, 'wa') && same(h.e, 'wa', 'wb') : /wa/.test(callOf(h.e, 0).a) && /wb/.test(callOf(h.e, 0).a));
    }
    // no other case warns of an open pin
    for (const [key, r] of Object.entries(bt)) if (!key.startsWith('o_') && r.open && r.open.length) r.pass = false;
    for (const r of Object.values(bt)) delete r.e;
  } catch (err) { bt.error = String(err && err.stack || err); }
  group('bbtouch', !bt.error && Object.values(bt).every((r) => r.pass), bt);

  R.pass = Object.values(R.groups).every((g) => g.pass);
  R.summary = Object.fromEntries(Object.entries(R.groups).map(([key, g]) => [key, g.pass]));
  return R;
})();
