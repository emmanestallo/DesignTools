'use strict';
/* global EMModel, Symbols, fmtSI */
// The EM inductor model (src/shared/emmodel.js) as cell views, without the DOM: the schematic view of the model (analogLib
// res, ind and cap instances, wires and pins, drawn from EMModel.elementList alone), a symbol for the cell, the rows of
// the layout editor's Model block, the content of model.json and the waveform viewer's "model vs EM" plot. Runs in the
// pages and in node (tests/emmodelview_test.js; there EMModelView.use({ EMModel, Symbols, fmtSI })).
//
// Schematic (grid 10, y up; every device vertical: a horizontal 2-terminal device draws its name and value labels on
// one line, on top of each other, so the network is drawn with vertical devices only):
//   - the series branch a -> b runs down the column x = 0, from the a rail (y = 0) to the b rail; a group of parallel
//     elements between the same two nodes (a skin section Rk || Lk) sits side by side, R left (mirrored, labels on the
//     left), L right
//   - the elements across the whole series branch (Cp) stand in a column to the left, from the a rail to the b rail
//   - the shunt branch of terminal a hangs from the a rail on the far left, the one of terminal b from the b rail on
//     the right, both down to the common sub rail at the bottom
//   - pins: a at the left end of the a rail, b at the right end of the b rail, sub at the right end of the sub rail
// The layout reads the topology from the element list (which elements are in series, in parallel, across, or in a
// shunt branch to 'sub'), never from the model's fields, so the schematic, the .cir subcircuit and the model's
// S-parameters have one source. Values: 7 significant digits in engineering notation without SI suffix ("60.79452e-12"),
// read the same by parseSI, ngspice, Xyce and VACASK.
// Centre-tapped model ('ct3', a 3-port result): the winding runs down x = 0 from the a rail through half a to the ct
// rail, then through half b to the b rail; Cp to the left from the a rail to the b rail; the shunt branch of a hangs from
// the a rail on the far left, the one of b from the b rail and the one of ct from the ct rail on the right, all down to
// the sub rail; the coupling (analogLib mutual, no pins) stands right of half a. Pins: a left on the a rail, b at the end
// of the b rail, ct at the end of the ct rail, sub at the end of the sub rail, named by the model's terminals.

