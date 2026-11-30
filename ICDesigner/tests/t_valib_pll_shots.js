// ICD_TEST_JS (Library Manager): documentation shots 70 and 71 (a PLL from vaLib blocks, simulated with VACASK) through
// the path guard. It runs a build script, which is not part of this repository (tests/shots.sh, input
// build_valib_pll.js: a Library Manager test script that draws the PLL cell rspll_valib of the library SamplingPLL from
// vaLib blocks and simulates it in the Analysis window), with its snapshots taken by tests/shot_guard.js: the run fails
// if a window shows a scratch path or the home directory.
//   tests/run.sh tests/t_valib_pll_shots.js <out> libmgr --size 1600x1000 --test-arg script=<build_valib_pll.js>
//       --test-arg ws=<a copy of the workspace with the library SamplingPLL, such as /tmp/icd-demo/ws>
// The build script writes ana_valib_pll.png, wave_valib_pll.png and rspll_valib_schematic.png to <out>.
(async () => {
  const A = window.host.launch.args || {};
  const OUT = A.testOut || '/tmp';
  if (!A.script || !Host.fs.exists(A.script)) return { error: 'no build script (--test-arg script=<build_valib_pll.js>): ' + A.script };
  if (!A.ws) return { error: 'no workspace (--test-arg ws=<folder>)' };
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/shot_guard.js');
  // the build script runs with a Host whose dev.snapshot is the guarded one (everything else is the app's Host): it is
  // wrapped in a function of Host and loaded as a script file (the page's CSP allows no eval)
  window.icdGuardedHost = { ...Host, dev: { ...Host.dev, snapshot: (kind, file) => ShotGuard.snapshot(kind, file) } };
  const body = Host.fs.readText(A.script).replace(/;\s*$/, '');
  const wrapped = Host.path.join(OUT, 'build_valib_pll.guarded.js');
  Host.fs.writeText(wrapped, `window.icdValibRun = (function (Host) {\nreturn (${body}\n);\n})(window.icdGuardedHost);\n`);
  await load('file://' + wrapped);
  return window.icdValibRun;
})();
