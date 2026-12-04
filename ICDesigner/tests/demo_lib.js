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
};
