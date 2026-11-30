'use strict';
// ICDesigner — Electron main process.
// Window types (each is a page in src/<kind>/index.html):
//   libmgr  Library Manager (libraries, cells, views; console)
//   editor  cellview editor with tabs: schematic, symbol, layout, config
//   ana     analysis environment (ngspice)
//   wave    waveform viewer
// The pages do the work; this process owns the windows, menus and dialogs, routes messages between
// windows, and keeps the settings. Tools (ngspice, magic, netgen, klayout, python3) are started from
// the preload script of the page that needs them.
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');

const isMac = process.platform === 'darwin';
const OVERLAY_HEIGHT = 35;
const KINDS = ['libmgr', 'editor', 'ana', 'wave'];

// ---------------------------------------------------------------- Launch arguments

function exists(p) { try { fs.statSync(p); return true; } catch { return false; } }
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// base: the directory relative paths are taken from (a second instance's own working directory)
function parseArgs(argv, base = process.cwd()) {
  const out = { workspace: null, cwd: null, window: null, open: null, snapshot: null, size: null, wait: 3, dev: false, files: [] };
  const abs = (p) => (p ? path.resolve(base, p) : null);
  const args = argv.slice(app.isPackaged ? 1 : 2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--workspace' || a === '-w') out.workspace = abs(args[++i]);
    // the directory ICDesigner was invoked in (run.sh passes it: it changes directory before starting Electron)
    else if (a === '--cwd') out.cwd = abs(args[++i]);
    else if (a === '--window') out.window = args[++i];
    else if (a === '--open') out.open = args[++i];
    else if (a === '--snapshot') out.snapshot = path.resolve(args[++i]);
    else if (a === '--size') out.size = args[++i];
    else if (a === '--wait') out.wait = parseFloat(args[++i]);
    else if (a === '--test-out') out.testOut = path.resolve(args[++i]);
    else if (a === '--test-arg') { const [k, ...v] = String(args[++i]).split('='); (out.testArgs = out.testArgs || {})[k] = v.join('='); }
    else if (a.startsWith('-')) continue;
    else if (exists(abs(a)) && abs(a) !== __dirname) {
      const p = abs(a);
      if (fs.statSync(p).isDirectory()) out.workspace = out.workspace || p; else out.files.push(p);
    }
  }
  out.dev = !!out.snapshot;
  return out;
}

// The workspace of an invocation directory: the nearest folder holding icd.json (the directory or a parent); else,
// when the directory lies in a PDK tree (a .pdk file in it or a parent), the directory itself with an offer for the
// Library Manager (it never creates icd.json unasked): a PDK folder (the directory holds the .pdk file) gets the offer
// of a new project folder below it (offer: 'project'), any other folder the offer of a workspace in it (offer:
// 'workspace'); else null. The walk goes up the path text to the root (no symlinks followed, so it cannot loop).
function workspaceAt(dir) {
  const start = path.resolve(dir);
  let d = start, pdk = false;
  for (let i = 0; i < 256; i++) {
    if (isFile(path.join(d, 'icd.json'))) return { dir: d, offer: null };
    pdk = pdk || isFile(path.join(d, '.pdk'));
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  if (!pdk) return null;
  return { dir: start, offer: isFile(path.join(start, '.pdk')) ? 'project' : 'workspace' };
}
// The launch workspace: an explicit --workspace or directory argument, else the one of the invocation directory
// (--cwd, else workingDir: the process's or a second instance's working directory); null: none (the caller falls back
// to the last workspace). Scripted runs (--snapshot) look at the invocation directory only when --cwd is given.
function launchWorkspace(a, workingDir) {
  if (a.workspace) return { dir: a.workspace, offer: null };
  if (a.dev && !a.cwd) return null;
  const d = a.cwd || workingDir;
  return d && isDir(d) ? workspaceAt(d) : null;
}

const launch = parseArgs(process.argv);
launch.ws = launchWorkspace(launch, process.cwd());
if (launch.dev) app.setPath('userData', path.join(app.getPath('temp'), 'icdesigner-dev-' + process.pid));

// a second instance sends its own argv and directory: the argv the first one receives has its switches moved ahead
// of the other arguments by Chromium, which parts a flag from its value (--cwd <dir>, --workspace <dir>)
if (!launch.dev && !app.requestSingleInstanceLock({ argv: process.argv, cwd: process.cwd() })) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, workingDirectory, extra) => {
    const own = extra && Array.isArray(extra.argv) && extra.argv.every((x) => typeof x === 'string') ? extra : null;
    const wd = (own && typeof own.cwd === 'string' && own.cwd) || workingDirectory;
    const a = parseArgs(own ? own.argv : argv, wd || process.cwd());
    const r = launchWorkspace(a, wd);
    const lm = firstOf('libmgr') || createWindow('libmgr', {});
    lm.win.show(); lm.win.focus();
    // only a workspace named or found by the invocation, and only when it is not the one in use
    if (r && r.dir !== settings.lastWorkspace) send(lm, 'open-workspace', r.dir);
    for (const f of a.files) if (/\.(raw|s\d+p)$/i.test(f)) openWindow('wave', { files: [f] });
  });
}

