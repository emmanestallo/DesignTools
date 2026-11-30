// ICD_TEST_JS (Library Manager): IHP device layouts drawn at the requested size, and the LVS checks that depend on it.
// tests/run.sh tests/t_ihp_lvs.js <out>. A scratch workspace in <out>/ws, library lvs_ihp. Everything runs through the
// editor's own paths (LayoutDB.pcellOf, Flow.ensurePcells, Flow.lvs, Flow.extractForSim).
//   drawn     device layouts measured from the generated GDS: MIM plate (36/0) = w x l, square and not; poly resistor
//             body (PolyRes 128/0) of rsil (no bends), rppd and rhigh with b = 0, 1, 2, 7: (b+1) legs of l (body area (b+1) l w + b
//             (2w + ps) w, width across (b+1) w + b ps); MOSFET gate fingers (Activ & GatPoly) = ng x w/ng, l; varactor
//             3.74u/0.3u and 9.74u/0.8u generated. Refused at generation, naming the parameter: nmos w=9.2u ng=3 (fingers
//             off the 5 nm grid), varactor w=9.74u l=0.3u (the PCell callback sets l = 0.8u), inductor d below its minimum
//   lvs       one-device cells of each drawn device match their schematic in plain LVS (the resistor lines carry ps and
//             the deck's length convention; the 4-finger nmos is wired into one transistor: poly bar, Metal2 source/drain)
//   negative  a wrong l, w or b in the schematic fails, and the parameter is listed with both values
//   extract   devices-only extraction of the bent resistors gives the schematic's resistance (ngspice operating point,
//             within 1 %)
//   check     Check and Save in the schematic editor reports nmos w=9.2u ng=3 and the varactor 9.74u/0.3u, not ng=4
//   pins      a schematic substrate pin without a layout pin is a warning "schematic pin sub: no layout pin (substrate)"
//             with the match kept; a layout pin on a net the schematic keeps internal is "layout pin g: no schematic pin"
//   toplabels hierarchy: two MIMs in a block with its own pin labels a, b; the top cell's labels a, b on the same plates
//             match, swapped they fail with a name mismatch on both pins; devices-only extraction of a resistor chain
//             whose sub-cell labels ck, q meet on the middle net keeps that net internal (ports ck, out only)
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  for (const [g, f] of [['Netlist', '../shared/netlist.js'], ['LayoutDB', '../shared/layoutdb.js'], ['Flow', '../shared/flow.js']]) if (typeof window[g] === 'undefined') await load(f);
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  const lib = 'lvs_ihp', T = 'ihp-sg13g2', DEV = 'sg13g2_pr';
  ws.createLib(lib, T, dir + '/' + lib);
  LM.openWorkspace(dir);
  const t = Tech.get(T);
  const tools = Host.tools().tools;
  const R = { groups: {} };
  const group = (name, pass, detail) => { R.groups[name] = { pass: !!pass, ...detail }; };
  const um = (x) => +(x / 1000).toFixed(4);   // nm -> µm

  // ---------------------------------------------------------------- GDS of a generated device
  const inst = (cell, params, name = 'X1') => ({ id: 'i_' + name, name, lib: DEV, cell, view: 'layout', x: 0, y: 0, orient: 'R0', params });
  function geom(pc) {
    const src = LayoutDB.readGds(pc.gds);
    const c = src.cells.get(pc.cellName);
    const s = LayoutDB.gdsScale(src);
    const polys = (l, d) => c.boundaries.filter((b) => b.l === l && b.d === d).map((b) => { const p = []; for (let i = 0; i < b.xy.length; i += 2) p.push([b.xy[i] * s, b.xy[i + 1] * s]); return p; });
    const box = (p) => [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))];
    const area = (p) => Math.abs(p.reduce((a, q, i) => { const r = p[(i + 1) % p.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0)) / 2;
    return { polys, box, area, texts: c.texts.map((x) => ({ l: x.l, t: x.t, s: x.s, x: x.x * s, y: x.y * s })) };
  }
  const inter = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  // pin-purpose boxes of the routing layers: [{ metal, b }] sorted bottom to top, left to right
  function pinBoxes(g) {
    const out = [];
    for (const m of t.metals) for (const p of g.polys(m.pin[0], m.pin[1])) out.push({ metal: m.name, b: g.box(p).map(Math.round) });
    return out.sort((a, b) => a.b[1] - b.b[1] || a.b[0] - b.b[0]);
  }
  // the pin box that holds a text of the given layer and string
  function textPin(g, layer, s) {
    const x = g.texts.find((q) => q.l === layer[0] && q.t === layer[1] && q.s === s);
    if (!x) return null;
    return pinBoxes(g).find((p) => x.x >= p.b[0] && x.x <= p.b[2] && x.y >= p.b[1] && x.y <= p.b[3]) || null;
  }

  // ---------------------------------------------------------------- drawn: the matrix
  const RES = [['rsil', '0.5u', '3u', 0], ['rppd', '2u', '7.5u', 0], ['rppd', '1u', '5u', 1], ['rppd', '1u', '5u', 2], ['rppd', '1u', '23u', 7],
    ['rhigh', '0.5u', '36u', 0], ['rhigh', '0.5u', '36u', 1], ['rhigh', '0.5u', '10u', 2], ['rhigh', '0.5u', '10u', 7]];
  const devs = [
    { key: 'cmim_sq', cell: 'cap_cmim', params: { w: '8.65u', l: '8.65u', m: '1' } },
    { key: 'cmim_rect', cell: 'cap_cmim', params: { w: '8.65u', l: '4u', m: '1' } },
    { key: 'cmim_tall', cell: 'cap_cmim', params: { w: '4u', l: '12u', m: '1' } },
    ...RES.map(([cell, w, l, b]) => ({ key: `${cell}_b${b}_${l}`, cell, params: { w, l, m: '1', ...(cell === 'rsil' ? {} : { b: String(b) }) } })),
    { key: 'nmos_ng4', cell: 'sg13_lv_nmos', params: { w: '9.2u', l: '0.13u', ng: '4', m: '1' } },
    { key: 'var_small', cell: 'sg13_hv_svaricap', params: { w: '3.74u', l: '0.3u', Nx: '1' } },
    { key: 'var_large', cell: 'sg13_hv_svaricap', params: { w: '9.74u', l: '0.8u', Nx: '2' } },
  ];
  const refused = [
    { key: 'nmos_ng3', cell: 'sg13_lv_nmos', params: { w: '9.2u', l: '0.13u', ng: '3', m: '1' }, want: /w=9\.2u with ng=3 needs fingers of 3\.0667u, off the 5 nm grid: the PCell draws 3 fingers of 3\.065u \(w=9\.195u\)\. Drawable: w=9\.195u or w=9\.21u/ },
    { key: 'var_bad', cell: 'sg13_hv_svaricap', params: { w: '9.74u', l: '0.3u', Nx: '1' }, want: /SVaricap .*l=0\.8u instead of 0\.3u \(its parameter callback changes l\)/ },
    { key: 'ind_dmin', cell: 'inductor2', params: { w: '5u', s: '2.1u', d: '50u', nr_r: '2', l: '', r: '', blockqrc: '1', subE: '0' }, want: /d=50\.56u instead of 50u/ },
  ];
  for (const d of [...devs, ...refused]) d.pc = LayoutDB.pcellOf(ws, inst(d.cell, d.params));
  const gen = await Flow.ensurePcells(ws, [...devs, ...refused].map((d) => d.pc));
  const drawn = {};
  for (const d of devs) {
    if (!Host.fs.exists(d.pc.gds)) { drawn[d.key] = { pass: false, error: gen.errors[d.pc.key] || 'not generated' }; continue; }
    const g = d.g = geom(d.pc);
    const p = d.params, w = parseSI(p.w) * 1e9, l = parseSI(p.l) * 1e9;
    if (d.cell === 'cap_cmim') {
      const b = g.box(g.polys(36, 0)[0]);
      drawn[d.key] = { want: [um(w), um(l)], got: [um(b[2] - b[0]), um(b[3] - b[1])], pass: Math.abs(b[2] - b[0] - w) < 1 && Math.abs(b[3] - b[1] - l) < 1 };
    } else if (/^r/.test(d.cell)) {
      const b = parseInt(p.b || '0', 10), ps = 180;
      const body = g.polys(128, 0);
      const bb = body.map(g.box).reduce((a, x) => [Math.min(a[0], x[0]), Math.min(a[1], x[1]), Math.max(a[2], x[2]), Math.max(a[3], x[3])]);
      const area = body.reduce((a, x) => a + g.area(x), 0), wantArea = (b + 1) * l * w + b * (2 * w + ps) * w;
      drawn[d.key] = { want: { across: um((b + 1) * w + b * ps), area_um2: +(wantArea / 1e6).toFixed(5) }, got: { across: um(bb[2] - bb[0]), area_um2: +(area / 1e6).toFixed(5) },
        pass: Math.abs(bb[2] - bb[0] - ((b + 1) * w + b * ps)) < 1 && Math.abs(area - wantArea) < 1e3 };
    } else if (d.cell === 'sg13_lv_nmos') {
      const act = g.polys(1, 0).map(g.box), poly = g.polys(5, 0).map(g.box);
      const gates = [];
      for (const a of act) for (const q of poly) { const x = inter(a, q); if (x[2] > x[0] && x[3] > x[1]) gates.push(x); }
      const ng = parseInt(p.ng, 10);
      drawn[d.key] = { want: { ng, finger: um(w / ng), l: um(l) }, got: { ng: gates.length, finger: gates.map((x) => um(x[3] - x[1])), l: gates.map((x) => um(x[2] - x[0])) },
        pass: gates.length === ng && gates.every((x) => Math.abs(x[3] - x[1] - w / ng) < 1 && Math.abs(x[2] - x[0] - l) < 1) };
    } else {
      drawn[d.key] = { generated: true, pass: true };
    }
  }
  const refusals = {};
  for (const d of refused) {
    const e = gen.errors[d.pc.key] || '';
    refusals[d.key] = { error: e, noGds: !Host.fs.exists(d.pc.gds), pass: d.want.test(e) && !Host.fs.exists(d.pc.gds) };
  }
  group('drawn', Object.values(drawn).every((x) => x.pass) && Object.values(refusals).every((x) => x.pass), { drawn, refusals });

  // ---------------------------------------------------------------- one-device cells: schematic and layout
  // nets: device pin -> { pin: name } (schematic pin, and a layout pin on the terminal) or { label: net } (schematic only)
  function schematic(cell, devCell, name, params, nets) {
    const sym = Tech.deviceSymbol(Tech.device(DEV, devCell));
    const pins = [], labels = [];
    for (const p of sym.pins) {
      const n = nets[p.name];
      if (!n) continue;
      if (n.pin) pins.push({ id: 'p_' + n.pin, name: n.pin, dir: 'inout', x: p.x, y: p.y, orient: 'R0' });
      else labels.push({ id: 'l_' + p.name, text: n.label, x: p.x, y: p.y });
    }
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'schematic', 'schematic', { instances: [{ id: 'i1', name, lib: DEV, cell: devCell, view: 'symbol', x: 0, y: 0, orient: 'R0', params }], wires: [], pins, labels, notes: [] });
    ws.write(lib, cell, 'symbol', 'symbol', ICDDemo.symbolFor(pins.map((p) => ({ name: p.name, dir: 'inout' })).sort((a, b) => a.name.localeCompare(b.name)), cell));
  }
  // terminals of a drawn device: device pin -> { metal, b }
  function terminals(d) {
    const pb = pinBoxes(d.g);
    if (d.cell === 'cap_cmim') return { P: pb.find((x) => x.metal === 'TopMetal1'), M: pb.find((x) => x.metal === 'Metal5') };
    if (/^r/.test(d.cell)) { const m1 = pb.filter((x) => x.metal === 'Metal1'); return { P: m1[0], M: m1[1] }; }
    if (d.cell === 'sg13_lv_nmos') return mosRouting(d).term;
    return { G1: textPin(d.g, [63, 0], 'G1'), G2: textPin(d.g, [63, 0], 'G2'), W: textPin(d.g, [63, 0], 'W') };
  }
  // a multi-finger nmos as the PCell draws it has separate source/drain strips and gate fingers: the wiring that makes
  // it one transistor (gate fingers joined by a poly bar above the active area with a contact and a Metal1 pad; source
  // strips joined on Metal2 near the bottom, drain strips near the top, through Via1); pins on strip 0 (S), strip 1 (D)
  // and the pad (G)
  function mosRouting(d) {
    const g = d.g;
    const act = g.polys(1, 0).map(g.box).reduce((a, x) => [Math.min(a[0], x[0]), Math.min(a[1], x[1]), Math.max(a[2], x[2]), Math.max(a[3], x[3])]);
    const strips = g.polys(8, 0).map(g.box).filter((b) => b[1] <= act[1] + 1 && b[3] >= act[3] - 1).sort((a, b) => a[0] - b[0]);
    const gates = g.polys(5, 0).map(g.box).sort((a, b) => a[0] - b[0]);
    const shapes = [];
    const rect = (l, b) => shapes.push({ id: 'r' + shapes.length, t: 'rect', l, b: b.map(Math.round) });
    const y0 = act[3] + 100, y1 = act[3] + 300;
    rect([5, 0], [gates[0][0], y0, gates[gates.length - 1][2], y1]);
    const cx = (gates[0][0] + gates[0][2]) / 2, cy = (y0 + y1) / 2;
    rect([6, 0], [cx - 80, cy - 80, cx + 80, cy + 80]);
    const pad = [cx - 130, cy - 90, cx + 130, cy + 90];
    rect([8, 0], pad);
    for (const [k, y] of [[0, act[1] + 300], [1, act[3] - 300]]) {
      const mine = strips.filter((_, i) => i % 2 === k);
      for (const b of mine) { const x = (b[0] + b[2]) / 2; rect([19, 0], [x - 95, y - 95, x + 95, y + 95]); }
      rect([10, 0], [mine[0][0] - 100, y - 150, mine[mine.length - 1][2] + 100, y + 150]);
    }
    return { shapes, term: { S: { metal: 'Metal1', b: strips[0].map(Math.round) }, D: { metal: 'Metal1', b: strips[1].map(Math.round) }, G: { metal: 'Metal1', b: pad.map(Math.round) } } };
  }
  const NETS = {
    cap_cmim: { P: { pin: 'p' }, M: { pin: 'm' } },
    res: { P: { pin: 'p' }, M: { pin: 'm' }, B: { label: 'sub' } },
    sg13_lv_nmos: { D: { pin: 'd' }, G: { pin: 'g' }, S: { pin: 's' }, B: { label: 'sub' } },
    sg13_hv_svaricap: { G1: { pin: 'g1' }, G2: { pin: 'g2' }, W: { pin: 'w' }, B: { label: 'sub' } },
  };
  const netsOf = (d) => NETS[/^r/.test(d.cell) ? 'res' : d.cell];
  function layout(cell, d, nets, extraPins = []) {
    const term = terminals(d);
    const pins = Object.entries(nets).filter(([, n]) => n.pin).map(([tn, n]) => ({ id: 'p_' + n.pin, name: n.pin, metal: term[tn].metal, dir: 'inout', b: term[tn].b }));
    const shapes = d.cell === 'sg13_lv_nmos' ? mosRouting(d).shapes : [];
    ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, instances: [inst(d.cell, d.params, 'X1')], shapes, pins: [...pins, ...extraPins] });
  }
  const lvs = async (cell) => {
    const r = await Flow.lvs(ws, lib, cell, 'layout', 'schematic');
    const s = r.details || {};
    return { ok: r.ok, match: r.match, error: r.error, devices: [s.layout_devices, s.schematic_devices], warnings: r.pin_warnings,
      circuits: (s.circuits || []).map((c) => ({ status: c.status, pins: c.pins, params: c.params, devices: c.devices, nets: c.nets.length })),
      netlist: r.netlist ? (Host.fs.readText(r.netlist) || '').split('\n').filter((x) => /^[MRCL]/.test(x)) : null };
  };

  // ---------------------------------------------------------------- lvs: every drawn device matches
  const lv = {};
  for (const d of devs) {
    if (!d.g) { lv[d.key] = { pass: false, error: 'not drawn' }; continue; }
    const cell = 'c_' + d.key.replace(/[^A-Za-z0-9_]/g, '_');
    d.lvsCell = cell;
    schematic(cell, d.cell, d.cell === 'cap_cmim' ? 'C1' : /^r/.test(d.cell) ? 'R1' : d.cell === 'sg13_lv_nmos' ? 'M1' : 'C1', d.params, netsOf(d));
    layout(cell, d, netsOf(d));
    const r = await lvs(cell);
    lv[d.key] = { ...r, pass: r.ok === true && r.match === true && r.devices[0] === 1 && r.devices[1] === 1 };
  }
  group('lvs', Object.values(lv).every((x) => x.pass), lv);

  // ---------------------------------------------------------------- negative: wrong l, w, b in the schematic
  const neg = {};
  const byKey = (k) => devs.find((d) => d.key === k);
  for (const [name, key, change, param] of [['rppd7_l', 'rppd_b7_23u', { l: '22u' }, 'l'], ['rppd7_w', 'rppd_b7_23u', { w: '1.2u' }, 'w'],
    ['rppd7_b', 'rppd_b7_23u', { b: '6' }, 'b'], ['rhigh0_l', 'rhigh_b0_36u', { l: '35u' }, 'l'], ['cmim_w', 'cmim_rect', { w: '8u' }, 'w']]) {
    const d = byKey(key);
    if (!d || !d.g) { neg[name] = { pass: false, error: 'not drawn' }; continue; }
    const cell = 'n_' + name;
    schematic(cell, d.cell, 'R1', { ...d.params, ...change }, netsOf(d));
    layout(cell, d, netsOf(d));
    const r = await lvs(cell);
    const listed = r.circuits.some((c) => (c.params || []).some((x) => x.params.some((q) => q.name === param)));
    neg[name] = { ...r, listed, pass: r.ok === true && r.match === false && listed };
  }
  group('negative', Object.values(neg).every((x) => x.pass), neg);

  // ---------------------------------------------------------------- extract: resistance of the bent resistors
  const ext = {};
  {
    const m = `${Tech.pdkRoot()}/ihp-sg13g2/libs.tech/ngspice/models`;
    for (const key of ['rppd_b7_23u', 'rppd_b2_5u', 'rhigh_b1_36u', 'rhigh_b7_10u', 'rhigh_b0_36u']) {
      const d = byKey(key);
      if (!d || !d.lvsCell) { ext[key] = { pass: false, error: 'no cell' }; continue; }
      const e = await Flow.extractForSim(ws, lib, d.lvsCell, 'layout', { parasitics: 'none' });
      if (!e.ok) { ext[key] = { pass: false, error: e.error }; continue; }
      const line = (Host.fs.readText(e.file) || '').split('\n').find((x) => /^X/i.test(x)) || '';
      const rdir = `${OUT}/runs/ext_${key}`;
      Host.fs.rm(rdir); Host.fs.mkdir(rdir);
      const p = d.params;
      Host.fs.writeText(rdir + '/r.cir', [`* ${key}: extracted against schematic`, `.lib "${m}/cornerRES.lib" res_typ`, `.include "${e.file}"`,
        '.options rshunt=1e12', `Va a 0 dc 1`, `XE ${e.ports.map((q) => (q === 'p' ? 'a' : q === 'm' ? '0' : 'sb')).join(' ')} ${e.subckt}`,
        `Vb b 0 dc 1`, `XS b 0 sb2 ${d.cell} w=${p.w} l=${p.l} b=${p.b || 0} m=1`, 'Rsb sb 0 1e12', 'Rsb2 sb2 0 1e12',
        '.control', 'op', 'echo RES $&i(Va) $&i(Vb)', 'quit', '.endc', '.end', ''].join('\n'));
      const log = [];
      await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'r.cir'], cwd: rdir, env: Tech.spiceEnv(T), timeout: 300 }, (l) => log.push(l));
      const mm = log.map((l) => /^RES\s+(\S+)\s+(\S+)/.exec(l.trim())).find(Boolean);
      const re = mm ? -1 / +mm[1] : null, rs = mm ? -1 / +mm[2] : null;
      const rel = re && rs ? Math.abs(re - rs) / rs : null;
      ext[key] = { line, ports: e.ports, R_extracted: re && +re.toPrecision(6), R_schematic: rs && +rs.toPrecision(6), rel, pass: rel != null && rel < 0.01, log: mm ? undefined : log.slice(-8) };
    }
  }
  group('extract', Object.values(ext).every((x) => x.pass), ext);

  // ---------------------------------------------------------------- check: Check and Save in the schematic editor
  {
    ws.createCell(lib, 'chk');
    ws.write(lib, 'chk', 'schematic', 'schematic', { wires: [], pins: [], labels: [], notes: [], instances: [
      { id: 'a', name: 'M3', lib: DEV, cell: 'sg13_lv_nmos', view: 'symbol', x: 0, y: 0, orient: 'R0', params: { w: '9.2u', l: '0.13u', ng: '3', m: '1' } },
      { id: 'b', name: 'M4', lib: DEV, cell: 'sg13_lv_nmos', view: 'symbol', x: 200, y: 0, orient: 'R0', params: { w: '9.2u', l: '0.13u', ng: '4', m: '1' } },
      { id: 'c', name: 'C9', lib: DEV, cell: 'sg13_hv_svaricap', view: 'symbol', x: 400, y: 0, orient: 'R0', params: { w: '9.74u', l: '0.3u', Nx: '1' } },
      { id: 'd', name: 'C8', lib: DEV, cell: 'sg13_hv_svaricap', view: 'symbol', x: 600, y: 0, orient: 'R0', params: { w: '9.74u', l: '0.8u', Nx: '2' } }] });
    await Host.openWindow('editor', { open: { lib, cell: 'chk', view: 'schematic' }, workspace: dir });
    await sleep(1500);
    const r = await Host.dev.eval('editor', '(async () => { const ed = Shell.active.ed; await ed.checkAndSave(); return ed.diagnostics.filter((x) => x.kind === "error").map((x) => x.msg); })()');
    await sleep(400);
    await Host.dev.snapshot('editor', `${OUT}/check.png`);
    const msgs = r.value || [];
    const m3 = msgs.find((x) => /^M3 \(sg13_lv_nmos\): w=9\.2u with ng=3 needs fingers of 3\.066667u, off the 5 nm grid: the PCell draws 3\.065u \(w=9\.195u\)\. Drawable: w=9\.195u or w=9\.21u/.test(x));
    const c9 = msgs.find((x) => /^C9 \(sg13_hv_svaricap\): w=9\.74u l=0\.3u: the PCell draws only w=3\.74u with l=0\.3u, or w=9\.74u with l=0\.8u/.test(x));
    group('check', !!m3 && !!c9 && !msgs.some((x) => /^(M4|C8) \(/.test(x)), { errors: msgs.length ? msgs : r.error });
  }

  // ---------------------------------------------------------------- pins: a pin on one side only is a warning
  {
    const pins = {};
    // inductor3 with a substrate pin in the schematic (as dco_ind): the layout leaves the substrate unnamed
    const ind = { cell: 'inductor3', params: { w: '12u', s: '2.1u', d: '230u', nr_r: '2', l: '', r: '', blockqrc: '1', subE: '0' } };
    ind.pc = LayoutDB.pcellOf(ws, inst(ind.cell, ind.params));
    await Flow.ensurePcells(ws, [ind.pc]);
    ind.g = geom(ind.pc);
    schematic('p_ind', 'inductor3', 'L1', ind.params, { LA: { pin: 'la' }, LB: { pin: 'lb' }, LC: { pin: 'ct' }, B: { pin: 'sub' } });
    const it = { la: textPin(ind.g, [27, 25], 'LA'), lb: textPin(ind.g, [27, 25], 'LB'), ct: textPin(ind.g, [27, 25], 'LC') };
    ws.write(lib, 'p_ind', 'layout', 'layout', { dbu: 0.001, instances: [inst(ind.cell, ind.params, 'L1')], shapes: [],
      pins: Object.entries(it).map(([n, x]) => ({ id: 'p_' + n, name: n, metal: x.metal, dir: 'inout', b: x.b })) });
    const a = await lvs('p_ind');
    pins.p_ind = { ...a, pass: a.match === true && (a.warnings || []).includes('schematic pin sub: no layout pin (substrate)') };
    // nmos whose gate net is internal in the schematic but a pin in the layout
    const nd = byKey('nmos_ng4');
    schematic('p_gate', nd.cell, 'M1', nd.params, { D: { pin: 'd' }, G: { label: 'g' }, S: { pin: 's' }, B: { label: 'sub' } });
    layout('p_gate', nd, { D: { pin: 'd' }, G: { pin: 'g' }, S: { pin: 's' } });
    const b = await lvs('p_gate');
    pins.p_gate = { ...b, pass: b.match === true && (b.warnings || []).includes('layout pin g: no schematic pin') };
    // the plain cell has no warning
    pins.plain = { warnings: lv.nmos_ng4 && lv.nmos_ng4.warnings, pass: !!lv.nmos_ng4 && (lv.nmos_ng4.warnings || []).length === 0 };
    group('pins', Object.values(pins).every((x) => x.pass), pins);
  }

  // ---------------------------------------------------------------- toplabels: the top cell's own labels name the ports
  {
    const tl = {};
    const c1 = byKey('cmim_sq'), c2 = byKey('cmim_rect');   // 8.65u x 8.65u and 8.65u x 4u
    const t1 = terminals(c1), t2 = terminals(c2);
    const shift = (x, dx) => ({ ...x, b: [x.b[0] + dx, x.b[1], x.b[2] + dx, x.b[3]] });
    // blk: C1 at the origin, C2 20 µm to the right, bottom plates joined on Metal5; its own pins a (C1 top), b (C2 top), vss
    const DX = 20000;
    const pinsBlk = (na, nb) => [{ id: 'pa', name: na, metal: 'TopMetal1', dir: 'inout', b: t1.P.b }, { id: 'pb', name: nb, metal: 'TopMetal1', dir: 'inout', b: shift(t2.P, DX).b },
      { id: 'pv', name: 'vss', metal: 'Metal5', dir: 'inout', b: [11000, -600, 13000, -100] }];
    ws.createCell(lib, 'blk');
    ws.write(lib, 'blk', 'layout', 'layout', { dbu: 0.001, shapes: [{ id: 's1', t: 'rect', l: [67, 0], b: [-600, -600, DX + 9250, -100] }], pins: pinsBlk('a', 'b'),
      instances: [{ ...inst(c1.cell, c1.params, 'C1'), x: 0, y: 0 }, { ...inst(c2.cell, c2.params, 'C2'), x: DX, y: 0 }] });
    ws.write(lib, 'blk', 'schematic', 'schematic', { wires: [], notes: [], labels: [],
      pins: ['a', 'b', 'vss'].map((n, k) => ({ id: 'p' + n, name: n, dir: 'inout', x: -200, y: k * 40, orient: 'R0' })),
      instances: [] });
    // the block's schematic: two MIMs (the symbol pins P, M on labels)
    const sym = Tech.deviceSymbol(Tech.device(DEV, 'cap_cmim'));
    const at = (pn, x0) => { const p = sym.pins.find((q) => q.name === pn); return [x0 + p.x, p.y]; };
    const bs = ws.read(lib, 'blk', 'schematic');
    bs.instances = [{ id: 'c1', name: 'C1', lib: DEV, cell: 'cap_cmim', view: 'symbol', x: 0, y: 0, orient: 'R0', params: c1.params },
      { id: 'c2', name: 'C2', lib: DEV, cell: 'cap_cmim', view: 'symbol', x: 200, y: 0, orient: 'R0', params: c2.params }];
    bs.labels = [['a', at('P', 0)], ['vss', at('M', 0)], ['b', at('P', 200)], ['vss', at('M', 200)]].map(([n, [x, y]], k) => ({ id: 'l' + k, text: n, x, y }));
    ws.write(lib, 'blk', 'schematic', 'schematic', bs);
    ws.write(lib, 'blk', 'symbol', 'symbol', ICDDemo.symbolFor([{ name: 'a', dir: 'inout' }, { name: 'b', dir: 'inout' }, { name: 'vss', dir: 'inout' }], 'blk'));
    for (const [cell, swap] of [['top_ok', false], ['top_swap', true]]) {
      ws.createCell(lib, cell);
      const bsym = ws.symbol(lib, 'blk');
      ws.write(lib, cell, 'schematic', 'schematic', { wires: [], notes: [],
        instances: [{ id: 'x1', name: 'X1', lib, cell: 'blk', view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} }],
        pins: bsym.pins.map((p) => ({ id: 'p' + p.name, name: p.name, dir: 'inout', x: p.x, y: p.y, orient: 'R0' })), labels: [] });
      ws.write(lib, cell, 'symbol', 'symbol', ICDDemo.symbolFor([{ name: 'a', dir: 'inout' }, { name: 'b', dir: 'inout' }, { name: 'vss', dir: 'inout' }], cell));
      ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, shapes: [], pins: swap ? pinsBlk('b', 'a') : pinsBlk('a', 'b'),
        instances: [{ id: 'xb', name: 'X1', lib, cell: 'blk', view: 'layout', x: 0, y: 0, orient: 'R0', params: {} }] });
      const r = await lvs(cell);
      const nm = r.circuits.flatMap((c) => c.pins).filter((p) => p.status === 'NameMismatch').map((p) => `${p.layout}/${p.schematic}`).sort();
      tl[cell] = { ...r, nameMismatch: nm, pass: swap ? r.match === false && nm.join(' ') === 'a/B b/A' : r.match === true && nm.length === 0 };
    }
    // devices-only extraction: unit = one resistor with its own pins ck (P) and q (M); chain = two units in series, the
    // middle net carries the sub-cell labels q (unit 1) and ck (unit 2) only; the chain's own pins: ck, out
    const rd = byKey('rppd_b0_7.5u');
    const tr = terminals(rd);
    ws.createCell(lib, 'unit');
    ws.write(lib, 'unit', 'layout', 'layout', { dbu: 0.001, shapes: [], instances: [inst(rd.cell, rd.params, 'R1')],
      pins: [{ id: 'pc', name: 'ck', metal: 'Metal1', dir: 'inout', b: tr.P.b }, { id: 'pq', name: 'q', metal: 'Metal1', dir: 'inout', b: tr.M.b }] });
    const len = tr.M.b[1] - tr.P.b[1];   // the second unit stands on the first one's q contact
    ws.createCell(lib, 'chain');
    ws.write(lib, 'chain', 'layout', 'layout', { dbu: 0.001, shapes: [],
      instances: [{ id: 'u1', name: 'U1', lib, cell: 'unit', view: 'layout', x: 0, y: 0, orient: 'R0', params: {} },
        { id: 'u2', name: 'U2', lib, cell: 'unit', view: 'layout', x: 0, y: len, orient: 'R0', params: {} }],
      pins: [{ id: 'pck', name: 'ck', metal: 'Metal1', dir: 'inout', b: tr.P.b }, { id: 'pout', name: 'out', metal: 'Metal1', dir: 'inout', b: [tr.M.b[0], tr.M.b[1] + len, tr.M.b[2], tr.M.b[3] + len] }] });
    const e = await Flow.extractForSim(ws, lib, 'chain', 'layout', { parasitics: 'none' });
    const lines = e.ok ? (Host.fs.readText(e.file) || '').split('\n').filter((x) => /^X/i.test(x)) : [];
    // KLayout's simplify may combine the two resistors in series once the middle net is internal: one line ck-out or
    // two lines through an internal node; never a resistor from ck to ck (the middle net renamed to the port ck)
    const nodes = lines.map((x) => x.split(/\s+/).slice(1, 3));
    const all = new Set(nodes.flat());
    tl.chain = { ok: e.ok, error: e.error, ports: e.ports, lines,
      pass: e.ok && JSON.stringify([...(e.ports || [])].sort()) === '["ck","out"]' && lines.length >= 1 && nodes.every(([a, b]) => a !== b) && all.has('ck') && all.has('out') };
    group('toplabels', Object.values(tl).every((x) => x.pass), tl);
  }

  R.pass = Object.values(R.groups).every((g) => g.pass);
  R.summary = Object.fromEntries(Object.entries(R.groups).map(([k, g]) => [k, g.pass]));
  return R;
})();
