// node tests/emmodelview_test.js — checks src/shared/emmodelview.js (the EM inductor model as cell views) on the EM
// fixtures (tests/fixtures/em: the PDK's 2 nH inductor, a 2-port and a 1-port result), for both model kinds and 0, 1, 2
// skin sections. Exit code 1 on any failure.
//  1. values: 7 significant digits, engineering notation, read back the same by parseSI and VACASK's value writer
//  2. connectivity proof: the generated schematic is extracted with the netlister's own connectivity (Conn.extract)
//     and compared with EMModel.elementList as graphs: the same devices with the same values, a node bijection that
//     maps every element's two nodes onto the instance's two nets, terminals a, b (sub) on the pins of that name, no
//     extra nets, no diagnostics; then an independent oracle: a nodal analysis of the extracted netlist alone against
//     EMModel.evaluate (S within 1e-5: the 7-digit values)
//  3. geometry: instance bodies, name/value labels, pin glyphs and their names, the note do not overlap; no wire
//     crosses a device body or a label; every wire point on the 10-unit grid, wires horizontal or vertical
//  4. symbol: pins a, b (sub) on the grid; the pin-mismatch check
//  5. netlisting through Netlist.build (ngspice, Xyce, VACASK) of a testbench with one instance of the cell: the default
//     view list picks em_model, a schematic view wins over it, a config binding brings it back, LVS leaves it out
//  6. determinism: the same result gives byte-identical views
//  7. centre-tapped 3-port model ('ct3', synthetic data of a known circuit, K = 0, 1, 2): the same connectivity proof
//     (the coupling: an analogLib mutual instance naming the two coupled inductors), the nodal oracle with the coupled
//     inductors, the geometry, the symbol (terminals la, lb, ct, sub), netlisting in the three simulators (K line,
//     VACASK mutual), the Model block rows, and the plot expressions (Ldiff, Qdiff, Lcm of the Y parameters evaluated by
//     the waveform calculator against EMModel.figures3)
const fs = require('fs');
const path = require('path');
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI, fmtSI, spiceNum } = require('../src/shared/ui.js');
Object.assign(global, { parseSI, fmtSI, spiceNum });
global.Geom = require('../src/shared/geom.js').Geom;
global.Symbols = require('../src/shared/symbols.js').Symbols;
global.Tech = require('../src/shared/tech.js').Tech;
global.Vacask = require('../src/shared/vacask.js').Vacask;
const { Conn, Netlist } = require('../src/shared/netlist.js');
const { Touchstone: T } = require('../src/shared/touchstone.js');
const { EM } = require('../src/shared/em.js');
const { EMModel } = require('../src/shared/emmodel.js');
const { EMModelView: V } = require('../src/shared/emmodelview.js');
EM.use({ parseSI, Touchstone: T });
EMModel.use({ Touchstone: T });
V.use({ EMModel, Symbols: global.Symbols, fmtSI });

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, typeof detail === 'string' ? detail : JSON.stringify(detail)); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const show = (name, v) => console.log(name.padEnd(44), typeof v === 'string' ? v : JSON.stringify(v));

// ---------------------------------------------------------------- 1. values
eq([V.value(1.5771106471990992e-9), V.value(6.079451777412074e-11), V.value(3003.533101588672), V.value(1.602592680708351), V.value(2.3063723435423714e-14), V.value(1.5e-9), V.value(999.99996), V.value(12345678)],
  ['1.577111e-9', '60.79452e-12', '3.003533e3', '1.602593', '23.06372e-15', '1.5e-9', '1e3', '12.34568e6'], 'values: 7 digits, engineering exponent, no suffix');
{
  let worst = 0, vk = 0;
  for (let k = 0; k < 2000; k++) {
    const v = Math.exp(-46 + 64 * ((k * 0.6180339887) % 1));
    const s = V.value(v);
    worst = Math.max(worst, Math.abs(parseSI(s) - v) / v);
    if (Math.abs(parseFloat(Vacask.val(s)) - parseSI(s)) > 1e-15 * parseSI(s)) vk++;
    if (!/^\d{1,3}(\.\d+)?(e-?\d+)?$/.test(s)) { ok(false, 'value format', s); break; }
  }
  ok(worst <= 5e-7, 'parseSI(value(v)) within 5e-7 (7 digits) over 1e-20 .. 1e8', worst);
  ok(vk === 0, 'VACASK value writer reads the same number', vk);
  show('worst relative rounding of 2000 values', worst.toExponential(2));
}
for (const bad of [0, -1, NaN, Infinity]) { let threw = false; try { V.value(bad); } catch { threw = true; } ok(threw, `value(${bad}) refused`); }

// ---------------------------------------------------------------- fixtures and models
const FIX = path.join(__dirname, 'fixtures', 'em');
const net2 = T.parse(fs.readFileSync(path.join(FIX, 'L_2n0_2port_nm.s2p'), 'utf8'), { name: 'L_2n0_2port_nm.s2p' });
const net1 = T.parse(fs.readFileSync(path.join(FIX, 'L_2n0_diffport_nm.s1p'), 'utf8'), { name: 'L_2n0_diffport_nm.s1p' });
const cases = [];
for (const [net, src] of [[net2, 'L_2n0_2port_nm.s2p'], [net1, 'L_2n0_diffport_nm.s1p']]) {
  for (const K of [0, 1, 2]) {
    const r = EMModel.fit(net, { sections: K, source: src });
    ok(r.ok, `fit ${src} K=${K}`, r.error);
    if (r.ok) cases.push({ name: `${net.nports === 2 ? 'ind3' : 'ind2'} K=${K}`, model: r.model, src });
  }
}