// ---------------------------------------------------------------- Settings

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { recentWorkspaces: [], lastWorkspace: null, pdkRoot: '', tools: {}, themeID: 'darkModern' };
function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { /* first run */ }
}
function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- Locations and tools

const flowDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'flow') : path.join(__dirname, 'flow'));

function findOnPath(name, skipLaunchers = true) {
  for (const d of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (!fs.statSync(p).isFile()) continue;
      // skip the links to the repository's osic launcher (bin/osic): ICDesigner sets the PDK environment itself
      if (skipLaunchers && path.basename(fs.realpathSync(p)) === 'osic') continue;
      return p;
    } catch { /* next */ }
  }
  return null;
}

function toolPaths() {
  const home = os.homedir();
  const eda = process.env.OSIC_TOOLS || path.join(home, 'eda', 'tools');
  const pick = (name, extra = []) => {
    if (settings.tools && settings.tools[name] && exists(settings.tools[name])) return settings.tools[name];
    for (const c of [path.join(eda, name, 'bin', name), ...extra]) if (exists(c)) return c;
    return findOnPath(name);
  };
  return {
    ngspice: pick('ngspice'),
    magic: pick('magic'),
    netgen: pick('netgen'),
    klayout: pick('klayout', ['/usr/bin/klayout']),
    xschem: pick('xschem'),
    // OpenVAF-Reloaded compiles Verilog-A views to OSDI (install_dependencies.sh puts it in ~/eda/tools/openvaf)
    openvaf: (settings.tools && settings.tools.openvaf && exists(settings.tools.openvaf) && settings.tools.openvaf)
      || [path.join(eda, 'openvaf', 'bin', 'openvaf-r'), path.join(eda, 'openvaf', 'bin', 'openvaf')].find(exists)
      || findOnPath('openvaf-r') || findOnPath('openvaf'),
    // Icarus Verilog with libvvp (Verilog blocks in ngspice), Xyce, and ADMS for Xyce Verilog-A plugins
    iverilog: pick('iverilog', ['/usr/local/bin/iverilog']),
    xyce: (settings.tools && settings.tools.xyce && exists(settings.tools.xyce) && settings.tools.xyce)
      || [path.join(eda, 'xyce', 'bin', 'Xyce')].find(exists) || findOnPath('Xyce'),
    buildxyceplugin: [path.join(eda, 'xyce', 'bin', 'buildxyceplugin.sh'), path.join(eda, 'xyce', 'bin', 'buildxyceplugin')].find(exists)
      || findOnPath('buildxyceplugin.sh') || findOnPath('buildxyceplugin'),
    admsXml: [path.join(eda, 'adms', 'bin', 'admsXml')].find(exists) || findOnPath('admsXml'),
    // VACASK (Verilog-A circuit simulator, its own OpenVAF-Reloaded bundled; ~/eda/tools/vacask, deplib/ beside bin/)
    vacask: (settings.tools && settings.tools.vacask && exists(settings.tools.vacask) && settings.tools.vacask)
      || [path.join(eda, 'vacask', 'bin', 'vacask')].find(exists) || findOnPath('vacask'),
    // Python of the openEMS install (CSXCAD, openEMS, gdspy): runs flow/em/icd_openems.py (install_dependencies.sh)
    openemsPython: (settings.tools && settings.tools.openemsPython && exists(settings.tools.openemsPython) && settings.tools.openemsPython)
      || [path.join(eda, 'openems', 'bin', 'openems-python')].find(exists) || findOnPath('openems-python'),
    python3: process.env.ICD_PYTHON || findOnPath('python3', false) || 'python3',
  };
}

