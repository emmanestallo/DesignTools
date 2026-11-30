// ICD_TEST_JS (Library Manager): IHP SG13G2 HDLPhy handoff. Imports an IHP HDLPhy run into demo_ihp through the import
// dialog, checks the schematic against final_pg.v, runs LVS (match, then three planted faults that must fail: a cell
// deleted, two flip-flop pins swapped, two output nets renamed into each other), and simulates the block at transistor
// level in an analog testbench, from its schematic and through a config that binds it to its layout (devices only, then
// with parasitic capacitance); the output bits at the sampling instants are compared with an Icarus Verilog
// simulation of the RTL. The routine run uses HDLPhy's counter example (about 2 min); MASH11DSM retargeted to IHP is
// the full-block option: with cycles=12 about 13 min (9 of them with parasitic capacitance), ngspice peaking at 2.7 GB
// while it writes the raw file; 24 cycles peak near 3.5 GB.
// tests/run.sh tests/t_hdlphy_ihp.js <out> libmgr --test-arg hdlphyRun=<IHP HDLPhy project or run folder>
//   [--test-arg word=0x9E37] (data inputs, LSB first in port order) [--test-arg cycles=24] [--test-arg timeout=<s>]
// Stimulus: 100 MHz clock (first rising edge at 2 ns, reset released at 3 ns, active-low reset), the other inputs fixed
// by word; samples 1 ns before each rising clock edge, logic threshold vdd/2 (vdd = 1.2 V).
// Returns { pass, failures, ... }: pass is true when every check holds.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const RUN = window.host.launch.args.hdlphyRun;
  const WORD = BigInt(window.host.launch.args.word || '0x9E37');
  const CYCLES = Number(window.host.launch.args.cycles || 24);
  const VDD = 1.2;
  const LIB = 'demo_ihp';
  const dir = OUT + '/ws';
  const out = { failures: [] };
  const fail = (m) => out.failures.push(m);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  const ev = async (kind, code) => { const r = await Host.dev.eval(kind, code); if (r.error) fail(`${kind}: ${r.error}`); return r.value; };
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);

  // ------------------------------------------------------------ the run and its netlist (independent count)
  const runs = Importers.hdlphyRuns(RUN);
  out.runs = runs.map((r) => ({ top: r.top, pdk: r.pdk }));
  const run = runs[0];
  if (!run) return { pass: false, failures: ['no finished HDLPhy run in ' + RUN] };
  if (run.pdk !== 'ihp-sg13g2') fail(`PDK detected as ${run.pdk}, expected ihp-sg13g2`);
  const top = run.top;
  const pg = Host.fs.readText(run.netlist) || '';
  const parsed = Verilog.parseNetlist(pg, top);
  const isFill = (c) => /^sg13g2_fill_\d+$/.test(c);
  const kept = parsed.insts.filter((i) => !isFill(i.cell));
  const nets = new Set(parsed.ports.flatMap((p) => p.bits));
  for (const i of kept) for (const n of Object.values(i.conns)) if (n && !/^1'[bh][01]$/.test(n)) nets.add(n.replace(/\s+/g, ''));
  // a cell pin that final_pg.v leaves out (the outputs of OpenROAD's clock-load cells) is a net of its own, in the
  // schematic as in LVS, and Check and Save reports it as not connected
  const open = [];
  for (const i of kept) for (const p of (Tech.stdcells('ihp-sg13g2').cells.get(i.cell) || { pins: [] }).pins) if (!i.conns[p.name]) open.push(`${i.name.replace(/[^A-Za-z0-9_]/g, '_')}.${p.name}`);
  const netCount = nets.size + open.length;
  const metrics = run.lvs || {};
  out.netlist = { instances: parsed.insts.length, fill: parsed.insts.length - kept.length, kept: kept.length, nets: netCount, unconnectedPins: open, ports: parsed.ports.flatMap((p) => p.bits).length,
    hdlphyLvs: metrics.lvs ? { devices: metrics.lvs.lvs_source_devices, nets: metrics.lvs.lvs_source_nets, transistors: metrics.lvs.lvs_source_transistors } : null };

  // ------------------------------------------------------------ import through the dialog
  Importers.hdlphyDialog(ws, LM, RUN);
  await sleep(900);
  const sel = [...document.querySelectorAll('.modal select')].map((s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent) }));
  out.dialog = sel;
  if (!sel[0] || !/\(ihp-sg13g2\)/.test(sel[0].options[0])) fail('dialog: the run is not listed as ihp-sg13g2');
  if (!sel[1] || sel[1].value !== LIB || sel[1].options.some((o) => o !== LIB)) fail('dialog: the library choice is not the IHP library only');
  const btn = [...document.querySelectorAll('.modal .vs-button')].find((b) => b.textContent === 'Import');
  if (btn) btn.click(); else fail('dialog: no Import button');
  await sleep(1500);
  for (const v of ['layout', 'schematic', 'symbol']) if (!ws.hasView(LIB, top, v)) fail(`dialog import: no ${v} view`);
  // the same import again, for its messages
  const res = Importers.hdlphy(ws, run, LIB, top, { layout: true, schematic: true, symbol: true, decap: true, replace: true });
  out.import = { ok: res.ok, messages: res.messages.map((m) => m.kind + ': ' + m.text) };
  if (!res.ok || res.messages.some((m) => m.kind === 'error' || m.kind === 'warn')) fail('import messages: ' + out.import.messages.join(' | '));
  LM.refresh();
  const sym = ws.symbol(LIB, top);
  if (!sym || sym.pins.length !== out.netlist.ports) fail(`symbol: ${sym ? sym.pins.length : 0} pins, ${out.netlist.ports} port bits in final_pg.v`);

  // ------------------------------------------------------------ schematic: counts, Check and Save
  await Host.openWindow('editor', { open: { lib: LIB, cell: top, view: 'schematic' }, workspace: dir });
  await sleep(2500);
  out.schematic = await ev('editor', `(async () => {
    const ed = Shell.active.ed;
    const d = ed.checkSchematic();
    await ed.checkAndSave();
    const insts = ed.data.instances;
    const conn = ed.connectivity();
    return { instances: insts.length, std: insts.filter((i) => i.lib === 'sg13g2_stdcell' && Tech.stdcellSymbol('ihp-sg13g2', i.cell)).length,
      nets: [...conn.nets.keys()].filter((n) => n !== '0').length, errors: d.filter((x) => x.kind === 'error').map((x) => x.msg).slice(0, 5),
      warnings: d.filter((x) => x.kind === 'warning').map((x) => x.msg), dirty: ed.dirty };
  })()`) || {};
  const S = out.schematic;
  if (S.instances !== kept.length) fail(`schematic: ${S.instances} instances, ${kept.length} non-fill cells in final_pg.v`);
  if (S.std !== S.instances) fail(`schematic: ${S.instances - S.std} instances without an sg13g2_stdcell symbol`);
  if (S.nets !== netCount) fail(`schematic: ${S.nets} nets, ${netCount} in final_pg.v`);
  if (out.netlist.hdlphyLvs && out.netlist.hdlphyLvs.nets !== S.nets) fail(`schematic: ${S.nets} nets, HDLPhy's LVS source has ${out.netlist.hdlphyLvs.nets}`);
  if (out.netlist.hdlphyLvs && out.netlist.hdlphyLvs.devices !== S.instances) fail(`schematic: ${S.instances} cells, HDLPhy's LVS source has ${out.netlist.hdlphyLvs.devices}`);
  const expectWarn = open.map((p) => `${p} is not connected`).sort();
  const unexpected = (S.warnings || []).filter((w) => !expectWarn.includes(w));
  if ((S.errors || []).length || unexpected.length || (S.warnings || []).length !== expectWarn.length) fail('check: ' + [...(S.errors || []), ...unexpected].join('; ') + ` (${(S.warnings || []).length} warnings, ${expectWarn.length} expected)`);
  S.warnings = (S.warnings || []).slice(0, 8);
  // simulation netlist of the block
  out.simNetlist = await ev('editor', `(() => { const nl = Netlist.build(Shell.active.ed.ws, { lib: '${LIB}', cell: '${top}', view: 'schematic' }, { mode: 'sim', top: 'subckt' });
    return { errors: nl.errors.slice(0, 5), warnings: nl.warnings.slice(0, 5), calls: (nl.subckts.join('\\n').match(/^X/gm) || []).length }; })()`) || {};
  if ((out.simNetlist.errors || []).length || out.simNetlist.calls !== kept.length) fail(`simulation netlist: ${out.simNetlist.calls} cell calls, errors ${JSON.stringify(out.simNetlist.errors)}`);

  // ------------------------------------------------------------ LVS, and two planted faults
  await Host.openWindow('editor', { open: { lib: LIB, cell: top, view: 'layout' }, workspace: dir });
  await sleep(2500);
  const lvs = async () => ev('editor', `(async () => { const ed = Shell.active.ed; const t0 = Date.now(); await ed.runLVS(); const l = ed.lastLVS || {}; const d = l.details || {};
    return { ok: l.ok, match: l.match, verdict: l.verdict, error: l.error, layout: d.layout_devices, schematic: d.schematic_devices, s: (Date.now() - t0) / 1000,
      circuits: (d.circuits || []).map((c) => ({ status: c.status, nets: (c.nets || []).length, devices: (c.devices || []).length, pins: (c.pins || []).length })) }; })()`);
  out.lvs = await lvs() || {};
  if (!out.lvs.match || !out.lvs.layout || out.lvs.layout !== out.lvs.schematic) fail(`LVS: ${JSON.stringify(out.lvs)}`);
  const good = JSON.parse(JSON.stringify(ws.read(LIB, top, 'schematic')));
  const write = (d) => { ws.write(LIB, top, 'schematic', 'schematic', d); };
  // fault 1: one logic cell deleted
  const victim = good.instances.find((i) => !/decap/.test(i.cell));
  write({ ...good, instances: good.instances.filter((i) => i !== victim) });
  await sleep(1100);
  out.lvsDeleted = { removed: `${victim.name} (${victim.cell})`, ...(await lvs() || {}) };
  if (out.lvsDeleted.match !== false || out.lvsDeleted.ok !== true) fail(`LVS with ${victim.name} deleted: ${JSON.stringify(out.lvsDeleted)}`);
  // fault 2: two pins of one flip-flop swapped (D and RESET_B: not permutable)
  const ff = good.instances.find((i) => /^sg13g2_df/.test(i.cell));
  const fsym = Tech.stdcellSymbol('ihp-sg13g2', ff.cell);
  const labelAt = (d, pin) => {
    const p = fsym.pins.find((x) => x.name === pin);
    const [ox, oy] = { left: [-10, 0], right: [10, 0], top: [0, 10], bottom: [0, -10] }[p.side] || [0, 0];
    return d.labels.find((l) => l.x === ff.x + p.x + ox && l.y === ff.y + p.y + oy);
  };
  const bad = JSON.parse(JSON.stringify(good));
  const la = labelAt(bad, 'D'), lb = labelAt(bad, 'RESET_B');
  if (!la || !lb) fail(`fault 2: labels of ${ff.name} not found`);
  else {
    out.swap = `${ff.name} (${ff.cell}): D ${la.text} <-> RESET_B ${lb.text}`;
    [la.text, lb.text] = [lb.text, la.text];
    write(bad);
    await sleep(1100);
    out.lvsSwapped = await lvs() || {};
    if (out.lvsSwapped.match !== false || out.lvsSwapped.ok !== true) fail(`LVS with swapped pins: ${JSON.stringify(out.lvsSwapped)}`);
  }
  // fault 3: two output pins of the schematic renamed into each other (same topology, wrong port names)
  {
    const bad3 = JSON.parse(JSON.stringify(good));
    const op = bad3.pins.filter((p) => p.dir === 'out');
    const lab = (n) => bad3.labels.filter((l) => l.text === n);
    if (op.length >= 2) {
      const [a, c] = [op[0].name, op[1].name];
      out.renamed = `${a} <-> ${c}`;
      for (const l of lab(a)) l.text = '__tmp__';
      for (const l of lab(c)) l.text = a;
      for (const l of lab('__tmp__')) l.text = c;
      write(bad3);
      await sleep(1100);
      out.lvsRenamed = await lvs() || {};
      if (out.lvsRenamed.match !== false || out.lvsRenamed.ok !== true) fail(`LVS with two output nets renamed into each other: ${JSON.stringify(out.lvsRenamed)}`);
    }
  }
  write(good);
  await sleep(1100);
  out.lvsRestored = await lvs() || {};
  if (!out.lvsRestored.match) fail(`LVS after restoring the schematic: ${JSON.stringify(out.lvsRestored)}`);
  await Host.dev.snapshot('editor', `${OUT}/ihp_lvs.png`);

  // ------------------------------------------------------------ testbench and reference (Icarus Verilog)
  const cfg = Host.fs.readJSON(Host.path.join(run.dir, 'config.json')) || {};
  const clkPort = cfg.clock_port || (parsed.ports.find((p) => /^(clk|clock|CLK_IN)$/i.test(p.name)) || {}).name;
  const rstPort = (parsed.ports.find((p) => p.dir === 'in' && p.name !== clkPort && /rst|reset/i.test(p.name)) || {}).name;
  const rstLow = rstPort ? /(b|_n|n)$/i.test(rstPort) : true;
  const isSupply = (n) => /^(VPWR|VGND|VDD|VSS)$/.test(n);
  const dataIns = parsed.ports.filter((p) => p.dir === 'in' && ![clkPort, rstPort].includes(p.name) && !isSupply(p.name));
  const outs = parsed.ports.filter((p) => p.dir === 'out');
  const idx = (b) => { const m = /\[(\d+)\]$/.exec(b); return m ? +m[1] : 0; };
  const level = new Map();   // input bit -> 0/1 from the word, LSB first in port order
  let k = 0;
  for (const p of dataIns) for (const b of [...p.bits].sort((x, y) => idx(x) - idx(y))) level.set(b, Number((WORD >> BigInt(k++)) & 1n));
  out.stimulus = { clock: clkPort, reset: rstPort, resetActiveLow: rstLow, word: '0x' + WORD.toString(16).toUpperCase(), inputs: Object.fromEntries(level), cycles: CYCLES };
  const tSample = (n) => 2.05e-9 + 10e-9 * n + 9e-9;   // 1 ns before rising edge n+1 (the edges cross vdd/2 at 2.05 ns + n * 10 ns)
  const stop = Math.ceil((tSample(CYCLES - 1) + 2e-9) * 1e9) + 'n';
  const outBits = outs.flatMap((p) => p.bits);
  // Icarus: the RTL with the same stimulus
  const rtlDir = OUT + '/rtl';
  Host.fs.mkdir(rtlDir);
  const vconst = (p) => { const bits = [...p.bits].sort((x, y) => idx(y) - idx(x)).map((b) => level.get(b)).join(''); return `${bits.length}'b${bits}`; };
  const tb = ['`timescale 1ps/1ps', 'module icd_tb;', '  reg clk = 0, rst = ' + (rstLow ? 0 : 1) + ';',
    ...outs.map((p) => `  wire ${p.bits.length > 1 ? `[${Math.max(...p.bits.map(idx))}:${Math.min(...p.bits.map(idx))}] ` : ''}${p.name};`),
    `  ${top} dut (${[`.${clkPort}(clk)`, ...(rstPort ? [`.${rstPort}(rst)`] : []), ...dataIns.map((p) => `.${p.name}(${vconst(p)})`), ...outs.map((p) => `.${p.name}(${p.name})`)].join(', ')});`,
    '  initial begin #2050 clk = 1; forever begin #5100 clk = 0; #4900 clk = 1; end end',
    `  initial begin #3050 rst = ${rstLow ? 1 : 0}; end`,
    `  integer n; initial begin #11050; for (n = 0; n < ${CYCLES}; n = n + 1) begin $display("S %0d ${outs.map(() => '%b').join(' ')}", n, ${outs.map((p) => p.name).join(', ')}); #10000; end $finish; end`,
    'endmodule', ''].join('\n');
  Host.fs.writeText(rtlDir + '/icd_tb.v', tb);
  const tools = Host.tools().tools;
  const vvp = Host.path.join(Host.path.dirname(tools.iverilog || ''), 'vvp');
  let r = await Host.proc.run({ cmd: tools.iverilog, args: ['-g2012', '-o', rtlDir + '/icd_tb.vvp', rtlDir + '/icd_tb.v', ...(cfg.sources || [])], cwd: rtlDir, timeout: 120 });
  const ref = [];
  if (r.code !== 0) fail('iverilog: ' + (r.stderr || r.stdout));
  else {
    // vvp of an --enable-libvvp build loads libvvp.so from <prefix>/lib
    const libDir = Host.path.join(Host.path.dirname(Host.path.dirname(tools.iverilog)), 'lib');
    r = await Host.proc.run({ cmd: vvp, args: [rtlDir + '/icd_tb.vvp'], cwd: rtlDir, timeout: 120, env: { LD_LIBRARY_PATH: libDir } });
    if (r.code !== 0) fail('vvp: ' + (r.stderr || r.stdout).slice(-400));
    for (const l of (r.stdout || '').split('\n')) {
      const m = /^S (\d+) (.*)$/.exec(l.trim());
      if (!m) continue;
      const vals = m[2].split(' ');
      const row = {};
      outs.forEach((p, j) => { const s = vals[j]; const w = s.length; for (const b of p.bits) row[b] = s[w - 1 - (idx(b) - Math.min(...p.bits.map(idx)))]; });
      ref.push(row);
    }
    if (ref.length !== CYCLES) fail(`Icarus: ${ref.length} samples, expected ${CYCLES}`);
  }
  out.reference = ref.slice(0, 6).map((row) => outBits.map((b) => row[b]).join(''));

  // the testbench: block symbol, supply, clock, reset, data inputs tied to vdd or ground by label
  const A = (name, cell, x, y, params) => ({ id: 'i' + name, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient: 'R0', params });
  const labels = sym.pins.map((p, j) => {
    let t = p.name;
    if (level.has(p.name)) t = level.get(p.name) ? 'vdd' : 'gnd!';
    else if (p.name === 'VPWR') t = 'vdd'; else if (p.name === 'VGND') t = 'gnd!'; else if (p.name === clkPort) t = 'clk'; else if (p.name === rstPort) t = 'rstb';
    return { id: 'lb' + j, text: t, x: p.x, y: p.y, ...(p.side === 'left' ? { anchor: 'end' } : {}) };
  });
  const b = sym.bbox;
  const tbCell = top + '_tb';
  ws.createCell(LIB, tbCell);
  ws.write(LIB, tbCell, 'schematic', 'schematic', {
    instances: [
      { id: 'iX', name: 'I0', lib: LIB, cell: top, view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} },
      A('V0', 'vdc', b[0] - 300, 0, { dc: 'vdd', acm: '0', acp: '0' }), A('gnd0', 'gnd', b[0] - 300, -30, {}),
      A('V1', 'vpulse', b[0] - 200, 0, { v1: '0', v2: 'vdd', td: '2n', tr: '100p', tf: '100p', pw: '5n', per: '10n', dc: '', acm: '0' }), A('gnd1', 'gnd', b[0] - 200, -30, {}),
      A('V2', 'vpwl', b[0] - 100, 0, { pwl: rstLow ? '0 0 3n 0 3.1n {vdd}' : '0 {vdd} 3n {vdd} 3.1n 0', dc: '', acm: '0' }), A('gnd2', 'gnd', b[0] - 100, -30, {}),
    ],
    wires: [], pins: [],
    labels: [...labels, { id: 'l1', text: 'vdd', x: b[0] - 300, y: 30 }, { id: 'l2', text: 'clk', x: b[0] - 200, y: 30 }, { id: 'l3', text: 'rstb', x: b[0] - 100, y: 30 }],
    notes: [{ id: 'n1', text: `${top} (HDLPhy, IHP SG13G2) in an analog testbench: inputs ${out.stimulus.word}, 100 MHz clock`, x: b[0] - 320, y: b[3] + 40, size: 9 }],
  });
  ws.write(LIB, tbCell, 'config', 'config', { top: { lib: LIB, cell: tbCell, view: 'schematic' }, viewList: ['schematic', 'symbol'],
    cellBindings: { [`${LIB}/${top}`]: 'layout' }, instBindings: {}, extraction: { parasitics: 'none' } });

  // one transient in ANA (view: schematic or config); returns the sampled voltages of the output bits
  const simulate = async (view) => {
    await Host.openWindow('ana', { key: `${LIB}/${tbCell}${view === 'config' ? '/config' : ''}`, lib: LIB, cell: tbCell, view, workspace: dir });
    await sleep(1500);
    const v = await ev('ana:last', `(async () => {
      ANA.state.design.view = '${view}';
      ANA.state.vars = [{ name: 'vdd', value: '${VDD}' }];
      ANA.state.analyses.op.enabled = false;
      ANA.state.analyses.tran = { enabled: true, stop: '${stop}', step: '20p', start: '', maxstep: '', uic: false };
      const bits = ${JSON.stringify(outBits)};
      ANA.state.outputs = [{ name: 'clk', expr: 'v(clk)', analysis: 'tran', plot: true, spec: '' },
        ...bits.map((b, j) => ({ name: b, expr: 'v(' + b + ')', analysis: 'tran', plot: j < 6, spec: '' })),
        { name: 'ivdd_avg', expr: '-average(i(V0))', analysis: 'tran', plot: false, spec: '' }];
      const t0 = Date.now();
      await ANA.run();
      const s = (Date.now() - t0) / 1000;
      const r = ANA.runs[0] || {};
      const p = r.plots && r.plots.tran;
      if (!p) return { ok: false, error: r.error || 'no transient result', errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8), s };
      const t = p.re[p.vars.findIndex((x) => x.name === 'time')];
      const at = (y, x) => { let lo = 0, hi = t.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] <= x) lo = m; else hi = m; } return y[lo] + (y[hi] - y[lo]) * (x - t[lo]) / ((t[hi] - t[lo]) || 1); };
      const samples = {};
      for (const b of bits) {
        const k = p.vars.findIndex((x) => x.name === ('v(' + b + ')').toLowerCase());
        samples[b] = k < 0 ? null : Array.from({ length: ${CYCLES} }, (_, n) => at(p.re[k], ${tSample(0)} + 10e-9 * n));
      }
      const deck = (ANA.lastDeck || '').split('\\n');
      const inc = deck.find((l) => /^\\.include ".*extract/.test(l));
      let ext = null;
      if (inc) { const f = inc.match(/"([^"]+)"/)[1]; const tx = Host.fs.readText(f) || ''; ext = { file: f.split('/').slice(-3).join('/'), devices: (tx.match(/^X\\S*\\s.*\\ssg13_(lv|hv)_[np]mos\\s/gim) || []).length }; }
      return { ok: r.ok, error: r.error, s, points: p.n, ivdd: r.values && r.values.ivdd_avg, samples, ext,
        errors: ANA.lines.filter((l) => l.kind === 'error').map((l) => l.text).slice(0, 8) };
    })()`) || {};
    return v;
  };
  const compare = (name, sim) => {
    const res = { ok: sim.ok, error: sim.error, errors: sim.errors, seconds: sim.s, points: sim.points, ivdd_avg: sim.ivdd, extracted: sim.ext, compared: 0, mismatches: [], minMargin: null };
    if (!sim.samples) { fail(`${name}: ${sim.error || JSON.stringify(sim.errors)}`); return res; }
    let margin = Infinity;
    for (let n = 0; n < ref.length; n++) for (const bit of outBits) {
      const v = sim.samples[bit] ? sim.samples[bit][n] : NaN;
      const got = v > VDD / 2 ? '1' : '0';
      margin = Math.min(margin, Math.abs(v - VDD / 2));
      res.compared++;
      if (!(Number.isFinite(v)) || got !== ref[n][bit]) res.mismatches.push(`${bit}@${n}: ${Number.isFinite(v) ? v.toFixed(3) : v} V, RTL ${ref[n][bit]}`);
    }
    res.minMargin = +margin.toFixed(3);
    res.firstRows = sim.samples[outBits[0]] ? Array.from({ length: Math.min(6, ref.length) }, (_, n) => outBits.map((bit) => (sim.samples[bit][n] > VDD / 2 ? '1' : '0')).join('')) : null;
    if (res.mismatches.length || !res.compared) fail(`${name}: ${res.mismatches.length} of ${res.compared} bits differ from the RTL: ${res.mismatches.slice(0, 6).join('; ')}`);
    res.mismatches = res.mismatches.slice(0, 10);
    return res;
  };
  out.simSchematic = compare('transistor-level (schematic)', await simulate('schematic'));
  await sleep(1000);
  await Host.dev.snapshot('wave', `${OUT}/ihp_wave.png`);
  out.simLayout = compare('transistor-level (config, layout, devices only)', await simulate('config'));
  // the same with parasitic capacitance (Magic, flat; floating fill-cell conductors tied to ground through 1 TOhm)
  ws.write(LIB, tbCell, 'config', 'config', { ...ws.read(LIB, tbCell, 'config'), extraction: { parasitics: 'c' } });
  out.simLayoutC = compare('transistor-level (config, layout, with parasitic capacitance)', await simulate('config'));
  out.pass = out.failures.length === 0;
  return out;
})();
