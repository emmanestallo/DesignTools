'use strict';
// Bridge between the pages and the system (window.host): files, tool processes, windows, dialogs.
const { contextBridge, ipcRenderer, webUtils, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function stat(p) {
  try { const s = fs.statSync(p); return { isDir: s.isDirectory(), isFile: s.isFile(), mtime: s.mtimeMs, size: s.size }; } catch { return null; }
}

const fsApi = {
  exists: (p) => { try { fs.accessSync(p); return true; } catch { return false; } },
  stat,
  readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } },
  readJSON(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } },
  writeText(p, text) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = p + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, p);
      return null;
    } catch (e) { return e.message || String(e); }
  },
  writeJSON(p, obj) { return fsApi.writeText(p, JSON.stringify(obj, null, 1) + '\n'); },
  readBinary(p) { try { const b = fs.readFileSync(p); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); } catch { return null; } },
  writeBinary(p, data) {
    try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(data)); return null; } catch (e) { return e.message; }
  },
  list(dir) {
    try { return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, isDir: e.isDirectory() || (e.isSymbolicLink() && !!(stat(path.join(dir, e.name)) || {}).isDir) })); } catch { return []; }
  },
  mkdir(p) { try { fs.mkdirSync(p, { recursive: true }); return null; } catch (e) { return e.message; } },
  rm(p) { try { fs.rmSync(p, { recursive: true, force: true }); return null; } catch (e) { return e.message; } },
  rename(a, b) { try { fs.renameSync(a, b); return null; } catch (e) { return e.message; } },
  copyDir(a, b) { try { fs.cpSync(a, b, { recursive: true }); return null; } catch (e) { return e.message; } },
  symlink(target, p) { try { fs.rmSync(p, { force: true }); fs.symlinkSync(target, p); return null; } catch (e) { return e.message; } },
  copyFile(a, b) { try { fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(a, b); return null; } catch (e) { return e.message; } },
  // files under dir whose names match a regular expression (source string), depth-limited
  find(dir, pattern, maxDepth = 4, limit = 2000) {
    const re = new RegExp(pattern);
    const out = [];
    const walk = (d, depth) => {
      if (out.length >= limit || depth > maxDepth) return;
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (re.test(e.name)) out.push(p);
      }
    };
    walk(dir, 0);
    return out;
  },
};

const pathApi = {
  join: (...a) => path.join(...a), dirname: (p) => path.dirname(p), basename: (p, ext) => path.basename(p, ext),
  extname: (p) => path.extname(p), resolve: (...a) => path.resolve(...a), relative: (a, b) => path.relative(a, b),
  isAbsolute: (p) => path.isAbsolute(p), sep: path.sep,
};

// ---------------------------------------------------------------- Processes

const procs = new Map();
let procSeq = 1;

// Run a program. spec: { cmd, args, cwd, env, timeout (s), stdin } ; onLine(text, stream) gets each output
// line. Resolves { code, signal, timedOut, stdout, stderr, ms }. stdin is closed unless given (Magic and
// netgen wait on a console otherwise).
function run(spec, onLine) {
  return new Promise((resolve) => {
    const id = procSeq++;
    const t0 = Date.now();
    let child;
    try {
      child = spawn(spec.cmd, spec.args || [], {
        cwd: spec.cwd || undefined,
        env: { ...process.env, ...(spec.env || {}) },
        stdio: [spec.stdin != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        detached: true,
      });
    } catch (e) {
      resolve({ code: -1, signal: null, timedOut: false, stdout: '', stderr: String(e.message || e), ms: 0, id });
      return;
    }
    procs.set(id, child);
    let out = '', err = '', bufO = '', bufE = '', timedOut = false;
    const keep = 4 * 1024 * 1024;
    const feed = (chunk, which) => {
      const s = chunk.toString();
      if (which === 'out') { out = (out + s).slice(-keep); bufO += s; } else { err = (err + s).slice(-keep); bufE += s; }
      let buf = which === 'out' ? bufO : bufE;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { if (onLine) onLine(buf.slice(0, i), which); buf = buf.slice(i + 1); }
      if (which === 'out') bufO = buf; else bufE = buf;
    };
    child.stdout.on('data', (c) => feed(c, 'out'));
    child.stderr.on('data', (c) => feed(c, 'err'));
    if (spec.stdin != null) { child.stdin.write(spec.stdin); child.stdin.end(); }
    let timer = null;
    if (spec.timeout) timer = setTimeout(() => { timedOut = true; kill(id); }, spec.timeout * 1000);
    const finish = (code, signal) => {
      if (timer) clearTimeout(timer);
      if (!procs.has(id)) return;
      procs.delete(id);
      if (onLine) { if (bufO) onLine(bufO, 'out'); if (bufE) onLine(bufE, 'err'); }
      resolve({ code, signal, timedOut, stdout: out, stderr: err, ms: Date.now() - t0, id });
    };
    child.on('error', (e) => { err += String(e.message || e); finish(-1, null); });
    child.on('close', (code, signal) => finish(code, signal));
    if (spec.onStart) spec.onStart(id);
  });
}

function kill(id) {
  const child = procs.get(id);
  if (!child) return false;
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 2500);
  return true;
}
const killAll = () => { for (const id of [...procs.keys()]) kill(id); };
window.addEventListener('beforeunload', killAll);

