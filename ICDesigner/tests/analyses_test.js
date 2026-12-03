// node tests/analyses_test.js — the analysis registry (src/ana/analyses.js): the ngspice control lines of every analysis
// for a fixed state (exact text), the Xyce statements, the checks (issues) and the required fields, the migration of a
// state of an older version, the noise figure on synthetic noise plots (resistor and port source, load left out, 290 K),
// the assembly of a swept analysis into one plot, the RF port renumbering of the S-parameter analysis, and the helpers
// it relies on elsewhere (Raw: kinds, dB vectors real, round trip; Expr.names; PlotMath.sweepSegments).
// Exit code 1 on any failure.
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI, fmtSI, spiceNum } = require('../src/shared/ui.js');
const { Analyses: A } = require('../src/ana/analyses.js');
const { Netlist } = require('../src/shared/netlist.js');
const { Raw } = require('../src/shared/raw.js');
const { Expr } = require('../src/shared/expr.js');
const { PlotMath } = require('../src/wave/plotmath.js');
A.use({ parseSI, fmtSI, spiceNum });

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `\n  got  ${JSON.stringify(a)}\n  want ${JSON.stringify(b)}`);
const near = (a, b, tol, name) => ok(Math.abs(a - b) <= tol, name, `got ${a}, want ${b} ± ${tol}`);

// ---------------------------------------------------------------- a fixed design context
const ctx = {
  sim: 'ngspice', net: Netlist.net,
  sources: [{ elem: 'V1', kind: 'V', port: true, acm: '1' }, { elem: 'V2', kind: 'V', port: true, acm: '0' }, { elem: 'VDD', kind: 'V', port: false, acm: '0' }, { elem: 'VG', kind: 'V', port: false, acm: '0' }],
  ports: [{ elem: 'V1', inst: 'P1', num: 2, z0: '50' }, { elem: 'V2', inst: 'P2', num: 1, z0: '50' }],
  resistors: ['RL', 'RS'], vars: { vdd: '1.2', vgs: '0.6' }, temp: '27', models: true,
};
const tech = { vdd: 1.2 };
const full = () => {
  const an = A.migrate({}, tech);
  for (const k of A.ORDER) Object.assign(an[k], { added: true, enabled: true });
  Object.assign(an.dc, { src: 'VG', src2: 'VDD', start2: '0.6', stop2: '1.2', step2: '0.3' });
  Object.assign(an.noise, { src: 'V1' });
  Object.assign(an.tf, { src: 'VG' });
  Object.assign(an.nf, { src: 'V1', rload: 'RL', sweep: 'source', swsrc: 'VG', swstart: '0.4', swstop: '0.6', swstep: '0.1', freq: '2.4g' });
  Object.assign(an.sp, { inport: 'V1', outport: 'V2', sweep: 'var', swvar: 'vgs', swvalues: '0.5 0.7', freq: '2.4g' });
  Object.assign(an.ac, { sweep: 'temp', swstart: '-40', swstop: '125', swstep: '82.5', freq: '1meg' });
  return an;
};

