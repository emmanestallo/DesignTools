// Routed inverter layouts for the demo libraries (database units, nm). Loaded after demo_lib.js.
window.ICDDemo.invLayout = function invLayout(tech) {
  let n = 0;
  const id = () => 'x' + n++;
  if (tech === 'sky130A') {
    const M2 = [69, 20];
    const via = (v, x, y, r90 = false) => ({ id: id(), t: 'via', via: v, x, y, cols: 1, rows: 1, r90 });
    const path = (pts) => ({ id: id(), t: 'path', l: M2, w: 200, pts });
    return {
      dbu: 0.001,
      instances: [
        { id: 'iM0', name: 'M0', lib: 'sky130_fd_pr', cell: 'nfet_01v8', view: 'layout', x: 1000, y: 1495, orient: 'R0', params: { w: '1', l: '0.15', nf: '1', m: '1' } },
        { id: 'iM1', name: 'M1', lib: 'sky130_fd_pr', cell: 'pfet_01v8', view: 'layout', x: 1055, y: 7085, orient: 'R0', params: { w: '2', l: '0.15', nf: '1', m: '1' } },
      ],
      shapes: [
        // gate vias turned (wide, low) to keep 0.14 µm from the drain and source metal; the bottom gate
        // contacts of the Magic devices get a larger met1 pad (theirs is below the 0.083 µm² area rule)
        via('via1', 780, 1495), via('via1', 1220, 1495), via('via1', 1000, 2270, true), via('mcon', 1000, 210), via('via1', 1000, 210),
        via('via1', 835, 7085), via('via1', 1275, 7085), via('via1', 1055, 8405, true), via('mcon', 1055, 5255), via('via1', 1055, 5255),
        { id: id(), t: 'rect', l: [68, 20], b: [855, 545, 1145, 835] }, { id: id(), t: 'rect', l: [68, 20], b: [910, 5590, 1200, 5880] },
        path([[780, 1495], [-500, 1495], [-500, 7085], [835, 7085]]),       // drains
        path([[1000, 2270], [2500, 2270], [2500, 8405], [1055, 8405]]),     // gates
        path([[1220, 1495], [1220, 210], [1000, 210]]),                     // nmos source + bulk
        path([[1275, 7085], [1275, 5255], [1055, 5255]]),                   // pmos source + bulk
      ],
      pins: [
        { id: 'p1', name: 'in', metal: 'met2', dir: 'in', b: [2400, 5000, 2600, 5400] },
        { id: 'p2', name: 'out', metal: 'met2', dir: 'out', b: [-600, 4000, -400, 4400] },
        { id: 'p3', name: 'vss', metal: 'met2', dir: 'inout', b: [1050, 110, 1170, 310] },
        { id: 'p4', name: 'vdd', metal: 'met2', dir: 'inout', b: [1100, 5155, 1230, 5355] },
      ],
    };
  }
  const M1 = [8, 0], M2 = [10, 0], GP = [5, 0], NW = [31, 0];
  const via = (v, x, y) => ({ id: id(), t: 'via', via: v, x, y, cols: 1, rows: 1 });
  const rect = (l, b) => ({ id: id(), t: 'rect', l, b });
  const path = (l, w, pts) => ({ id: id(), t: 'path', l, w, pts });
  return {
    dbu: 0.001,
    instances: [
      { id: 'iM0', name: 'M0', lib: 'sg13g2_pr', cell: 'sg13_lv_nmos', view: 'layout', x: 0, y: 0, orient: 'R0', params: { w: '1u', l: '0.13u', ng: '1', m: '1' } },
      { id: 'iM1', name: 'M1', lib: 'sg13g2_pr', cell: 'sg13_lv_pmos', view: 'layout', x: 0, y: 3000, orient: 'R0', params: { w: '2u', l: '0.13u', ng: '1', m: '1' } },
      { id: 'iT0', name: 'T0', lib: 'sg13g2_pr', cell: 'ptap1', view: 'layout', x: -1500, y: 100, orient: 'R0', params: { w: '0.78u', l: '0.78u' } },
      { id: 'iT1', name: 'T1', lib: 'sg13g2_pr', cell: 'ntap1', view: 'layout', x: -1500, y: 3600, orient: 'R0', params: { w: '0.78u', l: '0.78u' } },
    ],
    shapes: [
      // gate contacts above the nmos and below the pmos, joined by Metal1
      rect(GP, [340, 1100, 470, 1250]), via('polycont', 405, 1350),
      rect(GP, [340, 2750, 470, 2900]), via('polycont', 405, 2650),
      path(M1, 160, [[405, 1350], [405, 2650]]),
      // drains on Metal2
      via('via1', 660, 500), via('via1', 660, 4000),
      path(M2, 200, [[660, 500], [1500, 500], [1500, 4000], [660, 4000]]),
      // sources to the taps
      path(M1, 160, [[150, 500], [-1100, 500]]),
      path(M1, 160, [[150, 4000], [-1100, 4000]]),
      rect(NW, [-1900, 2690, 0, 5310]),
    ],
    pins: [
      { id: 'p1', name: 'in', metal: 'Metal1', dir: 'in', b: [325, 1900, 485, 2100] },
      { id: 'p2', name: 'out', metal: 'Metal2', dir: 'out', b: [1400, 2000, 1600, 2400] },
      { id: 'p3', name: 'vss', metal: 'Metal1', dir: 'inout', b: [-800, 420, -500, 580] },
      { id: 'p4', name: 'vdd', metal: 'Metal1', dir: 'inout', b: [-800, 3920, -500, 4080] },
    ],
  };
};
