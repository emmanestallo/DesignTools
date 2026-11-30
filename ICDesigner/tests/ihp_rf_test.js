// node tests/ihp_rf_test.js — the IHP RF devices of sg13g2_pr (src/shared/tech.js, symbols.js): inductor2, inductor3
// (no PDK model: lumped estimate l, r or an error) and the MOS varactor sg13_hv_svaricap. No tools needed; exit code 1
// on any failure.
//  1. symbols: pins and their positions on the 10-unit grid, the pin names the device records use
//  2. simulation lines through Netlist.build (ngspice, Xyce, VACASK): the varactor calls the PDK subcircuit; the inductors
//     netlist the estimate (inductor3 LA-(r/2, l/2)-LC-(r/2, l/2)-LB), with and without r, design variables; no element
//     touches the substrate pin; an empty l stops with an error naming the instance and the em_model view
//  3. LVS lines in the form sg13g2.lvs reads (verified against KLayout 0.30 with the PDK deck): L ... inductor3 / inductor,
//     terminals LA LC LB B / LA LB B, w s d nr_r; C ... sg13_hv_svaricap G1 W G2 B w l Nx
//  4. layout parameters: the PCell types (nr_r and Nx integers, blockqrc and subE booleans)
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI, fmtSI, spiceNum } = require('../src/shared/ui.js');
Object.assign(global, { parseSI, fmtSI, spiceNum });
global.Geom = require('../src/shared/geom.js').Geom;
global.Symbols = require('../src/shared/symbols.js').Symbols;
global.Tech = require('../src/shared/tech.js').Tech;
global.Vacask = require('../src/shared/vacask.js').Vacask;
const { Netlist } = require('../src/shared/netlist.js');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, typeof detail === 'string' ? detail : JSON.stringify(detail)); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const LIB = 'sg13g2_pr';

// ---------------------------------------------------------------- 1. symbols
for (const [cell, pins] of [['inductor2', ['LA', 'LB', 'B']], ['inductor3', ['LA', 'LB', 'LC', 'B']], ['sg13_hv_svaricap', ['G1', 'W', 'G2', 'B']]]) {
  const d = Tech.device(LIB, cell);
  ok(!!d, `${cell}: in sg13g2_pr`);
  ok(Tech.deviceCells(LIB).includes(cell), `${cell}: listed in the library`);
  const sym = Tech.deviceSymbol(d);
  eq(sym.pins.map((p) => p.name).sort(), [...pins].sort(), `${cell}: symbol pins`);
  eq([...d.pins].sort(), [...pins].sort(), `${cell}: device pins = symbol pins`);
  ok(sym.pins.every((p) => p.x % 10 === 0 && p.y % 10 === 0), `${cell}: pins on the 10-unit grid`, sym.pins);
  ok(new Set(sym.pins.map((p) => p.x + ',' + p.y)).size === sym.pins.length, `${cell}: no two pins at one point`);
}

// ---------------------------------------------------------------- a workspace with one test schematic
function ws1(sch) {
  return {
    symbol: (l, c) => Tech.deviceSymbol(Tech.device(l, c)),
    hasView: (l, c, v) => l === 'rf' && v === 'schematic',
    viewType: (l, c, v) => (l === 'rf' && v === 'schematic' ? 'schematic' : null),
    read: (l, c, v) => (l === 'rf' && v === 'schematic' ? sch : null),
    techOf: (l) => (l === 'rf' ? 'ihp-sg13g2' : null),
    isStdcell: () => false,
    lib: (l) => ({ name: l }),
  };
}
// instance of cell at the origin with a label on each pin (net name per pin)
function oneDevice(cell, name, params, nets) {
  const sym = Tech.deviceSymbol(Tech.device(LIB, cell));
  return {
    instances: [{ id: 'i1', name, lib: LIB, cell, view: 'symbol', x: 0, y: 0, orient: 'R0', params }],
    wires: [], notes: [],
    labels: sym.pins.filter((p) => nets[p.name] != null).map((p, k) => ({ id: 'l' + k, text: nets[p.name], x: p.x, y: p.y })),
    pins: [],
  };
}
const top = { lib: 'rf', cell: 'tb', view: 'schematic' };
const build = (sch, mode, sim) => Netlist.build(ws1(sch), top, { mode, top: 'tb', sim, vars: { lv: '3n' } });

