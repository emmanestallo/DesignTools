// ICD_TEST_JS (Library Manager window): mixed-signal co-simulation and Xyce, on IHP SG13G2 (library demo_ihp).
//
// 1. Tracking ADC loop, simulated by ngspice with Icarus Verilog (d_cosim):
//      tracker (Verilog, up/down counter)  --code[3:0], automatic D2A bridges-->  dac4 (R-2R, schematic)
//      dac4 --vdac--> cmp (IHP transistor comparator, schematic) --cmpo, automatic A2D--> tracker.cmp
//    The clock comes through the IHP inverter (transistor level); the reset through an explicit A2D cell;
//    tracker.up goes over a digital-only net to a second Verilog block (dflop), whose output leaves through an
//    explicit D2A cell. With vin at mid-LSB (6.5 LSB of 1.2 V / 16) the loop settles to toggling between codes 6
//    and 7: vdac 0.450 / 0.525 V, average 0.4875 V, and upq toggles 0 / 1.2 V.
// 2. Xyce: the IHP inverter testbench (tran, against ngspice), an RC low-pass (AC, against 1/(2 pi R C)), and a
//    Verilog-A amplifier compiled by ADMS as a Xyce plugin (v(out) = gain * vin * RL / (RL + rout) = 0.75 V).
// 3. Errors: a Verilog block under Xyce; a bridge D pin on an analog net.
// --test-arg ws=<folder>: the workspace (default <out>/ws). --test-arg shots=1 (documentation shots 52 to 56,
// tests/shots.sh): every snapshot goes through tests/shot_guard.js and the run fails if a window shows a scratch path.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const args = window.host.launch.args || {};
  const dir = args.ws || OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  if (args.shots === '1') await load('../../tests/shot_guard.js');
  const snapshot = (kind, file) => (args.shots === '1' ? ShotGuard.snapshot(kind, file) : Host.dev.snapshot(kind, file));
  if (typeof Netlist === 'undefined') await load('../shared/netlist.js');
  ICDDemo.build(dir);
  LM.openWorkspace(dir);
  const ws = LM.ws;
  const lib = 'demo_ihp';
  const R = {};

  // an instance placed at (x, y), R0, with a net label on each pin: nets { pin: net }
  let nid = 0;
  const place = (sch, i, nets) => {
    const inst = { id: 'i' + (nid++), view: 'symbol', orient: 'R0', params: {}, ...i };
    sch.instances.push(inst);
    for (const p of ws.symbol(inst.lib, inst.cell).pins) if (nets[p.name] != null) sch.labels.push({ id: 'l' + (nid++), text: nets[p.name], x: inst.x + p.x, y: inst.y + p.y });
  };
  const newSch = () => ({ instances: [], wires: [], pins: [], labels: [], notes: [] });
  const addPins = (sch, list) => list.forEach(([name, dir], k) => {
    sch.pins.push({ id: 'p' + (nid++), name, dir, x: -600, y: 400 - k * 40, orient: 'R0' });
    sch.labels.push({ id: 'l' + (nid++), text: name, x: -600, y: 400 - k * 40 });
  });
  const symbolOf = (cell, pins) => ws.write(lib, cell, 'symbol', 'symbol', ICDDemo.symbolFor(pins, cell));
  const N = (cell, params = {}) => ({ lib: 'sg13g2_pr', cell, params: { ng: '1', m: '1', ...params } });
  const A = (cell, params = {}) => ({ lib: 'analogLib', cell, params });

  // ---------------------------------------------------------------- cells
  ws.createView(lib, 'tracker', 'verilog', 'verilog', null, `\`timescale 1ns/1ps
// up/down counter of a tracking ADC: counts up while the comparator says vin > vdac
module tracker #(parameter N = 4) (
  input  wire         clk,
  input  wire         rst_n,
  input  wire         cmp,
  output reg  [N-1:0] code,
  output reg          up
);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin code <= 0; up <= 1'b1; end
    else begin
      up <= cmp;
      if (cmp && code != {N{1'b1}}) code <= code + 1'b1;
      else if (!cmp && code != 0)   code <= code - 1'b1;
    end
endmodule
`);
  R.trackerSymbol = ws.hdlSymbol(lib, 'tracker', 'verilog') || 'ok';
  ws.createView(lib, 'dflop', 'verilog', 'verilog', null, `\`timescale 1ns/1ps
module dflop(input wire clk, input wire d, output reg q);
  initial q = 1'b0;
  always @(posedge clk) q <= d;
endmodule
`);
  R.dflopSymbol = ws.hdlSymbol(lib, 'dflop', 'verilog') || 'ok';
  const tinfo = ws.vlInfo(lib, 'tracker', 'verilog');
  R.trackerModule = { ports: tinfo.module.ports, params: tinfo.module.params.map((p) => `${p.n}=${p.def}`), pins: ws.symbol(lib, 'tracker').pins.map((p) => p.name) };
  R.cellParams = ws.cellParams(lib, 'tracker').map((p) => `${p.kind}:${p.n}`);

  // comparator: nmos pair with pmos mirror load, two inverters; out high when inp > inn
  const cmp = newSch();
  const mn = (w, l) => N('sg13_lv_nmos', { w, l }), mp = (w, l) => N('sg13_lv_pmos', { w, l });
  place(cmp, { name: 'M1', ...mn('2u', '0.5u'), x: 0, y: 0 }, { D: 'x1', G: 'inp', S: 'tail', B: 'vss' });
  place(cmp, { name: 'M2', ...mn('2u', '0.5u'), x: 200, y: 0 }, { D: 'o1', G: 'inn', S: 'tail', B: 'vss' });
  place(cmp, { name: 'M3', ...mp('2u', '0.5u'), x: 0, y: 200 }, { D: 'x1', G: 'x1', S: 'vdd', B: 'vdd' });
  place(cmp, { name: 'M4', ...mp('2u', '0.5u'), x: 200, y: 200 }, { D: 'o1', G: 'x1', S: 'vdd', B: 'vdd' });
  place(cmp, { name: 'M5', ...mn('1u', '1u'), x: 100, y: -200 }, { D: 'tail', G: 'vbias', S: 'vss', B: 'vss' });
  place(cmp, { name: 'M6', ...mp('2u', '0.13u'), x: 400, y: 200 }, { D: 'o2', G: 'o1', S: 'vdd', B: 'vdd' });
  place(cmp, { name: 'M7', ...mn('1u', '0.13u'), x: 400, y: 0 }, { D: 'o2', G: 'o1', S: 'vss', B: 'vss' });
  place(cmp, { name: 'M8', ...mp('2u', '0.13u'), x: 600, y: 200 }, { D: 'out', G: 'o2', S: 'vdd', B: 'vdd' });
  place(cmp, { name: 'M9', ...mn('1u', '0.13u'), x: 600, y: 0 }, { D: 'out', G: 'o2', S: 'vss', B: 'vss' });
  const cmpPins = [['inp', 'in'], ['inn', 'in'], ['vbias', 'in'], ['out', 'out'], ['vdd', 'inout'], ['vss', 'inout']];
  addPins(cmp, cmpPins);
  ws.createCell(lib, 'cmp');
  ws.write(lib, 'cmp', 'schematic', 'schematic', cmp);
  symbolOf('cmp', cmpPins.map(([name, dir]) => ({ name, dir })));

  // 4-bit R-2R DAC (ideal resistors): out = 1.2 V * code / 16 when the bits are 0 / 1.2 V
  const dac = newSch();
  place(dac, { name: 'RT', ...A('res', { r: '20k' }), x: 0, y: -200 }, { P: 'n0', M: 'vss' });
  const node = (b) => (b === 3 ? 'out' : 'n' + b);
  for (let b = 0; b < 4; b++) {
    place(dac, { name: 'R2_' + b, ...A('res', { r: '20k' }), x: 100 + b * 200, y: 0 }, { P: 'b' + b, M: node(b) });
    if (b < 3) place(dac, { name: 'R1_' + b, ...A('res', { r: '10k' }), x: 200 + b * 200, y: 200 }, { P: node(b + 1), M: node(b) });
  }
  const dacPins = [['b3', 'in'], ['b2', 'in'], ['b1', 'in'], ['b0', 'in'], ['out', 'out'], ['vss', 'inout']];
  addPins(dac, dacPins);
  ws.createCell(lib, 'dac4');
  ws.write(lib, 'dac4', 'schematic', 'schematic', dac);
  symbolOf('dac4', dacPins.map(([name, dir]) => ({ name, dir })));

  // ---------------------------------------------------------------- testbench
  const tb = newSch();
  let x = -1400;
  const nx = () => (x += 240);
  place(tb, { name: 'VDD', ...A('vdc', { dc: 'vdd', acm: '0', acp: '0' }), x: nx(), y: 0 }, { PLUS: 'vdd', MINUS: 'gnd!' });
  place(tb, { name: 'VB', ...A('vdc', { dc: '0.55', acm: '0', acp: '0' }), x: nx(), y: 0 }, { PLUS: 'vbias', MINUS: 'gnd!' });
  place(tb, { name: 'VIN', ...A('vdc', { dc: 'vin', acm: '0', acp: '0' }), x: nx(), y: 0 }, { PLUS: 'vin', MINUS: 'gnd!' });
  place(tb, { name: 'VCLK', ...A('vpulse', { v1: '0', v2: 'vdd', td: '5n', tr: '100p', tf: '100p', pw: '10n', per: '20n', dc: '', acm: '0' }), x: nx(), y: 0 }, { PLUS: 'clk_a', MINUS: 'gnd!' });
  place(tb, { name: 'VRST', ...A('vpulse', { v1: '0', v2: 'vdd', td: '30n', tr: '100p', tf: '100p', pw: '10u', per: '20u', dc: '', acm: '0' }), x: nx(), y: 0 }, { PLUS: 'rst_a', MINUS: 'gnd!' });
  place(tb, { name: 'U0', ...A('a2d', { vth: 'vdd/2', hys: '0' }), x: nx(), y: 0 }, { A: 'rst_a', D: 'rst_d' });
  place(tb, { name: 'XINV', lib, cell: 'inv', x: nx(), y: 0 }, { in: 'clk_a', out: 'clkb', vdd: 'vdd', vss: 'gnd!' });
  place(tb, { name: 'XT', lib, cell: 'tracker', x: nx(), y: 300 }, { clk: 'clkb', rst_n: 'rst_d', cmp: 'cmpo', 'code[3]': 'b3', 'code[2]': 'b2', 'code[1]': 'b1', 'code[0]': 'b0', up: 'up_d' });
  place(tb, { name: 'XF', lib, cell: 'dflop', x: nx(), y: 300 }, { clk: 'clkb', d: 'up_d', q: 'q_d' });
  place(tb, { name: 'U1', ...A('d2a', { vlo: '0', vhi: 'vdd', tr: '50p', tf: '50p' }), x: nx(), y: 0 }, { D: 'q_d', A: 'upq' });
  place(tb, { name: 'RL', ...A('res', { r: '100k' }), x: nx(), y: 0 }, { P: 'upq', M: 'gnd!' });
  place(tb, { name: 'XDAC', lib, cell: 'dac4', x: nx(), y: 300 }, { b3: 'b3', b2: 'b2', b1: 'b1', b0: 'b0', out: 'vdac', vss: 'gnd!' });
  place(tb, { name: 'XCMP', lib, cell: 'cmp', x: nx(), y: 300 }, { inp: 'vin', inn: 'vdac', vbias: 'vbias', out: 'cmpo', vdd: 'vdd', vss: 'gnd!' });
  ws.createCell(lib, 'cosim_tb');
  ws.write(lib, 'cosim_tb', 'schematic', 'schematic', tb);

  const nl = Netlist.build(ws, { lib, cell: 'cosim_tb', view: 'schematic' }, { mode: 'sim', top: 'tb', vars: { vdd: '1.2', vin: '0.4875' } });
  R.netlist = { errors: nl.errors, warnings: nl.warnings, models: nl.models, lines: nl.topText.split('\n').filter((l) => /^A/.test(l)), vlUsed: [...nl.vlUsed.values()].map((u) => u.module) };

  // ---------------------------------------------------------------- 1. co-simulation (ngspice)
  const ana = async (cell, setup, snap) => {
    await Host.openWindow('ana', { key: lib + '/' + cell, lib, cell, view: 'schematic', workspace: dir });
    await sleep(1500);
    const r = await Host.dev.eval('ana:last', `(async () => {
      ANA.runs = [];
      const s = ANA.state, a = s.analyses;
      for (const k of Object.keys(a)) a[k].enabled = false;
      Object.assign(ANA.state, ${JSON.stringify(setup)}.state || {});
      for (const [k, v] of Object.entries(${JSON.stringify(setup)}.analyses || {})) Object.assign(a[k], v, { added: true, enabled: true });
      ANA.renderLeft(); ANA.renderRight();
      await ANA.run();
      const r = ANA.runs[0] || {};
      const vals = {};
      for (const [k, v] of Object.entries(r.values || {})) vals[k] = typeof v === 'number' ? +v.toPrecision(6) : v;
      return { ok: r.ok, error: r.error, values: vals, log: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 10) };
    })()`);
    if (snap) await snapshot('ana:last', `${OUT}/${snap}.png`);
    return r.value || r.error;
  };
  R.cosim = await ana('cosim_tb', {
    state: { simulator: 'ngspice', vars: [{ name: 'vdd', value: '1.2' }, { name: 'vin', value: '0.4875' }],
      outputs: [
        { name: 'vdac', expr: 'v(vdac)', analysis: 'tran', plot: true, spec: '' },
        { name: 'clkb', expr: 'v(clkb)', analysis: 'tran', plot: true, spec: '' },
        { name: 'cmpo', expr: 'v(cmpo)', analysis: 'tran', plot: true, spec: '' },
        { name: 'upq', expr: 'v(upq)', analysis: 'tran', plot: true, spec: '' },
        { name: 'vdac_max', expr: 'ymax(clip(v(vdac), 1u, 2u))', analysis: 'tran', plot: false, spec: '0.52 0.53' },
        { name: 'vdac_min', expr: 'ymin(clip(v(vdac), 1u, 2u))', analysis: 'tran', plot: false, spec: '0.445 0.455' },
        { name: 'vdac_avg', expr: 'average(clip(v(vdac), 1u, 2u))', analysis: 'tran', plot: false, spec: '0.48 0.495' },
        { name: 'upq_pp', expr: 'pp(clip(v(upq), 1u, 2u))', analysis: 'tran', plot: false, spec: '1.19 1.21' },
        { name: 'b3_max', expr: 'ymax(v(b3))', analysis: 'tran', plot: false, spec: '< 0.01' },
      ] },
    analyses: { tran: { stop: '2u', step: '1n', maxstep: '0.5n' } },
  }, 'ana_cosim');
  await sleep(1500);
  await snapshot('wave', `${OUT}/wave_cosim.png`).catch((e) => { if (args.shots === '1' && ShotGuard.isGuardError(e)) throw e; return null; });

  // ---------------------------------------------------------------- 2. Xyce
  R.xyceTools = (() => { const t = Host.tools().tools; return { xyce: t.xyce, buildxyceplugin: t.buildxyceplugin, admsXml: t.admsXml, plugins: Tech.get('ihp-sg13g2').xyce.plugins() }; })();
  const invSetup = (sim) => ({
    state: { simulator: sim, vars: [{ name: 'vdd', value: '1.2' }], outputs: [
      { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' },
      { name: 'tpHL', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")', analysis: 'tran', plot: false, spec: '' },
      { name: 'tpLH', expr: 'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', analysis: 'tran', plot: false, spec: '' },
      { name: 'vout_op', expr: 'v(out)', analysis: 'op', plot: false, spec: '' }] },
    analyses: { tran: { stop: '20n' }, op: {} },
  });
  R.invNgspice = await ana('inv_tb', invSetup('ngspice'));
  R.invXyce = await ana('inv_tb', invSetup('xyce'), 'ana_xyce_inv');

  // RC low-pass, AC: f3dB = 1 / (2 pi 1k 1p) = 159.15 MHz
  const rc = newSch();
  place(rc, { name: 'V0', ...A('vdc', { dc: '0', acm: '1', acp: '0' }), x: 0, y: 0 }, { PLUS: 'in', MINUS: 'gnd!' });
  place(rc, { name: 'R0', ...A('res', { r: '1k' }), x: 200, y: 0 }, { P: 'in', M: 'out' });
  place(rc, { name: 'C0', ...A('cap', { c: '1p', ic: '' }), x: 400, y: 0 }, { P: 'out', M: 'gnd!' });
  ws.createCell(lib, 'rc_tb');
  ws.write(lib, 'rc_tb', 'schematic', 'schematic', rc);
  const rcSetup = (sim) => ({ state: { simulator: sim, vars: [], outputs: [{ name: 'bw', expr: 'bw(v(out), 3)', analysis: 'ac', plot: false, spec: '' }] },
    analyses: { ac: { type: 'dec', points: '50', fstart: '1meg', fstop: '10g' } } });
  R.rcNgspice = await ana('rc_tb', rcSetup('ngspice'));
  R.rcXyce = await ana('rc_tb', rcSetup('xyce'));

  // Verilog-A amplifier as a Xyce plugin: gain 3, rout 1k, RL 1k, vin 0.5 -> 0.75 V
  ws.createView(lib, 'va_amp', 'veriloga', 'veriloga');
  ws.hdlSymbol(lib, 'va_amp', 'veriloga');
  const va = newSch();
  place(va, { name: 'V0', ...A('vdc', { dc: '0.5', acm: '0', acp: '0' }), x: 0, y: 0 }, { PLUS: 'in', MINUS: 'gnd!' });
  place(va, { name: 'I0', lib, cell: 'va_amp', params: { gain: 'g' }, x: 300, y: 0 }, { in: 'in', out: 'out' });
  place(va, { name: 'RL', ...A('res', { r: '1k' }), x: 600, y: 0 }, { P: 'out', M: 'gnd!' });
  ws.createCell(lib, 'va_tb');
  ws.write(lib, 'va_tb', 'schematic', 'schematic', va);
  R.vaXyce = await ana('va_tb', { state: { simulator: 'xyce', vars: [{ name: 'g', value: '3' }], outputs: [{ name: 'vout', expr: 'v(out)', analysis: 'op', plot: false, spec: '0.749 0.751' }] }, analyses: { op: {} } });

  // ---------------------------------------------------------------- 3. errors
  const nlx = Netlist.build(ws, { lib, cell: 'cosim_tb', view: 'schematic' }, { mode: 'sim', top: 'tb', sim: 'xyce' });
  R.xyceVerilogErrors = nlx.errors.filter((e) => /Verilog block|XSPICE/.test(e)).length;
  const bad = newSch();
  place(bad, { name: 'V0', ...A('vdc', { dc: '1', acm: '0', acp: '0' }), x: 0, y: 0 }, { PLUS: 'a', MINUS: 'gnd!' });
  place(bad, { name: 'U0', ...A('d2a', {}), x: 300, y: 0 }, { D: 'a', A: 'b' });
  ws.createCell(lib, 'bad_tb');
  ws.write(lib, 'bad_tb', 'schematic', 'schematic', bad);
  R.bridgeOnAnalog = Netlist.build(ws, { lib, cell: 'bad_tb', view: 'schematic' }, { mode: 'sim', top: 'tb' }).errors;

  // editor: the verilog view and the testbench
  await Host.openWindow('editor', { open: { lib, cell: 'tracker', view: 'verilog' }, workspace: dir });
  await sleep(1500);
  const ed = await Host.dev.eval('editor', `(() => { const e = Shell.active.ed; return { cls: e.constructor.name, lang: e.L.name, module: e.mod && e.mod.name, check: e.check().map((d) => d.msg), osdi: e.osdiState().state }; })()`);
  R.editor = ed.value || ed.error;
  await snapshot('editor', `${OUT}/ed_verilog.png`);
  await Host.dev.eval('editor', `Shell.open('${lib}', 'cosim_tb', 'schematic')`);
  await sleep(800);
  await Host.dev.eval('editor', `(() => { const e = Shell.active.ed; const i = e.data.instances.find((x) => x.name === 'XT'); e.selectOnly([i.id]); e.zoomFit && e.zoomFit(); Shell.refreshInspector(); })()`);
  await sleep(300);
  await snapshot('editor', `${OUT}/ed_cosim_tb.png`);
  return R;
})();
