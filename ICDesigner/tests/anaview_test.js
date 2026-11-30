// node tests/anaview_test.js — checks src/ana/anaview.js (run-matrix text, spec parsing, summaries and worst case,
// sort order, CSV, netlist line classes, log filtering) against hand-computed values and the real specCheck()
// and expandValues() of src/ana/ana.js. Exit code 1 on any failure.
const fs = require('fs');
const path = require('path');
// ui.js reads window.host at load time: a minimal stub gives its number helpers
global.window = { host: { path: {}, platform: process.platform, launch: {} } };
const { parseSI, fmtSI, spiceNum } = require('../src/shared/ui.js');
const { AnaView: V } = require('../src/ana/anaview.js');
V.use({ parseSI, fmtSI });
// the analysis window's own specCheck() and expandValues(), cut out of ana.js (the oracle for pass/fail)
const anaSrc = fs.readFileSync(path.join(__dirname, '../src/ana/ana.js'), 'utf8');
const cut = (name) => { const a = anaSrc.indexOf(`function ${name}(`); const b = anaSrc.indexOf('\n}\n', a); return anaSrc.slice(a, b + 2); };
// eslint-disable-next-line no-new-func
const { specCheck, expandValues } = new Function('parseSI', 'spiceNum', `${cut('specCheck')}\n${cut('expandValues')}\nreturn { specCheck, expandValues };`)(parseSI, spiceNum);

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ---------------------------------------------------------------- run matrix
eq(V.runMatrix({ corners: 0, temps: 1, sweep: null, total: 1, label: 'nominal' }).text, '1 run · nominal', 'matrix single nominal');
eq(V.runMatrix({ corners: 1, temps: 1, sweep: null, total: 1, label: 'tt' }).text, '1 run · tt', 'matrix single corner');
eq(V.runMatrix({ corners: 3, temps: 3, sweep: null, total: 9 }).text, '3 corners × 3 temps = 9 runs', 'matrix 3x3');
eq(V.runMatrix({ corners: 3, temps: 3, sweep: 5, total: 45 }).text, '3 corners × 3 temps × 5 sweep = 45 runs', 'matrix 3x3x5');
eq(V.runMatrix({ corners: 1, temps: 3, sweep: 1, total: 3 }).text, '3 temps = 3 runs', 'matrix factors of 1 left out');
eq(V.runMatrix({ corners: 0, temps: 1, sweep: 3, total: 3 }).text, '3 sweep = 3 runs', 'matrix sweep only');
eq(V.runMatrix({ corners: 2, temps: 1, sweep: 0, total: 0 }).text, '2 corners × 0 sweep = 0 runs', 'matrix empty sweep');

// ---------------------------------------------------------------- specs: validity agrees with specCheck
const specs = { '< 1n': { op: '<', hi: 1e-9 }, '> 60': { op: '>', lo: 60 }, '40 60': { op: 'range', lo: 40, hi: 60 }, '<1n': { op: '<', hi: 1e-9 } };
for (const [s, want] of Object.entries(specs)) {
  const p = V.parseSpec(s);
  ok(p && !p.error && p.op === want.op && Math.abs((p.hi ?? p.lo) - (want.hi ?? want.lo)) < 1e-21, `parseSpec ${s}`, JSON.stringify(p));
  ok(specCheck(s, 0.5e-9) !== null, `specCheck evaluates ${s}`);
}
for (const s of ['garbage', '> 60 dB', '< abc', 'lo hi', '60 40', '1n']) {
  const p = V.parseSpec(s);
  ok(p && p.error, `parseSpec flags "${s}"`, JSON.stringify(p));
}
eq(V.parseSpec(''), null, 'parseSpec empty -> no spec');
eq(V.parseSpec('   '), null, 'parseSpec blank -> no spec');
// never-evaluable forms really never evaluate (specCheck null) or can never pass
for (const s of ['garbage', '> 60 dB', '1n']) ok(specCheck(s, 1) === null, `specCheck null for "${s}"`);
ok([-1e9, 0, 50, 1e9].every((v) => specCheck('60 40', v) === false), 'specCheck "60 40" never passes');
// margins: > 0 passes for < and >, >= 0 for a range, consistent with specCheck on random values
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
for (let k = 0; k < 300; k++) {
  const v = (rnd() - 0.3) * 100;
  for (const s of ['< 30', '> 10', '20 50']) {
    const m = V.specMargin(V.parseSpec(s), v);
    const pass = s.includes(' ') && !/[<>]/.test(s) ? m >= 0 : m > 0;
    ok(pass === specCheck(s, v), `margin sign agrees with specCheck ${s} @ ${v}`);
  }
}

