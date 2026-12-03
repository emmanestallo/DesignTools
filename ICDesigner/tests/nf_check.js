// node tests/nf_check.js <out-dir> [--sky] — the noise figure (nf) and S-parameter (sp) analyses of the registry
// (src/ana/analyses.js) on real ngspice runs: each deck is a hand-written netlist (as the netlister writes it) with the
// control lines the registry generates, run by tests/sim.sh (the tool's ngspice environment), then the registry's
// post-processing (sweep assembly, noise figure, port renaming) on the raw files. Checks:
//   a. 20/100/20 Ω T attenuator, 50 Ω source resistor and 50 Ω load (left out): NF = 10·log10(1/G_av) at the simulation
//      temperature and referred to 290 K (1 + (F − 1)·T/290), within 0.005 dB
//   b. 50 Ω source, 50 Ω shunt, ideal voltage amplifier (VCVS): NF = 10·log10(2), within 0.005 dB
//   c. the attenuator between two 50 Ω ports: sp's NF equals nf's (port input), and NFmin = 10·log10(exp(2·acosh(1.2)))
//      (maximum available gain at the image impedance), within 0.005 dB
//   d. IHP sg13_lv_nmos common-source stage (ideal inductor feeds, 2.4 GHz) swept in VGS: NF and NFmin curves with an
//      interior minimum; each point equal to a separate single-point deck (0.002 dB); the design-variable sweep equal to
//      the source sweep (0.002 dB); nf (port input) equal to sp's NF (0.02 dB); F(50 Ω) = Fmin + 4 Rn/Z0 |Γopt|²/|1+Γopt|²
//      (0.01 dB) and NFmin ≤ NF at every point; at two biases the source impedance Zopt realised by R + L or C gives a
//      noise figure (source-resistor method) equal to NFmin (0.02 dB); drain current density at the NFmin optimum
//   e. port numbering: ports numbered the other way round (input 2, output 1) with the same input/output choice give the
//      same noise results and renamed S-parameters; input and output swapped give the reverse direction's noise
//   f. the circuit after a swept analysis: op after the sweeps equals op without them
//   g. cost of a sweep point: source (alter), design variable (alterparam + reset), temperature (option temp)
//   --sky: the NFmin curve of sky130's nfet_01v8 as well (one deck, about 10 s)
// Writes <out-dir>/nf_check.json; exit code 1 on any failure.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI, fmtSI, spiceNum } = require('../src/shared/ui.js');
const { Analyses: A } = require('../src/ana/analyses.js');
const { Netlist } = require('../src/shared/netlist.js');
const { Raw } = require('../src/shared/raw.js');
const { Expr } = require('../src/shared/expr.js');
A.use({ parseSI, fmtSI, spiceNum });

const OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'icd_nf_check'));
const SKY = process.argv.includes('--sky');
fs.mkdirSync(OUT, { recursive: true });
const PDK_ROOT = process.env.PDK_ROOT || path.join(os.homedir(), 'eda', 'pdks');
const SIM = path.join(__dirname, 'sim.sh');
const R = { checks: [], numbers: {} };
const check = (name, ok, got) => { R.checks.push({ name, ok: !!ok, got }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${got !== undefined ? ' — ' + (typeof got === 'string' ? got : JSON.stringify(got)) : ''}`); };
const db = (x) => 10 * Math.log10(x);
const f4 = (x) => (Number.isFinite(x) ? +x.toFixed(4) : x);

// a deck: netlist lines + the registry's control lines for the analyses `an` -> run ngspice -> post-process
function run(name, tech, netlist, an, ctx, { temp = '27' } = {}) {
  const dir = path.join(OUT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const c = { sim: 'ngspice', net: Netlist.net, temp, vars: {}, sources: [], ports: [], resistors: [], models: true, ...ctx };
  const lines = A.ngspiceLines(an, c);
  const deck = [`* ${name}`, ...netlist, `.temp ${temp}`, '.control', 'set filetype=binary', ...lines, 'quit', '.endc', '.end', ''].join('\n');
  const cir = path.join(dir, 'input.cir');
  fs.writeFileSync(cir, deck);
  const t0 = Date.now();
  const p = spawnSync('bash', [SIM, tech, cir], { encoding: 'utf8' });
  const ms = Date.now() - t0;
  const log = fs.existsSync(path.join(dir, 'input.log')) ? fs.readFileSync(path.join(dir, 'input.log'), 'utf8') : '';
  if (p.status !== 0 || /^Error|simulation\(s\) aborted|fatal/im.test(log)) throw new Error(`${name}: ngspice failed (rc ${p.status}): ${(log.match(/^(Error|.*aborted|.*fatal).*$/im) || [''])[0]}`);
  const io = {
    read: (k) => { const f = path.join(dir, k + '.raw'); return fs.existsSync(f) ? Raw.parse(new Uint8Array(fs.readFileSync(f))) : null; },
    write: (k, plot) => fs.writeFileSync(path.join(dir, k + '.raw'), Raw.write(plot)),
  };
  const errs = A.postProcess(an, c, io);
  if (errs.length) throw new Error(`${name}: ${errs.join('; ')}`);
  for (const k of A.expectedFiles(an, c)) if (!io.read(k)) throw new Error(`${name}: no ${k}.raw`);
  return { read: (k) => (io.read(k) || [])[0], ms, deck };
}
const vec = (plot, n) => { const i = plot.vars.findIndex((v) => v.name === n); if (i < 0) throw new Error(`no ${n} in ${plot.plotname}`); return { re: plot.re[i], im: plot.im ? plot.im[i] : null }; };
const val = (plot, n, k = 0) => vec(plot, n).re[k];
const analyses = (patch) => { const an = A.migrate({}, { vdd: 1.2 }); an.op.enabled = false; an.tran.enabled = false; for (const [k, v] of Object.entries(patch)) Object.assign(an[k], { added: true, enabled: true }, v); return an; };
const src = (elem, acm = '1', port = false) => ({ elem, kind: elem[0].toUpperCase(), port, acm });

// ---------------------------------------------------------------- a. T attenuator, resistor source
const ATT = ['R1 a m 20', 'R2 m out 20', 'Rsh m 0 100'];
const LOSS = (() => { const voc = 100 / 170, zout = 20 + 1 / (1 / 100 + 1 / 70); return 1 / ((voc * voc / (4 * zout)) * 4 * 50); })();   // 1/G_av
{
  const nl = ['Vin in 0 dc 0 ac 1', 'Rs in a 50', ...ATT, 'RL out 0 50'];
  const ctx = { sources: [src('Vin')], resistors: ['RL', 'Rs'] };
  const nf = { src: 'Vin', out: 'out', rs: 'Rs', rload: 'RL', type: 'lin', points: '2', fstart: '1meg', fstop: '1g' };
  const s = run('att_sim', 'sky130A', nl, analyses({ nf }), ctx).read('nf');
  const T = 300.15;
  R.numbers.att = { L: LOSS, nf_sim_expected: db(LOSS), nf_sim: val(s, 'nf'), nf_290_expected: db(1 + (LOSS - 1) * T / 290) };
  check('a. attenuator NF (simulation temperature) = 10·log10(1/G_av) within 0.005 dB', Math.abs(val(s, 'nf') - db(LOSS)) < 0.005 && Math.abs(val(s, 'nf', 1) - db(LOSS)) < 0.005, `${f4(val(s, 'nf'))} dB vs ${f4(db(LOSS))} dB`);
  const s2 = run('att_290', 'sky130A', nl, analyses({ nf: { ...nf, tref: '290' } }), ctx).read('nf');
  R.numbers.att.nf_290 = val(s2, 'nf');
  check('a. attenuator NF referred to 290 K = 10·log10(1 + (L−1)·300.15/290) within 0.005 dB', Math.abs(val(s2, 'nf') - db(1 + (LOSS - 1) * T / 290)) < 0.005, `${f4(val(s2, 'nf'))} dB vs ${f4(db(1 + (LOSS - 1) * T / 290))} dB`);
}
// ---------------------------------------------------------------- b. shunt resistor before an ideal amplifier
{
  const nl = ['Vin in 0 dc 0 ac 1', 'Rs in a 50', 'Rp a 0 50', 'E1 out 0 a 0 10'];
  const s = run('vcvs', 'sky130A', nl, analyses({ nf: { src: 'Vin', out: 'out', rs: 'Rs', type: 'lin', points: '1', fstart: '1meg', fstop: '1meg' } }), { sources: [src('Vin')], resistors: ['Rp', 'Rs'] }).read('nf');
  R.numbers.vcvs = { nf: val(s, 'nf'), expected: db(2) };
  check('b. 50 Ω shunt before an ideal amplifier: NF = 3.0103 dB within 0.005 dB', Math.abs(val(s, 'nf') - db(2)) < 0.005, `${f4(val(s, 'nf'))} dB`);
}
// ---------------------------------------------------------------- c. attenuator between ports: sp NF, NFmin and nf
{
  const nl = ['V1 a 0 dc 0 ac 1 portnum 1 z0 50', ...ATT, 'V2 out 0 dc 0 ac 0 portnum 2 z0 50'];
  const ctx = { sources: [src('V1', '1', true), src('V2', '0', true)], ports: [{ elem: 'V1', inst: 'P1', num: 1, z0: '50' }, { elem: 'V2', inst: 'P2', num: 2, z0: '50' }] };
  const r = run('att_ports', 'sky130A', nl, analyses({ nf: { src: 'V1', out: 'out', type: 'lin', points: '1', fstart: '1g', fstop: '1g' }, sp: { inport: 'V1', outport: 'V2', type: 'lin', points: '1', fstart: '1g', fstop: '1g' } }), ctx);
  const nfp = val(r.read('nf'), 'nf'), sp = r.read('sp');
  const nfmin = 10 * Math.log10(Math.exp(2 * Math.acosh(1.2)));
  R.numbers.att_ports = { nf_port: nfp, sp_nf: val(sp, 'nf'), sp_nfmin: val(sp, 'nfmin'), nfmin_expected: nfmin, sopt: [val(sp, 'sopt'), vec(sp, 'sopt').im[0]] };
  check('c. attenuator: sp NF = nf (port input) within 0.005 dB', Math.abs(val(sp, 'nf') - nfp) < 0.005 && Math.abs(nfp - db(LOSS)) < 0.005, `sp ${f4(val(sp, 'nf'))} dB, nf ${f4(nfp)} dB`);
  check('c. attenuator: NFmin = 10·log10(exp(2·acosh(1.2))) = 5.4058 dB within 0.005 dB', Math.abs(val(sp, 'nfmin') - nfmin) < 0.005, `${f4(val(sp, 'nfmin'))} dB`);
  const g = val(sp, 'sopt');
  check('c. attenuator: Zopt = image impedance 66.33 Ω', Math.abs(50 * (1 + g) / (1 - g) - Math.sqrt(120 * (20 + 2000 / 120))) < 0.05, `${(50 * (1 + g) / (1 - g)).toFixed(3)} Ω`);
}

// ---------------------------------------------------------------- d. IHP common-source stage
const IHP = (vg, { pin = 1, pout = 2, input = null } = {}) => [`.param vg=${vg}`, `.lib "${PDK_ROOT}/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib" mos_tt`,
  'VDD vdd 0 dc 1.2', 'VG vg 0 dc {vg}', ...(input || [`V1 in 0 dc 0 ac 1 portnum ${pin} z0 50`]), 'C1 in g 10p', 'L1 vg g 1u',
  'XM1 d g 0 0 sg13_lv_nmos w=20u l=0.13u ng=4 m=1', 'LD vdd d 1u', 'C2 d out 10p', `V2 out 0 dc 0 ac 0 portnum ${pout} z0 50`];
const W_UM = 20, F0 = '2.4g', VALS = { swstart: '0.4', swstop: '1.2', swstep: '0.025' };
const ports = (n1 = 1, n2 = 2) => [{ elem: 'V1', inst: 'P1', num: n1, z0: '50' }, { elem: 'V2', inst: 'P2', num: n2, z0: '50' }];
const ihpCtx = (n1, n2) => ({ sources: [src('V1', '1', true), src('V2', '0', true), src('VDD', '0'), src('VG', '0')], ports: ports(n1, n2), vars: { vg: '0.6' } });
const vg = A.sweepValues(VALS).vals;
let sweep;
{
  const an = analyses({ dc: { src: 'VG', start: '0.4', stop: '1.2', step: '0.025' },
    nf: { src: 'V1', out: 'out', sweep: 'source', swsrc: 'VG', freq: F0, ...VALS },
    sp: { inport: 'V1', outport: 'V2', sweep: 'source', swsrc: 'VG', freq: F0, ...VALS } });
  const r = run('lna_src', 'ihp-sg13g2', IHP(0.6), an, ihpCtx());
  const nf = r.read('nf'), sp = r.read('sp'), dc = r.read('dc');
  sweep = { nf: vec(nf, 'nf').re, spnf: vec(sp, 'nf').re, nfmin: vec(sp, 'nfmin').re, rn: vec(sp, 'rn').re, sopt: vec(sp, 'sopt'), id: Array.from(vec(dc, 'i(vdd)').re, (x) => -x) };
  check('d. swept results: the scale is the source (vg, volts), one point per value', nf.vars[0].name === 'vg' && sp.vars[0].name === 'vg' && nf.n === vg.length && sp.n === vg.length && Math.abs(nf.re[0][1] - 0.425) < 1e-12, `${nf.vars[0].name} ${sp.vars[0].name} ${nf.n} points`);
  const cx = Expr.plotContext(sp), cn = Expr.plotContext(nf);
  const mn = { nfmin: Expr.run('ymin(nfmin)', cx), vopt: Expr.run('xmin(nfmin)', cx), nf: Expr.run('ymin(nf)', cn), vnf: Expr.run('xmin(nf)', cn) };
  const k = vg.findIndex((v) => v === mn.vopt);
  mn.id_ma = sweep.id[k] * 1e3; mn.jd_ma_per_um = sweep.id[k] * 1e3 / W_UM;
  R.numbers.lna = { vgs: vg, nf: Array.from(sweep.nf, f4), nfmin: Array.from(sweep.nfmin, f4), rn: Array.from(sweep.rn, (x) => +x.toFixed(2)), id_ma: sweep.id.map((x) => +(x * 1e3).toFixed(4)), min: mn };
  check('d. NFmin(VGS) has an interior minimum', mn.vopt > vg[0] && mn.vopt < vg[vg.length - 1], `NFmin ${f4(mn.nfmin)} dB at VGS ${mn.vopt} V, Id ${mn.id_ma.toFixed(3)} mA = ${mn.jd_ma_per_um.toFixed(3)} mA/µm`);
  check('d. NF(VGS) (nf analysis) has an interior minimum', mn.vnf > vg[0] && mn.vnf < vg[vg.length - 1], `NF ${f4(mn.nf)} dB at VGS ${mn.vnf} V`);
  let dmax = 0;
  for (let i = 0; i < vg.length; i++) dmax = Math.max(dmax, Math.abs(sweep.nf[i] - sweep.spnf[i]));
  check('d. nf (port input, noiseless output port) = sp NF at every point within 0.02 dB', dmax < 0.02, `max |Δ| ${dmax.toExponential(2)} dB`);
  let cmax = 0, le = true;
  for (let i = 0; i < vg.length; i++) {
    const gr = sweep.sopt.re[i], gi = sweep.sopt.im[i];
    const F = 10 ** (sweep.nfmin[i] / 10) + 4 * (sweep.rn[i] / 50) * (gr * gr + gi * gi) / ((1 + gr) ** 2 + gi * gi);
    cmax = Math.max(cmax, Math.abs(db(F) - sweep.spnf[i]));
    if (sweep.nfmin[i] > sweep.spnf[i] + 1e-9) le = false;
  }
  check('d. F(50 Ω) = Fmin + 4·Rn/Z0·|Γopt|²/|1+Γopt|² at every point within 0.01 dB; NFmin ≤ NF', cmax < 0.01 && le, `max |Δ| ${cmax.toExponential(2)} dB`);
  R.numbers.lna.ms_src = r.ms;
}
{
  // the same sweeps through the design variable vg (alterparam + reset)
  const an = analyses({ nf: { src: 'V1', out: 'out', sweep: 'var', swvar: 'vg', freq: F0, ...VALS }, sp: { inport: 'V1', outport: 'V2', sweep: 'var', swvar: 'vg', freq: F0, ...VALS } });
  const r = run('lna_var', 'ihp-sg13g2', IHP(0.6), an, ihpCtx());
  const nf = vec(r.read('nf'), 'nf').re, nfmin = vec(r.read('sp'), 'nfmin').re;
  let d = 0;
  for (let i = 0; i < vg.length; i++) d = Math.max(d, Math.abs(nf[i] - sweep.nf[i]), Math.abs(nfmin[i] - sweep.nfmin[i]));
  check('d. design-variable sweep = source sweep (nf and nfmin) within 0.002 dB', d < 0.002 && r.read('sp').vars[0].name === 'vg', `max |Δ| ${d.toExponential(2)} dB`);
}
{
  // every point: a deck of its own, the bias as a .param, no loop
  let d = 0, worst = null;
  for (let i = 0; i < vg.length; i++) {
    const an = analyses({ nf: { src: 'V1', out: 'out', type: 'lin', points: '1', fstart: F0, fstop: F0 }, sp: { inport: 'V1', outport: 'V2', type: 'lin', points: '1', fstart: F0, fstop: F0 } });
    const r = run(`lna_pt${i}`, 'ihp-sg13g2', IHP(vg[i]), an, ihpCtx());
    const e = Math.max(Math.abs(val(r.read('nf'), 'nf') - sweep.nf[i]), Math.abs(val(r.read('sp'), 'nfmin') - sweep.nfmin[i]), Math.abs(val(r.read('sp'), 'nf') - sweep.spnf[i]));
    if (e > d) { d = e; worst = vg[i]; }
    fs.rmSync(path.join(OUT, `lna_pt${i}`), { recursive: true, force: true });
  }
  check(`d. every swept point (${vg.length}) = a separate single-point deck (nf, sp NF, NFmin) within 0.002 dB`, d < 0.002, `max |Δ| ${d.toExponential(2)} dB${worst != null ? ' at VGS ' + worst : ''}`);
}
{
  // NFmin from the source impedance Zopt: R + L (or C) in series, the source-resistor method
  const pick = [vg.indexOf(R.numbers.lna.min.vopt), vg.indexOf(0.5)];
  const res = [];
  for (const i of pick) {
    const g = { re: sweep.sopt.re[i], im: sweep.sopt.im[i] };
    const den = (1 - g.re) ** 2 + g.im ** 2;
    const zr = 50 * (1 - g.re * g.re - g.im * g.im) / den, zi = 50 * 2 * g.im / den;
    const w = 2 * Math.PI * 2.4e9;
    const xel = zi >= 0 ? `Lsrc x in ${zi / w}` : `Csrc x in ${-1 / (w * zi)}`;
    // the output stays a noiseless 50 Ω port (the only port: number 1)
    const nl = IHP(vg[i], { input: ['Vs s 0 dc 0 ac 1', `Rsrc s x ${zr}`, xel], pout: 1 });
    const r = run(`lna_zopt${i}`, 'ihp-sg13g2', nl, analyses({ nf: { src: 'Vs', out: 'out', rs: 'Rsrc', type: 'lin', points: '1', fstart: F0, fstop: F0 } }),
      { sources: [src('Vs'), src('V2', '0', true)], resistors: ['Rsrc'], ports: [{ elem: 'V2', inst: 'P2', num: 1, z0: '50' }] });
    const v = val(r.read('nf'), 'nf');
    res.push({ vgs: vg[i], zopt: [+zr.toFixed(2), +zi.toFixed(2)], nf_at_zopt: f4(v), nfmin: f4(sweep.nfmin[i]), diff: +(v - sweep.nfmin[i]).toExponential(2) });
  }
  R.numbers.zopt = res;
  check('d. NF with the source impedance Zopt (R + jX, noise analysis) = NFmin within 0.02 dB at two biases', res.every((x) => Math.abs(x.diff) < 0.02), res);
}

// ---------------------------------------------------------------- e. port numbering
{
  const at = { type: 'lin', points: '1', fstart: F0, fstop: F0 };
  // ports numbered input 2, output 1: the deck renumbers (portMap) so that the input is port 1
  const ctx = ihpCtx(2, 1);
  const an = analyses({ sp: { inport: 'V1', outport: 'V2', ...at } });
  const map = A.deckPortMap(an, { sim: 'ngspice', ...ctx });
  const nl = IHP(0.9, { pin: map ? map[2] : 2, pout: map ? map[1] : 1 });
  const rev = run('lna_portrev', 'ihp-sg13g2', nl, an, ctx).read('sp');
  const nor = run('lna_portnor', 'ihp-sg13g2', IHP(0.9), an, ihpCtx()).read('sp');
  const cmp = ['nf', 'nfmin', 'rn'].map((n) => Math.abs(val(rev, n) - val(nor, n)));
  const s12 = vec(rev, 's_1_2'), s21 = vec(nor, 's_2_1');
  check('e. ports numbered the other way round: deck map {2: 1, 1: 2}', JSON.stringify(map) === JSON.stringify({ 1: 2, 2: 1 }), map);
  check('e. same nf, nfmin, rn with input = port 2, output = port 1', Math.max(...cmp) < 1e-9, cmp);
  check('e. s_1_2 of the reversed numbering = s_2_1 of the normal one (renamed back)', Math.abs(s12.re[0] - s21.re[0]) < 1e-12 && Math.abs(s12.im[0] - s21.im[0]) < 1e-12, [s12.re[0], s12.im[0]]);
  // input and output swapped in the analysis: the reverse direction of a transistor stage
  const an2 = analyses({ sp: { inport: 'V2', outport: 'V1', ...at } });
  const map2 = A.deckPortMap(an2, { sim: 'ngspice', ...ihpCtx() });
  const sw = run('lna_swap', 'ihp-sg13g2', IHP(0.9, { pin: map2[1], pout: map2[2] }), an2, ihpCtx()).read('sp');
  R.numbers.port_order = { normal: { nf: val(nor, 'nf'), nfmin: val(nor, 'nfmin') }, swapped: { nf: val(sw, 'nf'), nfmin: val(sw, 'nfmin') } };
  check('e. input and output swapped: different (reverse) noise results, S-parameters still by the designer\'s numbers', Math.abs(val(sw, 'nfmin') - val(nor, 'nfmin')) > 1 && Math.abs(vec(sw, 's_2_1').re[0] - s21.re[0]) < 1e-12,
    `NFmin ${f4(val(nor, 'nfmin'))} dB forward, ${f4(val(sw, 'nfmin'))} dB reverse`);
}

// ---------------------------------------------------------------- f. the circuit after the sweeps is the netlisted one
{
  const swept = analyses({ op: {}, nf: { src: 'V1', out: 'out', sweep: 'source', swsrc: 'VG', freq: F0, ...VALS }, sp: { inport: 'V1', outport: 'V2', sweep: 'var', swvar: 'vg', freq: F0, ...VALS }, ac: { sweep: 'temp', swvalues: '-40 125', freq: F0 } });
  // op runs first in the deck: a second op after the sweeps, through the extra control lines (as a user would)
  const c = { sim: 'ngspice', net: Netlist.net, temp: '27', ...ihpCtx() };
  const lines = A.ngspiceLines(swept, c);
  const dir = path.join(OUT, 'lna_restore');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'input.cir'), ['* restore', ...IHP(0.6), '.temp 27', '.control', 'set filetype=binary', ...lines, 'op', 'write op_after.raw all', 'quit', '.endc', '.end', ''].join('\n'));
  spawnSync('bash', [SIM, 'ihp-sg13g2', path.join(dir, 'input.cir')], { encoding: 'utf8' });
  const rd = (f) => Raw.parse(new Uint8Array(fs.readFileSync(path.join(dir, f))))[0];
  const before = rd('op.raw'), after = rd('op_after.raw');
  let d = 0;
  for (const v of before.vars) d = Math.max(d, Math.abs(before.re[before.vars.indexOf(v)][0] - val(after, v.name)));
  check('f. op after a source, a design-variable and a temperature sweep = op before them', d < 1e-12, `max |Δ| ${d}`);
}

// ---------------------------------------------------------------- g. cost of a sweep point
{
  const cost = {};
  for (const [kind, patch] of [['source', { sweep: 'source', swsrc: 'VG' }], ['var', { sweep: 'var', swvar: 'vg' }], ['temp', { sweep: 'temp' }]]) {
    const one = analyses({ sp: { inport: 'V1', outport: 'V2', freq: F0, ...patch, swvalues: '0.6' } });
    const many = analyses({ sp: { inport: 'V1', outport: 'V2', freq: F0, ...patch, swvalues: Array.from({ length: 101 }, (_, i) => (kind === 'temp' ? -40 + 1.65 * i : 0.4 + 0.008 * i).toFixed(3)).join(' ') } });
    const t1 = run(`cost_${kind}_1`, 'ihp-sg13g2', IHP(0.6), one, ihpCtx()).ms;
    const t2 = run(`cost_${kind}_101`, 'ihp-sg13g2', IHP(0.6), many, ihpCtx()).ms;
    cost[kind] = { ms_1: t1, ms_101: t2, ms_per_point: +((t2 - t1) / 100).toFixed(2) };
  }
  R.numbers.cost_ihp = cost;
  check('g. cost per sweep point (IHP, sp with noise, 101 points vs 1)', true, cost);
}

// ---------------------------------------------------------------- sky130 (optional)
if (SKY) {
  const nl = (v) => [`.param vg=${v}`, `.lib "${PDK_ROOT}/sky130A/libs.tech/ngspice/sky130.lib.spice" tt`, 'VDD vdd 0 dc 1.8', 'VG vg 0 dc {vg}', 'V1 in 0 dc 0 ac 1 portnum 1 z0 50', 'C1 in g 10p', 'L1 vg g 1u',
    'XM1 d g 0 0 sky130_fd_pr__nfet_01v8 L=0.15 W=20 nf=4 mult=1 m=1', 'LD vdd d 1u', 'C2 d out 10p', 'V2 out 0 dc 0 ac 0 portnum 2 z0 50'];
  const sv = { swstart: '0.4', swstop: '1.8', swstep: '0.05' };
  const r = run('sky_src', 'sky130A', nl(0.8), analyses({ dc: { src: 'VG', start: '0.4', stop: '1.8', step: '0.05' }, sp: { inport: 'V1', outport: 'V2', sweep: 'source', swsrc: 'VG', freq: F0, ...sv } }),
    { ...ihpCtx(), vars: { vg: '0.8' } });
  const sp = r.read('sp'), cx = Expr.plotContext(sp);
  const vals = A.sweepValues(sv).vals, vopt = Expr.run('xmin(nfmin)', cx), id = -val(r.read('dc'), 'i(vdd)', vals.indexOf(vopt));
  R.numbers.sky = { nfmin: Array.from(vec(sp, 'nfmin').re, f4), vopt, nfmin_min: Expr.run('ymin(nfmin)', cx), id_ma: id * 1e3, jd_ma_per_um: id * 1e3 / 20, ms: r.ms };
  check('sky130 nfet_01v8: NFmin(VGS) has an interior minimum', vopt > vals[0] && vopt < vals[vals.length - 1], `NFmin ${f4(R.numbers.sky.nfmin_min)} dB at VGS ${vopt} V, ${(id * 1e3 / 20).toFixed(3)} mA/µm`);
}

R.pass = R.checks.every((c) => c.ok);
fs.writeFileSync(path.join(OUT, 'nf_check.json'), JSON.stringify(R, null, 1));
console.log(`${R.checks.filter((c) => c.ok).length}/${R.checks.length} checks pass — ${path.join(OUT, 'nf_check.json')}`);
process.exit(R.pass ? 0 : 1);
