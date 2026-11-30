'use strict';
/* global Host, Symbols, Geom */
// Verilog-A views: parsing (modules, ports, parameters), compilation by OpenVAF to OSDI for ngspice, and
// box symbols from the module ports.
//
//   <library>/<cell>/<view>/veriloga.json   { type: 'veriloga', module }   (module: which module of the file, or null)
//   <library>/<cell>/<view>/veriloga.va     the source; `include of other files is relative to this folder
//   <workspace>/.icd_cache/osdi/<lib>/<cell>/<view>/<module>.osdi (+ .stamp: hash of the sources)
//
// A cell instance netlisted from a veriloga view becomes an OSDI instance:  N<name> <nets> <model>, with
// .model <model> <module> <parameters> (one model per parameter set) and pre_osdi <file> in the deck.
// The parser only reads what the netlister and the symbol need; OpenVAF checks the language.

const VerilogA = (() => {
  const SRC = 'veriloga.va';

  // ---------------------------------------------------------------- preprocessing
  // comments out (newlines kept, so that line numbers stay), simple `define/`ifdef handling; `include ignored
  function stripComments(text) {
    let out = '', i = 0;
    const n = text.length;
    while (i < n) {
      const c = text[i], d = text[i + 1];
      if (c === '"') {
        let j = i + 1;
        while (j < n && text[j] !== '"' && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
        out += text.slice(i, j + 1); i = j + 1;
      } else if (c === '/' && d === '/') {
        while (i < n && text[i] !== '\n') i++;
      } else if (c === '/' && d === '*') {
        const j = text.indexOf('*/', i + 2);
        const end = j < 0 ? n : j + 2;
        out += text.slice(i, end).replace(/[^\n]/g, ' ');
        i = end;
      } else { out += c; i++; }
    }
    return out;
  }

  function preprocess(text) {
    const defs = new Map();
    const lines = stripComments(text).split('\n');
    const stack = [];   // { active, taken }
    const active = () => stack.every((s) => s.active);
    const out = [];
    for (const raw of lines) {
      const line = raw.trim();
      let m;
      if ((m = line.match(/^`(ifdef|ifndef)\s+(\w+)/))) {
        const on = defs.has(m[2]) === (m[1] === 'ifdef');
        stack.push({ active: on, taken: on }); out.push(''); continue;
      }
      if ((m = line.match(/^`elsif\s+(\w+)/))) {
        const s = stack[stack.length - 1];
        if (s) { const on = !s.taken && defs.has(m[1]); s.active = on; s.taken = s.taken || on; }
        out.push(''); continue;
      }
      if (/^`else\b/.test(line)) { const s = stack[stack.length - 1]; if (s) { s.active = !s.taken; s.taken = true; } out.push(''); continue; }
      if (/^`endif\b/.test(line)) { stack.pop(); out.push(''); continue; }
      if (!active()) { out.push(''); continue; }
      if ((m = line.match(/^`define\s+(\w+)(\s+(.*))?$/))) {
        if (!/^`define\s+\w+\(/.test(line)) defs.set(m[1], (m[3] || '').trim());   // macros with arguments are not expanded
        out.push(''); continue;
      }
      if ((m = line.match(/^`undef\s+(\w+)/))) { defs.delete(m[1]); out.push(''); continue; }
      if (/^`(include|timescale|resetall|default_\w+)\b/.test(line)) { out.push(''); continue; }
      out.push(raw.replace(/`(\w+)/g, (all, name) => (defs.has(name) ? defs.get(name) : all)));
    }
    return out.join('\n');
  }

  // ---------------------------------------------------------------- parsing
  // split at top-level commas (outside (), [], {}, strings)
  function splitTop(s, sep = ',') {
    const parts = [];
    let depth = 0, cur = '', str = false;
    for (const c of s) {
      if (str) { cur += c; if (c === '"') str = false; continue; }
      if (c === '"') { str = true; cur += c; continue; }
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      if (c === sep && depth === 0) { parts.push(cur); cur = ''; } else cur += c;
    }
    if (cur.trim()) parts.push(cur);
    return parts.map((p) => p.trim()).filter(Boolean);
  }
  // index of the bracket closing the one at i. Bracket types are not matched: Verilog-A ranges mix them,
  // as in "from [0:inf)".
  function closing(s, i) {
    let depth = 0, str = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (str) { if (c === '"') str = false; continue; }
      if (c === '"') str = true;
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c) && --depth === 0) return j;
    }
    return -1;
  }
  const lineAt = (text, idx) => text.slice(0, idx).split('\n').length;
  const DIRS = { input: 'in', output: 'out', inout: 'inout' };
  const TYPE_WORDS = new Set(['real', 'integer', 'string', 'signed', 'unsigned', 'genvar']);
  const NET_WORDS = new Set(['wire', 'electrical', 'voltage', 'current', 'thermal', 'ground', 'wreal', 'kirchoff', 'magnetic', 'rotational', 'translational']);

  // parameter declarations of one statement: "parameter real a = 1 from (0:inf), b = 2"
  function parseParams(stmt, line, out, inst = false) {
    let s = stmt.replace(/^\s*parameter\b/, '').trim();
    let type = 'real';
    for (;;) {
      const m = s.match(/^(real|integer|string|signed|unsigned)\b\s*/);
      if (!m) break;
      if (m[1] === 'integer' || m[1] === 'string') type = m[1];
      s = s.slice(m[0].length);
    }
    if (s.startsWith('[')) { const j = closing(s, 0); s = s.slice(j + 1).trim(); }
    for (const part of splitTop(s)) {
      const m = part.match(/^(\w+)\s*(\[[^\]]*\])?\s*=\s*([\s\S]*)$/);
      if (!m) continue;
      let def = m[3];
      // default ends at a top-level "from" or "exclude"
      const cut = def.search(/\s(from|exclude)\b/);
      const range = cut >= 0 ? def.slice(cut).trim() : '';
      if (cut >= 0) def = def.slice(0, cut);
      out.push({ n: m[1], def: def.trim().replace(/\s+/g, ' '), type: m[2] ? 'array' : type, range: range.replace(/\s+/g, ' '), line, inst });
    }
  }

  // { modules: [{ name, ports: [{ name, dir }], params: [{ n, def, type, range, line }], line }], errors: [{ msg, line }] }
  function parse(text) {
    const src = preprocess(String(text || ''));
    const modules = [], errors = [];
    const re = /\b(module|macromodule)\s+(\w+)/g;
    let m;
    while ((m = re.exec(src))) {
      const start = m.index;
      const endIdx = src.indexOf('endmodule', re.lastIndex);
      const body = src.slice(re.lastIndex, endIdx < 0 ? src.length : endIdx);
      const mod = { name: m[2], ports: [], params: [], line: lineAt(src, start) };
      if (endIdx < 0) errors.push({ msg: `module ${m[2]} has no endmodule`, line: mod.line });
      let k = 0;
      const skipWs = () => { while (k < body.length && /\s/.test(body[k])) k++; };
      skipWs();
      // #( parameter ... ) header parameters
      if (body[k] === '#') {
        k++; skipWs();
        if (body[k] === '(') {
          const j = closing(body, k);
          for (const p of splitTop(body.slice(k + 1, j))) parseParams(p.startsWith('parameter') ? p : 'parameter ' + p, mod.line, mod.params);
          k = j + 1; skipWs();
        }
      }
      // port list
      const portOrder = [];
      const dirOf = new Map();
      const bus = new Set();
      if (body[k] === '(') {
        const j = closing(body, k);
        let dir = null;
        for (const item of splitTop(body.slice(k + 1, j))) {
          const isBus = item.includes('[');
          const words = item.replace(/\[[^\]]*\]/g, ' ').split(/\s+/).filter(Boolean);
          // a direction in an ANSI declaration holds for the following ports until the next one
          for (const w of words) if (DIRS[w]) dir = DIRS[w];
          const name = words.filter((w) => /^\w+$/.test(w) && !DIRS[w] && !NET_WORDS.has(w) && !TYPE_WORDS.has(w)).pop();
          if (!name) continue;
          portOrder.push(name);
          if (dir) dirOf.set(name, dir);
          if (isBus) bus.add(name);
        }
        k = j + 1;
      }
      // statements of the body
      const rest = body.slice(k);
      const base = re.lastIndex + k;
      let pos = 0;
      for (const st0 of rest.split(';')) {
        const st = st0.replace(/\(\*[\s\S]*?\*\)/g, ' ').trim();
        const line = lineAt(src, base + pos + st0.match(/^\s*/)[0].length);
        pos += st0.length + 1;
        let d;
        // (* type="instance" *): an instance parameter (Xyce/ADMS takes it on the instance line)
        if (/^parameter\b/.test(st)) parseParams(st, line, mod.params, /\(\*[^*]*type\s*=\s*"instance"/.test(st0));
        else if ((d = st.match(/^(input|output|inout)\b\s*([\s\S]*)$/))) {
          let names = d[2].replace(/\b(electrical|wire|voltage|current|real|integer)\b/g, ' ');
          const isBus = /\[/.test(names);
          names = names.replace(/\[[^\]]*\]/g, ' ');
          for (const n of names.split(/[\s,]+/).filter((x) => /^\w+$/.test(x))) { dirOf.set(n, DIRS[d[1]]); if (isBus) bus.add(n); }
        } else if ((d = st.match(/^(\w+)\s*(\[[^\]]*\])\s*([\s\S]*)$/)) && NET_WORDS.has(d[1])) {
          for (const n of d[3].split(/[\s,]+/).filter((x) => /^\w+$/.test(x))) if (portOrder.includes(n)) bus.add(n);
        }
      }
      for (const name of portOrder) {
        mod.ports.push({ name, dir: dirOf.get(name) || 'inout' });
        if (bus.has(name)) errors.push({ msg: `module ${mod.name}: port ${name} is a vector (bus); only scalar ports can be netlisted`, line: mod.line });
      }
      modules.push(mod);
      if (endIdx >= 0) re.lastIndex = endIdx + 9;
    }
    if (!modules.length) errors.push({ msg: 'no module found', line: 1 });
    return { modules, errors };
  }

  // the module a view uses: the one chosen in veriloga.json, else the one named like the cell, else the last
  function pickModule(parsed, chosen, cell) {
    const ms = parsed.modules;
    if (!ms.length) return null;
    return (chosen && ms.find((x) => x.name === chosen)) || ms.find((x) => x.name.toLowerCase() === String(cell).toLowerCase()) || ms[ms.length - 1];
  }

  // ---------------------------------------------------------------- files
  function srcFile(ws, lib, cell, view) { const d = ws.viewDir(lib, cell, view); return d ? Host.path.join(d, SRC) : null; }
  function osdiFile(ws, lib, cell, view, module) {
    return Host.path.join(ws.dir, '.icd_cache', 'osdi', lib, cell, view, module + '.osdi');
  }
  // Xyce: the module as an ADMS plugin (buildxyceplugin), loaded with Xyce -plugin
  function pluginFile(ws, lib, cell, view, module) {
    return Host.path.join(ws.dir, '.icd_cache', 'xyce', lib, cell, view, module + '.so');
  }
  // 53-bit string hash (cyrb53)
  function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }
  // hash of the sources of a view: veriloga.va and the files it may include from its folder
  function sourceHash(dir, compiler) {
    const parts = [String(compiler || '')];
    for (const e of Host.fs.list(dir).filter((x) => !x.isDir && /\.(va|vams|vh|inc|include|h)$/i.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      parts.push(e.name, Host.fs.readText(Host.path.join(dir, e.name)) || '');
    }
    return hash(parts.join('\u0000'));
  }

  // ---------------------------------------------------------------- OpenVAF
  // diagnostics from OpenVAF's output:  error: <msg> / warning: <msg>, then  --> file:line:col
  function parseDiagnostics(lines) {
    const out = [];
    let cur = null;
    for (const raw of lines) {
      const l = raw.replace(/\x1b\[[0-9;]*m/g, '');
      let m;
      if ((m = l.match(/^\s*(error|warning|lint)(\[[^\]]*\])?:\s*(.*)$/i))) {
        cur = { kind: /error/i.test(m[1]) ? 'error' : 'warning', msg: m[3].trim() };
        out.push(cur);
      } else if (cur && (m = l.match(/^\s*-->\s*(.*?):(\d+):(\d+)/))) {
        if (cur.line == null) { cur.file = m[1]; cur.line = +m[2]; cur.col = +m[3]; }
      } else if (cur && (m = l.match(/^\s*=\s*(help|note|info):\s*(.*)$/))) {
        cur.msg += ` (${m[2].trim()})`;
      }
    }
    return out;
  }

  const pending = new Map();   // osdi path -> promise of a compilation in progress

  // compile the view if its OSDI file is missing or older than its sources.
  // opts: { log(text, kind), force }. Resolves { ok, osdi, module, diags, compiled, error }
  // opts.sim: 'ngspice' (OpenVAF -> OSDI, default) or 'xyce' (buildxyceplugin -> plugin .so)
  function ensure(ws, lib, cell, view, opts = {}) {
    const info = ws.vaInfo(lib, cell, view);
    if (!info) return Promise.resolve({ ok: false, error: `${lib} ${cell} ${view} is not a Verilog-A view`, diags: [] });
    if (!info.module) return Promise.resolve({ ok: false, error: `${lib} ${cell} ${view}: no module in the source`, diags: info.errors.map((e) => ({ kind: 'error', ...e })) });
    const out = opts.sim === 'xyce' ? pluginFile(ws, lib, cell, view, info.module.name) : info.osdi;
    if (pending.has(out)) return pending.get(out);
    const p = (opts.sim === 'xyce' ? compilePlugin(ws, info, out, opts) : compile(ws, info, opts)).finally(() => pending.delete(out));
    pending.set(out, p);
    return p;
  }

  // Xyce/ADMS: buildxyceplugin -o <name> <file.va> <dir>. The script runs admsXml in <dir> (absolute paths), so
  // <dir> is a copy of the view folder, where the `include files are; the plugin file name depends on the
  // platform (lib<name>.so with CMake), so the newest library in the build folder is taken
  async function compilePlugin(ws, info, out, { log = null, force = false } = {}) {
    const tool = Host.tools().tools.buildxyceplugin;
    const dir = Host.path.dirname(info.src);
    const h = sourceHash(dir, tool);
    const stampF = out + '.stamp';
    const stamp = Host.fs.readJSON(stampF);
    const res = { ok: false, plugin: out, module: info.module.name, diags: [], compiled: false };
    if (!force && stamp && stamp.hash === h && Host.fs.exists(out)) { res.ok = true; return res; }
    if (!tool) { res.error = 'buildxyceplugin (Xyce with plugin support, and ADMS) not found: install_dependencies.sh builds them, or set Xyce in Tools > Settings'; return res; }
    const bdir = out + '.build';
    Host.fs.rm(bdir);
    Host.fs.copyDir(dir, bdir);
    const src = Host.path.join(bdir, Host.path.basename(info.src));
    const name = 'icd_' + info.module.name.replace(/[^A-Za-z0-9_]/g, '_');
    if (log) log(`buildxyceplugin -o ${name} ${src} ${bdir}`);
    const lines = [];
    // buildxyceplugin calls admsXml (Xyce installs one next to itself), cmake and bc from PATH
    const t = Host.tools().tools;
    const path = [t.admsXml && Host.path.dirname(t.admsXml), Host.path.join(Host.env.HOME, 'eda', 'tools', 'cmake', 'bin'), Host.env.PATH].filter(Boolean).join(':');
    const r = await Host.proc.run({ cmd: tool, args: ['-o', name, src, bdir], cwd: bdir, env: { PATH: path }, timeout: 1800 }, (line) => {
      lines.push(line);
      if (log && line.trim()) log(line, /error/i.test(line) ? 'error' : /warning/i.test(line) ? 'warn' : 'dim');
    });
    Host.fs.writeText(out + '.log', lines.join('\n'));
    res.diags = parseAdmsDiagnostics(lines, info.src);
    const libs = Host.fs.find(bdir, '\\.(so|dylib)$', 3).map((f) => ({ f, st: Host.fs.stat(f) })).filter((x) => x.st && x.st.size > 0).sort((a, b) => b.st.mtime - a.st.mtime);
    if (r.code !== 0 || !libs.length) {
      res.error = `buildxyceplugin failed (exit ${r.code})${res.diags.some((d) => d.kind === 'error') ? '' : ': ' + (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`;
      return res;
    }
    const e = Host.fs.copyFile(libs[0].f, out);
    if (e) { res.error = e; return res; }
    Host.fs.writeJSON(stampF, { hash: h, module: info.module.name, compiler: tool, at: new Date().toISOString() });
    res.ok = true;
    res.compiled = true;
    return res;
  }
  // admsXml: "[error] ... file.va:12: ..." and similar
  function parseAdmsDiagnostics(lines, src) {
    const out = [];
    for (const l of lines) {
      const m = /\[(error|fatal|warning)[^\]]*\]\s*(.*)$/i.exec(l);
      if (!m) continue;
      const lm = /:(\d+):/.exec(m[2]);
      out.push({ kind: /warning/i.test(m[1]) ? 'warning' : 'error', msg: m[2].trim(), line: lm ? +lm[1] : null, file: src });
    }
    return out;
  }

  async function compile(ws, info, { log = null, force = false } = {}) {
    const tool = Host.tools().tools.openvaf;
    const dir = Host.path.dirname(info.src);
    const h = sourceHash(dir, tool);
    const stampF = info.osdi + '.stamp';
    const stamp = Host.fs.readJSON(stampF);
    const res = { ok: false, osdi: info.osdi, module: info.module.name, diags: [], compiled: false };
    if (!force && stamp && stamp.hash === h && Host.fs.exists(info.osdi)) { res.ok = true; return res; }
    if (!tool) {
      res.error = 'OpenVAF (openvaf-r) not found: install it into ~/eda/tools/openvaf/bin (install_dependencies.sh does) or set it in Tools > Settings';
      return res;
    }
    Host.fs.mkdir(Host.path.dirname(info.osdi));
    const tmp = info.osdi + '.new';
    Host.fs.rm(tmp);
    if (log) log(`openvaf ${info.src}`);
    const lines = [];
    // the OpenVAF-Reloaded release is linked against LLVM 18 (libLLVM.so.18.1); newer distributions have
    // another LLVM, so the installer puts the library in <openvaf>/lib
    const libDir = Host.path.join(Host.path.dirname(Host.path.dirname(tool)), 'lib');
    const env = Host.fs.exists(libDir) ? { LD_LIBRARY_PATH: [libDir, Host.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } : {};
    const r = await Host.proc.run({ cmd: tool, args: [info.src, '-o', tmp], cwd: dir, env, timeout: 1800 }, (line) => {
      lines.push(line);
      if (log && line.trim()) log(line.replace(/\x1b\[[0-9;]*m/g, ''), /error/i.test(line) ? 'error' : /warning/i.test(line) ? 'warn' : 'dim');
    });
    Host.fs.writeText(info.osdi + '.log', lines.join('\n'));
    res.diags = parseDiagnostics(lines);
    if (r.code !== 0 || r.timedOut || !Host.fs.exists(tmp)) {
      res.error = r.timedOut ? 'OpenVAF timed out' : `OpenVAF failed (exit ${r.code})${res.diags.some((d) => d.kind === 'error') ? '' : ': ' + (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`;
      Host.fs.rm(tmp);
      return res;
    }
    const e = Host.fs.rename(tmp, info.osdi);
    if (e) { res.error = e; return res; }
    Host.fs.writeJSON(stampF, { hash: h, module: info.module.name, compiler: tool, at: new Date().toISOString() });
    res.ok = true;
    res.compiled = true;
    return res;
  }

  // ---------------------------------------------------------------- symbols
  // box symbol from the module ports, with a label for the instance parameters below it
  function symbolData(module, title) {
    // wide enough for the title between the pin names of the left and right sides
    const len = (dir) => module.ports.filter((p) => p.dir === dir).reduce((m, p) => Math.max(m, p.name.length), 0);
    const minWidth = (len('in') + Math.max(len('out'), len('inout'))) * 5 + String(title).length * 6 + 36;
    const sym = Symbols.boxSymbol(module.ports.map((p) => ({ name: p.name, dir: p.dir })), { title, minWidth });
    const y1 = sym.bbox ? Math.min(sym.bbox[1], ...sym.shapes.filter((s) => s.t === 'rect').map((s) => Math.min(s.b[1], s.b[3]))) : -20;
    const x1 = Math.min(...sym.shapes.filter((s) => s.t === 'rect').map((s) => Math.min(s.b[0], s.b[2])));
    const hasBottom = sym.pins.some((p) => p.side === 'bottom');
    const labels = [...sym.labels, { kind: 'params', x: x1, y: (hasBottom ? y1 - 28 : y1) - 10, anchor: 'start' }];
    return { shapes: sym.shapes, pins: sym.pins, labels: labels.map((l) => ({ ...l, title: undefined })) };
  }
  const samePins = (sym, module) => !!sym && sym.pins.length === module.ports.length
    && module.ports.every((p) => sym.pins.some((q) => q.name.toLowerCase() === p.name.toLowerCase()));

  function template(cell) {
    return `// Verilog-A model of ${cell}.
// ICDesigner compiles it with OpenVAF to OSDI and ngspice loads it: a cell whose view list reaches this
// view is netlisted as an OSDI instance. Parameters can be set per instance in the schematic.
\`include "constants.vams"
\`include "disciplines.vams"

module ${cell}(in, out);
  input in;
  output out;
  electrical in, out;

  parameter real gain = 1.0;
  parameter real rout = 1.0e3 from (0:inf);   // output resistance

  analog begin
    // Thevenin output: gain*V(in) behind rout
    I(out) <+ (V(out) - gain * V(in)) / rout;
  end
endmodule
`;
  }

  void Geom;
  return { parse, pickModule, preprocess, stripComments, srcFile, osdiFile, pluginFile, ensure, parseDiagnostics, symbolData, samePins, template, hash, sourceHash, SRC };
})();

if (typeof module !== 'undefined') module.exports = { VerilogA };
