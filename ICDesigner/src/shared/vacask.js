'use strict';
/* global Host, Raw, parseSI, Netlist */
// VACASK (Verilog-A Circuit Analysis Kernel, https://codeberg.org/arpadbuermen/VACASK): netlist syntax, the
// simulation deck, the run environment, staging of Verilog-A sources, and conversion of its results.
//
// Netlist: VACASK's own netlist syntax. `name (n1 n2 ...) master p=v ...`, `model name master p=v`, `subckt name (ports) ... ends`,
// `//` comments, `ground 0`, `global vdd`, a `control ... endc` block with `options`, `var` (design variables are
// circuit variables, so a DC sweep can sweep them) and `analysis <name> <type> ...`: each analysis writes
// <name>.raw, so the analyses are named op, dc, ac, noise, tran.
// Numbers: VACASK reads SI prefixes, but M is mega there (milli in SPICE) and g is not giga, so every SPICE number
// is written as a plain number.
// Verilog-A: VACASK compiles a .va file given to `load` with its own OpenVAF-Reloaded, into the run folder, named
// after the source. Each view's source is staged as va/<module>/<module>.va (with the files it includes).
// Parameters a module does not mark type="instance" are model parameters: they go on the model line.
// Results: raw files with nodes named bare (out), subcircuit nodes X1:mid, branch flows V0:flow(br). They are
// rewritten in ngspice's form (v(out), v(x1.mid), i(v0); ngspice plot names; noise in V/sqrt(Hz) and integrated), so
// expressions, the waveform viewer and the operating-point annotation read them as ngspice results.

