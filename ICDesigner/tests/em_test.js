// node tests/em_test.js — checks src/shared/em.js (EM setup for openEMS): stackup parsing of the PDK's real XML files,
// ports from pins, every validation rule, the runner's job (units: Hz, µm, nm boxes; port layers; boundaries; SUBGND
// patch; time limit, gap check), solver progress lines captured from real openEMS 0.37 runs, the energy decay rate
// and the time to the end criterion replayed on a real 3-port run (tests/fixtures/em/dco_ind_run_progress.log),
// inductor figures of the reference result (tests/fixtures/em/L_2n0_diffport_ref.s1p: the PDK example
// run_inductor_diffport.py, full settings), and the stale-result stamp. Needs the IHP PDK ($PDK_ROOT or ~/eda/pdks). Exit code 1 on any failure.
const fs = require('fs');
const path = require('path');
const os = require('os');
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI } = require('../src/shared/ui.js');
const { Touchstone } = require('../src/shared/touchstone.js');
const { EM } = require('../src/shared/em.js');
EM.use({ parseSI, Touchstone });

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const near = (a, b, tol, name) => ok(Number.isFinite(a) && Math.abs(a - b) <= tol, name, `got ${a}, want ${b} ± ${tol}`);
const show = (name, v) => console.log(name.padEnd(44), typeof v === 'string' ? v : JSON.stringify(v));

// ---------------------------------------------------------------- stackups (real PDK files)
const PDK = process.env.PDK_ROOT || path.join(os.homedir(), 'eda', 'pdks');
const XS = path.join(PDK, 'ihp-sg13g2', 'libs.tech', 'openems', 'XML_stackup');
const latest = EM.parseStackup(fs.readFileSync(path.join(XS, 'latest', 'IHP', 'SG13G2_FDTD_300um.xml'), 'utf8'));
const legacy = EM.parseStackup(fs.readFileSync(path.join(XS, 'legacy', 'SG13G2.xml'), 'utf8'));
eq(latest.layers.map((l) => l.name), ['TopMetal2', 'TopVia2', 'TopMetal1', 'MIM', 'TopVia1', 'MIM_DK', 'Metal5', 'Via4', 'Metal4', 'Via3', 'Metal3', 'Via2', 'Metal2', 'Via1',
  'Metal1', 'Cont', 'RHIGH', 'RPPD', 'RSIL', 'REF_FOR_TRANSISTOR', 'Activ', 'SUBGND', 'LBE', 'BACKSIDEGND'], 'latest: layer names in file order (no DerivedLayer/Operand)');
eq([latest.byName.TopMetal1.gds, latest.byName.TopMetal2.gds, latest.byName.SUBGND.gds, latest.byName.SUBGND.type], [126, 134, 250, 'sheet'], 'latest: TopMetal1 126, TopMetal2 134, SUBGND 250 sheet');
eq([latest.byName.RHIGH.gds, latest.byName.TopVia1.type, latest.byName.GatPoly], [312, 'via', undefined], 'latest: RHIGH layer 312 (the derived layer of the same name is no layer), GatPoly derived only');
eq(legacy.layers.length, 19, 'legacy: 19 layers');
eq([legacy.byName.TopMetal1.gds, legacy.byName.TopMetal2.gds, legacy.byName.SUBGND.gds, legacy.byName.SUBGND.type], [126, 134, 210, 'via'], 'legacy: TopMetal1 126, TopMetal2 134, SUBGND 210 via');
eq([legacy.byName.MIM.gds, legacy.byName.MIM_DK.gds], [36, 36], 'legacy: MIM and MIM_DK share GDS 36');
const synth = EM.parseStackup(`<Stackup><!-- <Layer Name="Hidden" Type="conductor" Layer="9"/> -->
  <Layers><Layer Type='conductor' Layer='7' Name='A'/>
  <Layer Name="B" Layer="=x+1" Type="via" />
  <Layer Name="A" Layer="8" Type="via"/></Layers>
  <DerivedLayers><DerivedLayer Name="D" Layer="300" Operation="OR"><Operand Layer="5"/></DerivedLayer></DerivedLayers></Stackup>`);
