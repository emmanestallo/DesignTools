// node tests/expr_ac_test.js <ac.raw> <R> <C> — compare bw/phase/gain measures of an RC low-pass with theory
const fs = require('fs');
const { Raw } = require('../src/shared/raw.js');
const { Expr } = require('../src/shared/expr.js');
const [file, R, C] = [process.argv[2], parseFloat(process.argv[3]), parseFloat(process.argv[4])];
const p = Raw.parse(new Uint8Array(fs.readFileSync(file)))[0];
const ctx = Expr.plotContext(p);
const f3 = 1 / (2 * Math.PI * R * C);
const bw = Expr.run('bw(v(out), 3)', ctx);
const ph = Expr.run('value(ph(v(out)), bw(v(out), 3))', ctx);
const g1 = Expr.run('value(db20(v(out)), 1g)', ctx);
console.log(`f3dB ${bw.toExponential(6)} theory ${f3.toExponential(6)} error ${((bw / f3 - 1) * 100).toFixed(4)} %`);
console.log(`phase at f3dB ${ph.toFixed(4)} deg (theory -45)`);
console.log(`gain at 1 GHz ${g1.toFixed(4)} dB theory ${(-10 * Math.log10(1 + (1e9 / f3) ** 2)).toFixed(4)} dB`);