const Vacask = (() => {
  // ------------------------------------------------------------ tools
  function tools() {
    const t = Host.tools().tools || {};
    const bin = t.vacask || null;
    const root = bin ? Host.path.dirname(Host.path.dirname(bin)) : null;
    const deplib = root && Host.fs.exists(Host.path.join(root, 'deplib')) ? Host.path.join(root, 'deplib') : null;
    return { vacask: bin, root, deplib };
  }
  // environment of a run: VACASK's private shared libraries (KLU, OpenBLAS) when they are not system-wide, and
  // PDK_ROOT/PDK, which the PDK's .vacaskrc.toml (include and OSDI module paths) expands
  function env(pdk = 'ihp-sg13g2') {
    const { deplib } = tools();
    const e = { PDK_ROOT: Host.tools().pdkRoot, PDK: pdk };
    if (!deplib) return e;
    const cur = (Host.launch.env && Host.launch.env.LD_LIBRARY_PATH) || '';
    return { ...e, LD_LIBRARY_PATH: cur ? `${deplib}:${cur}` : deplib };
  }
  // the PDK's VACASK folder (models converted from ngspice by VACASK's sg13g2tovc), or null
  function pdkDir(pdk) {
    const d = Host.path.join(Host.tools().pdkRoot, pdk, 'libs.tech', 'vacask');
    return Host.fs.exists(Host.path.join(d, 'models')) ? d : null;
  }

  // ------------------------------------------------------------ values and names
  const NUM_RE = /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*(?:meg|mil|[tgkmuµnpfa])?[a-zA-Z]*\s*$/i;
  // integers from 2^31 up get a decimal point: VACASK reads an integer literal as a 32-bit int
  const fmt = (v) => { const s = String(v); return Number.isInteger(v) && Math.abs(v) >= 2147483648 && !/[.e]/i.test(s) ? s + '.0' : s; };
  // a parameter value: a SPICE number becomes a plain number; an expression keeps its names, its {braces} become
  // parentheses and the SPICE numbers inside it plain numbers
  function val(v) {
    const s = String(v == null ? '' : v).trim();
    if (s === '') return '0';
    if (NUM_RE.test(s)) return fmt(parseSI(s));
    if (/^".*"$/.test(s)) return s;
    return '(' + s.replace(/^\{|\}$/g, '').replace(/[{}]/g, (c) => (c === '{' ? '(' : ')'))
      .replace(/(^|[^A-Za-z0-9_.])((?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(?:meg|mil|[tgkmunpfa])?)(?![A-Za-z0-9_(])/gi,
        (m, pre, n) => pre + fmt(parseSI(n))) + ')';
  }
  const str = (s) => `"${String(s).replace(/"/g, '')}"`;
  // node names: identifiers or non-negative integers
  function node(n) {
    if (n === '0') return '0';
    let s = String(n).replace(/\[(\d+)\]/g, '_$1').replace(/[^A-Za-z0-9_]/g, '_');
    if (/^[0-9]/.test(s) && !/^[0-9]+$/.test(s)) s = 'n' + s;
    return s || 'n_';
  }
  // instance and model names
  const ident = (s) => String(s).replace(/[^A-Za-z0-9_]/g, '_').replace(/^([0-9])/, '_$1');
  // instance line
  const inst = (name, nodes, master, params = []) => `${ident(name)} (${nodes.map(node).join(' ')}) ${master}${params.length ? ' ' + params.join(' ') : ''}`;
  const kv = (k, v) => `${k}=${val(v)}`;

  // ------------------------------------------------------------ Verilog-A staging
  // copy the source of each Verilog-A view the netlist uses into <dir>/va/<module>/ (main file renamed <module>.va)
  function stage(ws, nl, dir) {
    const loads = [];
    // the PDK's VACASK configuration (include and module search paths) goes in the run folder
    for (const pdk of nl.vacaskPdks || []) {
      const d = pdkDir(pdk);
      if (!d) throw new Error(`${pdk}: the PDK has no VACASK models (libs.tech/vacask; VACASK's sg13g2tovc converts them)`);
      Host.fs.mkdir(dir);
      const err = Host.fs.copyFile(Host.path.join(d, '.vacaskrc.toml'), Host.path.join(dir, '.vacaskrc.toml'));
      if (err) throw new Error(`cannot copy the PDK's .vacaskrc.toml: ${err}`);
    }
    for (const u of (nl.vaUsed || new Map()).values()) {
      const vdir = ws.viewDir(u.lib, u.cell, u.view);
      if (!vdir) throw new Error(`${u.lib} ${u.cell} ${u.view}: no folder for the Verilog-A source`);
      const dst = Host.path.join(dir, 'va', u.module);
      Host.fs.mkdir(dst);
      for (const e of Host.fs.list(vdir)) {
        if (e.isDir || /\.json$/.test(e.name)) continue;
        const to = e.name === 'veriloga.va' ? `${u.module}.va` : e.name;
        const err = Host.fs.copyFile(Host.path.join(vdir, e.name), Host.path.join(dst, to));
        if (err) throw new Error(`cannot stage ${e.name} of ${u.cell}: ${err}`);
      }
      loads.push(`va/${u.module}/${u.module}.va`);
    }
    return loads;
  }

  // ------------------------------------------------------------ PDK model shims
  // IHP SG13G2 MOS varactor (sg13_hv_svaricap) in the PDK's VACASK library (converted from ngspice by sg13g2tovc):
  //  - the well resistor rww is written r=(... rwellvw*(v(2,4)) ...), a node voltage in a parameter expression,
  //    which VACASK 0.3.4 rejects ("Function 'v' not found"). The three coefficients of v(2,4) (rwellvw, rwellwvw,
  //    rwellnxvw) are 0 in this PDK, so the deck carries a copy of the subcircuit with v(2,4) replaced by 0 (exact) and
  //    the instances call it; a coefficient that is not 0 (another PDK version) stops the netlist with a message.
  //  - transient noise stops with "Flicker noise exponent out of range" on the well-substrate diode dsubw
  //    (sp_diode). The cause is in VACASK's SPICE diode and hits every sp_diode (analogLib diode, the PDK's diodes):
  //    see diodeModule(). For transient noise the copy's diode model uses icd_sp_diode.
  // ------------------------------------------------------------ the SPICE diode in transient noise
  // VACASK 0.3.4's SPICE diode (sp_diode) has its sidewall flicker source inside if ($param_given(rsw)), so without rsw
  // its exponent is never evaluated and transient noise stops with "Flicker noise exponent out of range". In decks with
  // transient noise every sp_diode model becomes icd_sp_diode: VACASK's own diode.va (from its installation) with that
  // source moved out of the condition and weighted 0 when rsw is not given. DC, AC and noise are the same; the module
  // is embedded in the deck and compiled by VACASK. The PDK's model files that define sp_diode models are embedded too,
  // as copies with icd_sp_diode (with the files that include them: an include is found in the run folder first).
  function diodeModule() {
    const src = tools().root ? Host.path.join(tools().root, 'src', 'vacask', 'devices', 'spice', 'diode.va') : null;
    const va = src && Host.fs.readText(src);
    if (!va) throw new Error('transient noise with a diode needs VACASK\'s diode.va (src/vacask/devices/spice under the VACASK installation): VACASK 0.3.4\'s compiled SPICE diode stops transient noise with "Flicker noise exponent out of range"');
    const line = va.split('\n').find((l) => /flicker_noise\(/.test(l) && /"flickersw"/.test(l));
    const at = va.indexOf('    // Instance output variable computation');
    if (!line || at < 0 || !/^module sp_diode\(/m.test(va)) throw new Error(`VACASK's diode.va has an unexpected form (${src}): cannot prepare the diode for transient noise`);
    const moved = line.trim().replace('flicker_noise(', 'flicker_noise(($param_given(rsw) ? 1.0 : 0.0)*');
    return va.replace(line + '\n', '').replace('    // Instance output variable computation', () => `    // ICDesigner: sidewall flicker source outside if ($param_given(rsw)), weighted 0 without rsw\n    ${moved}\n\n    // Instance output variable computation`)
      .replace(/^module sp_diode\(/m, 'module icd_sp_diode(');
  }
  const SPD = /(\bmodel\s+\S+\s+)sp_diode\b/g;
  // the PDK model files to embed for transient noise: those reachable from the deck's includes that define sp_diode
  // models (patched) and the files on the include chain to them (unchanged copies). The varactor's files are left out
  // (the deck has its own copy of the varactor). [{ name, text }]
  function pdkDiodeCopies(roots, dir) {
    const read = (n) => Host.fs.readText(Host.path.join(dir, 'models', n));
    const memo = new Map();   // name -> needs a copy
    const visit = (n, depth) => {
      if (memo.has(n)) return memo.get(n);
      memo.set(n, false);
      const text = /svaricap/i.test(n) ? null : read(n);
      if (text == null || depth > 12) return false;
      let need = SPD.test(text);
      SPD.lastIndex = 0;
      for (const m of text.matchAll(/^\s*include\s+"([^"/]+)"/gm)) if (visit(m[1], depth + 1)) need = true;
      memo.set(n, need);
      return need;
    };
    for (const r of roots) visit(r, 0);
    return [...memo.entries()].filter(([, need]) => need).map(([n]) => n).sort().map((name) => ({ name, text: read(name).replace(SPD, '$1icd_sp_diode') }));
  }
  const VARACTOR = 'sg13_hv_svaricap';
  const VAR_COEFFS = ['rwellvw', 'rwellwvw', 'rwellnxvw'];
  const usesMaster = (text, master) => new RegExp(`\\)\\s*${master}(?=\\s|$)`, 'm').test(text);
  // the PDK file that defines the varactor for the corner section of cornerMOShv.lib the run includes
  function varactorFile(models, dir) {
    const hv = (models || []).find((m) => m.enabled !== false && m.file && /cornerMOShv\.lib$/i.test(Host.path.basename(m.file)));
    const lib = Host.fs.readText(Host.path.join(dir, 'models', 'cornerMOShv.lib')) || '';
    let name = 'sg13g2_svaricaphv_mod.lib';
    if (hv && hv.section) {
      const sec = new RegExp(`^\\s*section\\s+${hv.section}\\s*$([\\s\\S]*?)^\\s*endsection`, 'm').exec(lib);
      const inc = sec && /include\s+"(sg13g2_svaricaphv[^"]*)"/.exec(sec[1]);
      if (inc) name = inc[1];
    }
    return Host.path.join(dir, 'models', name);
  }
  // the patched copy of the varactor subcircuit (name sg13_hv_svaricap_icd) and, for transient noise, the diode module
  // to embed. Throws with a message when the shim would not be exact
  function varactorShim(models, dir, tranNoise) {
    const f = varactorFile(models, dir);
    const text = Host.fs.readText(f);
    const where = `IHP varactor ${VARACTOR} in VACASK (${Host.path.basename(f)})`;
    if (!text) throw new Error(`${where}: cannot read ${f}`);
    const a = text.indexOf(`subckt ${VARACTOR}(`);
    const b = a < 0 ? -1 : text.indexOf('\nends', a);
    if (b < 0) throw new Error(`${where}: no subckt ${VARACTOR} in the PDK file`);
    let s = text.slice(a, b + 5);
    for (const k of VAR_COEFFS) {
      const m = new RegExp(`parameters\\s+${k}\\s*=\\s*(\\S+)`).exec(s);
      if (!m || Number(m[1]) !== 0) {
        throw new Error(`${where}: the well resistor depends on the node voltage v(2,4) (${k} = ${m ? m[1] : 'not found'}), which VACASK cannot evaluate in a parameter expression; ICDesigner replaces v(2,4) by 0 only while ${VAR_COEFFS.join(', ')} are 0: simulate the varactor with ngspice or Xyce`);
      }
    }
    s = s.replace(/v\(\s*2\s*,\s*4\s*\)/g, '0').replace(`subckt ${VARACTOR}(`, `subckt ${VARACTOR}_icd(`);
    if (/\bv\s*\(/.test(s)) throw new Error(`${where}: the subcircuit uses another node voltage in an expression, which VACASK cannot evaluate`);
    let embed = null;
    if (tranNoise) {
      try { embed = diodeModule(); } catch (e) { throw new Error(`${where}, substrate diode: ${e.message}`); }
      s = s.replace(/(model\s+dsubw\s+)sp_diode\b/, '$1icd_sp_diode');
      if (!/icd_sp_diode/.test(s)) throw new Error(`${where}: no sp_diode model dsubw in the subcircuit: cannot prepare it for transient noise`);
    }
    return { subckt: `// ${VARACTOR} of the PDK with v(2,4) -> 0 (exact: ${VAR_COEFFS.join(', ')} are 0)${tranNoise ? ', diode dsubw as icd_sp_diode' : ''}\n${s}`, embed };
  }

  // ------------------------------------------------------------ deck
  // setup: { title, vars: {}, temp, options, analyses (the ANA analysis state), vaLoads: [paths], saves: [save directives],
  //          models: [{ file, section, enabled }] (the ngspice model files and corner sections of the run; with PDK
  //          devices the files of the same name in the PDK's VACASK folder are included) }
  // an analysis of the ANA state that runs: enabled and in the list of chosen analyses (Analyses.isOn; a state without
  // the list flag counts as in the list)
  const on = (x) => !!(x && x.enabled && (typeof Analyses !== 'undefined' ? Analyses.isOn(x) : x.added !== false));   // eslint-disable-line no-undef
  function deck(top, setup, nl) {
    const L = [`${setup.title || `${top.lib} ${top.cell} ${top.view}`}`, `// netlisted by ICDesigner for VACASK ${new Date().toISOString()}`, ''];
    let subckts = nl.subckts, topText = nl.topText, models = nl.models;
    const tr = (setup.analyses || {}).tran || {};
    const tranNoise = !!(on(tr) && tr.noisefmax && parseSI(tr.noisefmax) > 0);
    const embeds = [];       // { name, text } files written into the run folder by VACASK (embed)
    let diode = false;       // the deck needs icd_sp_diode (transient noise with sp_diode models)
    const at = L.length;     // the load of icd_sp_diode goes here, before the PDK's includes use it
    for (const pdk of nl.vacaskPdks || []) {
      const d = pdkDir(pdk);
      const incs = ['sg13g2_vacask_common.lib'];
      L.push(`// ${pdk}: the PDK's VACASK models`, 'include "sg13g2_vacask_common.lib"');
      for (const m of setup.models || []) {
        if (m.enabled === false || !m.file) continue;
        const f = Host.path.basename(m.file);
        if (d && Host.fs.exists(Host.path.join(d, 'models', f))) { L.push(`include ${str(f)}${m.section ? ' section=' + m.section : ''}`); incs.push(f); }
      }
      if ((nl.vacaskStdcells || []).includes(pdk)) L.push('include "sg13g2_stdcell.inc"');
      L.push('');
      if (pdk === 'ihp-sg13g2' && d && [...subckts, topText].some((x) => usesMaster(x, VARACTOR))) {
        const sh = varactorShim(setup.models, d, tranNoise);
        const re = new RegExp(`(\\)\\s*)${VARACTOR}(?=\\s|$)`, 'gm');
        subckts = subckts.map((x) => x.replace(re, `$1${VARACTOR}_icd`));
        topText = topText.replace(re, `$1${VARACTOR}_icd`);
        L.push(sh.subckt, '');
        if (sh.embed) diode = true;
      }
      if (tranNoise && d) {
        const copies = pdkDiodeCopies(incs, d);
        if (copies.length) { diode = true; embeds.push(...copies); L.push(`// transient noise: ${copies.map((c) => c.name).join(', ')} embedded with icd_sp_diode for sp_diode (see diodeModule)`, ''); }
      }
    }
    if (tranNoise && models.some((x) => SPD.test(x))) { SPD.lastIndex = 0; models = models.map((x) => x.replace(SPD, '$1icd_sp_diode')); diode = true; }
    SPD.lastIndex = 0;
    if (diode) { embeds.unshift({ name: 'icd_sp_diode.va', text: diodeModule() }); L.splice(at, 0, '// transient noise: VACASK\'s SPICE diode with its sidewall flicker source always evaluated (see diodeModule)', 'load "icd_sp_diode.va"', ''); }
    L.push('load "resistor.osdi"', 'load "capacitor.osdi"', 'load "inductor.osdi"');
    for (const f of nl.vacaskLoads || []) L.push(`load ${str(f)}`);
    for (const f of setup.vaLoads || []) L.push(`load ${str(f)}`);
    L.push('', 'model resistor resistor', 'model capacitor capacitor', 'model inductor inductor',
      'model vsource vsource', 'model isource isource', 'model vcvs vcvs', 'model vccs vccs', 'model ccvs ccvs', 'model cccs cccs', 'model mutual mutual', '');
    L.push('ground 0');
    if (nl.globals.size) L.push(`global ${[...nl.globals].map(node).join(' ')}`);
    L.push('');
    if (models.length) L.push(...models, '');
    if (subckts.length) L.push(...subckts, '');
    L.push(`// top cell ${top.lib} ${top.cell}`, topText, '');
    L.push('control', ...controlLines(setup, nl).map((l) => '  ' + l), 'endc', '');
    // the embedded files go first; VACASK resolves includes before it writes embedded files, so the caller writes them into
    // the run folder before the run as well (writeEmbeds)
    if (embeds.length) L.splice(2, 0, ...embeds.flatMap((e) => [`embed ${str(e.name)} <<<FILE`, e.text, '>>>FILE', '']));
    return L.join('\n');
  }

  function controlLines(setup, nl) {
    const a = setup.analyses || {};
    const C = [];
    const opts = [];
    if (setup.temp != null && String(setup.temp).trim() !== '') opts.push(`temp=${val(setup.temp)}`);
    if (setup.options && String(setup.options).trim()) opts.push(String(setup.options).trim());
    // transient noise: the LTE floor (tran_noiselte, VACASK default 1); oscillators may need a higher one
    if (on(a.tran) && a.tran.noisefmax && parseSI(a.tran.noisefmax) > 0 && String(a.tran.noiselte || '').trim() !== '') opts.push(`tran_noiselte=${val(a.tran.noiselte)}`);
    if (opts.length) C.push(`options ${opts.join(' ')}`);
    const vars = Object.entries(setup.vars || {}).filter(([k, v]) => k && String(v).trim() !== '');
    if (vars.length) C.push(`var ${vars.map(([k, v]) => `${ident(k)}=${val(v)}`).join(' ')}`);
    if (setup.saves && setup.saves.length) C.push(`save ${setup.saves.join(' ')}`);
    const sweep = (x) => (x.type === 'dec' || !x.type ? `mode="dec" points=${val(x.points)}` : x.type === 'oct' ? `mode="oct" points=${val(x.points)}` : `mode="lin" points=${val(x.points)}`);
    // the analysis registry (analyses.js, in the analysis window) says which enabled analyses VACASK runs: those it
    // marks vacask, without an issue (a missing source, a bias sweep or an outer DC source, which VACASK does not run)
    const reg = typeof Analyses !== 'undefined' ? Analyses : null;   // eslint-disable-line no-undef
    const runs = (k) => !!(on(a[k]) && (!reg || (reg.get(k) && reg.get(k).vacask && !reg.issue(k, a[k], { sim: 'vacask' }))));
    if (runs('op')) C.push('analysis op op');
    if (runs('dc') && a.dc.src) {
      let target;
      if (a.dc.src === 'temp') target = 'option="temp"';
      else {
        const src = (nl.vacaskSources || {})[String(a.dc.src).toLowerCase()];
        if (!src) throw new Error(`DC sweep: no DC source named ${a.dc.src} in the top cell (VACASK sweeps a vdc/idc of the top level)`);
        // a source whose dc is a design variable: sweep the variable (VACASK cannot sweep a parameter bound to an expression)
        target = src.variable ? `variable=${str(src.variable)}` : `instance=${str(src.name)} parameter="dc"`;
      }
      C.push(`sweep dc ${target} from=${val(a.dc.start)} to=${val(a.dc.stop)} step=${val(a.dc.step)}`, '  analysis dc op');
    }
    if (runs('ac')) C.push(`analysis ac ac from=${val(a.ac.fstart)} to=${val(a.ac.fstop)} ${sweep(a.ac)}`);
    if (runs('noise') && a.noise.src) {
      const out = a.noise.ref ? `[${str(node(Netlist.net(a.noise.out)))}, ${str(node(Netlist.net(a.noise.ref)))}]` : str(node(Netlist.net(a.noise.out)));
      const src = (nl.vacaskSources || {})[String(a.noise.src).toLowerCase()];
      C.push(`analysis noise noise out=${out} in=${str(src ? src.name : ident(a.noise.src))} from=${val(a.noise.fstart)} to=${val(a.noise.fstop)} ${sweep(a.noise)}`);
    }
    if (runs('tran')) {
      const stop = parseSI(a.tran.stop);
      const P = [`stop=${val(a.tran.stop)}`, `step=${a.tran.step ? val(a.tran.step) : fmt(stop / 1000)}`];
      if (a.tran.maxstep) P.push(`maxstep=${val(a.tran.maxstep)}`);
      if (a.tran.start) P.push(`start=${val(a.tran.start)}`);
      if (a.tran.uic) {
        P.push('icmode="uic"');
        const ics = (nl.vacaskIcs || []).map((c) => (c.m && c.m !== '0' ? `${str(c.p)}, ${str(c.m)}, ${val(c.v)}` : `${str(c.p)}, ${val(c.v)}`));
        if (ics.length) P.push(`ic={${ics.join(', ')}}`);
      }
      if (a.tran.noisefmax && parseSI(a.tran.noisefmax) > 0) {
        P.push(`noisefmax=${val(a.tran.noisefmax)}`);
        if (a.tran.noisefmin) P.push(`noisefmin=${val(a.tran.noisefmin)}`);
        P.push(`noisemode=${str(a.tran.noisemode || 'sde')}`);
        if (a.tran.noiseseed) P.push(`noiseseed=${val(a.tran.noiseseed)}`);
        if (a.tran.oversample) P.push(`oversample=${val(a.tran.oversample)}`);
      }
      C.push(`analysis tran tran ${P.join(' ')}`);
    }
    return C;
  }

  // write the files a deck embeds (embed "name" <<<FILE ... >>>FILE) into the run folder, for the includes that read them.
  // Returns null or an error text
  function writeEmbeds(dir, text) {
    for (const m of String(text).matchAll(/^embed "([^"/]+)" <<<FILE\n([\s\S]*?)\n>>>FILE$/gm)) {
      const e = Host.fs.writeText(Host.path.join(dir, m[1]), m[2]);
      if (e) return `cannot write ${m[1]}: ${e}`;
    }
    return null;
  }

  // ------------------------------------------------------------ results
  const PLOTNAME = { op: 'Operating Point', dc: 'DC transfer characteristic', ac: 'AC Analysis', tran: 'Transient Analysis',
    noise: 'Noise Spectral Density Curves', noiseint: 'Integrated Noise' };
  // VACASK vector name -> ngspice name and type
  function rename(name, scaleKind) {
    const n = String(name).toLowerCase();
    if (n === 'time') return { name: 'time', type: 'time' };
    if (n === 'frequency') return { name: 'frequency', type: 'frequency' };
    const br = /^(.*):flow\(br\)$/.exec(n);
    if (br) return { name: `i(${br[1].replace(/:/g, '.')})`, type: 'current' };
    void scaleKind;
    return { name: `v(${n.replace(/:/g, '.')})`, type: 'voltage' };
  }
  // integral of a density over frequency, as ngspice integrates noise: a power law S = S1 (f/f1)^a between points
  function trapz(x, y) {
    let s = 0;
    for (let i = 1; i < x.length; i++) {
      const f1 = x[i - 1], f2 = x[i], s1 = y[i - 1], s2 = y[i];
      if (!(f1 > 0 && f2 > f1 && s1 > 0 && s2 > 0)) { s += 0.5 * (s1 + s2) * (f2 - f1); continue; }
      const a = Math.log(s2 / s1) / Math.log(f2 / f1);
      s += Math.abs(a + 1) < 1e-9 ? s1 * f1 * Math.log(f2 / f1) : s1 * f1 / (a + 1) * (Math.pow(f2 / f1, a + 1) - 1);
    }
    return s;
  }

  // rewrite the raw files of a run folder in ngspice's form; kinds: analyses that ran. Returns [] or error strings
  function convertResults(dir, kinds, info = {}) {
    const errs = [];
    for (const k of kinds) {
      const f = Host.path.join(dir, k + '.raw');
      const u8 = Host.fs.readBinary(f);
      if (!u8) continue;
      let p;
      try { p = Raw.parse(u8)[0]; } catch (e) { errs.push(`${k}.raw: ${e.message}`); continue; }
      if (!p) continue;
      if (k === 'noise') {
        const fi = p.vars.findIndex((v) => v.name === 'frequency');
        const oi = p.vars.findIndex((v) => v.name === 'onoise');
        const gi = p.vars.findIndex((v) => v.name === 'gain');
        if (fi < 0 || oi < 0) { errs.push('noise.raw: no frequency/onoise vectors'); continue; }
        const fr = p.re[fi], on = p.re[oi];
        const inn = gi >= 0 ? on.map((v, i) => (p.re[gi][i] > 0 ? v / p.re[gi][i] : 0)) : null;
        const vars = [{ name: 'frequency', type: 'frequency' }, { name: 'onoise_spectrum', type: 'voltage-density' }];
        const re = [fr, on.map(Math.sqrt)];
        if (inn) { vars.push({ name: 'inoise_spectrum', type: 'voltage-density' }); re.push(inn.map(Math.sqrt)); }
        p.vars.forEach((v, i) => {
          const m = /^n\((.*)\)$/.exec(v.name);
          if (m) { vars.push({ name: `onoise_${m[1].replace(/[:,]/g, '.')}`, type: 'voltage-density' }); re.push(p.re[i].map(Math.sqrt)); }
        });
        Host.fs.writeBinary(f, Raw.write({ title: p.title, date: p.date, plotname: PLOTNAME.noise, complex: false, vars, n: p.n, re }));
        const ivars = [{ name: 'v(onoise_total)', type: 'voltage' }], ire = [Float64Array.of(Math.sqrt(trapz(fr, on)))];
        if (inn) { ivars.push({ name: 'v(inoise_total)', type: 'voltage' }); ire.push(Float64Array.of(Math.sqrt(trapz(fr, inn)))); }
        Host.fs.writeBinary(Host.path.join(dir, 'noiseint.raw'), Raw.write({ title: p.title, date: p.date, plotname: PLOTNAME.noiseint, complex: false, vars: ivars, n: 1, re: ire }));
        continue;
      }
      const vars = p.vars.map((v, i) => {
        if (k === 'dc' && i === 0) return { name: info.dcScale || 'v-sweep', type: /^i/.test(info.dcScale || '') ? 'current' : 'voltage' };
        return rename(v.name, k);
      });
      Host.fs.writeBinary(f, Raw.write({ title: p.title, date: p.date, plotname: PLOTNAME[k] || p.plotname, complex: p.complex, vars, n: p.n, re: p.re, im: p.im }));
    }
    return errs;
  }

  // error lines in VACASK's output
  const FATAL = /(^|\s)(error|Error)\b|syntax error|aborted|not found|could not compile|Failed to/;

  return { tools, env, pdkDir, val, str, node, ident, inst, kv, stage, deck, writeEmbeds, controlLines, convertResults, rename, varactorShim, diodeModule, pdkDiodeCopies, FATAL };
})();

if (typeof module !== 'undefined') module.exports = { Vacask };
