// Builds demo libraries through the app's database API (runs in a page that loads db.js, tech.js, symbols.js).
// ICDDemo.build(dir) creates <dir>/icd.json with libraries demo_sky (sky130A) and demo_ihp (ihp-sg13g2), each with
// an inverter (schematic + symbol) and a testbench inv_tb; demo_ihp also the LNA testbenches lna_tb and lna_tb_rev.
/* global Workspace, Symbols */
window.ICDDemo = {
  inverter(tech) {
    const lib = tech === 'sky130A' ? 'sky130_fd_pr' : 'sg13g2_pr';
    const n = tech === 'sky130A' ? 'nfet_01v8' : 'sg13_lv_nmos';
    const p = tech === 'sky130A' ? 'pfet_01v8' : 'sg13_lv_pmos';
    const np = tech === 'sky130A' ? { w: '1', l: '0.15', nf: '1', m: '1' } : { w: '1u', l: '0.13u', ng: '1', m: '1' };
    const pp = tech === 'sky130A' ? { w: '2', l: '0.15', nf: '1', m: '1' } : { w: '2u', l: '0.13u', ng: '1', m: '1' };
    // nmos at (0,-40): D (10,-10) G (-30,-40) S (10,-70) B (20,-40); pmos at (0,40): S (10,70) G (-30,40) D (10,10) B (20,40)
    return {
      instances: [
        { id: 'iMN', name: 'M0', lib, cell: n, view: 'symbol', x: 0, y: -40, orient: 'R0', params: np },
        { id: 'iMP', name: 'M1', lib, cell: p, view: 'symbol', x: 0, y: 40, orient: 'R0', params: pp },
      ],
      wires: [
        { id: 'w1', pts: [[10, 10], [10, -10]] },
        { id: 'w2', pts: [[-30, 40], [-30, -40]] },
        { id: 'w3', pts: [[-60, 0], [-30, 0]] },
        { id: 'w4', pts: [[10, 0], [60, 0]] },
        { id: 'w5', pts: [[10, 70], [10, 90]] },
        { id: 'w6', pts: [[10, -70], [10, -90]] },
        { id: 'w7', pts: [[20, 40], [80, 40]] },
        { id: 'w8', pts: [[20, -40], [80, -40]] },
      ],
      pins: [
        { id: 'p1', name: 'in', dir: 'in', x: -60, y: 0, orient: 'R0' },
        { id: 'p2', name: 'out', dir: 'out', x: 60, y: 0, orient: 'R0' },
        { id: 'p3', name: 'vdd', dir: 'inout', x: 10, y: 90, orient: 'R90' },
        { id: 'p4', name: 'vss', dir: 'inout', x: 10, y: -90, orient: 'R270' },
      ],
      labels: [{ id: 'l1', text: 'vdd', x: 80, y: 40 }, { id: 'l2', text: 'vss', x: 80, y: -40 }],
      notes: [{ id: 'n1', text: 'CMOS inverter', x: -60, y: 110, size: 8 }],
    };
  },
  symbolFor(pins, cell) {
    const s = Symbols.boxSymbol(pins, { title: cell });
    let k = 0;
    return { shapes: s.shapes.map((x) => ({ id: 's' + k++, ...x })), pins: s.pins.map((x) => ({ id: 'p' + k++, ...x })), labels: s.labels.map((x) => ({ id: 'b' + k++, kind: x.kind, x: x.x, y: x.y, anchor: x.anchor })) };
  },
  // testbench: labels at the pins of the inverter symbol connect it
  testbench(ws, lib, vdd) {
    const sym = ws.symbol(lib, 'inv');
    const labels = [];
    const tx = 0, ty = 0;
    for (const p of sym.pins) labels.push({ id: 'lb_' + p.name, text: p.name === 'vss' ? 'gnd!' : p.name, x: tx + p.x, y: ty + p.y });
    return {
      instances: [
        { id: 'iX', name: 'I0', lib, cell: 'inv', view: 'symbol', x: tx, y: ty, orient: 'R0', params: {} },
        { id: 'iV', name: 'V0', lib: 'analogLib', cell: 'vdc', view: 'symbol', x: -200, y: 0, orient: 'R0', params: { dc: 'vdd', acm: '0', acp: '0' } },
        { id: 'iG1', name: 'gnd0', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: -200, y: -30, orient: 'R0', params: {} },
        { id: 'iP', name: 'V1', lib: 'analogLib', cell: 'vpulse', view: 'symbol', x: -120, y: 0, orient: 'R0',
          params: { v1: '0', v2: 'vdd', td: '1n', tr: '100p', tf: '100p', pw: '5n', per: '10n', dc: '', acm: '0' } },
        { id: 'iG2', name: 'gnd1', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: -120, y: -30, orient: 'R0', params: {} },
        { id: 'iC', name: 'C0', lib: 'analogLib', cell: 'cap', view: 'symbol', x: 160, y: 0, orient: 'R0', params: { c: '20f', ic: '' } },
        { id: 'iG3', name: 'gnd2', lib: 'analogLib', cell: 'gnd', view: 'symbol', x: 160, y: -30, orient: 'R0', params: {} },
      ],
      wires: [],
      pins: [],
      labels: [...labels, { id: 'lv', text: 'vdd', x: -200, y: 30 }, { id: 'lp', text: 'in', x: -120, y: 30 }, { id: 'lc', text: 'out', x: 160, y: 30 }],
      notes: [{ id: 'n1', text: `inverter testbench, vdd = ${vdd} V`, x: -220, y: 80, size: 8 }],
    };
  },
  // IHP LNA testbench (lna_tb), drawn as the textbook common-source stage: RF port P1 (50 Ω) on the left, DC block C1
  // to the gate, the gate bias VG (design variable vgs) through the ideal choke L1, the transistor M0 (20 µm), the drain
  // fed from vdd through the ideal choke LD, DC block C2 to the output port P2 (50 Ω) on the right. ports: the port
  // numbers of P1 and P2 ([1, 2]; lna_tb_rev numbers them the other way round)
  lnaTestbench(ports = [1, 2]) {
    const A = (id, name, cell, x, y, params, orient = 'R0') => ({ id, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient, params });
    const G = (id, x, y) => A(id, id, 'gnd', x, y, {});
    return {
      instances: [
        A('iP1', 'P1', 'port', 0, -30, { num: String(ports[0]), z0: '50', dc: '0', acm: '1' }), G('gnd0', 0, -60),
        A('iC1', 'C1', 'cap', 90, 0, { c: '10p', ic: '' }, 'R90'),
        A('iL1', 'L1', 'ind', 140, 50, { l: '1u', ic: '' }),
        { id: 'iM0', name: 'M0', lib: 'sg13g2_pr', cell: 'sg13_lv_nmos', view: 'symbol', x: 200, y: 0, orient: 'R0', params: { w: '20u', l: '0.13u', ng: '4', m: '1' } },
        G('gnd1', 210, -50),
        A('iLD', 'LD', 'ind', 210, 70, { l: '1u', ic: '' }),
        A('iC2', 'C2', 'cap', 270, 30, { c: '10p', ic: '' }, 'R90'),
        A('iP2', 'P2', 'port', 360, 0, { num: String(ports[1]), z0: '50', dc: '0', acm: '0' }), G('gnd2', 360, -30),
        A('iVDD', 'VDD', 'vdc', -120, 120, { dc: 'vdd', acm: '0', acp: '0' }), G('gnd3', -120, 90),
        A('iVG', 'VG', 'vdc', -40, 120, { dc: 'vgs', acm: '0', acp: '0' }), G('gnd4', -40, 90),
      ],
      wires: [
        { id: 'w1', pts: [[0, 0], [60, 0]] }, { id: 'w2', pts: [[120, 0], [170, 0]] }, { id: 'w3', pts: [[140, 20], [140, 0]] },
        { id: 'w4', pts: [[210, 40], [210, 30], [240, 30]] }, { id: 'w5', pts: [[300, 30], [360, 30]] },
        { id: 'w6', pts: [[210, -30], [210, -50]] }, { id: 'w7', pts: [[220, 0], [230, 0], [230, -40], [210, -40]] },
      ],
      pins: [],
      labels: [{ id: 'l1', text: 'in', x: 30, y: 0 }, { id: 'l2', text: 'g', x: 150, y: 0 }, { id: 'l3', text: 'vg', x: 140, y: 80 }, { id: 'l4', text: 'vdd', x: 210, y: 100 },
        { id: 'l5', text: 'd', x: 225, y: 30 }, { id: 'l6', text: 'out', x: 330, y: 30 }, { id: 'l7', text: 'vdd', x: -120, y: 150 }, { id: 'l8', text: 'vg', x: -40, y: 150 }],
      notes: [{ id: 'n1', text: 'common-source LNA testbench: RF ports P1 (input) and P2 (output), gate bias vgs through L1, drain feed LD', x: -140, y: 190, size: 8 }],
    };
  },
  build(dir) {
    const ws = Workspace.create(dir);
    for (const [lib, tech, vdd] of [['demo_sky', 'sky130A', 1.8], ['demo_ihp', 'ihp-sg13g2', 1.2]]) {
      if (!ws.lib(lib)) ws.createLib(lib, tech, dir + '/' + lib);
      const sch = this.inverter(tech);
      ws.createCell(lib, 'inv');
      ws.write(lib, 'inv', 'schematic', 'schematic', sch);
      ws.write(lib, 'inv', 'symbol', 'symbol', this.symbolFor(sch.pins.map((p) => ({ name: p.name, dir: p.dir })), 'inv'));
      ws.createCell(lib, 'inv_tb');
      ws.write(lib, 'inv_tb', 'schematic', 'schematic', this.testbench(ws, lib, vdd));
      if (tech === 'ihp-sg13g2') {
        ws.createCell(lib, 'lna_tb');
        ws.write(lib, 'lna_tb', 'schematic', 'schematic', this.lnaTestbench([1, 2]));
        ws.createCell(lib, 'lna_tb_rev');
        ws.write(lib, 'lna_tb_rev', 'schematic', 'schematic', this.lnaTestbench([2, 1]));
      }
    }
    return ws;
  },
  // ---------------------------------------------------------------- the analysis examples (tests/t_examples.js)
  // Rail-to-rail-input folded-cascode OTA on IHP SG13G2 (VDD 1.2 V), sized from gm/Id lookup tables by
  // tests/size_r2r_ota.py (GMIDTool): device name -> [type, W (um), L (um), fingers]. Core: NMOS pair M1n,M2n on the
  // cascoded tail M0n/M0nc, PMOS pair M1p,M2p (bulk on its source) on M0p/M0pc, top folding sources M3,M4 with the
  // PMOS cascodes M5,M6, the wide-swing mirror M9,M10 (gates on node x) with the NMOS cascodes M7,M8. Bias network from
  // one reference current into pin iref: the root leg MB1/MB2 (copy of the NMOS tail), NMOS feeders MB3..MB10 (copies of
  // the root leg), the PMOS legs MB11/MB12 (copy of M3/M5) and MB13/MB14 (copy of the PMOS tail), PMOS feeders
  // MB15..MB18, and four Sooch legs (a diode matched to the cascode on a triode device) for the cascode lines.
  otaSizes: {
    M0n: ['n', 10.6, 1, 2], M0nc: ['n', 13.05, 0.5, 2], M1n: ['n', 20.205, 2, 3], M2n: ['n', 20.205, 2, 3],
    M0p: ['p', 35.5, 1, 4], M0pc: ['p', 39.4, 0.5, 4], M1p: ['p', 32.44, 1, 4], M2p: ['p', 32.44, 1, 4],
    M3: ['p', 47.55, 2, 5], M4: ['p', 47.55, 2, 5], M5: ['p', 18.9, 1, 2], M6: ['p', 18.9, 1, 2],
    M7: ['n', 28.905, 2, 3], M8: ['n', 28.905, 2, 3], M9: ['n', 3.35, 2, 1], M10: ['n', 3.35, 2, 1],
    MB1: ['n', 5.3, 1, 1], MB2: ['n', 6.55, 0.5, 1], MB3: ['n', 5.3, 1, 1], MB4: ['n', 6.55, 0.5, 1], MB5: ['n', 5.3, 1, 1],
    MB6: ['n', 6.55, 0.5, 1], MB7: ['n', 5.3, 1, 1], MB8: ['n', 6.55, 0.5, 1], MB9: ['n', 5.3, 1, 1], MB10: ['n', 6.55, 0.5, 1],
    MB11: ['p', 15.85, 2, 2], MB12: ['p', 9.95, 1, 1], MB13: ['p', 17.75, 1, 2], MB14: ['p', 19.7, 0.5, 2],
    MB15: ['p', 15.85, 2, 2], MB16: ['p', 9.95, 1, 1], MB17: ['p', 15.85, 2, 2], MB18: ['p', 9.95, 1, 1],
    MB19: ['n', 14.35, 2, 2], MB20: ['n', 0.65, 2, 1], MB21: ['n', 6.35, 0.5, 1], MB22: ['n', 0.85, 1, 1],
    MB23: ['p', 9.5, 1, 1], MB24: ['p', 2.25, 2, 1], MB25: ['p', 18.65, 0.5, 2], MB26: ['p', 3.15, 1, 1],
  },
  // the OTA schematic, drawn like the textbook figure: VDD rail on top, VSS rail at the bottom; on the left the bias
  // network, one column per leg in the order of the lines they generate; in the middle the input stage (the cascoded
  // tails, the PMOS pair above the NMOS pair); on the right the two folded-cascode branches side by side, the mirror
  // branch M3-M5-M7-M9 (mirrored, gates to the right) and the output branch M4-M6-M8-M10 (gates to the left), with the
  // wide-swing mirror wire (node x) between them, the output on the far right. Device rows: PMOS at 270 (source on the
  // rail) and 150, NMOS at -150 and -270 (source on the rail), the pairs at +50 (PMOS) and -50 (NMOS). Every bias line is
  // one wire: a horizontal rail in the gap between the device rows (PMOS lines at 190-230, NMOS lines at -190 to -230)
  // with vertical taps to the gates, and a riser from the leg that generates it (its diode or Sooch node); the line's
  // name is a label on that riser. Unnamed nets (inside the legs and tails) keep their automatic names: the netlister
  // numbers them by their lowest point, which the rows fix.
  otaSchematic() {
    const S = this.otaSizes;
    const inst = [], wires = [], labels = [], pins = [];
    let k = 0;
    const W = (...pts) => wires.push({ id: 'w' + k++, pts });
    const Lb = (text, x, y, anchor = 'start') => labels.push({ id: 'l' + k++, text, x, y, anchor });
    // a transistor at (x, y); pin positions by orientation (MY: gate on the right)
    const M = (name, x, y, orient = 'R0') => {
      const [t, w, l, ng] = S[name];
      inst.push({ id: 'i' + name, name, lib: 'sg13g2_pr', cell: t === 'n' ? 'sg13_lv_nmos' : 'sg13_lv_pmos', view: 'symbol', x, y, orient,
        params: { w: `${w}u`, l: `${l}u`, ng: String(ng), m: '1' } });
      const sx = orient === 'MY' ? -1 : 1, top = t === 'n' ? 'D' : 'S', bot = t === 'n' ? 'S' : 'D';
      return { [top]: [x + 10 * sx, y + 30], [bot]: [x + 10 * sx, y - 30], G: [x - 30 * sx, y], B: [x + 20 * sx, y], sx };
    };
    const VDD = 340, VSS = -340, X0 = -2560;
    // the bias rails: y of each line, and the x of everything that ends on it (taps, risers): drawn at the end
    const TY = { vbp: 230, vbpt: 220, vbpc: 200, vbptc: 190, vbnc: -190, vbn2: -200, iref: -230 };
    const TX = Object.fromEntries(Object.keys(TY).map((n) => [n, []]));
    const tap = (m, net) => { W(m.G, [m.G[0], TY[net]]); TX[net].push(m.G[0]); };
    // a four-device column between the rails: [P1 at 270, P2 at 150, N2 at -150, N1 at -270] (null: none), each with the
    // bias line of its gate; mid: the line generated at the node between P2 and N2 (a riser left of the column to its
    // rail, named there), null: that node not drawn; split: the y where the P1-P2 node takes a route (a vertex there)
    const column = (x, devs, mid, orient = 'R0', split = null) => {
      const [p1, p2, n2, n1] = devs.map((d, i) => (d ? M(d[0], x, [270, 150, -150, -270][i], orient) : null));
      devs.forEach((d, i) => { if (d) tap([p1, p2, n2, n1][i], d[1]); });
      const px = (p1 || n1).S[0];
      if (p1) { W([px, VDD], p1.S); if (split) { W(p1.D, [px, split]); W([px, split], p2.S); } else W(p1.D, p2.S); W([p1.B[0], VDD], p2.B); }
      if (n1) { W(n1.S, [px, VSS]); W(n2.S, n1.D); W(n2.B, [n1.B[0], VSS]); }
      if (mid) {
        W(p2.D, [px, 0]); W([px, 0], n2.D);
        const rx = x - 50, up = TY[mid] > 0;
        W([px, 0], [rx, 0], [rx, TY[mid]]); TX[mid].push(rx);
        Lb(mid, rx, up ? 60 : -60, 'end');
      }
      return { p1, p2, n2, n1, px };
    };
    // ---- bias network: the root leg (iref) and six legs, 200 apart
    const bx = (i) => -2450 + 200 * i;
    const root = column(bx(0), [null, null, ['MB2', 'vbnc'], ['MB1', 'iref']], null);
    W(root.n2.D, [root.px, 60]);
    pins.push({ id: 'pIref', name: 'iref', dir: 'in', x: root.px, y: 60, orient: 'R90' });
    W([root.px, -60], [bx(0) - 50, -60], [bx(0) - 50, TY.iref]); TX.iref.push(bx(0) - 50);    // MB1's gate on its cascode's drain
    column(bx(1), [['MB11', 'vbp'], ['MB12', 'vbpc'], ['MB4', 'vbnc'], ['MB3', 'iref']], 'vbp');
    column(bx(2), [['MB13', 'vbpt'], ['MB14', 'vbptc'], ['MB6', 'vbnc'], ['MB5', 'iref']], 'vbpt');
    column(bx(3), [['MB24', 'vbpc'], ['MB23', 'vbpc'], ['MB8', 'vbnc'], ['MB7', 'iref']], 'vbpc');
    column(bx(4), [['MB26', 'vbptc'], ['MB25', 'vbptc'], ['MB10', 'vbnc'], ['MB9', 'iref']], 'vbptc');
    column(bx(5), [['MB15', 'vbp'], ['MB16', 'vbpc'], ['MB19', 'vbn2'], ['MB20', 'vbn2']], 'vbn2');
    column(bx(6), [['MB17', 'vbp'], ['MB18', 'vbpc'], ['MB21', 'vbnc'], ['MB22', 'vbnc']], 'vbnc');
    // ---- the two folded-cascode branches side by side: mirror branch at XL (mirrored), output branch at XR
    const XL = -200, XR = 0, XM = (XL + XR) / 2;
    const Ls = column(XL, [['M3', 'vbp'], ['M5', 'vbpc'], ['M7', 'vbn2'], null], null, 'MY', 220);
    const Rs = column(XR, [['M4', 'vbp'], ['M6', 'vbpc'], ['M8', 'vbn2'], null], null, 'R0', 210);
    const m9 = M('M9', XL, -270, 'MY'), m10 = M('M10', XR, -270);
    // the folding nodes b1, b2 have a vertex at -220 and -210, where the PMOS pair's drains arrive
    for (const [st, m, by] of [[Ls, m9, -220], [Rs, m10, -210]]) {
      W(st.p2.D, [st.px, 0]); W([st.px, 0], st.n2.D);
      W(st.n2.S, [st.px, by]); W([st.px, by], m.D); W(m.S, [st.px, VSS]); W(st.n2.B, [m.B[0], VSS]);
    }
    // the wide-swing mirror: M9 and M10 gates joined, up to node x (drain of M7)
    W(m9.G, m10.G); W([Ls.px, 0], [XM, 0], [XM, -270]);
    Lb('x', XM, 0);
    W([Rs.px, 0], [XR + 200, 0]);
    pins.push({ id: 'pOut', name: 'out', dir: 'out', x: XR + 200, y: 0, orient: 'R0' });
    // ---- input stage: the cascoded tails at XT, the pairs to their right (M1p, M1n, M2p, M2n)
    const XT = -1000;
    const tp = column(XT, [['M0p', 'vbpt'], ['M0pc', 'vbptc'], ['M0nc', 'vbnc'], ['M0n', 'iref']], null);
    const m1p = M('M1p', -800, 50), m2p = M('M2p', -520, 50), m1n = M('M1n', -700, -50), m2n = M('M2n', -420, -50);
    W(tp.p2.D, [tp.px, 100]); W([tp.px, 100], [m2p.S[0], 100]); W(m1p.S, [m1p.S[0], 100]); W(m2p.S, [m2p.S[0], 100]);
    W(tp.n2.D, [tp.px, -100]); W([tp.px, -100], [m2n.S[0], -100]); W(m1n.S, [m1n.S[0], -100]); W(m2n.S, [m2n.S[0], -100]);
    Lb('sp', tp.px, 100); Lb('sn', tp.px, -100);
    for (const m of [m1p, m2p]) W(m.B, [m.B[0], 80], m.S);       // PMOS pair: bulk on its source (own n-well)
    for (const m of [m1n, m2n]) { W(m.B, [m.B[0], m.B[1] - 25]); Lb('vss', m.B[0], m.B[1] - 25); }
    // pair drains to the folding nodes on separate tracks: NMOS up to t1 (220) and t2 (210), PMOS down to b1 (-220)
    // and b2 (-210)
    W(m1n.D, [m1n.D[0], 220], [Ls.px, 220]); W(m2n.D, [m2n.D[0], 210], [Rs.px, 210]);
    W(m1p.D, [m1p.D[0], -220], [Ls.px, -220]); W(m2p.D, [m2p.D[0], -210], [Rs.px, -210]);
    Lb('t1', Ls.px, 220, 'end'); Lb('t2', Rs.px, 210); Lb('b1', Ls.px, -220, 'end'); Lb('b2', Rs.px, -210);
    // inputs: inp to M1p and M1n, inn to M2p and M2n (the pins on the vertical input wires)
    for (const [mp, mn, name] of [[m1p, m1n, 'inp'], [m2p, m2n, 'inn']]) {
      const vx = mp.G[0] - 10;
      W(mp.G, [vx, mp.G[1]], [vx, mn.G[1]], mn.G);
      pins.push({ id: 'p' + name, name, dir: 'in', x: vx, y: 0, orient: 'R180' });
    }
    // the bias rails, from their first to their last connection; the root leg's riser names iref through the pin
    for (const [net, xs] of Object.entries(TX)) W([Math.min(...xs), TY[net]], [Math.max(...xs), TY[net]]);
    // supply rails with the pins at their left ends
    W([X0, VDD], [Rs.p1.B[0], VDD]); W([X0, VSS], [m10.B[0], VSS]);
    pins.push({ id: 'pVdd', name: 'vdd', dir: 'inout', x: X0, y: VDD, orient: 'R180' }, { id: 'pVss', name: 'vss', dir: 'inout', x: X0, y: VSS, orient: 'R180' });
    const notes = [{ id: 'n1', text: 'Rail-to-rail-input folded-cascode OTA: NMOS and PMOS pairs on cascoded tails, wide-swing cascode mirror load, cascode bias network from iref', x: X0, y: 420, size: 8 }];
    return { instances: inst, wires, pins, labels, notes };
  },
  // the OTA symbol: a triangle with + (inp) and - (inn) on the left, out at the tip, vdd on top, vss and iref below
  otaSymbol() {
    let k = 0;
    const id = () => 's' + k++;
    const shapes = [
      { t: 'line', pts: [[-40, 50], [-40, -50], [60, 0], [-40, 50]] },
      { t: 'line', pts: [[-60, 20], [-40, 20]] }, { t: 'line', pts: [[-60, -20], [-40, -20]] }, { t: 'line', pts: [[60, 0], [80, 0]] },
      { t: 'line', pts: [[0, 30], [0, 50]] }, { t: 'line', pts: [[0, -30], [0, -50]] }, { t: 'line', pts: [[20, -20], [20, -50]] },
      { t: 'text', x: -32, y: 20, text: '+', size: 9, anchor: 'start' }, { t: 'text', x: -32, y: -20, text: '−', size: 9, anchor: 'start' },
    ].map((s) => ({ id: id(), ...s }));
    const pins = [['inp', -60, 20, 'in'], ['inn', -60, -20, 'in'], ['out', 80, 0, 'out'], ['vdd', 0, 50, 'inout'], ['vss', 0, -50, 'inout'], ['iref', 20, -50, 'in']]
      .map(([name, x, y, dir]) => ({ id: id(), name, x, y, dir }));
    return { shapes, pins, labels: [{ id: id(), kind: 'name', x: 10, y: 34, anchor: 'start' }, { id: id(), kind: 'cell', x: -44, y: -66, anchor: 'end' }] };
  },
  // testbenches of the OTA (supplies, reference current, load); fb: 'buffer' (out to inn) or 'open' (open loop: the DC
  // operating point held by the feedback LF (1 GH) / CF (1 F); VOS = 0.6 - vcm in the feedback path keeps the output
  // at 0.6 V while vcm moves the input common mode)
  otaTestbench(fb) {
    const A = (id, name, cell, x, y, params, orient = 'R0') => ({ id, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient, params });
    const G = (id, x, y) => A(id, id, 'gnd', x, y, {});
    const inst = [
      { id: 'iX', name: 'X0', lib: 'demo_ihp', cell: 'r2r_fc_ota', view: 'symbol', x: 0, y: 0, orient: 'R0', params: {} },
      A('iVDD', 'VDD', 'vdc', -360, 100, { dc: 'vdd', acm: '0', acp: '0' }), G('gnd0', -360, 70),
      A('iIREF', 'IREF', 'idc', -240, 100, { dc: '5u', acm: '0', acp: '0' }),
      A('iCL', 'CL', 'cap', 200, -40, { c: '2p', ic: '' }), G('gnd2', 200, -70),
      G('gnd3', 0, -70),
    ];
    const wires = [{ id: 'w1', pts: [[80, 0], [200, 0]] }, { id: 'w2', pts: [[200, 0], [200, -10]] }, { id: 'w3', pts: [[200, 0], [fb === 'buffer' ? 240 : 260, 0]] },
      { id: 'w4', pts: [[0, -50], [0, -70]] }, { id: 'w5', pts: [[20, -50], [20, -120], [-240, -120], [-240, 70]] }];
    const labels = [{ id: 'l1', text: 'vdd', x: -360, y: 130 }, { id: 'l2', text: 'vdd', x: -240, y: 130 }, { id: 'l3', text: 'vdd', x: 0, y: 50 },
      { id: 'l4', text: 'out', x: 230, y: 0 }, { id: 'l5', text: 'in', x: -130, y: 20 }, { id: 'l6', text: 'iref', x: -160, y: -120 }];
    let note;
    if (fb === 'buffer') {
      // VIN below the circuit: the PWL text of its parameters runs to the right under the feedback wire
      inst.push(A('iVIN', 'VIN', 'vpwl', -420, -250, { pwl: '0 0.4 1u 0.4 1.002u 0.8 4u 0.8 4.002u 0.4 7u 0.4 7.002u 0.6 10u 0.6 10.0005u 0.62', dc: 'vcm', acm: '1' }), G('gnd1', -420, -280));
      wires.push({ id: 'w6', pts: [[-420, -220], [-420, 20], [-60, 20]] }, { id: 'w7', pts: [[-60, -20], [-80, -20], [-80, -160], [240, -160], [240, 0]] });
      note = 'unity-gain buffer: out tied to inn, VIN = vcm (DC, AC 1) with large and small steps (PWL), CL = 2 pF, IREF = 5 uA';
    } else {
      inst.push(A('iVIN', 'VIN', 'vdc', -160, -10, { dc: 'vcm', acm: '1', acp: '0' }), G('gnd1', -160, -40),
        A('iLF', 'LF', 'ind', 300, -60, { l: '1g', ic: '' }), A('iVOS', 'VOS', 'vdc', 300, -180, { dc: '0.6-vcm', acm: '0', acp: '0' }),
        A('iCF', 'CF', 'cap', -120, -200, { c: '1', ic: '' }), G('gnd4', -120, -230));
      wires.push({ id: 'w6', pts: [[-160, 20], [-60, 20]] }, { id: 'w7', pts: [[260, 0], [300, 0], [300, -30]] }, { id: 'w8', pts: [[300, -90], [300, -150]] },
        { id: 'w9', pts: [[300, -210], [300, -240], [-80, -240], [-80, -20], [-60, -20]] }, { id: 'w10', pts: [[-120, -170], [-120, -150], [-80, -150]] });
      labels.push({ id: 'l7', text: 'inn', x: -80, y: -60 }, { id: 'l8', text: 'fb', x: 300, y: -120 });
      note = 'open loop: LF (1 GH) and CF (1 F) hold the DC operating point, VOS = 0.6 - vcm keeps out at 0.6 V, CL = 2 pF, IREF = 5 uA';
    }
    return { instances: inst, wires, pins: [], labels, notes: [{ id: 'n1', text: note, x: -380, y: 200, size: 8 }] };
  },
  // the pole-zero example: a common-source stage (RD 12 kOhm, sg13_lv_nmos 10 um / 0.5 um at VGS = vin = 0.35 V, CL
  // 0.5 pF), drawn like the textbook circuit (ngspice-47's pole-zero search returns spurious poles on the OTA testbenches)
  csTestbench() {
    const A = (id, name, cell, x, y, params, orient = 'R0') => ({ id, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient, params });
    const G = (id, x, y) => A(id, id, 'gnd', x, y, {});
    return {
      instances: [
        { id: 'iM0', name: 'M0', lib: 'sg13g2_pr', cell: 'sg13_lv_nmos', view: 'symbol', x: 0, y: 30, orient: 'R0', params: { w: '10u', l: '0.5u', ng: '1', m: '1' } },
        A('iRD', 'RD', 'res', 10, 90, { r: '12k' }), A('iCL', 'CL', 'cap', 100, 30, { c: '0.5p', ic: '' }), G('gnd0', 10, -20), G('gnd1', 100, -20),
        A('iVIN', 'VIN', 'vdc', -100, 0, { dc: 'vin', acm: '1', acp: '0' }), G('gnd2', -100, -30),
        A('iVDD', 'VDD', 'vdc', -200, 0, { dc: 'vdd', acm: '0', acp: '0' }), G('gnd3', -200, -30),
      ],
      wires: [{ id: 'w1', pts: [[10, 60], [100, 60]] }, { id: 'w2', pts: [[100, 60], [140, 60]] }, { id: 'w3', pts: [[10, 0], [10, -20]] },
        { id: 'w4', pts: [[20, 30], [30, 30], [30, 0], [10, 0]] }, { id: 'w5', pts: [[100, 0], [100, -20]] }, { id: 'w6', pts: [[-100, 30], [-30, 30]] },
        { id: 'w7', pts: [[10, 120], [10, 140]] }],
      pins: [],
      labels: [{ id: 'l1', text: 'vdd', x: 10, y: 140 }, { id: 'l2', text: 'out', x: 120, y: 60 }, { id: 'l3', text: 'in', x: -60, y: 30 }, { id: 'l4', text: 'vdd', x: -200, y: 30 }],
      notes: [{ id: 'n1', text: 'common-source stage: RD = 12 kOhm, M0 10 um / 0.5 um, VGS = vin, CL = 0.5 pF', x: -220, y: 180, size: 8 }],
    };
  },
  // the cells of the worked examples, added to demo_ihp of a workspace that build() created: r2r_fc_ota (schematic,
  // symbol), ota_buf_tb, ota_ol_tb, cs_pz_tb
  examples(ws) {
    const lib = 'demo_ihp';
    ws.createCell(lib, 'r2r_fc_ota');
    ws.write(lib, 'r2r_fc_ota', 'schematic', 'schematic', this.otaSchematic());
    ws.write(lib, 'r2r_fc_ota', 'symbol', 'symbol', this.otaSymbol());
    for (const [cell, fb] of [['ota_buf_tb', 'buffer'], ['ota_ol_tb', 'open']]) {
      ws.createCell(lib, cell);
      ws.write(lib, cell, 'schematic', 'schematic', this.otaTestbench(fb));
    }
    ws.createCell(lib, 'cs_pz_tb');
    ws.write(lib, 'cs_pz_tb', 'schematic', 'schematic', this.csTestbench());
    return ws;
  },
};
