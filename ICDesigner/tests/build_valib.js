// ICD_TEST_JS (Library Manager window): (re)generate the symbols of vaLib (libs/vaLib) from the module ports and
// report what the Verilog-A parser reads from each cell. libs/vaLib is attached writable in a scratch workspace,
// under another name (the built-in vaLib is read-only).
//   tests/run.sh tests/build_valib.js <out>
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  const src = Host.path.join(Host.launch.appDir, 'libs', 'vaLib');
  const L = 'vaLibSrc';
  const R = { attach: ws.attachLib(src, L) || 'ok', cells: {} };
  for (const cell of ws.cells(L)) {
    const sym = ws.vaSymbol(L, cell, 'veriloga') || 'ok';
    const i = ws.vaInfo(L, cell, 'veriloga');
    R.cells[cell] = { symbol: sym, errors: i.errors.map((e) => e.msg), ports: i.module && i.module.ports.map((p) => `${p.name}:${p.dir}`),
      params: i.module && i.module.params.map((p) => `${p.n}=${p.def}`) };
  }
  return R;
})();
