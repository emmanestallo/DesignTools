// ICD_TEST_JS (Library Manager window): the simulation and co-simulation fixes, through the Analysis window. A scratch
// workspace in <out>/ws, library fx (IHP SG13G2; analogLib and Verilog only, no PDK model files in the decks):
//   import   docs' param_ports.v (keyword per parameter, 1<<A in a range) imports with pins x[4:0], y[3:0]
//   reset    a Verilog counter (verilog.v includes cnt_core.v of the same view folder) with an
//            asynchronous reset held low from t = 0 and released before the first clock edge: reset value 2 at 1.5 ns,
//            then it counts (3 after the first edge)
//   race     the same testbench as a 4-way parallel sweep on an empty Verilog cache, 20 times: 80/80 runs ok
//   values   source values 1-ideal, 0.5/fck, 1/fck, 2*vdd, vdd/2 in ngspice, Xyce and VACASK: same results
//   control  control lines before the analyses (an alter that the op sees, the OpenMP environment of the
//            run), after them; set num_threads = cores / parallel runs in the deck
//   limit    no time limit by default; a limit set in Simulator Options stops a run; Stop ends a run at once
//   changed  a cell saved during a 20-run sweep stops the campaign with a message that names it
//   hier     hiernet (analogLib) reaches net mid inside instance dut (ngspice, Xyce; VACASK: clear error), a path
//            to a pin of the cell resolves to the net above, bad paths name the missing part, internal-net signals
//   lock     the workspace lock: another live instance's lock refuses the workspace, a stale lock is taken over
// Each group: { pass, ... }. --test-arg only=<group,group> runs some groups.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const args = window.host.launch.args || {};
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  const want = (g) => !only || only.has(g);
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  if (typeof Netlist === 'undefined') await load('../shared/netlist.js');
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  const lib = 'fx';
  ws.createLib(lib, 'ihp-sg13g2', dir + '/' + lib);
  LM.openWorkspace(dir);
  const R = { groups: {} };
  const group = (name, pass, detail) => { R.groups[name] = { pass: !!pass, ...detail }; };
  const tools = Host.tools().tools;

  // ---------------------------------------------------------------- schematic helpers
  let nid = 0;
  const newSch = () => ({ instances: [], wires: [], pins: [], labels: [], notes: [] });
  const place = (sch, i, nets) => {
    const inst = { id: 'i' + (nid++), view: 'symbol', orient: 'R0', params: {}, x: (nid % 8) * 200, y: Math.floor(nid / 8) * 200, ...i };
    sch.instances.push(inst);
    for (const p of ws.symbol(inst.lib, inst.cell).pins) if (nets[p.name] != null) sch.labels.push({ id: 'l' + (nid++), text: nets[p.name], x: inst.x + p.x, y: inst.y + p.y });
  };
  const addPins = (sch, list) => list.forEach(([name, dir], k) => {
    sch.pins.push({ id: 'p' + (nid++), name, dir, x: -600, y: 400 - k * 40, orient: 'R0' });
    sch.labels.push({ id: 'l' + (nid++), text: name, x: -600, y: 400 - k * 40 });
  });
  const A = (cell, params = {}) => ({ lib: 'analogLib', cell, params });
  const G = 'gnd!';
  const save = (cell, sch) => { ws.createCell(lib, cell); ws.write(lib, cell, 'schematic', 'schematic', sch); };

  // a cell with an internal net: a divider a - mid - ground
  const divider = (cell, r2 = '1k') => {
    const s = newSch();
    addPins(s, [['a', 'inout']]);
    place(s, { ...A('res', { r: '1k' }), name: 'R1' }, { P: 'a', M: 'mid' });
    place(s, { ...A('res', { r: r2 }), name: 'R2' }, { P: 'mid', M: G });
    save(cell, s);
    ws.write(lib, cell, 'symbol', 'symbol', ICDDemo.symbolFor([{ name: 'a', dir: 'inout' }], cell));
  };
  divider('sub');
  divider('sub2');

  // the Verilog counter: verilog.v includes cnt_core.v from its own folder; one keyword per parameter.
  // --test-arg flat=1: both modules in verilog.v (no include), to look at the reset and the race alone
  const CORE = `module cnt_core #(parameter W = 2, parameter RV = 2) (input wire clk, input wire rstb, output reg [W-1:0] q);
  always @(posedge clk or negedge rstb)
    if (!rstb) q <= RV;
    else       q <= q + 1'b1;
endmodule
`;
  ws.createView(lib, 'cnt', 'verilog', 'verilog', null, `\`timescale 1ns/1ps
${args.flat === '1' ? CORE : '`include "cnt_core.v"'}
module cnt #(parameter W = 2, parameter integer RV = 2) (
  input  wire         clk,
  input  wire         rstb,
  output wire [W-1:0] q
);
  cnt_core #(.W(W), .RV(RV)) c (.clk(clk), .rstb(rstb), .q(q));
