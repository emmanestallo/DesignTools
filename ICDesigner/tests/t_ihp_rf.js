// ICD_TEST_JS (Library Manager): the IHP RF devices inductor3, inductor2 and sg13_hv_svaricap from schematic to DRC and LVS,
// and their simulation. tests/run.sh tests/t_ihp_rf.js <out>. A scratch workspace in <out>/ws, library rf_ihp:
//   1. ind3: one inductor3 (w=12u s=2.1u d=230u nr_r=2), pins la, lb, ct; layout: the PCell and three pins on its
//      terminals (found in the generated PCell: the IND:text labels LA, LB, LC on the pin boxes); DRC (editor) 0, LVS (editor)
//      match with one device on each side and the pin names checked
//   2. ind2: the same for inductor2 (nr_r=1: terminals on TopMetal2)
//   3. var1: one sg13_hv_svaricap (3.74u/0.3u, Nx=1), pins g1, g2, w; substrate: the PCell's own p+ diffusion (net sub)
//   4. var_tb: C(V) at 2.4 GHz, well 0..1.2 V, both gates at 0.6 V, through the netlister (ngspice), against a hand-written
//      ngspice netlist that calls the PDK subcircuit directly (agreement to 4 digits)
//   5. ind_tb: inductor3 with l=2n r=2: differential impedance from an AC analysis (L within 1e-3 of 2 nH, R = 2 Ohm), also with
//      VACASK when installed; an empty l stops the netlister with the error that names the instance and em_model
//   6. negative LVS checks: schematic d != layout d, varactor Nx 2 vs 1, pins la/ct swapped
//   7. the three devices in all eight orientations (R0 ... MYR90) match: LA/LB and G1/G2 are interchangeable in LVS
//   (extract) extraction for simulation: the varactor layout gives the PDK subcircuit call, the inductor layout an error
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  for (const [g, f] of [['Netlist', '../shared/netlist.js'], ['LayoutDB', '../shared/layoutdb.js'], ['Flow', '../shared/flow.js'], ['Raw', '../shared/raw.js']]) if (typeof window[g] === 'undefined') await load(f);
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  const lib = 'rf_ihp', T = 'ihp-sg13g2', DEV = 'sg13g2_pr';
  ws.createLib(lib, T, dir + '/' + lib);
  LM.openWorkspace(dir);
  const t = Tech.get(T);
  const tools = Host.tools().tools;
  const R = { groups: {} };
  const group = (name, pass, detail) => { R.groups[name] = { pass: !!pass, ...detail }; };

  // ---------------------------------------------------------------- schematic and symbol of a one-device cell
  // nets: device pin -> { pin: <schematic pin name> } or { label: <net> }
  function deviceCell(cell, devCell, name, params, nets) {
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
  // the terminals of a generated PCell: pin-purpose boxes of the routing layers that hold a text (the IND:text labels
  // LA, LB, LC of the inductors, the TEXT labels G1, G2, W of the varactor) -> { LA: { metal, b: [x1,y1,x2,y2] (nm) } }
  function pcellTerminals(pc, textLayer) {
    const src = LayoutDB.readGds(pc.gds);
    const c = src.cells.get(pc.cellName);
    const s = LayoutDB.gdsScale(src);
    const out = {};
    for (const x of c.texts) {
      if (x.l !== textLayer[0] || x.t !== textLayer[1]) continue;
      const px = x.x * s, py = x.y * s;
      for (const m of t.metals) {
        const box = c.boundaries.find((b) => b.l === m.pin[0] && b.d === m.pin[1] && (() => {
          const xs = [], ys = [];
          for (let i = 0; i < b.xy.length; i += 2) { xs.push(b.xy[i] * s); ys.push(b.xy[i + 1] * s); }
          return px >= Math.min(...xs) && px <= Math.max(...xs) && py >= Math.min(...ys) && py <= Math.max(...ys);
        })());
        if (box) {
          const xs = [], ys = [];
          for (let i = 0; i < box.xy.length; i += 2) { xs.push(Math.round(box.xy[i] * s)); ys.push(Math.round(box.xy[i + 1] * s)); }
          out[x.s] = { metal: m.name, b: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
          break;
        }
      }
    }
    return out;
  }
  // layout: the device at the origin, a pin of the given name on each terminal
  async function deviceLayout(cell, devCell, name, params, textLayer, pinOf) {
    const inst = { id: 'i1', name, lib: DEV, cell: devCell, view: 'layout', x: 0, y: 0, orient: 'R0', params };
    const pc = LayoutDB.pcellOf(ws, inst);
    const g = await Flow.ensurePcells(ws, [pc]);
    if (!g.ok) return { error: JSON.stringify(g.errors) };
    const term = pcellTerminals(pc, textLayer);
    const pins = Object.entries(pinOf).map(([tn, pn]) => (term[tn] ? { id: 'p_' + pn, name: pn, metal: term[tn].metal, dir: 'inout', b: term[tn].b } : null));
    if (pins.some((p) => !p)) return { error: `terminals not found: ${JSON.stringify(term)}` };
    ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, instances: [inst], shapes: [], pins });
    return { terminals: term };
  }

  // ---------------------------------------------------------------- 1-3: cells, layouts, DRC and LVS in the layout editor
  const IND3 = { w: '12u', s: '2.1u', d: '230u', nr_r: '2', l: '', r: '', blockqrc: '1', subE: '0' };
  const IND2 = { w: '12u', s: '2.1u', d: '230u', nr_r: '1', l: '', r: '', blockqrc: '1', subE: '0' };
  const VAR1 = { w: '3.74u', l: '0.3u', Nx: '1' };
  const IND_TXT = [27, 25], VAR_TXT = [63, 0];
  const cells = [
    { cell: 'ind3', dev: 'inductor3', name: 'L1', params: IND3, nets: { LA: { pin: 'la' }, LB: { pin: 'lb' }, LC: { pin: 'ct' }, B: { label: 'sub' } }, txt: IND_TXT, pinOf: { LA: 'la', LB: 'lb', LC: 'ct' } },
    { cell: 'ind2', dev: 'inductor2', name: 'L1', params: IND2, nets: { LA: { pin: 'la' }, LB: { pin: 'lb' }, B: { label: 'sub' } }, txt: IND_TXT, pinOf: { LA: 'la', LB: 'lb' } },
    { cell: 'var1', dev: 'sg13_hv_svaricap', name: 'C1', params: VAR1, nets: { G1: { pin: 'g1' }, G2: { pin: 'g2' }, W: { pin: 'w' }, B: { label: 'sub' } }, txt: VAR_TXT, pinOf: { G1: 'g1', G2: 'g2', W: 'w' } },
  ];
  const editorRun = async (cell) => {
    await Host.openWindow('editor', { open: { lib, cell, view: 'layout' }, workspace: dir });
    await sleep(1500);
    const r = await Host.dev.eval('editor', `(async () => {
      const ed = Shell.active.ed;
      await ed.ensureDevices();
      ed.fit();
      await ed.runDRC();
      const d = ed.lastDRC || {};
      const drc = { ok: d.ok, error: d.error, total: d.engines && d.engines.klayout ? d.engines.klayout.total : null, rules: (ed.markers ? ed.markers.rules : []).map((x) => x.engine + ':' + x.name + ' ' + x.count) };
      await ed.runLVS();
      const l = ed.lastLVS || {};
      const s = l.details || {};
      return { drc, lvs: { ok: l.ok, match: l.match, verdict: l.verdict, error: l.error, layoutDevices: s.layout_devices, schematicDevices: s.schematic_devices,
        circuits: (s.circuits || []).map((c) => ({ status: c.status, pins: c.pins, nets: c.nets.length, devices: c.devices })) },
        schematicNetlist: l.netlist ? Host.fs.readText(l.netlist).split('\\n').filter((x) => /^[LCM]/.test(x)) : null,
        extracted: l.extracted ? (Host.fs.readText(l.extracted) || '').split('\\n').filter((x) => /^[LCM]/.test(x)) : null };
    })()`);
    await sleep(500);
    await Host.dev.snapshot('editor', `${OUT}/rf_${cell}.png`);
    return r.value || { error: r.error };
  };
  for (const c of cells) {
    deviceCell(c.cell, c.dev, c.name, c.params, c.nets);
    const lay = await deviceLayout(c.cell, c.dev, c.name, c.params, c.txt, c.pinOf);
    if (lay.error) { group(c.cell, false, { error: lay.error }); continue; }
    const r = await editorRun(c.cell);
    const pass = r.drc && r.drc.ok !== false && r.drc.total === 0 && r.lvs && r.lvs.match === true && r.lvs.layoutDevices === 1 && r.lvs.schematicDevices === 1;
    group(c.cell, pass, { terminals: lay.terminals, ...r });
  }

  // ---------------------------------------------------------------- simulation helpers
  const models = () => t.models().map((m) => ({ ...m, enabled: true }));
  const branch = (plot, src) => { const k = plot.vars.findIndex((v) => new RegExp(`^(i\\(${src}\\)|${src}#branch)$`, 'i').test(v.name)); return k < 0 ? null : { re: plot.re[k][0], im: plot.im ? plot.im[k][0] : 0 }; };
  async function simAC(cell, vars, freq, simName = 'ngspice') {
    const top = { lib, cell, view: 'schematic' };
    const nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', sim: simName, vars });
    if (nl.errors.length) return { errors: nl.errors };
    const rdir = `${OUT}/runs/${cell}_${simName}_${Object.values(vars).join('_')}`;
    Host.fs.rm(rdir); Host.fs.mkdir(rdir);
    const log = [];
    if (simName === 'vacask') {
      const analyses = { ac: { enabled: true, points: '1', fstart: freq, fstop: freq } };
      const deck = Vacask.deck(top, { title: cell, vars, temp: '27', analyses, vaLoads: Vacask.stage(ws, nl, rdir), models: models() }, nl);
      Host.fs.writeText(rdir + '/input.sim', deck);
      await Host.proc.run({ cmd: tools.vacask, args: ['input.sim'], cwd: rdir, env: Vacask.env(T), timeout: 600 }, (l) => log.push(l));
      log.push(...Vacask.convertResults(rdir, ['ac'], {}));
    } else {
      const deck = Netlist.simDeck(ws, top, { title: cell, tech: T, models: models(), vars, temp: '27', control: ['set filetype=binary', `ac lin 1 ${freq} ${freq}`, 'write ac.raw all', 'quit'] }, nl);
      Host.fs.writeText(rdir + '/input.cir', deck);
      await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'input.cir'], cwd: rdir, env: Tech.spiceEnv(T), timeout: 600 }, (l) => log.push(l));
    }
    const u8 = Host.fs.readBinary(`${rdir}/ac.raw`);
    return { plot: u8 ? Raw.parse(u8)[0] : null, log: u8 ? [] : log.slice(-6), dir: rdir };
  }
  let n = 0;
  const parts = [];
  const put = (l, cell, name, params, nets) => {
    const id = 'i' + n++, x = (n % 10) * 300, y = Math.floor(n / 10) * 300;
    parts.push({ inst: { id, name, lib: l, cell, view: 'symbol', x, y, orient: 'R0', params } });
    for (const p of ws.symbol(l, cell).pins) if (nets[p.name] != null) parts.push({ label: { id: 'l' + n++, text: nets[p.name], x: x + p.x, y: y + p.y } });
  };
  const save = (cell) => {
    ws.createCell(lib, cell);
    ws.write(lib, cell, 'schematic', 'schematic', { instances: parts.filter((p) => p.inst).map((p) => p.inst), wires: [], pins: [], labels: parts.filter((p) => p.label).map((p) => p.label), notes: [] });
    parts.length = 0;
  };
  const G = 'gnd!';

  // ---------------------------------------------------------------- 4. varactor C(V) at 2.4 GHz
  {
    const F = 2.4e9, W = 2 * Math.PI * F;
    put('analogLib', 'vdc', 'VG1', { dc: '0.6', acm: '1', acp: '0' }, { PLUS: 'g1', MINUS: G });
    put('analogLib', 'vdc', 'VG2', { dc: '0.6', acm: '0', acp: '0' }, { PLUS: 'g2', MINUS: G });
    put('analogLib', 'vdc', 'VW', { dc: 'vw', acm: '0', acp: '0' }, { PLUS: 'w', MINUS: G });
    put(DEV, 'sg13_hv_svaricap', 'C1', VAR1, { G1: 'g1', W: 'w', G2: 'g2', B: G });
    save('var_tb');
    const vws = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2];
    const icd = [];
    for (const v of vws) {
      const r = await simAC('var_tb', { vw: String(v) }, '2.4g');
      const y = r.plot && branch(r.plot, 'vg1');
      // current into the circuit at g1 = -i(VG1); C = Im(Y)/w, Q = Im(Y)/Re(Y)
      icd.push(y ? { vw: v, C: -y.im / W, Q: y.im / y.re } : { vw: v, error: r.errors || r.log });
    }
    // hand-written ngspice netlist: the PDK corner library and subcircuit, no ICDesigner netlister
    const hdir = `${OUT}/runs/var_hand`;
    Host.fs.rm(hdir); Host.fs.mkdir(hdir);
    const m = `${Tech.pdkRoot()}/ihp-sg13g2/libs.tech/ngspice/models`;
    Host.fs.writeText(hdir + '/hand.cir', ['* sg13_hv_svaricap C(V), hand-written', `.lib "${m}/cornerMOShv.lib" mos_tt`,
      'VG1 g1 0 dc 0.6 ac 1', 'VG2 g2 0 dc 0.6', 'VW w 0 dc 0', 'X1 g1 w g2 0 sg13_hv_svaricap w=3.74u l=0.3u Nx=1',
      '.control', 'set numdgt=12', `foreach vv ${vws.join(' ')}`, '  alter VW dc = $vv', '  ac lin 1 2.4g 2.4g',
      '  let yy = -i(VG1)', `  let capv = imag(yy)/(2*pi*${F})`, '  let qv = imag(yy)/real(yy)', '  echo HAND $vv $&capv $&qv', 'end', 'quit', '.endc', '.end', ''].join('\n'));
    const hl = [];
    await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'hand.cir'], cwd: hdir, env: Tech.spiceEnv(T), timeout: 600 }, (l) => hl.push(l));
    const hand = hl.map((l) => /^HAND\s+(\S+)\s+(\S+)\s+(\S+)/.exec(l.trim())).filter(Boolean).map((x) => ({ vw: +x[1], C: +x[2], Q: +x[3] }));
    const rows = vws.map((v, k) => {
      const a = icd[k], b = hand.find((h) => Math.abs(h.vw - v) < 1e-9);
      const rel = a && b && a.C != null ? Math.abs(a.C - b.C) / b.C : null;
      const relQ = a && b && a.Q != null ? Math.abs(a.Q - b.Q) / b.Q : null;
      return { vw: v, C_fF: a && a.C != null ? +(a.C * 1e15).toPrecision(6) : a, C_hand_fF: b ? +(b.C * 1e15).toPrecision(6) : null, Q: a && a.Q != null ? +a.Q.toPrecision(5) : null,
        Q_hand: b ? +b.Q.toPrecision(5) : null, relC: rel, relQ, pass: rel != null && rel < 5e-5 && relQ < 5e-5 };
    });
    const mono = icd.every((x, k) => k === 0 || (x.C != null && x.C < icd[k - 1].C));
    group('var_cv', rows.length === vws.length && rows.every((r) => r.pass) && mono, { rows, monotonic: mono, note: 'single gate G1 to AC ground (G2, W AC-grounded), w=3.74u l=0.3u Nx=1' });
  }

  // ---------------------------------------------------------------- 5. inductor3 estimate: differential L, R; empty l
  {
    const F = 1e9, W = 2 * Math.PI * F;
    put('analogLib', 'vdc', 'VA', { dc: '0', acm: '0.5', acp: '0' }, { PLUS: 'la', MINUS: G });
    put('analogLib', 'vdc', 'VB', { dc: '0', acm: '0.5', acp: '180' }, { PLUS: 'lb', MINUS: G });
    put('analogLib', 'vdc', 'VC', { dc: '0.6', acm: '0', acp: '0' }, { PLUS: 'ct', MINUS: G });
    put(DEV, 'inductor3', 'L1', { ...IND3, l: '2n', r: '2' }, { LA: 'la', LB: 'lb', LC: 'ct', B: 'sub' });   // B on a net of its own
    save('ind_tb');
    const res = {};
    for (const sim of ['ngspice', ...(tools.vacask ? ['vacask'] : [])]) {
      const r = await simAC('ind_tb', {}, '1g', sim);
      const i = r.plot && branch(r.plot, 'va');
      if (!i) { res[sim] = { error: r.errors || r.log, dir: r.dir }; continue; }
      // Z_diff = V_diff / I = 1 / (-i(VA)), with V_diff = 0.5 - (-0.5) = 1
      const d = i.re * i.re + i.im * i.im, zre = -i.re / d, zim = i.im / d;
      res[sim] = { L_nH: +(zim / W * 1e9).toPrecision(7), R: +zre.toPrecision(7), pass: Math.abs(zim / W - 2e-9) / 2e-9 < 1e-3 && Math.abs(zre - 2) < 2e-3 };
    }
    // empty l: the netlister refuses, naming the instance and the em_model view
    put(DEV, 'inductor3', 'L9', IND3, { LA: 'la', LB: 'lb', LC: 'ct', B: G });
    put('analogLib', 'vdc', 'VA', { dc: '0', acm: '1' }, { PLUS: 'la', MINUS: G });
    save('ind_tb_nol');
    const nl = Netlist.build(ws, { lib, cell: 'ind_tb_nol', view: 'schematic' }, { mode: 'sim', top: 'tb', sim: 'ngspice' });
    const err = nl.errors.find((e) => /^L9: inductor3 has no simulation model in the IHP PDK/.test(e) && /em_model/.test(e));
    group('ind_estimate', Object.values(res).every((x) => x.pass) && res.ngspice && !!err, { ...res, emptyL: err || nl.errors });
  }

  // ---------------------------------------------------------------- 6. negative LVS checks (Flow.lvs, as the editor runs it)
  {
    const neg = {};
    const copyLayout = (from, to) => ws.write(lib, to, 'layout', 'layout', ws.read(lib, from, 'layout'));
    deviceCell('ind3_badd', 'inductor3', 'L1', { ...IND3, d: '200u' }, cells[0].nets);
    copyLayout('ind3', 'ind3_badd');
    deviceCell('ind3_swap', 'inductor3', 'L1', IND3, { LA: { pin: 'ct' }, LB: { pin: 'lb' }, LC: { pin: 'la' }, B: { label: 'sub' } });
    copyLayout('ind3', 'ind3_swap');
    deviceCell('var1_nx', 'sg13_hv_svaricap', 'C1', { ...VAR1, Nx: '2' }, cells[2].nets);
    copyLayout('var1', 'var1_nx');
    for (const cell of ['ind3_badd', 'ind3_swap', 'var1_nx']) {
      const r = await Flow.lvs(ws, lib, cell, 'layout', 'schematic');
      const s = r.details || {};
      neg[cell] = { ok: r.ok, match: r.match, error: r.error, layoutDevices: s.layout_devices, schematicDevices: s.schematic_devices,
        circuits: (s.circuits || []).map((c) => ({ status: c.status, pins: c.pins, devices: c.devices.map((d) => d.class + ' ' + d.status) })) };
      neg[cell].pass = r.ok === true && r.match === false && s.layout_devices === 1 && s.schematic_devices === 1;
    }
    group('lvs_negative', Object.values(neg).every((x) => x.pass), neg);
  }

  // ---------------------------------------------------------------- 7. all eight orientations match
  // The deck orders LA, LB of an inductor and G1, G2 of the varactor by position; ICDesigner's LVS declares them
  // interchangeable, so each device placed in R0 ... MYR90 (pins moved with it) matches its schematic.
  {
    const orient = {};
    for (const c of cells) {
      const inst = { id: 'i1', name: c.name, lib: DEV, cell: c.dev, view: 'layout', x: 0, y: 0, orient: 'R0', params: c.params };
      const term = pcellTerminals(LayoutDB.pcellOf(ws, inst), c.txt);
      for (const o of Geom.NAMES) {
        const cell = `${c.cell}_${o.toLowerCase()}`;
        deviceCell(cell, c.dev, c.name, c.params, c.nets);
        const pins = Object.entries(c.pinOf).map(([tn, pn]) => {
          const [x1, y1, x2, y2] = term[tn].b;
          const a = Geom.apply(o, x1, y1), b = Geom.apply(o, x2, y2);
          return { id: 'p_' + pn, name: pn, metal: term[tn].metal, dir: 'inout', b: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] };
        });
        ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, instances: [{ ...inst, orient: o }], shapes: [], pins });
        const r = await Flow.lvs(ws, lib, cell, 'layout', 'schematic');
        orient[cell] = { match: r.match, error: r.error, pins: ((r.details || {}).circuits || []).flatMap((x) => x.pins), warnings: r.pin_warnings };
      }
    }
    group('orientations', Object.values(orient).length === 24 && Object.values(orient).every((x) => x.match === true), orient);
  }

  // ---------------------------------------------------------------- extraction for simulation (devices only, KLayout)
  // the varactor becomes a call of the PDK subcircuit; a layout with an inductor stops with an error (no model)
  {
    const v = await Flow.extractForSim(ws, lib, 'var1', 'layout', { parasitics: 'none' });
    const vtext = v.ok ? (Host.fs.readText(v.file) || '').split('\n').filter((l) => /^X/i.test(l)) : null;
    const i = await Flow.extractForSim(ws, lib, 'ind3', 'layout', { parasitics: 'none' });
    group('extract', v.ok && vtext.length === 1 && /^XC\S* g1 w g2 \S+ sg13_hv_svaricap w=3\.74u l=0\.3u nx=1$/.test(vtext[0]) && i.ok === false && /no simulation model for inductors/.test(i.error || ''),
      { var1: v.ok ? { ports: v.ports, lines: vtext } : v.error, ind3: i.ok ? 'extracted (unexpected)' : i.error });
  }

  // the three symbols side by side (snapshot rf_symbols.png, for a look only)
  ws.createCell(lib, 'symbols');
  ws.write(lib, 'symbols', 'schematic', 'schematic', { wires: [], pins: [], labels: [], notes: [],
    instances: [{ id: 's1', name: 'L1', lib: DEV, cell: 'inductor3', view: 'symbol', x: 0, y: 0, orient: 'R0', params: { ...IND3, l: '2n' } },
      { id: 's2', name: 'L2', lib: DEV, cell: 'inductor2', view: 'symbol', x: 120, y: 0, orient: 'R0', params: IND2 },
      { id: 's3', name: 'C1', lib: DEV, cell: 'sg13_hv_svaricap', view: 'symbol', x: 260, y: 0, orient: 'R0', params: VAR1 }] });
  await Host.openWindow('editor', { open: { lib, cell: 'symbols', view: 'schematic' }, workspace: dir });
  await sleep(1500);
  await Host.dev.eval('editor', 'Shell.active.ed.fit(); true');
  await sleep(500);
  await Host.dev.snapshot('editor', `${OUT}/rf_symbols.png`);

  R.pass = Object.values(R.groups).every((g) => g.pass);
  R.summary = Object.fromEntries(Object.entries(R.groups).map(([k, g]) => [k, g.pass]));
  return R;
})();