// The repository's Design folder (one folder per PDK, the projects below them), for the welcome page: $ICD_DESIGN_DIR
// (the installed launcher sets it, build_app.sh --install), else the Design folder beside the source tree; null: none
function designDir() {
  const env = process.env.ICD_DESIGN_DIR;
  if (env && isDir(env)) return path.resolve(env);
  const here = path.resolve(__dirname, '..', 'Design');
  return !app.isPackaged && isDir(here) ? here : null;
}

function pdkRoot() {
  const cands = [settings.pdkRoot, process.env.PDK_ROOT, path.join(os.homedir(), 'eda', 'pdks')].filter(Boolean);
  for (const c of cands) if (exists(c)) return c;
  return cands[cands.length - 1];
}

// ---------------------------------------------------------------- Windows

const windows = new Map();   // webContents id -> { id, win, kind, args, allowClose }
let nextKey = 1;
const firstOf = (kind) => [...windows.values()].find((w) => w.kind === kind) || null;
const ofKind = (kind) => [...windows.values()].filter((w) => w.kind === kind);
function send(entry, channel, payload) {
  if (entry && entry.win && !entry.win.isDestroyed()) entry.win.webContents.send('msg', { channel, payload });
}
const entryOf = (e) => windows.get(e.sender.id) || null;

const boundsFile = () => path.join(app.getPath('userData'), 'bounds.json');
function loadBounds(kind) {
  try {
    const b = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'))[kind];
    const area = screen.getDisplayMatching(b).workArea;
    if (b.width > 400 && b.height > 300 && b.x < area.x + area.width && b.y < area.y + area.height) return b;
  } catch { /* none */ }
  return null;
}
function saveBounds(kind, win) {
  if (launch.dev) return;
  let all = {};
  try { all = JSON.parse(fs.readFileSync(boundsFile(), 'utf8')); } catch { /* none */ }
  all[kind] = { ...win.getNormalBounds(), maximized: win.isMaximized() };
  try { fs.mkdirSync(path.dirname(boundsFile()), { recursive: true }); fs.writeFileSync(boundsFile(), JSON.stringify(all)); } catch { /* ignore */ }
}

const DEFAULT_SIZE = { libmgr: [1100, 720], editor: [1500, 920], ana: [1180, 820], wave: [1280, 820] };
const TITLES = { libmgr: 'Library Manager', editor: 'ICDesigner', ana: 'Analysis', wave: 'Waveforms' };