// a workspace stand-in for Conn.extract and Netlist.build: analogLib symbols from Tech, the cell's views from a map
function fakeWs(views, lib = 'emlib') {
  const viewsOf = (l, c) => Object.entries(views[`${l}/${c}`] || {}).map(([name, d]) => ({ name, type: d.type }));
  return {
    symbol(l, c, v = 'symbol') {
      if (l === 'analogLib') return Tech.deviceSymbol(Tech.device(l, c));
      const d = (views[`${l}/${c}`] || {})[v];
      return d && d.type === 'symbol' ? d : null;
    },
    hasView: (l, c, v) => viewsOf(l, c).some((x) => x.name === v),
    viewType: (l, c, v) => (viewsOf(l, c).find((x) => x.name === v) || {}).type || null,
    read: (l, c, v) => (views[`${l}/${c}`] || {})[v] || null,
    techOf: (l) => (l === lib ? 'ihp-sg13g2' : null),
    isStdcell: () => false,
    lib: (l) => ({ name: l, ref: l === 'analogLib' }),
  };
}

// ---------------------------------------------------------------- complex helpers and nodal oracle (independent of the module)
const C = (re, im = 0) => ({ re, im });
const add = (a, b) => C(a.re + b.re, a.im + b.im), sub = (a, b) => C(a.re - b.re, a.im - b.im);
const mul = (a, b) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a, b) => { const d = b.re * b.re + b.im * b.im; return C((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d); };
function nodalY(list, three, s) {
  const ref = three ? 'sub' : 'b', ports = three ? ['a', 'b'] : ['a'];
  const names = [...ports];
  for (const e of list) for (const n of [e.a, e.b]) if (n !== ref && !names.includes(n)) names.push(n);
  const N = names.length, Y = Array.from({ length: N }, () => Array.from({ length: N }, () => C(0)));
  const ix = (n) => (n === ref ? -1 : names.indexOf(n));
  for (const e of list) {
    const y = e.kind === 'res' ? C(1 / e.value) : e.kind === 'cap' ? mul(s, C(e.value)) : div(C(1), mul(s, C(e.value)));
    const i = ix(e.a), j = ix(e.b);
    if (i >= 0) Y[i][i] = add(Y[i][i], y);
    if (j >= 0) Y[j][j] = add(Y[j][j], y);
    if (i >= 0 && j >= 0) { Y[i][j] = sub(Y[i][j], y); Y[j][i] = sub(Y[j][i], y); }
  }
  for (let m = N - 1; m >= ports.length; m--) for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Y[i][j] = sub(Y[i][j], div(mul(Y[i][m], Y[m][j]), Y[m][m]));
  return ports.map((_, i) => ports.map((__, j) => Y[i][j]));
}
function sOfY(Y, z0) {
  if (Y.length === 1) { const a = mul(C(z0), Y[0][0]); return [[div(sub(C(1), a), add(C(1), a))]]; }
  const A = Y.map((r) => r.map((y) => mul(C(z0), y)));
  const p11 = add(C(1), A[0][0]), p22 = add(C(1), A[1][1]);
  const det = sub(mul(p11, p22), mul(A[0][1], A[1][0]));
  const inv = [[div(p22, det), div(C(-A[0][1].re, -A[0][1].im), det)], [div(C(-A[1][0].re, -A[1][0].im), det), div(p11, det)]];
  const M = [[sub(C(1), A[0][0]), C(-A[0][1].re, -A[0][1].im)], [C(-A[1][0].re, -A[1][0].im), sub(C(1), A[1][1])]];
  return [0, 1].map((i) => [0, 1].map((j) => add(mul(M[i][0], inv[0][j]), mul(M[i][1], inv[1][j]))));
}

// ---------------------------------------------------------------- geometry helpers
const overlap = (p, q, gap = 0) => p[0] < q[2] + gap && q[0] < p[2] + gap && p[1] < q[3] + gap && q[1] < p[3] + gap;
const anchorFor = (o, a) => (a === 'middle' ? a : Geom.apply(o, 1, 0)[0] < -0.5 ? (a === 'start' ? 'end' : 'start') : a);
// a text box: width 0.62·size per character (upper bound of the proportional and mono fonts at these sizes)
function textBox(x, y, s, size, anchor, baseline = 'middle') {
  const w = 0.62 * size * s.length, hgt = size;
  const x1 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
  const y1 = baseline === 'middle' ? y - hgt / 2 : y;          // 'bottom': the text is above y
  return [x1, y1, x1 + w, y1 + hgt];
}
// segment (axis-parallel) against the open interior of a box
const segHitsBox = ([x1, y1], [x2, y2], b) => {
  const lo = [Math.min(x1, x2), Math.min(y1, y2)], hi = [Math.max(x1, x2), Math.max(y1, y2)];
  return lo[0] < b[2] && hi[0] > b[0] && lo[1] < b[3] && hi[1] > b[1];
};
const PORT_INOUT = [[0, 0], [5, 5], [15, 5], [20, 0], [15, -5], [5, -5]];

function geometry(sch, label) {
  const items = [];        // { kind, owner, box }
  for (const i of sch.instances) {
    const d = Tech.device(i.lib, i.cell), sym = Tech.deviceSymbol(d), Tr = { o: i.orient, x: i.x, y: i.y };
    items.push({ kind: 'body', owner: i.name, box: Geom.bboxTx(Tr, sym.bbox) });
    const p = { ...Tech.defaultParams(d), ...i.params };
    for (const lab of sym.labels) {
      const lines = lab.kind === 'name' ? [i.name] : lab.kind === 'params' ? d.show.filter((k) => p[k] != null && String(p[k]) !== '').map((k) => `${k}=${p[k]}`) : [];
      const [x, y] = Geom.tx(Tr, lab.x, lab.y), size = lab.kind === 'params' ? 6.5 : 7;
      lines.forEach((s, k) => items.push({ kind: 'label', owner: i.name, box: textBox(x, y - k * (size + 2), s, size, anchorFor(Tr.o, lab.anchor || 'start')) }));
    }
  }
  for (const p of sch.pins) {
    const Tr = { o: p.orient, x: p.x, y: p.y }, b = Geom.bboxEmpty();
    for (const [x, y] of PORT_INOUT) { const q = Geom.tx(Tr, x, y); Geom.bboxAdd(b, q[0], q[1]); }
    items.push({ kind: 'port', owner: 'pin ' + p.name, box: b });
    const [tx, ty] = Geom.tx(Tr, 24, 0);
    items.push({ kind: 'label', owner: 'pin ' + p.name, box: textBox(tx, ty, p.name, 7.5, anchorFor(Tr.o, 'start')) });
  }
  for (const n of sch.notes) n.text.split('\n').forEach((line, k) => items.push({ kind: 'note', owner: 'note', box: textBox(n.x, n.y - k * n.size * 1.25, line, n.size, 'start') }));
  const bad = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i], b = items[j];
    if (a.owner === b.owner) continue;
    if (overlap(a.box, b.box, a.kind === 'label' || b.kind === 'label' ? 1 : 0)) bad.push(`${a.kind} ${a.owner} / ${b.kind} ${b.owner}`);
  }
  ok(!bad.length, `${label}: no overlapping bodies, labels, pins or note lines`, bad.slice(0, 6));
  // wires: on the grid, orthogonal, not through a device body (other than ending on its pins), not through text
  const off = [], diag = [], hits = [];
  for (const w of sch.wires) {
    for (const [x, y] of w.pts) if (x % 10 || y % 10) off.push([x, y]);
    for (let k = 1; k < w.pts.length; k++) {
      const a = w.pts[k - 1], b = w.pts[k];
      if (a[0] !== b[0] && a[1] !== b[1]) diag.push(w.id);
      for (const it of items) if ((it.kind === 'body' || it.kind === 'label' || it.kind === 'note') && segHitsBox(a, b, it.kind === 'body' ? [it.box[0] + 0.5, it.box[1] + 0.5, it.box[2] - 0.5, it.box[3] - 0.5] : it.box)) hits.push(`${w.id} / ${it.kind} ${it.owner}`);
    }
  }
  ok(!off.length, `${label}: every wire point on the 10-unit grid`, off.slice(0, 4));
  ok(!diag.length, `${label}: wires horizontal or vertical`, diag);
  ok(!hits.length, `${label}: no wire crosses a device body or a text`, hits.slice(0, 6));
  for (const i of sch.instances) ok(i.x % 10 === 0 && i.y % 10 === 0, `${label}: ${i.name} on the grid`);
}