// ---------------------------------------------------------------- control lines, exact text
eq(A.ngspiceLines(full(), ctx), [
  'op', 'write op.raw all',
  'dc VG 0 1.2 0.01 VDD 0.6 1.2 0.3', 'write dc.raw all',
  'tf v(out) VG', 'write tf.raw all',
  'set appendwrite', 'foreach icd_v -40 42.5 125', '  option temp = $icd_v', '  ac lin 1 1meg 1meg', '  write ac_sweep.raw all', 'end', 'unset appendwrite', 'option temp = 27',
  'unset sqrnoise', 'noise v(out) V1 dec 20 1 10g', 'strcmp icd_int "$curplotname" "Integrated Noise"', 'if $icd_int = 0', '  setplot previous', '  write noise.raw all',
  '  setplot next', '  write noiseint.raw all', 'else', '  write noise.raw all', 'end',
  'unset sqrnoise', 'setplot const', 'let icd_nf_dc0 = @vg[dc]', 'set appendwrite', 'foreach icd_v 0.4 0.5 0.6', '  alter @vg[dc] = $icd_v', '  noise v(out) V1 lin 1 2.4g 2.4g 1',
  '  write nf_sweep.raw all', 'end', 'unset appendwrite', 'alter @vg[dc] = icd_nf_dc0',
  'set appendwrite', 'foreach icd_v 0.5 0.7', '  alterparam vgs = $icd_v', '  reset', '  sp lin 1 2.4g 2.4g 1', '  write sp_sweep.raw all', 'end', 'unset appendwrite', 'alterparam vgs = 0.6', 'reset',
  'tran 20p 20n', 'write tran.raw all',
  'pz in 0 out 0 vol pz', 'write pz.raw',
], 'control lines of every analysis (sens skipped: PDK devices; pz last)');
// sens (analogLib-only design), nf and sp against frequency, noise lin
{
  const an = A.migrate({}, tech);
  an.op.enabled = false; an.tran.enabled = false;
  Object.assign(an.sens, { added: true, enabled: true, mode: 'ac', type: 'oct', points: '3', fstart: '1k', fstop: '1meg', out: 'o', ref: 'r' });
  Object.assign(an.nf, { added: true, enabled: true, src: 'VG', rs: 'RS', type: 'lin', points: '5', fstart: '1g', fstop: '3g' });
  Object.assign(an.sp, { added: true, enabled: true, noise: false });
  Object.assign(an.noise, { added: true, enabled: true, src: 'V1', out: 'a<1>', ref: 'b', type: 'lin', points: '3', fstart: '1k', fstop: '3k' });
  const c2 = { ...ctx, models: false, sources: ctx.sources.map((s) => (s.elem === 'VG' ? { ...s, acm: '1' } : s)), ports: [{ elem: 'V1', inst: 'P1', num: 1, z0: '50' }, { elem: 'V2', inst: 'P2', num: 2, z0: '75' }] };
  eq(A.ngspiceLines(an, c2), [
    'unset sqrnoise', 'noise v(a[1],b) V1 lin 3 1k 3k', 'strcmp icd_int "$curplotname" "Integrated Noise"', 'if $icd_int = 0', '  setplot previous', '  write noise.raw all',
    '  setplot next', '  write noiseint.raw all', 'else', '  write noise.raw all', 'end',
    'unset sqrnoise', 'noise v(out) VG lin 5 1g 3g 1', 'strcmp icd_int "$curplotname" "Integrated Noise"', 'if $icd_int = 0', '  setplot previous', '  write nf_noise.raw all', 'else', '  write nf_noise.raw all', 'end',
    'sp dec 20 100meg 10g 0', 'write sp.raw all',
  ], 'control lines: noise lin with a reference, nf and sp against frequency (sens skipped: RF ports)');
  const c3 = { ...c2, ports: [] };
  eq(A.ngspiceLines({ sens: an.sens }, c3), ['sens v(o,r) ac oct 3 1k 1meg', 'write sens.raw all'], 'AC sensitivity');
  eq(A.deckPortMap(an, c2), null, 'sp without noise and without chosen ports: the numbers stay');
  an.sens.mode = 'dc';
  eq(A.ngspiceLines({ sens: an.sens }, c3), ['sens v(o,r)', 'write sens.raw all'], 'DC sensitivity');
}
// Xyce: the five analyses as before; the ngspice-only and swept ones are left out
eq(A.xyceStatements(full(), { ...ctx, sim: 'xyce' }), { op: '.op', noise: '.noise v(out) V1 dec 20 1 10g', tran: '.tran 20p 20n' }, 'Xyce statements (dc with an outer source and the swept ac are not run)');
{
  const an = A.migrate({}, tech);
  Object.assign(an.dc, { added: true, enabled: true, src: 'V0', start: '0', stop: '1.8', step: '0.01' });
  Object.assign(an.ac, { added: true, enabled: true, type: 'dec', points: '50', fstart: '1meg', fstop: '100g' });
  eq(A.xyceStatements(an, { sim: 'xyce' }), { op: '.op', dc: '.dc V0 0 1.8 0.01', ac: '.ac dec 50 1meg 100g', tran: '.tran 20p 20n' }, 'Xyce statements of the old analyses unchanged');
  eq(A.ngspiceLines(an, { sim: 'ngspice' }), ['op', 'write op.raw all', 'dc V0 0 1.8 0.01', 'write dc.raw all', 'ac dec 50 1meg 100g', 'write ac.raw all', 'tran 20p 20n', 'write tran.raw all'], 'ngspice lines of the old analyses unchanged');
}
eq(A.expectedFiles(full(), ctx), ['op', 'dc', 'tf', 'ac', 'noise', 'nf', 'sp', 'tran', 'pz'], 'expected raw files');
eq(A.deckPortMap(full(), ctx), { 1: 2, 2: 1 }, 'deck port map: input port (designer 2) -> 1, output (designer 1) -> 2');
// the same state gives the same lines (deterministic)
eq(A.ngspiceLines(full(), ctx), A.ngspiceLines(full(), ctx), 'deterministic');

