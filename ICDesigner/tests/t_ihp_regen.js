// ICD_TEST_JS (Library Manager): Regenerate Device Layouts through the layout hierarchy, IHP SG13G2.
// tests/run.sh tests/t_ihp_regen.js <out>. A scratch workspace in <out>/ws, library regen_ihp.
//   hierarchy  top (MIM C1, cell MID) > mid (rppd R1, MIM C2, nmos M9 that the PCell cannot draw, cell BOT, imported GDS
//              cell IMP) > bot (MIM C3). The generated layout of C3 is replaced by a wrong-size one (a 5u x 5u plate for
//              6u x 6u: a planted stale layout). Regenerate from top, in a second editor window: C3 is generated again
//              (plate measured in the GDS = the request), the report counts are right (4 layout cells, 5 device layouts,
//              4 regenerated, M9 failed naming mid, M9 and w with ng, IMP listed as imported), and the corrected plate is
//              drawn by the top view, by a tab of bot in the same window and by a tab of bot in the first editor window
//              (db-changed). The Library Manager heard db-changed with op 'devices'.
//   imported   an imported GDS cell (an rppd unit, as in LCDCO l2_ru) drawn 1 µm longer than the schematic's rppd: plain
//              LVS fails and lists l with both values; the same cell at the schematic's length matches.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  for (const [g, f] of [['Netlist', '../shared/netlist.js'], ['LayoutDB', '../shared/layoutdb.js'], ['Flow', '../shared/flow.js']]) if (typeof window[g] === 'undefined') await load(f);
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  const lib = 'regen_ihp', T = 'ihp-sg13g2', DEV = 'sg13g2_pr';
  ws.createLib(lib, T, dir + '/' + lib);
  LM.openWorkspace(dir);
  const t = Tech.get(T);
  const R = { groups: {} };
  const group = (name, pass, detail) => { R.groups[name] = { pass: !!pass, ...detail }; };
  const um = (x) => +(x / 1000).toFixed(4);
  const heard = [];
  Host.on('db-changed', (m) => heard.push(m));

  const dev = (name, cell, params, x = 0, y = 0) => ({ id: 'i_' + name, name, lib: DEV, cell, view: 'layout', x, y, orient: 'R0', params });
  const sub = (name, cell, x, y) => ({ id: 'i_' + name, name, lib, cell, view: 'layout', x, y, orient: 'R0', params: {} });
  // bounding box of a layer in the GDS file of a cell (flat)
  const gdsBox = (path, cell, l, d) => {
    const src = LayoutDB.readGds(path);
    const c = src && (src.cells.get(cell) || src.cells.get(GDS.topCells(src)[0]));
    if (!c) return null;
    const s = LayoutDB.gdsScale(src);
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of c.boundaries) if (q.l === l && q.d === d) for (let i = 0; i < q.xy.length; i += 2) { b[0] = Math.min(b[0], q.xy[i] * s); b[1] = Math.min(b[1], q.xy[i + 1] * s); b[2] = Math.max(b[2], q.xy[i] * s); b[3] = Math.max(b[3], q.xy[i + 1] * s); }
    return b[0] === Infinity ? null : b;
  };
  const plate = (path, cell) => { const b = gdsBox(path, cell, 36, 0); return b ? [um(b[2] - b[0]), um(b[3] - b[1])] : null; };

  // ---------------------------------------------------------------- the hierarchy
  const C1 = { w: '8.65u', l: '8.65u', m: '1' }, C2 = { w: '4u', l: '12u', m: '1' }, C3 = { w: '6u', l: '6u', m: '1' };
  const R1 = { w: '2u', l: '7.5u', b: '0', m: '1' }, M9 = { w: '9.2u', l: '0.13u', ng: '3', m: '1' };
  for (const c of ['top', 'mid', 'bot']) ws.createCell(lib, c);
  ws.write(lib, 'bot', 'layout', 'layout', { dbu: 0.001, shapes: [], pins: [], instances: [dev('C3', 'cap_cmim', C3)] });
  ws.write(lib, 'mid', 'layout', 'layout', { dbu: 0.001, shapes: [], pins: [], instances: [dev('R1', 'rppd', R1), dev('C2', 'cap_cmim', C2, 10000, 0),
    dev('M9', 'sg13_lv_nmos', M9, 20000, 0), sub('BOT', 'bot', 0, 20000), sub('IMP', 'imp', 30000, 0)] });
  ws.write(lib, 'top', 'layout', 'layout', { dbu: 0.001, shapes: [], pins: [], instances: [dev('C1', 'cap_cmim', C1), sub('MID', 'mid', 20000, 0)] });
  // imported GDS cells: rppd units generated outside the layout editor (as LCDCO's l2_ru), imported as layout views
  const imported = async (cell, l) => {
    const tmp = `${OUT}/${cell}.gds`;
    const r = await Flow.job(ws, 'pcell', T, { jobs: [{ gen: 'klayout', pcell: 'rppd', params: { w: '2u', l, b: '0', Calculate: 'R' }, cell: cell + '_pc', gds: tmp }] });
    if (!r.ok) return `${cell}: ${JSON.stringify(r.errors || r.error)}`;
    ws.createCell(lib, cell);
    return Importers.gdsView(ws, lib, cell, 'layout', tmp, cell + '_pc');
  };
  const impErr = [await imported('imp', '7.5u'), await imported('imp_long', '8.5u')].filter(Boolean);
  // all device layouts generated, as the editor does when the views are opened
  const pcOf = (i) => LayoutDB.pcellOf(ws, i);
  const pc3 = pcOf(dev('C3', 'cap_cmim', C3)), pc9 = pcOf(dev('M9', 'sg13_lv_nmos', M9));
  const first = await Flow.ensurePcells(ws, LayoutDB.missingPcells(ws, lib, 'top', 'layout'));
  const initial = plate(pc3.gds, pc3.cellName);
  // the planted stale layout: C3's cache file drawn 5u x 5u
  const plant = await Flow.job(ws, 'pcell', T, { jobs: [{ gen: 'klayout', pcell: 'cmim', params: { w: '5u', l: '5u', Calculate: 'C' }, cell: pc3.cellName, gds: pc3.gds }] });
  const planted = plate(pc3.gds, pc3.cellName);
  // the Library Manager's own master of C3 (a window that does not regenerate)
  const lmBefore = LayoutDB.instMaster(ws, dev('C3', 'cap_cmim', C3));

  // ---------------------------------------------------------------- editor windows
  // the master geometry an editor draws for C3's layout: its MIM plate, from the placements of a tab
  const viewPlate = (tabCell) => `(() => { const tb = Shell.tabs.find((x) => x.doc.cell === ${JSON.stringify(tabCell)}); if (!tb) return 'no tab';
    const p = tb.ed.getPlacements().find((q) => q.key === ${JSON.stringify('gds:' + pc3.gds + ':' + pc3.cellName)});
    if (!p) return 'no placement'; const g = p.m.layers.get('36/0'); if (!g) return 'no plate';
    const xs = [...g.rects.flatMap((r) => [r[0], r[2]]), ...g.polys.flat().map((q) => q[0])], ys = [...g.rects.flatMap((r) => [r[1], r[3]]), ...g.polys.flat().map((q) => q[1])];
    return [+((Math.max(...xs) - Math.min(...xs)) / 1000).toFixed(4), +((Math.max(...ys) - Math.min(...ys)) / 1000).toFixed(4)]; })()`;
  // window 1: bot; window 2 (new window): bot, then top (active)
  await Host.openWindow('editor', { open: { lib, cell: 'bot', view: 'layout' }, workspace: dir });
  await sleep(1800);
  await Host.openWindow('editor', { open: { lib, cell: 'bot', view: 'layout' }, workspace: dir, newWindow: true });
  await sleep(1800);
  await Host.dev.eval('editor:last', `(async () => { Shell.open(${JSON.stringify(lib)}, 'top', 'layout'); })()`);
  await sleep(1500);
  const before = {
    gds: plate(pc3.gds, pc3.cellName),
    top: (await Host.dev.eval('editor:last', viewPlate('top'))).value,
    botSameWindow: (await Host.dev.eval('editor:last', viewPlate('bot'))).value,
    botOtherWindow: (await Host.dev.eval('editor', viewPlate('bot'))).value,
  };
  // Regenerate Device Layouts from top, through the Tools menu item
  heard.length = 0;
  const rr = await Host.dev.eval('editor:last', `(async () => { const ed = Shell.active.ed; const t0 = Date.now();
    const item = ed.toolsMenu().find((x) => x.label === 'Regenerate Device Layouts'); const rep = await item.action();
    return { rep: rep || null, ms: Date.now() - t0, active: ed.doc.cell,
      out: [...Shell.outputEl.children].map((x) => x.textContent).filter((x) => /Regenerate Device|^ {2}|Cells visited/.test(x)) }; })()`);
  await sleep(1500);
  const rep = rr.value && rr.value.rep;
  const after = {
    gds: plate(pc3.gds, pc3.cellName),
    top: (await Host.dev.eval('editor:last', viewPlate('top'))).value,
    botSameWindow: (await Host.dev.eval('editor:last', viewPlate('bot'))).value,
    botOtherWindow: (await Host.dev.eval('editor', viewPlate('bot'))).value,
  };
  const lmAfter = LayoutDB.instMaster(ws, dev('C3', 'cap_cmim', C3));
  const lmPlate = (m) => { const g = m && m.layers.get('36/0'); return g ? g.rects.map((r) => [um(r[2] - r[0]), um(r[3] - r[1])])[0] : null; };
  await Host.dev.eval('editor:last', 'Shell.active.ed.fit()');
  await sleep(600);
  await Host.dev.snapshot('editor:last', `${OUT}/regen_top.png`);
  const want3 = [6, 6];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const counts = rep ? { cells: rep.cells.length, devices: rep.devices.length, regenerated: rep.regenerated, failed: rep.failed.length, imported: rep.imported.map((e) => e.cell) } : null;
  const fail9 = rep ? rep.failed.find((d) => d.cellName === pc9.cellName) : null;
  const pass = rep && same(planted, [5, 5]) && same(before.top, [5, 5]) && same(after.gds, want3) && same(after.top, want3) && same(after.botSameWindow, want3)
    && same(after.botOtherWindow, want3) && same(lmPlate(lmAfter), want3)
    && same(rep.cells, ['regen_ihp/top/layout', 'regen_ihp/mid/layout', 'regen_ihp/bot/layout', 'regen_ihp/imp/layout'])
    && counts.devices === 5 && counts.regenerated === 4 && counts.failed === 1 && same(counts.imported, ['regen_ihp/imp/layout'])
    && !!fail9 && same(fail9.users, [{ cell: 'regen_ihp/mid/layout', inst: 'M9' }]) && /w=9\.2u with ng=3/.test(fail9.error)
    && rep.devices.filter((d) => d.ok).every((d) => d.check === 'drawn')
    && heard.some((m) => m.op === 'devices' && m.cell === 'top');
  group('hierarchy', pass, { impErr, first: { ok: first.ok, errors: first.errors }, initial, plant: plant.ok, planted, before, after,
    libmgr: { before: lmPlate(lmBefore), after: lmPlate(lmAfter) }, counts, fail9: fail9 && { users: fail9.users, error: fail9.error },
    devices: rep && rep.devices.map((d) => ({ device: d.device, params: d.params, ok: d.ok, check: d.check, placements: d.placements })),
    seconds: rep && rep.seconds, heard: heard.map((m) => m.op || m.type), console: rr.value ? rr.value.out : rr.error });

  // ---------------------------------------------------------------- imported: LVS reports the wrong-size imported device
  {
    const sym = Tech.deviceSymbol(Tech.device(DEV, 'rppd'));
    const pinBoxes = (path, cell) => {
      const src = LayoutDB.readGds(path), c = src.cells.get(cell), s = LayoutDB.gdsScale(src);
      const m1 = t.metals.find((m) => m.name === 'Metal1');
      return c.boundaries.filter((b) => b.l === m1.pin[0] && b.d === m1.pin[1]).map((b) => { const x = [], y = []; for (let i = 0; i < b.xy.length; i += 2) { x.push(b.xy[i] * s); y.push(b.xy[i + 1] * s); } return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)].map(Math.round); })
        .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    };
    const res = {};
    for (const [cell, impCell] of [['w_ok', 'imp'], ['w_long', 'imp_long']]) {
      ws.createCell(lib, cell);
      const pins = [], labels = [];
      for (const p of sym.pins) {
        if (p.name === 'P' || p.name === 'M') pins.push({ id: 'p_' + p.name, name: p.name.toLowerCase(), dir: 'inout', x: p.x, y: p.y, orient: 'R0' });
        else labels.push({ id: 'l_' + p.name, text: 'sub', x: p.x, y: p.y });
      }
      ws.write(lib, cell, 'schematic', 'schematic', { instances: [{ id: 'i1', name: 'R1', lib: DEV, cell: 'rppd', view: 'symbol', x: 0, y: 0, orient: 'R0', params: R1 }], wires: [], pins, labels, notes: [] });
      ws.write(lib, cell, 'symbol', 'symbol', ICDDemo.symbolFor([{ name: 'm', dir: 'inout' }, { name: 'p', dir: 'inout' }], cell));
      const gp = Host.path.join(ws.viewDir(lib, impCell, 'layout'), 'layout.gds');
      const pb = pinBoxes(gp, impCell + '_pc');
      ws.write(lib, cell, 'layout', 'layout', { dbu: 0.001, shapes: [], instances: [sub('X1', impCell, 0, 0)],
        pins: [{ id: 'pp', name: 'p', metal: 'Metal1', dir: 'inout', b: pb[0] }, { id: 'pm', name: 'm', metal: 'Metal1', dir: 'inout', b: pb[1] }] });
      const r = await Flow.lvs(ws, lib, cell, 'layout', 'schematic');
      const s = r.details || {};
      const params = (s.circuits || []).flatMap((c) => (c.params || []).map((x) => ({ circuit: c.name || c.layout || null, ...x })));
      res[cell] = { ok: r.ok, match: r.match, error: r.error, verdict: r.verdict, devices: [s.layout_devices, s.schematic_devices], params,
        body: (() => { const b = gdsBox(gp, impCell + '_pc', 128, 0); return b && [um(b[2] - b[0]), um(b[3] - b[1])]; })() };
    }
    const listed = res.w_long.params.some((x) => (x.params || []).some((q) => q.name === 'l'));
    group('imported', res.w_ok.match === true && res.w_long.ok === true && res.w_long.match === false && listed, { ...res, listed });
  }

  R.pass = Object.values(R.groups).every((g) => g.pass);
  R.summary = Object.fromEntries(Object.entries(R.groups).map(([k, g]) => [k, g.pass]));
  return R;
})();