// ---------------------------------------------------------------- 2-4. per case
for (const c of cases) {
  const { model } = c, three = model.kind === 'ind3';
  const list = EMModel.elementList(model);
  const sch = V.schematic(model, { cell: 'L2n0', source: c.src });
  const ws = fakeWs({});
  const conn = Conn.extract(ws, sch);
  eq(conn.diagnostics.map((d) => d.msg), [], `${c.name}: Conn.extract has no diagnostics (no dangling wire, floating pin, short)`);
  eq(sch.pins.map((p) => p.name), V.terminals(model), `${c.name}: pins ${V.terminals(model).join(', ')}`);
  eq(sch.instances.map((i) => i.name).sort(), list.map((e) => e.name).sort(), `${c.name}: one instance per element, named like it`);
  // devices: kind and value
  const byName = new Map(sch.instances.map((i) => [i.name, i]));
  let worst = 0;
  for (const e of list) {
    const i = byName.get(e.name);
    if (!i) continue;
    ok(i.lib === 'analogLib' && i.cell === e.kind, `${c.name}: ${e.name} is analogLib ${e.kind}`, [i.lib, i.cell]);
    const v = parseSI(i.params[V.PARAM[e.kind]]);
    worst = Math.max(worst, Math.abs(v - e.value) / e.value);
  }
  ok(worst <= 5e-7, `${c.name}: instance values = element values (7 digits)`, worst);
  // node bijection: terminals fixed by the pin names, internal nodes found by propagation; then every element checked
  const map = new Map(V.terminals(model).map((t) => [t, conn.portNet[t]]));
  ok(V.terminals(model).every((t) => map.get(t) === t), `${c.name}: the pins name their nets (a, b${three ? ', sub' : ''})`, [...map]);
  const pinNets = (e) => { const n = conn.instNets.get(byName.get(e.name).id); return [n.P, n.M]; };
  for (let changed = true; changed;) {
    changed = false;
    for (const e of list) {
      const [p, m] = pinNets(e);
      for (const [x, y] of [[e.a, e.b], [e.b, e.a]]) {
        if (map.has(x) && !map.has(y)) {
          const other = map.get(x) === p ? m : map.get(x) === m ? p : null;
          if (other != null) { map.set(y, other); changed = true; }
        }
      }
    }
  }
  const nodes = [...new Set(list.flatMap((e) => [e.a, e.b]))];
  ok(nodes.every((n) => map.has(n)), `${c.name}: every model node maps to a net`, nodes.filter((n) => !map.has(n)));
  ok(new Set(map.values()).size === map.size, `${c.name}: the node map is one-to-one (no two nodes shorted)`, [...map]);
  const mism = list.filter((e) => { const [p, m] = pinNets(e); const s = [map.get(e.a), map.get(e.b)].sort().join(); return s !== [p, m].sort().join(); });
  ok(!mism.length, `${c.name}: each element's nodes are its instance's nets`, mism.map((e) => e.name));
  const used = [...conn.nets.values()].filter((n) => n.conns.length);
  ok(used.length === nodes.length, `${c.name}: as many nets as model nodes (${nodes.length})`, used.map((n) => n.name));
  // oracle: nodal analysis of the extracted schematic against EMModel.evaluate
  const ext = sch.instances.map((i) => { const n = conn.instNets.get(i.id); return { kind: i.cell, value: parseSI(i.params[V.PARAM[i.cell]]), a: n.P, b: n.M }; });
  const fs5 = [0.5e9, 2e9, 5e9, 9e9, 12e9, 20e9];
  const ev = EMModel.evaluate(model, fs5);
  let dS = 0;
  fs5.forEach((f, k) => {
    const S = sOfY(nodalY(ext, three, C(0, 2 * Math.PI * f)), model.z0);
    for (let i = 0; i < S.length; i++) for (let j = 0; j < S.length; j++) dS = Math.max(dS, Math.hypot(S[i][j].re - ev.s[i][j].re[k], S[i][j].im - ev.s[i][j].im[k]));
  });
  ok(dS < 1e-5, `${c.name}: nodal analysis of the extracted schematic = EMModel.evaluate (|ΔS| < 1e-5)`, dS);
  show(`${c.name}: |ΔS| extracted vs evaluate`, dS.toExponential(2));
  geometry(sch, c.name);
  // symbol
  const sym = V.symbol(model);
  eq(sym.pins.map((p) => [p.name, p.x % 10, p.y % 10]), V.terminals(model).map((t) => [t, 0, 0]), `${c.name}: symbol pins ${V.terminals(model).join(', ')} on the grid`);
  ok(V.symbolMismatch(sym, model) === null, `${c.name}: its own symbol matches`);
  ok(/the symbol is kept/.test(V.symbolMismatch({ pins: [{ name: 'in' }, { name: 'out' }] }, model) || ''), `${c.name}: other pin names are reported`);
  ok(V.symbolMismatch(V.symbol({ kind: three ? 'ind2' : 'ind3' }), model) !== null, `${c.name}: the other kind's symbol does not match`);
  // determinism
  const r2 = EMModel.fit(c.src.endsWith('.s2p') ? net2 : net1, { sections: model.report.sections, source: c.src });
  ok(JSON.stringify(V.schematic(r2.model, { cell: 'L2n0', source: c.src })) === JSON.stringify(sch) && JSON.stringify(V.symbol(r2.model)) === JSON.stringify(sym), `${c.name}: a second fit gives byte-identical views`);
  c.sch = sch; c.sym = sym;
}
show('sizes (instances, wires) per case', cases.map((c) => `${c.name}: ${c.sch.instances.length}/${c.sch.wires.length}`).join(', '));

