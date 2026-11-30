// node tests/simfix_test.js — unit checks of the simulation and co-simulation fixes, without the app:
//   params   Verilog parameter lists with the keyword per element, a type and a range (VerilogD.parse)
//   ranges   constant expressions of port ranges: ** << >> $clog2() with Verilog's precedence (VerilogD.constEval)
//   files    the files Icarus compiles of a view folder: not the ones another file `includes (VerilogD.compileFiles)
//   values   source values: a single SPICE number stays plain, anything else is braced (Tech.value)
//   shim     the VACASK shim of the IHP varactor (Vacask.varactorShim, on the installed PDK when present)
//   noise    tran_noiselte in the VACASK control block
// Exit code 1 on any failure.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PDK_ROOT = process.env.PDK_ROOT || path.join(os.homedir(), 'eda', 'pdks');
const VACASK = path.join(os.homedir(), 'eda', 'tools', 'vacask', 'bin', 'vacask');
// the host functions the modules use (the app's preload gives them in the pages)
global.Host = {
  path: { join: (...a) => path.join(...a), dirname: path.dirname, basename: (p, e) => path.basename(p, e) },
  fs: {
    exists: (p) => fs.existsSync(p),
    readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } },
    list: (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, isDir: e.isDirectory() })); } catch { return []; } },
  },
  tools: () => ({ pdkRoot: PDK_ROOT, tools: { vacask: fs.existsSync(VACASK) ? VACASK : null } }),
  launch: {},
};
global.window = { host: { ...global.Host, platform: process.platform } };
const { parseSI } = require('../src/shared/ui.js');
global.parseSI = parseSI;
global.Geom = require('../src/shared/geom.js').Geom;
const { VerilogA } = require('../src/shared/veriloga.js');
global.VerilogA = VerilogA;
const { VerilogD } = require('../src/shared/verilogd.js');
const { Tech } = require('../src/shared/tech.js');
const { Vacask } = require('../src/shared/vacask.js');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ---------------------------------------------------------------- parameter lists
const portsOf = (src) => { const r = VerilogD.parse(src); return { errors: r.errors.map((e) => e.msg), mods: r.modules.map((m) => ({ name: m.name, params: m.params.map((p) => [p.n, p.def, p.local]), ports: m.ports.map((p) => `${p.name}[${p.msb}:${p.lsb}]`) })) }; };
{
  // the reproduction of TOOL_ISSUES.md (docs/tool_issues/param_ports.v): pins x[4:0] and y[3:0]
  const repro = `module param_ports #(
    parameter A = 2,
    parameter B = 3
) (
    input  wire [A+B-1:0]    x,
    output wire [(1<<A)-1:0] y
);
    assign y = x[(1<<A)-1:0];
endmodule`;
  const r = portsOf(repro);
  eq(r.errors, [], 'parameter lists: no errors');
  eq(r.mods[0].ports, ['x[4:0]', 'y[3:0]'], 'parameter lists: ports x[4:0] y[3:0]');
  const syms = VerilogD.parse(repro).modules[0].ports.flatMap(VerilogD.bits).map((b) => b.pin);
  eq(syms, ['x[4]', 'x[3]', 'x[2]', 'x[1]', 'x[0]', 'y[3]', 'y[2]', 'y[1]', 'y[0]'], 'parameter lists: symbol pins');

  const mk = (plist, rng) => `module m #(${plist}) (input wire ${rng} a); endmodule`;
  eq(portsOf(mk('parameter A = 4', '[A-1:0]')).mods[0].ports, ['a[3:0]'], 'one parameter keyword');
  eq(portsOf(mk('parameter A = 4, parameter B = 2', '[A*B-1:0]')).mods[0].ports, ['a[7:0]'], 'two parameter keywords');
  eq(portsOf(mk('parameter A = 1, parameter B = 2, parameter C = 3', '[A+B+C-1:0]')).mods[0].ports, ['a[5:0]'], 'three parameter keywords');
  eq(portsOf(mk('parameter A = 1, B = 2, parameter C = 3', '[A+B+C:0]')).mods[0].ports, ['a[6:0]'], 'keyword on some elements only');
  eq(portsOf(mk('parameter integer W = 6, parameter integer D = 2', '[W-D-1:0]')).mods[0].ports, ['a[3:0]'], 'integer type');
  eq(portsOf(mk('parameter [3:0] W = 4\'d5, parameter signed [7:0] S = 8\'sd3', '[W+S-1:0]')).mods[0].ports, ['a[7:0]'], 'ranges and signed, sized literals');
  eq(portsOf(mk('parameter integerWidth = 3', '[integerWidth-1:0]')).mods[0].ports, ['a[2:0]'], 'a name that starts with a type word');
  eq(portsOf(mk('parameter N = 8, localparam L = N / 2, M = L + 1', '[M:0]')).mods[0].params, [['N', '8', false], ['L', 'N / 2', true], ['M', 'L + 1', true]], 'localparam holds for the following elements');
  // body statements keep working
  eq(portsOf('module m (a); parameter A = 3, B = 2; localparam C = A*B; input [C-1:0] a; endmodule').mods[0].ports, ['a[5:0]'], 'body parameter statements');
}

