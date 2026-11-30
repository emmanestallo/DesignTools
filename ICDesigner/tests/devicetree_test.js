// node tests/devicetree_test.js — LayoutDB.deviceTree (src/shared/layoutdb.js), the hierarchy walk of Regenerate Device
// Layouts, on a hand-made workspace without the app; exit code 1 on any failure. Checked: visit order (depth first, in
// instance order, each view once), one entry per device layout shared by parameter key, placement counts through a
// diamond (a view reached from two parents), a cycle (recorded, not followed, no endless loop), a self-instance, a
// missing layout view, an imported GDS view, standard cells, a device without layout generator, a parameter that is not
// a number (a Magic generator's request, SKY130); the result does not depend on the order of the instance objects' keys, and an empty view gives empty lists.
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI, fmtSI, spiceNum } = require('../src/shared/ui.js');
Object.assign(global, { parseSI, fmtSI, spiceNum });
global.Geom = require('../src/shared/geom.js').Geom;
global.Symbols = require('../src/shared/symbols.js').Symbols;
global.Tech = require('../src/shared/tech.js').Tech;
global.Host = { path: { join: (...a) => a.join('/') }, fs: { exists: () => false } };
const { LayoutDB } = require('../src/shared/layoutdb.js');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, typeof detail === 'string' ? detail : JSON.stringify(detail)); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

const DEV = 'sg13g2_pr', L = 'lb';
const dev = (name, cell, params) => ({ name, lib: DEV, cell, view: 'layout', x: 0, y: 0, params });
const sub = (name, cell, lib = L) => ({ name, lib, cell, view: 'layout', x: 0, y: 0, params: {} });
const cmim = { w: '8.65u', l: '8.65u', m: '1' }, rppd = { w: '2u', l: '7.5u', b: '0', m: '1' };
const views = {
  top: { instances: [dev('C1', 'cap_cmim', cmim), sub('A', 'a'), sub('B', 'b'), sub('S1', 'sg13g2_inv_1', 'sg13g2_stdcell'), sub('A2', 'a'), sub('ME', 'top')] },
  a: { instances: [dev('R1', 'rppd', rppd), dev('R2', 'rppd', { m: '1', b: '0', l: '7.5u', w: '2u' }), sub('AA', 'aa')] },
  aa: { instances: [dev('C1', 'cap_cmim', cmim), sub('BACK', 'a'), dev('V1', 'res_ideal_none', {})] },
  b: { gds: 'layout.gds', gdsTop: 'b_pc', instances: [sub('AA', 'aa'), sub('Z', 'zz'), { ...dev('RX', 'nfet_01v8', { w: 'wx' }), lib: 'sky130_fd_pr' }] },
  empty: { instances: [] },
};
const ws = { dir: '/w', read: (l, c, v) => (l === L && v === 'layout' ? views[c] || null : null), isStdcell: (l) => l === 'sg13g2_stdcell' };
// a device without layout generator: an analogLib resistor placed in a layout
views.aa.instances[2] = { ...views.aa.instances[2], lib: 'analogLib', cell: 'res' };

const t = LayoutDB.deviceTree(ws, L, 'top', 'layout');
eq(t.cells, ['lb/top/layout', 'lb/a/layout', 'lb/aa/layout', 'lb/b/layout'], 'visit order: depth first, instance order, each view once');
eq(t.devices.map((e) => [e.pc.cellName.replace(/_[0-9a-f]{8}$/, ''), e.users.map((u) => `${u.cell.split('/')[1]}.${u.inst}`), e.placements]),
  [['cap_cmim', ['top.C1', 'aa.C1'], 1 + 3], ['rppd', ['a.R1', 'a.R2'], 2 * 2]],
  'device layouts: one per parameter key (R2 has the same parameters in another key order), users, placements');
eq(t.cycles, [{ cell: 'lb/aa/layout', inst: 'BACK', ref: 'lb/a/layout' }, { cell: 'lb/top/layout', inst: 'ME', ref: 'lb/top/layout' }],
  'cycles recorded in visit order (aa -> a, then the self-instance), not followed');
eq(t.missing, [{ cell: 'lb/b/layout', inst: 'Z', ref: 'lb/zz/layout' }], 'missing layout view');
eq(t.imported, [{ cell: 'lb/b/layout', gds: 'layout.gds', gdsTop: 'b_pc', placements: 1 }], 'imported GDS view');
eq(t.stdcells, 1, 'standard-cell placements');
eq(t.paramErrors.map((e) => [e.cell, e.inst]), [['lb/b/layout', 'RX']], 'parameter that is not a number');
ok(t.paramErrors[0] && /wx/.test(t.paramErrors[0].error), 'parameter error names the value', t.paramErrors);
eq(t.noLayout, [{ cell: 'lb/aa/layout', inst: 'V1', device: 'analogLib/res' }], 'device without layout generator');
// the editor's unsaved data of the top view is used instead of the file
const t2 = LayoutDB.deviceTree(ws, L, 'top', 'layout', { instances: [sub('B', 'b')] });
eq([t2.cells, t2.devices.length, t2.devices[0] && t2.devices[0].placements], [['lb/top/layout', 'lb/b/layout', 'lb/aa/layout', 'lb/a/layout'], 2, 1],
  'top data given: walks it (b -> aa -> a), cmim placed once through aa');
// deterministic: the same result twice
eq(JSON.stringify(LayoutDB.deviceTree(ws, L, 'top', 'layout')), JSON.stringify(t), 'same result on a second walk');
// empty and missing views
const e = LayoutDB.deviceTree(ws, L, 'empty', 'layout');
eq([e.cells, e.devices, e.imported, e.stdcells], [['lb/empty/layout'], [], [], 0], 'empty view');
const n = LayoutDB.deviceTree(ws, L, 'nope', 'layout');
eq(n.cells, [], 'missing top view: nothing visited');
// a deep chain (1000 levels) is walked without a stack overflow and counts one placement at the bottom
for (let k = 0; k < 1000; k++) views['d' + k] = { instances: k < 999 ? [sub('X', 'd' + (k + 1))] : [dev('C1', 'cap_cmim', cmim)] };
const d = LayoutDB.deviceTree(ws, L, 'd0', 'layout');
eq([d.cells.length, d.devices.length, d.devices[0].placements], [1000, 1, 1], 'deep chain');

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