// ---------------------------------------------------------------- 5. netlisting and view selection
{
  const c = cases.find((x) => x.name === 'ind3 K=1');
  const tb = {
    type: 'schematic',
    instances: [{ id: 'iL', name: 'L1', lib: 'emlib', cell: 'L2n0', view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} },
      { id: 'iV', name: 'V0', lib: 'analogLib', cell: 'vdc', view: 'symbol', x: -100, y: -30, orient: 'R0', params: { dc: '0', acm: '1', acp: '0' } }],
    wires: [], pins: [], notes: [],
    labels: [{ id: 'la', text: 'a', x: -40, y: 0 }, { id: 'la2', text: 'a', x: -100, y: 0 }, { id: 'lb', text: '0', x: 40, y: 0 }, { id: 'ls', text: '0', x: 0, y: -30 }, { id: 'lv', text: '0', x: -100, y: -60 }],
  };
  const views = { 'emlib/L2n0': { em_model: { type: 'schematic', ...c.sch }, symbol: { type: 'symbol', ...c.sym } }, 'emlib/tb': { schematic: tb } };
  const ws = fakeWs(views);
  const top = { lib: 'emlib', cell: 'tb', view: 'schematic' };
  for (const sim of ['ngspice', 'xyce', 'vacask']) {
    const nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', sim });
    eq(nl.errors, [], `netlist (${sim}): no errors`);
    const text = nl.subckts.join('\n');
    ok(new RegExp(`emlib L2n0 em_model`).test(text), `netlist (${sim}): the default view list picks em_model`, text.slice(0, 80));
    const lines = EMModel.elementList(c.model).map((e) => {
      const v = V.value(e.value);
      return sim === 'vacask' ? `${e.name} (` : `${e.name} `;
    });
    ok(lines.every((l) => text.includes(l)), `netlist (${sim}): every element in the subcircuit`);
    const vals = EMModel.elementList(c.model).every((e) => (sim === 'vacask' ? text.includes(`=${String(parseSI(V.value(e.value)))}`) : text.includes(` ${V.value(e.value)}`)));
    ok(vals, `netlist (${sim}): values as written in the view`);
    ok(sim === 'vacask' ? /subckt L2n0 \(a b sub\)/.test(text) : /\.subckt L2n0 a b sub/.test(text), `netlist (${sim}): subcircuit L2n0 with ports a b sub`, text.split('\n').slice(0, 3));
    ok(sim === 'vacask' ? /XL1 \(a 0 0\) L2n0/.test(nl.topText) : /XL1 a 0 0 L2n0/.test(nl.topText), `netlist (${sim}): the instance connects a, b = 0, sub = 0`, nl.topText);
    if (sim === 'ngspice') show('ngspice subcircuit', text.split('\n').slice(0, 4).join(' | '));
  }
  // a schematic view wins over em_model; a config binding brings em_model back; LVS ignores em_model
  views['emlib/L2n0'].schematic = { type: 'schematic', instances: [{ id: 'i1', name: 'L0', lib: 'analogLib', cell: 'ind', view: 'symbol', x: 0, y: 0, orient: 'R90', params: { l: '2n', ic: '' } }],
    wires: [], labels: [], notes: [], pins: [{ id: 'pa', name: 'a', dir: 'inout', x: -30, y: 0 }, { id: 'pb', name: 'b', dir: 'inout', x: 30, y: 0 }, { id: 'ps', name: 'sub', dir: 'inout', x: 0, y: -60 }] };
  let nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb' });
  ok(/emlib L2n0 schematic/.test(nl.subckts.join('\n')) && !/Rdc/.test(nl.subckts.join('\n')), 'a schematic view is used before em_model', nl.subckts.join('\n').slice(0, 120));
  nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', viewList: Netlist.DEFAULT_VIEW_LIST, cellBindings: { 'emlib/L2n0': 'em_model' } });
  ok(/emlib L2n0 em_model/.test(nl.subckts.join('\n')) && /Rdc/.test(nl.subckts.join('\n')), 'a config binding to em_model uses the model');
  delete views['emlib/L2n0'].schematic;
  nl = Netlist.build(ws, top, { mode: 'lvs', top: 'subckt' });
  ok(nl.errors.some((e) => /no view to netlist/.test(e)) && !/Rdc/.test(nl.subckts.join('\n')), 'LVS: em_model is not on the LVS view list (the cell has no view to compare)', nl.errors);
  eq(Netlist.DEFAULT_VIEW_LIST, ['schematic', 'em_model', 'veriloga', 'verilog', 'symbol'], 'default view list');
}