// ---------------------------------------------------------------- constant expressions
{
  const P = [{ n: 'A', def: '2' }, { n: 'B', def: '3' }, { n: 'N', def: '12' }, { n: 'INT_BITS', def: '6' }];
  const cases = [
    ['1<<A', 4], ['(1<<A)-1', 3], ['1<<A-1', 2], ['1<<A+1', 8], ['16>>A', 4], ['17>>1', 8], ['1<<<3', 8], ['-8>>>1', -4],
    ['2**A', 4], ['2**A-1', 3], ['2**3**2', 64], ['-2**2', 4], ['3*2**2', 12], ['2**A*3', 12], ['1<<2**2', 16],
    ['$clog2(N)', 4], ['$clog2(16)', 4], ['$clog2(17)', 5], ['$clog2(1)', 0], ['$clog2(0)', 0], ['$clog2(N)-1', 3], ['$clog2(2**A+1)', 3],
    ['(1<<(INT_BITS/2))-1', 7], ["4'hA + 8'b1", 11], ['A+B*2', 8], ['(A+B)*2', 10], ['7/2', 3], ['7%3', 1],
  ];
  for (const [e, want] of cases) eq(VerilogD.constEval(e, P), want, `constEval ${e}`);
  ok(Number.isNaN(VerilogD.constEval('X+1', P)), 'unknown name is not constant');
  ok(Number.isNaN(VerilogD.constEval('(1<<A', P)), 'unbalanced parenthesis');
  eq(portsOf('module m #(parameter INT_BITS = 6) (output [(1<<(INT_BITS/2))-1:0] sel, input [$clog2(INT_BITS*8)-1:0] k); endmodule').mods[0].ports, ['sel[7:0]', 'k[5:0]'], 'dco_fine_dsm-style select bus and $clog2 port');
}

// ---------------------------------------------------------------- files compiled of a view folder
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'icd-vfiles-'));
  fs.writeFileSync(path.join(d, 'verilog.v'), '`include "helper.v"\n`include "defs.vh"\nmodule top(input a, output y); helper h(a, y); endmodule\n');
  fs.writeFileSync(path.join(d, 'helper.v'), 'module helper(input a, output y); assign y = a; endmodule\n');
  fs.writeFileSync(path.join(d, 'defs.vh'), '`define W 4\n');
  fs.writeFileSync(path.join(d, 'other.v'), '// `include "verilog.v" in a comment does not count\nmodule other(input a); endmodule\n');
  fs.writeFileSync(path.join(d, 'verilog.json'), '{}');
  eq(VerilogD.compileFiles(d, [path.join(d, 'verilog.v')]).map((f) => path.basename(f)), ['other.v', 'verilog.v'], 'included helper.v is not compiled; other modules are');
  fs.rmSync(d, { recursive: true, force: true });
}

// ---------------------------------------------------------------- source values
{
  const plain = ['1k', '2.5e-12', '10meg', '0', '-1.5', '+3', '.5', '1.8', '100p', '5ns', '1e3', '2MEG'];
  const braced = [['1-ideal', '{1-ideal}'], ['0.5/fck', '{0.5/fck}'], ['2*vdd', '{2*vdd}'], ['vdd/2', '{vdd/2}'], ['0.5/fck-25e-12', '{0.5/fck-25e-12}'], ['-vdd', '{-vdd}'], ['vdd', '{vdd}'], ['1 2', '{1 2}']];
  for (const v of plain) eq(Tech.value(v), v, `value ${v} plain`);
  for (const [v, want] of braced) eq(Tech.value(v), want, `value ${v} braced`);
  eq(Tech.value('{1-ideal}'), '{1-ideal}', 'braced by hand: kept as it is');
  // through an element line
  const line = Tech.device('analogLib', 'vpulse').spice({ elem: (p) => p + '1', n: { PLUS: 'a', MINUS: '0' }, p: { v1: '0', v2: '1-ideal', td: '0.5/fck', tr: '10p', tf: '10p', pw: 'vdd/2', per: '2*vdd' } });
  eq(line, 'V1 a 0 pulse(0 {1-ideal} {0.5/fck} 10p 10p {vdd/2} {2*vdd})', 'vpulse line');
}

// ---------------------------------------------------------------- tran_noiselte
{
  const cl = (tran) => Vacask.controlLines({ temp: '27', analyses: { tran: { enabled: true, stop: '1n', ...tran } } }, {});
  ok(cl({ noisefmax: '10g', noiselte: '100' }).some((l) => /^options temp=27 tran_noiselte=100$/.test(l)), 'tran_noiselte with transient noise', JSON.stringify(cl({ noisefmax: '10g', noiselte: '100' })));
  ok(!cl({ noisefmax: '10g' }).some((l) => /noiselte/.test(l)), 'no tran_noiselte when empty');
  ok(!cl({ noiselte: '100' }).some((l) => /noiselte/.test(l)), 'no tran_noiselte without transient noise');
}