// ---------------------------------------------------------------- issues
const iss = (k, patch, c = ctx) => A.issue(k, { ...A.migrate({}, tech)[k], added: true, enabled: true, ...patch }, c);
ok(iss('dc', { src: '' }) === 'no swept source chosen: the DC sweep is not run', 'dc without source');
ok(/outer sweep source: not available with Xyce/.test(iss('dc', { src: 'V0', src2: 'V1', start2: '0', stop2: '1', step2: '1' }, { sim: 'xyce' })), 'dc outer source with Xyce');
ok(/not available with VACASK/.test(iss('dc', { src: 'V0', src2: 'V1', start2: '0', stop2: '1', step2: '1' }, { sim: 'vacask' })), 'dc outer source with VACASK');
ok(/needs a start/.test(iss('dc', { src: 'V0', src2: 'V1', start2: '', stop2: '1', step2: '1' })), 'dc outer source incomplete');
ok(iss('noise', { src: '' }) === 'no input source chosen: the noise analysis is not run', 'noise without source');
ok(/no AC magnitude/.test(iss('noise', { src: 'VG' })), 'noise input without AC magnitude');
ok(/not in the top schematic/.test(iss('noise', { src: 'VX' })), 'noise input not in the schematic');
for (const k of ['tf', 'pz', 'sens', 'nf', 'sp']) {
  ok(/not available with Xyce/.test(iss(k, {}, { sim: 'xyce' }) || ''), `${k}: not available with Xyce`);
  ok(/not available with VACASK/.test(iss(k, {}, { sim: 'vacask' }) || ''), `${k}: not available with VACASK`);
}
for (const k of ['op', 'tran']) ok(iss(k, {}, { sim: 'xyce' }) === null && iss(k, {}, { sim: 'vacask' }) === null, `${k}: available with Xyce and VACASK`);
ok(/not available with Xyce/.test(iss('ac', { sweep: 'source', swsrc: 'VG', swstart: '0', swstop: '1', swstep: '0.5' }, { sim: 'xyce' })), 'ac against a bias: ngspice only');
ok(iss('ac', {}, { sim: 'xyce' }) === null && iss('ac', {}, { sim: 'vacask' }) === null, 'ac against frequency: all simulators');
ok(/no source resistor/.test(iss('nf', { src: 'VG' }, { ...ctx, sources: [{ elem: 'VG', kind: 'V', acm: '1' }] })), 'nf: a V source input needs a source resistor');
ok(iss('nf', { src: 'VG', rs: 'RS' }, { ...ctx, sources: [{ elem: 'VG', kind: 'V', acm: '1' }] }) === null, 'nf: source resistor given');
ok(/same resistor/.test(iss('nf', { src: 'VG', rs: 'RS', rload: 'RS' }, { ...ctx, sources: [{ elem: 'VG', kind: 'V', acm: '1' }] })), 'nf: source and load the same');
ok(/not an analogLib resistor/.test(iss('nf', { src: 'VG', rs: 'RX' }, { ...ctx, sources: [{ elem: 'VG', kind: 'V', acm: '1' }] })), 'nf: unknown resistor');
ok(iss('nf', { src: 'V1' }) === null, 'nf: a port input is its own source resistance');
ok(/no AC magnitude/.test(iss('nf', { src: 'V2' })), 'nf: port input without AC magnitude');
ok(/not a design variable/.test(iss('nf', { src: 'V1', sweep: 'var', swvar: 'w', swvalues: '1 2' })), 'sweep: unknown design variable');
ok(/no numeric value/.test(iss('nf', { src: 'V1', sweep: 'var', swvar: 'vx', swvalues: '1 2' }, { ...ctx, vars: { vx: 'vdd/2' } })), 'sweep: design variable without a number');
ok(/does not lead/.test(iss('nf', { src: 'V1', sweep: 'temp', swstart: '0', swstop: '10', swstep: '-1' })), 'sweep: step away from stop');
ok(/not numbers/.test(iss('nf', { src: 'V1', sweep: 'temp', swvalues: '1 x 3' })), 'sweep: bad list');
ok(/fixed frequency/.test(iss('nf', { src: 'V1', sweep: 'temp', swvalues: '1 2', freq: '' })), 'sweep: no frequency');
ok(/no swept source/.test(iss('nf', { src: 'V1', sweep: 'source', swvalues: '1 2' })), 'sweep: no source');
// sp: ports
const sp = (patch, ports) => iss('sp', { ...patch }, { ...ctx, ports });
const P1 = { elem: 'V1', inst: 'P1', num: 1, z0: '50' }, P2 = { elem: 'V2', inst: 'P2', num: 2, z0: '50' };
ok(/place a port at the input and one at the output/.test(sp({}, [P1])), 'sp: fewer than two ports');
ok(/no RF port/.test(sp({ noise: false }, [])), 'sp without noise: no port');
ok(sp({ noise: false }, [P1]) === null, 'sp without noise: one port, nothing chosen: runs');
ok(sp({}, [P1, P2]) === 'no input port chosen', 'sp: input not chosen');
ok(sp({ inport: 'V1' }, [P1, P2]) === 'no output port chosen', 'sp: output not chosen');
ok(/same port/.test(sp({ inport: 'V1', outport: 'V1' }, [P1, P2])), 'sp: the same port twice');
ok(/V3 is not in the top schematic/.test(sp({ inport: 'V1', outport: 'V3' }, [P1, P2])), 'sp: a chosen port that no longer exists');
ok(/two ports have the number 1/.test(sp({ inport: 'V1', outport: 'V2' }, [P1, { ...P2, num: 1 }])), 'sp: duplicate port numbers');
ok(/not 1 to 2/.test(sp({ inport: 'V1', outport: 'V2' }, [P1, { ...P2, num: 3 }])), 'sp: non-contiguous port numbers');
ok(/no whole port number/.test(sp({ inport: 'V1', outport: 'V2' }, [P1, { ...P2, num: NaN }])), 'sp: port without a number');
ok(sp({ inport: 'V1', outport: 'V2' }, [P1, P2]) === null, 'sp: complete');
ok(/no output port chosen/.test(sp({ noise: false, inport: 'V1' }, [P1, P2])), 'sp without noise: a chosen input needs an output too');
// sens with PDK devices
ok(/PDK devices/.test(iss('sens', {})), 'sens: not with PDK devices');
ok(/RF ports/.test(iss('sens', {}, { ...ctx, models: false })), 'sens: not with RF ports');
ok(iss('sens', {}, { ...ctx, models: false, ports: [] }) === null, 'sens: analogLib design without ports');
// required fields still unset (the follow-up UI asks for them on Run)
eq(A.missing('sp', { enabled: true, noise: true }), ['inport', 'outport'], 'missing: sp with noise needs input and output');
eq(A.missing('sp', { enabled: true, noise: true, inport: 'V1' }), ['outport'], 'missing: sp output');
eq(A.missing('sp', { enabled: true, noise: false }), [], 'missing: sp without noise needs none');
eq(A.missing('sp', { enabled: false, noise: true }), [], 'missing: disabled analysis');
eq(A.missing('nf', { enabled: true, src: 'VG' }, ctx), ['rs'], 'missing: nf source resistor (V source input)');
eq(A.missing('nf', { enabled: true, src: 'V1' }, ctx), [], 'missing: nf with a port input');
eq(A.missing('nf', { enabled: true, src: 'V1', sweep: 'source' }, ctx), ['swsrc'], 'missing: swept source');
eq(A.missing('dc', { enabled: true }), ['src'], 'missing: dc source');
// field visibility (when)
eq(A.fieldsFor('nf', { sweep: 'freq', src: 'V1' }, ctx).map((f) => f.key).filter(Boolean).includes('freq'), false, 'nf against frequency hides the fixed frequency');
eq(A.fieldsFor('nf', { sweep: 'temp', src: 'V1' }, ctx).map((f) => f.key).filter((k) => ['fstart', 'freq', 'swsrc', 'swvar', 'rs'].includes(k)), ['freq'], 'nf against temperature: fixed frequency, no source/variable/resistor fields');
eq(A.optionsFor(A.get('sp').fields[0], ctx), [{ value: '', label: '(choose)' }, { value: 'V1', label: 'P1 (2)' }, { value: 'V2', label: 'P2 (1)' }], 'port options: instance and port number');
// pills
eq(A.pills(full(), ctx).map((p) => p.text), ['op', 'tran 20n', 'dc VG 0–1.2 × VDD', 'ac vs temperature @1M', 'noise 1–10G', 'tf v(out)', 'pz pz', 'sens dc', 'nf vs VG DC @2.4G', 'sp vs vgs @2.4G'], 'pills');