eq(synth.layers.map((l) => [l.name, l.type, l.gds]), [['A', 'conductor', 7], ['B', 'via', null], ['A', 'via', 8]], 'synthetic: comments skipped, any attribute order and quotes, expression layer -> null');
eq(synth.byName.A.gds, 7, 'synthetic: byName keeps the first of a duplicate name');
eq(EM.parseStackup('').layers, [], 'empty text: no layers');
eq(EM.parseStackup('<not xml').layers, [], 'broken text: no layers, no exception');

// ---------------------------------------------------------------- ports from pins
const pin = (name, metal, b) => ({ name, metal, b });
const A = pin('A', 'TopMetal1', [0, 0, 1000, 2000]), B = pin('B', 'TopMetal1', [3000, 500, 4000, 3000]);
eq(EM.portBetweenPins(A, B), { name: 'A-B', type: 'inplane', b: [1000, 500, 3000, 2000], layer: 'TopMetal1', dir: 'x', z0: '50' }, 'between pins: A left of B -> gap box, dir x');
eq(EM.portBetweenPins(B, A), { name: 'B-A', type: 'inplane', b: [1000, 500, 3000, 2000], layer: 'TopMetal1', dir: '-x', z0: '50' }, 'between pins: A right of B -> dir -x');
const C = pin('C', 'Metal2', [100, 0, 900, 1000]), D = pin('D', 'Metal2', [0, 4000, 600, 5000]);
eq(EM.portBetweenPins(C, D), { name: 'C-D', type: 'inplane', b: [100, 1000, 600, 4000], layer: 'Metal2', dir: 'y', z0: '50' }, 'between pins: C below D -> dir y, x overlap');
eq(EM.portBetweenPins(D, C).dir, '-y', 'between pins: D above C -> dir -y');
eq(EM.portBetweenPins(pin('A', 'TopMetal1', [1000, 2000, 0, 0]), B).b, [1000, 500, 3000, 2000], 'between pins: unnormalized pin box');
const perr = (a, b, re, name) => { const r = EM.portBetweenPins(a, b); ok(r.error && re.test(r.error), name, JSON.stringify(r)); };
perr(A, pin('B', 'TopMetal2', [3000, 0, 4000, 2000]), /different layers/, 'between pins error: different metals');
perr(A, pin('B', 'TopMetal1', [500, 500, 4000, 3000]), /overlap/, 'between pins error: overlap');
perr(A, pin('B', 'TopMetal1', [1000, 0, 2000, 2000]), /touch/, 'between pins error: touching edges');
perr(A, pin('B', 'TopMetal1', [3000, 2000, 4000, 3000]), /diagonal|no common/, 'between pins error: corner contact only');
perr(A, pin('B', 'TopMetal1', [3000, 2500, 4000, 3000]), /diagonal/, 'between pins error: diagonal, no common extent');
eq(EM.portAtPin(pin('P', 'TopMetal1', [10, 20, -10, -20]), 'SUBGND'), { name: 'P', type: 'via', b: [-10, -20, 10, 20], from: 'SUBGND', to: 'TopMetal1', dir: 'z', z0: '50' }, 'at pin: via port, normalized footprint');
ok(/differ/.test(EM.portAtPin(pin('P', 'Metal1', [0, 0, 1, 1]), 'Metal1').error || ''), 'at pin error: from = pin metal');