function createWindow(kind, args = {}) {
  let size = null;
  if (launch.size) { const [w, h] = launch.size.split('x').map(Number); if (w && h) size = { width: w, height: h }; }
  const saved = launch.dev ? null : loadBounds(kind);
  const [dw, dh] = DEFAULT_SIZE[kind] || [1200, 800];
  const theme = themeColors();
  const win = new BrowserWindow({
    width: size ? size.width : (saved ? saved.width : dw),
    height: size ? size.height : (saved ? saved.height : dh),
    x: saved && !size && ofKind(kind).length === 0 ? saved.x : undefined,
    y: saved && !size && ofKind(kind).length === 0 ? saved.y : undefined,
    minWidth: 760, minHeight: 480, show: false,
    backgroundColor: theme.editor,
    title: TITLES[kind] || 'ICDesigner',
    icon: path.join(__dirname, 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 13, y: 11 } }
      : { titleBarOverlay: { color: theme.titleBar, symbolColor: theme.titleFG, height: OVERLAY_HEIGHT } }),
    // windows keep drawing in the background: the waveform viewer updates while the analysis window runs
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, spellcheck: false, backgroundThrottling: false },
  });
  const entry = { id: nextKey++, win, kind, args, allowClose: false };
  windows.set(win.webContents.id, entry);
  if (saved && saved.maximized && !launch.dev && ofKind(kind).length === 1) win.maximize();
  win.loadFile(path.join(__dirname, 'src', kind, 'index.html'));
  if (!app.isPackaged) {
    win.webContents.on('console-message', (e) => {
      if (e.level === 'error' || e.level === 'warning' || /\[test\]/.test(e.message)) console.log(`[${kind}] ${e.level}: ${e.message}`);
    });
    win.webContents.on('preload-error', (_e, p, err) => console.log(`[preload] ${p}: ${err}`));
  }
  win.once('ready-to-show', () => { if (launch.snapshot) win.showInactive(); else win.show(); });
  const wcId = win.webContents.id;
  win.on('close', (e) => {
    saveBounds(kind, win);
    if (entry.allowClose || launch.dev) return;
    e.preventDefault();
    win.webContents.send('msg', { channel: 'close-requested' });
  });
  win.on('closed', () => { windows.delete(wcId); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  return entry;
}

// Open (or reuse) a window of a kind. Editor and waveform windows are reused; ANA windows are reused per
// design (args.key).
function openWindow(kind, args = {}) {
  let entry = null;
  if (kind === 'editor' && !args.newWindow) entry = firstOf('editor');
  else if (kind === 'wave' && !args.newWindow) entry = firstOf('wave');
  else if (kind === 'ana' && args.key) entry = ofKind('ana').find((w) => w.args.key === args.key) || null;
  else if (kind === 'libmgr') entry = firstOf('libmgr');
  if (entry) {
    if (entry.win.isMinimized()) entry.win.restore();
    if (!launch.snapshot) entry.win.focus();
    send(entry, 'open-args', args);
    return entry.id;
  }
  return createWindow(kind, args).id;
}

function themeColors() {
  const dark = { editor: '#1F1F1F', titleBar: '#181818', titleFG: '#CCCCCC' };
  if (settings.themeID === 'lightModern') return { editor: '#FFFFFF', titleBar: '#F8F8F8', titleFG: '#1E1E1E' };
  if (settings.themeID === 'darkPlus') return { editor: '#1E1E1E', titleBar: '#3C3C3C', titleFG: '#CCCCCC' };
  return dark;
}

function buildMenu() {
  if (!isMac) { Menu.setApplicationMenu(null); return; }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'toggleDevTools' }, { role: 'togglefullscreen' }] }, { role: 'windowMenu' },
  ]));
}

app.whenReady().then(() => {
  loadSettings();
  buildMenu();
  const kind = KINDS.includes(launch.window) ? launch.window : 'libmgr';
  const args = {};
  if (launch.open) args.open = launch.open;
  if (launch.files.length) args.files = launch.files;
  if (launch.testOut) args.testOut = launch.testOut;
  if (launch.testArgs) Object.assign(args, launch.testArgs);
  const first = createWindow(kind, args);
  if (launch.snapshot) runSnapshot(first);
  app.on('activate', () => { if (windows.size === 0) createWindow('libmgr', {}); });
});
app.on('window-all-closed', () => app.quit());