const EMModelView = (() => {
  const deps = {};
  const use = (d) => Object.assign(deps, d);
  const EMM = () => deps.EMModel || (typeof EMModel !== 'undefined' ? EMModel : null);
  const SYM = () => deps.Symbols || (typeof Symbols !== 'undefined' ? Symbols : null);
  const SI = (v, unit, digits) => (deps.fmtSI || fmtSI)(v, unit, digits);

  const GRID = 10;
  const UNIT = { res: 'Ω', ind: 'H', cap: 'F', mut: '' };
  const PARAM = { res: 'r', ind: 'l', cap: 'c', mut: 'k' };
  const PREFIX = { res: 'R', ind: 'L', cap: 'C', mut: 'K' };

  // ------------------------------------------------------------ values
  // 7 significant digits, engineering exponent (a multiple of 3), no SI suffix, trailing zeros dropped:
  // 1.5771106e-9 -> "1.577111e-9", 6.0794518e-11 -> "60.79452e-12", 3003.5331 -> "3.003533e3". String arithmetic on
  // toExponential's digits: no rounding beyond the 7th digit.
  function value(v) {
    if (!(Number.isFinite(v) && v > 0)) throw new Error(`element value ${v} is not a positive number`);
    const m = /^(\d)\.(\d{6})e([-+]\d+)$/.exec(v.toExponential(6));
    const digits = m[1] + m[2], e = parseInt(m[3], 10);
    const eng = Math.floor(e / 3) * 3, shift = e - eng;           // 0, 1 or 2 digits before the point move left of it
    let s = digits.slice(0, shift + 1) + '.' + digits.slice(shift + 1);
    s = s.replace(/0+$/, '').replace(/\.$/, '');
    return eng ? `${s}e${eng}` : s;
  }
  const params = (e) => (e.kind === 'res' ? { r: value(e.value), noisy: '' } : e.kind === 'ind' ? { l: value(e.value), ic: '' }
    : e.kind === 'mut' ? { ind1: e.l1, ind2: e.l2, k: value(e.value) } : { c: value(e.value), ic: '' });
  // the analogLib cell of an element kind
  const CELL = { res: 'res', ind: 'ind', cap: 'cap', mut: 'mutual' };

  // terminals of a model: the pins of its views and of its subcircuit ('ct3': the model's names for a, b, ct, sub)
  const DEF3 = { a: 'a', b: 'b', ct: 'ct', sub: 'sub' };
  const names3 = (model) => ({ ...DEF3, ...(model.terminals || {}) });
  const terminals = (model) => { if (model.kind === 'ct3') { const t = names3(model); return [t.a, t.b, t.ct, t.sub]; } return model.kind === 'ind3' ? ['a', 'b', 'sub'] : ['a', 'b']; };

  // ------------------------------------------------------------ topology from the element list
  // { series: [[el, ...] per node pair, a to b], across: [el], shunts: { a: [[el, ...] per node pair, t to sub], b } }
  function structure(list) {
    for (const e of list) if (!PARAM[e.kind]) throw new Error(`element ${e.name}: kind '${e.kind}' is not res, ind or cap`);
    const names = new Set();
    for (const e of list) { if (names.has(e.name)) throw new Error(`two elements are named ${e.name}`); names.add(e.name); }
    // shunt nodes: reachable from sub without passing a or b
    const shuntNodes = new Set(['sub']);
    let grown = true;
    while (grown) {
      grown = false;
      for (const e of list) {
        for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) {
          if (shuntNodes.has(p) && q !== 'a' && q !== 'b' && !shuntNodes.has(q)) { shuntNodes.add(q); grown = true; }
        }
      }
    }
    const isShunt = (e) => shuntNodes.has(e.a) || shuntNodes.has(e.b);
    const across = list.filter((e) => !isShunt(e) && ((e.a === 'a' && e.b === 'b') || (e.a === 'b' && e.b === 'a')));
    const rest = list.filter((e) => !isShunt(e) && !across.includes(e));
    const chain = (from, to, els) => {
      const groups = [], left = [...els];
      let cur = from;
      for (let guard = 0; cur !== to; guard++) {
        if (guard > els.length) throw new Error(`the elements do not form a chain from ${from} to ${to}`);
        const first = left.find((e) => e.a === cur || e.b === cur);
        if (!first) throw new Error(`no element continues the chain from ${from} to ${to} at node ${cur}`);
        const nxt = first.a === cur ? first.b : first.a;
        const g = left.filter((e) => (e.a === cur && e.b === nxt) || (e.b === cur && e.a === nxt));
        for (const e of g) left.splice(left.indexOf(e), 1);
        groups.push(g);
        cur = nxt;
      }
      if (left.length) throw new Error(`elements off the chain from ${from} to ${to}: ${left.map((e) => e.name).join(', ')}`);
      return groups;
    };
    const series = chain('a', 'b', rest);
    const shunts = {};
    const sh = list.filter(isShunt);
    if (sh.length) {
      for (const t of ['a', 'b']) {
        // the shunt elements of terminal t: those connected to t through shunt nodes other than sub
        const nodes = new Set([t]);
        let more = true;
        while (more) {
          more = false;
          for (const e of sh) for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) if (nodes.has(p) && q !== 'sub' && q !== 'a' && q !== 'b' && !nodes.has(q)) { nodes.add(q); more = true; }
        }
        const els = sh.filter((e) => (nodes.has(e.a) && e.a !== 'sub') || (nodes.has(e.b) && e.b !== 'sub'));
        shunts[t] = els.length ? chain(t, 'sub', els) : [];
      }
      const used = new Set([...shunts.a, ...shunts.b].flat());
      const stray = sh.filter((e) => !used.has(e));
      if (stray.length) throw new Error(`shunt elements not attached to a or b: ${stray.map((e) => e.name).join(', ')}`);
    }
    return { series, across, shunts };
  }

  // ------------------------------------------------------------ schematic
  // Geometry of one vertical chain of groups from (x, y) downwards; each group spans 80 (a 20 wire, a 60 device), a
  // pair of parallel elements sits at x ∓ 40 between two short buses. Returns the y of the chain's last node.
  function drawChain(out, groups, x, y) {
    let cur = y;
    for (const g of groups) {
      out.wires.push([[x, cur], [x, cur - 20]]);
      const top = cur - 20, bot = cur - 80, cy = cur - 50;
      if (g.length === 1) out.inst(g[0], x, cy, 'R0');
      else {
        // R (or the first element) left with mirrored labels, the others right of it 80 apart
        const order = [...g].sort((p, q) => (p.kind === 'res' ? 0 : 1) - (q.kind === 'res' ? 0 : 1) || p.name.localeCompare(q.name));
        const xs = order.map((e, i) => x - 40 + 80 * i);
        out.wires.push([[xs[0], top], [xs[xs.length - 1], top]], [[xs[0], bot], [xs[xs.length - 1], bot]]);
        order.forEach((e, i) => out.inst(e, xs[i], cy, i === 0 ? 'MY' : 'R0'));
      }
      cur = bot;
    }
    return cur;
  }

  // a chain of groups from node `from` to node `to` through els; { groups, left } (left: the elements not on it)
  function chainOf(from, to, els) {
    const groups = [], left = [...els];
    let cur = from;
    for (let guard = 0; cur !== to; guard++) {
      if (guard > els.length) throw new Error(`the elements do not form a chain from ${from} to ${to}`);
      const first = left.find((e) => e.a === cur || e.b === cur);
      if (!first) throw new Error(`no element continues the chain from ${from} to ${to} at node ${cur}`);
      const nxt = first.a === cur ? first.b : first.a;
      const g = left.filter((e) => (e.a === cur && e.b === nxt) || (e.b === cur && e.a === nxt));
      for (const e of g) left.splice(left.indexOf(e), 1);
      groups.push(g);
      cur = nxt;
    }
    return { groups, left };
  }
  // 'ct3' topology from the element list: { halfA, halfB (groups a -> ct, ct -> b), across, shunts: { a, b, ct }, mut }
  function structure3(list) {
    for (const e of list) if (!PARAM[e.kind]) throw new Error(`element ${e.name}: kind '${e.kind}' is not res, ind, cap or mut`);
    const names = new Set();
    for (const e of list) { if (names.has(e.name)) throw new Error(`two elements are named ${e.name}`); names.add(e.name); }
    const mut = list.filter((e) => e.kind === 'mut'), nodal = list.filter((e) => e.kind !== 'mut');
    const T = ['a', 'b', 'ct'];
    const shuntNodes = new Set(['sub']);
    for (let grown = true; grown;) {
      grown = false;
      for (const e of nodal) for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) if (shuntNodes.has(p) && !T.includes(q) && !shuntNodes.has(q)) { shuntNodes.add(q); grown = true; }
    }
    const isShunt = (e) => shuntNodes.has(e.a) || shuntNodes.has(e.b);
    const across = nodal.filter((e) => !isShunt(e) && ((e.a === 'a' && e.b === 'b') || (e.a === 'b' && e.b === 'a')));
    const rest = nodal.filter((e) => !isShunt(e) && !across.includes(e));
    const A = chainOf('a', 'ct', rest), Bc = chainOf('ct', 'b', A.left);
    if (Bc.left.length) throw new Error(`elements off the winding: ${Bc.left.map((e) => e.name).join(', ')}`);
    const sh = nodal.filter(isShunt), shunts = {};
    for (const t of T) {
      const nodes = new Set([t]);
      for (let more = true; more;) {
        more = false;
        for (const e of sh) for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) if (nodes.has(p) && q !== 'sub' && !T.includes(q) && !nodes.has(q)) { nodes.add(q); more = true; }
      }
      const els = sh.filter((e) => (nodes.has(e.a) && e.a !== 'sub') || (nodes.has(e.b) && e.b !== 'sub'));
      shunts[t] = els.length ? chainOf(t, 'sub', els).groups : [];
    }
    const used = new Set([...shunts.a, ...shunts.b, ...shunts.ct].flat());
    const stray = sh.filter((e) => !used.has(e));
    if (stray.length) throw new Error(`shunt elements not attached to a, b or ct: ${stray.map((e) => e.name).join(', ')}`);
    for (const m of mut) for (const l of [m.l1, m.l2]) if (!nodal.some((e) => e.kind === 'ind' && e.name === l)) throw new Error(`${m.name} couples ${l}, which is not an inductor of the model`);
    return { halfA: A.groups, halfB: Bc.groups, across, shunts, mut };
  }
  function schematic3(model, { cell = '', source = '' } = {}) {
    const st = structure3(EMM().elementList(model));
    const T3 = names3(model);
    const out = { instances: [], wires: [], pins: [] };
    out.inst = (e, x, y, orient) => out.instances.push({ id: 'i' + e.name, name: e.name, lib: 'analogLib', cell: CELL[e.kind], view: 'symbol', x, y, orient, params: params(e) });
    const yCt = drawChain(out, st.halfA, 0, 0);
    const yEnd = drawChain(out, st.halfB, 0, yCt);
    const yB = yEnd - 20;
    out.wires.push([[0, yEnd], [0, yB]]);
    const xCp = (i) => -120 - 120 * i;
    const yMid = Math.round(yB / 2 / GRID) * GRID;
    st.across.forEach((e, i) => {
      const x = xCp(i);
      out.wires.push([[x, 0], [x, yMid + 30]], [[x, yMid - 30], [x, yB]]);
      out.inst(e, x, yMid, 'MY');
    });
    const xLeftCp = st.across.length ? xCp(st.across.length - 1) : 0;
    const xSa = xLeftCp - 240, xSb = 200, xbPin = 340, xSc = 480, xRight = 620, xa = xSa - 120;
    const ya = drawChain(out, st.shunts.a, xSa, 0), yb = drawChain(out, st.shunts.b, xSb, yB), yc = drawChain(out, st.shunts.ct, xSc, yCt);
    const ySub = Math.min(ya, yb, yc, yB) - 40;
    out.wires.push([[xSa, ya], [xSa, ySub]], [[xSb, yb], [xSb, ySub]], [[xSc, yc], [xSc, ySub]], [[xSa, ySub], [xRight, ySub]]);
    out.wires.push([[xa, 0], [0, 0]], [[0, yCt], [xRight, yCt]], [[st.across.length ? xLeftCp : 0, yB], [xbPin, yB]]);
    out.pins.push({ id: 'p_a', name: T3.a, dir: 'inout', x: xa, y: 0, orient: 'R180' }, { id: 'p_b', name: T3.b, dir: 'inout', x: xbPin, y: yB, orient: 'R0' },
      { id: 'p_ct', name: T3.ct, dir: 'inout', x: xRight, y: yCt, orient: 'R0' }, { id: 'p_sub', name: T3.sub, dir: 'inout', x: xRight, y: ySub, orient: 'R0' });
    // the coupling right of half a, between the a rail and the ct rail
    st.mut.forEach((e, i) => out.inst(e, 300 + 120 * i, Math.round(yCt / 2 / GRID) * GRID, 'R0'));
    const notes = [{ id: 'n_fit', text: summaryLines(model, { cell, source }).join('\n'), x: xa, y: ySub - 50, size: 8 }];
    const wires = out.wires.map((pts, i) => ({ id: `w${i + 1}`, pts }));
    return { instances: out.instances, wires, pins: out.pins, labels: [], notes };
  }

  // schematic data { instances, wires, pins, labels, notes } of a fitted model. opts: { cell, source } for the note.
  function schematic(model, { cell = '', source = '' } = {}) {
    if (model.kind === 'ct3') return schematic3(model, { cell, source });
    const list = EMM().elementList(model);
    const st = structure(list);
    const three = model.kind === 'ind3';
    const out = { instances: [], wires: [], pins: [] };
    out.inst = (e, x, y, orient) => out.instances.push({ id: 'i' + e.name, name: e.name, lib: 'analogLib', cell: e.kind, view: 'symbol', x, y, orient, params: params(e) });
    // series branch down x = 0
    const yEnd = drawChain(out, st.series, 0, 0);
    const yB = yEnd - 20;
    out.wires.push([[0, yEnd], [0, yB]]);
    // across elements (Cp) in columns left of the series branch, centred between the rails
    const xCp = (i) => -120 - 120 * i;
    const yMid = Math.round(yB / 2 / GRID) * GRID;
    st.across.forEach((e, i) => {
      const x = xCp(i);
      out.wires.push([[x, 0], [x, yMid + 30]], [[x, yMid - 30], [x, yB]]);
      out.inst(e, x, yMid, 'MY');
    });
    const xLeftCp = st.across.length ? xCp(st.across.length - 1) : 0;
    let xa = Math.min(xLeftCp, 0) - 120, xb = 160, ySub = null;
    if (three) {
      const xSa = xLeftCp - 240, xSb = 200;
      const ya = drawChain(out, st.shunts.a, xSa, 0);
      const yb = drawChain(out, st.shunts.b, xSb, yB);
      ySub = Math.min(ya, yb, yB) - 40;
      out.wires.push([[xSa, ya], [xSa, ySub]], [[xSb, yb], [xSb, ySub]]);
      xa = xSa - 120; xb = xSb + 140;
      out.wires.push([[xSa, ySub], [xb, ySub]]);
      out.pins.push({ id: 'p_sub', name: 'sub', dir: 'inout', x: xb, y: ySub, orient: 'R0' });
    }
    // rails: a from its pin to the top of the series branch, b from the across column (or the branch) to its pin
    out.wires.push([[xa, 0], [0, 0]]);
    out.wires.push([[st.across.length ? xLeftCp : 0, yB], [xb, yB]]);
    out.pins.unshift({ id: 'p_a', name: 'a', dir: 'inout', x: xa, y: 0, orient: 'R180' }, { id: 'p_b', name: 'b', dir: 'inout', x: xb, y: yB, orient: 'R0' });
    // the fit summary below everything
    const yNote = (ySub != null ? ySub : yB) - 50;
    const notes = [{ id: 'n_fit', text: summaryLines(model, { cell, source }).join('\n'), x: xa, y: yNote, size: 8 }];
    const wires = out.wires.map((pts, i) => ({ id: `w${i + 1}`, pts }));
    return { instances: out.instances, wires, pins: out.pins, labels: [], notes };
  }

  // the fit summary (date-free: the same result gives the same text)
  function summaryLines(model, { cell = '', source = '' } = {}) {
    const r = model.report || {};
    const GHz = (f) => (f == null ? '—' : `${+(f / 1e9).toPrecision(4)} GHz`);
    const pct = (x) => `${(100 * x).toPrecision(2)} %`;
    const L = [`EM model${cell ? ' of ' + cell : ''}: lumped elements fitted to ${source || r.source || 'EM S-parameters'} (ICDesigner)`];
    if (model.kind === 'ct3') {
      const t = names3(model), p = model.ports || {};
      L.push(`terminals ${t.a}, ${t.b} (ends, ports ${p.a} and ${p.b}), ${t.ct} (centre tap, port ${p.ct}), ${t.sub} (substrate); halves coupled by Kab`);
    } else L.push(model.kind === 'ind3' ? 'terminals a, b, sub (port 1 = a to sub, port 2 = b to sub)' : 'terminals a, b (the port between them); no substrate terminal');
    if (r.valid) L.push(`fit band ${GHz(r.valid.fmin)} to ${GHz(r.valid.fmax)} (${r.points} points), skin sections ${r.sections}: valid in this band only`);
    if (r.lErr) L.push(`L error max ${pct(r.lErr.max)} at ${GHz(r.lErr.at)}, Q error max ${pct(r.qErr.max)} at ${GHz(r.qErr.at)} (${GHz(r.errBand.fmin)} to ${GHz(r.errBand.fmax)})`);
    if (r.sErrMax != null) L.push(`|S model - S EM| max ${r.sErrMax.toExponential(2)}, rms ${r.sErrRms.toExponential(2)}; SRF ${GHz(r.srfModel)} (EM ${GHz(r.srfData)})`);
    if (r.ct3) L.push(`differential with ct and sub at AC ground; common mode (a, b tied, to ct): L error max ${pct(r.ct3.lcmErr.max)} at ${GHz(r.ct3.lcmErr.at)}, R error max ${pct(r.ct3.rcmErr.max)}; k = ${r.ct3.k.toPrecision(4)}`);
    for (const w of r.warnings || []) L.push(`warning: ${w}`);
    L.push('no coupling to other structures is modelled');
    return L;
  }

  // ------------------------------------------------------------ symbol
  // an inductor (four turns) between a (left) and b (right); the 3-terminal model has sub at the bottom under a plate
  function symbol(model) {
    if (model.kind === 'ct3') return symbol3(model);
    const three = model.kind === 'ind3';
    const shapes = [{ t: 'line', pts: [[-40, 0], [-20, 0]] }, { t: 'line', pts: [[20, 0], [40, 0]] }];
    for (let i = 0; i < 4; i++) shapes.push({ t: 'arc', c: [-15 + 10 * i, 0], r: 5, a1: 0, a2: 180 });
    const pins = [{ name: 'a', x: -40, y: 0, dir: 'inout', side: 'left' }, { name: 'b', x: 40, y: 0, dir: 'inout', side: 'right' }];
    if (three) {
      shapes.push({ t: 'line', pts: [[-20, -10], [20, -10]] }, { t: 'line', pts: [[0, -10], [0, -30]] });
      pins.push({ name: 'sub', x: 0, y: -30, dir: 'inout', side: 'bottom' });
    }
    const labels = [{ kind: 'name', x: 0, y: 24, anchor: 'middle' }, { kind: 'cell', x: 0, y: 13, anchor: 'middle' }];
    const sym = { shapes: shapes.map((s, i) => ({ id: `s${i + 1}`, ...s })), pins: pins.map((p) => ({ id: `p_${p.name}`, ...p })), labels: labels.map((l, i) => ({ id: `b${i + 1}`, ...l })) };
    return SYM() ? SYM().finish(sym) : sym;
  }
  // 'ct3': the coil between a (bottom left) and b (bottom right), bulging down, the tap up to ct (top), sub top right
  function symbol3(model) {
    const t = names3(model);
    const shapes = [];
    for (const cx of [-30, -10, 10, 30]) shapes.push({ t: 'arc', c: [cx, 0], r: 10, a1: 180, a2: 360 });
    shapes.push({ t: 'line', pts: [[-40, 0], [-60, 0], [-60, -40]] }, { t: 'line', pts: [[40, 0], [60, 0], [60, -40]] }, { t: 'line', pts: [[0, 0], [0, 40]] },
      { t: 'line', pts: [[60, 40], [60, 34]] }, { t: 'line', pts: [[60, 30], [60, 24]] }, { t: 'line', pts: [[60, 20], [60, 14]] },
      { t: 'text', x: -56, y: -24, text: t.a, size: 7, anchor: 'start' }, { t: 'text', x: 56, y: -24, text: t.b, size: 7, anchor: 'end' },
      { t: 'text', x: 4, y: 24, text: t.ct, size: 7, anchor: 'start' }, { t: 'text', x: 56, y: 24, text: t.sub, size: 6, anchor: 'end' });
    const pins = [{ name: t.a, x: -60, y: -40, dir: 'inout', side: 'bottom' }, { name: t.b, x: 60, y: -40, dir: 'inout', side: 'bottom' },
      { name: t.ct, x: 0, y: 40, dir: 'inout', side: 'top' }, { name: t.sub, x: 60, y: 40, dir: 'inout', side: 'top' }];
    const labels = [{ kind: 'name', x: -70, y: 22, anchor: 'start' }, { kind: 'cell', x: 0, y: -24, anchor: 'middle' }];
    const sym = { shapes: shapes.map((s, i) => ({ id: `s${i + 1}`, ...s })), pins: pins.map((p, i) => ({ id: `p${i + 1}`, ...p })), labels: labels.map((l, i) => ({ id: `b${i + 1}`, ...l })) };
    return SYM() ? SYM().finish(sym) : sym;
  }
  // an existing symbol against the model's terminals: null if the pin names are the same, else the message
  function symbolMismatch(sym, model) {
    const want = terminals(model), have = ((sym && sym.pins) || []).map((p) => p.name);
    const a = [...want].sort().join(','), b = [...new Set(have)].sort().join(',');
    if (a === b && have.length === want.length) return null;
    return `The symbol of this cell has the pins ${have.length ? have.join(', ') : '(none)'}, the model's terminals are ${want.join(', ')}: the symbol is kept, the model view is created. Its instances netlist only when the symbol has the pins ${want.join(', ')} (edit the symbol, or delete it and create the model again).`;
  }

  // ------------------------------------------------------------ the Model block
  const eng = (v, unit) => SI(v, unit, 4);
  // [name, value] of each element, engineering units, 4 digits
  const elementRows = (model) => EMM().elementList(model).map((e) => [e.name, e.kind === 'mut' ? `k = ${+e.value.toPrecision(4)}` : eng(e.value, UNIT[e.kind])]);
  // [label, text] rows of the fit report
  function reportRows(model) {
    const r = model.report || {};
    const GHz = (f) => (f == null ? '—' : `${+(f / 1e9).toPrecision(4)} GHz`);
    const pct = (x) => `${(100 * x).toPrecision(2)} %`;
    const rows = [];
    if (r.lErr) rows.push(['L error', `${pct(r.lErr.max)} at ${GHz(r.lErr.at)}`], ['Q error', `${pct(r.qErr.max)} at ${GHz(r.qErr.at)}`], ['Error band', `${GHz(r.errBand.fmin)} – ${GHz(r.errBand.fmax)}`]);
    rows.push(['Self-resonance', `${GHz(r.srfModel)} (EM ${r.srfData == null ? 'none' : GHz(r.srfData)})`]);
    if (r.sErrMax != null) rows.push(['|ΔS|', `max ${r.sErrMax.toExponential(2)}, rms ${r.sErrRms.toExponential(2)}`]);
    if (r.valid) rows.push(['Valid band', `${GHz(r.valid.fmin)} – ${GHz(r.valid.fmax)}`]);
    if (r.rdcModel != null) rows.push(['DC resistance', `${eng(r.rdcModel, 'Ω')} (EM ${eng(r.rdcData, 'Ω')})`], ['DC inductance', `${eng(r.ldcModel, 'H')} (EM ${eng(r.ldcData, 'H')})`]);
    rows.push(['Skin sections', String(r.sections)]);
    if (r.ct3) {
      const c = r.ct3, p = c.ports;
      rows.push(['Common-mode L error', `${pct(c.lcmErr.max)} at ${GHz(c.lcmErr.at)}`], ['Common-mode R error', `${pct(c.rcmErr.max)} at ${GHz(c.rcmErr.at)}`],
        ['Coupling', `k = ${c.k.toPrecision(4)}, M = ${eng(c.m, 'H')}`],
        ['Centre tap', `port ${p.ct} (${c.ctRule === 'given' ? 'chosen' : c.ctRule === 'name' ? 'by its name' : 'largest end-to-end inductance'}); ends ports ${p.a}, ${p.b}`],
        ['Asymmetry', `halves ${pct(c.asym.halves)}, end capacitance ${pct(c.asym.cap)}, |ΔS| ${c.asym.s.toExponential(1)}`]);
    }
    return rows;
  }

  // model.json: the model (with its report), the view it was written to, the result it was fitted to ({ stamp, digest,
  // snp }: the result's stamp, a hash of its Touchstone text, the file name), the fit options ({ fmax: null = the
  // default, sections }) and the model files beside it ({ snp, cir })
  function modelFile(model, { cell, view, source, result, options, files }) {
    return { version: 1, cell, view, source, result, options, files, terminals: terminals(model), model };
  }
  // the model was fitted to another result than the current one
  const fittedToOther = (mf, cur) => !!(mf && cur && mf.result && (mf.result.stamp !== cur.stamp || mf.result.digest !== cur.digest));

  // the waveform viewer's load message: the EM file and the model file as two datasets, dB of the S-parameters and
  // the inductor quantities overlaid (2 ports: S12 left out, it equals S21 for the model and for reciprocal EM data)
  // 3 ports (ports: { a, b, ct }, 1-based): dB of S at a, b, ct and from a to b and to ct; Ldiff, Qdiff (ct and sub
  // grounded) and Lcm (a, b tied, to ct and sub) as expressions of the Y parameters (expr3)
  function plotLoad({ emFile, modelFile: mf, nports, title, ports = null }) {
    const dir = (p) => p.replace(/[\\/][^\\/]*$/, '');
    const datasets = [{ label: 'EM', dir: dir(emFile), files: [emFile] }, { label: 'model', dir: dir(mf), files: [mf] }];
    if (nports === 3 && ports) {
      const { a, b, ct } = ports, x = expr3(ports);
      const S = [`s${a}${a}`, `s${b}${b}`, `s${ct}${ct}`, `s${b}${a}`, `s${ct}${a}`];
      return { datasets, replace: true, title,
        plot: [...S.map((s) => ({ name: `dB(${s.toUpperCase()})`, expr: `db20(${s})`, analysis: 'sp' })), { name: 'Ldiff', expr: x.ldiff, analysis: 'sp' }, { name: 'Qdiff', expr: x.qdiff, analysis: 'sp' }, { name: 'Lcm', expr: x.lcm, analysis: 'sp' }] };
    }
    const S = nports === 1 ? ['s11'] : ['s11', 's21', 's22'];
    const LQ = nports === 1 ? ['l', 'q'] : ['ldiff', 'qdiff'];
    return {
      datasets,
      plot: [...S.map((s) => ({ name: `dB(${s.toUpperCase()})`, expr: `db20(${s})`, analysis: 'sp' })), ...LQ.map((q) => ({ name: q, expr: q, analysis: 'sp' }))],
      replace: true, title,
    };
  }
  // the EM result alone (the EM panel's Plot on a 3-port result of a centre-tapped inductor): as plotLoad, one dataset
  function plotLoadEM({ emFile, ports, title }) {
    const dir = emFile.replace(/[\\/][^\\/]*$/, '');
    const { a, b, ct } = ports, x = expr3(ports);
    const S = [`s${a}${a}`, `s${b}${b}`, `s${ct}${ct}`, `s${b}${a}`, `s${ct}${a}`];
    return { datasets: [{ label: 'EM', dir, files: [emFile] }], replace: true, title,
      plot: [...S.map((s) => ({ name: `dB(${s.toUpperCase()})`, expr: `db20(${s})`, analysis: 'sp' })), { name: 'Ldiff', expr: x.ldiff, analysis: 'sp' }, { name: 'Qdiff', expr: x.qdiff, analysis: 'sp' }, { name: 'Lcm', expr: x.lcm, analysis: 'sp' }] };
  }
  // waveform expressions of a 3-port centre-tapped result: Zdiff = (Yaa + Ybb + Yab + Yba)/(Yaa·Ybb − Yab·Yba),
  // Zcm = 1/(Yaa + Ybb + Yab + Yba) (ct and sub at AC ground); L = Im(Z)/(2πf), Q = Im(Z)/Re(Z)
  function expr3({ a, b }) {
    const y = (i, j) => `y${i}${j}`;
    const sum = `(${y(a, a)}+${y(b, b)}+${y(a, b)}+${y(b, a)})`, det = `(${y(a, a)}*${y(b, b)}-${y(a, b)}*${y(b, a)})`;
    const zd = `(${sum}/${det})`, zc = `(1/${sum})`, w = '(6.283185307179586*real(frequency))';
    return { zdiff: zd, zcm: zc, ldiff: `imag(${zd})/${w}`, qdiff: `imag(${zd})/real(${zd})`, rdiff: `real(${zd})`, lcm: `imag(${zc})/${w}`, rcm: `real(${zc})` };
  }

  return { use, value, params, terminals, structure, structure3, schematic, summaryLines, symbol, symbolMismatch, elementRows, reportRows, modelFile, fittedToOther, plotLoad, plotLoadEM, expr3, PREFIX, PARAM, UNIT, CELL };
})();

if (typeof module !== 'undefined') module.exports = { EMModelView };