// ---------------------------------------------------------------- validation
const S = { ...EM.defaults(), stackup: 'SG13G2.xml' };
const P1 = { id: 'a', n: 1, name: 'P1', type: 'inplane', b: [-22200, 0, 22200, 10000], layer: 'TopMetal1', dir: 'x', z0: '50' };
const V1 = { id: 'b', n: 2, name: 'V', type: 'via', b: [0, 0, 1000, 1000], from: 'SUBGND', to: 'TopMetal1', dir: 'z', z0: '50' };
eq(EM.validate(S, [P1], legacy), [], 'valid: reference setup, one in-plane port');
eq(EM.validate(S, [V1, { ...P1 }], legacy), [], 'valid: two ports in any order');
eq(EM.validate(S, [{ ...V1, n: 1, from: 'GND' }], legacy), [], 'valid: via port from GND (bottom of the simulation box)');
const rule = (setup, ports, re, name, stk = legacy) => { const e = EM.validate(setup, ports, stk); ok(e.some((x) => re.test(x)), name, JSON.stringify(e)); };
rule({ ...S, tlimit: 'x' }, [P1], /time limit \(min\): 'x' is not a number/, 'rule: time limit not a number');
rule({ ...S, tlimit: '-1' }, [P1], /time limit must not be negative/, 'rule: negative time limit');
rule({ ...S, gapCheck: 'ignore' }, [P1], /gap check 'ignore' is not one of refuse, warn/, 'rule: gap check value');
eq(EM.validate({ ...S, tlimit: '0.5', gapCheck: 'warn' }, [P1], legacy), [], 'valid: time limit 0.5 min, gap check warn');
rule(S, [], /no ports/, 'rule: no ports');
rule(S, [{ ...P1, n: 2 }], /1\.\.1 without gaps/, 'rule: numbers not starting at 1');
rule(S, [P1, { ...V1, n: 3 }], /without gaps/, 'rule: gap in numbers');
rule(S, [P1, { ...V1, n: 1 }], /used twice: 1/, 'rule: duplicate numbers');
rule(S, [{ ...P1, b: [0, 0, 0, 1000] }], /no area/, 'rule: degenerate box (zero width)');
rule(S, [{ ...P1, b: [0, 5, 10, 5] }], /no area/, 'rule: degenerate box (zero height)');
rule(S, [{ ...P1, b: null }], /no box/, 'rule: missing box');
rule(S, [{ ...P1, layer: 'Metal9' }], /layer Metal9 is not in the stackup/, 'rule: unknown in-plane layer');
rule(S, [{ ...V1, n: 1, from: 'Poly' }], /from layer Poly is not in the stackup/, 'rule: unknown via from layer');
rule(S, [{ ...V1, n: 1, to: 'TM3' }], /to layer TM3 is not in the stackup/, 'rule: unknown via to layer');
rule(S, [{ ...P1, dir: 'z' }], /in-plane port runs along x or y/, 'rule: in-plane port with dir z');
rule(S, [{ ...P1, dir: '-z' }], /in-plane port runs along x or y/, 'rule: in-plane port with dir -z');
rule(S, [{ ...V1, n: 1, dir: 'x' }], /via port runs along z, not x/, 'rule: via port with dir x');
rule(S, [{ ...V1, n: 1, dir: '-y' }], /via port runs along z, not y/, 'rule: via port with dir -y');
rule(S, [{ ...V1, n: 1, from: 'TopMetal1' }], /same layer/, 'rule: via port from = to');
rule(S, [{ ...P1, dir: 'q' }], /direction 'q'/, 'rule: bad direction');
rule(S, [{ ...P1, type: 'wave' }], /type 'wave'/, 'rule: bad port type');
rule({ ...S, fstart: '30G', fstop: '30G' }, [P1], /must be above fstart/, 'rule: fstop = fstart');
rule({ ...S, fstart: '40G', fstop: '30G' }, [P1], /must be above fstart/, 'rule: fstop < fstart');
rule({ ...S, fstart: '-1G' }, [P1], /negative/, 'rule: negative fstart');
rule({ ...S, fstop: '10M' }, [P1], /M is milli/, 'rule: 10M is 10 mHz (SPICE suffix)');
rule({ ...S, points: '1' }, [P1], /at least 2 frequency points/, 'rule: points < 2');
rule({ ...S, points: '10.5' }, [P1], /whole number/, 'rule: points not integer');
rule({ ...S, cell: '0' }, [P1], /cell size must be above 0/, 'rule: cell = 0');
rule({ ...S, cell: '-1' }, [P1], /cell size must be above 0/, 'rule: cell < 0');
rule({ ...S, cpw: '9' }, [P1], /10 or more/, 'rule: cpw < 10');
rule({ ...S, energy: '0' }, [P1], /below 0 dB/, 'rule: energy = 0 dB');
rule({ ...S, energy: '3' }, [P1], /below 0 dB/, 'rule: energy > 0 dB');
rule({ ...S, boundary: 'abc' }, [P1], /boundary 'abc'/, 'rule: unknown boundary');
for (const k of ['points', 'cell', 'cpw', 'margin', 'energy', 'merge', 'threads', 'subgndMargin']) rule({ ...S, [k]: 'abc' }, [P1], /is not a number/, `rule: non-numeric ${k}`);
rule({ ...S, cell: '2u' }, [P1], /'2u' is not a number/, 'rule: lengths take no SI suffix (µm numbers)');
rule({ ...S, fstop: 'fast' }, [P1], /fstop: 'fast' is not a frequency/, 'rule: non-numeric fstop');
rule({ ...S, fstart: '' }, [P1], /fstart: '' is not a frequency/, 'rule: empty fstart');
rule(S, Array.from({ length: 41 }, (_, i) => ({ ...P1, n: i + 1 })), /41 ports: at most 40/, 'rule: more than 40 ports');
rule(S, [P1, { ...V1, z0: '75' }], /same z0/, 'rule: mixed z0');
rule(S, [{ ...P1, z0: '0' }], /z0 '0' must be a positive number/, 'rule: z0 = 0');
rule(S, Array.from({ length: 10 }, (_, i) => ({ ...P1, n: i + 1 })), /port 10.*GDS 210 is the stackup's layer SUBGND/, 'rule: port layer 210 collides with legacy SUBGND');
rule(S, [P1], /no stackup/, 'rule: no stackup', null);
eq(EM.validate(S, Array.from({ length: 10 }, (_, i) => ({ ...P1, n: i + 1 })), latest), [], 'valid: 10 ports with the latest stackup (SUBGND on 250)');

// ---------------------------------------------------------------- job payload
const J = EM.job(S, [P1], legacy, { mode: 'mesh', workflow: '/w', stackup: '/s.xml', gds: '/g.gds', top: 'L', work: '/o', stamp: 'abc' });
eq(Object.keys(J), ['cmd', 'mode', 'workflow', 'stackup', 'gds', 'top', 'work', 'fstart', 'fstop', 'numfreq', 'refined_cellsize', 'cells_per_wavelength', 'margin',
  'merge_polygon_size', 'energy_limit', 'boundaries', 'numThreads', 'time_limit', 'gap_check', 'timestep', 'ports', 'extra', 'stamp'], 'job: stable key order');
eq([J.time_limit, J.gap_check], [0, 'refuse'], 'job: no time limit, gap check refuse by default');
eq([EM.job({ ...S, tlimit: '1.5', gapCheck: 'warn' }, [P1], legacy).time_limit, EM.job({ ...S, gapCheck: 'warn' }, [P1], legacy).gap_check], [90, 'warn'], 'job: time limit 1.5 min -> 90 s; gap check warn');
{
  const old = { ...S }; delete old.tlimit; delete old.gapCheck;        // a setup saved before the two fields existed
  eq(EM.validate(old, [P1], legacy), [], 'valid: a setup without tlimit and gapCheck (older views)');
  eq([EM.job(old, [P1], legacy).time_limit, EM.job(old, [P1], legacy).gap_check], [0, 'refuse'], 'job: missing tlimit/gapCheck -> none, refuse');
  eq(EM.stampText(old, [P1]), EM.stampText({ ...S, gapCheck: 'warn' }, [P1]), 'stamp: no time limit and the gap check do not count (older results keep their stamp)');
  ok(EM.stampText({ ...S, tlimit: '30' }, [P1]) !== EM.stampText(S, [P1]), 'stamp: a time limit counts');
}
eq([J.fstart, J.fstop, J.numfreq, J.refined_cellsize, J.cells_per_wavelength, J.margin, J.merge_polygon_size, J.energy_limit, J.numThreads],
  [0, 3e10, 401, 1, 20, 200, 1, -50, 0], 'job: numbers (30G -> 3e10 Hz; µm values; dB)');
eq(J.boundaries, ['PEC', 'PEC', 'PEC', 'PEC', 'PEC', 'PEC'], 'job: pec -> six PEC');
eq(EM.job({ ...S, boundary: 'mur' }, [P1], legacy).boundaries, Array(6).fill('MUR'), 'job: mur -> six MUR');
eq(EM.job({ ...S, boundary: 'pml' }, [P1], legacy).boundaries, Array(6).fill('PML_8'), 'job: pml -> six PML_8');
eq(J.ports, [{ n: 1, name: 'P1', gds: 201, type: 'inplane', layer: 'TopMetal1', dir: 'x', z0: 50, b: [-22200, 0, 22200, 10000] }], 'job: in-plane port on GDS 201, box nm');
eq(J.extra, [], 'job: no SUBGND patch without a via port on SUBGND');
eq(EM.job({ ...S, fstop: '500meg', fstart: '1.5k' }, [P1], legacy).fstop, 5e8, 'job: 500meg -> 5e8 Hz');
eq(EM.job({ ...S, fstart: '1.5k' }, [P1], legacy).fstart, 1500, 'job: 1.5k -> 1500 Hz');
const Vb = { ...V1, n: 1, name: 'V1', b: [-30000, 5000, -20000, 15000] }, Vc = { ...V1, n: 2, name: 'V2', b: [20000, 5000, 30000, 15000] };
const J2 = EM.job({ ...S, subgndMargin: '2' }, [Vc, Vb], legacy, { mode: 'run' });
eq(J2.ports.map((p) => [p.n, p.gds, p.from, p.to, p.dir, p.b]), [[1, 201, 'SUBGND', 'TopMetal1', 'z', [-30000, 5000, -20000, 15000]], [2, 202, 'SUBGND', 'TopMetal1', 'z', [20000, 5000, 30000, 15000]]], 'job: ports sorted by n, layers 201, 202');
eq(J2.extra, [{ layer: 'SUBGND', gds: 210, b: [-32000, 3000, 32000, 17000] }], 'job: SUBGND patch (legacy GDS 210) = bbox of the via ports + 2 µm');
eq(EM.job({ ...S, subgndMargin: '0.5' }, [Vb], latest).extra, [{ layer: 'SUBGND', gds: 250, b: [-30500, 4500, -19500, 15500] }], 'job: SUBGND patch (latest GDS 250), margin 0.5 µm');
eq(EM.job(S, [{ ...Vb, from: 'Metal1' }], latest).extra, [], 'job: no patch for via ports off SUBGND');
eq(J2.mode, 'run', 'job: mode');

// ---------------------------------------------------------------- solver progress (lines from openEMS 0.37 runs, verbatim)
const L1 = '[@       20s] Timestep:         2439 || Speed:  225.6 MC/s (8.449e-03 s/TS) || Energy: ~3.46e-24 (- 0.00dB)';
const L2 = '[@     3m27s] Timestep:        29268 || Speed:  274.0 MC/s (6.956e-03 s/TS) || Energy: ~5.31e-19 (- 1.84dB)';
const L3 = '[@    19m17s] Timestep:       165852 || Speed:  273.7 MC/s (6.962e-03 s/TS) || Energy: ~1.34e-20 (-50.08dB)';
const L4 = '[@       17s] Timestep:        27160 || Speed: 1157.1 MC/s (4.272e-04 s/TS) || Energy: ~2.48e-18 (- 0.00dB)';
eq(EM.parseProgress(L1), { timestep: 2439, energyDb: 0, speed: 225.6, energy: 3.46e-24, elapsed: 20, secPerTs: 8.449e-3 }, 'progress: first line (- 0.00dB)');
eq(EM.parseProgress(L2), { timestep: 29268, energyDb: -1.84, speed: 274, energy: 5.31e-19, elapsed: 207, secPerTs: 6.956e-3 }, 'progress: "- 1.84dB", 3m27s');
eq(EM.parseProgress(L3), { timestep: 165852, energyDb: -50.08, speed: 273.7, energy: 1.34e-20, elapsed: 1157, secPerTs: 6.962e-3 }, 'progress: last line, -50.08dB');
eq(EM.parseProgress('[@ 5s] Timestep: 10 || Speed: 1.0 MC/s || Energy: ~1e-20 (-3.00dB)').secPerTs, null, 'progress: no s/TS in the line -> secPerTs null');
eq(EM.parseProgress(L4).speed, 1157.1, 'progress: 4-digit speed');
eq(EM.parseProgress('[@  1h02m03s] Timestep:   5 || Speed:  1.0 MC/s (1.0e-03 s/TS) || Energy: ~1e-20 (-10.00dB)').elapsed, 3723, 'progress: hours');
for (const l of ['RunFDTD: end-criteria of -50.00dB reached after 165852 timesteps (-50.08dB)', 'Time for 165852 iterations with 1905880.00 cells : 1157.42 sec',
  'Speed: 273.10 MCells/s ', 'FDTD timestep is: 1.70778e-15 s; Nyquist rate: 9759 timesteps @3.00008e+10 Hz', '', null]) eq(EM.parseProgress(l), null, `progress: not a progress line: ${JSON.stringify(l)}`);

// ---------------------------------------------------------------- energy decay and time to the end criterion
// the 3-port dco_ind run (inductor3, end criterion -50 dB): excitations 1 and 2 ended at 159720 timesteps, the
// centre-tap excitation 3 at 435600 (2 h 51 min). Replayed line by line, the estimate is compared with the real rest.
{
  const fx = fs.readFileSync(path.join(__dirname, 'fixtures', 'em', 'dco_ind_run_progress.log'), 'utf8').split('\n');
  const exc = [];
  for (const l of fx) { if (l.startsWith('##EM ')) exc.push([]); else { const p = EM.parseProgress(l); if (p && exc.length) exc[exc.length - 1].push(p); } }
  eq(exc.map((e) => [e.length, e[e.length - 1].timestep, e[e.length - 1].elapsed]), [[56, 159720, 3737], [56, 159720, 3931], [151, 435600, 10282]], 'decay fixture: 3 excitations (samples, last timestep, elapsed s)');
  const S3 = exc[2], end = S3[S3.length - 1];
  let worst = 0, checked = 0;
  for (let n = 3; n < S3.length - 2; n++) {
    const s = S3[n - 1];
    if (s.energyDb > -42) continue;
    const d = EM.decay(S3.slice(0, n), -50), rest = end.elapsed - s.elapsed;
    if (!d || !(d.etaSec > 0)) { worst = Infinity; break; }
    worst = Math.max(worst, Math.abs(d.etaSec / rest - 1));
    checked++;
  }
  ok(checked > 50 && worst <= 0.25, `decay: the slow centre-tap excitation from -42 dB on: estimate within 25 % of the real rest (${checked} points, worst ${(worst * 100).toFixed(1)} %)`);
  const at = S3.findIndex((s) => s.timestep >= 287496);
  const d3 = EM.decay(S3.slice(0, at + 1), -50);
  near(d3.rate, 0.031, 0.002, 'decay: 0.031 dB per 1000 timesteps at timestep 287496 (-46.8 dB), as reported (0.03)');
  near(d3.etaSec / 60, 52, 2, 'decay: about 52 min to -50 dB at timestep 287496 (real: 59 min)');
  eq(EM.decay(exc[0].slice(0, 10), -50), null, 'decay: none while the pulse still feeds the energy (0 dB)');
  eq(EM.decay([], -50), null, 'decay: no samples');
  const last = exc[0][exc[0].length - 1];
  eq(EM.decay(exc[0], -50).etaSteps, 0, `decay: at the end criterion the rest is 0 (${last.energyDb} dB)`);
  // synthetic: a rising energy after the peak is no decay; a straight line gives its slope exactly
  const mk = (dbs) => dbs.map((db, i) => ({ timestep: 1000 * (i + 1), energyDb: db, elapsed: i + 1, secPerTs: null }));
  eq(EM.decay(mk([0, -1, -0.5, -0.2]), -50), null, 'decay: energy rising again -> null');
  const dl = EM.decay(mk([0, -5, -10, -15, -20]), -50);
  near(dl.rate, 5, 1e-9, 'decay: straight line -5 dB per 1000 timesteps -> rate 5');
  ok(dl.etaSteps >= 6000 - 1e-6 && dl.etaSteps <= 18000 + 1e-6, 'decay: rest between the straight line (6000 steps) and 3 times it', dl.etaSteps);
  near(dl.etaSec, dl.etaSteps * 1e-3, 1e-9, 'decay: time per timestep from the elapsed times when the line has none (1 ms)');
}

// ---------------------------------------------------------------- figures of the reference result
const refText = fs.readFileSync(path.join(__dirname, 'fixtures', 'em', 'L_2n0_diffport_ref.s1p'), 'utf8');
const net = Touchstone.parse(refText, { name: 'ref.s1p' });
// independent oracle: Z = z0 (1 + S)/(1 − S) at a point, L = Im Z / ω
const oracle = (k) => {
  const sr = net.s[0][0].re[k], si = net.s[0][0].im[k], dr = 1 - sr, di = -si, d = dr * dr + di * di;
  const zr = 50 * ((1 + sr) * dr + si * di) / d, zi = 50 * (si * dr - (1 + sr) * di) / d;
  return { L: zi / (2 * Math.PI * net.freq[k]), Q: zi / zr };
};
const s75 = EM.summary(net, { freq: 75e6 }), s10 = EM.summary(net, { freq: 10.05e9 });
show('summary(75 MHz)', s75);
show('summary(10.05 GHz)', s10);
eq(EM.summary(net, { freq: 10e9 }).freq, 9.975e9, 'summary: 10 GHz -> nearest point 9.975 GHz');
eq([s75.nports, s75.quantity, s75.freq, s10.freq], [1, 'z11', 75e6, 10.05e9], 'summary: 1-port, nearest points 75 MHz and 10.05 GHz (75 MHz grid)');
near(s75.l * 1e9, 1.6467, 5e-5, 'summary: L(75 MHz) = 1.6467 nH');
near(s10.l * 1e9, 1.9708, 5e-5, 'summary: L(10.05 GHz) = 1.9708 nH');
near(s10.peakQ, 20.46, 5e-3, 'summary: peak Q = 20.46');
eq(s10.peakQFreq, 8.55e9, 'summary: peak Q at 8.55 GHz');
near(s10.l, oracle(134).L, 1e-18, 'summary: L(10.05 GHz) = oracle Im(Z)/ω');
near(s10.q, oracle(134).Q, 1e-9, 'summary: Q(10.05 GHz) = oracle Im(Z)/Re(Z)');
ok(s10.srf === null || s10.srf > 10e9, 'summary: self-resonance above 10 GHz or beyond 30 GHz', s10.srf);
// synthetic 1-port with a known self-resonance: R-L series with C across: f_res = 1/(2π sqrt(LC)) for small R
{
  const Lh = 2e-9, Cf = 100e-15, R = 1, fr = 1 / (2 * Math.PI * Math.sqrt(Lh * Cf));
  const lines = ['# Hz S RI R 50'];
  for (let k = 1; k <= 400; k++) {
    const f = k * 0.1e9, w = 2 * Math.PI * f;
    // Z = (R + jωL) ∥ 1/(jωC)
    const ar = R, ai = w * Lh, br = 1 - w * w * Lh * Cf, bi = w * R * Cf, d = br * br + bi * bi;
    const zr = (ar * br + ai * bi) / d, zi = (ai * br - ar * bi) / d;
    const nr = zr - 50, ni = zi, mr = zr + 50, mi = zi, m2 = mr * mr + mi * mi;
    lines.push(`${f} ${(nr * mr + ni * mi) / m2} ${(ni * mr - nr * mi) / m2}`);
  }
  const sy = EM.summary(Touchstone.parse(lines.join('\n'), { nports: 1 }), { freq: 5e9 });
  near(sy.srf / 1e9, fr / 1e9, 0.05, `summary: synthetic self-resonance ${(fr / 1e9).toFixed(3)} GHz (linear interpolation, 100 MHz grid)`);
  near(sy.l, Lh / (1 - (2 * Math.PI * 5e9) ** 2 * Lh * Cf), 1e-11, 'summary: synthetic L(5 GHz) ≈ L/(1 − ω²LC)');
}
// 2-port: symmetric T network, arms Za, shunt Zb: Z = [[Za+Zb, Zb], [Zb, Za+Zb]], zdiff = z11 - z12 - z21 + z22 = 2 Za.
// S from the even and odd modes: s_e = (Za+2Zb-z0)/(Za+2Zb+z0), s_o = (Za-z0)/(Za+z0), S11 = (s_e+s_o)/2, S21 = (s_e-s_o)/2
{
  const cdiv = (a, b) => { const d = b.re * b.re + b.im * b.im; return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d }; };
  const rows = ['# Hz S RI R 50'];
  for (const f of [1e9, 2e9]) {
    const w = 2 * Math.PI * f;
    const Za = { re: 1.5, im: w * 0.5e-9 }, Zb = { re: 10, im: -1 / (w * 1e-12) };
    const ze = { re: Za.re + 2 * Zb.re, im: Za.im + 2 * Zb.im };
    const se = cdiv({ re: ze.re - 50, im: ze.im }, { re: ze.re + 50, im: ze.im }), so = cdiv({ re: Za.re - 50, im: Za.im }, { re: Za.re + 50, im: Za.im });
    const s11 = { re: (se.re + so.re) / 2, im: (se.im + so.im) / 2 }, s21 = { re: (se.re - so.re) / 2, im: (se.im - so.im) / 2 };
    rows.push(`${f} ${s11.re} ${s11.im} ${s21.re} ${s21.im} ${s21.re} ${s21.im} ${s11.re} ${s11.im}`);
  }
  const s2 = EM.summary(Touchstone.parse(rows.join('\n'), { nports: 2 }), { freq: 1e9 });
  eq(s2.quantity, 'diff', 'summary: 2-port uses ldiff/qdiff/rdiff');
  near(s2.l, 1e-9, 1e-17, 'summary: 2-port T network ldiff = 2 x 0.5 nH');
  near(s2.r, 3, 1e-9, 'summary: 2-port T network rdiff = 2 x 1.5 ohm');
}
ok(/1-port or 2-port/.test(EM.summary({ nports: 3, freq: new Float64Array(1), s: [] }).error || ''), 'summary: 3-port -> error');