// ---------------------------------------------------------------- the Model block rows, model.json, plot message
{
  const c = cases.find((x) => x.name === 'ind3 K=1');
  const rows = Object.fromEntries(V.elementRows(c.model));
  eq([rows.Rdc, rows.L0, rows.Rs1, rows.Ls1, rows.Cp, rows.Rsub1, rows.Csub1], ['1.603 Ω', '1.577 nH', '1.916 Ω', '60.79 pH', '23.06 fF', '3.004 kΩ', '20.17 fF'], 'element rows in engineering units, 4 digits');
  const rep = Object.fromEntries(V.reportRows(c.model));
  ok(/^1\.1 % at 13\.57 GHz$/.test(rep['L error']) && /^4\.5 % at 6\.825 GHz$/.test(rep['Q error']), 'report rows: L and Q error', rep);
  ok(/^22\.88 GHz \(EM 22\.74 GHz\)$/.test(rep['Self-resonance']), 'report rows: self-resonance model (EM)', rep['Self-resonance']);
  show('report rows (2-port, K=1)', rep);
  const mf = V.modelFile(c.model, { cell: 'L2n0', view: 'em_model', source: 'L2n0.s2p', result: { stamp: 'abc', digest: 'd1', snp: 'L2n0.s2p' }, options: { fmax: null, sections: 1 }, files: { snp: 'L2n0_model.s2p', cir: 'L2n0_model.cir' } });
  ok(!V.fittedToOther(mf, { stamp: 'abc', digest: 'd1' }) && V.fittedToOther(mf, { stamp: 'abd', digest: 'd1' }) && V.fittedToOther(mf, { stamp: 'abc', digest: 'd2' }), 'fittedToOther: stamp or digest differs');
  const pl = V.plotLoad({ emFile: '/w/em/L2n0.s2p', modelFile: '/w/em/L2n0_model.s2p', nports: 2, title: 't' });
  eq([pl.datasets.map((d) => [d.label, d.dir]), pl.plot.map((p) => p.expr), pl.plot.every((p) => p.analysis === 'sp')], [[['EM', '/w/em'], ['model', '/w/em']], ['db20(s11)', 'db20(s21)', 'db20(s22)', 'ldiff', 'qdiff'], true], 'plot message: EM and model datasets, dB(S), ldiff, qdiff');
  eq(V.plotLoad({ emFile: '/a.s1p', modelFile: '/b.s1p', nports: 1 }).plot.map((p) => p.expr), ['db20(s11)', 'l', 'q'], 'plot message (1 port): dB(S11), l, q');
}

