'use strict';
// Pure helpers of the analysis window (no DOM; also loads in node for tests/anaview_test.js): run-matrix text,
// analysis pills and card lines, spec parsing, result summaries (min/max/mean, pass counts, worst case), sort order,
// CSV text, netlist line classes, log filtering. Number parsing/formatting comes from ui.js through use().

const AnaView = (() => {
  const SI = { parseSI: null, fmtSI: null };
  // browser: ui.js globals; node: the test passes them
  const use = (o) => Object.assign(SI, o);
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

  // ------------------------------------------------------------ run matrix
  // m: { corners, temps, sweep (null: no sweep), total, label (of the only run) } -> { text, total, parts }
  // factors of 1 are left out: "3 corners × 3 temps × 5 sweep = 45 runs", a single run reads "1 run · nominal"
  function runMatrix(m) {
    const parts = [];
    if (m.corners > 1) parts.push(`${m.corners} corners`);
    if (m.temps > 1) parts.push(`${m.temps} temps`);
    if (m.sweep != null && m.sweep !== 1) parts.push(`${m.sweep} sweep`);
    let text;
    if (m.total === 1) text = `1 run · ${m.label || 'nominal'}`;
    else if (parts.length) text = `${parts.join(' × ')} = ${plural(m.total, 'run')}`;
    else text = plural(m.total, 'run');
    return { text, total: m.total, parts };
  }

  // ------------------------------------------------------------ analyses
  // short engineering text of a SPICE number ("10g" -> "10G", "1meg" -> "1M"); unparseable text stays as typed
  function siShort(s) {
    const v = SI.parseSI ? SI.parseSI(s) : NaN;
    if (Number.isNaN(v) || !SI.fmtSI) return String(s == null ? '' : s).trim();
    return SI.fmtSI(v, '', 4).replace(' ', '');
  }
  // why an enabled analysis is not run (controlLines skips it): null when it runs
  function analysisIssue(k, a) {
    if (!a || !a.enabled) return null;
    if (k === 'dc' && !a.src) return 'no swept source chosen: the DC sweep is not run';
    if (k === 'noise' && !a.src) return 'no input source chosen: the noise analysis is not run';
    return null;
  }
  // run-bar pills of the enabled analyses: [{ k, text, issue }]
  function analysisPills(an) {
    const out = [];
    for (const k of ['op', 'tran', 'dc', 'ac', 'noise']) {
      const a = an[k];
      if (!a || !a.enabled) continue;
      let text = k;
      if (k === 'tran') text = `tran ${siShort(a.stop)}`;
      else if (k === 'dc' && a.src) text = `dc ${a.src === 'temp' ? 'temp' : a.src} ${siShort(a.start)}–${siShort(a.stop)}`;
      else if (k === 'ac' || (k === 'noise' && a.src)) text = `${k} ${siShort(a.fstart)}–${siShort(a.fstop)}`;
      out.push({ k, text, issue: analysisIssue(k, a) });
    }
    return out;
  }
  // the one- or two-line argument summary of an analysis card
  function cardLines(k, a) {
    if (k === 'op') return ['node voltages', 'device operating points'];
    if (k === 'tran') {
      const l2 = [a.step ? 'step ' + a.step : 'step auto'];
      if (a.start) l2.push('start ' + a.start);
      if (a.maxstep) l2.push('max ' + a.maxstep);
      if (a.uic) l2.push('uic');
      if (a.noisefmax) l2.push('noise ' + a.noisefmax);
      return [`stop ${a.stop}`, l2.join(' · ')];
    }
    if (k === 'dc') return a.src ? [a.src === 'temp' ? 'temperature' : a.src, `${a.start} → ${a.stop} step ${a.step}`] : ['(no swept source)', `${a.start} → ${a.stop} step ${a.step}`];
    if (k === 'ac') return [`${a.type || 'dec'} ${a.points} points`, `${a.fstart} → ${a.fstop} Hz`];
    if (k === 'noise') return [`v(${a.out}${a.ref ? ',' + a.ref : ''}) ${a.src ? 'from ' + a.src : '(no input source)'}`, `${a.points}/dec ${a.fstart} → ${a.fstop} Hz`];
    return [''];
  }

  // ------------------------------------------------------------ sweep, durations
  function sweepPreview(vals) {
    const n = vals.length;
    if (!n) return 'no values';
    return `${plural(n, 'value')}: ${n <= 4 ? vals.join(' ') : `${vals[0]} … ${vals[n - 1]}`}`;
  }
  function fmtDuration(ms) {
    if (ms == null || !Number.isFinite(ms)) return '';
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)} s`;
    const m = Math.floor(s / 60), r = Math.floor(s % 60);
    return m < 60 ? `${m}m ${String(r).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  }

  // ------------------------------------------------------------ specs
  // the same three forms specCheck() evaluates; { error } when it never could (bad form, not a number, empty range)
  function parseSpec(spec) {
    if (spec == null || !String(spec).trim()) return null;
    const s = String(spec).trim();
    const P = (x) => (SI.parseSI ? SI.parseSI(x) : NaN);
    const num = (x) => { const v = P(x); return Number.isNaN(v) ? null : v; };
    let m;
    if ((m = /^<\s*(\S+)$/.exec(s))) { const v = num(m[1]); return v == null ? { error: `"${m[1]}" is not a number` } : { op: '<', hi: v }; }
    if ((m = /^>\s*(\S+)$/.exec(s))) { const v = num(m[1]); return v == null ? { error: `"${m[1]}" is not a number` } : { op: '>', lo: v }; }
    if ((m = /^(\S+)\s+(\S+)$/.exec(s))) {
      const lo = num(m[1]), hi = num(m[2]);
      if (lo == null) return { error: `"${m[1]}" is not a number` };
      if (hi == null) return { error: `"${m[2]}" is not a number` };
      if (lo > hi) return { error: 'the lower bound is above the upper bound: it can never pass' };
      return { op: 'range', lo, hi };
    }
    return { error: 'not a spec: use "< 1n", "> 60" or "40 60" (lower upper)' };
  }
  // distance to failing: > 0 (or >= 0 for a range) passes; the smallest is the worst case
  function specMargin(p, v) {
    if (!p || p.error || typeof v !== 'number' || Number.isNaN(v)) return null;
    if (p.op === '<') return p.hi - v;
    if (p.op === '>') return v - p.lo;
    return Math.min(v - p.lo, p.hi - v);
  }

  // ------------------------------------------------------------ values and summaries
  const isNum = (v) => typeof v === 'number' && !Number.isNaN(v);
  const isWave = (v) => !!(v && typeof v === 'object' && v.wave);
  const isErr = (v) => typeof v === 'string' && v.startsWith('error');
  // type badge of a value: waveform | scalar | op | error | n/a | null (unknown)
  function valueType(v, analysis) {
    if (v == null) return null;
    if (isWave(v)) return 'waveform';
    if (isNum(v)) return analysis === 'op' ? 'op' : 'scalar';
    if (isErr(v)) return 'error';
    if (v === 'n/a') return 'n/a';
    return null;
  }
  // per output over the runs: numbers of the successful runs -> min/max/mean, spec pass/fail counts through
  // check(spec, value) (specCheck), worst-case run index; total counts every run (a failed run never passes)
  function summarize(runs, outputs, check) {
    const out = {};
    for (const o of outputs) {
      let n = 0, sum = 0, min = null, max = null, pass = 0, fail = 0, worst = null, worstM = Infinity, type = null;
      const p = parseSpec(o.spec);
      runs.forEach((r, i) => {
        const v = r.ok && r.values ? r.values[o.name] : undefined;
        if (type == null && r.ok) type = valueType(v, o.analysis);
        if (isNum(v)) {
          n++; sum += v;
          if (min == null || v < min) min = v;
          if (max == null || v > max) max = v;
          const mg = specMargin(p, v);
          if (mg != null && mg < worstM) { worstM = mg; worst = i; }
        }
        if (o.spec && check) { const c = check(o.spec, v); if (c === true) pass++; else if (c === false) fail++; }
      });
      out[o.name] = { n, min, max, mean: n ? sum / n : null, pass, fail, total: runs.length, worst: p && !p.error ? worst : null, spec: p, type };
    }
    return out;
  }
  // specs over the runs: an output passes when it passes in every run -> { pass, total }
  function specTotals(sum, outputs) {
    let pass = 0, total = 0;
    for (const o of outputs) {
      const s = sum[o.name];
      if (!s || !s.spec || s.spec.error) continue;
      total++;
      if (s.pass === s.total && s.total > 0) pass++;
    }
    return { pass, total };
  }

  // outputs with a valid spec that do not pass in every run: [{ name, spec, worst (run index or null), pass, total, failedRuns }]
  function specFailures(runs, outputs, sum) {
    const failedRuns = runs.filter((r) => !r.ok).length;
    const out = [];
    for (const o of outputs) {
      const s = sum[o.name];
      if (!s || !s.spec || s.spec.error || (s.pass === s.total && s.total > 0)) continue;
      out.push({ name: o.name, spec: o.spec.trim(), worst: s.worst, pass: s.pass, total: s.total, failedRuns });
    }
    return out;
  }

  // ------------------------------------------------------------ sorting
  // indices of runs ordered by an output value (dir 1 ascending, -1 descending, 0 run order); numbers first, stable,
  // the rest (failed runs, waveforms, errors) after them in run order
  function sortOrder(runs, key, dir) {
    const idx = runs.map((_, i) => i);
    if (!key || !dir) return idx;
    const val = (i) => { const r = runs[i]; const v = r.ok && r.values ? r.values[key] : undefined; return isNum(v) ? v : null; };
    const nums = idx.filter((i) => val(i) != null), rest = idx.filter((i) => val(i) == null);
    nums.sort((a, b) => (val(a) - val(b)) * dir || a - b);
    return nums.concat(rest);
  }
  // header clicks: ascending -> descending -> run order
  function nextSort(cur, key) {
    if (!cur || cur.key !== key) return { key, dir: 1 };
    if (cur.dir === 1) return { key, dir: -1 };
    return { key: null, dir: 0 };
  }

  // ------------------------------------------------------------ CSV
  function csvCell(s) {
    const t = String(s);
    return /[",\r\n]/.test(t) || /^\s|\s$/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  }
  // numbers at full precision (shortest round-trip text), waveforms empty, errors and n/a as text
  function csvValue(v) {
    if (isNum(v)) return Number.isFinite(v) ? String(v) : v > 0 ? 'inf' : '-inf';
    if (v == null || isWave(v) || typeof v === 'number') return '';
    return csvCell(v);
  }
  function csv(runs, outputs) {
    const rows = [['run', 'status', ...outputs.map((o) => o.name)].map(csvCell).join(',')];
    for (const r of runs) rows.push([csvCell(r.label), csvCell(r.ok ? 'ok' : r.error || 'failed'), ...outputs.map((o) => csvValue(r.ok && r.values ? r.values[o.name] : undefined))].join(','));
    return rows.join('\n') + '\n';
  }

  // ------------------------------------------------------------ netlist lines
  const VACASK_KW = /^(load|include|model|parameters|section|endsection|control|endc|options|analysis|save|print|postprocess|ground|global|subckt|ends|embed|var|abort|sweep|elaborate)\b/;
  // one line -> { cls: blank|cmt|dir|cont|ctl|el|text, segs: [{ c, t }] } ; ctx carries the .control state
  function classifyLine(line, ctx) {
    const t = line.trim();
    const lead = line.slice(0, line.length - line.trimStart().length);
    const word = (cls, wcls) => { const m = /^(\s*)(\S+)(.*)$/.exec(line); return { cls, segs: [{ c: '', t: m[1] }, { c: wcls, t: m[2] }, { c: '', t: m[3] }].filter((s) => s.t) }; };
    if (!t) return { cls: 'blank', segs: [] };
    if (t[0] === '*' || t.startsWith('//') || t[0] === ';') return { cls: 'cmt', segs: [{ c: 'cmt', t: line }] };
    if (/^\.control\b/i.test(t)) { ctx.control = true; return word('dir', 'dir'); }
    if (/^\.endc\b/i.test(t)) { ctx.control = false; return word('dir', 'dir'); }
    if (t[0] === '.') return word('dir', 'dir');
    if (t[0] === '+') return { cls: 'cont', segs: [{ c: '', t: lead }, { c: 'cont', t: '+' }, { c: '', t: t.slice(1) }].filter((s) => s.t) };
    if (ctx.control) return word('ctl', 'ctl');
    if (VACASK_KW.test(t)) return word('dir', 'dir');
    if (/^[A-Za-z]/.test(t)) return word('el', 'el');
    return { cls: 'text', segs: [{ c: '', t: line }] };
  }
  function netlistLines(text) {
    const ctx = { control: false };
    return String(text).split('\n').map((l) => classifyLine(l, ctx));
  }

  // ------------------------------------------------------------ log
  // "[tt 27C] message" -> ['tt 27C', 'message']
  function splitRunPrefix(text) {
    const m = /^\[([^\]]+)\] ([\s\S]*)$/.exec(text);
    return m ? [m[1], m[2]] : [null, text];
  }
  // f: { sev: all|warn|error, text } ; the text filter is a case-insensitive substring of the whole line
  function logMatch(l, f) {
    if (f.sev === 'warn' && l.kind !== 'warn') return false;
    if (f.sev === 'error' && l.kind !== 'error') return false;
    if (f.text && !l.text.toLowerCase().includes(f.text.toLowerCase())) return false;
    return true;
  }
  function logCounts(lines) {
    const c = { all: lines.length, warn: 0, error: 0 };
    for (const l of lines) { if (l.kind === 'warn') c.warn++; else if (l.kind === 'error') c.error++; }
    return c;
  }
  const logFilter = (lines, f) => lines.filter((l) => logMatch(l, f));

  return { use, plural, runMatrix, siShort, analysisIssue, analysisPills, cardLines, sweepPreview, fmtDuration, parseSpec, specMargin, isNum, isWave, isErr,
    valueType, summarize, specTotals, specFailures, sortOrder, nextSort, csvCell, csvValue, csv, classifyLine, netlistLines, splitRunPrefix, logMatch, logCounts, logFilter };
})();

if (typeof parseSI === 'function' && typeof fmtSI === 'function') AnaView.use({ parseSI, fmtSI });   // eslint-disable-line no-undef
if (typeof module !== 'undefined') module.exports = { AnaView };