// ---------------------------------------------------------------- Development: scripted runs and snapshots

function capture(entry, file) {
  return entry.win.webContents.capturePage().then((img) => { fs.writeFileSync(file, img.toPNG()); return file; });
}

function runSnapshot(entry) {
  const done = async () => {
    try { await capture(entry, launch.snapshot); } catch (err) { console.log('[test] snapshot failed', err.message); }
    for (const w of windows.values()) w.allowClose = true;
    app.quit();
  };
  const script = process.env.ICD_TEST_JS;
  entry.win.webContents.once('did-finish-load', () => {
    if (script && !app.isPackaged) {
      setTimeout(() => {
        entry.win.webContents.executeJavaScript(fs.readFileSync(script, 'utf8'))
          .then((r) => console.log('[test]', typeof r === 'string' ? r : JSON.stringify(r)))
          .catch((err) => console.log('[test] error', err && err.message))
          .finally(() => setTimeout(done, 400));
      }, 1200);
    } else setTimeout(done, launch.wait * 1000);
  });
  // a test that never finishes still ends (--test-arg timeout=<s>: longer, for EM solves)
  const limit = Math.max(600, Number((launch.testArgs || {}).timeout) || 0);
  setTimeout(() => { console.log('[test] timeout'); done(); }, limit * 1000);
}

// test scripts: run code in another window, snapshot another window ('ana:last' = the newest ana window)
const devWin = (kind) => { const [k, which] = String(kind).split(':'); const all = ofKind(k); return which === 'last' ? all[all.length - 1] || null : all[0] || null; };
ipcMain.handle('dev-eval', async (_e, kind, code) => {
  const w = devWin(kind);
  if (!w) return { error: 'no window ' + kind };
  try { return { value: await w.win.webContents.executeJavaScript(code) }; } catch (err) { return { error: String(err && err.message) }; }
});
ipcMain.handle('dev-snapshot', async (_e, kind, file) => {
  const w = devWin(kind);
  if (!w) return { error: 'no window ' + kind };
  return { file: await capture(w, file) };
});
ipcMain.handle('dev-windows', () => [...windows.values()].map((w) => ({ id: w.id, kind: w.kind })));

// ---------------------------------------------------------------- IPC: launch info, settings

ipcMain.on('get-launch-sync', (e) => {
  const entry = entryOf(e);
  e.returnValue = {
    kind: entry ? entry.kind : null, windowId: entry ? entry.id : null, args: entry ? entry.args : {},
    workspace: launch.ws ? launch.ws.dir : settings.lastWorkspace || null,
    // the launch folder is in a PDK tree but holds no icd.json: the Library Manager offers to create a workspace there,
    // or, in a PDK folder itself, a new project folder below it
    offerWorkspace: !!(launch.ws && launch.ws.offer === 'workspace'),
    offerProject: !!(launch.ws && launch.ws.offer === 'project'),
    designDir: designDir(),
    settings, platform: process.platform, version: app.getVersion(),
    // appDir: the folder holding libs/ (vaLib) and src/shared/va/ as real files, which external tools (VACASK,
    // OpenVAF) read: the source folder, or in a packaged build the resources folder beside app.asar (extraResources)
    home: os.homedir(), temp: app.getPath('temp'), userData: app.getPath('userData'), appDir: app.isPackaged ? process.resourcesPath : __dirname,
    appRoot: __dirname, flow: flowDir(), isPackaged: app.isPackaged, dev: launch.dev,
    tools: toolPaths(), pdkRoot: pdkRoot(),
  };
});
ipcMain.on('get-settings-sync', (e) => { e.returnValue = settings; });
ipcMain.handle('set-settings', (_e, patch) => {
  settings = { ...settings, ...patch };
  saveSettings();
  for (const w of windows.values()) send(w, 'settings-changed', settings);
  return settings;
});
ipcMain.handle('note-workspace', (_e, dir) => {
  settings.lastWorkspace = dir;
  settings.recentWorkspaces = [dir, ...(settings.recentWorkspaces || []).filter((d) => d !== dir)].slice(0, 10);
  saveSettings();
  for (const w of windows.values()) send(w, 'workspace-changed', dir);
});
ipcMain.on('tool-paths-sync', (e) => { e.returnValue = { tools: toolPaths(), pdkRoot: pdkRoot() }; });