endmodule
`);
  if (args.flat !== '1') Host.fs.writeText(ws.viewDir(lib, 'cnt', 'verilog') + '/cnt_core.v', CORE);
  ws.hdlSymbol(lib, 'cnt', 'verilog');

  // ---------------------------------------------------------------- testbenches
  {
    // reset low from t = 0, released at 0.3 ns; first clock edge at 2 ns
    const s = newSch();
    place(s, { lib, cell: 'cnt', name: 'XC' }, { clk: 'clk', rstb: 'rstb', 'q[1]': 'q1', 'q[0]': 'q0' });
    place(s, { ...A('vpulse', { v1: '0', v2: '1.2', td: '2n', tr: '10p', tf: '10p', pw: '1n', per: '2n' }), name: 'VCK' }, { PLUS: 'clk', MINUS: G });
    place(s, { ...A('vpwl', { pwl: '0 0 0.3n 0 0.35n 1.2' }), name: 'VR' }, { PLUS: 'rstb', MINUS: G });
    place(s, { ...A('res', { r: 'dummy*1meg' }), name: 'RQ1' }, { P: 'q1', M: G });
    place(s, { ...A('res', { r: '1meg' }), name: 'RQ0' }, { P: 'q0', M: G });
    save('rst_tb', s);
  }
  {
    const s = newSch();
    place(s, { ...A('vpulse', { v1: '0', v2: '1-ideal', td: '0.5/fck', tr: '10p', tf: '10p', pw: '0.5/fck', per: '1/fck' }), name: 'V1' }, { PLUS: 'out', MINUS: G });
    place(s, { ...A('vdc', { dc: '2*vdd' }), name: 'VB' }, { PLUS: 'b', MINUS: G });
    place(s, { ...A('vdc', { dc: 'vdd/2' }), name: 'VH' }, { PLUS: 'h', MINUS: G });
    for (const n of ['out', 'b', 'h']) place(s, { ...A('res', { r: '1k' }), name: 'R' + n }, { P: n, M: G });
    save('src_tb', s);
  }
  {
    const s = newSch();
    place(s, { ...A('vdc', { dc: '0.5' }), name: 'VD' }, { PLUS: 'd', MINUS: G });
    place(s, { ...A('res', { r: '1k' }), name: 'RD' }, { P: 'd', M: G });
    save('ctl_tb', s);
  }
  {
    // a long transient (minutes): for the run limit and Stop
    const s = newSch();
    place(s, { ...A('vsin', { vo: '0', va: '1', freq: '1g' }), name: 'VS' }, { PLUS: 'in', MINUS: G });
    place(s, { ...A('res', { r: '1k' }), name: 'RL' }, { P: 'in', M: 'o' });
    place(s, { ...A('cap', { c: '1p' }), name: 'CL' }, { P: 'o', M: G });
    save('long_tb', s);
  }
  {
    const s = newSch();
    place(s, { lib, cell: 'sub2', name: 'dut' }, { a: 'a' });
    place(s, { ...A('vsin', { vo: '0.5', va: '0.1', freq: '1g' }), name: 'VA' }, { PLUS: 'a', MINUS: G });
    save('chg_tb', s);
  }
  if (want('hier')) {
    const s = newSch();
    place(s, { lib, cell: 'sub', name: 'dut' }, { a: 'a' });
    place(s, { ...A('vdc', { dc: '1' }), name: 'VA' }, { PLUS: 'a', MINUS: G });
    place(s, { ...A('hiernet', { path: 'dut/mid' }), name: 'H1' }, { P: 'probe' });
    place(s, { ...A('idc', { dc: '0.5m' }), name: 'I1' }, { PLUS: G, MINUS: 'probe' });
    place(s, { ...A('hiernet', { path: 'dut/a' }), name: 'H2' }, { P: 'pa' });
    place(s, { ...A('res', { r: '1meg' }), name: 'RPA' }, { P: 'pa', M: G });
    save('hier_tb', s);
  }

  // the bridge test: a Verilog block that passes its input to its output
  ws.createView(lib, 'echo', 'verilog', 'verilog', null, '`timescale 1ns/1ps\nmodule echo (input wire a, output wire y);\n  assign y = a;\nendmodule\n');
  ws.hdlSymbol(lib, 'echo', 'verilog');
  if (want('bridge')) {
    // a 0.5 ns pulse on the bridged input; output edges of 1 ps (ms.tr, ms.tf), so the output shows the input's timing
    const s = newSch();
    place(s, { lib, cell: 'echo', name: 'XE', params: { 'ms.tr': '1p', 'ms.tf': '1p' } }, { a: 'a', y: 'y' });
    place(s, { ...A('vpulse', { v1: '0', v2: '1.2', td: '1n', tr: '10p', tf: '10p', pw: '0.5n', per: '10n' }), name: 'VP' }, { PLUS: 'a', MINUS: G });
    place(s, { ...A('res', { r: '1meg' }), name: 'RY' }, { P: 'y', M: G });
    save('bridge_tb', s);
  }
  if (want('cpu')) {
    // 20 IHP inverters (PSP, OpenMP-parallel device evaluation in ngspice)
    const s = newSch();
    place(s, { ...A('vdc', { dc: '1.2' }), name: 'VDD' }, { PLUS: 'vdd', MINUS: G });
    place(s, { ...A('vpulse', { v1: '0', v2: '1.2', td: '0.1n', tr: '20p', tf: '20p', pw: '1n', per: '2n' }), name: 'VIN' }, { PLUS: 'n0', MINUS: G });
    for (let k = 0; k < 20; k++) {
      place(s, { lib: 'sg13g2_pr', cell: 'sg13_lv_pmos', name: 'MP' + k, params: { w: '2u', l: '0.13u', ng: '1', m: '1' } }, { D: 'n' + (k + 1), G: 'n' + k, S: 'vdd', B: 'vdd' });
      place(s, { lib: 'sg13g2_pr', cell: 'sg13_lv_nmos', name: 'MN' + k, params: { w: '1u', l: '0.13u', ng: '1', m: '1' } }, { D: 'n' + (k + 1), G: 'n' + k, S: G, B: G });
      place(s, { ...A('cap', { c: k === 19 ? 'cl' : '5f' }), name: 'C' + k }, { P: 'n' + (k + 1), M: G });
    }
    save('chain_tb', s);
  }

  // ---------------------------------------------------------------- Analysis window helpers
  const ana = async (cell) => {
    await Host.openWindow('ana', { key: `${lib}/${cell}`, lib, cell, view: 'schematic', workspace: dir });
    await sleep(1200);
  };
  // code runs in the newest Analysis window; it gets ANA and returns a value
  const inAna = async (code) => { const r = await Host.dev.eval('ana:last', `(async () => { ${code} })()`); return r.error ? { error: r.error } : r.value; };
  const base = `ANA.state.models = []; ANA.state.corners = []; ANA.state.temps = '27'; ANA.plotOutputs = () => {}; ANA.annotate = () => {};`;
  const values = `ANA.runs.map((r) => ({ label: r.label, ok: r.ok, error: r.error, values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, typeof v === 'number' ? +v.toPrecision(6) : v])) }))`;
  const errors = `ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8)`;
  const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;

  // ---------------------------------------------------------------- import
  if (want('import')) {
    const src = `${OUT}/param_ports.v`;
    Host.fs.writeText(src, `module param_ports #(
    parameter A = 2,
    parameter B = 3
) (
    input  wire [A+B-1:0]    x,
    output wire [(1<<A)-1:0] y
);
    assign y = x[(1<<A)-1:0];
endmodule
`);
    const e = Importers.verilogaView(ws, lib, 'param_ports', 'verilog', src, Host.fs.readText(src), { type: 'verilog' });
    const sym = ws.symbol(lib, 'param_ports');
    const pins = sym ? sym.pins.map((p) => p.name) : null;
    const info = ws.vlInfo(lib, 'param_ports', 'verilog');
    group('import', !e && pins && pins.join(' ') === 'x[4] x[3] x[2] x[1] x[0] y[3] y[2] y[1] y[0]' && info && !info.errors.length, { error: e, pins, errors: info && info.errors });
  }

  // ---------------------------------------------------------------- reset and race
  if (want('reset') || want('race')) {
    await ana('rst_tb');
    const setup = `${base}
      ANA.state.vars = [{ name: 'dummy', value: '1' }];
      ANA.state.analyses.op.enabled = false;
      Object.assign(ANA.state.analyses.tran, { enabled: true, stop: '6n', step: '10p', maxstep: '10p', start: '' });
      ANA.state.outputs = [
        { name: 'q1_reset', expr: 'value(v(q1), 1.5n)', analysis: 'tran', plot: false, spec: '' },
        { name: 'q0_reset', expr: 'value(v(q0), 1.5n)', analysis: 'tran', plot: false, spec: '' },
        { name: 'q1_edge1', expr: 'value(v(q1), 3.8n)', analysis: 'tran', plot: false, spec: '' },
        { name: 'q0_edge1', expr: 'value(v(q0), 3.8n)', analysis: 'tran', plot: false, spec: '' },
        { name: 'q1_edge2', expr: 'value(v(q1), 5.8n)', analysis: 'tran', plot: false, spec: '' },
        { name: 'q0_edge2', expr: 'value(v(q0), 5.8n)', analysis: 'tran', plot: false, spec: '' },
      ];`;
    if (want('reset')) {
      const r = await inAna(`${setup}
        ANA.state.sweep = { var: '', values: '' };
        Host.fs.rm(ANA.ws.dir + '/.icd_cache/vvp');
        await ANA.run();
        const dir = ANA.runs[0] && ANA.runs[0].dir;
        return { runs: ${values}, errors: ${errors}, wrapper: dir ? (Host.fs.readText(dir + '/icd_cosim.v') || '').split('\\n').filter((l) => /_q\\b|#0/.test(l)) : null,
          iverilog: ANA.lines.filter((l) => /^iverilog /.test(l.text)).map((l) => l.text.replace(/^.*-s icd_cosim /, '')) };`);
      const v = r.runs && r.runs[0] ? r.runs[0].values : {};
      // reset (q = 2): q1 high, q0 low; first counted edge (q = 3): both high; second (q = 0): both low
      const pass = r.runs && r.runs[0] && r.runs[0].ok && near(v.q1_reset, 1.2, 1e-3) && near(v.q0_reset, 0, 1e-3) && near(v.q1_edge1, 1.2, 1e-3) && near(v.q0_edge1, 1.2, 1e-3)
        && near(v.q1_edge2, 0, 1e-3) && near(v.q0_edge2, 0, 1e-3) && r.iverilog.length === 1 && !/cnt_core\.v/.test(r.iverilog[0]);
      group('reset', pass, r);
    }
    if (want('race')) {
      const n = Number(args.raceN) || 20;
      const r = await inAna(`${setup}
        ANA.state.sweep = { var: 'dummy', values: '1 2 3 4' };
        ANA.state.parallel = 4;
        const out = [];
        for (let k = 0; k < ${n}; k++) {
          Host.fs.rm(ANA.ws.dir + '/.icd_cache/vvp');
          await ANA.run();
          out.push({ ok: ANA.runs.filter((x) => x.ok).length, n: ANA.runs.length, err: ANA.runs.filter((x) => !x.ok).map((x) => x.error), compiles: ANA.lines.filter((l) => /^compiled \\d+ Verilog block/.test(l.text)).length,
            q1: ANA.runs.map((x) => x.values.q1_reset) });
        }
        return { iterations: out, errors: ${errors} };`);
      const it = r.iterations || [];
      const pass = it.length === n && it.every((x) => x.ok === 4 && x.n === 4 && x.q1.every((q) => Math.abs(q - 1.2) < 1e-3));
      group('race', pass, { okRuns: it.reduce((s, x) => s + x.ok, 0), totalRuns: it.reduce((s, x) => s + x.n, 0), compilesPerIteration: it.map((x) => x.compiles), failures: it.filter((x) => x.ok !== 4), errors: r.errors, error: r.error });
    }
  }

  // ---------------------------------------------------------------- values in the three simulators
  if (want('values')) {
    await ana('src_tb');
    const res = {};
    for (const sim of ['ngspice', 'xyce', 'vacask']) {
      if (!tools[sim === 'xyce' ? 'xyce' : sim]) { res[sim] = { skipped: true }; continue; }
      res[sim] = await inAna(`${base}
        ANA.state.simulator = '${sim}';
        ANA.state.vars = [{ name: 'ideal', value: '0.2' }, { name: 'fck', value: '1g' }, { name: 'vdd', value: '1.2' }];
        ANA.state.sweep = { var: '', values: '' };
        ANA.state.analyses.op.enabled = true;
        Object.assign(ANA.state.analyses.tran, { enabled: true, stop: '2n', step: '1p', maxstep: '1p', start: '' });
        ANA.state.outputs = [
          { name: 'vmax', expr: 'ymax(v(out))', analysis: 'tran', plot: false, spec: '' },
          { name: 't50', expr: 'cross(v(out), 0.4, 1, "rise")', analysis: 'tran', plot: false, spec: '' },
          { name: 'tfall', expr: 'cross(v(out), 0.4, 1, "fall")', analysis: 'tran', plot: false, spec: '' },
          { name: 'vb', expr: 'v(b)', analysis: 'op', plot: false, spec: '' },
          { name: 'vh', expr: 'v(h)', analysis: 'op', plot: false, spec: '' },
        ];
        await ANA.run();
        const deck = ANA.lastDeck || '';
        return { runs: ${values}, errors: ${errors}, lines: deck.split('\\n').filter((l) => /^(V1|VB|VH)\\b|^\\s*(V1|VB|VH) \\(/.test(l)) };`);
    }
    const okSim = (x) => x && (x.skipped || (x.runs && x.runs[0] && x.runs[0].ok && near(x.runs[0].values.vmax, 0.8, 1e-4) && near(x.runs[0].values.t50, 0.505e-9, 2e-12)
      && near(x.runs[0].values.tfall, 1.015e-9, 2e-12) && near(x.runs[0].values.vb, 2.4, 1e-6) && near(x.runs[0].values.vh, 0.6, 1e-6)));
    const ng = res.ngspice && res.ngspice.lines ? res.ngspice.lines.join(' | ') : '';
    const braced = /pulse\(0 \{1-ideal\} \{0\.5\/fck\} 10p 10p \{0\.5\/fck\} \{1\/fck\}\)/.test(ng) && /VB b 0 dc \{2\*vdd\}/.test(ng) && /VH h 0 dc \{vdd\/2\}/.test(ng);
    group('values', braced && ['ngspice', 'xyce', 'vacask'].every((s) => okSim(res[s])), { braced, ...res });
  }

  // ---------------------------------------------------------------- control
  if (want('control')) {
    // the OpenMP environment of the run, printed by a script (ngspice would read $NAME in a control line as its own variable)
    const envScript = `${OUT}/ompenv.sh`;
    Host.fs.writeText(envScript, '#!/bin/sh\necho OMPENV=$OMP_NUM_THREADS:$OMP_WAIT_POLICY\n');
    await Host.proc.run({ cmd: 'chmod', args: ['+x', envScript] });
    await ana('ctl_tb');
    const r = await inAna(`${base}
      ANA.state.simulator = 'ngspice';
      ANA.state.vars = [];
      ANA.state.sweep = { var: '', values: '' };
      ANA.state.analyses.op.enabled = true;
      ANA.state.analyses.tran.enabled = false;
      ANA.state.parallel = 4;
      ANA.state.controlPre = 'alter VD dc = 0.7\\nshell ${envScript}';
      ANA.state.control = 'echo AFTER_MARK';
      ANA.state.outputs = [{ name: 'vd', expr: 'v(d)', analysis: 'op', plot: false, spec: '' }];
      await ANA.run();
      const deck = ANA.lastDeck || '';
      const ctl = deck.slice(deck.lastIndexOf('.control')).split('\\n');
      const log = Host.fs.readText(ANA.runs[0].dir + '/ngspice.log') || '';
      // a saved state of before the change (no controlPre): loads and netlists, its control lines after the analyses
      delete ANA.state.controlPre;
      ANA.state.control = 'echo OLD_STATE';
      const old = ANA.controlLines();
      // four runs in parallel: 1 thread each, the field overrides; the deck of a parallel run sets it before the analyses
      ANA.state.sweep = { var: 'x', values: '1 2 3 4' };
      const t4 = ANA.threadsPerRun();
      const ctl4 = ANA.controlLines();
      const env4 = ANA.procEnv({});
      ANA.state.threads = '3';
      const t3 = ANA.threadsPerRun();
      return { runs: ${values}, ctl, omp: (log.match(/OMPENV=\\S*/) || [null])[0], threads1: ctl.find((l) => /num_threads/.test(l)) || null, t4, ctl4: ctl4.slice(0, 3), env4, t3, old };`);
    const ctl = r.ctl || [];
    const at = (re) => ctl.findIndex((l) => re.test(l));
    // a single run keeps ngspice's own thread setting: no num_threads line, no OpenMP variables
    const order = at(/^alter VD/) >= 0 && at(/^alter VD/) < at(/^op$/) && at(/^op$/) < at(/^echo AFTER_MARK/) && at(/^echo AFTER_MARK/) < at(/^quit/);
    const pass = order && r.runs && r.runs[0] && r.runs[0].ok && near(r.runs[0].values.vd, 0.7, 1e-9) && !!r.omp && r.threads1 === null
      && r.t4 === 1 && r.ctl4[1] === 'set num_threads=1' && r.env4.OMP_NUM_THREADS === '1' && r.env4.OMP_WAIT_POLICY === 'passive' && r.t3 === 3 && r.old.indexOf('echo OLD_STATE') > r.old.indexOf('op');
    group('control', pass, { order, ...r });
  }

  // ---------------------------------------------------------------- cpu: CPU of a 4-way sweep, default threads
  if (want('cpu')) {
    // each run reports its process CPU time (all threads) from /proc through a control line after the analyses
    const script = `${OUT}/cpu.sh`;
    Host.fs.writeText(script, '#!/bin/sh\np=$PPID\nwhile [ "$p" -gt 1 ] && [ "$(cat /proc/$p/comm)" != ngspice ]; do p=$(cut -d" " -f4 /proc/$p/stat); done\necho CPUTICKS $(cut -d" " -f14 /proc/$p/stat) $(cut -d" " -f15 /proc/$p/stat) $(getconf CLK_TCK)\n');
    await Host.proc.run({ cmd: 'chmod', args: ['+x', script] });
    await ana('chain_tb');
    const campaign = (parallel, threads) => inAna(`${base}
      ANA.state.models = Tech.get('ihp-sg13g2').models().filter((m) => /MOSlv/.test(m.file)).map((m) => ({ ...m, enabled: true }));
      ANA.state.simulator = 'ngspice';
      ANA.state.vars = [{ name: 'cl', value: '5f' }];
      ANA.state.sweep = { var: 'cl', values: '5f 6f 7f 8f' };
      ANA.state.parallel = ${parallel};
      ANA.state.threads = '${threads}';
      ANA.state.analyses.op.enabled = false;
      Object.assign(ANA.state.analyses.tran, { enabled: true, stop: '4n', step: '1p', maxstep: '1p', start: '' });
      ANA.state.controlPre = '';
      ANA.state.control = 'shell ${script}';
      ANA.state.outputs = [];
      const t0 = Date.now();
      await ANA.run();
      const wall = (Date.now() - t0) / 1000;
      const cpu = ANA.runs.map((r) => { const m = /CPUTICKS (\\d+) (\\d+) (\\d+)/.exec(Host.fs.readText(r.dir + '/ngspice.log') || ''); return m ? (+m[1] + +m[2]) / +m[3] : null; });
      return { ok: ANA.runs.filter((r) => r.ok).length, threads: ANA.threadsPerRun(), wall, cpu, total: cpu.reduce((s, x) => s + (x || 0), 0) };`);
    const seq = await campaign(1, '1');                     // four sequential runs, one thread each
    const def = await campaign(4, '');                      // the default: four in parallel
    const cores = (await inAna('return navigator.hardwareConcurrency;')) || 1;
    const quarter = await campaign(4, String(Math.max(1, Math.floor(cores / 4))));   // for comparison: cores / runs threads
    const ratio = seq.total > 0 ? def.total / seq.total : null;
    group('cpu', seq.ok === 4 && def.ok === 4 && def.threads === 1 && ratio != null && ratio < 1.2 && def.cpu.every((x) => x != null),
      { ratioDefaultToSequential: ratio && +ratio.toFixed(3), sequential: seq, default: def, coresPerRuns: { ...quarter, ratio: seq.total > 0 ? +(quarter.total / seq.total).toFixed(3) : null }, cores });
  }

  // ---------------------------------------------------------------- bridge: A/D bridge delay explicit (1 ps)
  if (want('bridge')) {
    await ana('bridge_tb');
    const r = await inAna(`${base}
      ANA.state.simulator = 'ngspice';
      ANA.state.vars = [];
      ANA.state.sweep = { var: '', values: '' };
      ANA.state.analyses.op.enabled = false;
      Object.assign(ANA.state.analyses.tran, { enabled: true, stop: '3n', step: '1p', maxstep: '1p', start: '' });
      ANA.state.controlPre = ''; ANA.state.control = '';
      ANA.state.outputs = [
        { name: 'ymax', expr: 'ymax(v(y))', analysis: 'tran', plot: false, spec: '' },
        { name: 'lat_rise', expr: 'cross(v(y), 0.6, 1, "rise") - cross(v(a), 0.6, 1, "rise")', analysis: 'tran', plot: false, spec: '' },
        { name: 'lat_fall', expr: 'cross(v(y), 0.6, 1, "fall") - cross(v(a), 0.6, 1, "fall")', analysis: 'tran', plot: false, spec: '' },
      ];
      await ANA.run();
      return { runs: ${values}, errors: ${errors}, models: (ANA.lastDeck || '').split('\\n').filter((l) => /^\\.model ms_/.test(l)) };`);
    const v = r.runs && r.runs[0] ? r.runs[0].values : {};
    const pass = r.runs && r.runs[0] && r.runs[0].ok && v.ymax > 1.19 && v.lat_rise > 0 && v.lat_rise < 10e-12 && v.lat_fall > 0 && v.lat_fall < 10e-12
      && r.models.some((l) => /adc_bridge\(.*rise_delay=1p fall_delay=1p\)/.test(l)) && r.models.some((l) => /dac_bridge\(.*input_load=1e-12 t_rise=1p t_fall=1p\)/.test(l));
    group('bridge', pass, r);
  }

  // ---------------------------------------------------------------- ensure: the compile cache follows an edited verilog.v
  if (want('ensure')) {
    const text = (n) => `\`timescale 1ns/1ps\nmodule ens (input wire a, output wire y);\n  assign y = a;\n  initial $display("ICDVER ${n}");\nendmodule\n`;
    if (!ws.hasView(lib, 'ens', 'verilog')) ws.createView(lib, 'ens', 'verilog', 'verilog', null, text(1));
    const dirE = ws.viewDir(lib, 'ens', 'verilog');
    const ivRoot = Host.path.dirname(Host.path.dirname(Host.tools().tools.iverilog));
    const vvpOut = async (f) => { const out = []; await Host.proc.run({ cmd: Host.path.join(ivRoot, 'bin', 'vvp'), args: [f], env: { LD_LIBRARY_PATH: Host.path.join(ivRoot, 'lib') } }, (l) => out.push(l)); return (out.join(' ').match(/ICDVER \d+/) || [null])[0]; };
    const a = await VerilogD.ensure(ws, lib, 'ens', 'verilog');
    const b = await VerilogD.ensure(ws, lib, 'ens', 'verilog');
    const ra = await vvpOut(a.vvp);
    Host.fs.writeText(dirE + '/verilog.v', text(2));
    const c = await VerilogD.ensure(ws, lib, 'ens', 'verilog');
    const rc = await vvpOut(c.vvp);
    // a header file added to the view folder: also a change
    Host.fs.writeText(dirE + '/inc.vh', '// nothing\n');
    const d = await VerilogD.ensure(ws, lib, 'ens', 'verilog');
    group('ensure', a.ok && a.compiled && b.ok && !b.compiled && ra === 'ICDVER 1' && c.ok && c.compiled && rc === 'ICDVER 2' && d.compiled,
      { first: a.compiled, second: b.compiled, afterEdit: c.compiled, run1: ra, run2: rc, afterInclude: d.compiled, error: a.error || c.error });
  }

  // ---------------------------------------------------------------- limit
  if (want('limit')) {
    await ana('long_tb');
    const r = await inAna(`${base}
      ANA.state.simulator = 'ngspice';
      ANA.state.vars = [];
      ANA.state.sweep = { var: '', values: '' };
      ANA.state.analyses.op.enabled = false;
      Object.assign(ANA.state.analyses.tran, { enabled: true, stop: '10u', step: '1p', maxstep: '1p', start: '' });
      ANA.state.outputs = [];
      const out = { defaultLimit: ANA.runLimit() };
      // a limit of 2 s stops the run
      ANA.state.runLimit = '2';
      let t0 = Date.now();
      await ANA.run();
      out.limited = { ms: Date.now() - t0, ok: ANA.runs[0].ok, error: ANA.runs[0].error, msg: ANA.lines.filter((l) => /run time limit/.test(l.text)).map((l) => l.text) };
      // no limit: the run goes on past the old behaviour's limit of a short limit; Stop after 4 s ends it at once
      ANA.state.runLimit = '';
      t0 = Date.now();
      const p = ANA.run();
      await new Promise((res) => setTimeout(res, 4000));
      const runningAt4 = !!ANA.running;
      const dir = ANA.simDir() + '/nominal';
      const tStop = Date.now();
      ANA.stop();
      await p;
      out.stopped = { runningAt4, stopMs: Date.now() - tStop, totalMs: Date.now() - t0, ok: ANA.runs[0] && ANA.runs[0].ok };
      const pg = await Host.proc.run({ cmd: 'pgrep', args: ['-f', dir + '/input.cir'] });
      out.leftover = pg.stdout.trim();
      return out;`);
    // the source: no fixed timeout is passed to the simulator processes
    const src = Host.fs.readText(Host.launch.appRoot + '/src/ana/ana.js') || '';
    const noFixed = !/timeout:\s*3600/.test(src) && (src.match(/timeout: limit/g) || []).length === 3;
    const pass = r.defaultLimit === 0 && r.limited && !r.limited.ok && r.limited.error === 'timeout' && r.limited.ms < 6000 && r.limited.msg.length === 1
      && r.stopped && r.stopped.runningAt4 && r.stopped.stopMs < 3500 && r.leftover === '' && noFixed;
    group('limit', pass, { ...r, noFixedTimeoutInSource: noFixed });
  }

  // ---------------------------------------------------------------- changed
  if (want('changed')) {
    await ana('chg_tb');
    await inAna(`${base}
      ANA.state.simulator = 'ngspice';
      ANA.state.vars = [{ name: 'k', value: '1' }];
      ANA.state.sweep = { var: 'k', values: '1:1:20' };
      ANA.state.parallel = 2;
      ANA.state.analyses.op.enabled = false;
      Object.assign(ANA.state.analyses.tran, { enabled: true, stop: '40n', step: '1p', maxstep: '1p', start: '' });
      ANA.state.outputs = [{ name: 'vmid', expr: 'value(v(xdut.mid), 1n)', analysis: 'tran', plot: false, spec: '' }];
      ANA.run();
      return true;`);
    let done = 0;
    for (let k = 0; k < 600 && done < 3; k++) { await sleep(100); done = await inAna('return ANA.running ? ANA.running.done : -1;'); if (done < 0) break; }
    // a schematic of the hierarchy saved during the campaign (R2 1k -> 3k)
    const s = ws.read(lib, 'sub2', 'schematic');
    s.instances.find((i) => i.name === 'R2').params.r = '3k';
    ws.write(lib, 'sub2', 'schematic', 'schematic', s);
    for (let k = 0; k < 1200; k++) { await sleep(100); if (await inAna('return !ANA.running;')) break; }
    const r = await inAna(`return { n: ANA.runs.length, ok: ANA.runs.filter((x) => x.ok).length, skip: ANA.runStat.filter((x) => x.s === 'skip').length, vmid: ANA.runs.map((x) => x.values.vmid),
      msg: ANA.lines.filter((l) => /changed/.test(l.text)).map((l) => l.text) };`);
    const pass = done >= 3 && r.n < 20 && r.skip > 0 && r.n + r.skip >= 20 && r.msg.some((m) => /^fx sub2 schematic changed/.test(m)) && r.vmid.every((v) => near(v, 0.25, 0.051) || v === undefined);
    group('changed', pass, { doneWhenSaved: done, ...r });
  }

  // ---------------------------------------------------------------- hier
  if (want('hier')) {
    const top = { lib, cell: 'hier_tb', view: 'schematic' };
    const errs = {};
    for (const p of ['dut/nonet', 'nobody/mid', 'mid', 'VA/x']) { try { errs[p] = Netlist.hierNet(ws, top, p); } catch (e) { errs[p] = e.message; } }
    const names = { ngspice: Netlist.hierNet(ws, top, 'dut/mid'), xyce: Netlist.hierNet(ws, top, 'dut/mid', { sim: 'xyce' }), pin: Netlist.hierNet(ws, top, 'dut/a') };
    await ana('hier_tb');
    const res = {};
    for (const sim of ['ngspice', 'xyce', 'vacask']) {
      if (!tools[sim]) { res[sim] = { skipped: true }; continue; }
      res[sim] = await inAna(`${base}
        ANA.state.simulator = '${sim}';
        ANA.state.vars = [];
        ANA.state.sweep = { var: '', values: '' };
        ANA.state.analyses.op.enabled = true;
        ANA.state.analyses.tran.enabled = false;
        ANA.state.outputs = [{ name: 'probe', expr: 'v(probe)', analysis: 'op', plot: false, spec: '' }, { name: 'pa', expr: 'v(pa)', analysis: 'op', plot: false, spec: '' }];
        // internal nets as saved signals (Add Signals > Nets inside cells does this)
        if ('${sim}' !== 'vacask') ANA.state.outputs.push({ name: 'dut/mid', expr: 'v(' + Netlist.hierNet(ANA.ws, ANA.design(), 'dut/mid').toLowerCase() + ')', analysis: 'op', plot: false, spec: '' });
        await ANA.run();
        return { runs: ${values}, errors: ${errors}, lines: (ANA.lastDeck || '').split('\\n').filter((l) => /^VH[12] /.test(l)) };`);
    }
    const ok = (x) => x && x.runs && x.runs[0] && x.runs[0].ok && near(x.runs[0].values.probe, 0.75, 1e-9) && near(x.runs[0].values.pa, 1, 1e-9);
    const pass = names.ngspice === 'Xdut.mid' && names.xyce === 'Xdut:mid' && names.pin === 'a'
      && /has no net nonet/.test(errs['dut/nonet']) && /has no instance nobody/.test(errs['nobody/mid']) && /give the instance path/.test(errs.mid) && /is a device/.test(errs['VA/x'])
      && ok(res.ngspice) && near(res.ngspice.runs[0].values['dut/mid'], 0.75, 1e-9) && (res.xyce.skipped || (ok(res.xyce) && near(res.xyce.runs[0].values['dut/mid'], 0.75, 1e-9)))
      && (res.vacask.skipped || (res.vacask.errors || []).some((e) => /VACASK has no hierarchical node names/.test(e)));
    group('hier', pass, { names, errs, ...res });
  }

  // ---------------------------------------------------------------- lock (workspace lock)
  if (want('lock')) {
    const other = OUT + '/ws2';
    Host.fs.rm(other);
    Workspace.create(other);
    const own = Host.lockWorkspace(dir);
    const b = Host.lockWorkspace(other);   // takes ws2, releases ws
    Host.lockWorkspace(dir);                // back to ws: the lock of ws2 is released
    const releasedB = !Host.fs.exists(b.file);
    // another live ICDesigner (a process whose command line says so) holds ws2
    let pid = null;
    Host.proc.run({ cmd: 'bash', args: ['-c', 'echo PID $$; exec -a icdesigner-other sleep 30'], onStart: () => {} }, (l) => { const m = /^PID (\d+)/.exec(l); if (m) pid = +m[1]; });
    for (let k = 0; k < 50 && !pid; k++) await sleep(50);
    await sleep(200);
    Host.fs.writeText(b.file, JSON.stringify({ pid, host: null, started: 'test', app: 'ICDesigner' }));
    const refused = Host.lockWorkspace(other);
    LM.openWorkspace(other);
    const lmKept = LM.ws && LM.ws.dir === dir;
    // that instance ends: its lock is stale and taken over
    await Host.proc.run({ cmd: 'kill', args: [String(pid)] });
    await sleep(300);
    const taken = Host.lockWorkspace(other);
    const held = JSON.parse(Host.fs.readText(b.file) || '{}');
    Host.lockWorkspace(dir);
    LM.openWorkspace(dir);
    const pass = own.ok && b.ok && releasedB && pid && refused.ok === false && /open in another ICDesigner \(pid \d+/.test(refused.error) && lmKept && taken.ok && held.pid !== pid;
    group('lock', pass, { own, b, releasedB, pid, refused, lmKept, taken, heldPid: held.pid });
  }

  R.pass = Object.values(R.groups).every((g) => g.pass);
  R.summary = Object.fromEntries(Object.entries(R.groups).map(([k, g]) => [k, g.pass]));
  return R;
})();
