// ICD_TEST_JS (Library Manager window): the PDK scope of a workspace and the grouping of the LIBRARY column.
// Builds scratch workspaces under the test output folder and checks:
//   - the reference libraries listed follow the workspace's PDKs (the .pdk file of its folder or a parent, and the
//     technologies of its libraries; none of either: all), and follow attach / detach / technology changes at once;
//   - libraries of a PDK that is not listed still resolve (cells, symbols, netlists of existing designs);
//   - vaLib is listed beside analogLib (below the separator), unless a workspace library named vaLib replaces it;
//   - the rendered LIBRARY column: own libraries, separator, DEFAULT (analogLib, vaLib), PDK; captions follow the filter;
//   - the welcome page on a scratch Design tree: the PDK folders with the workspaces found below them, New Project
//     (Design/<PDK>/<name>/icd.json), and no icd.json ever created in a PDK folder (an existing one still opens).
// Writes <out>/t_libs.json and screenshots <out>/lm_*.png.
//   tests/run.sh tests/t_libs.js <out>
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  if (typeof Netlist === 'undefined') await load('../shared/netlist.js');
  const R = { checks: [], info: {} };
  const check = (name, ok, got) => { R.checks.push({ name, ok: !!ok, got }); console.log(`[test] ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' got ' + JSON.stringify(got)}`); };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const SKY = ['sky130_fd_pr', 'sky130_fd_sc_hd'], IHP = ['sg13g2_pr', 'sg13g2_stdcell'];
  const refNames = (ws) => ws.libs().filter((l) => l.ref || l.builtin).map((l) => l.name);
  // a scratch workspace: dir, .pdk text (in pdkDir, default dir), libraries [name, tech]
  const mk = (dir, pdk = null, libs = [], pdkDir = dir) => {
    Host.fs.rm(dir);
    Host.fs.mkdir(dir);
    if (pdk) Host.fs.writeText(Host.path.join(pdkDir, '.pdk'), pdk + '\n');
    const ws = Workspace.create(dir);
    for (const [n, t] of libs) ws.createLib(n, t, Host.path.join(dir, n));
    return ws;
  };
  // the scratch folder must not lie in a PDK tree itself
  check('scratch folder has no .pdk above it', Tech.techOfFolder(OUT) === null, Tech.techOfFolder(OUT));

  // ---- .pdk sky130A in the workspace folder, no libraries
  const A = mk(OUT + '/A', 'sky130A');
  check('A (.pdk sky130A, empty): libs() = analogLib, vaLib, SKY130 libs', eq(A.libs().map((l) => l.name), ['analogLib', 'vaLib', ...SKY]), A.libs().map((l) => l.name));
  check('A: techs() = [sky130A]', eq(A.techs(), ['sky130A']), A.techs());
  check('A: hidden sg13g2_pr still resolves', !!A.lib('sg13g2_pr') && A.cells('sg13g2_pr').length > 0, A.cells('sg13g2_pr').length);
  check('A: hidden sg13g2_stdcell still resolves', !!A.lib('sg13g2_stdcell') && A.isStdcell('sg13g2_stdcell'), !!A.lib('sg13g2_stdcell'));
  check('A: no library named like a hidden PDK library can be created', !!A.createLib('sg13g2_pr', 'sky130A'), A.createLib('sg13g2_pr', 'sky130A'));

  // ---- .pdk ihp-sg13g2 in the parent of the workspace folder
  Host.fs.rm(OUT + '/B');
  const B = mk(OUT + '/B/ws', 'ihp-sg13g2', [], OUT + '/B');
  check('B (.pdk ihp-sg13g2 in the parent): only the IHP libraries', eq(refNames(B), ['analogLib', 'vaLib', ...IHP]), refNames(B));

  // ---- no .pdk
  const C = mk(OUT + '/C');
  check('C (no .pdk, no libraries): all four PDK libraries', eq(refNames(C), ['analogLib', 'vaLib', ...SKY, ...IHP]), refNames(C));
  const D = mk(OUT + '/D', null, [['d_ihp', 'ihp-sg13g2']]);
  check('D (no .pdk, one IHP library): own, analogLib, vaLib, IHP', eq(D.libs().map((l) => l.name), ['d_ihp', 'analogLib', 'vaLib', ...IHP]), D.libs().map((l) => l.name));
  const E = mk(OUT + '/E', 'sky130A', [['e_ihp', 'ihp-sg13g2']]);
  check('E (.pdk sky130A + IHP library): both PDKs', eq(refNames(E), ['analogLib', 'vaLib', ...SKY, ...IHP]), refNames(E));
  check('E: techs() in Tech.list() order', eq(E.techs(), ['sky130A', 'ihp-sg13g2']), E.techs());

  // ---- attach / detach / technology change take effect at once (workspace C, no .pdk)
  C.createLib('c_lib', 'sky130A', OUT + '/C/c_lib');
  check('C + SKY130 library: only SKY130', eq(refNames(C), ['analogLib', 'vaLib', ...SKY]), refNames(C));
  C.setLibTech('c_lib', 'ihp-sg13g2');
  check('C, library retagged IHP: only IHP', eq(refNames(C), ['analogLib', 'vaLib', ...IHP]), refNames(C));
  Host.fs.rm(OUT + '/extlib');
  Host.fs.mkdir(OUT + '/extlib');
  Host.fs.writeJSON(OUT + '/extlib/lib.json', { name: 'ext_sky', tech: 'sky130A' });
  check('C attach ext_sky', C.attachLib(OUT + '/extlib') === null, null);
  check('C + attached SKY130 library: both', eq(refNames(C), ['analogLib', 'vaLib', ...SKY, ...IHP]), refNames(C));
  C.detachLib('c_lib');
  check('C, IHP library detached: only SKY130', eq(refNames(C), ['analogLib', 'vaLib', ...SKY]), refNames(C));
  C.detachLib('ext_sky');
  check('C, all detached: all PDKs again', eq(refNames(C), ['analogLib', 'vaLib', ...SKY, ...IHP]), refNames(C));
  // a .pdk file added later is seen after a refresh (cache cleared)
  Host.fs.writeText(OUT + '/C/.pdk', 'ihp-sg13g2\n');
  C.cache.clear();
  check('C, .pdk added + refresh: only IHP', eq(refNames(C), ['analogLib', 'vaLib', ...IHP]), refNames(C));

  // ---- vaLib: built in, read-only, beside analogLib; never a destination for new cells
  check('vaLib read-only with cells', A.lib('vaLib').readOnly === true && A.cells('vaLib').length > 0, A.lib('vaLib'));
  check('libs({ refs: false }) = the workspace\'s own libraries only', eq(E.libs({ refs: false }).map((l) => l.name), ['e_ihp']), E.libs({ refs: false }).map((l) => l.name));
  const probe = '_t_libs_probe';
  const vaDir = A.lib('vaLib').path;
  const ce = A.createCell('vaLib', probe);
  const leaked = Host.fs.exists(Host.path.join(vaDir, probe));
  if (leaked) Host.fs.rm(Host.path.join(vaDir, probe));
  check('createCell in the built-in vaLib is refused', !!ce && !leaked, { ce, leaked });

  // ---- a workspace library named vaLib replaces the built-in one
  // (createLib and attachLib refuse the name, as before: such a library comes from an icd.json written elsewhere)
  const F = mk(OUT + '/F', 'sky130A', [['f_lib', 'sky130A']]);
  check('F: createLib refuses the name vaLib', !!F.createLib('vaLib', 'sky130A'), null);
  Host.fs.writeJSON(OUT + '/F/vaLib/lib.json', { name: 'vaLib', tech: 'sky130A' });
  F.data.libraries.unshift({ name: 'vaLib', path: 'vaLib' });
  F.save();
  const fl = F.libs();
  check('F: own vaLib replaces the built-in (listed once, in the own group)', eq(fl.map((l) => l.name), ['vaLib', 'f_lib', 'analogLib', ...SKY]) && !fl[0].builtin && fl[0].path === OUT + '/F/vaLib', fl.map((l) => l.name));

  // ---- a design instantiating a device of a hidden PDK opens, draws and netlists as before
  const X = mk(OUT + '/X', 'sky130A', [['x_sky', 'sky130A']]);
  X.createCell('x_sky', 'mixed');
  X.write('x_sky', 'mixed', 'schematic', 'schematic', ICDDemo.inverter('ihp-sg13g2'));
  check('X (.pdk sky130A): sg13g2_pr hidden from libs()', !X.libs().some((l) => IHP.includes(l.name)), refNames(X));
  check('X: symbol of the sg13g2_pr nmos resolves', !!X.symbol('sg13g2_pr', 'sg13_lv_nmos') && !!X.symbol('sg13g2_pr', 'sg13_lv_pmos'), null);
  // oracle: the same library in a workspace that lists every PDK
  const Y = mk(OUT + '/Y', null, [['y_ihp', 'ihp-sg13g2']]);
  Y.attachLib(OUT + '/X/x_sky');
  check('Y: lists both PDKs', eq(refNames(Y), ['analogLib', 'vaLib', ...SKY, ...IHP]), refNames(Y));
  const top = { lib: 'x_sky', cell: 'mixed', view: 'schematic' };
  const nl = (ws) => { const n = Netlist.build(ws, top, { mode: 'sim', top: 'subckt', sim: 'ngspice', vars: {} }); return { topText: n.topText, subckts: n.subckts, errors: n.errors, techs: [...n.techs] }; };
  const nx = nl(X), ny = nl(Y);
  R.info.netlistX = nx;
  check('X netlist names the IHP devices', /sg13_lv_nmos/.test(JSON.stringify(nx)) && /sg13_lv_pmos/.test(JSON.stringify(nx)), nx);
  check('X netlist = netlist of the same library where IHP is listed', eq(nx, ny), { nx, ny });

  // ---- rendered LIBRARY column (workspace X: own x_sky, then DEFAULT, then PDK)
  LM.openWorkspace(OUT + '/X');
  await sleep(200);
  const column = () => [...document.querySelectorAll('.lm-col')][0].querySelector('.lm-list');
  const seq = () => [...column().children].map((e) => (e.classList.contains('lm-sep') ? '|' : e.classList.contains('lm-group') ? '#' + e.textContent : e.querySelector('.nm') ? e.querySelector('.nm').textContent : '?'));
  const s1 = seq();
  R.info.column = s1;
  check('column: own | DEFAULT analogLib vaLib | PDK sky130 libs', eq(s1, ['x_sky', '|', '#Default', 'analogLib', 'vaLib', '#PDK', ...SKY]), s1);
  check('column: vaLib directly after analogLib, below the separator', s1.indexOf('vaLib') === s1.indexOf('analogLib') + 1 && s1.indexOf('vaLib') > s1.indexOf('|'), s1);
  check('column: no row of the hidden PDK', !s1.some((n) => IHP.includes(n)), s1);
  const vaRow = [...column().querySelectorAll('.lm-row')].find((e) => e.querySelector('.nm').textContent === 'vaLib');
  const anRow = [...column().querySelectorAll('.lm-row')].find((e) => e.querySelector('.nm').textContent === 'analogLib');
  check('column: vaLib row styled like analogLib (ref, tag any, code icon)', vaRow.classList.contains('ref') && anRow.classList.contains('ref') && vaRow.querySelector('.tag').textContent === 'any' && !!vaRow.querySelector('.codicon-code'),
    vaRow.outerHTML);
  check('column: captions are not rows', [...column().querySelectorAll('.lm-group')].every((e) => !e.classList.contains('lm-row') && !e.onclick), null);
  const sb = document.querySelector('.statusbar').textContent;
  check('status bar: 1 library, SKY130 only', /1 library/.test(sb) && /SKY130/.test(sb) && !/IHP130/.test(sb), sb);
  LM.filter.lib = 'sky130'; LM.renderCols();
  const s2 = seq();
  check('filter "sky130": DEFAULT caption and separator gone, PDK caption kept', eq(s2, ['#PDK', ...SKY]), s2);
  LM.filter.lib = 'zzz'; LM.renderCols();
  check('filter "zzz": no captions left', !column().querySelector('.lm-group'), seq());
  LM.filter.lib = ''; LM.renderCols();
  // selecting vaLib: details say read-only built in; no "+" for new cells
  LM.select('vaLib', null, null);
  const det = document.querySelector('.lm-details').textContent;
  const cellAdd = [...document.querySelectorAll('.lm-col')][1].querySelector('.lm-col-head .icon-btn');
  check('vaLib selected: details read-only, no New Cell View button', /read-only, built into ICDesigner/.test(det) && !cellAdd, det);
  // attaching a library of the other PDK in the window brings its libraries into the column at once
  X.createLib('x_ihp', 'ihp-sg13g2', OUT + '/X/x_ihp');
  LM.ws.data = Host.fs.readJSON(LM.ws.file);
  LM.refresh();
  const s3 = seq();
  check('column after an IHP library is added: both PDKs, status bar SKY130 + IHP130', IHP.every((n) => s3.includes(n)) && /SKY130 \+ IHP130/.test(document.querySelector('.statusbar').textContent), { s3, sb: document.querySelector('.statusbar').textContent });
  LM.ws.detachLib('x_ihp');
  LM.refresh();
  check('column after it is detached: SKY130 only again', !seq().some((n) => IHP.includes(n)) && !/IHP130/.test(document.querySelector('.statusbar').textContent), seq());

  // ---- the editor opens and draws the design with the hidden-PDK devices
  await Host.openWindow('editor', { open: top, workspace: OUT + '/X' });
  await sleep(1500);
  const ed = await Host.dev.eval('editor', `(() => { const t = Shell.active; return t ? { lib: t.doc.lib, cell: t.doc.cell, n: t.ed.data.instances.length, sym: t.ed.data.instances.map((i) => !!Shell.ws.symbol(i.lib, i.cell)) } : null; })()`);
  check('editor: mixed schematic open, both instance symbols resolve', ed.value && ed.value.n === 2 && ed.value.sym.every(Boolean), ed);
  await Host.dev.snapshot('editor', OUT + '/editor_mixed.png');

  // ---- screenshots: SKY130, IHP, unmarked demo workspace, welcome page
  LM.select('x_sky', null, null);
  await sleep(200);
  await Host.dev.snapshot('libmgr', OUT + '/lm_sky130.png');
  B.createLib('b_ihp', 'ihp-sg13g2', OUT + '/B/ws/b_ihp');
  LM.openWorkspace(OUT + '/B/ws');
  LM.select('vaLib', null, null);
  await sleep(200);
  check('B in the window: status bar IHP130 only', /IHP130/.test(document.querySelector('.statusbar').textContent) && !/SKY130/.test(document.querySelector('.statusbar').textContent), document.querySelector('.statusbar').textContent);
  await Host.dev.snapshot('libmgr', OUT + '/lm_ihp.png');
  Host.fs.rm(OUT + '/demo');
  ICDDemo.build(OUT + '/demo');
  LM.openWorkspace(OUT + '/demo');
  LM.select('analogLib', null, null);
  await sleep(200);
  R.info.demoColumn = seq();
  check('demo (unmarked, SKY130 + IHP libraries): both PDKs', eq(seq(), ['demo_ihp', 'demo_sky', '|', '#Default', 'analogLib', 'vaLib', '#PDK', ...SKY, ...IHP]) || eq(seq(), ['demo_sky', 'demo_ihp', '|', '#Default', 'analogLib', 'vaLib', '#PDK', ...SKY, ...IHP]), seq());
  await Host.dev.snapshot('libmgr', OUT + '/lm_demo.png');
  LM.openWorkspace(OUT + '/F');
  await sleep(100);
  check('F column: own vaLib in the upper group, DEFAULT has analogLib only', eq(seq(), ['vaLib', 'f_lib', '|', '#Default', 'analogLib', '#PDK', ...SKY]), seq());
  LM.ws = null; LM.render();
  await sleep(200);
  R.info.welcomeButtons = [...document.querySelectorAll('.welcome-card .vs-button')].map((b) => b.textContent);
  await Host.dev.snapshot('libmgr', OUT + '/lm_welcome.png');

  // ---- the welcome page on a scratch Design tree: PDK folders, the workspaces below them, new projects
  // Design/SKY130 (.pdk sky130A) with an icd.json of an older setup and the project ProjA; Design/IHP130 (.pdk
  // ihp-sg13g2) with LCDCO/icdesigner/ws, Alpha (and Alpha/sub: inside a workspace), zeta/a/b/c/d (5 levels: too
  // deep), .hidden and Beta/simulation/x (skipped); Design/Other has no .pdk file
  const DZ = OUT + '/Design', SK = DZ + '/SKY130', IH = DZ + '/IHP130';
  Host.fs.rm(DZ);
  const wsAt = (d) => { Host.fs.mkdir(d); Host.fs.writeJSON(d + '/icd.json', { version: 1, libraries: [] }); };
  Host.fs.mkdir(SK); Host.fs.writeText(SK + '/.pdk', 'sky130A\n');
  Host.fs.mkdir(IH); Host.fs.writeText(IH + '/.pdk', 'ihp-sg13g2\n');
  Host.fs.mkdir(DZ + '/Other/P');
  for (const d of [SK, SK + '/ProjA', IH + '/LCDCO/icdesigner/ws', IH + '/Alpha', IH + '/Alpha/sub', IH + '/zeta/a/b/c/d', IH + '/.hidden', IH + '/Beta/simulation/x', DZ + '/Other/P']) wsAt(d);
  Host.fs.mkdir(IH + '/LCDCO/digital');
  check('findBelow(IHP130): Alpha and LCDCO/icdesigner/ws, sorted (not nested, hidden, run-output or deeper than 4)', eq(Workspace.findBelow(IH), [IH + '/Alpha', IH + '/LCDCO/icdesigner/ws']), Workspace.findBelow(IH));
  check('findBelow(SKY130): the older-setup workspace of the PDK folder and ProjA', eq(Workspace.findBelow(SK), [SK, SK + '/ProjA']), Workspace.findBelow(SK));
  check('isPdkFolder: IHP130 yes, its project and Design no', Workspace.isPdkFolder(IH) && !Workspace.isPdkFolder(IH + '/Alpha') && !Workspace.isPdkFolder(DZ), null);
  const welcome = () => { LM.ws = null; LM.render(); return [...document.querySelectorAll('.lm-pdk-folder')]; };
  // no Design folder known: no PDK-folder entries
  LM.designDir = null;
  check('welcome without a Design folder: no PDK-folder entries', welcome().length === 0, null);
  LM.designDir = DZ;
  const entries = welcome();
  await sleep(150);
  const rowsOf = (e) => [...e.querySelectorAll('.lm-pdk-ws .link')].map((x) => x.textContent);
  R.info.welcomeEntries = entries.map((e) => ({ pdk: e.dataset.pdk, head: e.querySelector('.insp-section').textContent, rows: rowsOf(e), button: e.querySelector('.vs-button').textContent }));
  check('welcome: one entry per PDK folder, in Tech order (SKY130, IHP130); Other is not one', eq(entries.map((e) => e.dataset.pdk), ['sky130A', 'ihp-sg13g2']), R.info.welcomeEntries);
  check('welcome IHP130: LCDCO/icdesigner/ws and Alpha listed, sorted', entries[1] && eq(rowsOf(entries[1]), ['Alpha', 'LCDCO/icdesigner/ws']), entries[1] && rowsOf(entries[1]));
  check('welcome SKY130: the older-setup workspace and ProjA', entries[0] && rowsOf(entries[0]).length === 2 && /older setup/.test(rowsOf(entries[0])[0]) && rowsOf(entries[0])[1] === 'ProjA', entries[0] && rowsOf(entries[0]));
  check('welcome: a New Project button per PDK folder, no button that opens a PDK folder as a workspace', entries.every((e) => /New (SKY130|IHP130) Project/.test(e.querySelector('.vs-button').textContent))
    && ![...document.querySelectorAll('.welcome-card .vs-button')].some((b) => /Design\/(SKY130|IHP130)\s*$/.test(b.textContent)), R.info.welcomeEntries);
  await Host.dev.snapshot('libmgr', OUT + '/lm_welcome_design.png');
  // opening an entry opens that workspace
  [...entries[1].querySelectorAll('.lm-pdk-ws .link')].find((x) => x.textContent === 'LCDCO/icdesigner/ws').click();
  await sleep(150);
  check('clicking LCDCO/icdesigner/ws opens it (IHP130 only)', LM.ws && LM.ws.dir === IH + '/LCDCO/icdesigner/ws' && eq(LM.ws.techs(), ['ihp-sg13g2']), LM.ws && LM.ws.dir);
  // New Project through the button: asks for the name (promptText answered here), creates <PDK>/<name>/icd.json, opens it
  const realPrompt = window.promptText, realConfirm = window.confirmBox;
  const asked = [];
  window.confirmBox = (m, d) => { asked.push(m); return true; };
  try {
    window.promptText = async (title, v, o) => { asked.push(title + ': ' + (o && o.msg)); return 'ProjNew'; };
    welcome()[1].querySelector('.vs-button').click();
    await sleep(300);
    check('New IHP130 Project: IHP130/ProjNew/icd.json created and opened', Workspace.exists(IH + '/ProjNew') && LM.ws && LM.ws.dir === IH + '/ProjNew' && eq(LM.ws.techs(), ['ihp-sg13g2']), { dir: LM.ws && LM.ws.dir, asked });
    check('no icd.json was created in the PDK folder', !Workspace.exists(IH), null);
    window.promptText = async () => 'bad name';
    check('New Project: an invalid name is refused', (await LM.newProject(IH)) === null && !Host.fs.exists(IH + '/bad name'), null);
    window.promptText = async () => 'Alpha';
    check('New Project: the name of an existing project workspace is refused', (await LM.newProject(IH)) === null, null);
    // started in (or opened on) a PDK folder without icd.json: the offer of a project below it, never icd.json in it
    asked.length = 0;
    window.confirmBox = (m) => { asked.push(m); return false; };
    const before = LM.ws.dir;
    LM.openWorkspace(IH);
    check('openWorkspace(PDK folder), offer declined: nothing created, the open workspace kept', !Workspace.exists(IH) && LM.ws.dir === before && asked.length === 1 && /is a PDK folder/.test(asked[0]), asked);
    window.confirmBox = (m) => { asked.push(m); return true; };
    window.promptText = async () => 'FromPdk';
    LM.openWorkspace(IH);
    await sleep(300);
    check('openWorkspace(PDK folder), offer taken: project IHP130/FromPdk created and opened', !Workspace.exists(IH) && LM.ws.dir === IH + '/FromPdk' && Workspace.exists(IH + '/FromPdk'), { dir: LM.ws.dir, asked });
    // a PDK folder with an icd.json of an older setup still opens as a workspace
    LM.openWorkspace(SK);
    check('a PDK folder with an existing icd.json (older setup) opens as before', LM.ws.dir === SK && eq(LM.ws.techs(), ['sky130A']), LM.ws.dir);
  } finally { window.promptText = realPrompt; window.confirmBox = realConfirm; }
  LM.designDir = Host.launch.designDir || null;

  R.pass = R.checks.filter((c) => c.ok).length;
  R.fail = R.checks.filter((c) => !c.ok).map((c) => c.name);
  R.verdict = R.fail.length ? 'FAIL' : 'PASS';
  Host.fs.writeJSON(OUT + '/t_libs.json', R);
  return `${R.verdict}: ${R.pass}/${R.checks.length} checks passed${R.fail.length ? '; failed: ' + R.fail.join('; ') : ''}`;
})();