// ---------------------------------------------------------------- Workspace lock
// One app instance per workspace: a lock file per workspace (in the temporary folder, named by a hash of the workspace's
// real path, so that the design tree gets no file) holds the pid of the instance that has it open. A lock of another
// live instance refuses the workspace (two instances would write the same cells and caches); a lock whose process is
// gone (or is not ICDesigner: a reused pid) is stale and taken over. Released on quit and when another workspace opens.
let heldLock = null;
function lockFile(dir) {
  let real = dir;
  try { real = fs.realpathSync(dir); } catch { /* not there yet */ }
  const d = path.join(os.tmpdir(), `icdesigner-locks-${typeof process.getuid === 'function' ? process.getuid() : 'user'}`);
  fs.mkdirSync(d, { recursive: true });
  return path.join(d, require('crypto').createHash('sha1').update(real).digest('hex').slice(0, 20) + '.json');
}
function lockOwner(file) {
  let info;
  try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }   // unreadable or half written: stale
  if (!info || !Number.isInteger(info.pid)) return null;
  if (info.host && info.host !== os.hostname()) return info;                      // another machine: cannot check, keep
  if (info.pid === process.pid) return null;
  try { process.kill(info.pid, 0); } catch (err) { if (err.code === 'ESRCH') return null; }
  try {
    const cmd = fs.readFileSync(`/proc/${info.pid}/cmdline`, 'utf8');
    if (!/electron|icdesigner|ic-designer/i.test(cmd)) return null;
  } catch { /* no /proc: trust the pid */ }
  return info;
}
function releaseLock() {
  if (!heldLock) return;
  try { const info = JSON.parse(fs.readFileSync(heldLock, 'utf8')); if (info.pid === process.pid) fs.rmSync(heldLock, { force: true }); } catch { /* gone */ }
  heldLock = null;
}
function lockWorkspace(dir) {
  let file;
  try { file = lockFile(dir); } catch (err) { return { ok: true, warning: `cannot create the workspace lock folder: ${err.message}` }; }
  if (heldLock === file) return { ok: true, file };
  const data = JSON.stringify({ pid: process.pid, host: os.hostname(), started: new Date().toISOString(), app: 'ICDesigner', workspace: dir }) + '\n';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, data, { flag: 'wx' });
      releaseLock();
      heldLock = file;
      return { ok: true, file };
    } catch (err) {
      if (err.code !== 'EEXIST') return { ok: true, warning: `cannot write the workspace lock ${file}: ${err.message}` };
      const owner = lockOwner(file);
      if (owner) {
        return { ok: false, file, error: `The workspace ${dir} is open in another ICDesigner (pid ${owner.pid}${owner.host && owner.host !== os.hostname() ? ' on ' + owner.host : ''}, since ${owner.started || '?'}). Two instances would write the same cells and caches: close it there first. If that instance no longer runs, delete ${file}.` };
      }
      try { fs.rmSync(file, { force: true }); } catch { /* retry decides */ }
    }
  }
  return { ok: false, error: `cannot take the workspace lock ${file}` };
}
ipcMain.on('lock-workspace-sync', (e, dir) => { e.returnValue = typeof dir === 'string' && dir ? lockWorkspace(dir) : { ok: false, error: 'no workspace folder' }; });
app.on('will-quit', releaseLock);

// ---------------------------------------------------------------- IPC: windows and messages

