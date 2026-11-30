'use strict';
// HDLPhy schematic worker: yosys JSON -> SVG with netlistsvg. Runs as a plain Node process
// (Electron with ELECTRON_RUN_AS_NODE=1) so a large layout cannot freeze the window and can be stopped.
//
// stdin:  { json, view: 'rtl' | 'gate', module, skin, maxCells, force }
// stdout: { ok, svg, module, modules: [{ name, cells, top }], cells, cellInfo, error, tooBig }
const fs = require('fs');

const netlistsvg = require('netlistsvg');

// Standard-cell libraries: the cell-name prefix and, per cell base name (without the drive strength), the skin
// symbol and the pin renames (library pin -> symbol port). A pin without a rename keeps its name.
const SKY130_PREFIX = /^sky130_fd_sc_\w+?__/;
const IHP_PREFIX = /^sg13g2_/;

// SKY130 cell (base name without the drive strength) -> skin symbol and pin renames.
const GATES_SKY130 = {
  inv: ['$_NOT_', {}], clkinv: ['$_NOT_', {}], clkinvlp: ['$_NOT_', {}],
  buf: ['$hd_buf', { X: 'Y' }], clkbuf: ['$hd_buf', { X: 'Y' }], dlygate4sd1: ['$hd_buf', { X: 'Y' }],
  dlygate4sd2: ['$hd_buf', { X: 'Y' }], dlygate4sd3: ['$hd_buf', { X: 'Y' }], dlymetal6s2s: ['$hd_buf', { X: 'Y' }],
  dlymetal6s4s: ['$hd_buf', { X: 'Y' }], dlymetal6s6s: ['$hd_buf', { X: 'Y' }], clkdlybuf4s15: ['$hd_buf', { X: 'Y' }],
  clkdlybuf4s18: ['$hd_buf', { X: 'Y' }], clkdlybuf4s25: ['$hd_buf', { X: 'Y' }], clkdlybuf4s50: ['$hd_buf', { X: 'Y' }],
  and2: ['$_AND_', { X: 'Y' }], and3: ['$hd_and3', { X: 'Y' }], and4: ['$hd_and4', { X: 'Y' }],
  nand2: ['$_NAND_', {}], nand3: ['$hd_nand3', {}], nand4: ['$hd_nand4', {}],
  or2: ['$_OR_', { X: 'Y' }], or3: ['$hd_or3', { X: 'Y' }], or4: ['$hd_or4', { X: 'Y' }],
  nor2: ['$_NOR_', {}], nor3: ['$hd_nor3', {}], nor4: ['$hd_nor4', {}],
  xor2: ['$_XOR_', { X: 'Y' }], xnor2: ['$_XNOR_', {}],
  mux2: ['$_MUX_', { A0: 'A', A1: 'B', X: 'Y' }],
  dfxtp: ['$hd_dff', {}], dfrtp: ['$hd_dffr', {}], dfstp: ['$hd_dffs', {}],
};

// IHP SG13G2 sg13g2_stdcell. Pin names from the library (liberty / Verilog model); the $sym_* symbols use them as
// port names. Checked against the library pin list, directions and functions (inverted inputs and outputs).
const Y = { X: 'Y' };
const GATES_IHP = {
  inv: ['$_NOT_', {}],
  buf: ['$hd_buf', Y], dlygate4sd1: ['$hd_buf', Y], dlygate4sd2: ['$hd_buf', Y], dlygate4sd3: ['$hd_buf', Y],
  and2: ['$_AND_', Y], and3: ['$hd_and3', Y], and4: ['$hd_and4', Y],
  or2: ['$_OR_', Y], or3: ['$hd_or3', Y], or4: ['$hd_or4', Y],
  nand2: ['$_NAND_', {}], nand3: ['$hd_nand3', {}], nand4: ['$hd_nand4', {}],
  nor2: ['$_NOR_', {}], nor3: ['$hd_nor3', {}], nor4: ['$hd_nor4', {}],
  nand2b: ['$sym_nand2b', {}], nand3b: ['$sym_nand3b', {}], nor2b: ['$sym_nor2b', {}],
  xor2: ['$_XOR_', Y], xnor2: ['$_XNOR_', {}],
  mux2: ['$_MUX_', { A0: 'A', A1: 'B', X: 'Y' }], mux4: ['$sym_mux4', {}],
  a21o: ['$sym_a21o', {}], a21oi: ['$sym_a21oi', {}], a22oi: ['$sym_a22oi', {}], a221oi: ['$sym_a221oi', {}],
  o21ai: ['$sym_o21ai', {}],
  ebufn: ['$sym_ebufn', {}], einvn: ['$sym_einvn', {}],
  tiehi: ['$sym_tiehi', {}], tielo: ['$sym_tielo', {}],
  dfrbpq: ['$hd_dffr', {}], dfrbp: ['$sym_dffrn', {}],
  sdfrbpq: ['$sym_sdffr', {}], sdfrbp: ['$sym_sdffrn', {}], sdfbbp: ['$sym_sdffbb', {}],
  dlhq: ['$sym_dlatch', {}], dlhrq: ['$sym_dlatchr', {}], dlhr: ['$sym_dlatchrn', {}],
  dllrq: ['$sym_dlatchnr', {}], dllr: ['$sym_dlatchnrn', {}],
  lgcp: ['$sym_icg', {}], slgcp: ['$sym_icgs', {}],
};

