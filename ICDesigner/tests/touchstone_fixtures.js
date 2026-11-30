// node tests/touchstone_fixtures.js <out-dir> — Touchstone fixtures for tests/t_touchstone.js, written from closed-form S (no ICDesigner code):
//   pi.s2p  π network: series R = 2 Ω + jωL (L = 1 nH), shunt C1 = 100 fF (port 1), C2 = 150 fF (port 2); 0..30 GHz, 301 pts, RI, GHz, z0 50
//   rl.s1p  series R = 3 Ω, L = 2 nH; 0..30 GHz, 301 pts, MA, GHz, z0 50
//   bad.s2p a record with a non-numeric token on line 4
const fs = require('fs');
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const C = (re, im = 0) => ({ re, im });
const add = (a, b) => C(a.re + b.re, a.im + b.im), sub = (a, b) => C(a.re - b.re, a.im - b.im);
const mul = (a, b) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a, b) => { const d = b.re * b.re + b.im * b.im; return C((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d); };
const sc = (a, k) => C(a.re * k, a.im * k);
const n17 = (v) => v.toPrecision(17);
const R = 2, L = 1e-9, C1 = 100e-15, C2 = 150e-15, z0 = 50;
const lines = ['! π network: R = 2 ohm + L = 1 nH series, C1 = 100 fF, C2 = 150 fF shunt', '# GHz S RI R 50'];
for (let k = 0; k <= 300; k++) {
  const f = k * 0.1e9, w = 2 * Math.PI * f, ys = div(C(1), C(R, w * L));
  const a11 = sc(add(ys, C(0, w * C1)), z0), a12 = sc(ys, -z0), a22 = sc(add(ys, C(0, w * C2)), z0);
  // S = (I − A)(I + A)⁻¹, A = z0·Y (symmetric 2×2)
  const p11 = add(C(1), a11), p22 = add(C(1), a22), det = sub(mul(p11, p22), mul(a12, a12));
  const i11 = div(p22, det), i12 = div(sc(a12, -1), det), i22 = div(p11, det);
  const m11 = sub(C(1), a11), m12 = sc(a12, -1), m22 = sub(C(1), a22);
  const s11 = add(mul(m11, i11), mul(m12, i12)), s12 = add(mul(m11, i12), mul(m12, i22));
  const s21 = add(mul(m12, i11), mul(m22, i12)), s22 = add(mul(m12, i12), mul(m22, i22));
  lines.push([n17(f / 1e9), ...[s11, s21, s12, s22].flatMap((s) => [n17(s.re), n17(s.im)])].join(' '));
}
fs.writeFileSync(`${out}/pi.s2p`, lines.join('\n') + '\n');
const l1 = ['! series R = 3 ohm, L = 2 nH', '# GHz S MA R 50'];
for (let k = 0; k <= 300; k++) {
  const f = k * 0.1e9, Z = C(3, 2 * Math.PI * f * 2e-9), s = div(sub(Z, C(z0)), add(Z, C(z0)));
  l1.push(`${n17(f / 1e9)} ${n17(Math.hypot(s.re, s.im))} ${n17((Math.atan2(s.im, s.re) * 180) / Math.PI)}`);
}
fs.writeFileSync(`${out}/rl.s1p`, l1.join('\n') + '\n');
fs.writeFileSync(`${out}/bad.s2p`, '# GHz S RI R 50\n1 0.1 0 0.2 0 0.2 0 0.1 0\n2 0.1 0 0.2 0 0.2 0 0.1 0\n3 0.1 0 0.2 x 0.2 0 0.1 0\n');
console.log('wrote pi.s2p rl.s1p bad.s2p to', out);