ipcMain.handle('open-window', (_e, kind, args) => (KINDS.includes(kind) ? openWindow(kind, args || {}) : null));
// send to all windows of a kind ('*' = all, except the sender)
ipcMain.handle('win-send', (e, kind, channel, payload) => {
  let n = 0;
  for (const w of windows.values()) {
    if (w.win.webContents.id === e.sender.id) continue;
    if (kind === '*' || w.kind === kind) { send(w, channel, payload); n++; }
  }
  return n;
});
ipcMain.handle('close-confirmed', (e) => {
  const entry = entryOf(e);
  if (entry) { entry.allowClose = true; entry.win.close(); }
});
ipcMain.handle('set-title', (e, t) => { const w = entryOf(e); if (w) w.win.setTitle(t); });
ipcMain.handle('set-theme', (e, t) => {
  const w = entryOf(e);
  if (!w) return;
  nativeTheme.themeSource = t.dark ? 'dark' : 'light';
  w.win.setBackgroundColor(t.editor);
  if (!isMac) w.win.setTitleBarOverlay({ color: t.titleBar, symbolColor: t.titleFG, height: OVERLAY_HEIGHT });
});
ipcMain.handle('toggle-maximize', (e) => { const w = entryOf(e); if (w) { if (w.win.isMaximized()) w.win.unmaximize(); else w.win.maximize(); } });
ipcMain.handle('toggle-devtools', (e) => { const w = entryOf(e); if (w) w.win.webContents.toggleDevTools(); });
ipcMain.handle('focus-window', (e) => { const w = entryOf(e); if (w && !launch.snapshot) w.win.focus(); });

// ---------------------------------------------------------------- IPC: dialogs, shell

const winOf = (e) => (entryOf(e) || {}).win;
ipcMain.handle('open-dialog', async (e, opts) => {
  const r = await dialog.showOpenDialog(winOf(e), opts);
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('save-dialog', async (e, opts) => {
  const r = await dialog.showSaveDialog(winOf(e), opts);
  return r.canceled ? null : r.filePath;
});
ipcMain.on('message-box-sync', (e, opts) => {
  // scripted runs: ICD_TEST_MSGBOX=<button index> answers message boxes without showing them (a native box blocks Xvfb runs)
  if (launch.dev && process.env.ICD_TEST_MSGBOX) { console.log(`[test] message box: ${opts.message} | ${opts.detail || ''} -> ${process.env.ICD_TEST_MSGBOX}`); e.returnValue = Number(process.env.ICD_TEST_MSGBOX); return; }
  e.returnValue = dialog.showMessageBoxSync(winOf(e), { noLink: true, ...opts });
});
ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
ipcMain.handle('open-external', (_e, url) => { if (/^https?:/.test(url)) shell.openExternal(url); });
ipcMain.handle('trash', async (_e, p) => {
  try { await shell.trashItem(p); return null; } catch (err) {
    try { fs.rmSync(p, { recursive: true, force: true }); return null; } catch (err2) { return String(err2.message || err.message); }
  }
});

ipcMain.handle('popup-menu', (e, items, pos) => new Promise((resolve) => {
  let done = false;
  const finish = (id) => { if (!done) { done = true; resolve(id); } };
  const build = (list) => list.map((it) => {
    if (it.type === 'separator') return { type: 'separator' };
    if (it.type === 'header') return { label: it.label, enabled: false };
    const item = { label: it.label, enabled: it.enabled !== false, accelerator: it.accelerator, registerAccelerator: false };
    if (it.submenu) item.submenu = build(it.submenu);
    else {
      if (it.type === 'checkbox') { item.type = 'checkbox'; item.checked = !!it.checked; }
      item.click = () => finish(it.id);
    }
    return item;
  });
  Menu.buildFromTemplate(build(items)).popup({
    window: winOf(e), ...(pos ? { x: Math.round(pos.x), y: Math.round(pos.y) } : {}),
    callback: () => setTimeout(() => finish(null), 50),
  });
}));