// ---------------------------------------------------------------- migration of an old state
{
  const old = { op: { enabled: true }, tran: { enabled: true, stop: '50n', step: '', start: '', maxstep: '', uic: false },
    dc: { enabled: false, src: '', start: '0', stop: '1.8', step: '0.01' }, ac: { enabled: true, type: 'dec', points: '20', fstart: '1', fstop: '10g' },
    noise: { enabled: true, out: 'o', ref: '', src: 'V1', points: '10', fstart: '1', fstop: '1g' }, myext: { keep: 1 } };
  const m = A.migrate(old, tech);
  eq(Object.keys(m).sort(), [...A.ORDER, 'myext'].sort(), 'migration: every analysis, the unknown key kept');
  eq(m.myext, { keep: 1 }, 'migration: unknown key untouched');
  eq([m.tran.stop, m.noise.points, m.noise.src, m.noise.type, m.noise.sweep, m.ac.sweep, m.dc.src2], ['50n', '10', 'V1', 'dec', 'freq', 'freq', ''], 'migration: old values kept, new fields defaulted');
  eq(['tf', 'pz', 'sens', 'nf', 'sp'].map((k) => m[k].enabled), [false, false, false, false, false], 'migration: new analyses disabled');
  eq(A.ngspiceLines(m, { sim: 'ngspice' }).slice(0, 6), ['op', 'write op.raw all', 'ac dec 20 1 10g', 'write ac.raw all', 'unset sqrnoise', 'noise v(o) V1 dec 10 1 1g'], 'migration: old state netlists as before');
  ok(old.noise.type === undefined, 'migration does not change the saved object');
}

