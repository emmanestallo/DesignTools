// node tests/gds_roundtrip.js <out-dir> <file.gds>... — read, write and re-read GDS files with src/shared/gds.js
const fs = require('fs');
const path = require('path');
const { GDS } = require('../src/shared/gds.js');
const outDir = process.argv[2];
for (const f of process.argv.slice(3)) {
  const t0 = Date.now();
  const lib = GDS.read(new Uint8Array(fs.readFileSync(f)));
  const count = (l) => {
    const n = { b: 0, p: 0, s: 0, a: 0, t: 0 };
    for (const c of l.cells.values()) { n.b += c.boundaries.length; n.p += c.paths.length; n.s += c.srefs.length; n.a += c.arefs.length; n.t += c.texts.length; }
    return n;
  };
  const n1 = count(lib);
  console.log(path.basename(f), 'cells', lib.cells.size, JSON.stringify(n1), 'uu', lib.uu, 'dbm', lib.dbm, 'top', GDS.topCells(lib).slice(0, 3).join(','), (Date.now() - t0) + ' ms');
  const out = GDS.write(lib);
  const dst = path.join(outDir, 'rt_' + path.basename(f));
  fs.writeFileSync(dst, out);
  const n2 = count(GDS.read(out));
  console.log('  round trip', JSON.stringify(n2) === JSON.stringify(n1) ? 'same counts' : 'DIFFERENT ' + JSON.stringify(n2), out.length, 'bytes ->', dst);
}
