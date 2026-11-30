// node tests/emview_test.js — checks src/shared/emview.js (the layout editor's EM panel and overlay logic): port
// renumbering and labels, layer choices of the port dialogs on the PDK's real stackups, mesh line thinning against a
// brute-force reference, the status line and the result figures. Needs the IHP PDK ($PDK_ROOT or ~/eda/pdks).
// Exit code 1 on any failure.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EM } = require('../src/shared/em.js');
const { EMView: V } = require('../src/shared/emview.js');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ---------------------------------------------------------------- ports
const P = [{ n: 7 }, { n: 2 }, { n: 2 }];
eq(V.renumber(P).map((p) => p.n), [1, 2, 3], 'renumber: 1..N in list order');
eq(V.renumber([]), [], 'renumber: empty list');
eq(V.typeLabel({ type: 'inplane' }), 'in-plane', 'type label in-plane');
eq(V.layersOf({ type: 'via', from: 'SUBGND', to: 'TopMetal1' }), 'SUBGND → TopMetal1', 'via layers');
eq(V.layersOf({ type: 'inplane', layer: 'TopMetal1' }), 'TopMetal1', 'in-plane layer');
eq(V.boxText([22200, 10000, -22200, 0]), '(-22.2, 0) – (22.2, 10)', 'box text: normalized, µm');
eq(V.boxText(null), '—', 'box text: no box');
eq([V.dirVec('x'), V.dirVec('-y'), V.dirVec('-z')], [[1, 0, 0], [0, -1, 0], [0, 0, -1]], 'direction vectors');

// ---------------------------------------------------------------- layer choices (real stackups)
const PDK = process.env.PDK_ROOT || path.join(os.homedir(), 'eda', 'pdks');
const XS = path.join(PDK, 'ihp-sg13g2', 'libs.tech', 'openems', 'XML_stackup');
const latest = EM.parseStackup(fs.readFileSync(path.join(XS, 'latest', 'IHP', 'SG13G2_FDTD_300um.xml'), 'utf8'));
const legacy = EM.parseStackup(fs.readFileSync(path.join(XS, 'legacy', 'SG13G2.xml'), 'utf8'));
const metals = ['GatPoly', 'Metal1', 'Metal2', 'Metal3', 'Metal4', 'Metal5', 'TopMetal1', 'TopMetal2'];
eq(V.planeLayers(legacy), ['Activ', 'Metal1', 'Metal2', 'Metal3', 'Metal4', 'Metal5', 'TopMetal1', 'TopMetal2', 'SUBGND', 'MIM_DK', 'MIM'], 'legacy: in-plane layers (conductors, SUBGND)');
ok(!V.planeLayers(latest).some((n) => /Via|Cont|LBE/.test(n)), 'latest: no via layers among the in-plane layers', V.planeLayers(latest));
ok(V.viaLayers(latest).slice(-1)[0] === 'GND', 'via layers end with GND');
for (const [nm, stk] of [['legacy', legacy], ['latest', latest]]) {
  const r = V.lowerLayers(stk, 'TopMetal1', metals);
  if (nm === 'legacy') eq(r.list, ['MIM_DK', 'MIM', 'Metal5', 'Metal4', 'Metal3', 'Metal2', 'Metal1', 'Activ', 'SUBGND', 'GND'], 'legacy: below TopMetal1, nearest first');
  ok(r.list.includes('Metal1') && r.list.includes('SUBGND') && !r.list.includes('TopMetal1') && !r.list.includes('TopMetal2') && r.list[r.list.length - 1] === 'GND', `${nm}: below TopMetal1 has Metal1, SUBGND, GND; not TopMetal1/2`, r.list);
  eq(r.def, 'SUBGND', `${nm}: default reference SUBGND`);
  const ranks = r.list.slice(0, -1).map((n) => V.rank(n, metals));
  ok(ranks.every((x, i) => i === 0 || ranks[i - 1] >= x), `${nm}: sorted from the pin's metal downwards`, ranks);
  const m2 = V.lowerLayers(stk, 'Metal2', metals);
  ok(m2.list.includes('Metal1') && !m2.list.includes('Metal3') && !m2.list.some((n) => /^MIM/.test(n)), `${nm}: below Metal2: Metal1, no Metal3 or MIM`, m2.list);
}
eq(V.lowerLayers(legacy, 'Metal1', metals).list.includes('Metal1'), false, 'below Metal1: not Metal1 itself');
eq(V.lowerLayers(null, 'Metal1', metals), { list: ['GND'], def: 'GND' }, 'no stackup: GND only');