// ---------------------------------------------------------------- the list of chosen analyses (added)
{
  // a new state: op and tran in the list and enabled, the others neither
  const n = A.migrate({}, tech);
  eq(A.ORDER.map((k) => [k, n[k].added, n[k].enabled]), A.ORDER.map((k) => [k, k === 'op' || k === 'tran', k === 'op' || k === 'tran']), 'new state: op and tran added and enabled');
  eq(A.chosen(n), ['op', 'tran'], 'chosen: op, tran');
  // an old state (no added): added = enabled, also for analyses it did not know; an explicit added is kept
  const old = { op: { enabled: false }, tran: { enabled: true, stop: '9n' }, ac: { enabled: true }, noise: { enabled: false, src: 'V1' }, dc: { enabled: false, added: true } };
  const m = A.migrate(old, tech);
  eq(A.ORDER.map((k) => m[k].added), A.ORDER.map((k) => ['tran', 'ac', 'dc'].includes(k)), 'migration: added = enabled; an explicit added kept');
  eq(A.chosen(m), ['tran', 'dc', 'ac'], 'migration: the list of an old state is its enabled analyses (plus explicit ones)');
  ok(old.ac.added === undefined, 'migration leaves the saved object alone');
  // isAdded / isOn: a missing added reads as enabled
  eq([A.isAdded({ enabled: true }), A.isAdded({ enabled: false }), A.isAdded({ enabled: false, added: true }), A.isAdded({ enabled: true, added: false }), A.isAdded(null)], [true, false, true, false, false], 'isAdded');
  eq([A.isOn({ enabled: true }), A.isOn({ enabled: true, added: false }), A.isOn({ enabled: false, added: true }), A.isOn({ enabled: true, added: true })], [true, false, false, true], 'isOn');
  // never run when not added, whatever enabled says: no control lines, no Xyce statement, no pill, no issue, no files,
  // no post step, no question at Run
  const an = full();
  for (const k of A.ORDER) an[k].added = false;
  eq(A.ngspiceLines(an, ctx), [], 'not added: no ngspice lines');
  eq(A.xyceStatements(an, { ...ctx, sim: 'xyce' }), {}, 'not added: no Xyce statements');
  eq([A.pills(an, ctx), A.runnable(an, ctx), A.expectedFiles(an, ctx)], [[], [], []], 'not added: no pills, nothing runnable, no result files');
  eq(A.ORDER.map((k) => A.issue(k, { ...an[k], src: '', inport: '' }, ctx)), A.ORDER.map(() => null), 'not added: no issue');
  eq(A.askList({ ...an, sp: { ...an.sp, inport: '', outport: '' } }, ctx), [], 'not added: not asked at Run');
  let posts = 0;
  eq(A.postProcess(an, ctx, { read: () => { posts++; return null; }, write: () => { posts++; } }), [], 'not added: no post step');
  ok(posts === 0, 'not added: the post steps read nothing');
  ok(A.deckPortMap({ sp: { ...an.sp, inport: 'V2', outport: 'V1' } }, ctx) === null, 'not added: no port renumbering');
  // the same analysis added again runs with its kept settings
  const back = { ...an };
  A.addTo(back, 'sp');
  eq([back.sp.added, back.sp.enabled, back.sp.swvar, A.runnable(back, ctx)], [true, true, 'vgs', ['sp']], 'addTo keeps the settings; it runs again');
  // removing: added false, enabled false, settings kept
  A.removeFrom(back, 'sp');
  eq([back.sp.added, back.sp.enabled, back.sp.swvar, back.sp.inport], [false, false, 'vgs', 'V1'], 'removeFrom keeps the settings');
  eq(A.firstNotAdded(A.migrate({}, tech)), 'dc', 'firstNotAdded: the first type of the dialog not in the list');
  eq(A.CHOOSE_ORDER, ['op', 'dc', 'tf', 'sens', 'tran', 'ac', 'pz', 'noise', 'nf', 'sp'], 'dialog order: by group');
  ok(A.CHOOSE_ORDER.length === A.ORDER.length && A.GROUPS.every((g) => A.ORDER.some((k) => A.get(k).group === g)), 'every type in a group of the dialog');
}