// ---------------------------------------------------------------- stamp
const gdsBytes = (date, x) => {
  const recs = [];
  const r = (type, dt, payload) => { const b = Buffer.alloc(4 + payload.length); b.writeUInt16BE(4 + payload.length, 0); b[2] = type; b[3] = dt; Buffer.from(payload).copy(b, 4); recs.push(b); };
  const i16 = (v) => { const b = Buffer.alloc(2 * v.length); v.forEach((n, i) => b.writeInt16BE(n, 2 * i)); return b; };
  const i32 = (v) => { const b = Buffer.alloc(4 * v.length); v.forEach((n, i) => b.writeInt32BE(n, 4 * i)); return b; };
  r(0x00, 2, i16([600])); r(0x01, 2, i16([...date, ...date])); r(0x02, 6, Buffer.from('LIB\0')); r(0x05, 2, i16([...date, ...date])); r(0x06, 6, Buffer.from('TOP\0'));
  r(0x08, 0, []); r(0x0d, 2, i16([126])); r(0x0e, 2, i16([0])); r(0x10, 3, i32([0, 0, x, 0, x, 1000, 0, 1000, 0, 0])); r(0x11, 0, []); r(0x07, 0, []); r(0x04, 0, []);
  return new Uint8Array(Buffer.concat(recs));
};
const g1 = EM.gdsDigest(gdsBytes([2026, 11, 29, 12, 0, 0], 500)), g2 = EM.gdsDigest(gdsBytes([2027, 1, 2, 3, 4, 5], 500)), g3 = EM.gdsDigest(gdsBytes([2026, 11, 29, 12, 0, 0], 501));
ok(g1 === g2, 'stamp: GDS digest ignores the BGNLIB/BGNSTR dates', `${g1} ${g2}`);
ok(g1 !== g3, 'stamp: GDS digest sees a 1 nm change', `${g1} ${g3}`);
eq(EM.stampText({ ...S, threads: '8' }, [V1, P1]), EM.stampText(S, [{ ...P1, id: 'zz', name: 'other' }, V1]), 'stamp: threads, port order, ids and names do not count');
ok(EM.stampText({ ...S, cell: '2' }, [P1]) !== EM.stampText(S, [P1]), 'stamp: the cell size counts');
ok(EM.stampText(S, [{ ...P1, b: [-22200, 0, 22200, 10001] }]) !== EM.stampText(S, [P1]), 'stamp: the port box counts');

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