// ---------------------------------------------------------------- mesh lines on screen
// brute-force reference: greedy pass over the sorted visible lines
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
for (let t = 0; t < 50; t++) {
  const n = 1 + Math.floor(rnd() * 400);
  const lines = Array.from({ length: n }, () => (rnd() - 0.5) * 600).sort((a, b) => a - b);
  const scale = 0.1 + rnd() * 20, off = rnd() * 500, flip = rnd() < 0.5;
  const toPx = (v) => (flip ? -1 : 1) * v * scale + off;
  const lo = rnd() * 200, hi = lo + 200 + rnd() * 800;
  const got = V.screenLines(lines, toPx, lo, hi, 2);
  const ref = [];
  for (const v of lines) { const p = toPx(v); if (p >= lo && p <= hi && (!ref.length || Math.abs(p - ref[ref.length - 1]) >= 2)) ref.push(p); }
  if (JSON.stringify(got) !== JSON.stringify(ref)) { ok(false, `screenLines = brute force (case ${t})`); break; }
  ok(got.every((p, i) => p >= lo && p <= hi && (i === 0 || Math.abs(p - got[i - 1]) >= 2)), `screenLines: inside and ≥ 2 px apart (case ${t})`);
}
eq(V.screenLines([], (v) => v, 0, 10), [], 'screenLines: no lines');
eq(V.screenLines([0, 0.5, 1, 1.5, 2, 5], (v) => v * 1, 0, 10, 2), [0, 2, 5], 'screenLines: close lines skipped');
eq(V.axisInfo([0, 1, 1.5, 4]), { count: 4, min: 0.5, max: 2.5 }, 'axis info: count, min and max spacing');
eq(V.axisInfo([3]), { count: 1, min: null, max: null }, 'axis info: one line');
eq(V.cellsText({ cells: [265, 230, 31], ncells: 1889450 }), '265 × 230 × 31 = 1.89 M cells', 'cells text');

// ---------------------------------------------------------------- status and figures
eq(V.status(null).text, 'not run', 'status: not run');
eq(V.status({ kind: 'mesh', mesh: { cells: [265, 230, 31], ncells: 1889450 } }).text, 'mesh: 265 × 230 × 31 = 1.89 M cells', 'status: mesh');
eq(V.status({ kind: 'mesh', mesh: { cells: [2, 2, 2], ncells: 8 } }, true), { text: 'STALE · mesh: 2 × 2 × 2 = 8 cells', kind: 'stale' }, 'status: stale mesh');
eq(V.status({ kind: 'running', excitation: { k: 1, of: 2 }, progress: { timestep: 9756, energyDb: -12.34 }, limit: -50, elapsed: 72 }, true).text,
  'running: excitation 1 of 2 · timestep 9756 · energy −12.3 dB / −50.0 dB · 1 min 12 s', 'status: running (never stale)');
eq(V.status({ kind: 'done', seconds: 1105.5 }).text, 'done in 18 min 26 s', 'status: done');
eq(V.status({ kind: 'failed', error: 'x' }).text, 'failed: x', 'status: failed');
eq(V.status({ kind: 'cancelled' }, true).text, 'cancelled', 'status: cancelled (never stale)');
eq([V.fmtTime(37), V.fmtTime(3725), V.fmtTime(NaN)], ['37 s', '1 h 02 min', '—'], 'durations');
eq(V.figures({ nports: 1, l: 1.6467e-9, q: 19.97, r: 0.5123, peakQ: 20.467, peakQFreq: 8.55e9, srf: 22.86e9 }),
  [['L', '1.647 nH'], ['Q', '20'], ['R', '0.5123 Ω'], ['Peak Q', '20.5 at 8.55 GHz'], ['Self-resonance', '22.86 GHz']], 'figures: 1-port');
eq(V.figures({ nports: 2, l: 2e-9, q: NaN, r: 1, peakQ: null, srf: null }).map((r) => r[0]), ['L (diff)', 'Q (diff)', 'R (diff)', 'Peak Q', 'Self-resonance'], 'figures: 2-port labels');
eq(V.figures({ nports: 2, l: 2e-9, q: NaN, r: 1, peakQ: null, srf: null }).slice(1).map((r) => r[1]), ['—', '1 Ω', '—', 'none in range'], 'figures: missing values');
eq(V.figures({ nports: 3, error: 'inductor figures need a 1-port or 2-port result' }), [['', 'inductor figures need a 1-port or 2-port result']], 'figures: 3 ports');
eq(V.resultRows({ snp: '/a/b/L2n0.s1p', nports: 1, fstart: 0, fstop: 30e9, numfreq: 401, cells: [139, 127, 28], ncells: 494284, timesteps: [71780], seconds: 36.6 }),
  [['File', 'L2n0.s1p'], ['Ports', '1'], ['Frequency', '0 GHz – 30 GHz, 401 points'], ['Mesh', '139 × 127 × 28 = 494 k cells'], ['Timesteps', '71780'], ['Run time', '37 s']], 'result rows');