// ---------------------------------------------------------------- asking at Run
{
  const on = (k, patch) => ({ ...A.migrate({}, tech), [k]: { ...A.migrate({}, tech)[k], added: true, enabled: true, ...patch } });
  let q = A.askList(on('sp', { noise: true }), ctx);
  eq(q.map((x) => [x.k, x.keys, x.text, x.cannot]), [['sp', ['inport', 'outport'], 'S-parameters: choose the input port and the output port', null]], 'ask: sp without ports');
  q = A.askList(on('sp', { noise: true }), { ...ctx, ports: [ctx.ports[0]] });
  ok(q.length === 1 && /Place a port \(analogLib port\) at the input and one at the output/.test(q[0].cannot), 'ask: sp with one port cannot be completed', JSON.stringify(q));
  q = A.askList(on('sp', { noise: true }), { ...ctx, ports: [] });
  ok(q.length === 1 && !!q[0].cannot, 'ask: sp without any port cannot be completed');
  eq(A.askList(on('sp', { noise: true, inport: 'V1', outport: 'V2' }), ctx), [], 'ask: sp with both ports: nothing');
  eq(A.askList(on('sp', { noise: false }), ctx), [], 'ask: sp without noise and no port chosen: nothing (all ports)');
  eq(A.askList(on('dc', {}), ctx).map((x) => x.text), ['DC sweep: choose the swept source (or the temperature)'], 'ask: dc source');
  eq(A.askList(on('noise', {}), ctx).map((x) => x.text), ['Noise: choose the input source'], 'ask: noise input');
  eq(A.askList(on('tf', {}), ctx).map((x) => x.text), ['Transfer function: choose the input source'], 'ask: tf input');
  eq(A.askList(on('nf', { src: 'VG' }), ctx).map((x) => x.text), ['Noise figure: choose the source resistor'], 'ask: nf source resistor');
  eq(A.askList(on('ac', { sweep: 'var' }), ctx).map((x) => x.text), ['AC: choose the swept design variable'], 'ask: swept variable');
  ok(/design variable/.test(A.askList(on('ac', { sweep: 'var' }), { ...ctx, vars: {} })[0].cannot), 'ask: no design variable to choose');
  ok(/independent source/.test(A.askList(on('noise', {}), { ...ctx, sources: [], ports: [] })[0].cannot), 'ask: no source to choose');
  ok(A.askList(on('dc', {}), { ...ctx, sources: [], ports: [] })[0].cannot === null, 'ask: dc can always sweep the temperature');
  // not with the selected simulator: an issue, not a question; skip list
  eq(A.askList(on('sp', { noise: true }), { ...ctx, sim: 'xyce' }), [], 'ask: not for a simulator that does not run it');
  eq(A.askList(on('sp', { noise: true }), ctx, ['sp']), [], 'ask: skipped analyses');
  // several: display order
  const two = on('sp', { noise: true });
  Object.assign(two.dc, { added: true, enabled: true, src: '' });
  eq(A.askList(two, ctx).map((x) => x.k), ['dc', 'sp'], 'ask: in display order');
  eq(A.askText('sp', ['outport']), 'S-parameters: choose the output port', 'askText of one field');
}

