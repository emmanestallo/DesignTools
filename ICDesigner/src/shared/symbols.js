'use strict';
/* global Geom */
// Symbols: the drawings of primitive devices (built in) and the generator of box symbols for cells.
// A symbol is { shapes, pins, labels, bbox } in schematic units (grid 10, y up):
//   shapes: { t: 'line', pts } | { t: 'rect', b: [x1,y1,x2,y2] } | { t: 'circle', c: [x,y], r, fill }
//           | { t: 'arc', c, r, a1, a2 (degrees) } | { t: 'poly', pts, fill } | { t: 'text', x, y, text, size, anchor }
//   pins:   { name, x, y, dir: 'in'|'out'|'inout', side }
//   labels: { kind: 'name'|'cell'|'params', x, y, anchor } (filled in per instance)

const Symbols = (() => {
  const L = (...pts) => ({ t: 'line', pts });
  const R = (x1, y1, x2, y2) => ({ t: 'rect', b: [x1, y1, x2, y2] });
  const C = (x, y, r, fill = false) => ({ t: 'circle', c: [x, y], r, fill });
  const P = (pts, fill = true) => ({ t: 'poly', pts, fill });
  const T = (x, y, text, size = 7, anchor = 'middle') => ({ t: 'text', x, y, text, size, anchor });
  const pin = (name, x, y, dir = 'inout', side = null) => ({ name, x, y, dir, side });

  function finish(sym) {
    const b = Geom.bboxEmpty();
    for (const s of sym.shapes) {
      if (s.pts) for (const [x, y] of s.pts) Geom.bboxAdd(b, x, y);
      else if (s.b) { Geom.bboxAdd(b, s.b[0], s.b[1]); Geom.bboxAdd(b, s.b[2], s.b[3]); }
      else if (s.c) { Geom.bboxAdd(b, s.c[0] - s.r, s.c[1] - s.r); Geom.bboxAdd(b, s.c[0] + s.r, s.c[1] + s.r); }
      else if (s.t === 'text') Geom.bboxAdd(b, s.x, s.y);
    }
    for (const p of sym.pins) Geom.bboxAdd(b, p.x, p.y);
    sym.bbox = Geom.bboxValid(b) ? b : [-10, -10, 10, 10];
    sym.labels = sym.labels || [];
    return sym;
  }

  // ---------------------------------------------------------------- MOSFETs and other devices

  function mos(p, { bodyPin = true, mark = '' } = {}) {
    // nmos: drain top, source bottom; pmos: source top, drain bottom. Gate left, bulk right.
    const top = p ? 'S' : 'D', bot = p ? 'D' : 'S';
    const shapes = [
      L([-30, 0], [p ? -14 : -10, 0]),                  // gate lead
      L([-10, -15], [-10, 15]),                         // gate
      L([-5, -17], [-5, 17]),                           // channel
      L([-5, 12], [10, 12], [10, 30]),                  // top lead
      L([-5, -12], [10, -12], [10, -30]),               // bottom lead
    ];
    if (p) shapes.push(C(-12, 0, 2));
    // arrow on the source, pointing out (n) or in (p)
    if (!p) shapes.push(P([[8, -12], [2, -9], [2, -15]]));
    else shapes.push(P([[-3, 12], [3, 15], [3, 9]]));
    const pins = [pin(top, 10, 30, 'inout', 'top'), pin('G', -30, 0, 'in', 'left'), pin(bot, 10, -30, 'inout', 'bottom')];
    if (bodyPin) { shapes.push(L([-5, 0], [20, 0])); pins.push(pin('B', 20, 0, 'in', 'right')); }
    if (mark) shapes.push(T(-20, -22, mark, 6));
    return finish({ shapes, pins, labels: [{ kind: 'name', x: 24, y: 22, anchor: 'start' }, { kind: 'params', x: 24, y: 10, anchor: 'start' }] });
  }

  function resistor(nTerm = 2) {
    const zig = [[0, 30], [0, 18]];
    for (let i = 0; i < 6; i++) zig.push([i % 2 ? -6 : 6, 15 - i * 6]);
    zig.push([0, -18], [0, -30]);
    const shapes = [L(...zig)];
    const pins = [pin('P', 0, 30, 'inout', 'top'), pin('M', 0, -30, 'inout', 'bottom')];
    if (nTerm === 3) { shapes.push(L([8, 0], [20, 0]), { t: 'line', pts: [[8, 0], [8, 0]] }); pins.push(pin('B', 20, 0, 'inout', 'right')); }
    return finish({ shapes, pins, labels: [{ kind: 'name', x: 12, y: 14, anchor: 'start' }, { kind: 'params', x: 12, y: 2, anchor: 'start' }] });
  }

  function capacitor() {
    const shapes = [L([0, 30], [0, 4]), L([-12, 4], [12, 4]), L([-12, -4], [12, -4]), L([0, -4], [0, -30])];
    return finish({ shapes, pins: [pin('P', 0, 30, 'inout', 'top'), pin('M', 0, -30, 'inout', 'bottom')],
      labels: [{ kind: 'name', x: 16, y: 12, anchor: 'start' }, { kind: 'params', x: 16, y: 0, anchor: 'start' }] });
  }

  function inductor() {
    const shapes = [L([0, 30], [0, 20]), L([0, -20], [0, -30])];
    for (let i = 0; i < 4; i++) shapes.push({ t: 'arc', c: [0, 15 - i * 10], r: 5, a1: -90, a2: 90 });
    return finish({ shapes, pins: [pin('P', 0, 30, 'inout', 'top'), pin('M', 0, -30, 'inout', 'bottom')],
      labels: [{ kind: 'name', x: 12, y: 12, anchor: 'start' }, { kind: 'params', x: 12, y: 0, anchor: 'start' }] });
  }

  // magnetic coupling (no pins): two coil halves facing each other across a core, k beside them
  function mutual() {
    const shapes = [L([-3, -16], [-3, 16]), L([3, -16], [3, 16])];
    for (let i = 0; i < 3; i++) shapes.push({ t: 'arc', c: [-10, 10 - i * 10], r: 5, a1: 90, a2: 270 }, { t: 'arc', c: [10, 10 - i * 10], r: 5, a1: -90, a2: 90 });
    shapes.push(T(0, 22, 'k', 8));
    return finish({ shapes, pins: [], labels: [{ kind: 'name', x: 20, y: 10, anchor: 'start' }, { kind: 'params', x: 20, y: -2, anchor: 'start' }] });
  }

  // substrate pin of the IHP passives: a short dashed lead with a "B" (the device's substrate terminal)
  const subPin = (x, y, shapes) => { shapes.push(L([x, y], [x, y + 4]), L([x, y + 7], [x, y + 10]), T(x + 6, y + 4, 'B', 6, 'start')); return pin('B', x, y, 'inout', 'bottom'); };

  // PDK spiral inductors: LA on top, LB at the bottom, (inductor3) the centre tap LC on the left, substrate B
  function inductorPdk(tap) {
    const n = tap ? 3 : 2, top = tap ? 40 : 30;
    const shapes = [L([0, top], [0, top - 10]), L([0, -top + 10], [0, -top])];
    const arcs = (y0) => { for (let i = 0; i < n; i++) shapes.push({ t: 'arc', c: [0, y0 - 5 - i * 10], r: 5, a1: -90, a2: 90 }); };
    arcs(top - 10);
    if (tap) { arcs(0); shapes.push(L([-30, 0], [0, 0]), T(-26, 5, 'LC', 6, 'start')); } else arcs(top - 10 - n * 10);
    shapes.push(T(-4, top - 4, 'LA', 6, 'end'), T(-4, -top + 4, 'LB', 6, 'end'));
    const pins = [pin('LA', 0, top, 'inout', 'top'), pin('LB', 0, -top, 'inout', 'bottom')];
    if (tap) pins.push(pin('LC', -30, 0, 'inout', 'left'));
    pins.push(subPin(20, -top, shapes));
    return finish({ shapes, pins, labels: [{ kind: 'name', x: 12, y: top - 6, anchor: 'start' }, { kind: 'params', x: 12, y: top - 18, anchor: 'start' }] });
  }

  // MOS varactor: two variable capacitors in series, gates G1 (left) and G2 (right), well W in the middle, substrate B
  function varactor() {
    const shapes = [L([-40, 0], [-14, 0]), L([-14, -10], [-14, 10]), L([-8, -10], [-8, 10]), L([-8, 0], [8, 0]), L([8, -10], [8, 10]), L([14, -10], [14, 10]),
      L([14, 0], [40, 0]), L([0, 0], [0, -30]), L([-22, -12], [22, 12]), P([[22, 12], [14, 11], [18, 5]]),
      T(-36, 5, 'G1', 6, 'start'), T(36, 5, 'G2', 6, 'end'), T(4, -24, 'W', 6, 'start')];
    const pins = [pin('G1', -40, 0, 'inout', 'left'), pin('W', 0, -30, 'inout', 'bottom'), pin('G2', 40, 0, 'inout', 'right')];
    pins.push(subPin(30, -30, shapes));
    return finish({ shapes, pins, labels: [{ kind: 'name', x: -40, y: 22, anchor: 'start' }, { kind: 'params', x: 12, y: 38, anchor: 'start' }] });
  }

  function diode() {
    const shapes = [L([0, 30], [0, 8]), P([[-9, 8], [9, 8], [0, -6]]), L([-9, -6], [9, -6]), L([0, -6], [0, -30])];
    return finish({ shapes, pins: [pin('P', 0, 30, 'inout', 'top'), pin('M', 0, -30, 'inout', 'bottom')],
      labels: [{ kind: 'name', x: 14, y: 12, anchor: 'start' }, { kind: 'params', x: 14, y: 0, anchor: 'start' }] });
  }

  function bjt(pnp, sub = false) {
    const shapes = [L([-30, 0], [-8, 0]), L([-8, -14], [-8, 14]), L([-8, 6], [10, 16], [10, 30]), L([-8, -6], [10, -16], [10, -30])];
    if (!pnp) shapes.push(P([[10, -16], [1, -15], [5, -9]]));
    else shapes.push(P([[-8, -6], [0, -6], [-3, -12]]));
    const pins = [pin('C', 10, 30, 'inout', 'top'), pin('B', -30, 0, 'in', 'left'), pin('E', 10, -30, 'inout', 'bottom')];
    if (sub) { shapes.push(L([2, 0], [20, 0])); pins.push(pin('S', 20, 0, 'inout', 'right')); }
    return finish({ shapes, pins, labels: [{ kind: 'name', x: 24, y: 20, anchor: 'start' }, { kind: 'params', x: 24, y: 8, anchor: 'start' }] });
  }

  // ---------------------------------------------------------------- Sources and controlled sources

  function vsource(wave = 'dc') {
    const shapes = [C(0, 0, 15), L([0, 30], [0, 15]), L([0, -15], [0, -30]), T(0, 7, '+', 9), T(0, -9, '−', 9)];
    if (wave === 'pulse') shapes.push(L([-9, -3], [-5, -3], [-5, 3], [1, 3], [1, -3], [5, -3], [5, 3], [9, 3]));
    else if (wave === 'sin') shapes.push({ t: 'arc', c: [-4.5, 0], r: 4.5, a1: 0, a2: 180 }, { t: 'arc', c: [4.5, 0], r: 4.5, a1: 180, a2: 360 });
    else if (wave === 'pwl') shapes.push(L([-9, -4], [-4, 3], [1, 3], [5, -2], [9, 4]));
    else if (wave === 'ac') shapes.push(T(0, -1, 'ac', 6));
    if (wave !== 'dc' && wave !== 'ac') { shapes.splice(3, 2, T(9, 17, '+', 8), T(9, -21, '−', 8)); }
    return finish({ shapes, pins: [pin('PLUS', 0, 30, 'inout', 'top'), pin('MINUS', 0, -30, 'inout', 'bottom')],
      labels: [{ kind: 'name', x: 19, y: 10, anchor: 'start' }, { kind: 'params', x: 19, y: -2, anchor: 'start' }] });
  }

  // RF port: a source circle with its internal resistance drawn as a small zigzag in the upper lead and "P" inside
  function port() {
    const shapes = [C(0, -6, 11), L([0, 30], [0, 24], [4, 22], [-4, 19], [4, 16], [-4, 13], [0, 11], [0, 5]), L([0, -17], [0, -30]), T(0, -9, 'P', 9)];
    return finish({ shapes, pins: [pin('PLUS', 0, 30, 'inout', 'top'), pin('MINUS', 0, -30, 'inout', 'bottom')],
      labels: [{ kind: 'name', x: 17, y: 10, anchor: 'start' }, { kind: 'params', x: 17, y: -2, anchor: 'start' }] });
  }

  function isource(wave = 'dc') {
    const shapes = [C(0, 0, 15), L([0, 30], [0, 15]), L([0, -15], [0, -30]), L([0, 9], [0, -8]), P([[0, -10], [-4, -3], [4, -3]])];
    if (wave === 'pulse') shapes.push(T(-22, 0, '⎍', 8));
    else if (wave === 'sin') shapes.push(T(-22, 0, '~', 9));
    return finish({ shapes, pins: [pin('PLUS', 0, 30, 'inout', 'top'), pin('MINUS', 0, -30, 'inout', 'bottom')],
      labels: [{ kind: 'name', x: 19, y: 10, anchor: 'start' }, { kind: 'params', x: 19, y: -2, anchor: 'start' }] });
  }

  // 4-terminal controlled source: output PLUS/MINUS on the right, control NC+/NC- on the left
  function controlled(kind) {
    const shapes = [P([[20, 15], [32, 0], [20, -15], [8, 0]], false), L([20, 30], [20, 15]), L([20, -15], [20, -30]),
      L([-20, 30], [-10, 30], [-10, 10]), L([-20, -30], [-10, -30], [-10, -10]), T(-14, 4, '+', 7), T(-14, -8, '−', 7)];
    if (kind === 'v') shapes.push(T(20, 3, '+', 7), T(20, -9, '−', 7));
    else shapes.push(L([20, 8], [20, -6]), P([[20, -9], [17, -3], [23, -3]]));
    return finish({ shapes, pins: [pin('PLUS', 20, 30, 'inout', 'top'), pin('MINUS', 20, -30, 'inout', 'bottom'),
      pin('NCP', -20, 30, 'in', 'left'), pin('NCM', -20, -30, 'in', 'left')],
    labels: [{ kind: 'name', x: 36, y: 10, anchor: 'start' }, { kind: 'params', x: 36, y: -2, anchor: 'start' }] });
  }
  // 2-terminal current-controlled source (controlling source named in a parameter)
  function ccontrolled(kind) {
    const shapes = [P([[0, 15], [12, 0], [0, -15], [-12, 0]], false), L([0, 30], [0, 15]), L([0, -15], [0, -30])];
    if (kind === 'v') shapes.push(T(0, 3, '+', 7), T(0, -9, '−', 7));
    else shapes.push(L([0, 8], [0, -6]), P([[0, -9], [-3, -3], [3, -3]]));
    return finish({ shapes, pins: [pin('PLUS', 0, 30, 'inout', 'top'), pin('MINUS', 0, -30, 'inout', 'bottom')],
      labels: [{ kind: 'name', x: 16, y: 10, anchor: 'start' }, { kind: 'params', x: 16, y: -2, anchor: 'start' }] });
  }

  function ground() {
    return finish({ shapes: [L([0, 0], [0, -10]), P([[-10, -10], [10, -10], [0, -20]], false)], pins: [pin('gnd!', 0, 0, 'inout', 'top')], labels: [] });
  }
  function supply() {
    return finish({ shapes: [L([0, 0], [0, 10]), L([-10, 10], [10, 10])], pins: [pin('vdd!', 0, 0, 'inout', 'bottom')],
      labels: [{ kind: 'net', x: 0, y: 14, anchor: 'middle' }] });
  }
  function noconn() {
    return finish({ shapes: [L([-4, -4], [4, 4]), L([-4, 4], [4, -4])], pins: [pin('NC', 0, 0, 'inout')], labels: [] });
  }
  function iprobe() {
    return finish({ shapes: [L([-20, 0], [-8, 0]), C(0, 0, 8), L([8, 0], [20, 0]), L([-4, 0], [4, 0]), P([[5, 0], [1, 3], [1, -3]])],
      pins: [pin('PLUS', -20, 0, 'inout', 'left'), pin('MINUS', 20, 0, 'inout', 'right')],
      labels: [{ kind: 'name', x: 0, y: 12, anchor: 'middle' }] });
  }
  // hierarchical net connection: a tag that points into the cell named by its path parameter
  function hiernet() {
    return finish({ shapes: [L([0, 0], [10, 0]), P([[10, 0], [17, 7], [50, 7], [50, -7], [17, -7]], false), T(33, -2.5, 'hier', 6.5)],
      pins: [pin('P', 0, 0, 'inout', 'left')],
      labels: [{ kind: 'name', x: 12, y: 12, anchor: 'start' }, { kind: 'params', x: 12, y: -18, anchor: 'start' }] });
  }
  // A/D and D/A bridges: a box with the conversion, analog pin A and digital pin D (dashed lead)
  function bridge(a2d) {
    const ax = a2d ? -30 : 30, dx = a2d ? 30 : -30;
    const shapes = [R(-16, -10, 16, 10), L([ax, 0], [a2d ? -16 : 16, 0]), L([dx, 0], [dx + (a2d ? -4 : 4), 0]), L([dx + (a2d ? -7 : 7), 0], [a2d ? 16 : -16, 0]),
      T(0, 0, a2d ? 'A→D' : 'D→A', 6.5)];
    return finish({ shapes, pins: [pin(a2d ? 'A' : 'D', -30, 0, 'in', 'left'), pin(a2d ? 'D' : 'A', 30, 0, 'out', 'right')],
      labels: [{ kind: 'name', x: -16, y: 16, anchor: 'start' }, { kind: 'params', x: -16, y: -18, anchor: 'start' }] });
  }

  function switchSym() {
    return finish({ shapes: [L([0, 30], [0, 10]), L([0, 10], [8, -8]), L([0, -10], [0, -30]), L([-20, 30], [-12, 30], [-12, 6]), L([-20, -30], [-12, -30], [-12, -6]), R(-16, -6, -8, 6)],
      pins: [pin('P', 0, 30, 'inout', 'top'), pin('M', 0, -30, 'inout', 'bottom'), pin('NCP', -20, 30, 'in', 'left'), pin('NCM', -20, -30, 'in', 'left')],
      labels: [{ kind: 'name', x: 12, y: 10, anchor: 'start' }, { kind: 'params', x: 12, y: -2, anchor: 'start' }] });
  }

  // ---------------------------------------------------------------- Box symbols for cells

  const SUPPLY_RE = /^(vdd|vcc|avdd|dvdd|vddio|vdda|vddd|vpwr|vpb|vdd[0-9a-z_]*|v?cc[0-9]*|pwr|vdd!)$/i;
  const GROUND_RE = /^(vss|gnd|agnd|dgnd|avss|dvss|vgnd|vnb|vss[0-9a-z_]*|gnd[0-9a-z_]*|0|gnd!)$/i;

  // pins: [{ name, dir }] ; options: { title, sides: { name: 'left'|'right'|'top'|'bottom' } }
  function boxSymbol(pins, { title = '', sides = null, minWidth = 60 } = {}) {
    const left = [], right = [], top = [], bottom = [];
    for (const p of pins) {
      const side = (sides && sides[p.name]) || (SUPPLY_RE.test(p.name) ? 'top' : GROUND_RE.test(p.name) ? 'bottom'
        : p.dir === 'out' ? 'right' : p.dir === 'in' ? 'left' : (left.length <= right.length ? 'left' : 'right'));
      ({ left, right, top, bottom })[side].push(p);
    }
    const charW = 5;
    const maxName = (arr) => arr.reduce((m, p) => Math.max(m, p.name.length), 0);
    const nRows = Math.max(left.length, right.length, 1);
    const height = Math.max(40, nRows * 20 + 20);
    const sideText = (maxName(left) + maxName(right)) * charW + 24;
    // pins on the top and bottom edges are 40 apart, so that the net names at their ends fit
    const topSpan = Math.max(top.length, bottom.length) * 40 + 20;
    let width = Math.max(minWidth, sideText, topSpan, title.length * 6 + 16);
    width = Math.ceil(width / 20) * 20;
    const x1 = -width / 2, x2 = width / 2, y2 = height / 2, y1 = -height / 2;
    const shapes = [R(x1, y1, x2, y2)];
    const out = [];
    const rowY = (i, n) => y2 - 20 - i * 20 + ((nRows - n) % 2 ? 0 : 0);
    left.forEach((p, i) => {
      const y = Geom.snap(rowY(i, left.length), 10);
      shapes.push(L([x1 - 20, y], [x1, y]), T(x1 + 4, y, p.name, 7, 'start'));
      out.push(pin(p.name, x1 - 20, y, p.dir || 'in', 'left'));
    });
    right.forEach((p, i) => {
      const y = Geom.snap(rowY(i, right.length), 10);
      shapes.push(L([x2, y], [x2 + 20, y]), T(x2 - 4, y, p.name, 7, 'end'));
      out.push(pin(p.name, x2 + 20, y, p.dir || 'out', 'right'));
    });
    const hpos = (i, n) => Geom.snap(-((n - 1) * 40) / 2 + i * 40, 10);
    top.forEach((p, i) => {
      const x = hpos(i, top.length);
      shapes.push(L([x, y2], [x, y2 + 20]), { t: 'text', x, y: y2 - 8, text: p.name, size: 6, anchor: 'middle' });
      out.push(pin(p.name, x, y2 + 20, p.dir || 'inout', 'top'));
    });
    bottom.forEach((p, i) => {
      const x = hpos(i, bottom.length);
      shapes.push(L([x, y1], [x, y1 - 20]), { t: 'text', x, y: y1 + 8, text: p.name, size: 6, anchor: 'middle' });
      out.push(pin(p.name, x, y1 - 20, p.dir || 'inout', 'bottom'));
    });
    return finish({ shapes, pins: out, labels: [{ kind: 'name', x: x1, y: y2 + 8, anchor: 'start' }, { kind: 'cell', x: 0, y: 0, anchor: 'middle', title }] });
  }

  const BUILTIN = {
    nmos4: () => mos(false), pmos4: () => mos(true), nmos4hv: () => mos(false, { mark: 'HV' }), pmos4hv: () => mos(true, { mark: 'HV' }),
    res2: () => resistor(2), res3: () => resistor(3), cap2: capacitor, ind2: inductor, mutual, diode2: diode,
    ind2b: () => inductorPdk(false), ind3: () => inductorPdk(true), varactor4: varactor,
    npn3: () => bjt(false), pnp3: () => bjt(true), npn4: () => bjt(false, true), pnp4: () => bjt(true, true),
    vdc: () => vsource('dc'), vpulse: () => vsource('pulse'), vsin: () => vsource('sin'), vpwl: () => vsource('pwl'), vac: () => vsource('ac'), port,
    idc: () => isource('dc'), ipulse: () => isource('pulse'), isin: () => isource('sin'),
    vcvs: () => controlled('v'), vccs: () => controlled('i'), ccvs: () => ccontrolled('v'), cccs: () => ccontrolled('i'),
    gnd: ground, vdd: supply, noconn, iprobe, hiernet, sw: switchSym, a2d: () => bridge(true), d2a: () => bridge(false),
  };
  const cache = new Map();
  function builtin(name) {
    if (!cache.has(name)) cache.set(name, BUILTIN[name] ? BUILTIN[name]() : boxSymbol([{ name: 'A', dir: 'inout' }], { title: name }));
    return cache.get(name);
  }

  return { builtin, boxSymbol, finish, SUPPLY_RE, GROUND_RE };
})();

if (typeof module !== 'undefined') module.exports = { Symbols };