// ---------------------------------------------------------------- 2. simulation lines
{
  const sch = oneDevice('sg13_hv_svaricap', 'C1', { w: '9.74u', l: '0.8u', Nx: '4' }, { G1: 'p', W: 'vt', G2: 'n', B: 'gnd!' });
  let nl = build(sch, 'sim', 'ngspice');
  eq(nl.errors, [], 'varactor ngspice: no errors');
  eq(nl.topText, 'XC1 p vt n 0 sg13_hv_svaricap w=9.74u l=0.8u Nx=4', 'varactor ngspice: PDK subcircuit G1 W G2 bn');
  nl = build(sch, 'sim', 'xyce');
  eq(nl.topText, 'XC1 p vt n 0 sg13_hv_svaricap w=9.74u l=0.8u Nx=4', 'varactor Xyce: same line');
  nl = build(sch, 'sim', 'vacask');
  eq(nl.errors, [], 'varactor VACASK: no errors');
  eq(nl.topText, 'XC1 (p vt n 0) sg13_hv_svaricap w=0.00000974 l=8e-7 nx=4', 'varactor VACASK: PDK subcircuit, lower-case nx');
  ok(nl.vacaskPdks.includes('ihp-sg13g2'), 'varactor VACASK: the PDK models are included');
}
{
  const nets = { LA: 'la', LB: 'lb', LC: 'ct', B: 'sub' };
  let nl = build(oneDevice('inductor3', 'L1', { w: '12u', s: '2.1u', d: '230u', nr_r: '2', l: '2n', r: '2' }, nets), 'sim', 'ngspice');
  eq(nl.errors, [], 'inductor3 estimate: no errors');
  eq(nl.topText.split('\n'), ['RL1_a la L1_na 1', 'L1_a L1_na ct 1e-9', 'RL1_b ct L1_nb 1', 'L1_b L1_nb lb 1e-9'], 'inductor3 estimate: LA-(r/2,l/2)-LC-(r/2,l/2)-LB');
  ok(!/\bsub\b/.test(nl.topText), 'inductor3 estimate: no element on the substrate pin');
  nl = build(oneDevice('inductor3', 'L1', { l: 'lv', r: '' }, nets), 'sim', 'xyce');
  eq(nl.topText.split('\n'), ['L1_a la ct {(lv)/2}', 'L1_b ct lb {(lv)/2}'], 'inductor3 estimate without r, design variable: ideal halves');
  nl = build(oneDevice('inductor3', 'L1', { l: '2n', r: '2' }, nets), 'sim', 'vacask');
  eq(nl.errors, [], 'inductor3 estimate VACASK: no errors');
  eq(nl.topText.split('\n'), ['RL1_a (la L1_na) resistor r=1', 'L1_a (L1_na ct) inductor l=1e-9', 'RL1_b (ct L1_nb) resistor r=1', 'L1_b (L1_nb lb) inductor l=1e-9'], 'inductor3 estimate VACASK');
  nl = build(oneDevice('inductor2', 'L7', { l: '1.5n', r: '0.8' }, { LA: 'a', LB: 'b', B: 'gnd!' }), 'sim', 'ngspice');
  eq(nl.topText.split('\n'), ['RL7_a a L7_na 0.8', 'L7_a L7_na b 1.5e-9'], 'inductor2 estimate: r in series with l');
  for (const cell of ['inductor2', 'inductor3']) for (const sim of ['ngspice', 'xyce', 'vacask']) {
    nl = build(oneDevice(cell, 'Lx', {}, nets), 'sim', sim);
    ok(nl.errors.length === 1 && /^Lx: /.test(nl.errors[0]) && new RegExp(`${cell} has no simulation model in the IHP PDK`).test(nl.errors[0]) && /em_model/.test(nl.errors[0]),
      `${cell} ${sim}: empty l is an error naming the instance and em_model`, nl.errors);
  }
}

// ---------------------------------------------------------------- 3. LVS lines
{
  const nets = { LA: 'la', LB: 'lb', LC: 'ct', B: 'sub' };
  let nl = build(oneDevice('inductor3', 'L1', { w: '12u', s: '2.1u', d: '230u', nr_r: '2' }, nets), 'lvs');
  eq(nl.errors, [], 'inductor3 LVS: no errors (l not needed)');
  eq(nl.topText, 'L1 la ct lb sub inductor3 w=12u s=2.1u d=230u nr_r=2', 'inductor3 LVS line');
  nl = build(oneDevice('inductor2', 'L2', { w: '12u', s: '2.1u', d: '230u', nr_r: '1' }, nets), 'lvs');
  eq(nl.topText, 'L2 la lb sub inductor w=12u s=2.1u d=230u nr_r=1', 'inductor2 LVS line: class "inductor"');
  nl = build(oneDevice('sg13_hv_svaricap', 'C1', { Nx: '2' }, { G1: 'g1', W: 'w', G2: 'g2', B: 'sub' }), 'lvs');
  eq(nl.topText, 'C1 g1 w g2 sub sg13_hv_svaricap w=3.74u l=0.3u Nx=2', 'varactor LVS line');
}

// ---------------------------------------------------------------- 4. layout parameters
{
  const lp = (cell, p) => { const d = Tech.device(LIB, cell); return d.layout.params({ ...Tech.defaultParams(d), ...p }); };
  eq(lp('inductor3', { w: '12u', d: '230', nr_r: '2' }), { w: '12u', s: '2.1u', d: '230u', nr_r: 2, blockqrc: true, subE: false }, 'inductor3 PCell parameters');
  eq(lp('inductor2', { subE: '1', blockqrc: '0' }), { w: '2u', s: '2.1u', d: '15.48u', nr_r: 1, blockqrc: false, subE: true }, 'inductor2 PCell parameters, switches');
  eq(lp('sg13_hv_svaricap', { Nx: '3' }), { w: '3.74u', l: '0.3u', Nx: 3 }, 'SVaricap PCell parameters');
  eq(Tech.device(LIB, 'inductor3').layout.pcell + ' ' + Tech.device(LIB, 'inductor2').layout.pcell + ' ' + Tech.device(LIB, 'sg13_hv_svaricap').layout.pcell, 'inductor3 inductor2 SVaricap', 'PCell names');
}

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