// ---------------------------------------------------------------- Messages from other windows

const listeners = new Map();
ipcRenderer.on('msg', (_e, m) => {
  for (const cb of listeners.get(m.channel) || []) { try { cb(m.payload); } catch (err) { console.error(err); } }
});

const launch = ipcRenderer.sendSync('get-launch-sync');

contextBridge.exposeInMainWorld('host', {
  platform: process.platform,
  launch,
  env: { HOME: process.env.HOME || '', PDK_ROOT: process.env.PDK_ROOT || '', PATH: process.env.PATH || '', LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH || '' },
  fs: fsApi,
  path: pathApi,
  clipboard: { write: (s) => clipboard.writeText(String(s)), read: () => clipboard.readText() },
  proc: {
    run: (spec, onLine) => run(spec, onLine),
    kill: (id) => kill(id),
    killAll,
    running: () => procs.size,
  },
  tools: () => ipcRenderer.sendSync('tool-paths-sync'),
  settings: () => ipcRenderer.sendSync('get-settings-sync'),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  noteWorkspace: (dir) => ipcRenderer.invoke('note-workspace', dir),
  lockWorkspace: (dir) => ipcRenderer.sendSync('lock-workspace-sync', dir),
  openWindow: (kind, args) => ipcRenderer.invoke('open-window', kind, args),
  sendTo: (kind, channel, payload) => ipcRenderer.invoke('win-send', kind, channel, payload),
  on: (channel, cb) => { if (!listeners.has(channel)) listeners.set(channel, []); listeners.get(channel).push(cb); },
  closeConfirmed: () => ipcRenderer.invoke('close-confirmed'),
  setTitle: (t) => ipcRenderer.invoke('set-title', t),
  setTheme: (t) => ipcRenderer.invoke('set-theme', t),
  toggleMaximize: () => ipcRenderer.invoke('toggle-maximize'),
  toggleDevTools: () => ipcRenderer.invoke('toggle-devtools'),
  focus: () => ipcRenderer.invoke('focus-window'),
  openDialog: (opts) => ipcRenderer.invoke('open-dialog', opts),
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  messageBox: (opts) => ipcRenderer.sendSync('message-box-sync', opts),
  popupMenu: (items, pos) => ipcRenderer.invoke('popup-menu', items, pos),
  showInFolder: (p) => ipcRenderer.invoke('show-in-folder', p),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  trash: (p) => ipcRenderer.invoke('trash', p),
  pathForFile: (file) => webUtils.getPathForFile(file),
  dev: {
    eval: (kind, code) => ipcRenderer.invoke('dev-eval', kind, code),
    snapshot: (kind, file) => ipcRenderer.invoke('dev-snapshot', kind, file),
    windows: () => ipcRenderer.invoke('dev-windows'),
  },
});