// ---------------------------------------------------------------- summaries
const W = { wave: true, analysis: 'tran' };
const runs = [
  { label: 'tt', name: 'tt', ok: true, values: { d: 60e-12, g: 61, r: 45, w: W, e: 'error: unknown function', n: 'n/a' } },
  { label: 'ff', name: 'ff', ok: true, values: { d: 50e-12, g: 70, r: 41, w: W, e: 'error: unknown function', n: 'n/a' } },
  { label: 'ss', name: 'ss', ok: true, values: { d: 90e-12, g: 58, r: 59, w: W, e: 'error: unknown function', n: 'n/a' } },
  { label: 'sf', name: 'sf', ok: false, error: 'exit 1', values: {} },
];
const outs = [{ name: 'd', spec: '< 80p' }, { name: 'g', spec: '> 60' }, { name: 'r', spec: '40 60' }, { name: 'w', spec: '' }, { name: 'e', spec: '< 1' }, { name: 'n', spec: 'garbage' }];
const S = V.summarize(runs, outs, specCheck);
const near = (a, b) => Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b), 1e-30);
ok(near(S.d.min, 50e-12) && near(S.d.max, 90e-12) && near(S.d.mean, (60e-12 + 50e-12 + 90e-12) / 3), 'summary d min/max/mean', JSON.stringify(S.d));
eq([S.d.n, S.d.pass, S.d.fail, S.d.total], [3, 2, 1, 4], 'summary d counts (failed run counts in total, never passes)');
eq(S.d.worst, 2, 'worst of "< 80p" is the largest value (ss)');
eq(S.g.worst, 2, 'worst of "> 60" is the smallest value (ss)');
eq([S.g.pass, S.g.fail], [2, 1], 'summary g pass/fail');
eq(S.r.worst, 1, 'worst of "40 60" is the value nearest to (or beyond) a bound (ff 41 vs ss 59: margins 1, 1 -> first)');
eq([S.r.pass, S.r.fail], [3, 0], 'summary r all inside the range');
eq([S.w.n, S.w.min, S.w.max, S.w.mean, S.w.type], [0, null, null, null, 'waveform'], 'summary waveform: no numbers');
eq([S.e.n, S.e.pass, S.e.fail, S.e.type], [0, 0, 0, 'error'], 'summary expression error: no numbers, never evaluated');
ok(S.n.spec && S.n.spec.error && S.n.worst === null, 'summary invalid spec: no worst case');
eq(V.specTotals(S, outs), { pass: 0, total: 4 }, 'specTotals: a failed run fails every spec (4 valid specs)');
eq(V.specFailures(runs, outs, S).map((f) => [f.name, f.worst, f.pass, f.total, f.failedRuns]), [['d', 2, 2, 4, 1], ['g', 2, 2, 4, 1], ['r', 1, 3, 4, 1], ['e', null, 0, 4, 1]],
  'specFailures: every valid spec fails with a failed run; worst run of each');
const S1 = V.summarize([runs[0]], outs, specCheck);
eq(V.specFailures([runs[0]], outs, S1).map((f) => f.name), ['e'], 'specFailures single run: only the output without a number');
ok(S1.d.min === 60e-12 && S1.d.max === 60e-12 && S1.d.mean === 60e-12 && S1.d.worst === 0, 'single run: min = max = mean, worst is that run');
eq(V.specTotals(S1, outs), { pass: 3, total: 4 }, 'single run spec totals (e has no number -> not passing)');
eq(V.valueType(1.2, 'op'), 'op', 'valueType op');
eq(V.valueType(1.2, 'tran'), 'scalar', 'valueType scalar');
eq(V.valueType(undefined), null, 'valueType unknown');
// range spec with a violation: the violating run is the worst
const Sr = V.summarize([{ ok: true, values: { r: 45 } }, { ok: true, values: { r: 65 } }, { ok: true, values: { r: 39 } }], [{ name: 'r', spec: '40 60' }], specCheck);
eq(Sr.r.worst, 1, 'range worst = largest violation (65 is 5 above, 39 is 1 below)');

// ---------------------------------------------------------------- sort order: stable, three-state cycle
const sr = [{ ok: true, values: { x: 3 } }, { ok: true, values: { x: 1 } }, { ok: false, values: {} }, { ok: true, values: { x: 3 } }, { ok: true, values: { x: 'n/a' } }, { ok: true, values: { x: 2 } }];
eq(V.sortOrder(sr, 'x', 1), [1, 5, 0, 3, 2, 4], 'sort ascending, ties in run order, non-numbers last');
eq(V.sortOrder(sr, 'x', -1), [0, 3, 5, 1, 2, 4], 'sort descending, ties still in run order, non-numbers last');
eq(V.sortOrder(sr, null, 0), [0, 1, 2, 3, 4, 5], 'run order');
let st = { key: null, dir: 0 };
st = V.nextSort(st, 'x'); eq(st, { key: 'x', dir: 1 }, 'cycle 1: ascending');
st = V.nextSort(st, 'x'); eq(st, { key: 'x', dir: -1 }, 'cycle 2: descending');
st = V.nextSort(st, 'x'); eq(st, { key: null, dir: 0 }, 'cycle 3: run order');
eq(V.nextSort({ key: 'x', dir: -1 }, 'y'), { key: 'y', dir: 1 }, 'other column starts ascending');

