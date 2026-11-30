'use strict';
/* global Host, h, icon, toast, keyName, confirmBox, promptText, logMsg, tilde, currentTheme, Syntax, withAlpha, VerilogA, VerilogD */
// Verilog-A and Verilog view editor: the source with syntax colouring and line numbers, the module's ports and
// parameters in the inspector, compilation (OpenVAF for Verilog-A, Icarus Verilog for Verilog; errors in
// PROBLEMS, click to go to the line), and the box symbol generated from the ports.

const VA_WORDS = {
  keyword: new Set(('module endmodule macromodule input output inout parameter localparam aliasparam real integer string genvar '
    + 'electrical wire ground branch analog begin end function endfunction from exclude inf discipline enddiscipline nature endnature '
    + 'potential flow domain continuous discrete signed').split(' ')),
  control: new Set('if else for while case endcase default repeat generate'.split(' ')),
  system: new Set(('V I ddt idt idtmod ddx exp ln log sqrt pow abs min max sin cos tan asin acos atan atan2 sinh cosh tanh asinh acosh atanh '
    + 'hypot floor ceil limexp white_noise flicker_noise noise_table transition slew laplace_nd laplace_np laplace_zd laplace_zp zi_nd zi_np zi_zd zi_zp '
    + 'absdelay last_crossing cross above timer initial_step final_step analysis ac_stim').split(' ')),
};
// Verilog (digital) words
const VL_WORDS = {
  keyword: new Set(('module endmodule input output inout wire reg logic tri parameter localparam integer real time genvar signed unsigned '
    + 'assign always always_ff always_comb always_latch initial begin end function endfunction task endtask posedge negedge or and not '
    + 'generate endgenerate supply0 supply1 automatic').split(' ')),
  control: new Set('if else for while case casez casex endcase default repeat forever wait disable fork join'.split(' ')),
  system: new Set(),
};
// per view type: language module, words, compiler, the compiled file of the default parameters
const LANGS = {
  veriloga: { name: 'Verilog-A', mod: () => VerilogA, words: VA_WORDS, compiler: 'OpenVAF', tool: 'openvaf', outLabel: 'OSDI',
    missing: 'OpenVAF (openvaf-r) not found: run install_dependencies.sh, or set it in Library Manager > Tools > Settings',
    out: (ws, doc, info) => info.osdi,
    ensure: (ws, doc, opts) => VerilogA.ensure(ws, doc.lib, doc.cell, doc.view, opts),
    note: 'Place the cell\'s symbol in a schematic: with the default view list (schematic em_model veriloga verilog symbol), a cell without a schematic is simulated from this model. Parameters are set per instance (q). The Analysis window compiles the model when it changed (OpenVAF for ngspice, ADMS for Xyce). OpenVAF builds in constants.vams and disciplines.vams; other `include files go in this folder.' },
  verilog: { name: 'Verilog', mod: () => VerilogD, words: VL_WORDS, compiler: 'Icarus Verilog', tool: 'iverilog', outLabel: 'VVP',
    missing: 'Icarus Verilog (iverilog) not found: run install_dependencies.sh, or set it in Library Manager > Tools > Settings',
    out: (ws, doc, info) => VerilogD.vvpFile(ws, doc.lib, doc.cell, doc.view, info.module.name, []),
    ensure: (ws, doc, opts) => VerilogD.ensure(ws, doc.lib, doc.cell, doc.view, [], opts),
    note: 'A digital block: ngspice runs it in Icarus Verilog (XSPICE d_cosim) with the analog circuit. Ports on analog nets get bridges with the instance\'s logic levels (ms.vlo, ms.vhi, ms.vth, rise and fall times); nets between Verilog blocks (and A2D/D2A bridge D pins) stay digital. Buses are one symbol pin per bit (d[3] … d[0]). Other modules and `include files go in this folder. Xyce cannot co-simulate Verilog.' },
};

