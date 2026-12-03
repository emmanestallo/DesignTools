'use strict';
/* global Host, Symbols, parseSI */
// Technologies (PDKs) and reference libraries.
//
// Every user library is bound to one technology: sky130A or ihp-sg13g2. A technology gives
//   - the device library (sky130_fd_pr / sg13g2_pr): symbols, netlist lines for simulation and LVS, and the
//     layout generator (Magic device procs for SKY130, KLayout SG13_dev PCells for IHP);
//   - the standard-cell library (sky130_fd_sc_hd / sg13g2_stdcell), read from the PDK files;
//   - ngspice model files and corners, layers (from the KLayout .lyp), vias, DRC and LVS decks.
// analogLib (sources, ideal passives, ground and supply symbols) is technology independent.
//
// Netlist functions get ctx = { elem(prefix), n: { pin: net }, p: { param: value }, inst, models: [], sim } and
// return the SPICE line(s); sim is 'ngspice' or 'xyce' (the few devices whose syntax differs look at it).
// Parameter values are text: numbers with SPICE suffixes or design variables. Devices with digital pins (the
// A2D/D2A bridges) list them in digital: their nets are XSPICE event nodes.

const Tech = (() => {
  const pdkRoot = () => Host.tools().pdkRoot;
  // a parameter value on an element line: a single SPICE number (optional scale suffix and unit letters: 1k, 2.5e-12,
  // 10meg, 5ns) as it is, a value in braces as it is, anything else (1-ideal, 0.5/fck, vdd/2) in braces
  const NUM = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?[a-zA-Zµ]*$/;
  const q = (v) => { const s = String(v).trim(); return NUM.test(s) || /^\{[^{}]*\}$/.test(s) ? s : `{${s}}`; };
  const has = (v) => v != null && String(v).trim() !== '';
  const kv = (k, v) => (has(v) ? ` ${k}=${q(v)}` : '');
  // ngspice expression in single quotes with parameter values substituted
  const ex = (s) => `'${s}'`;

  // ------------------------------------------------------------ analogLib
  const P = (n, def, label, extra = {}) => ({ n, def, label: label || n, ...extra });
  const src2 = (ctx, body) => `${ctx.elem('V')} ${ctx.n.PLUS} ${ctx.n.MINUS} ${body}`;
  const acPart = (p) => (has(p.acm) && String(p.acm) !== '0' ? ` ac ${q(p.acm)}${has(p.acp) && String(p.acp) !== '0' ? ' ' + q(p.acp) : ''}` : '');
  const ANALOG = {
    res: { sym: 'res2', prefix: 'R', pins: ['P', 'M'], params: [P('r', '1k', 'Resistance'), P('noisy', '', 'Thermal noise (0: off)')], show: ['r'],
      spice: (c) => `${c.elem('R')} ${c.n.P} ${c.n.M} ${q(c.p.r)}${c.p.tc1 ? ' tc1=' + q(c.p.tc1) : ''}${has(c.p.noisy) ? ' noisy=' + q(c.p.noisy) : ''}` },
    cap: { sym: 'cap2', prefix: 'C', pins: ['P', 'M'], params: [P('c', '1p', 'Capacitance'), P('ic', '', 'Initial voltage')], show: ['c'],
      spice: (c) => `${c.elem('C')} ${c.n.P} ${c.n.M} ${q(c.p.c)}${has(c.p.ic) ? ' ic=' + q(c.p.ic) : ''}` },
    ind: { sym: 'ind2', prefix: 'L', pins: ['P', 'M'], params: [P('l', '1n', 'Inductance'), P('ic', '', 'Initial current')], show: ['l'],
      spice: (c) => `${c.elem('L')} ${c.n.P} ${c.n.M} ${q(c.p.l)}${has(c.p.ic) ? ' ic=' + q(c.p.ic) : ''}` },
    // magnetic coupling of two analogLib inductors of the same schematic, named by instance (K element; the first pin P
    // of each inductor is its dotted end). No pins; LVS ignores it
    mutual: { sym: 'mutual', prefix: 'K', pins: [], params: [P('ind1', 'L1', 'First inductor (instance name)'), P('ind2', 'L2', 'Second inductor (instance name)'),
      P('k', '0.5', 'Coupling coefficient (0 to 1)')], show: ['ind1', 'ind2', 'k'],
      spice: (c) => `${c.elem('K')} ${c.ref(c.p.ind1, 'L')} ${c.ref(c.p.ind2, 'L')} ${q(c.p.k)}`,
      lvs: (c) => `* ${c.elem('K')}: magnetic coupling, not compared by LVS` },
    vdc: { sym: 'vdc', prefix: 'V', pins: ['PLUS', 'MINUS'], params: [P('dc', '1', 'DC voltage'), P('acm', '0', 'AC magnitude'), P('acp', '0', 'AC phase (deg)')], show: ['dc', 'acm'],
      spice: (c) => src2(c, `dc ${q(c.p.dc || 0)}${acPart(c.p)}`) },
    vpulse: { sym: 'vpulse', prefix: 'V', pins: ['PLUS', 'MINUS'],
      params: [P('v1', '0', 'Voltage 1'), P('v2', '1.8', 'Voltage 2'), P('td', '0', 'Delay'), P('tr', '100p', 'Rise time'), P('tf', '100p', 'Fall time'),
        P('pw', '5n', 'Pulse width'), P('per', '10n', 'Period'), P('dc', '', 'DC voltage'), P('acm', '0', 'AC magnitude')],
      show: ['v1', 'v2', 'per'],
      spice: (c) => { const p = c.p; return src2(c, `${has(p.dc) ? 'dc ' + q(p.dc) + ' ' : ''}pulse(${[p.v1, p.v2, p.td, p.tr, p.tf, p.pw, p.per].map((v) => q(has(v) ? v : 0)).join(' ')})${acPart(p)}`); } },
    vsin: { sym: 'vsin', prefix: 'V', pins: ['PLUS', 'MINUS'],
      params: [P('vo', '0', 'Offset'), P('va', '1', 'Amplitude'), P('freq', '1meg', 'Frequency'), P('td', '0', 'Delay'), P('theta', '0', 'Damping'),
        P('phase', '0', 'Phase (deg)'), P('dc', '', 'DC voltage'), P('acm', '0', 'AC magnitude'), P('acp', '0', 'AC phase')],
      show: ['vo', 'va', 'freq'],
      spice: (c) => { const p = c.p; return src2(c, `${has(p.dc) ? 'dc ' + q(p.dc) + ' ' : ''}sin(${[p.vo, p.va, p.freq, p.td, p.theta, p.phase].map((v) => q(has(v) ? v : 0)).join(' ')})${acPart(p)}`); } },
    vpwl: { sym: 'vpwl', prefix: 'V', pins: ['PLUS', 'MINUS'], params: [P('pwl', '0 0 1n 1.8', 'Time-value pairs'), P('dc', '', 'DC voltage'), P('acm', '0', 'AC magnitude')], show: ['pwl'],
      spice: (c) => src2(c, `${has(c.p.dc) ? 'dc ' + q(c.p.dc) + ' ' : ''}pwl(${c.p.pwl})${acPart(c.p)}`) },
    idc: { sym: 'idc', prefix: 'I', pins: ['PLUS', 'MINUS'], params: [P('dc', '10u', 'DC current'), P('acm', '0', 'AC magnitude'), P('acp', '0', 'AC phase')], show: ['dc'],
      spice: (c) => `${c.elem('I')} ${c.n.PLUS} ${c.n.MINUS} dc ${q(c.p.dc || 0)}${acPart(c.p)}` },
    ipulse: { sym: 'ipulse', prefix: 'I', pins: ['PLUS', 'MINUS'],
      params: [P('i1', '0', 'Current 1'), P('i2', '10u', 'Current 2'), P('td', '0'), P('tr', '100p'), P('tf', '100p'), P('pw', '5n'), P('per', '10n')], show: ['i1', 'i2'],
      spice: (c) => { const p = c.p; return `${c.elem('I')} ${c.n.PLUS} ${c.n.MINUS} pulse(${[p.i1, p.i2, p.td, p.tr, p.tf, p.pw, p.per].map((v) => q(has(v) ? v : 0)).join(' ')})`; } },
    isin: { sym: 'isin', prefix: 'I', pins: ['PLUS', 'MINUS'],
      params: [P('io', '0', 'Offset'), P('ia', '1u', 'Amplitude'), P('freq', '1meg'), P('td', '0'), P('acm', '0', 'AC magnitude')], show: ['ia', 'freq'],
      spice: (c) => { const p = c.p; return `${c.elem('I')} ${c.n.PLUS} ${c.n.MINUS} sin(${[p.io, p.ia, p.freq, p.td].map((v) => q(has(v) ? v : 0)).join(' ')})${acPart(p)}`; } },
    vcvs: { sym: 'vcvs', prefix: 'E', pins: ['PLUS', 'MINUS', 'NCP', 'NCM'], params: [P('gain', '1', 'Voltage gain')], show: ['gain'],
      spice: (c) => `${c.elem('E')} ${c.n.PLUS} ${c.n.MINUS} ${c.n.NCP} ${c.n.NCM} ${q(c.p.gain)}` },
    vccs: { sym: 'vccs', prefix: 'G', pins: ['PLUS', 'MINUS', 'NCP', 'NCM'], params: [P('gm', '1m', 'Transconductance')], show: ['gm'],
      spice: (c) => `${c.elem('G')} ${c.n.PLUS} ${c.n.MINUS} ${c.n.NCP} ${c.n.NCM} ${q(c.p.gm)}` },
    ccvs: { sym: 'ccvs', prefix: 'H', pins: ['PLUS', 'MINUS'], params: [P('vname', 'V0', 'Controlling source'), P('r', '1k', 'Transresistance')], show: ['vname', 'r'],
      spice: (c) => `${c.elem('H')} ${c.n.PLUS} ${c.n.MINUS} ${c.ref(c.p.vname)} ${q(c.p.r)}` },
    cccs: { sym: 'cccs', prefix: 'F', pins: ['PLUS', 'MINUS'], params: [P('vname', 'V0', 'Controlling source'), P('gain', '1', 'Current gain')], show: ['vname', 'gain'],
      spice: (c) => `${c.elem('F')} ${c.n.PLUS} ${c.n.MINUS} ${c.ref(c.p.vname)} ${q(c.p.gain)}` },
    // RF port: a source of internal resistance z0 (Thevenin) with port number num, for the S-parameter analysis (and as the
    // input of a noise figure). ngspice: a V source with portnum and z0 (the deck renumbers the ports so that the chosen
    // input is 1 and the output 2: ctx.portnum). Xyce: a V source behind a noiseless resistor (a VCCS on its own
    // terminals, conductance 1/z0; VACASK: a resistor with noisy=0), exact in op, dc, ac and tran and noiseless like
    // ngspice's port. Top cell only
    port: { sym: 'port', prefix: 'V', pins: ['PLUS', 'MINUS'], label: 'RF port',
      params: [P('num', '1', 'Port number'), P('z0', '50', 'Port impedance z0 (Ω)'), P('dc', '0', 'DC voltage (behind z0)'), P('acm', '0', 'AC magnitude')], show: ['num', 'z0'],
      note: 'An RF port for the S-parameter analysis: a source with the internal resistance z0 (its DC and AC voltages are behind z0). Number the ports 1, 2, …; the analysis setup names the input and the output port. Top cell only.',
      spice: (c) => {
        if (!c.top) throw new Error('an RF port belongs in the top cell (the testbench)');
        const z0 = q(has(c.p.z0) ? c.p.z0 : 50);
        if (c.sim === 'xyce') {
          const e = c.elem('V'), x = `icd_${e.toLowerCase()}_z0`;
          return [`${e} ${x} ${c.n.MINUS} dc ${q(c.p.dc || 0)}${acPart(c.p)}`, `G${e}_z0 ${x} ${c.n.PLUS} ${x} ${c.n.PLUS} {1/(${z0.replace(/^\{|\}$/g, '')})}`].join('\n');
        }
        return src2(c, `dc ${q(c.p.dc || 0)} ac ${q(has(c.p.acm) ? c.p.acm : 0)} portnum ${c.portnum ? c.portnum(c.p.num) : q(c.p.num)} z0 ${z0}`);
      },
      lvs: (c) => `* ${c.elem('V')}: RF port, not compared by LVS` },
    iprobe: { sym: 'iprobe', prefix: 'V', pins: ['PLUS', 'MINUS'], params: [], show: [],
      spice: (c) => `${c.elem('V')} ${c.n.PLUS} ${c.n.MINUS} dc 0` },
    sw: { sym: 'sw', prefix: 'S', pins: ['P', 'M', 'NCP', 'NCM'], params: [P('vt', '0.9', 'Threshold'), P('vh', '0.1', 'Hysteresis'), P('ron', '1', 'On resistance'), P('roff', '1g', 'Off resistance')], show: ['vt'],
      spice: (c) => {
        const m = 'swm_' + c.inst.toLowerCase();
        // Xyce: VSWITCH with on/off voltages (ngspice's threshold plus/minus hysteresis)
        if (c.sim === 'xyce') c.models.push(`.model ${m} vswitch von={(${c.p.vt})+(${c.p.vh})} voff={(${c.p.vt})-(${c.p.vh})} ron=${q(c.p.ron)} roff=${q(c.p.roff)}`);
        else c.models.push(`.model ${m} sw vt=${q(c.p.vt)} vh=${q(c.p.vh)} ron=${q(c.p.ron)} roff=${q(c.p.roff)}`);
        return `${c.elem('S')} ${c.n.P} ${c.n.M} ${c.n.NCP} ${c.n.NCM} ${m}`;
      } },
    // XSPICE bridges between the analog and the digital (event) domain, for Verilog blocks (ngspice only)
    a2d: { sym: 'a2d', prefix: 'A', pins: ['A', 'D'], digital: ['D'], label: 'A/D bridge (analog in, digital out)',
      params: [P('vth', 'vdd/2', 'Threshold (V)'), P('hys', '0', 'Hysteresis (V)'), P('delay', '1p', 'Delay to the digital side')], show: ['vth'],
      note: 'Analog to digital: D is 1 above vth (+hys/2), 0 below vth (−hys/2), after delay (default 1 ps). D connects only to Verilog block inputs or D2A bridges.',
      spice: (c) => {
        if (c.sim === 'xyce') throw new Error('A2D bridges are XSPICE elements: simulate with ngspice');
        const m = 'a2d_' + c.inst.toLowerCase();
        // every parameter explicit: XSPICE's default delay (1 ns) would hold back each change and swallow shorter pulses
        const dl = q(has(c.p.delay) ? c.p.delay : '1p');
        c.models.push(`.model ${m} adc_bridge(in_low={(${c.p.vth})-(${c.p.hys || 0})/2} in_high={(${c.p.vth})+(${c.p.hys || 0})/2} rise_delay=${dl} fall_delay=${dl})`);
        return `${c.elem('A')} [${c.n.A}] [${c.n.D}] ${m}`;
      } },
    d2a: { sym: 'd2a', prefix: 'A', pins: ['D', 'A'], digital: ['D'], label: 'D/A bridge (digital in, analog out)',
      params: [P('vlo', '0', 'Logic 0 (V)'), P('vhi', 'vdd', 'Logic 1 (V)'), P('tr', '50p', 'Rise time'), P('tf', '50p', 'Fall time')], show: ['vhi'],
      note: 'Digital to analog: A is an ideal source at vlo or vhi, ramping in tr/tf (unknown: the middle). D connects to Verilog block outputs or A2D bridges.',
      spice: (c) => {
        if (c.sim === 'xyce') throw new Error('D2A bridges are XSPICE elements: simulate with ngspice');
        const m = 'd2a_' + c.inst.toLowerCase();
        c.models.push(`.model ${m} dac_bridge(out_low=${q(c.p.vlo)} out_high=${q(c.p.vhi)} out_undef={((${c.p.vlo})+(${c.p.vhi}))/2} input_load=1e-12 t_rise=${q(has(c.p.tr) ? c.p.tr : '50p')} t_fall=${q(has(c.p.tf) ? c.p.tf : '50p')})`);
        return `${c.elem('A')} [${c.n.D}] [${c.n.A}] ${m}`;
      } },
    diode: { sym: 'diode2', prefix: 'D', pins: ['P', 'M'], params: [P('is', '1e-14', 'Saturation current'), P('n', '1', 'Emission coefficient'), P('area', '1')], show: [],
      spice: (c) => { const m = 'dm_' + c.inst.toLowerCase(); c.models.push(`.model ${m} d is=${q(c.p.is)} n=${q(c.p.n)}`); return `${c.elem('D')} ${c.n.P} ${c.n.M} ${m} area=${q(c.p.area || 1)}`; } },
    gnd: { sym: 'gnd', prefix: '', pins: ['gnd!'], params: [], show: [], global: () => '0' },
    vdd: { sym: 'vdd', prefix: '', pins: ['vdd!'], params: [P('net', 'vdd', 'Net name')], show: [], global: (p) => p.net || 'vdd' },
    noconn: { sym: 'noconn', prefix: '', pins: ['NC'], params: [], show: [], noconn: true },
    // a net inside a cell of the testbench, reached through a 0 V source (V element): sources and probes act on it, and
    // i(V<name>) is the current into it. The netlister resolves the instance path (ctx.hier); top cell only, ngspice and Xyce
    hiernet: { sym: 'hiernet', prefix: 'V', pins: ['P'], hier: true, label: 'Hierarchical net connection',
      params: [P('path', 'dut/net', 'Net inside a cell: instance path / net')], show: ['path'],
      note: 'Connects its pin to a net inside a cell of this testbench, e.g. dut/tp (net tp of instance dut) or dut/x1/n3, by a 0 V source: i(V<name>) is the current into that net. A net that is a pin of its cell is the net it connects to above. ngspice and Xyce (VACASK has no hierarchical node names).',
      spice: (c) => `${c.elem('V')} ${c.n.P} ${c.hier(c.p.path)} dc 0`,
      lvs: (c) => `* ${c.elem('V')}: hierarchical net connection to ${c.p.path}, not compared by LVS` },
  };
  for (const [k, d] of Object.entries(ANALOG)) { d.cell = k; d.lib = 'analogLib'; }

  // ------------------------------------------------------------ analogLib for VACASK (syntax: vacask.js)
  // ctx extras for VACASK: loads (Set of OSDI/VA files to load), ic(p, m, v) for initial conditions, source(name, dc)
  // to register a top-level source (DC sweeps, noise input). Element names are the ngspice ones (V0, R1), so i(V0)
  // reads the same branch with either simulator.
  /* global Vacask */
  {
    const V = (v) => Vacask.val(v);
    const opt = (k, v) => (has(v) ? [`${k}=${V(v)}`] : []);
    const vac = (p) => (has(p.acm) && String(p.acm) !== '0' ? [`mag=${V(p.acm)}`, ...(has(p.acp) && String(p.acp) !== '0' ? [`phase=${V(p.acp)}`] : [])] : []);
    const pos = (v, d) => (has(v) && parseSI(v) !== 0 ? V(v) : d);            // VACASK needs rise and fall times > 0
    const two = (c, pre, master, a, b, params) => Vacask.inst(c.elem(pre), [c.n[a], c.n[b]], master, params);
    const pulse = (p, a, b) => [`type="pulse"`, `val0=${V(p[a] || 0)}`, `val1=${V(p[b] || 0)}`, `delay=${V(p.td || 0)}`,
      `rise=${pos(p.tr, '1e-12')}`, `fall=${pos(p.tf, '1e-12')}`, `width=${V(p.pw || 0)}`, `period=${V(p.per || 0)}`];
    const sine = (p, o, a) => [`type="sine"`, `sinedc=${V(p[o] || 0)}`, `ampl=${V(p[a] || 0)}`, `freq=${V(p.freq || 1)}`, `delay=${V(p.td || 0)}`,
      ...(has(p.theta) ? [`theta=${V(p.theta)}`] : []), ...(has(p.phase) ? [`tdphase=${V(p.phase)}`] : [])];
    const pwl = (s) => `[${String(s || '').replace(/[()]/g, ' ').trim().split(/[\s,]+/).filter(Boolean).map(V).join(', ')}]`;
    const VK = {
      res: (c) => two(c, 'R', 'resistor', 'P', 'M', [`r=${V(c.p.r)}`, ...(has(c.p.noisy) ? [`noisy=${Math.round(parseSI(c.p.noisy)) ? 1 : 0}`] : [])]),
      cap: (c) => { if (has(c.p.ic)) c.ic(c.n.P, c.n.M, c.p.ic); return two(c, 'C', 'capacitor', 'P', 'M', [`c=${V(c.p.c)}`]); },
      ind: (c) => two(c, 'L', 'inductor', 'P', 'M', [`l=${V(c.p.l)}`]),
      mutual: (c) => Vacask.inst(c.elem('K'), [], 'mutual', [`k=${V(c.p.k)}`, `ind1=${Vacask.str(Vacask.ident(c.ref(c.p.ind1, 'L')))}`, `ind2=${Vacask.str(Vacask.ident(c.ref(c.p.ind2, 'L')))}`]),
      vdc: (c) => { c.source(c.elem('V'), c.p.dc); return two(c, 'V', 'vsource', 'PLUS', 'MINUS', [`dc=${V(c.p.dc || 0)}`, ...vac(c.p)]); },
      vpulse: (c) => two(c, 'V', 'vsource', 'PLUS', 'MINUS', [...pulse(c.p, 'v1', 'v2'), ...vac(c.p)]),
      vsin: (c) => two(c, 'V', 'vsource', 'PLUS', 'MINUS', [...sine(c.p, 'vo', 'va'), ...vac(c.p)]),
      vpwl: (c) => two(c, 'V', 'vsource', 'PLUS', 'MINUS', [`type="pwl"`, `wave=${pwl(c.p.pwl)}`, ...vac(c.p)]),
      idc: (c) => { c.source(c.elem('I'), c.p.dc); return two(c, 'I', 'isource', 'PLUS', 'MINUS', [`dc=${V(c.p.dc || 0)}`, ...vac(c.p)]); },
      ipulse: (c) => two(c, 'I', 'isource', 'PLUS', 'MINUS', pulse(c.p, 'i1', 'i2')),
      isin: (c) => two(c, 'I', 'isource', 'PLUS', 'MINUS', [...sine(c.p, 'io', 'ia'), ...vac(c.p)]),
      vcvs: (c) => Vacask.inst(c.elem('E'), [c.n.PLUS, c.n.MINUS, c.n.NCP, c.n.NCM], 'vcvs', [`gain=${V(c.p.gain)}`]),
      vccs: (c) => Vacask.inst(c.elem('G'), [c.n.PLUS, c.n.MINUS, c.n.NCP, c.n.NCM], 'vccs', [`gain=${V(c.p.gm)}`]),
      ccvs: (c) => two(c, 'H', 'ccvs', 'PLUS', 'MINUS', [`ctlinst=${Vacask.str(c.ref(c.p.vname))}`, `gain=${V(c.p.r)}`]),
      cccs: (c) => two(c, 'F', 'cccs', 'PLUS', 'MINUS', [`ctlinst=${Vacask.str(c.ref(c.p.vname))}`, `gain=${V(c.p.gain)}`]),
      // the port as a vsource behind a noiseless resistor (noisy=0): exact in op, dc, ac and tran, noiseless like
      // ngspice's port (VACASK 0.3.4's vccs controlled by its own terminals passes no current, so not that)
      port: (c) => {
        if (!c.top) throw new Error('an RF port belongs in the top cell (the testbench)');
        const e = c.elem('V'), x = Vacask.node(`icd_${e.toLowerCase()}_z0`);
        c.source(e, c.p.dc);
        return [Vacask.inst(e, [x, c.n.MINUS], 'vsource', [`dc=${V(c.p.dc || 0)}`, ...vac(c.p)]),
          Vacask.inst(`R${e}_z0`, [x, c.n.PLUS], 'resistor', [`r=${V(has(c.p.z0) ? c.p.z0 : 50)}`, 'noisy=0'])].join('\n');
      },
      iprobe: (c) => { c.source(c.elem('V'), '0'); return two(c, 'V', 'vsource', 'PLUS', 'MINUS', ['dc=0']); },
      hiernet: (c) => { throw new Error(`hierarchical net connection to ${c.p.path}: VACASK has no hierarchical node names (simulate with ngspice or Xyce, or bring the net out as a pin of the cell)`); },
      // no hysteresis (that is state): a smooth switch, log-conductance from 1/roff to 1/ron over vh around vt
      sw: (c) => {
        c.loads.add(Host.path.join(Host.launch.appDir || '', 'src', 'shared', 'va', 'icd_switch.va'));
        const m = 'swm_' + Vacask.ident(c.inst.toLowerCase());
        c.models.push(`model ${m} icd_switch vt=${V(c.p.vt)} vh=${V(c.p.vh)} ron=${V(c.p.ron)} roff=${V(c.p.roff)}`);
        return Vacask.inst(c.elem('S'), [c.n.P, c.n.M, c.n.NCP, c.n.NCM], m);
      },
      diode: (c) => {
        c.loads.add('spice/diode.osdi');
        const m = 'dm_' + Vacask.ident(c.inst.toLowerCase());
        c.models.push(`model ${m} sp_diode is=${V(c.p.is)} n=${V(c.p.n)}`);
        return two(c, 'D', m, 'P', 'M', [`area=${V(c.p.area || 1)}`]);
      },
    };
    for (const [k, fn] of Object.entries(VK)) ANALOG[k].vacask = fn;
  }

  // ------------------------------------------------------------ SKY130
  const skyMos = (model, label, sym, lmin, extra = {}) => ({
    label, sym, prefix: 'M', pins: ['D', 'G', 'S', 'B'], model: 'sky130_fd_pr__' + model,
    params: [P('w', '1', 'Width (µm)'), P('l', String(lmin), 'Length (µm)'), P('nf', '1', 'Fingers'), P('m', '1', 'Multiplier')],
    show: ['w', 'l', 'nf'],
    spice: (c) => {
      const { w, l, nf = 1, m = 1 } = c.p;
      // diffusion areas and perimeters as in the PDK's xschem symbols
      return `${c.elem('X')} ${c.n.D} ${c.n.G} ${c.n.S} ${c.n.B} sky130_fd_pr__${model} L=${q(l)} W=${q(w)} nf=${q(nf)}` +
        ` ad=${ex(`int((${nf} + 1)/2) * ${w} / ${nf} * 0.29`)} as=${ex(`int((${nf} + 2)/2) * ${w} / ${nf} * 0.29`)}` +
        ` pd=${ex(`2*int((${nf} + 1)/2) * (${w} / ${nf} + 0.29)`)} ps=${ex(`2*int((${nf} + 2)/2) * (${w} / ${nf} + 0.29)`)}` +
        ` nrd=${ex(`0.29 / ${w}`)} nrs=${ex(`0.29 / ${w}`)} sa=0 sb=0 sd=0 mult=${q(m)} m=${q(m)}`;
    },
    lvs: (c) => `${c.elem('X')} ${c.n.D} ${c.n.G} ${c.n.S} ${c.n.B} sky130_fd_pr__${model} L=${c.num('l')} W=${c.num('w')} nf=${c.num('nf')} m=${c.num('m')}`,
    layout: { gen: 'magic', type: 'sky130_fd_pr__' + model, params: (p) => ({ w: p.w, l: p.l, nf: p.nf || 1, m: p.m || 1 }) },
    ...extra,
  });
  const skyRes = (model, w, label) => ({
    label, sym: 'res3', prefix: 'R', pins: ['P', 'M', 'B'], model: 'sky130_fd_pr__' + model,
    params: [P('l', '2', 'Length (µm)'), P('m', '1', 'Multiplier')], show: ['l'],
    note: `width ${w} µm (fixed by the model)`,
    spice: (c) => `${c.elem('X')} ${c.n.P} ${c.n.M} ${c.n.B} sky130_fd_pr__${model} L=${q(c.p.l)} mult=${q(c.p.m || 1)} m=${q(c.p.m || 1)}`,
    lvs: (c) => `${c.elem('X')} ${c.n.P} ${c.n.M} ${c.n.B} sky130_fd_pr__${model} L=${c.num('l')} mult=${c.num('m')} m=${c.num('m')}`,
    layout: { gen: 'magic', type: 'sky130_fd_pr__' + model, params: (p) => ({ w, l: p.l, m: p.m || 1 }) },
  });
  const skyMim = (model, label) => ({
    label, sym: 'cap2', prefix: 'C', pins: ['P', 'M'], model: 'sky130_fd_pr__' + model,
    params: [P('w', '5', 'Width (µm)'), P('l', '5', 'Length (µm)'), P('mf', '1', 'Multiplier')], show: ['w', 'l'],
    spice: (c) => `${c.elem('X')} ${c.n.P} ${c.n.M} sky130_fd_pr__${model} W=${q(c.p.w)} L=${q(c.p.l)} MF=${q(c.p.mf || 1)} m=${q(c.p.mf || 1)}`,
    lvs: (c) => `${c.elem('X')} ${c.n.P} ${c.n.M} sky130_fd_pr__${model} W=${c.num('w')} L=${c.num('l')} MF=${c.num('mf')} m=${c.num('mf')}`,
    layout: { gen: 'magic', type: 'sky130_fd_pr__' + model, params: (p) => ({ w: p.w, l: p.l, nx: p.mf || 1 }) },
  });

  const SKY130_DEVICES = {
    nfet_01v8: skyMos('nfet_01v8', 'NMOS 1.8 V', 'nmos4', 0.15),
    nfet_01v8_lvt: skyMos('nfet_01v8_lvt', 'NMOS 1.8 V low-Vt', 'nmos4', 0.15),
    pfet_01v8: skyMos('pfet_01v8', 'PMOS 1.8 V', 'pmos4', 0.15),
    pfet_01v8_lvt: skyMos('pfet_01v8_lvt', 'PMOS 1.8 V low-Vt', 'pmos4', 0.35),
    pfet_01v8_hvt: skyMos('pfet_01v8_hvt', 'PMOS 1.8 V high-Vt', 'pmos4', 0.15),
    nfet_g5v0d10v5: skyMos('nfet_g5v0d10v5', 'NMOS 5 V', 'nmos4hv', 0.5),
    pfet_g5v0d10v5: skyMos('pfet_g5v0d10v5', 'PMOS 5 V', 'pmos4hv', 0.5),
    res_high_po_0p35: skyRes('res_high_po_0p35', 0.35, 'P+ poly resistor 0.35 µm'),
    res_high_po_0p69: skyRes('res_high_po_0p69', 0.69, 'P+ poly resistor 0.69 µm'),
    res_high_po_1p41: skyRes('res_high_po_1p41', 1.41, 'P+ poly resistor 1.41 µm'),
    res_high_po_2p85: skyRes('res_high_po_2p85', 2.85, 'P+ poly resistor 2.85 µm'),
    res_high_po_5p73: skyRes('res_high_po_5p73', 5.73, 'P+ poly resistor 5.73 µm'),
    res_xhigh_po_0p35: skyRes('res_xhigh_po_0p35', 0.35, 'xhigh poly resistor 0.35 µm'),
    res_xhigh_po_0p69: skyRes('res_xhigh_po_0p69', 0.69, 'xhigh poly resistor 0.69 µm'),
    cap_mim_m3_1: skyMim('cap_mim_m3_1', 'MIM capacitor (met3)'),
    cap_mim_m3_2: skyMim('cap_mim_m3_2', 'MIM capacitor (met4)'),
  };

  // ------------------------------------------------------------ IHP SG13G2
  // Device parameters a PCell cannot draw as given are reported by check(p) at Check and Save (numbers only: a design
  // variable is not known there); flow/klayout/pcell_ihp.py checks the drawn layout against the request again.
  const nm = (v) => parseSI(v) * 1e9;                                    // metres (SPICE text) -> nm
  const um6 = (x) => `${+(x / 1000).toFixed(6)}u`;                       // nm -> 'µm text'
  const onGrid = (x, g = 5) => Math.abs(x / g - Math.round(x / g)) < 1e-6;
  // MOSFET: the PCell draws each of the ng fingers w/ng wide, rounded down to the 5 nm grid, and l on that grid
  const ihpMosCheck = (p) => {
    const out = [];
    const w = nm(p.w), l = nm(p.l), ng = parseSI(p.ng == null || p.ng === '' ? 1 : p.ng);
    if (Number.isFinite(ng) && (ng < 1 || ng !== Math.round(ng))) out.push(`ng=${p.ng} is not a whole number of gates (1 or more)`);
    else if (Number.isFinite(w) && Number.isFinite(ng) && !onGrid(w / ng)) {
      const f = w / ng, lo = Math.floor(f / 5 + 1e-6) * 5, hi = Math.ceil(f / 5 - 1e-6) * 5;
      const ks = [];
      for (let k = 1; k <= Math.max(2 * ng, ng + 4); k++) if (k !== ng && onGrid(w / k) && w / k >= 150) ks.push(k);
      const alt = ks.sort((a, b) => Math.abs(a - ng) - Math.abs(b - ng) || a - b).slice(0, 2).sort((a, b) => a - b).map((k) => `ng=${k} (${um6(w / k)} fingers)`);
      out.push(`w=${p.w} with ng=${p.ng} needs fingers of ${um6(f)}, off the 5 nm grid: the PCell draws ${um6(lo)} (w=${um6(lo * ng)}). `
        + `Drawable: w=${um6(lo * ng)} or w=${um6(hi * ng)}${alt.length ? ', or ' + alt.join(', ') : ''}`);
    }
    if (Number.isFinite(l) && !onGrid(l)) out.push(`l=${p.l} is off the 5 nm grid: the PCell draws ${um6(Math.floor(l / 5 + 1e-6) * 5)}`);
    return out;
  };
  const ihpMos = (model, label, sym, pcell, lmin, wdef) => ({
    label, sym, prefix: 'M', pins: ['D', 'G', 'S', 'B'], model,
    params: [P('w', wdef, 'Width'), P('l', lmin, 'Length'), P('ng', '1', 'Gates (fingers)'), P('m', '1', 'Multiplier')],
    show: ['w', 'l', 'ng'], check: ihpMosCheck,
    spice: (c) => `${c.elem('X')} ${c.n.D} ${c.n.G} ${c.n.S} ${c.n.B} ${model} w=${q(c.p.w)} l=${q(c.p.l)} ng=${q(c.p.ng || 1)} m=${q(c.p.m || 1)}`,
    lvs: (c) => `${c.elem('M')} ${c.n.D} ${c.n.G} ${c.n.S} ${c.n.B} ${model} w=${c.num('w')} l=${c.num('l')} ng=${c.num('ng')} m=${c.num('m')}`,
    layout: { gen: 'klayout', pcell, params: (p) => ({ w: siText(p.w), l: siText(p.l), ng: String(p.ng || 1), m: String(p.m || 1) }) },
  });
  // Poly resistors as sg13g2.lvs extracts the PCell-drawn device (custom_extractor.lvs, calc_res_params):
  // w; ps = the PCell's poly space between legs, 0.18u (the deck measures none for b = 0); l = the shortest body edge
  // that meets a contact, plus w when bent. The PCell's l is one leg: the deck reports l (b = 0), l + w (one bend), and
  // for three or more legs with ps < 0.4u, where the PCell moves the contacts out of the body by c = w + 0.2u and
  // shortens each leg by r = GridFix(2c/(b+1)) + 5 nm (down to the 5 nm grid), l - r + c + w. Lengths in µm; the same
  // rule as ihp_res_lvs_l in flow/icd_flow.py. The layout is drawn with Calculate = R, so that the PCell callback keeps
  // w, l and b and derives R from them (the default derives l from R).
  const IHP_RES_PS = 0.18;
  function ihpResLvsL(w, l, b, ps = IHP_RES_PS) {
    if (!(b > 0)) return l;
    let c = 0, r = 0;
    if (b >= 2 && ps < 0.4 - 1e-9) { c = w + 0.2; r = Math.floor((2 * c / (b + 1)) * 200 + 0.001) * 0.005 + 0.005; }
    return +(l - r + c + w).toFixed(6);
  }
  const ihpRes = (model, label, pcell, withB) => ({
    label, sym: 'res3', prefix: 'R', pins: ['P', 'M', 'B'], model,
    params: [P('w', '0.5u', 'Width'), P('l', '0.5u', 'Length (one leg when bent)'), ...(withB ? [P('b', '0', 'Bends')] : []), P('m', '1', 'Multiplier')], show: ['w', 'l'],
    check: (p) => {
      const b = withB ? parseSI(p.b == null || p.b === '' ? 0 : p.b) : 0;
      return Number.isFinite(b) && (b < 0 || b !== Math.round(b)) ? [`b=${p.b} is not a whole number of bends (0 or more)`] : [];
    },
    spice: (c) => `${c.elem('X')} ${c.n.P} ${c.n.M} ${c.n.B} ${model} w=${q(c.p.w)} l=${q(c.p.l)} m=${q(c.p.m || 1)}${withB ? ' b=' + q(c.p.b || 0) : ''}`,
    lvs: (c) => {
      const w = parseSI(c.num('w')), l = parseSI(c.num('l')), b = withB ? parseSI(c.num('b')) : 0;
      const bad = [['w', w], ['l', l], ['b', b]].filter(([, v]) => !Number.isFinite(v)).map(([k]) => `${k}=${c.p[k]}`);
      if (bad.length) throw new Error(`${model} ${bad.join(' ')}: LVS needs numbers (set the design variable)`);
      const ll = ihpResLvsL(w * 1e6, l * 1e6, Math.round(b));
      return `${c.elem('R')} ${c.n.P} ${c.n.M} ${c.n.B} ${model} w=${c.num('w')} l=${b > 0 ? ll + 'u' : c.num('l')} ps=${b > 0 ? IHP_RES_PS + 'u' : 0} m=${c.num('m')}${withB ? ' b=' + c.num('b') : ''}`;
    },
    layout: { gen: 'klayout', pcell, params: (p) => ({ w: siText(p.w), l: siText(p.l), ...(withB ? { b: String(p.b || 0) } : {}), Calculate: 'R' }) },
  });
  // Spiral inductors (PCells inductor2, inductor3). The PDK has no compact model for them: the accurate model comes
  // from an EM simulation of the layout (em_model view). For a first simulation the instance takes two estimates,
  // l (inductance LA-LB) and r (series resistance LA-LB), netlisted as an ideal lumped estimate: inductor2 r in series
  // with l; inductor3 LA-(r/2, l/2)-LC-(r/2, l/2)-LB, the halves uncoupled. B (substrate) is not part of the estimate:
  // no element connects it, so it adds no node. With l empty the netlister stops with an error.
  // LVS (sg13g2.lvs): class "inductor" (LA, LB, sub) and "inductor3" (LA, LC, LB, sub). The deck orders the main
  // terminals by position, left to right (bottom to top when they are stacked): LA, LB and LA, LC, LB in the PCell's
  // own orientation (R0, R90 and MX keep that order; R180, R270 and MY reverse it); ICDesigner's LVS declares LA and LB
  // interchangeable (flow/klayout/icd_lvs_hooks.lvs), so every orientation matches.
  const indHalf = (v, n) => (Number.isFinite(parseSI(v)) ? String(+(parseSI(v) / n).toPrecision(12)) : `(${v})/${n}`);
  const indNoModel = (cell) => new Error(`${cell} has no simulation model in the IHP PDK: simulate the cell through an EM model view `
    + '(em_model, created from an EM simulation of its layout) or set the estimates l (inductance LA-LB) and r (series resistance) on the instance');
  const ihpInd = (cell, label, sym, pins, dmin, nr) => {
    // lumped estimate: [{ k: 'R'|'L', a, b, v, tag }] between the pins; internal nodes are named after the instance
    const estimate = (c) => {
      if (!has(c.p.l)) throw indNoModel(cell);
      const r = has(c.p.r) && parseSI(c.p.r) !== 0 ? c.p.r : null;
      const mid = (tag) => `${c.elem('L')}_n${tag}`;
      const half = (a, b, tag, n) => (r ? [{ k: 'R', a, b: mid(tag), v: indHalf(r, n), tag }, { k: 'L', a: mid(tag), b, v: indHalf(c.p.l, n), tag }]
        : [{ k: 'L', a, b, v: indHalf(c.p.l, n), tag }]);
      return pins.includes('LC') ? [...half(c.n.LA, c.n.LC, 'a', 2), ...half(c.n.LC, c.n.LB, 'b', 2)] : half(c.n.LA, c.n.LB, 'a', 1);
    };
    return {
      label, sym, prefix: 'L', pins, model: cell, estimate,
      params: [P('w', '2u', 'Width'), P('s', '2.1u', 'Space'), P('d', dmin, 'Inner diameter'), P('nr_r', String(nr), 'Turns'),
        P('l', '', 'Inductance estimate LA-LB (simulation)'), P('r', '', 'Series resistance estimate LA-LB (simulation)'),
        P('blockqrc', '1', 'NoRCX block (1: on)'), P('subE', '0', 'Substrate etching (1: on)')],
      show: ['w', 'd', 'nr_r', 'l'],
      note: 'No PDK simulation model: simulate through an EM model view (em_model), or with the lumped estimate l, r (ideal, no substrate).',
      spice: (c) => estimate(c).map((e) => `${c.elem(e.k)}_${e.tag} ${e.a} ${e.b} ${q(e.v)}`).join('\n'),
      lvs: (c) => `${c.elem('L')} ${pins.filter((x) => x !== 'B').map((x) => c.n[x]).join(' ')} ${c.n.B} ${cell === 'inductor2' ? 'inductor' : cell}`
        + ` w=${c.num('w')} s=${c.num('s')} d=${c.num('d')} nr_r=${c.num('nr_r')}`,
      layout: { gen: 'klayout', pcell: cell, params: (p) => ({ w: siText(p.w), s: siText(p.s), d: siText(p.d), nr_r: Number.isFinite(parseSI(p.nr_r)) ? Math.round(parseSI(p.nr_r)) : String(p.nr_r),
        blockqrc: !/^\s*(0|false|no|off)\s*$/i.test(String(p.blockqrc == null ? '1' : p.blockqrc)), subE: /^\s*(1|true|yes|on)\s*$/i.test(String(p.subE == null ? '0' : p.subE)) }) },
    };
  };
  const IHP_DEVICES = {
    sg13_lv_nmos: ihpMos('sg13_lv_nmos', 'NMOS 1.2 V', 'nmos4', 'nmos', '0.13u', '1u'),
    sg13_lv_pmos: ihpMos('sg13_lv_pmos', 'PMOS 1.2 V', 'pmos4', 'pmos', '0.13u', '1u'),
    sg13_hv_nmos: ihpMos('sg13_hv_nmos', 'NMOS 3.3 V', 'nmos4hv', 'nmosHV', '0.45u', '1u'),
    sg13_hv_pmos: ihpMos('sg13_hv_pmos', 'PMOS 3.3 V', 'pmos4hv', 'pmosHV', '0.4u', '1u'),
    rsil: ihpRes('rsil', 'Silicided poly resistor', 'rsil', false),
    rppd: ihpRes('rppd', 'P+ poly resistor', 'rppd', true),
    rhigh: ihpRes('rhigh', 'High-ohmic poly resistor', 'rhigh', true),
    cap_cmim: {
      label: 'MIM capacitor', sym: 'cap2', prefix: 'C', pins: ['P', 'M'], model: 'cap_cmim',
      params: [P('w', '7u', 'Width'), P('l', '7u', 'Length'), P('m', '1', 'Multiplier')], show: ['w', 'l'],
      spice: (c) => `${c.elem('X')} ${c.n.P} ${c.n.M} cap_cmim w=${q(c.p.w)} l=${q(c.p.l)} m=${q(c.p.m || 1)}`,
      lvs: (c) => `${c.elem('C')} ${c.n.P} ${c.n.M} cap_cmim w=${c.num('w')} l=${c.num('l')} m=${c.num('m')}`,
      // Calculate = C: the PCell callback keeps w and l and derives C (the default derives w and l from C)
      layout: { gen: 'klayout', pcell: 'cmim', params: (p) => ({ w: siText(p.w), l: siText(p.l), Calculate: 'C' }) },
    },
    npn13G2: {
      label: 'SiGe HBT npn13G2', sym: 'npn4', prefix: 'Q', pins: ['C', 'B', 'E', 'S'], model: 'npn13G2',
      params: [P('Nx', '1', 'Emitters')], show: ['Nx'],
      spice: (c) => `${c.elem('X')} ${c.n.C} ${c.n.B} ${c.n.E} ${c.n.S} npn13G2 Nx=${q(c.p.Nx || 1)}`,
      lvs: (c) => `${c.elem('Q')} ${c.n.C} ${c.n.B} ${c.n.E} ${c.n.S} npn13G2 le=900e-9 we=70.0n Nx=${c.num('Nx')}`,
      layout: { gen: 'klayout', pcell: 'npn13G2', params: (p) => ({ Nx: String(p.Nx || 1) }) },
    },
    inductor2: ihpInd('inductor2', 'Inductor (inductor2)', 'ind2b', ['LA', 'LB', 'B'], '15.48u', 1),
    inductor3: ihpInd('inductor3', 'Centre-tapped inductor (inductor3)', 'ind3', ['LA', 'LC', 'LB', 'B'], '25.84u', 2),
    // MOS varactor: two gates (G1, G2) over one n-well (W), bn = substrate. Model limits: w 3.74u..9.74u, l 0.3u..0.8u,
    // Nx 1..10; the PCell draws two sizes only, w/l = 3.74u/0.3u and 9.74u/0.8u (its callback CbSVaricap_wl sets l from
    // w), so check() accepts these two. LVS (custom_extractor.lvs, "varicap"): terminals G1, W, G2, SUB; the
    // substrate terminal is the p+ diffusion of the PCell (no tap needed). G1 and G2 are ordered by position (R0, R270
    // and MY keep the order, R90, R180 and MX swap them); ICDesigner's LVS declares them interchangeable.
    sg13_hv_svaricap: {
      label: 'MOS varactor (sg13_hv_svaricap)', sym: 'varactor4', prefix: 'C', pins: ['G1', 'W', 'G2', 'B'], model: 'sg13_hv_svaricap',
      params: [P('w', '3.74u', 'Width (3.74u with l 0.3u, or 9.74u with l 0.8u)'), P('l', '0.3u', 'Length (0.3u or 0.8u, by w)'), P('Nx', '1', 'Columns (1..10)')], show: ['w', 'l', 'Nx'],
      check: (p) => {
        const out = [];
        const w = nm(p.w), l = nm(p.l), nx = parseSI(p.Nx == null || p.Nx === '' ? 1 : p.Nx);
        const sizes = [[3740, 300], [9740, 800]];
        if (Number.isFinite(w) && Number.isFinite(l) && !sizes.some(([a, b]) => Math.abs(w - a) < 0.5 && Math.abs(l - b) < 0.5)) {
          out.push(`w=${p.w} l=${p.l}: the PCell draws only w=3.74u with l=0.3u, or w=9.74u with l=0.8u`);
        }
        if (Number.isFinite(nx) && (nx < 1 || nx > 10 || nx !== Math.round(nx))) out.push(`Nx=${p.Nx}: the PCell draws 1 to 10 columns`);
        return out;
      },
      spice: (c) => `${c.elem('X')} ${c.n.G1} ${c.n.W} ${c.n.G2} ${c.n.B} sg13_hv_svaricap w=${q(c.p.w)} l=${q(c.p.l)} Nx=${q(c.p.Nx || 1)}`,
      lvs: (c) => `${c.elem('C')} ${c.n.G1} ${c.n.W} ${c.n.G2} ${c.n.B} sg13_hv_svaricap w=${c.num('w')} l=${c.num('l')} Nx=${c.num('Nx')}`,
      layout: { gen: 'klayout', pcell: 'SVaricap', params: (p) => ({ w: siText(p.w), l: siText(p.l), Nx: Number.isFinite(parseSI(p.Nx)) ? Math.round(parseSI(p.Nx)) : String(p.Nx) }) },
    },
  };
  // VACASK: the PDK's converted models (libs.tech/vacask: same subcircuit names, pins and corner sections as
  // ngspice); the deck includes them (vacask.js). Element names stay the ngspice ones (X prefix).
  {
    const V = (v) => Vacask.val(v);
    const kv = (k, v) => `${k}=${V(v)}`;
    const mos = (model) => (c) => Vacask.inst(c.elem('X'), [c.n.D, c.n.G, c.n.S, c.n.B], model,
      [kv('w', c.p.w), kv('l', c.p.l), kv('ng', c.p.ng || 1), kv('m', c.p.m || 1)]);
    const res = (model, withB) => (c) => Vacask.inst(c.elem('X'), [c.n.P, c.n.M, c.n.B], model,
      [kv('w', c.p.w), kv('l', c.p.l), kv('m', c.p.m || 1), ...(withB ? [kv('b', c.p.b || 0)] : [])]);
    for (const k of ['sg13_lv_nmos', 'sg13_lv_pmos', 'sg13_hv_nmos', 'sg13_hv_pmos']) IHP_DEVICES[k].vacask = mos(k);
    IHP_DEVICES.rsil.vacask = res('rsil', false);
    IHP_DEVICES.rppd.vacask = res('rppd', true);
    IHP_DEVICES.rhigh.vacask = res('rhigh', true);
    IHP_DEVICES.cap_cmim.vacask = (c) => Vacask.inst(c.elem('X'), [c.n.P, c.n.M], 'cap_cmim', [kv('w', c.p.w), kv('l', c.p.l), kv('m', c.p.m || 1)]);
    IHP_DEVICES.npn13G2.vacask = (c) => Vacask.inst(c.elem('X'), [c.n.C, c.n.B, c.n.E, c.n.S], 'npn13G2', [kv('nx', c.p.Nx || 1)]);
    IHP_DEVICES.sg13_hv_svaricap.vacask = (c) => Vacask.inst(c.elem('X'), [c.n.G1, c.n.W, c.n.G2, c.n.B], 'sg13_hv_svaricap',
      [kv('w', c.p.w), kv('l', c.p.l), kv('nx', c.p.Nx || 1)]);
    // the inductors' lumped estimate with VACASK's own resistor and inductor (models of the deck)
    for (const k of ['inductor2', 'inductor3']) {
      const d = IHP_DEVICES[k];
      d.vacask = (c) => d.estimate(c).map((e) => Vacask.inst(`${c.elem(e.k)}_${e.tag}`, [e.a, e.b], e.k === 'R' ? 'resistor' : 'inductor', [kv(e.k === 'R' ? 'r' : 'l', e.v)])).join('\n');
    }
  }
  // layout-only generators (taps, via stacks): placed in layouts, no schematic symbol
  const IHP_LAYOUT_ONLY = {
    ptap1: { label: 'Substrate tap (ptap1)', params: [P('w', '0.78u', 'Width'), P('l', '0.78u', 'Length')], layout: { gen: 'klayout', pcell: 'ptap1', params: (p) => ({ w: siText(p.w), l: siText(p.l) }) } },
    ntap1: { label: 'N-well tap (ntap1)', params: [P('w', '0.78u', 'Width'), P('l', '0.78u', 'Length')], layout: { gen: 'klayout', pcell: 'ntap1', params: (p) => ({ w: siText(p.w), l: siText(p.l) }) } },
  };

  // "1u" -> "1u", "1e-6" -> "1u", "1" (bare, meaning µm here) -> "1u"
  function siText(v) {
    const s = String(v).trim();
    if (/[a-zµ]$/i.test(s)) return s;
    const x = parseFloat(s);
    if (!Number.isFinite(x)) return s;
    return (x < 1e-3 ? +(x * 1e6).toPrecision(9) : x) + 'u';
  }

  // ------------------------------------------------------------ technology records
  const TECHS = {
    sky130A: {
      id: 'sky130A', name: 'SKY130 (sky130A)', short: 'SKY130', folder: 'SKY130', vdd: 1.8, units: 'um',
      deviceLib: 'sky130_fd_pr', stdcellLib: 'sky130_fd_sc_hd', devices: SKY130_DEVICES, layoutOnly: {},
      spiceinit: () => Host.path.join(Host.launch.flow, 'spiceinit', 'sky130A'),
      models: () => [{ file: `${pdkRoot()}/sky130A/libs.tech/ngspice/sky130.lib.spice`, section: 'tt', role: 'mos' }],
      corners: { tt: { mos: 'tt' }, ff: { mos: 'ff' }, ss: { mos: 'ss' }, sf: { mos: 'sf' }, fs: { mos: 'fs' }, tt_mm: { mos: 'tt_mm' } },
      sections: ['tt', 'ff', 'ss', 'sf', 'fs', 'll', 'hh', 'hl', 'lh', 'tt_mm', 'ff_mm', 'ss_mm', 'sf_mm', 'fs_mm', 'mc'],
      stdcell: () => ({
        spice: `${pdkRoot()}/sky130A/libs.ref/sky130_fd_sc_hd/spice/sky130_fd_sc_hd.spice`,
        verilog: `${pdkRoot()}/sky130A/libs.ref/sky130_fd_sc_hd/verilog/sky130_fd_sc_hd__blackbox_pp.v`,
        gds: `${pdkRoot()}/sky130A/libs.ref/sky130_fd_sc_hd/gds/sky130_fd_sc_hd.gds`,
        prefix: 'sky130_fd_sc_hd__',
      }),
      lyp: () => `${pdkRoot()}/sky130A/libs.tech/klayout/tech/sky130A.lyp`,
      magicrc: () => `${pdkRoot()}/sky130A/libs.tech/magic/sky130A.magicrc`,
      netgenSetup: () => `${pdkRoot()}/sky130A/libs.tech/netgen/sky130A_setup.tcl`,
      drcDeck: () => `${pdkRoot()}/sky130A/libs.tech/klayout/drc/sky130A_mr.drc`,
      drc: 'klayout+magic', lvs: 'netgen', extract: 'magic',
      grid: 5,  // nm
      // routing layers: drawing / pin / label (GDS layer, datatype). Pins get a pin-purpose box and text on
      // the pin purpose (Magic turns that text into a port).
      metals: [
        { name: 'poly', d: [66, 20], pin: [66, 16], text: [66, 16], minW: 150 },
        { name: 'li1', d: [67, 20], pin: [67, 16], text: [67, 16], minW: 170 },
        { name: 'met1', d: [68, 20], pin: [68, 16], text: [68, 16], minW: 140 },
        { name: 'met2', d: [69, 20], pin: [69, 16], text: [69, 16], minW: 140 },
        { name: 'met3', d: [70, 20], pin: [70, 16], text: [70, 16], minW: 300 },
        { name: 'met4', d: [71, 20], pin: [71, 16], text: [71, 16], minW: 300 },
        { name: 'met5', d: [72, 20], pin: [72, 16], text: [72, 16], minW: 1600 },
      ],
      // via stacks between adjacent conductors: cut size, cut spacing, enclosure by the lower and upper layer (nm)
      // enclosures [horizontal, vertical]: the "all sides" value across, the "one direction" value along y
      vias: [
        { name: 'polycont', from: 'poly', to: 'li1', cut: [66, 44], size: 170, space: 170, encLo: [50, 80], encHi: [0, 80], extra: [{ l: [95, 20], enc: 100 }] },
        { name: 'diffcont', from: 'diff', to: 'li1', cut: [66, 44], size: 170, space: 170, encLo: [40, 60], encHi: [0, 80], lo: [65, 20] },
        { name: 'mcon', from: 'li1', to: 'met1', cut: [67, 44], size: 170, space: 190, encLo: 0, encHi: [30, 60] },
        { name: 'via1', from: 'met1', to: 'met2', cut: [68, 44], size: 150, space: 170, encLo: [55, 85], encHi: [55, 85] },
        { name: 'via2', from: 'met2', to: 'met3', cut: [69, 44], size: 200, space: 200, encLo: [40, 85], encHi: 65 },
        { name: 'via3', from: 'met3', to: 'met4', cut: [70, 44], size: 200, space: 200, encLo: [60, 90], encHi: 65 },
        { name: 'via4', from: 'met4', to: 'met5', cut: [71, 44], size: 800, space: 800, encLo: 190, encHi: 310 },
      ],
      boundary: [235, 4],
    },
    'ihp-sg13g2': {
      id: 'ihp-sg13g2', name: 'IHP SG13G2 (ihp-sg13g2)', short: 'IHP130', folder: 'IHP130', vdd: 1.2, units: 'si',
      deviceLib: 'sg13g2_pr', stdcellLib: 'sg13g2_stdcell', devices: IHP_DEVICES, layoutOnly: IHP_LAYOUT_ONLY,
      spiceinit: () => `${pdkRoot()}/ihp-sg13g2/libs.tech/ngspice`,
      // Xyce: the PDK's Xyce model library (same corner sections) and the ADMS plugins of its Verilog-A
      // models (PSP 103, R3, MOSVAR), built for the installed Xyce
      xyce: {
        model: (f) => String(f).replace('/libs.tech/ngspice/models/', '/libs.tech/xyce/models/'),
        plugins: () => {
          const dirs = [Host.tools().tools.xyce ? Host.path.join(Host.path.dirname(Host.path.dirname(Host.tools().tools.xyce)), 'plugins', 'ihp-sg13g2') : null,
            `${pdkRoot()}/ihp-sg13g2/libs.tech/xyce/plugins`].filter(Boolean);
          const names = ['Xyce_Plugin_PSP103_VA', 'Xyce_Plugin_r3_cmc', 'Xyce_Plugin_mosvar'];
          // CMake builds name them lib<name>.so, the older autotools builds <name>.so
          for (const d of dirs) for (const pre of ['lib', '']) { const fs = names.map((n) => Host.path.join(d, pre + n + '.so')); if (fs.every((f) => Host.fs.exists(f))) return fs; }
          return null;
        },
      },
      models: () => {
        const m = `${pdkRoot()}/ihp-sg13g2/libs.tech/ngspice/models`;
        return [
          { file: `${m}/cornerMOSlv.lib`, section: 'mos_tt', role: 'mos' },
          { file: `${m}/cornerMOShv.lib`, section: 'mos_tt', role: 'mos' },
          { file: `${m}/cornerRES.lib`, section: 'res_typ', role: 'res' },
          { file: `${m}/cornerCAP.lib`, section: 'cap_typ', role: 'cap' },
          { file: `${m}/cornerHBT.lib`, section: 'hbt_typ', role: 'hbt' },
          { file: `${m}/cornerDIO.lib`, section: 'dio_tt', role: 'dio' },
        ];
      },
      corners: {
        tt: { mos: 'mos_tt', res: 'res_typ', cap: 'cap_typ', hbt: 'hbt_typ', dio: 'dio_tt' },
        ff: { mos: 'mos_ff', res: 'res_bcs', cap: 'cap_bcs', hbt: 'hbt_bcs', dio: 'dio_ff' },
        ss: { mos: 'mos_ss', res: 'res_wcs', cap: 'cap_wcs', hbt: 'hbt_wcs', dio: 'dio_ss' },
        sf: { mos: 'mos_sf', res: 'res_typ', cap: 'cap_typ', hbt: 'hbt_typ', dio: 'dio_tt' },
        fs: { mos: 'mos_fs', res: 'res_typ', cap: 'cap_typ', hbt: 'hbt_typ', dio: 'dio_tt' },
      },
      sections: ['mos_tt', 'mos_ff', 'mos_ss', 'mos_sf', 'mos_fs', 'mos_tt_stat', 'res_typ', 'res_bcs', 'res_wcs', 'cap_typ', 'cap_bcs', 'cap_wcs', 'hbt_typ', 'hbt_bcs', 'hbt_wcs', 'dio_tt', 'dio_ff', 'dio_ss'],
      stdcell: () => ({
        spice: `${pdkRoot()}/ihp-sg13g2/libs.ref/sg13g2_stdcell/spice/sg13g2_stdcell.spice`,
        verilog: `${pdkRoot()}/ihp-sg13g2/libs.ref/sg13g2_stdcell/verilog/sg13g2_stdcell.v`,
        gds: `${pdkRoot()}/ihp-sg13g2/libs.ref/sg13g2_stdcell/gds/sg13g2_stdcell.gds`,
        prefix: 'sg13g2_',
      }),
      lyp: () => `${pdkRoot()}/ihp-sg13g2/libs.tech/klayout/tech/sg13g2.lyp`,
      magicrc: () => `${pdkRoot()}/ihp-sg13g2/libs.tech/magic/ihp-sg13g2.magicrc`,
      netgenSetup: () => `${pdkRoot()}/ihp-sg13g2/libs.tech/netgen/ihp-sg13g2_setup.tcl`,
      drcDeck: () => `${pdkRoot()}/ihp-sg13g2/libs.tech/klayout/tech/drc/ihp-sg13g2.drc`,
      lvsDeck: () => `${pdkRoot()}/ihp-sg13g2/libs.tech/klayout/tech/lvs/sg13g2.lvs`,
      // extraction for simulation: KLayout (devices only), Magic (with parasitic capacitance, flat)
      drc: 'klayout', lvs: 'klayout', extract: 'klayout+magic',
      // EM simulation: openEMS through the PDK's gds2openEMS workflow (Flow.em, src/shared/em.js); it reads the
      // drawing datatype only. Stackup files: the parameterized ones first, then the legacy ones.
      em: {
        engine: 'openems',
        workflow: () => `${pdkRoot()}/ihp-sg13g2/libs.tech/openems/workflow`,
        stackupDirs: () => [`${pdkRoot()}/ihp-sg13g2/libs.tech/openems/XML_stackup/latest/IHP`, `${pdkRoot()}/ihp-sg13g2/libs.tech/openems/XML_stackup/legacy`],
        defaultStackup: 'SG13G2_FDTD_300um.xml',
        datatype: 0,
      },
      grid: 5,
      metals: [
        { name: 'GatPoly', d: [5, 0], pin: [5, 2], text: [5, 25], minW: 130 },
        { name: 'Metal1', d: [8, 0], pin: [8, 2], text: [8, 25], minW: 160 },
        { name: 'Metal2', d: [10, 0], pin: [10, 2], text: [10, 25], minW: 200 },
        { name: 'Metal3', d: [30, 0], pin: [30, 2], text: [30, 25], minW: 200 },
        { name: 'Metal4', d: [50, 0], pin: [50, 2], text: [50, 25], minW: 200 },
        { name: 'Metal5', d: [67, 0], pin: [67, 2], text: [67, 25], minW: 200 },
        { name: 'TopMetal1', d: [126, 0], pin: [126, 2], text: [126, 25], minW: 1640 },
        { name: 'TopMetal2', d: [134, 0], pin: [134, 2], text: [134, 25], minW: 2000 },
      ],
      vias: [
        { name: 'polycont', from: 'GatPoly', to: 'Metal1', cut: [6, 0], size: 160, space: 180, encLo: 70, encHi: 50 },
        { name: 'diffcont', from: 'Activ', to: 'Metal1', cut: [6, 0], size: 160, space: 180, encLo: 70, encHi: 50, lo: [1, 0] },
        { name: 'via1', from: 'Metal1', to: 'Metal2', cut: [19, 0], size: 190, space: 220, encLo: 50, encHi: 50 },
        { name: 'via2', from: 'Metal2', to: 'Metal3', cut: [29, 0], size: 190, space: 220, encLo: 50, encHi: 50 },
        { name: 'via3', from: 'Metal3', to: 'Metal4', cut: [49, 0], size: 190, space: 220, encLo: 50, encHi: 50 },
        { name: 'via4', from: 'Metal4', to: 'Metal5', cut: [66, 0], size: 190, space: 220, encLo: 50, encHi: 50 },
        { name: 'topvia1', from: 'Metal5', to: 'TopMetal1', cut: [125, 0], size: 420, space: 420, encLo: 100, encHi: 420 },
        { name: 'topvia2', from: 'TopMetal1', to: 'TopMetal2', cut: [133, 0], size: 900, space: 1060, encLo: 500, encHi: 500 },
      ],
      boundary: [189, 4],
    },
  };
  const list = () => Object.values(TECHS);
  const get = (id) => TECHS[id] || null;
  const techOfFolder = (dir) => {
    // the Design-folder convention: a .pdk file names the PDK of the folder tree below it
    let d = dir;
    for (let i = 0; i < 12 && d; i++) {
      const t = Host.fs.readText(Host.path.join(d, '.pdk'));
      if (t && TECHS[t.trim()]) return t.trim();
      const up = Host.path.dirname(d);
      if (up === d) break;
      d = up;
    }
    return null;
  };

  // ------------------------------------------------------------ reference libraries
  // { name, tech (null = any), kind: 'analog'|'devices'|'stdcells', readOnly: true }
  // techIds: only the PDK libraries of these technologies (analogLib always); null = all
  function referenceLibs(techIds = null) {
    const out = [{ name: 'analogLib', tech: null, kind: 'analog', readOnly: true, ref: true }];
    for (const t of list()) {
      if (techIds && !techIds.includes(t.id)) continue;
      out.push({ name: t.deviceLib, tech: t.id, kind: 'devices', readOnly: true, ref: true });
      out.push({ name: t.stdcellLib, tech: t.id, kind: 'stdcells', readOnly: true, ref: true });
    }
    return out;
  }
  const refLib = (name) => referenceLibs().find((l) => l.name === name) || null;

  // device record for (lib, cell): analogLib, device library, or null
  function device(lib, cell) {
    if (lib === 'analogLib') return ANALOG[cell] || null;
    for (const t of list()) {
      if (lib === t.deviceLib) {
        const d = t.devices[cell] || t.layoutOnly[cell];
        if (d) { d.cell = cell; d.lib = lib; d.tech = t.id; }
        return d || null;
      }
    }
    return null;
  }
  function deviceCells(lib) {
    if (lib === 'analogLib') return Object.keys(ANALOG);
    for (const t of list()) if (lib === t.deviceLib) return [...Object.keys(t.devices), ...Object.keys(t.layoutOnly)];
    return [];
  }
  const deviceSymbol = (d) => (d && d.sym ? Symbols.builtin(d.sym) : null);
  const defaultParams = (d) => Object.fromEntries((d.params || []).map((p) => [p.n, p.def]));
  // problems of an instance's parameter values that the device's layout generator cannot draw (Check and Save)
  const checkParams = (d, params) => (d && d.check ? d.check({ ...defaultParams(d), ...(params || {}) }) : []);

  // ------------------------------------------------------------ standard cells (from the PDK files)
  const stdCache = new Map();
  function stdcells(techId) {
    if (stdCache.has(techId)) return stdCache.get(techId);
    const t = get(techId);
    const files = t.stdcell();
    const cells = new Map();
    const text = Host.fs.readText(files.spice) || '';
    // join continuation lines, then read .subckt headers
    const joined = text.replace(/\n\+/g, ' ');
    const re = /^\.subckt\s+(\S+)\s+([^\n]*)$/gim;
    let m;
    while ((m = re.exec(joined))) {
      const pins = m[2].split(/\s+/).filter((x) => x && !x.includes('='));
      cells.set(m[1], { name: m[1], pins: pins.map((p) => ({ name: p, dir: 'inout' })) });
    }
    // directions from the Verilog models
    const v = Host.fs.readText(files.verilog) || '';
    const modRe = /\bmodule\s+(\w+)\s*\(([\s\S]*?)\);([\s\S]*?)\bendmodule/g;
    while ((m = modRe.exec(v))) {
      const c = cells.get(m[1]);
      if (!c) continue;
      const body = m[3].replace(/`ifdef\s+\w+|`endif|`else/g, ' ');
      const dirs = {};
      const dre = /\b(input|output|inout)\b(?:\s+wire)?\s+([^;]+);/g;
      let d;
      while ((d = dre.exec(body))) for (const n of d[2].split(',').map((s) => s.trim()).filter(Boolean)) dirs[n] = d[1];
      for (const p of c.pins) {
        if (dirs[p.name]) p.dir = dirs[p.name] === 'input' ? 'in' : dirs[p.name] === 'output' ? 'out' : 'inout';
      }
    }
    for (const c of cells.values()) {
      for (const p of c.pins) if (Symbols.SUPPLY_RE.test(p.name) || Symbols.GROUND_RE.test(p.name)) p.dir = 'inout';
    }
    const rec = { cells, files };
    stdCache.set(techId, rec);
    return rec;
  }
  const stdcellSymbolCache = new Map();
  function stdcellSymbol(techId, cell) {
    const key = techId + '/' + cell;
    if (stdcellSymbolCache.has(key)) return stdcellSymbolCache.get(key);
    const c = stdcells(techId).cells.get(cell);
    if (!c) return null;
    const prefix = get(techId).stdcell().prefix;
    const sym = Symbols.boxSymbol(c.pins, { title: cell.startsWith(prefix) ? cell.slice(prefix.length) : cell, minWidth: 40 });
    stdcellSymbolCache.set(key, sym);
    return sym;
  }

  // ------------------------------------------------------------ layers (KLayout .lyp)
  const layerCache = new Map();
  // [{ l: [layer, datatype], name, fill, frame, dither, visible }] in .lyp order
  function layers(techId) {
    if (layerCache.has(techId)) return layerCache.get(techId);
    const t = get(techId);
    const xml = Host.fs.readText(t.lyp()) || '';
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const out = [];
    const patterns = {};
    let ci = 0;
    for (const cp of doc.querySelectorAll('custom-dither-pattern')) {
      const order = cp.querySelector('order');
      const idx = order ? parseInt(order.textContent, 10) : ci;
      const lines = [...cp.querySelectorAll('pattern line')].map((l) => l.textContent.trim());
      patterns['C' + idx] = lines;
      ci++;
    }
    const seen = new Set();
    const walk = (node) => {
      for (const p of node.children) {
        if (p.tagName !== 'properties') continue;
        const src = (p.querySelector(':scope > source') || {}).textContent || '';
        const mm = /^(\d+)\/(\d+)/.exec(src.trim());
        const sub = [...p.children].filter((c) => c.tagName === 'group-members');
        if (mm) {
          const key = mm[1] + '/' + mm[2];
          if (!seen.has(key)) {
            seen.add(key);
            const name = ((p.querySelector(':scope > name') || {}).textContent || key).replace(/\s*-\s*\d+\/\d+\s*$/, '').trim() || key;
            const fill = (p.querySelector(':scope > fill-color') || {}).textContent || '#808080';
            const frame = (p.querySelector(':scope > frame-color') || {}).textContent || fill;
            const dither = (p.querySelector(':scope > dither-pattern') || {}).textContent || 'I1';
            const vis = ((p.querySelector(':scope > visible') || {}).textContent || 'true') !== 'false';
            out.push({ l: [+mm[1], +mm[2]], key, name, fill, frame, dither, visible: vis, pattern: patterns[dither] || null });
          }
        }
        for (const g of sub) walk({ children: [...g.children].filter((x) => x.tagName === 'properties').length ? g.children : [] });
      }
    };
    walk(doc.documentElement);
    layerCache.set(techId, out);
    return out;
  }
  const layerKey = (l) => l[0] + '/' + l[1];

  // the via record for a layer pair or name
  const via = (techId, name) => (get(techId).vias || []).find((v) => v.name === name) || null;
  const metal = (techId, name) => (get(techId).metals || []).find((m) => m.name === name) || null;

  // ngspice environment for a technology
  function spiceEnv(techId) {
    const t = get(techId);
    return { PDK_ROOT: pdkRoot(), PDK: techId, SPICE_USERINIT_DIR: t.spiceinit() };
  }

  return {
    TECHS, list, get, techOfFolder, referenceLibs, refLib, device, deviceCells, deviceSymbol, defaultParams,
    stdcells, stdcellSymbol, layers, layerKey, via, metal, spiceEnv, siText, ANALOG, pdkRoot, value: q, checkParams, ihpResLvsL,
  };
})();

if (typeof module !== 'undefined') module.exports = { Tech };