// ---------------------------------------------------------------- CSV
const cr = [{ label: 'tt 27C', ok: true, values: { 'a,b': 6.782668919831775e-11, 'say "hi"': 1.8, w: W, e: 'error: bad, "x"' } },
  { label: 'ss, slow', ok: false, error: 'exit 1', values: {} }];
const co = [{ name: 'a,b' }, { name: 'say "hi"' }, { name: 'w' }, { name: 'e' }];
eq(V.csv(cr, co), 'run,status,"a,b","say ""hi""",w,e\ntt 27C,ok,6.782668919831775e-11,1.8,,"error: bad, ""x"""\n"ss, slow",exit 1,,,,\n', 'CSV escaping and full-precision numbers');
eq(V.csvValue(1 / 3), String(1 / 3), 'CSV number at full precision');
eq(V.csvValue(Infinity), 'inf', 'CSV infinity');
eq(V.csvCell(' lead'), '" lead"', 'CSV keeps leading spaces by quoting');

// ---------------------------------------------------------------- netlist line classes
const deck = ['* title', '.param vdd=1.8', 'XI0 in out vdd 0 inv', '+ w=1 l=0.15', '', '.control', 'set filetype=binary', 'tran 20p 20n', '.endc', '.end', '// vacask comment', 'load "x.osdi"', '  R1 a b 1k'].join('\n');
eq(V.netlistLines(deck).map((l) => l.cls), ['cmt', 'dir', 'el', 'cont', 'blank', 'dir', 'ctl', 'ctl', 'dir', 'dir', 'cmt', 'dir', 'el'], 'netlist line classes');
ok(V.netlistLines(deck).every((l, i) => l.segs.map((s) => s.t).join('') === deck.split('\n')[i]), 'netlist segments rebuild each line exactly');
eq(V.netlistLines('a\nb\n').length, 3, 'netlist line count = split("\\n") length');

// ---------------------------------------------------------------- log
const lines = [];
for (let i = 0; i < 8000; i++) lines.push({ text: `[run ${i % 9}] line ${i}${i % 7 === 0 ? ' warning' : ''}`, kind: i % 13 === 0 ? 'error' : i % 7 === 0 ? 'warn' : '' });
const c = V.logCounts(lines);
eq(c, { all: 8000, warn: lines.filter((l) => l.kind === 'warn').length, error: lines.filter((l) => l.kind === 'error').length }, 'log counts');
eq(V.logFilter(lines, { sev: 'warn', text: '' }).length, c.warn, 'log filter warnings');
eq(V.logFilter(lines, { sev: 'error', text: '' }).length, c.error, 'log filter errors');
eq(V.logFilter(lines, { sev: 'all', text: '[RUN 3]' }).length, lines.filter((l) => l.text.includes('[run 3]')).length, 'log text filter, case-insensitive');
eq(V.logFilter(lines, { sev: 'error', text: '[run 0]' }).length, lines.filter((l) => l.kind === 'error' && l.text.includes('[run 0]')).length, 'log severity and text');
{ const t0 = Date.now(); for (let k = 0; k < 20; k++) V.logFilter(lines, { sev: 'all', text: 'line 79' }); ok(Date.now() - t0 < 500, 'log filter of 8000 lines is fast', `${Date.now() - t0} ms for 20 passes`); }
eq(V.splitRunPrefix('[tt 27C] done in 1.2 s'), ['tt 27C', 'done in 1.2 s'], 'run prefix split');
eq(V.splitRunPrefix('plain line'), [null, 'plain line'], 'no run prefix');

// ---------------------------------------------------------------- texts
eq(V.sweepPreview(expandValues('1.6:0.1:2.0')), '5 values: 1.6 … 2', 'sweep preview of a range');
eq(V.sweepPreview(expandValues('500 1k 2k')), '3 values: 500 1k 2k', 'sweep preview of a list');
eq(V.sweepPreview(expandValues('1:0.1:0')), 'no values', 'sweep preview empty range');
eq(V.analysisPills({ op: { enabled: true }, tran: { enabled: true, stop: '20n' }, dc: { enabled: true, src: '' }, ac: { enabled: true, fstart: '1', fstop: '10g' }, noise: { enabled: false } }).map((p) => [p.text, !!p.issue]),
  [['op', false], ['tran 20n', false], ['dc', true], ['ac 1–10G', false]], 'analysis pills and the incomplete DC sweep');
ok(V.analysisIssue('noise', { enabled: true, src: '' }) && !V.analysisIssue('noise', { enabled: false, src: '' }) && !V.analysisIssue('noise', { enabled: true, src: 'V1' }), 'noise issue only when enabled without source');
eq([V.fmtDuration(8200), V.fmtDuration(65000), V.fmtDuration(3725000)], ['8.2 s', '1m 05s', '1h 02m'], 'durations');

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