const LIBRARIES = [{ prefix: SKY130_PREFIX, gates: GATES_SKY130 }, { prefix: IHP_PREFIX, gates: GATES_IHP }];
function library(type) { return LIBRARIES.find((l) => l.prefix.test(type)) || null; }
function shortName(type) { const l = library(type); return l ? type.replace(l.prefix, '') : type; }

// Ports of each skin symbol (by alias), so a cell is only drawn with a symbol that has all its connected pins
// (netlistsvg cannot attach a wire to a port the symbol lacks); others stay generic boxes.
function skinPorts(skin) {
  const out = new Map();
  const re = /<g\s+s:type="[^"]*"[^>]*>([\s\S]*?)<\/g>\s*(?=<g\s+s:type=|<!--|<\/svg>)/g;
  let m;
  while ((m = re.exec(skin))) {
    const body = m[1];
    const pids = new Set([...body.matchAll(/s:pid="([^"]+)"/g)].map((x) => x[1]));
    for (const a of body.matchAll(/<s:alias\s+val="([^"]+)"/g)) out.set(a[1], pids);
  }
  return out;
}

// $paramod\counter\WIDTH=s32'00000000000000000000000000001000 -> counter (WIDTH=8)
function prettyModule(name) {
  const m = /^\$paramod\\([^\\]+)\\(.*)$/.exec(name);
  if (!m) return name.replace(/^\\/, '');
  const params = m[2].split('\\').map((p) => {
    const q = /^(\w+)=(?:s?(\d+))'([01xz]+)$/.exec(p);
    if (!q) return p;
    const bits = q[3];
    return `${q[1]}=${/^[01]+$/.test(bits) ? parseInt(bits, 2) : bits}`;
  });
  return `${m[1]} (${params.join(', ')})`;
}
function baseName(short) { const m = /^(.*?)_(\d+)$/.exec(short); return m ? m[1] : short; }

// A standard cell -> its gate symbol (renamed pins), or a generic box named after the cell. ports: skinPorts().
function mapGateCell(cell, ports) {
  const lib = library(cell.type);
  if (!lib) return cell;                              // not a standard cell (a submodule or a yosys cell)
  const short = cell.type.replace(lib.prefix, '');
  const g = lib.gates[baseName(short)];
  const attrs = Object.assign({}, cell.attributes, { celltype: short });
  const generic = Object.assign({}, cell, { type: short, attributes: attrs });
  if (!g) return generic;
  const [type, ren] = g;
  const rename = (obj) => {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) out[ren[k] || k] = v;
    return out;
  };
  const connections = rename(cell.connections);
  const have = ports && ports.get(type);
  if (ports && (!have || Object.keys(connections).some((p) => !have.has(p)))) return generic;
  return Object.assign({}, cell, { type, attributes: attrs, connections, port_directions: rename(cell.port_directions) });
}

function countCells(mod) { return Object.keys(mod.cells || {}).length; }

function main(req) {
  const netlist = JSON.parse(fs.readFileSync(req.json, 'utf8'));
  const mods = netlist.modules || {};
  const names = Object.keys(mods).filter((n) => !(mods[n].attributes && mods[n].attributes.blackbox));
  const isTop = (n) => mods[n].attributes && Number(mods[n].attributes.top) === 1;
  const list = names.map((n) => ({ name: n, label: prettyModule(n), cells: countCells(mods[n]), top: !!isTop(n) }));
  let name = req.module && mods[req.module] ? req.module : (names.find(isTop) || names[0]);
  if (!name) return { ok: false, error: 'The netlist has no modules.', modules: list };
  const mod = mods[name];
  const cells = countCells(mod);
  const maxCells = req.maxCells || 2500;
  if (cells > maxCells && !req.force) {
    return { ok: false, tooBig: true, cells, module: name, modules: list,
      error: `${name} has ${cells} cells; drawing more than ${maxCells} can take minutes.` };
  }
  // A netlist holding only the chosen module (plus nothing else: submodules stay boxes).
  const one = Object.assign({}, mod, { attributes: Object.assign({}, mod.attributes, { top: '00000000000000000000000000000001' }) });
  const cellInfo = {};
  const out = {};
  const skin = fs.readFileSync(req.skin, 'utf8');
  const ports = skinPorts(skin);
  for (const [k, c] of Object.entries(mod.cells || {})) {
    // submodule instances are drawn as boxes labelled with the (readable) module name
    const m = req.view === 'gate' ? mapGateCell(c, ports) : (mods[c.type] ? Object.assign({}, c, { type: prettyModule(c.type) }) : c);
    out[k] = m;
    cellInfo[k] = { type: c.type, short: shortName(c.type), submodule: !!(mods[c.type] && !(mods[c.type].attributes || {}).blackbox),
      ports: Object.fromEntries(Object.entries(c.connections || {}).map(([p, bits]) => [p, { dir: (c.port_directions || {})[p] || '', bits }])) };
  }
  one.cells = out;
  return new Promise((resolve) => {
    netlistsvg.render(skin, { modules: { [name]: one } }, (err, svg) => {
      if (err) { resolve({ ok: false, error: String(err && err.message || err), modules: list, module: name }); return; }
      svg = svg.replace(/^<svg /, '<svg class="hdlphy-schem" ');
      resolve({ ok: true, svg, module: name, modules: list, cells, cellInfo });
    });
  });
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', async () => {
  let res;
  try {
    res = await main(JSON.parse(input));
  } catch (e) {
    res = { ok: false, error: String(e && e.stack || e) };
  }
  process.stdout.write(JSON.stringify(res));
});

if (require.main !== module) module.exports = { mapGateCell, shortName, prettyModule, skinPorts, GATES_SKY130, GATES_IHP };
