// node tests/ihp_lvs_test.js — IHP device rules that the layout and LVS depend on (src/shared/tech.js, layoutdb.js). No
// tools needed; exit code 1 on any failure.
//  1. poly resistor LVS lines in the form sg13g2.lvs extracts a PCell-drawn device: ps = 0.18u when bent, l = the deck's
//     length (l, l + w for one bend, l - r + c + w for three or more legs with contacts pushed out); the values measured
//     with the PDK deck: rhigh 0.5u x 36u b=1 -> 36.5u, rppd 1u x 23u b=7 -> 24.895u
//  2. Check and Save rules: MOSFET w/ng and l on the 5 nm grid with the nearest drawable values; the varactor's
//     two drawable sizes and Nx 1..10; whole bends; design variables are not checked
//  3. layout parameters: Calculate = C (MIM) and R (poly resistors), so the PCell callback keeps w and l
//  4. the PCell cache key of IHP devices carries the generator version (layouts cached before the drawn-size check are
//     not reused), SKY130 keys unchanged
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI, fmtSI, spiceNum } = require('../src/shared/ui.js');
Object.assign(global, { parseSI, fmtSI, spiceNum });
global.Geom = require('../src/shared/geom.js').Geom;
global.Symbols = require('../src/shared/symbols.js').Symbols;
global.Tech = require('../src/shared/tech.js').Tech;
global.Vacask = require('../src/shared/vacask.js').Vacask;
const { Netlist } = require('../src/shared/netlist.js');
global.Host = { path: { join: (...a) => a.join('/') }, fs: { exists: () => false } };
const { LayoutDB } = require('../src/shared/layoutdb.js');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, typeof detail === 'string' ? detail : JSON.stringify(detail)); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const LIB = 'sg13g2_pr';

function ws1(sch) {
  return {
    symbol: (l, c) => Tech.deviceSymbol(Tech.device(l, c)),
    hasView: (l, c, v) => l === 'lv' && v === 'schematic',
    viewType: (l, c, v) => (l === 'lv' && v === 'schematic' ? 'schematic' : null),
    read: (l, c, v) => (l === 'lv' && v === 'schematic' ? sch : null),
    techOf: (l) => (l === 'lv' ? 'ihp-sg13g2' : null),
    isStdcell: () => false,
    lib: (l) => ({ name: l }),
  };
}
function oneDevice(cell, name, params, nets) {
  const sym = Tech.deviceSymbol(Tech.device(LIB, cell));
  return {
    instances: [{ id: 'i1', name, lib: LIB, cell, view: 'symbol', x: 0, y: 0, orient: 'R0', params }],
    wires: [], notes: [], pins: [],
    labels: sym.pins.filter((p) => nets[p.name] != null).map((p, k) => ({ id: 'l' + k, text: nets[p.name], x: p.x, y: p.y })),
  };
}
const lvsLine = (cell, params, vars = {}) => Netlist.build(ws1(oneDevice(cell, 'R1', params, { P: 'p', M: 'm', B: 'sub' })), { lib: 'lv', cell: 'tb', view: 'schematic' }, { mode: 'lvs', top: 'tb', vars });

// ---------------------------------------------------------------- 1. resistor LVS lines
{
  const L = Tech.ihpResLvsL;
  eq(L(0.5, 36, 0), 36, 'straight: l');
  eq(L(0.5, 36, 1), 36.5, 'rhigh 0.5u x 36u b=1: l + w (deck: 36.5u)');
  eq(L(1, 23, 7), 24.895, 'rppd 1u x 23u b=7: l - r + c + w (deck: 24.895u)');
  eq(L(0.5, 10, 2), 10.73, 'rhigh 0.5u x 10u b=2: contacts pushed out, r = 0.47u');
  eq(L(1, 5, 1), 6, 'rppd 1u x 5u b=1: l + w');
  eq(L(1, 5, 2, 0.5), 6, 'ps >= 0.4u: no push, l + w');
  let nl = lvsLine('rppd', { w: '1u', l: '23u', b: '7' });
  eq(nl.errors, [], 'rppd b=7: no errors');
  eq(nl.topText, 'R1 p m sub rppd w=1u l=24.895u ps=0.18u m=1 b=7', 'rppd b=7 LVS line');
  nl = lvsLine('rppd', { w: '2u', l: '7.5u', b: '0' });
  eq(nl.topText, 'R1 p m sub rppd w=2u l=7.5u ps=0 m=1 b=0', 'rppd b=0 LVS line: l as drawn, ps 0');
  nl = lvsLine('rhigh', { w: '0.5u', l: 'lr', b: '1' }, { lr: '36u' });
  eq(nl.topText, 'R1 p m sub rhigh w=0.5u l=36.5u ps=0.18u m=1 b=1', 'rhigh b=1 with l from a design variable');
  nl = lvsLine('rsil', { w: '0.5u', l: '3u' });
  eq(nl.topText, 'R1 p m sub rsil w=0.5u l=3u ps=0 m=1', 'rsil (no bends) LVS line');
  nl = lvsLine('rppd', { w: '1u', l: 'lx', b: '2' });
  ok(nl.errors.length === 1 && /^R1: rppd l=lx: LVS needs numbers/.test(nl.errors[0]), 'an unknown design variable is an error naming the instance and parameter', nl.errors);
}