// ---------------------------------------------------------------- 7. centre-tapped 3-port model
{
  const { Expr } = require('../src/shared/expr.js');
  const truth = { kind: 'ct3', z0: 50, ports: { a: 1, b: 3, ct: 2 }, elements: { rdc: 1.6, l0: 1.9e-9, skin: [{ r: 1.5, l: 0.12e-9 }], cp: 25e-15, m: 0.3e-9,
    shunt: [{ cox: 60e-15, rsub: 2500, csub: 25e-15 }, { cox: 62e-15, rsub: 2400, csub: 24e-15 }, { cox: 30e-15, rsub: 4000, csub: 12e-15 }] } };
  const freqs = Array.from({ length: 501 }, (_, i) => i * 50e6), net3 = EMModel.evaluate(truth, freqs);
  const TN = { a: 'la', b: 'lb', ct: 'ct', sub: 'sub' };
  // nodal analysis (ports a, b, ct against sub) of an extracted element list with coupled inductors
  const nodal3 = (list, s) => {
    const ports = ['a', 'b', 'ct'], names = [...ports];
    for (const e of list) if (e.kind !== 'mutual') for (const n of [e.a, e.b]) if (n !== 'sub' && !names.includes(n)) names.push(n);
    const N = names.length, Y = Array.from({ length: N }, () => Array.from({ length: N }, () => C(0)));
    const ix = (n) => (n === 'sub' ? -1 : names.indexOf(n));
    const coupled = new Set(list.filter((e) => e.kind === 'mutual').flatMap((e) => [e.l1, e.l2]));
    for (const e of list) {
      if (e.kind === 'mutual' || coupled.has(e.name)) continue;
      const y = e.kind === 'res' ? C(1 / e.value) : e.kind === 'cap' ? mul(s, C(e.value)) : div(C(1), mul(s, C(e.value)));
      const i = ix(e.a), j = ix(e.b);
      if (i >= 0) Y[i][i] = add(Y[i][i], y);
      if (j >= 0) Y[j][j] = add(Y[j][j], y);
      if (i >= 0 && j >= 0) { Y[i][j] = sub(Y[i][j], y); Y[j][i] = sub(Y[j][i], y); }
    }
    for (const m of list.filter((e) => e.kind === 'mutual')) {
      const L1 = list.find((e) => e.name === m.l1), L2 = list.find((e) => e.name === m.l2), M = m.value * Math.sqrt(L1.value * L2.value), det = L1.value * L2.value - M * M;
      const g = [[L2.value / det, -M / det], [-M / det, L1.value / det]].map((r) => r.map((v) => div(C(v), s)));
      const br = [L1, L2].map((e) => [ix(e.a), ix(e.b)]);
      for (let p = 0; p < 2; p++) for (let q = 0; q < 2; q++) for (const [ni, si] of [[br[p][0], 1], [br[p][1], -1]]) for (const [nj, sj] of [[br[q][0], 1], [br[q][1], -1]]) if (ni >= 0 && nj >= 0) Y[ni][nj] = add(Y[ni][nj], mul(C(si * sj), g[p][q]));
    }
    for (let m = N - 1; m >= 3; m--) for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Y[i][j] = sub(Y[i][j], div(mul(Y[i][m], Y[m][j]), Y[m][m]));
    return ports.map((_, i) => ports.map((__, j) => Y[i][j]));
  };
  const c3 = [];
  for (const K of [0, 1, 2]) {
    const r = EMModel.fit(net3, { sections: K, names: ['p1', 'p2', 'p3'], terminals: TN, source: 'synthetic.s3p' });
    ok(r.ok, `ct3 K=${K}: fit`, r.error);
    if (!r.ok) continue;
    const model = r.model, name = `ct3 K=${K}`, list = EMModel.elementList(model);
    const sch = V.schematic(model, { cell: 'dco_ind', source: 'synthetic.s3p' });
    const conn = Conn.extract(fakeWs({}), sch);
    eq(conn.diagnostics.map((d) => d.msg), [], `${name}: Conn.extract has no diagnostics`);
    eq(sch.pins.map((p) => p.name), ['la', 'lb', 'ct', 'sub'], `${name}: pins la, lb, ct, sub (the model's terminal names)`);
    eq(sch.instances.map((i) => i.name).sort(), list.map((e) => e.name).sort(), `${name}: one instance per element, named like it`);
    const byName = new Map(sch.instances.map((i) => [i.name, i]));
    let worst = 0, cells = true;
    for (const e of list) {
      const i = byName.get(e.name);
      if (!i) continue;
      if (i.lib !== 'analogLib' || i.cell !== V.CELL[e.kind]) cells = false;
      worst = Math.max(worst, Math.abs(parseSI(i.params[V.PARAM[e.kind]]) - e.value) / e.value);
      if (e.kind === 'mut' && (i.params.ind1 !== e.l1 || i.params.ind2 !== e.l2)) cells = false;
    }
    ok(cells && worst <= 5e-7, `${name}: analogLib res/ind/cap/mutual with the element values (7 digits), the coupling names L0a, L0b`, worst);
    // node bijection over the nodal elements
    const tn = { a: 'la', b: 'lb', ct: 'ct', sub: 'sub' }, nodalEls = list.filter((e) => e.kind !== 'mut');
    const map = new Map(Object.entries(tn).map(([t, n]) => [t, conn.portNet[n]]));
    ok(Object.entries(tn).every(([t, n]) => map.get(t) === n), `${name}: the pins name their nets`, [...map]);
    const pinNets = (e) => { const n = conn.instNets.get(byName.get(e.name).id); return [n.P, n.M]; };
    for (let changed = true; changed;) {
      changed = false;
      for (const e of nodalEls) {
        const [p, m] = pinNets(e);
        for (const [x, y] of [[e.a, e.b], [e.b, e.a]]) if (map.has(x) && !map.has(y)) { const o = map.get(x) === p ? m : map.get(x) === m ? p : null; if (o != null) { map.set(y, o); changed = true; } }
      }
    }
    const nodes = [...new Set(nodalEls.flatMap((e) => [e.a, e.b]))];
    ok(nodes.every((n) => map.has(n)) && new Set(map.values()).size === map.size, `${name}: one-to-one node map`, [...map]);
    ok(!nodalEls.some((e) => { const [p, m] = pinNets(e); return [map.get(e.a), map.get(e.b)].sort().join() !== [p, m].sort().join(); }), `${name}: each element's nodes are its instance's nets`);
    ok([...conn.nets.values()].filter((n) => n.conns.length).length === nodes.length, `${name}: as many nets as model nodes (${nodes.length})`);
    // dot convention: the first pin (P) of L0a is on the a side, of L0b on the ct side
    const L0a = list.find((e) => e.name === 'L0a'), L0b = list.find((e) => e.name === 'L0b');
    ok(pinNets(L0a)[0] === map.get(L0a.a) && pinNets(L0b)[0] === map.get(L0b.a), `${name}: L0a, L0b drawn with P on their dotted end`);
    // oracle
    const inv = new Map([...map].map(([k, v]) => [v, k]));
    const ext = sch.instances.map((i) => {
      if (i.cell === 'mutual') return { kind: 'mutual', name: i.name, l1: i.params.ind1, l2: i.params.ind2, value: parseSI(i.params.k) };
      const n = conn.instNets.get(i.id);
      return { kind: i.cell, name: i.name, value: parseSI(i.params[V.PARAM[i.cell]]), a: inv.get(n.P) || n.P, b: inv.get(n.M) || n.M };
    });
    const fs5 = [0.5e9, 2.4e9, 4.8e9, 9e9, 15e9], ev = T.toY(EMModel.evaluate(model, fs5)), idx = [model.ports.a - 1, model.ports.b - 1, model.ports.ct - 1];
    let dY = 0;
    fs5.forEach((f, k) => { const Yn = nodal3(ext, C(0, 2 * Math.PI * f)); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) dY = Math.max(dY, Math.hypot(Yn[i][j].re - ev[idx[i]][idx[j]].re[k], Yn[i][j].im - ev[idx[i]][idx[j]].im[k]) / Math.hypot(ev[idx[i]][idx[j]].re[k], ev[idx[i]][idx[j]].im[k])); });
    ok(dY < 2e-6, `${name}: nodal analysis of the extracted schematic = EMModel.evaluate (relative |ΔY| < 2e-6)`, dY);
    show(`${name}: |ΔY| extracted vs evaluate`, dY.toExponential(2));
    geometry(sch, name);
    const sym = V.symbol(model);
    eq(sym.pins.map((p) => [p.name, p.x % 10, p.y % 10]), [['la', 0, 0], ['lb', 0, 0], ['ct', 0, 0], ['sub', 0, 0]], `${name}: symbol pins la, lb, ct, sub on the grid`);
    ok(V.symbolMismatch(sym, model) === null && /the model's terminals are la, lb, ct, sub/.test(V.symbolMismatch(V.symbol({ kind: 'ind3' }), model) || ''), `${name}: symbol check by the terminal names`);
    const r2 = EMModel.fit(net3, { sections: K, names: ['p1', 'p2', 'p3'], terminals: TN, source: 'synthetic.s3p' });
    ok(JSON.stringify(V.schematic(r2.model, { cell: 'dco_ind', source: 'synthetic.s3p' })) === JSON.stringify(sch), `${name}: a second fit gives a byte-identical schematic`);
    c3.push({ name, model, sch, sym });
  }
  // netlisting of a testbench with the cell (em_model) in the three simulators
  const c = c3.find((x) => x.name === 'ct3 K=1');
  if (c) {
    const tb = { type: 'schematic', wires: [], pins: [], notes: [],
      instances: [{ id: 'iL', name: 'L1', lib: 'emlib', cell: 'dco_ind', view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} }],
      labels: [{ id: 'l1', text: 'p', x: -60, y: -40 }, { id: 'l2', text: 'n', x: 60, y: -40 }, { id: 'l3', text: 'vh', x: 0, y: 40 }, { id: 'l4', text: '0', x: 60, y: 40 }] };
    const ws = fakeWs({ 'emlib/dco_ind': { em_model: { type: 'schematic', ...c.sch }, symbol: { type: 'symbol', ...c.sym } }, 'emlib/tb': { schematic: tb } });
    for (const sim of ['ngspice', 'xyce', 'vacask']) {
      const nl = Netlist.build(ws, { lib: 'emlib', cell: 'tb', view: 'schematic' }, { mode: 'sim', top: 'tb', sim });
      eq(nl.errors, [], `ct3 netlist (${sim}): no errors`);
      const text = nl.subckts.join('\n'), k = c.model.report.ct3.k;
      const kv = V.value(EMModel.elementList(c.model).find((e) => e.kind === 'mut').value);
      ok(sim === 'vacask' ? /subckt dco_ind \(la lb ct sub\)/.test(text) : /\.subckt dco_ind la lb ct sub/.test(text), `ct3 netlist (${sim}): subcircuit dco_ind la lb ct sub`, text.split('\n').slice(0, 2));
      ok(sim === 'vacask' ? new RegExp(`Kab \\(\\) mutual k=${parseSI(kv)} ind1="L0a" ind2="L0b"`).test(text) : new RegExp(`^Kab L0a L0b ${kv.replace('.', '\\.')}$`, 'm').test(text),
        `ct3 netlist (${sim}): the coupling line (k = ${k.toFixed(4)})`, text.split('\n').filter((l) => /^Kab/.test(l)));
      ok(sim === 'vacask' ? /XL1 \(p n vh 0\) dco_ind/.test(nl.topText) : /XL1 p n vh 0 dco_ind/.test(nl.topText), `ct3 netlist (${sim}): instance la = p, lb = n, ct = vh, sub = 0`, nl.topText);
    }
    // LVS: the mutual element is a comment only
    const lv = Netlist.build(fakeWs({ 'emlib/x': { schematic: { type: 'schematic', ...c.sch } } }), { lib: 'emlib', cell: 'x', view: 'schematic' }, { mode: 'lvs', top: 'subckt' });
    ok(/^\* Kab: magnetic coupling, not compared by LVS$/m.test([lv.topText, ...lv.subckts].join('\n')), 'ct3: LVS netlist leaves the coupling out (a comment)');
    // Model block rows and plot expressions
    const rows = Object.fromEntries(V.elementRows(c.model)), rep = Object.fromEntries(V.reportRows(c.model));
    ok(/^k = 0\.46\d*$/.test(rows.Kab) && /^800(\.0)? mΩ$/.test(rows.Rdca) && rep['Coupling'] && rep['Centre tap'] && rep['Common-mode L error'], 'ct3: Model block rows (Kab as k, the halves, the 3-port report rows)', { Kab: rows.Kab, Rdca: rows.Rdca, ...rep });
    const pl = V.plotLoad({ emFile: '/w/em/x.s3p', modelFile: '/w/em/x_model.s3p', nports: 3, ports: c.model.ports, title: 't' });
    eq(pl.plot.map((p) => p.name), ['dB(S11)', 'dB(S33)', 'dB(S22)', 'dB(S31)', 'dB(S21)', 'Ldiff', 'Qdiff', 'Lcm'], 'ct3 plot message: dB of S at a, b, ct and a to b, a to ct; Ldiff, Qdiff, Lcm');
    const plot = T.toPlot(net3), ctx = Expr.plotContext(plot), F = EMModel.figures3(net3, truth.ports);
    let e = 0;
    for (const [nm, col] of [['Ldiff', 'ldiff'], ['Qdiff', 'qdiff'], ['Lcm', 'lcm']]) {
      const w = Expr.run(pl.plot.find((p) => p.name === nm).expr, ctx);
      for (let k = 10; k < 400; k += 37) e = Math.max(e, Math.abs(w.re[k] - F[col][k]) / Math.abs(F[col][k]));
    }
    ok(e < 1e-9, 'ct3 plot expressions = EMModel.figures3 (Ldiff, Qdiff, Lcm)', e);
    const sum = EM.summary(net3, { freq: 2.4e9, ctPort: 2 }), k24 = 48;
    ok(Math.abs(sum.l / F.ldiff[k24] - 1) < 1e-9 && Math.abs(sum.q / F.qdiff[k24] - 1) < 1e-9 && Math.abs(sum.lcm / F.lcm[k24] - 1) < 1e-9 && sum.freq === 2.4e9,
      'EM.summary (3 ports, centre tap port 2) = EMModel.figures3 at 2.4 GHz', sum);
    show('ct3 K=1 at 2.4 GHz: Ldiff, Q, Lcm', `${(sum.l * 1e9).toFixed(4)} nH, ${sum.q.toFixed(3)}, ${(sum.lcm * 1e9).toFixed(4)} nH`);
  }
}

console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
