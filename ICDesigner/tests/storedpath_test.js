// node tests/storedpath_test.js — checks the stored form of paths in workspace files (src/shared/db.js StoredPath and
// Workspace.convertPaths): $PDK_ROOT/<rest> under the PDK root, workspace-relative inside the workspace, absolute
// otherwise; reading accepts $PDK_ROOT/..., ${PDK_ROOT}/..., relative and absolute paths; import records keep the
// workspace-relative path or the file name. Hand-written cases, then random paths against Node's path module (the
// oracle). Exit code 1 on any failure.
const path = require('path');
const fs = require('fs');
const os = require('os');

let fails = 0, passes = 0;
const ok = (cond, name, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// db.js reads Host at call time only; a stub with Node's path and fs (the PDK root is set per case)
let PDK = '/x/pdks';
const files = new Map();
global.Host = {
  path, tools: () => ({ pdkRoot: PDK }),
  fs: { readJSON: (p) => (files.has(p) ? JSON.parse(files.get(p)) : null), exists: (p) => files.has(p), stat: () => null },
};
const { StoredPath: SP, Workspace } = require('../src/shared/db.js');

// ---------------------------------------------------------------- to the stored form
const C = { pdkRoot: '/x/pdks', wsDir: '/users/u/Design/IHP130/LCDCO/icdesigner/ws' };
const M = '/x/pdks/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib';
eq(SP.toStored(M, C), '$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib', 'model file under the PDK root');
eq(SP.toStored(M, { ...C, pdkRoot: '/x/pdks/' }), '$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib', 'PDK root with a trailing slash');
eq(SP.toStored(M, { ...C, pdkRoot: '/x/pdks//' }), '$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib', 'PDK root with two trailing slashes');
eq(SP.toStored('/x/pdks', C), '$PDK_ROOT', 'the PDK root itself');
eq(SP.toStored('/x/pdks/', C), '$PDK_ROOT', 'the PDK root itself, trailing slash');
eq(SP.toStored('/x/pdks2/ihp-sg13g2/a.lib', C), '/x/pdks2/ihp-sg13g2/a.lib', 'a path that only shares a prefix with the PDK root stays absolute');
eq(SP.toStored('/x/pdksA', C), '/x/pdksA', 'prefix without a separator stays absolute');
eq(SP.toStored(C.wsDir + '/LCDCO/tb/anastate/ana.json', C), 'LCDCO/tb/anastate/ana.json', 'inside the workspace: relative');
eq(SP.toStored(C.wsDir + '/a/b/c/d/e.inc', C), 'a/b/c/d/e.inc', 'nested workspace path');
eq(SP.toStored(C.wsDir + '/', C), '.', 'the workspace folder itself');
eq(SP.toStored(C.wsDir + '/a/./b/../c.inc', C), 'a/c.inc', 'dot segments inside the workspace are normalized');
eq(SP.toStored(C.wsDir + '/../ws2/x.inc', C), C.wsDir + '/../ws2/x.inc', '.. leading outside the workspace: absolute, unchanged');
eq(SP.toStored(C.wsDir + '/a/../../x.inc', C), C.wsDir + '/a/../../x.inc', '.. inside, ending outside: absolute');
eq(SP.toStored(C.wsDir + 'x/f.inc', C), C.wsDir + 'x/f.inc', 'sibling folder sharing the workspace name as prefix: absolute');
eq(SP.toStored('/other/models/my file ü.lib', C), '/other/models/my file ü.lib', 'other path with a space and non-ASCII: absolute');
eq(SP.toStored(C.wsDir + '/mödels/my file.lib', C), 'mödels/my file.lib', 'workspace path with a space and non-ASCII');
eq(SP.toStored('/x/pdks/ihp sg13g2/ä.lib', C), '$PDK_ROOT/ihp sg13g2/ä.lib', 'PDK path with a space and non-ASCII');
eq(SP.toStored(C.wsDir + '/$PDK_ROOT/x.lib', C), './$PDK_ROOT/x.lib', 'a workspace folder named $PDK_ROOT is not read back as the variable');
eq(SP.toStored('C:\\pdks\\ihp-sg13g2\\x.lib', { pdkRoot: 'C:\\pdks', wsDir: 'C:\\ws' }), 'C:\\pdks\\ihp-sg13g2\\x.lib', 'Windows path left alone');
eq(SP.toStored('/x/pdks/ihp\\x.lib', C), '$PDK_ROOT/ihp\\x.lib', 'a backslash is part of a name, not a separator');
eq(SP.toStored('/x/pdks\\ihp\\x.lib', C), '/x/pdks\\ihp\\x.lib', 'pdks\\ihp is one name: not under the PDK root');
eq(SP.toStored('models/x.lib', C), 'models/x.lib', 'a relative path is already stored');
eq(SP.toStored('$PDK_ROOT/a.lib', C), '$PDK_ROOT/a.lib', 'a stored path is unchanged');
eq([SP.toStored('', C), SP.toStored(null, C), SP.toStored(undefined, C)], ['', null, undefined], 'empty values unchanged');
eq(SP.toStored(M, { wsDir: C.wsDir }), M, 'no PDK root known: absolute');
eq(SP.toStored(C.wsDir + '/a.inc', { pdkRoot: '/x/pdks' }), C.wsDir + '/a.inc', 'no workspace known: absolute');
// nested roots: the deeper folder is used
eq(SP.toStored('/w/pdks/ihp/a.lib', { pdkRoot: '/w/pdks', wsDir: '/w' }), '$PDK_ROOT/ihp/a.lib', 'PDK root inside the workspace: $PDK_ROOT');
eq(SP.toStored('/p/ws/a.inc', { pdkRoot: '/p', wsDir: '/p/ws' }), 'a.inc', 'workspace inside the PDK root: relative');
eq(SP.toStored('/p/ihp/a.lib', { pdkRoot: '/p', wsDir: '/p/ws' }), '$PDK_ROOT/ihp/a.lib', 'workspace inside the PDK root, PDK file: $PDK_ROOT');
eq(SP.toStored('/a/b', { pdkRoot: '/', wsDir: '/w' }), '$PDK_ROOT/a/b', 'PDK root /');

// ---------------------------------------------------------------- to the absolute form
const B = { pdkRoot: '/y/other pdks', wsDir: '/data/proj/ws' };
eq(SP.toAbs('$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib', B), '/y/other pdks/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib', '$PDK_ROOT under another root');
eq(SP.toAbs('${PDK_ROOT}/ihp-sg13g2/a.lib', B), '/y/other pdks/ihp-sg13g2/a.lib', '${PDK_ROOT} form');
eq(SP.toAbs('$PDK_ROOT/a.lib', { ...B, pdkRoot: '/y/other pdks/' }), '/y/other pdks/a.lib', 'root with a trailing slash');
eq(SP.toAbs('$PDK_ROOT', B), '/y/other pdks', 'the root itself');
eq(SP.toAbs('$PDK_ROOTS/a.lib', B), '/data/proj/ws/$PDK_ROOTS/a.lib', '$PDK_ROOTS is not the variable (relative name)');
eq(SP.toAbs('$PDK_ROOT/a.lib', { wsDir: B.wsDir }), '$PDK_ROOT/a.lib', 'no PDK root known: unchanged');
eq(SP.toAbs('LCDCO/x.inc', B), '/data/proj/ws/LCDCO/x.inc', 'relative under the workspace');
eq(SP.toAbs('./$PDK_ROOT/x.lib', B), '/data/proj/ws/$PDK_ROOT/x.lib', 'escaped workspace folder named $PDK_ROOT');
eq(SP.toAbs('../shared/x.inc', B), '/data/proj/shared/x.inc', 'hand-written relative path with ..');
eq(SP.toAbs('.', B), '/data/proj/ws', '. is the workspace');
eq(SP.toAbs('/users/u/eda/pdks/ihp-sg13g2/a.lib', B), '/users/u/eda/pdks/ihp-sg13g2/a.lib', 'absolute (older files): unchanged');
eq(SP.toAbs('C:\\pdks\\a.lib', B), 'C:\\pdks\\a.lib', 'Windows path left alone');
eq(SP.toAbs('C:/pdks/a.lib', B), 'C:/pdks/a.lib', 'Windows path with forward slashes left alone');
eq(SP.toAbs('\\\\server\\share\\a.lib', B), '\\\\server\\share\\a.lib', 'UNC path left alone');
eq(SP.toAbs('mödels/my file.lib', B), '/data/proj/ws/mödels/my file.lib', 'relative with a space and non-ASCII');
eq([SP.toAbs('', B), SP.toAbs(null, B)], ['', null], 'empty values unchanged');
eq(SP.toAbs('a.inc', { pdkRoot: '/p' }), 'a.inc', 'no workspace known: unchanged');

// ---------------------------------------------------------------- import records
eq(SP.record('/users/u/Downloads/final.gds', C), 'final.gds', 'outside the workspace: file name only');
eq(SP.record(C.wsDir + '/imports/top.gds', C), 'imports/top.gds', 'inside the workspace: relative');
eq(SP.record('/x/pdks/ihp-sg13g2/libs.ref/sg13g2_stdcell/gds/sg13g2_stdcell.gds', C), 'sg13g2_stdcell.gds', 'under the PDK root: file name only');
eq(SP.record('final.gds', C), 'final.gds', 'a stored record is unchanged');

// ---------------------------------------------------------------- the PDK root is read only when needed
let asked = 0;
const lazy = { wsDir: '/w', get pdkRoot() { asked++; return '/p'; } };
SP.toAbs('lib/a', lazy); SP.toAbs('/abs/a', lazy); SP.toStored('rel/a', lazy);
eq(asked, 0, 'relative and absolute reads do not ask for the PDK root');
SP.toAbs('$PDK_ROOT/a', lazy);
eq(asked, 1, '$PDK_ROOT asks for it');

// ---------------------------------------------------------------- oracle: Node's path module on random paths
let seed = 12345;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const parts = ['a', 'b', 'ws', 'pdks', 'pdks2', '.', '..', 'my dir', 'ü', 'x.lib'];
const randPath = () => '/' + Array.from({ length: 1 + rnd(6) }, () => parts[rnd(parts.length)]).join('/') + (rnd(4) ? '' : '/');
let checked = 0;
for (let k = 0; k < 20000; k++) {
  const ws = path.posix.normalize(randPath()).replace(/(.)\/$/, '$1'), root = path.posix.normalize(randPath()).replace(/(.)\/$/, '$1');
  const p = randPath();
  const ctx = { wsDir: ws, pdkRoot: root };
  const s = SP.toStored(p, ctx);
  const n = path.posix.normalize(p).replace(/(.)\/$/, '$1');
  const inside = (r) => n === r || n.startsWith(r === '/' ? '/' : r + '/');
  let want;
  if (inside(root) && (!inside(ws) || root.length >= ws.length)) { const r = path.posix.relative(root, n); want = r ? '$PDK_ROOT/' + r : '$PDK_ROOT'; }
  else if (inside(ws)) want = path.posix.relative(ws, n) || '.';
  else want = p;
  if (s !== want) { ok(false, 'oracle toStored', JSON.stringify({ p, ws, root, s, want })); break; }
  // the round trip gives the normalized path back (absolute paths outside both folders come back as given)
  const back = SP.toAbs(s, ctx);
  const wantBack = inside(root) || inside(ws) ? n : p;
  if (back !== wantBack) { ok(false, 'oracle round trip', JSON.stringify({ p, ws, root, s, back, wantBack })); break; }
  checked++;
}
eq(checked, 20000, 'oracle: 20000 random paths agree with path.posix (relative, normalize)');

// ---------------------------------------------------------------- Workspace: view fields in both directions
const wsDir = '/data/proj/ws';
const ws = new Workspace(wsDir);
PDK = '/x/pdks';
const state = { design: { lib: 'L', cell: 'tb', view: 'schematic' }, models: [{ file: M, section: 'mos_tt', role: 'mos', enabled: true }, { file: '/elsewhere/my.lib', section: 'tt' }],
  includes: [wsDir + '/LCDCO/extra.inc', '/opt/x.inc', M], vars: [{ name: 'vdd', value: '1.2' }] };
const stored = ws.convertPaths('ana', state, 'stored');
eq(stored.models.map((m) => m.file), ['$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib', '/elsewhere/my.lib'], 'ana models stored');
eq(stored.includes, ['LCDCO/extra.inc', '/opt/x.inc', '$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib'], 'ana includes stored');
eq(state.models[0].file, M, 'the caller\'s state is not modified');
eq(stored.vars, state.vars, 'other fields kept');
PDK = '/y/pdkB';
const back = ws.convertPaths('ana', stored, 'abs');
eq(back.models.map((m) => m.file), ['/y/pdkB/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib', '/elsewhere/my.lib'], 'ana models resolved under the new PDK root');
eq(back.includes, [wsDir + '/LCDCO/extra.inc', '/opt/x.inc', '/y/pdkB/ihp-sg13g2/libs.tech/ngspice/models/cornerMOSlv.lib'], 'ana includes resolved');
eq(ws.convertPaths('ana', { models: [{ file: M }] }, 'abs').models[0].file, M, 'old absolute form read unchanged');
eq(ws.convertPaths('layout', { shapes: [], gds: 'layout.gds', source: '/users/u/Downloads/final.gds' }, 'stored'), { shapes: [], gds: 'layout.gds', source: 'final.gds' }, 'layout source: file name');
eq(ws.convertPaths('verilog', { module: 'm', source: wsDir + '/src/m.v' }, 'stored').source, 'src/m.v', 'verilog source inside the workspace: relative');
eq(ws.convertPaths('veriloga', { module: 'm', source: '/opt/va/m.va' }, 'stored').source, 'm.va', 'veriloga source: file name');
eq(ws.convertPaths('layout', { source: '/users/u/a.gds' }, 'abs').source, '/users/u/a.gds', 'records are not changed on read');
eq(ws.convertPaths('schematic', { notes: [{ text: '/users/u' }] }, 'stored'), { notes: [{ text: '/users/u' }] }, 'other view types unchanged');
// library paths of icd.json
eq([ws.rel(wsDir + '/LCDCO'), ws.rel('/other/lib'), ws.abs('LCDCO'), ws.abs('/other/lib')], ['LCDCO', '/other/lib', wsDir + '/LCDCO', '/other/lib'], 'icd.json library paths');

// ---------------------------------------------------------------- read from disk through a real file (Workspace.read)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'icd-storedpath-'));
try {
  const f = path.join(tmp, 'L', 'tb', 'anastate', 'ana.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ design: {}, models: [{ file: '$PDK_ROOT/ihp-sg13g2/a.lib' }], includes: ['inc/x.inc'] }));
  Host.fs = { readJSON: (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }, exists: (p) => fs.existsSync(p), stat: (p) => { try { return { mtime: fs.statSync(p).mtimeMs }; } catch { return null; } } };
  const w2 = new Workspace(tmp);
  w2.viewFile = () => f;
  PDK = '/root/A';
  const r1 = w2.read('L', 'tb', 'anastate');
  PDK = '/root/B';
  const r2 = w2.read('L', 'tb', 'anastate');
  eq([r1.models[0].file, r2.models[0].file, r2.includes[0]], ['/root/A/ihp-sg13g2/a.lib', '/root/B/ihp-sg13g2/a.lib', tmp + '/inc/x.inc'], 'read: resolved under the PDK root in use (cache keyed by it)');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