// ---------------------------------------------------------------- sp: the noise correlation entries
{
  const sp = (names) => ({ title: '', date: '', plotname: 'SP Analysis', complex: true, n: 1, vars: names.map((n) => ({ name: n, type: /^i\(/.test(n) ? 'current' : n === 'frequency' ? 'frequency' : 'notype' })),
    re: names.map((_, i) => Float64Array.of(i + 1)), im: names.map(() => Float64Array.of(0.5)) });
  const p = A.plainCy(sp(['frequency', 's_2_1', 'i(cy_1_1)', 'i(cy_1_2)', 'nfmin']));
  eq(p.vars.map((v) => [v.name, v.type]), [['frequency', 'frequency'], ['s_2_1', 'notype'], ['cy_1_1', 'notype'], ['cy_1_2', 'notype'], ['nfmin', 'notype']], 'plainCy: i(cy_i_j) -> cy_i_j without a unit');
  eq(Raw.unitOf(p.vars[2].type), '', 'plainCy: no unit');
  // the sp post step writes them so (frequency sweep without renumbering too), and Expr reads them
  const an = { sp: { ...A.migrate({}, tech).sp, added: true, enabled: true, inport: 'V2', outport: 'V1', noise: true, type: 'lin', points: '1', fstart: '1g', fstop: '1g' } };
  const files = { sp: [sp(['frequency', 's_2_1', 'i(cy_1_2)'])] };
  const io = { read: (n) => files[n] || null, write: (n, plot) => { files[n] = [Raw.parse(Raw.write(plot))[0]]; } };
  eq(A.postProcess(an, ctx, io), [], 'sp post: no error');
  eq(files.sp[0].vars.map((v) => v.name), ['frequency', 's_2_1', 'cy_1_2'], 'sp post (ports 2 in, 1 out = deck numbers as designed): cy_1_2');
  near(Expr.run('real(cy_1_2)', Expr.plotContext(files.sp[0])).re[0], 3, 1e-12, 'Expr reads cy_1_2');
  const an2 = { sp: { ...an.sp, inport: 'V1', outport: 'V2' } };
  files.sp = [sp(['frequency', 's_2_1', 'i(cy_1_2)'])];
  A.postProcess(an2, ctx, io);
  eq(files.sp[0].vars.map((v) => v.name), ['frequency', 's_1_2', 'cy_2_1'], 'sp post with renumbering: designer numbers on plain names');
}

// ---------------------------------------------------------------- sweep values and assembly
eq(A.sweepValues({ swstart: '0.25', swstop: '0.3', swstep: '0.025' }).vals, [0.25, 0.275, 0.3], 'sweep values inclusive, no float noise');
eq(A.sweepValues({ swstart: '1', swstop: '0', swstep: '-0.5' }).vals, [1, 0.5, 0], 'downward sweep');
eq(A.sweepValues({ swvalues: '3 1m, 2k' }).vals, [3, 0.001, 2000], 'list with SI suffixes');
const pt = (k, extra = {}) => ({ title: 't', date: 'd', plotname: 'Noise Spectral Density Curves', complex: false, n: 1,
  vars: [{ name: 'frequency', type: 'frequency' }, { name: 'onoise_spectrum', type: 'voltage-density' }, ...Object.keys(extra).map((n) => ({ name: n, type: 'voltage-density' }))],
  re: [Float64Array.of(2.4e9), Float64Array.of(k), ...Object.values(extra).map((v) => Float64Array.of(v))], im: null });
{
  const asm = A.assemble([pt(1, { x: 5 }), pt(2), pt(3, { x: 7 })], [0.4, 0.5, 0.6], { name: 'vg', type: 'voltage' });
  eq(asm.vars.map((v) => v.name), ['vg', 'frequency', 'onoise_spectrum', 'x'], 'assembly: the swept quantity is the scale, frequency kept');
  eq([...asm.re[0]], [0.4, 0.5, 0.6], 'assembly: scale values');
  eq([...asm.re[2]], [1, 2, 3], 'assembly: vector by point');
  ok(asm.re[3][0] === 5 && Number.isNaN(asm.re[3][1]) && asm.re[3][2] === 7, 'assembly: a vector missing in a point is NaN');
  let msg = '';
  try { A.assemble([pt(1)], [1, 2], { name: 'vg', type: 'voltage' }); } catch (e) { msg = e.message; }
  ok(/2 values but 1 results/.test(msg), 'assembly: point count mismatch is an error');
  const rt = Raw.parse(Raw.write(asm))[0];
  eq([rt.vars.map((v) => v.name), [...rt.re[0]], Raw.kind(rt)], [['vg', 'frequency', 'onoise_spectrum', 'x'], [0.4, 0.5, 0.6], 'noise'], 'assembly: raw round trip');
}

// ---------------------------------------------------------------- noise figure on synthetic plots
{
  const k = A.KB, T = 300.15;
  // resistor source: onoise_rs = a, load b, the rest c: F = (a^2 + c^2) / a^2
  const a = 2e-10, b = 5e-10, c = 3e-10;
  const p = pt(Math.hypot(a, b, c), { inoise_spectrum: 1e-9, onoise_rs: a, onoise_rl: b });
  let r = A.noiseFigure(p, { input: 'resistor', rs: 'RS', load: 'RL', tempC: 27, tref: 'sim' });
  const F = (a * a + c * c) / (a * a);
  const g = (n) => r.re[r.vars.findIndex((v) => v.name === n)][0];
  near(g('nfactor'), F, 1e-12, 'nf resistor: F = (Ns + Nc)/Ns');
  near(g('nf'), 10 * Math.log10(F), 1e-12, 'nf resistor: dB');
  near(g('onoise'), Math.hypot(a, c), 1e-22, 'nf resistor: onoise leaves the load out');
  near(g('onoise_load'), b, 1e-22, 'nf resistor: onoise_load');
  near(g('gain'), Math.hypot(a, b, c) / 1e-9, 1e-9, 'nf resistor: gain = onoise_spectrum/inoise_spectrum');
  eq(r.vars.map((v) => v.name), ['frequency', 'nf', 'nfactor', 'onoise', 'inoise', 'gain', 'onoise_src', 'onoise_load', 'tkelvin'], 'nf result vectors');
  eq([r.plotname, Raw.kind(r)], ['Noise Figure', 'nf'], 'nf plot name and kind');
  r = A.noiseFigure(p, { input: 'resistor', rs: 'RS', load: 'RL', tempC: 27, tref: '290' });
  near(g('nfactor'), 1 + (F - 1) * T / 290, 1e-12, 'nf resistor at 290 K: 1 + (F - 1) T/290');
  // port source: noiseless port, Ns = 4kT z0 G^2 added
  const G = 0.25, on = 4e-10;
  const q = pt(on, { inoise_spectrum: on / G });
  r = A.noiseFigure(q, { input: 'port', z0: 50, tempC: [27], tref: 'sim' });
  const Ns = 4 * k * T * 50 * G * G;
  near(g('nfactor'), (on * on + Ns) / Ns, 1e-9, 'nf port: F = (Ntot + Ns)/Ns');
  near(g('onoise_src'), Math.sqrt(Ns), 1e-22, 'nf port: source density 4kT z0 |H|^2');
  r = A.noiseFigure(q, { input: 'port', z0: 50, tempC: [-40], tref: 'sim' });
  near(g('nfactor'), (on * on + 4 * k * (233.15) * 50 * G * G) / (4 * k * 233.15 * 50 * G * G), 1e-9, 'nf port: the temperature of the point');
  let msg = '';
  try { A.noiseFigure(q, { input: 'resistor', rs: 'RX', tempC: 27 }); } catch (e) { msg = e.message; }
  ok(/onoise_rx/.test(msg), 'nf: a missing contribution vector is named');
}

// ---------------------------------------------------------------- RF port renumbering
{
  const an = { sp: { ...A.migrate({}, tech).sp, added: true, enabled: true, inport: 'V1', outport: 'V2' } };
  eq(A.deckPortMap(an, { ...ctx, ports: [P1, P2] }), null, 'ports 1 in, 2 out: no renumbering');
  const P3 = { elem: 'V3', inst: 'P3', num: 3, z0: '50' };
  an.sp.inport = 'V3'; an.sp.outport = 'V1';
  const map = A.deckPortMap(an, { ...ctx, ports: [P1, P2, P3] });
  eq(map, { 1: 2, 2: 3, 3: 1 }, 'three ports: input (3) -> 1, output (1) -> 2, the other after them');
  const plot = { title: '', date: '', plotname: 'SP Analysis', complex: true, n: 1, vars: ['frequency', 's_1_2', 's_2_1', 's_3_3', 'y_1_3', 'z_2_2', 'i(cy_1_2)', 'nf', 'v(out)'].map((n) => ({ name: n, type: 'notype' })), re: [], im: [] };
  eq(A.renamePorts(plot, map).vars.map((v) => v.name), ['frequency', 's_3_1', 's_1_3', 's_2_2', 'y_3_2', 'z_1_1', 'i(cy_3_1)', 'nf', 'v(out)'], 'deck port numbers renamed back to the designer\'s');
}

// ---------------------------------------------------------------- helpers elsewhere
{
  // ngspice's sp plot: NF and NFmin are dB values stored complex: Raw marks them real (Rn too)
  const p = { title: '', date: '', plotname: 'SP Analysis', complex: true, n: 2, vars: [{ name: 'frequency', type: 'frequency' }, { name: 'NF', type: 'decibel' }, { name: 'Rn', type: 'impedance' }, { name: 'S_2_1', type: 's-param' }],
    re: [Float64Array.of(1, 2), Float64Array.of(3, 4), Float64Array.of(50, 51), Float64Array.of(0.5, 0.4)], im: [Float64Array.of(0, 0), Float64Array.of(0, 0), Float64Array.of(0, 0), Float64Array.of(0.1, 0.2)] };
  const r = Raw.parse(Raw.write(p))[0];
  eq([Raw.kind(r), r.vars.map((v) => [v.name, !!v.real])], ['sp', [['frequency', false], ['nf', true], ['rn', true], ['s_2_1', false]]], 'sp raw: kind, dB and Rn real');
  const cx = Expr.plotContext(r);
  eq([Expr.run('ymin(nf)', cx), Expr.run('xmin(nf)', cx)], [3, 1], 'ymin(nf), xmin(nf) on an sp plot');
  ok(Expr.run('nf', cx).im === null, 'nf evaluates as a real vector');
  near(Expr.run('ymax(db20(s_2_1))', cx), 20 * Math.log10(Math.hypot(0.5, 0.1)), 1e-12, 'db20(s_2_1)');
  eq(Expr.names('ymin(nfmin) + db20(s_2_1) - v(out) * vdd'), ['nfmin', 's_2_1', 'vdd'], 'Expr.names: bare vector names');
  eq([Raw.kind({ plotname: 'Noise Figure' }), Raw.kind({ plotname: 'Pole-Zero Analysis' }), Raw.kind({ plotname: 'DC Sensitivity' }), Raw.kind({ plotname: 'Transfer Function' })], ['nf', 'pz', 'sens', 'tf'], 'Raw.kind of the new plots');
  eq(PlotMath.sweepSegments(Float64Array.of(0, 1, 2, 0, 1, 2, 0, 1, 2)), [[0, 3], [3, 6], [6, 9]], 'sweepSegments: nested DC sweep');
  eq(PlotMath.sweepSegments(Float64Array.of(2, 1, 0, 2, 1, 0)), [[0, 3], [3, 6]], 'sweepSegments: nested downward sweep');
  eq(PlotMath.sweepSegments(Float64Array.of(0, 1, 1, 2)), [[0, 4]], 'sweepSegments: monotonic sweep is one segment');
  ok(A.scalarKind('op') && A.scalarKind('tf') && A.scalarKind('pz') && A.scalarKind('sens', { sens: { mode: 'dc' } }) && !A.scalarKind('sens', { sens: { mode: 'ac' } }) && !A.scalarKind('sp') && !A.scalarKind('nf'), 'scalar result kinds');
}

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