// ---------------------------------------------------------------- 2. Check and Save rules
{
  const chk = (cell, p) => Tech.checkParams(Tech.device(LIB, cell), p);
  const m = chk('sg13_lv_nmos', { w: '9.2u', l: '0.13u', ng: '3' });
  ok(m.length === 1 && m[0].startsWith('w=9.2u with ng=3 needs fingers of 3.066667u, off the 5 nm grid: the PCell draws 3.065u (w=9.195u). Drawable: w=9.195u or w=9.21u, or ng=2 (4.6u fingers), ng=4 (2.3u fingers)'), 'nmos 9.2u ng=3: off grid, nearest values', m);
  eq(chk('sg13_lv_nmos', { w: '9.2u', l: '0.13u', ng: '4' }), [], 'nmos 9.2u ng=4: drawable');
  eq(chk('sg13_hv_pmos', { w: '1u', l: '0.4u', ng: '1' }), [], 'pmosHV 1u: drawable');
  ok(/^l=0\.1333u is off the 5 nm grid: the PCell draws 0\.13u$/.test(chk('sg13_lv_nmos', { w: '1u', l: '0.1333u', ng: '1' })[0] || ''), 'l off the grid');
  ok(/whole number of gates/.test(chk('sg13_lv_nmos', { w: '1u', l: '0.13u', ng: '2.5' })[0] || ''), 'ng not whole');
  eq(chk('sg13_lv_nmos', { w: 'wn', l: '0.13u', ng: '3' }), [], 'design variable w: not checked');
  eq(chk('sg13_hv_svaricap', { w: '3.74u', l: '0.3u', Nx: '1' }), [], 'varactor 3.74u/0.3u');
  eq(chk('sg13_hv_svaricap', { w: '9.74u', l: '0.8u', Nx: '10' }), [], 'varactor 9.74u/0.8u, Nx 10');
  eq(chk('sg13_hv_svaricap', { w: '9.74u', l: '0.3u', Nx: '1' }), ['w=9.74u l=0.3u: the PCell draws only w=3.74u with l=0.3u, or w=9.74u with l=0.8u'], 'varactor 9.74u/0.3u refused');
  eq(chk('sg13_hv_svaricap', { w: '5u', l: '0.3u', Nx: '1' }).length, 1, 'varactor w=5u refused');
  eq(chk('sg13_hv_svaricap', { w: '3.74u', l: '0.3u', Nx: '11' }), ['Nx=11: the PCell draws 1 to 10 columns'], 'varactor Nx 11 refused');
  eq(chk('rppd', { w: '1u', l: '5u', b: '-1' }), ['b=-1 is not a whole number of bends (0 or more)'], 'negative bends refused');
  eq(chk('rppd', { w: '1u', l: '5u', b: '7' }), [], 'rppd b=7 fine');
  eq(Tech.checkParams(Tech.device('analogLib', 'res'), { r: '1k' }), [], 'devices without rules: no messages');
}

// ---------------------------------------------------------------- 3. layout parameters
{
  const lp = (cell, p) => { const d = Tech.device(LIB, cell); return d.layout.params({ ...Tech.defaultParams(d), ...p }); };
  eq(lp('cap_cmim', { w: '8.65u', l: '4u' }), { w: '8.65u', l: '4u', Calculate: 'C' }, 'cmim: Calculate = C');
  eq(lp('rppd', { w: '1u', l: '23u', b: '7' }), { w: '1u', l: '23u', b: '7', Calculate: 'R' }, 'rppd: Calculate = R');
  eq(lp('rsil', { w: '0.5u', l: '3u' }), { w: '0.5u', l: '3u', Calculate: 'R' }, 'rsil: Calculate = R');
}

// ---------------------------------------------------------------- 4. PCell cache key
{
  const pc = LayoutDB.pcellOf({ dir: '/w' }, { name: 'C1', lib: LIB, cell: 'cap_cmim', params: { w: '8.65u', l: '4u' } });
  ok(/^cap_cmim_[0-9a-f]{8}$/.test(pc.cellName), 'IHP cache name', pc.cellName);
  // the key of the same device without the generator version (what an older ICDesigner wrote) differs
  const hash = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; } return x.toString(16).padStart(8, '0'); };
  ok(pc.cellName !== `cap_cmim_${hash(JSON.stringify(['ihp-sg13g2', 'cap_cmim', pc.gparams]))}`, 'IHP key carries the generator version');
  const sky = LayoutDB.pcellOf({ dir: '/w' }, { name: 'M1', lib: 'sky130_fd_pr', cell: 'nfet_01v8', params: {} });
  ok(sky && sky.cellName === `nfet_01v8_${hash(JSON.stringify(['sky130A', 'nfet_01v8', sky.gparams]))}`, 'SKY130 key unchanged', sky && sky.cellName);
}

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
