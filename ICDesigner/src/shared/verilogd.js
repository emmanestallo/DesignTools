'use strict';
/* global Host, Symbols, VerilogA */
// Verilog (digital) views: behavioural Verilog blocks simulated together with the analog circuit. ngspice runs
// them in Icarus Verilog through the XSPICE d_cosim element (simulation="ivlng"); bridges convert at the
// boundary between the digital and the analog domain (adc_bridge for inputs, dac_bridge for outputs).
//
//   <library>/<cell>/<view>/verilog.json   { type: 'verilog', module }
//   <library>/<cell>/<view>/verilog.v      the source; `include files and other modules: in this folder
//   <workspace>/.icd_cache/vvp/<lib>/<cell>/<view>/<module>[_<params>].vvp (+ .stamp)
//
// Symbol pins are one per bit: a port "d" of [3:0] gives d[3] d[2] d[1] d[0]. d_cosim takes the input bits,
// then the output bits, then the inout bits, each port in declaration order with its leftmost bit first.

const VerilogD = (() => {
  const SRC = 'verilog.v';
  const DIRS = { input: 'in', output: 'out', inout: 'inout' };
  const SKIP = new Set(['wire', 'reg', 'logic', 'signed', 'unsigned', 'integer', 'real', 'tri', 'var', 'bit', 'wand', 'wor', 'supply0', 'supply1']);

  // constant expressions of ranges: integers (also sized and based literals), parameters, the operators
  // + - * / % ** << >> <<< >>> and parentheses with Verilog's precedence (unary, then **, then * / %, then + -, then
  // the shifts; all left-associative), and $clog2(). A small parser: the pages' content security policy forbids eval
  function constEval(expr, params, depth = 0) {
    if (depth > 8) return NaN;
    const based = { d: 10, h: 16, b: 2, o: 8 };
    const s = String(expr).replace(/(\d*)\s*'[sS]?([dDhHbBoO])\s*([0-9a-fA-F_]+)/g, (m, w, b, v) => String(parseInt(v.replace(/_/g, ''), based[b.toLowerCase()])));
    const toks = s.match(/\d+|\$?[A-Za-z_]\w*|<<<|>>>|<<|>>|\*\*|[-+*/%()]|\S/g) || [];
    let i = 0;
    const pow2 = (n) => 2 ** n;
    const atom = () => {
      const t = toks[i++];
      if (t === '(') { const v = shift(); if (toks[i++] !== ')') throw new Error('paren'); return v; }
      if (t === '-') return -atom();
      if (t === '+') return atom();
      if (/^\d+$/.test(t || '')) return parseInt(t, 10);
      if (t === '$clog2') {
        if (toks[i++] !== '(') throw new Error('paren');
        const x = shift();
        if (toks[i++] !== ')') throw new Error('paren');
        let r = 0;
        for (let v = Math.trunc(x) - 1; v > 0; v = Math.floor(v / 2)) r++;
        return r;
      }
      const p = params.find((x) => x.n === t);
      if (p) { const v = constEval(p.def, params, depth + 1); if (Number.isFinite(v)) return v; }
      throw new Error('not constant');
    };
    const power = () => { let v = atom(); while (toks[i] === '**') { i++; v = Math.trunc(v ** atom()); } return v; };
    const prod = () => { let v = power(); while (['*', '/', '%'].includes(toks[i])) { const op = toks[i++], b = power(); v = op === '*' ? v * b : op === '/' ? Math.trunc(v / b) : v % b; } return v; };
    const sum = () => { let v = prod(); while (toks[i] === '+' || toks[i] === '-') { const op = toks[i++], b = prod(); v = op === '+' ? v + b : v - b; } return v; };
    const shift = () => {
      let v = sum();
      while (['<<', '>>', '<<<', '>>>'].includes(toks[i])) { const op = toks[i++], b = sum(); v = op[0] === '<' ? v * pow2(b) : Math.floor(v / pow2(b)); }
      return v;
    };
    try { const v = shift(); return i === toks.length && Number.isFinite(v) ? v : NaN; } catch { return NaN; }
  }
  // "[7:0]" -> { msb: 7, lsb: 0 } ; null for none
  function range(text, params) {
    const m = /\[([^:\]]+):([^\]]+)\]/.exec(text || '');
    if (!m) return null;
    const msb = constEval(m[1], params), lsb = constEval(m[2], params);
    return Number.isFinite(msb) && Number.isFinite(lsb) ? { msb, lsb } : { error: m[0] };
  }

  // a parameter list: a statement "parameter A = 1, B = 2" or an ANSI list "parameter A = 1, parameter B = 2"; every
  // element may repeat the keyword (parameter or localparam, which then holds for the following elements) and carry
  // a type and a range: "parameter integer A = 1", "parameter [3:0] B = 4'd2", "localparam signed [7:0] C = -1"
  function parseParamList(s, line, out, local = false) {
    for (const part of splitTop(s)) {
      const k = /^(parameter|localparam)\b\s*/.exec(part);
      if (k) local = k[1] === 'localparam';
      const m = /^(?:(?:integer|real|realtime|time|signed|unsigned|string|bit|logic|reg|int)\s+|\[[^\]]*\]\s*)*(\w+)\s*=\s*([\s\S]+)$/.exec(part.slice(k ? k[0].length : 0).trim());
      if (m) out.push({ n: m[1], def: m[2].trim().replace(/\s+/g, ' '), line, local });
    }
  }
  function splitTop(s) {
    const parts = [];
    let depth = 0, cur = '';
    for (const c of s) {
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      if (c === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += c;
    }
    if (cur.trim()) parts.push(cur);
    return parts.map((p) => p.trim()).filter(Boolean);
  }
  const lineAt = (text, idx) => text.slice(0, idx).split('\n').length;

  // { modules: [{ name, ports: [{ name, dir, msb, lsb, width }], params: [{ n, def, line }], line }], errors }
  function parse(text) {
    const src = VerilogA.preprocess(String(text || ''));
    const modules = [], errors = [];
    const re = /\bmodule\s+(\w+)/g;
    let m;
    while ((m = re.exec(src))) {
      const endIdx = src.indexOf('endmodule', re.lastIndex);
      const body = src.slice(re.lastIndex, endIdx < 0 ? src.length : endIdx);
      const mod = { name: m[1], ports: [], params: [], line: lineAt(src, m.index) };
      if (endIdx < 0) errors.push({ msg: `module ${m[1]} has no endmodule`, line: mod.line });
      let k = 0;
      const ws = () => { while (k < body.length && /\s/.test(body[k])) k++; };
      const close = (i) => { let d = 0; for (let j = i; j < body.length; j++) { if (body[j] === '(') d++; else if (body[j] === ')' && --d === 0) return j; } return body.length - 1; };
      ws();
      if (body[k] === '#') { k++; ws(); if (body[k] === '(') { const j = close(k); parseParamList(body.slice(k + 1, j), mod.line, mod.params); k = j + 1; ws(); } }
      const order = [], decl = new Map();
      if (body[k] === '(') {
        const j = close(k);
        let dir = null, rng = '';
        for (const item of splitTop(body.slice(k + 1, j))) {
          const words = item.replace(/(\[[^\]]*\])/g, ' $1 ').split(/\s+/).filter(Boolean);
          let ansi = false;
          for (const w of words) {
            if (DIRS[w]) { dir = DIRS[w]; rng = ''; ansi = true; } else if (w.startsWith('[')) { rng = w; ansi = true; }
          }
          const name = words.filter((w) => /^\w+$/.test(w) && !DIRS[w] && !SKIP.has(w)).pop();
          if (!name) continue;
          order.push(name);
          if (dir && (ansi || decl.size)) decl.set(name, { dir, rng });
        }
        k = j + 1;
      }
      // body statements: parameters, non-ANSI port declarations
      const rest = body.slice(k), base = re.lastIndex + k;
      let pos = 0;
      for (const st0 of rest.split(';')) {
        const st = st0.replace(/\(\*[\s\S]*?\*\)/g, ' ').trim();
        const line = lineAt(src, base + pos + st0.match(/^\s*/)[0].length);
        pos += st0.length + 1;
        let d;
        if (/^parameter\b/.test(st)) parseParamList(st, line, mod.params);
        else if (/^localparam\b/.test(st)) parseParamList(st, line, mod.params, true);
        else if ((d = /^(input|output|inout)\b([\s\S]*)$/.exec(st))) {
          const rngM = /\[[^\]]*\]/.exec(d[2]);
          for (const n of d[2].replace(/\[[^\]]*\]/g, ' ').split(/[\s,]+/).filter((x) => /^\w+$/.test(x) && !SKIP.has(x))) decl.set(n, { dir: DIRS[d[1]], rng: rngM ? rngM[0] : '' });
        }
      }
      for (const name of order) {
        const dd = decl.get(name);
        if (!dd) { errors.push({ msg: `module ${mod.name}: port ${name} has no direction`, line: mod.line }); continue; }
        const r = range(dd.rng, mod.params);
        if (r && r.error) { errors.push({ msg: `module ${mod.name}: cannot evaluate the range ${r.error} of port ${name}`, line: mod.line }); continue; }
        const width = r ? Math.abs(r.msb - r.lsb) + 1 : 1;
        if (width > 32) errors.push({ msg: `module ${mod.name}: port ${name} has ${width} bits; d_cosim takes at most 32 per port`, line: mod.line });
        mod.ports.push({ name, dir: dd.dir, msb: r ? r.msb : null, lsb: r ? r.lsb : null, width });
      }
      modules.push(mod);
      if (endIdx >= 0) re.lastIndex = endIdx + 9;
    }
    if (!modules.length) errors.push({ msg: 'no module found', line: 1 });
    return { modules, errors };
  }

  // the bits of a port, leftmost first: [{ pin: 'd[3]', port, dir }]
  function bits(port) {
    if (port.msb == null) return [{ pin: port.name, port: port.name, dir: port.dir }];
    const out = [];
    const step = port.msb >= port.lsb ? -1 : 1;
    for (let i = port.msb; ; i += step) { out.push({ pin: `${port.name}[${i}]`, port: port.name, dir: port.dir }); if (i === port.lsb) break; }
    return out;
  }
  // d_cosim order: inputs, outputs, inouts
  function cosimBits(module) {
    const all = [];
    for (const d of ['in', 'out', 'inout']) for (const p of module.ports) if (p.dir === d) all.push(...bits(p));
    return all;
  }

  // bridge parameters of a Verilog instance (shown in the inspector, stored as ms.<name>)
  function bridgeParams(vdd) {
    return [
      { n: 'ms.vlo', def: '0', label: 'logic 0 level (V)' },
      { n: 'ms.vhi', def: String(vdd), label: 'logic 1 level (V)' },
      { n: 'ms.vth', def: '', label: 'input threshold (V, default (vlo+vhi)/2)' },
      { n: 'ms.tr', def: '50p', label: 'output rise time' },
      { n: 'ms.tf', def: '50p', label: 'output fall time' },
      { n: 'ms.delay', def: '1p', label: 'd_cosim output delay' },
      { n: 'ms.idelay', def: '1p', label: 'input bridge delay (A/D)' },
    ];
  }

  function pickModule(parsed, chosen, cell) { return VerilogA.pickModule(parsed, chosen, cell); }

  // ---------------------------------------------------------------- files and compilation
  function srcFile(ws, lib, cell, view) { const d = ws.viewDir(lib, cell, view); return d ? Host.path.join(d, SRC) : null; }
  // one .vvp per module and parameter set: parameters are fixed when Icarus compiles
  function vvpFile(ws, lib, cell, view, module, params = []) {
    const tag = params.length ? '_' + VerilogA.hash(params.join(' ')) : '';
    return Host.path.join(ws.dir, '.icd_cache', 'vvp', lib, cell, view, module + tag + '.vvp');
  }
  // Icarus and its libvvp (built with --enable-libvvp), and ngspice's ivlng.vpi
  function tools() {
    const t = Host.tools().tools;
    const iv = t.iverilog;
    const root = iv ? Host.path.dirname(Host.path.dirname(iv)) : null;
    const libvvp = root ? [Host.path.join(root, 'lib', 'libvvp.so'), Host.path.join(root, 'lib64', 'libvvp.so')].find((f) => Host.fs.exists(f)) : null;
    const ng = t.ngspice ? Host.path.dirname(Host.path.dirname(t.ngspice)) : null;
    const vpi = ng ? [Host.path.join(ng, 'lib', 'ngspice', 'ivlng.vpi')].find((f) => Host.fs.exists(f)) : null;
    return { iverilog: iv, libvvp, vpi };
  }

  function parseDiagnostics(lines) {
    const out = [];
    for (const l of lines) {
      const m = /^(.*?):(\d+):\s*(error|warning|sorry)?:?\s*(.*)$/i.exec(l);
      if (m && /\.(s?v|vh|vams)$/i.test(m[1])) out.push({ kind: /warning/i.test(m[3] || '') ? 'warning' : 'error', file: m[1], line: +m[2], msg: m[4].trim() });
      else if (/^\s*(\d+) error\(s\)/.test(l)) continue;
    }
    return out;
  }

  // the files of a view folder Icarus compiles: the .v/.sv files that no file of the folder `includes (an included
  // file is read through -I <folder> where it is included; compiling it as well would define its modules twice).
  // keep: files compiled in any case (the view's verilog.v). Sorted by name
  function compileFiles(dir, keep = []) {
    const entries = Host.fs.list(dir).filter((e) => !e.isDir).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    const included = new Set();
    for (const n of entries.filter((x) => /\.(s?v|s?vh|vams|inc)$/i.test(x))) {
      const text = VerilogA.stripComments(Host.fs.readText(Host.path.join(dir, n)) || '');
      for (const m of text.matchAll(/`include\s+"([^"]+)"/g)) if (Host.path.basename(m[1]) !== n) included.add(Host.path.basename(m[1]));
    }
    const kept = new Set(keep.map((f) => Host.path.basename(f)));
    return entries.filter((n) => /\.(s?v)$/i.test(n) && (kept.has(n) || !included.has(n))).map((n) => Host.path.join(dir, n));
  }
  // hash of what a compile reads: the compiler, the list of compiled files (which follows from the include set) and the
  // name and text of every Verilog file of the view folder (compiled and included ones), so that any edit recompiles
  function sourcesHash(dir, compiler, compiled) {
    const parts = [String(compiler || ''), ...compiled.map((f) => Host.path.basename(f))];
    for (const e of Host.fs.list(dir).filter((x) => !x.isDir && /\.(s?v|s?vh|vams|inc|h)$/i.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      parts.push(e.name, Host.fs.readText(Host.path.join(dir, e.name)) || '');
    }
    return VerilogA.hash(parts.join('\u0000'));
  }
  // a temporary output name of its own for each compile, renamed onto the cache entry when complete (parallel runs and
  // other app windows may compile the same entry at the same time; the rename is atomic, the last one wins)
  let tmpSeq = 0;
  const tmpName = (f) => `${f}.new-${Date.now().toString(36)}-${(tmpSeq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const pending = new Map();
  // compile (lib, cell, view) for one parameter set: params [[name, value]]. opts { log, force }
  function ensure(ws, lib, cell, view, params = [], opts = {}) {
    const info = ws.vlInfo(lib, cell, view);
    if (!info || !info.module) return Promise.resolve({ ok: false, error: `${lib} ${cell} ${view}: no module in the Verilog source`, diags: (info ? info.errors : []).map((e) => ({ kind: 'error', ...e })) });
    const pl = params.map(([k, v]) => `${k}=${v}`);
    const vvp = vvpFile(ws, lib, cell, view, info.module.name, pl);
    if (pending.has(vvp)) return pending.get(vvp);
    const p = compile(ws, info, params, vvp, opts).finally(() => pending.delete(vvp));
    pending.set(vvp, p);
    return p;
  }
  async function compile(ws, info, params, vvp, { log = null, force = false } = {}) {
    const tl = tools();
    const dir = Host.path.dirname(info.src);
    const others = compileFiles(dir, [SRC]).filter((f) => Host.path.basename(f) !== SRC);
    const h = sourcesHash(dir, tl.iverilog, [info.src, ...others]) + ':' + VerilogA.hash(params.map((x) => x.join('=')).join(' '));
    const stampF = vvp + '.stamp';
    const stamp = Host.fs.readJSON(stampF);
    const res = { ok: false, vvp, module: info.module.name, diags: [], compiled: false };
    if (!force && stamp && stamp.hash === h && Host.fs.exists(vvp)) { res.ok = true; return res; }
    if (!tl.iverilog) { res.error = 'Icarus Verilog (iverilog) not found: install_dependencies.sh builds it into ~/eda/tools/iverilog, or set it in Tools > Settings'; return res; }
    Host.fs.mkdir(Host.path.dirname(vvp));
    const tmp = tmpName(vvp);
    const args = ['-g2012', '-o', tmp, '-s', info.module.name, '-I', dir];
    for (const [k, v] of params) args.push(`-P${info.module.name}.${k}=${v}`);
    args.push(info.src, ...others);
    if (log) log(`iverilog ${args.join(' ')}`);
    const lines = [];
    const r = await Host.proc.run({ cmd: tl.iverilog, args, cwd: dir, timeout: 600 }, (line) => {
      lines.push(line);
      if (log && line.trim()) log(line, /error/i.test(line) ? 'error' : /warning/i.test(line) ? 'warn' : 'dim');
    });
    Host.fs.writeText(vvp + '.log', lines.join('\n'));
    res.diags = parseDiagnostics(lines);
    if (r.code !== 0 || !Host.fs.exists(tmp)) {
      res.error = `iverilog failed (exit ${r.code})${res.diags.length ? '' : ': ' + (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`;
      Host.fs.rm(tmp);
      return res;
    }
    const e = Host.fs.rename(tmp, vvp);
    if (e) { res.error = e; return res; }
    Host.fs.writeJSON(stampF, { hash: h, module: info.module.name, params, at: new Date().toISOString() });
    res.ok = true;
    res.compiled = true;
    return res;
  }

  // the icd_cosim design of a netlist (nl.cosim: wrapper text and source files), compiled into one .vvp, cached
  // by the hash of the wrapper and all files of the view folders (included ones too). opts { log }. Resolves
  // { ok, vvp, diags, compiled, error }. Calls for the same design while one compiles share its result
  const pendingCosim = new Map();
  function compileCosim(ws, cs, opts = {}) {
    const tl = tools();
    if (!tl.iverilog) return Promise.resolve({ ok: false, diags: [], compiled: false, error: 'Icarus Verilog (iverilog) not found' });
    const dirs = [...new Set(cs.sources.map((f) => Host.path.dirname(f)))];
    const all = [];
    for (const d of dirs) for (const e of Host.fs.list(d).filter((x) => !x.isDir && /\.(s?v|s?vh|vams|inc)$/i.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) all.push(Host.path.join(d, e.name));
    const h = VerilogA.hash([tl.iverilog, cs.wrapper, ...all.map((f) => f + '\u0000' + (Host.fs.readText(f) || ''))].join('\u0001'));
    const base = Host.path.join(ws.dir, '.icd_cache', 'vvp', 'cosim', h);
    if (pendingCosim.has(base)) return pendingCosim.get(base).then((r) => ({ ...r, compiled: false }));
    const p = compileCosimNow(cs, dirs, base, tl, opts).finally(() => pendingCosim.delete(base));
    pendingCosim.set(base, p);
    return p;
  }
  async function compileCosimNow(cs, dirs, base, tl, { log = null } = {}) {
    const res = { ok: false, diags: [], compiled: false, vvp: base + '.vvp', wrapper: base + '.v' };
    if (Host.fs.exists(res.vvp)) { res.ok = true; return res; }
    const files = dirs.flatMap((d) => compileFiles(d, cs.sources.filter((f) => Host.path.dirname(f) === d)));
    Host.fs.mkdir(Host.path.dirname(base));
    Host.fs.writeText(res.wrapper, cs.wrapper);
    const tmp = tmpName(res.vvp);
    const args = ['-g2012', '-o', tmp, '-s', 'icd_cosim', ...dirs.flatMap((d) => ['-I', d]), res.wrapper, ...files];
    if (log) log(`iverilog ${args.join(' ')}`);
    const lines = [];
    const r = await Host.proc.run({ cmd: tl.iverilog, args, cwd: Host.path.dirname(base), timeout: 600 }, (line) => {
      lines.push(line);
      if (log && line.trim()) log(line, /error/i.test(line) ? 'error' : /warning/i.test(line) ? 'warn' : 'dim');
    });
    Host.fs.writeText(base + '.log', lines.join('\n'));
    res.diags = parseDiagnostics(lines);
    if (r.code !== 0 || !Host.fs.exists(tmp)) { res.error = `iverilog failed (exit ${r.code})`; Host.fs.rm(tmp); return res; }
    const e = Host.fs.rename(tmp, res.vvp);
    if (e) { res.error = e; return res; }
    res.ok = true;
    res.compiled = true;
    return res;
  }
  // the files d_cosim opens, in the run folder (the netlist names them relative to it)
  function stage(cs, compiled, rdir) {
    const tl = tools();
    return Host.fs.copyFile(compiled.vvp, Host.path.join(rdir, 'icd_cosim.vvp')) || Host.fs.writeText(Host.path.join(rdir, 'icd_cosim.v'), cs.wrapper)
      || Host.fs.symlink(tl.libvvp, Host.path.join(rdir, 'libvvp.so')) || Host.fs.symlink(tl.vpi, Host.path.join(rdir, 'ivlng.vpi'));
  }

  // ---------------------------------------------------------------- symbols
  function symbolData(module, title) {
    const pins = module.ports.flatMap((p) => bits(p).map((b) => ({ name: b.pin, dir: p.dir === 'inout' ? 'inout' : p.dir })));
    const lenOf = (dir) => pins.filter((p) => p.dir === dir).reduce((m, p) => Math.max(m, p.name.length), 0);
    const minWidth = (lenOf('in') + Math.max(lenOf('out'), lenOf('inout'))) * 5 + String(title).length * 6 + 36;
    // digital blocks keep all pins at the sides (a pin named vdd is a logic input here, not a supply)
    const sides = Object.fromEntries(pins.map((p, i) => [p.name, p.dir === 'out' ? 'right' : p.dir === 'in' ? 'left' : (i % 2 ? 'right' : 'left')]));
    const sym = Symbols.boxSymbol(pins, { title, minWidth, sides });
    const rect = sym.shapes.find((s) => s.t === 'rect');
    const x1 = Math.min(rect.b[0], rect.b[2]), y1 = Math.min(rect.b[1], rect.b[3]), y2 = Math.max(rect.b[1], rect.b[3]);
    // a "digital" mark in the corner
    const shapes = [...sym.shapes, { t: 'text', x: x1 + 4, y: y2 - 7, text: 'V', size: 6, anchor: 'start' }];
    const labels = [...sym.labels, { kind: 'params', x: x1, y: y1 - 10, anchor: 'start' }];
    return { shapes, pins: sym.pins, labels: labels.map((l) => ({ ...l, title: undefined })) };
  }
  const samePins = (sym, module) => {
    if (!sym) return false;
    const want = module.ports.flatMap(bits).map((b) => b.pin.toLowerCase());
    return sym.pins.length === want.length && want.every((n) => sym.pins.some((q) => q.name.toLowerCase() === n));
  };

  function template(cell) {
    return `// Digital block ${cell} in Verilog. ngspice simulates it with Icarus Verilog (XSPICE d_cosim) together with
// the analog circuit. Each port that meets an analog net gets a bridge: inputs are compared with the
// threshold, outputs drive the logic levels with the rise and fall times (instance parameters ms.*).
\`timescale 1ns/1ps

module ${cell} #(parameter WIDTH = 4) (
  input  wire             clk,
  input  wire             rst_n,
  output reg  [WIDTH-1:0] count
);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) count <= 0;
    else        count <= count + 1'b1;
endmodule
`;
  }

  return { parse, constEval, compileFiles, sourcesHash, pickModule, bits, cosimBits, bridgeParams, srcFile, vvpFile, tools, ensure, compileCosim, stage, parseDiagnostics, symbolData, samePins, template, SRC };
})();

if (typeof module !== 'undefined') module.exports = { VerilogD };