const VA_TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?)|(`\w+)|(\$\w+)|(\(\*[\s\S]*?\*\))|((?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?[TGMKkmunpfa]?\b)|([A-Za-z_]\w*)/g;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

class VerilogAEditor {
  constructor(shell, doc) {
    this.shell = shell;
    this.ws = shell.ws;
    this.doc = doc;
    this.tech = this.ws.techOf(doc.lib);
    const l = this.ws.lib(doc.lib) || {};
    this.readOnly = !!(l.ref || l.readOnly);
    const meta = this.ws.read(doc.lib, doc.cell, doc.view) || {};
    this.module = meta.module || null;
    this.L = LANGS[doc.type] || LANGS.veriloga;
    this.lang = this.L.mod();
    this.text = this.ws.hdlSource(doc.lib, doc.cell, doc.view);
    if (this.text == null) { this.text = ''; toast(`cannot read ${this.lang.SRC} of ${doc.cell} ${doc.view}`, 'error'); }
    this.dirty = false;
    this.diags = [];
    this.caret = { line: 1, col: 1 };
    this.reparse();
  }

  // ------------------------------------------------------------ view
  mount(stage) {
    this.stage = stage;
    const t = currentTheme();
    const font = 'font-family:"Cascadia Mono",Consolas,"SF Mono",Menlo,monospace;font-size:13px;line-height:19px;tab-size:4';
    this.gutter = h('div', { style: `position:absolute;left:0;top:0;width:52px;padding:8px 0;text-align:right;color:${t.gutterFG};user-select:none;${font}` });
    this.hl = h('pre', { style: `position:absolute;left:0;top:0;margin:0;padding:8px 12px 40px 8px;white-space:pre;color:${t.editorFG || t.fg};pointer-events:none;${font}` });
    this.ta = h('textarea', {
      spellcheck: 'false', autocomplete: 'off', wrap: 'off', readOnly: this.readOnly,
      style: `position:absolute;inset:0;resize:none;border:none;outline:none;margin:0;padding:8px 12px 40px 8px;white-space:pre;overflow:auto;background:transparent;color:transparent;caret-color:${t.caret || t.fg};${font}`,
    });
    this.ta.value = this.text;
    const gWrap = h('div', { style: `position:absolute;left:0;top:0;bottom:0;width:52px;overflow:hidden;background:${t.editor};border-right:1px solid ${t.border}` }, this.gutter);
    const hWrap = h('div', { style: 'position:absolute;inset:0;overflow:hidden' }, this.hl);
    const body = h('div', { style: 'position:absolute;left:53px;top:0;right:0;bottom:0' }, hWrap, this.ta);
    this.el = h('div', { style: `position:absolute;inset:0;background:${t.editor}` }, gWrap, body);
    stage.append(this.el);
    this.ta.addEventListener('input', () => {
      this.text = this.ta.value;
      this.setDirty(true);
      this.paint();
      clearTimeout(this.parseTimer);
      this.parseTimer = setTimeout(() => { this.reparse(); this.shell.refreshInspector(); }, 400);
    });
    this.ta.addEventListener('scroll', () => this.syncScroll());
    this.ta.addEventListener('keydown', (e) => this.onTextKey(e));
    for (const ev of ['keyup', 'mouseup', 'select']) this.ta.addEventListener(ev, () => this.updateCaret());
    this.paint();
    if (this.scrollPos) { this.ta.scrollTop = this.scrollPos[0]; this.ta.scrollLeft = this.scrollPos[1]; this.syncScroll(); }
  }
  unmount() { if (this.ta) this.scrollPos = [this.ta.scrollTop, this.ta.scrollLeft]; this.el = null; }
  focus() { if (this.ta) this.ta.focus(); }
  requestDraw() {}
  refreshSymbols() { this.reparse(); }
  setDirty(v = true) { if (this.dirty !== v) { this.dirty = v; this.shell.updateTabs(); } }
  syncScroll() {
    const x = this.ta.scrollLeft, y = this.ta.scrollTop;
    this.hl.style.transform = `translate(${-x}px, ${-y}px)`;
    this.gutter.style.transform = `translateY(${-y}px)`;
  }

  // syntax colouring (the whole text; models are a few thousand lines at most) and line numbers
  paint() {
    if (!this.hl) return;
    const c = Syntax.colors(currentTheme());
    const t = currentTheme();
    const text = this.text;
    let html = '', last = 0, m;
    VA_TOKEN.lastIndex = 0;
    const span = (col, s, extra = '') => `<span style="color:${col}${extra}">${esc(s)}</span>`;
    while ((m = VA_TOKEN.exec(text))) {
      if (m.index > last) html += esc(text.slice(last, m.index));
      const s = m[0];
      if (m[1]) html += span(c.comment, s, ';font-style:italic');
      else if (m[2]) html += span(c.string, s);
      else if (m[3]) html += span(c.directive, s);
      else if (m[4] || m[5]) html += span(c.system, s);
      else if (m[6]) html += span(c.number, s);
      else if (this.L.words.keyword.has(s)) html += span(c.keyword, s);
      else if (this.L.words.control.has(s)) html += span(c.control, s);
      else if (this.L.words.system.has(s)) html += span(c.system, s);
      else html += esc(s);
      last = m.index + s.length;
    }
    html += esc(text.slice(last));
    this.hl.innerHTML = html + '\n';
    // gutter, with the lines that have problems marked
    const n = text.split('\n').length;
    const bad = new Map();
    for (const d of this.diags) if (d.line) bad.set(d.line, d.kind === 'error' || bad.get(d.line) === true);
    const rows = [];
    for (let i = 1; i <= n; i++) {
      const b = bad.get(i);
      rows.push(b == null ? `<div style="padding-right:10px">${i}</div>`
        : `<div style="padding-right:10px;background:${withAlpha(b ? t.error : t.warning, 0.25)};color:${b ? t.error : t.warning}">${i}</div>`);
    }
    this.gutter.innerHTML = rows.join('');
  }

  // ------------------------------------------------------------ text editing keys
  onTextKey(e) {
    const k = keyName(e);
    e.stopPropagation();
    if (k === 'Ctrl+S') { e.preventDefault(); this.save().then((ok) => ok && toast('Saved', 'ok')); return; }
    if (k === 'F7') { e.preventDefault(); this.compile(); return; }
    if (k === 'Ctrl+W') { e.preventDefault(); this.shell.closeTab(this.shell.tabs.find((x) => x.ed === this)); return; }
    if (k === 'Ctrl+J') { e.preventDefault(); this.shell.togglePanel(); return; }
    if (k === 'Ctrl+G') { e.preventDefault(); this.askLine(); return; }
    if (this.readOnly) return;
    const ta = this.ta;
    if (k === 'Tab' || k === 'Shift+Tab') {
      e.preventDefault();
      const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
      const ls = v.lastIndexOf('\n', a - 1) + 1;
      if (k === 'Tab' && a === b) { document.execCommand('insertText', false, '  '); return; }
      // indent or unindent the selected lines
      const le = b > a && v[b - 1] === '\n' ? b - 1 : b;
      const block = v.slice(ls, le);
      const out = k === 'Tab' ? block.replace(/^/gm, '  ') : block.replace(/^ {1,2}/gm, '');
      ta.setSelectionRange(ls, le);
      document.execCommand('insertText', false, out);
      ta.setSelectionRange(ls, ls + out.length);
      return;
    }
    if (k === 'Enter') {
      // keep the indentation of the line, one level more after "begin"
      e.preventDefault();
      const v = ta.value, a = ta.selectionStart;
      const ls = v.lastIndexOf('\n', a - 1) + 1;
      const line = v.slice(ls, a);
      let ind = line.match(/^\s*/)[0];
      if (/\bbegin\s*$/.test(line)) ind += '  ';
      document.execCommand('insertText', false, '\n' + ind);
    }
  }
  updateCaret() {
    const a = this.ta.selectionStart;
    const before = this.ta.value.slice(0, a);
    const line = before.split('\n').length;
    this.caret = { line, col: a - before.lastIndexOf('\n') };
    this.shell.renderStatus();
  }
  gotoLine(line, col = 1) {
    if (!this.ta) return;
    const lines = this.ta.value.split('\n');
    let pos = 0;
    for (let i = 0; i < Math.min(line - 1, lines.length); i++) pos += lines[i].length + 1;
    pos += Math.max(0, Math.min(col - 1, (lines[line - 1] || '').length));
    this.ta.focus();
    this.ta.setSelectionRange(pos, pos);
    this.ta.scrollTop = Math.max(0, (line - 6) * 19);
    this.syncScroll();
    this.updateCaret();
  }
  gotoDiag(d) { if (d.line) this.gotoLine(d.line, d.col || 1); }

  // ------------------------------------------------------------ model
  reparse() {
    this.parsed = this.lang.parse(this.text);
    this.mod = this.lang.pickModule(this.parsed, this.module, this.doc.cell);
  }
  symbolState() {
    if (!this.mod) return 'none';
    if (!this.ws.hasView(this.doc.lib, this.doc.cell, 'symbol')) return 'missing';
    return this.lang.samePins(this.ws.symbol(this.doc.lib, this.doc.cell), this.mod) ? 'ok' : 'differs';
  }
  osdiState() {
    const info = this.ws.hdlInfo(this.doc.lib, this.doc.cell, this.doc.view);
    const f = info && info.module ? this.L.out(this.ws, this.doc, info) : null;
    if (!f || !Host.fs.exists(f)) return { state: 'not compiled' };
    const st = Host.fs.readJSON(f + '.stamp');
    const src = Host.fs.stat(info.src);
    const out = Host.fs.stat(f);
    return { state: this.dirty || !st || (src && out && src.mtime > out.mtime) ? 'out of date' : 'compiled', file: f };
  }

  // problems the parser sees, and symbol pins that are not module ports
  check() {
    this.reparse();
    const diags = this.parsed.errors.map((e) => ({ kind: 'error', msg: e.msg, line: e.line }));
    const s = this.symbolState();
    if (s === 'missing') diags.push({ kind: 'warning', msg: `${this.doc.cell} has no symbol: Create > Symbol from ${this.L.name}` });
    else if (s === 'differs') diags.push({ kind: 'warning', msg: `the symbol pins differ from the ports of module ${this.mod.name}: Create > Symbol from ${this.L.name}` });
    return diags;
  }
  showDiags(diags) {
    this.diags = diags;
    this.paint();
    this.shell.showProblems(this, diags.map((d) => ({ ...d, msg: d.line ? `line ${d.line}: ${d.msg}` : d.msg })));
  }

  async save() {
    if (this.readOnly) return true;
    if (this.ta) this.text = this.ta.value;
    const e = this.ws.writeHdlSource(this.doc.lib, this.doc.cell, this.doc.view, this.text, { module: this.module });
    if (e) { toast(e, 'error'); return false; }
    this.setDirty(false);
    const diags = this.check();
    this.showDiags(diags);
    this.shell.refreshInspector();
    return true;
  }

  async compile() {
    if (this.compiling) return;
    if (this.dirty && !(await this.save())) return;
    if (!Host.tools().tools[this.L.tool]) {
      toast(`${this.L.compiler} not found`, 'error');
      this.shell.showProblems(this, [{ kind: 'error', msg: this.L.missing }]);
      return;
    }
    this.compiling = true;
    this.shell.updateToolbar();
    this.shell.showPanel('output');
    this.shell.log(`compiling ${this.doc.lib} ${this.doc.cell} ${this.doc.view} with ${this.L.compiler}…`);
    const r = await this.L.ensure(this.ws, this.doc, { log: (t, kind) => this.shell.log(t, kind), force: true });
    this.compiling = false;
    this.shell.updateToolbar();
    const diags = [...(r.diags || [])];
    if (!r.ok && !diags.some((d) => d.kind === 'error')) diags.push({ kind: 'error', msg: r.error || 'compilation failed' });
    if (r.ok) {
      this.shell.log(`compiled module ${r.module} → ${tilde(r.osdi || r.vvp)}`, 'ok');
      toast(`Compiled ${r.module}`, 'ok');
      logMsg(`${this.L.name} ${this.doc.lib} ${this.doc.cell} ${this.doc.view} compiled (module ${r.module})`, 'ok');
    } else { this.shell.log(r.error || 'compilation failed', 'error'); toast('Compilation failed', 'error'); }
    this.showDiags([...diags, ...this.check()]);
    if (!diags.length && r.ok) this.shell.showPanel('output');
    this.shell.refreshInspector();
  }

  async createSymbol() {
    if (this.dirty && !(await this.save())) return;
    this.reparse();
    if (!this.mod) { toast('No module in the source', 'warn'); return; }
    const s = this.symbolState();
    if (s === 'ok' && !confirmBox(`Replace the symbol of ${this.doc.cell}?`, 'Its pins already match the module ports. A new box symbol is generated.', ['Replace', 'Cancel'])) return;
    if (s === 'differs' && !confirmBox(`Replace the symbol of ${this.doc.cell}?`, `A new box symbol is generated from the ports of module ${this.mod.name}.`, ['Replace', 'Cancel'])) return;
    const e = this.ws.hdlSymbol(this.doc.lib, this.doc.cell, this.doc.view);
    if (e) { toast(e, 'error'); return; }
    logMsg(`symbol of ${this.doc.lib} ${this.doc.cell} generated from module ${this.mod.name} (${this.mod.ports.length} pins)`, 'ok');
    toast('Symbol created', 'ok');
    this.shell.symbolsChanged();
    this.showDiags(this.check());
    this.shell.refreshInspector();
  }

  setModule(name) {
    this.module = name || null;
    this.reparse();
    this.setDirty(true);
    this.shell.refreshInspector();
  }

  // ------------------------------------------------------------ shell interface
  toolbar() {
    return [
      h('button', { class: 'tool', title: 'Save (Ctrl+S)', disabled: this.readOnly, onclick: () => this.save().then((ok) => ok && toast('Saved', 'ok')) }, icon('save')),
      h('div', { class: 'tsep' }),
      h('button', { class: 'vs-button small', disabled: !!this.compiling || this.readOnly, title: `Compile with ${this.L.compiler} (F7)`, onclick: () => this.compile() }, icon(this.compiling ? 'loading' : 'run'), this.compiling ? 'Compiling…' : 'Compile'),
      h('button', { class: 'vs-button small secondary', disabled: this.readOnly, title: 'Box symbol from the module ports', onclick: () => this.createSymbol() }, icon('symbol-class'), 'Symbol from Module'),
      h('div', { class: 'tsep' }),
      h('button', { class: 'tool', title: 'Analysis (ANA) of a testbench', onclick: () => this.shell.openANA(this.doc) }, icon('pulse')),
    ];
  }
  sidePanel() { return null; }
  inspector() {
    const body = h('div', { class: 'insp-body' });
    const mods = this.parsed.modules;
    const grid = h('div', { class: 'prop-grid' });
    if (mods.length > 1) {
      const s = h('select', { class: 'vs-select', disabled: this.readOnly }, mods.map((m) => h('option', { value: m.name, selected: this.mod && m.name === this.mod.name }, m.name)));
      s.addEventListener('change', () => this.setModule(s.value));
      grid.append(h('div', { class: 'k' }, 'Module'), s);
    } else grid.append(h('div', { class: 'k' }, 'Module'), h('div', { class: 'mono small' }, this.mod ? this.mod.name : '—'));
    const os = this.osdiState();
    const sym = this.symbolState();
    const col = (v) => `color:var(--${v})`;
    grid.append(h('div', { class: 'k' }, this.L.outLabel), h('div', { class: 'small', style: col(os.state === 'compiled' ? 'success' : 'dimFG'), title: os.file || '' }, os.state),
      h('div', { class: 'k' }, 'Symbol'), h('div', { class: 'small', style: col(sym === 'ok' ? 'success' : sym === 'none' ? 'dimFG' : 'warning') }, { ok: 'matches the ports', missing: 'none', differs: 'pins differ from the ports', none: '—' }[sym]));
    body.append(h('div', { class: 'insp-section' }, this.L.name.toUpperCase()), grid);
    if (this.mod) {
      const pg = h('div', { class: 'prop-grid' });
      for (const p of this.mod.ports) pg.append(h('div', { class: 'k mono' }, p.msb != null ? `${p.name}[${p.msb}:${p.lsb}]` : p.name), h('div', { class: 'small' }, { in: 'input', out: 'output', inout: 'inout' }[p.dir]));
      body.append(h('div', { class: 'insp-section' }, `PORTS (${this.mod.ports.length})`), this.mod.ports.length ? pg : h('div', { class: 'insp-note' }, 'No ports.'));
      const par = h('div', { class: 'prop-grid' });
      for (const p of this.mod.params.filter((x) => !x.local)) {
        par.append(h('div', { class: 'k mono link', title: `line ${p.line}`, onclick: () => this.gotoLine(p.line) }, p.n),
          h('div', { class: 'mono small', title: [p.type, p.range, p.inst ? 'instance parameter' : ''].filter(Boolean).join(' ') }, p.def));
      }
      body.append(h('div', { class: 'insp-section' }, `PARAMETERS (${this.mod.params.length})`), this.mod.params.length ? par : h('div', { class: 'insp-note' }, 'No parameters (or they are declared through macros with arguments, which this view does not expand).'));
    }
    if (this.parsed.errors.length) body.append(h('div', { class: 'insp-section' }, 'PROBLEMS'), ...this.parsed.errors.map((e) => h('div', { class: 'insp-note error link', onclick: () => this.gotoLine(e.line) }, `line ${e.line}: ${e.msg}`)));
    body.append(h('div', { class: 'insp-note' }, this.L.note),
      h('div', { class: 'lm-actions' }, h('button', { class: 'vs-button small secondary', onclick: () => Host.showInFolder(this.lang.srcFile(this.ws, this.doc.lib, this.doc.cell, this.doc.view)) }, icon('folder-opened'), 'Show in Folder')));
    return body;
  }
  menus() {
    return {
      Edit: [{ label: 'Go to Line…', accelerator: 'Ctrl+G', action: () => this.askLine() }],
      Create: [{ label: `Symbol from ${this.L.name}`, enabled: !this.readOnly, action: () => this.createSymbol() }],
      Check: [{ label: `Compile (${this.L.compiler})`, accelerator: 'F7', enabled: !this.readOnly, action: () => this.compile() },
        { label: 'Check Ports and Parameters', action: () => this.showDiags(this.check()) }],
    };
  }
  fileMenu() {
    const f = this.lang.srcFile(this.ws, this.doc.lib, this.doc.cell, this.doc.view);
    return [{ label: 'Open Source in External Editor', action: () => Host.openPath(f) }, { label: 'Show Source in Folder', action: () => Host.showInFolder(f) }, { type: 'separator' }];
  }
  async askLine() {
    const v = await promptText('Go to Line', String(this.caret.line), { label: 'Line' });
    if (v && +v > 0) this.gotoLine(+v);
  }
  onKey(e) {
    const k = keyName(e);
    if (k === 'Ctrl+S') { e.preventDefault(); this.save().then((ok) => ok && toast('Saved', 'ok')); return true; }
    if (k === 'F7') { e.preventDefault(); this.compile(); return true; }
    if (k === 'Ctrl+G') { e.preventDefault(); this.askLine(); return true; }
    return false;
  }
  status() { return { mode: this.L.name, extra: `Ln ${this.caret.line}, Col ${this.caret.col}` }; }
}

if (typeof module !== 'undefined') module.exports = { VerilogAEditor };