// ---------------------------------------------------------------- the VACASK varactor shim
{
  const dir = Vacask.pdkDir('ihp-sg13g2');
  if (!dir) console.log('SKIP varactor shim: no IHP VACASK models under', PDK_ROOT);
  else {
    const models = [{ file: path.join(PDK_ROOT, 'ihp-sg13g2/libs.tech/ngspice/models/cornerMOShv.lib'), section: 'mos_tt' }];
    const a = Vacask.varactorShim(models, dir, false);
    const body = a.subckt.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    ok(/subckt sg13_hv_svaricap_icd\(/.test(body) && !/\bv\s*\(/.test(body) && a.embed === null, 'shim: renamed copy without node voltages');
    ok(/r=\(\(\(\(rwell0\+\(rwellvw\*\(0\)\)\)/.test(a.subckt), 'shim: v(2,4) replaced by 0 in rww');
    const mm = Vacask.varactorShim([{ ...models[0], section: 'mos_tt_mismatch' }], dir, false);
    ok(/agauss\(w,sg13g2_hv_svaricap_dw_mm/.test(mm.subckt), 'shim: the mismatch section takes the mismatch model file');
    if (Vacask.tools().root && fs.existsSync(path.join(Vacask.tools().root, 'src/vacask/devices/spice/diode.va'))) {
      const b = Vacask.varactorShim(models, dir, true);
      ok(/model dsubw icd_sp_diode/.test(b.subckt) && /^module icd_sp_diode\(/m.test(b.embed) && /flicker_noise\(\(\$param_given\(rsw\) \? 1\.0 : 0\.0\)\*/.test(b.embed), 'shim: transient noise diode');
      ok((b.embed.match(/"flickersw"/g) || []).length === 1 && !/if \(\$param_given\(rsw\)\) begin\s*\n\s*I\(sw_int, a\) <\+ white_noise[^\n]*\n[^\n]*\n\s*I\(sw_int, c\) <\+ flicker_noise/.test(b.embed), 'shim: sidewall flicker source moved out of the condition');
    } else console.log('SKIP diode shim: no VACASK source tree');
    // a PDK whose coefficient is not 0: the shim refuses (copy of the PDK folder with rwellvw = 1e3)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'icd-vk-'));
    fs.mkdirSync(path.join(tmp, 'models'));
    for (const f of ['cornerMOShv.lib', 'sg13g2_svaricaphv_mod.lib']) fs.copyFileSync(path.join(dir, 'models', f), path.join(tmp, 'models', f));
    const fv = path.join(tmp, 'models', 'sg13g2_svaricaphv_mod.lib');
    fs.writeFileSync(fv, fs.readFileSync(fv, 'utf8').replace('parameters rwellvw=0', 'parameters rwellvw=1e3'));
    let err = null;
    try { Vacask.varactorShim(models, tmp, false); } catch (e) { err = e.message; }
    ok(err && /rwellvw = 1e3/.test(err) && /cannot evaluate in a parameter expression/.test(err) && /ngspice or Xyce/.test(err), 'shim: refuses a nonzero coefficient', err);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- the SPICE diode in VACASK transient noise
if (Vacask.tools().root && fs.existsSync(path.join(Vacask.tools().root, 'src/vacask/devices/spice/diode.va'))) {
  const nl = { vacaskPdks: [], models: ['model dm_d1 sp_diode is=1e-14 n=1'], subckts: [], topText: 'D1 (a 0) dm_d1 area=1', globals: new Set(), vacaskLoads: ['spice/diode.osdi'] };
  const tranNoise = { tran: { enabled: true, stop: '1n', noisefmax: '1g' } };
  const dn = Vacask.deck({ lib: 'l', cell: 'c', view: 'schematic' }, { analyses: tranNoise }, nl);
  const d0 = Vacask.deck({ lib: 'l', cell: 'c', view: 'schematic' }, { analyses: { tran: { enabled: true, stop: '1n' } } }, nl);
  ok(/model dm_d1 icd_sp_diode/.test(dn) && /^load "icd_sp_diode\.va"/m.test(dn) && /embed "icd_sp_diode\.va" <<<FILE\n[\s\S]*module icd_sp_diode\(/.test(dn), 'transient noise: analogLib diode as icd_sp_diode');
  ok(!/icd_sp_diode/.test(d0) && /model dm_d1 sp_diode/.test(d0), 'no transient noise: deck unchanged');
  const dir = Vacask.pdkDir('ihp-sg13g2');
  if (dir) {
    const c = Vacask.pdkDiodeCopies(['sg13g2_vacask_common.lib', 'cornerMOSlv.lib', 'cornerMOShv.lib', 'cornerDIO.lib'], dir);
    eq(c.map((x) => x.name), ['cornerDIO.lib', 'diodes.lib', 'sg13g2_dschottky_nbl1_mod.lib', 'sg13g2_esd.lib'], 'PDK files embedded for transient noise');
    ok(c.every((x) => !/\bmodel\s+\S+\s+sp_diode\b/.test(x.text)), 'PDK copies: no sp_diode model left');
  }
} else console.log('SKIP diode: no VACASK source tree');

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