eq(V.setupText({ ...EM.defaults(), stackup: 'SG13G2.xml' }), 'SG13G2.xml · 0–30G Hz, 401 points · cell 1 µm · 20 cells/λ · margin 200 µm · end -50 dB · PEC box · merge 1 µm', 'setup line');
eq(V.setupText({ ...EM.defaults(), stackup: 'SG13G2.xml', tlimit: '90', gapCheck: 'warn' }).split(' · ').slice(-2), ['limit 90 min per excitation', 'gap check warns'], 'setup line: time limit and gap check');

// ---------------------------------------------------------------- decay, convergence, gap
eq(V.status({ kind: 'running', excitation: { k: 3, of: 3 }, progress: { timestep: 287496, energyDb: -46.76 }, limit: -50, elapsed: 7500, decay: { rate: 0.0312, etaSec: 3129 } }).text,
  'running: excitation 3 of 3 · timestep 287496 · energy −46.8 dB / −50.0 dB · 0.031 dB/1000 steps · ~52 min 09 s left · 2 h 05 min', 'status: running with decay rate and time left');
eq(V.status({ kind: 'running', excitation: { k: 1, of: 1 }, progress: { timestep: 5, energyDb: -20 }, limit: -50, elapsed: 5, decay: { rate: 1.437, etaSec: null } }).text,
  'running: excitation 1 of 1 · timestep 5 · energy −20.0 dB / −50.0 dB · 1.44 dB/1000 steps · 5 s', 'status: decay without a time per timestep: rate only');
eq(V.status({ kind: 'done', seconds: 60, notConverged: true }), { text: 'done in 1 min 00 s · NOT CONVERGED', kind: 'notconv' }, 'status: done, not converged');
eq(V.status({ kind: 'done', seconds: 60, notConverged: true }, true).kind, 'stale', 'status: stale wins over not converged');
const resNC = { nports: 3, converged: [true, true, false], energy_limit: -50, stopped: [{ k: 3, port: 3, reason: 'time limit', energy_db: -38.21, timesteps: 120000 }], timesteps: [1, 2, 3] };
eq(V.resultRows(resNC).find((r) => r[0] === 'Converged'), ['Converged', 'NO: excitation 3 (port 3) stopped by the time limit at −38.2 dB, end criterion −50.0 dB'], 'result rows: not converged names the excitation, reason and energy');
eq(V.resultRows({ nports: 1, converged: [true], stopped: [], timesteps: [5] }).find((r) => r[0] === 'Converged'), ['Converged', 'yes'], 'result rows: converged');
eq(V.resultRows({ nports: 1, timesteps: [5] }).some((r) => r[0] === 'Converged'), false, 'result rows: older result.json without the flag: no row');
eq(V.gapText({ layer: 'TopMetal2', gap: 2.0966, geff: 1.4825, angle: 45, cell: 2, at: [-127.7412, 117.7488], port: null, level: 'error' }),
  'TopMetal2: gap 2.097 µm across a 45° edge at (-127.741, 117.749) µm resolves with any cell of at most 1.482 µm; the cell in metal is 2 µm: the mesh merges the conductors', 'gap text: error across a 45° edge');
eq(V.gapText({ layer: 'TopMetal1', gap: 3, geff: 3, angle: 0, cell: 2.6, at: [11.5, 0.5], port: 1, level: 'warning' }),
  'TopMetal1: gap 3 µm across an axis-parallel edge at (11.5, 0.5) µm, the gap of port 1 resolves with any cell of at most 3 µm; the cell in metal of 2.6 µm is marginal (a cell of 2.4 µm or less has a 25 % margin)', 'gap text: marginal, names the port');
ok(/across an edge at 30° to the axes/.test(V.gapText({ layer: 'M', gap: 2, geff: 1.46, angle: 30, cell: 2, at: [0, 0], level: 'error' })), 'gap text: other angles');
eq(V.gapText(null), '', 'gap text: none');

console.log(`emview_test: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
