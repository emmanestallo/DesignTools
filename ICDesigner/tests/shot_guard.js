// Loaded by the documentation shot scripts (docs/SCREENSHOTS.md "How to regenerate"): ShotGuard.snapshot(kind, file)
// captures a window like Host.dev.snapshot, but first reads the window's visible text (its title and
// document.body.innerText: title bar, console, status bar, logs, netlist, dialogs, file lists) and throws when it shows
// a scratch path ('.claude', '/jobs/', a session folder '/tmp/claude-…') or the home directory as an absolute path
// (paths written with '~' pass), so that a shot taken from a workspace in a scratch folder, or a netlist with the PDK
// under the home directory, fails instead of reaching the documentation. Text drawn on canvases (schematic, layout,
// waveform plots) is not covered.
window.ShotGuard = {
  bad: /\.claude|\/jobs\/|\/tmp\/claude-/,
  // the home directory as an absolute path (the home folder followed by '/', or the home itself at a word end)
  homeRe() {
    const home = (Host.launch && Host.launch.home) || '';
    return home && home !== '/' ? new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=/|\\b|$)') : null;
  },
  isGuardError: (e) => !!(e && e.shotGuard),
  async check(kind) {
    const r = await Host.dev.eval(kind, '(document.title || "") + "\\n" + (document.body ? document.body.innerText : "")');
    if (r.error) {
      if (/^no window/.test(r.error)) return;   // Host.dev.snapshot reports a missing window itself
      throw Object.assign(new Error(`shot guard: ${kind}: ${r.error}`), { shotGuard: true });
    }
    const text = String(r.value || '');
    const hr = this.homeRe();
    const m = this.bad.exec(text) || (hr && hr.exec(text));
    if (m) {
      const at = text.slice(Math.max(0, m.index - 80), m.index + 80).replace(/\s+/g, ' ');
      throw Object.assign(new Error(`shot guard: the ${kind} window shows a scratch or home path ("${m[0]}"): …${at}…`), { shotGuard: true });
    }
  },
  async snapshot(kind, file) {
    await this.check(kind);
    return Host.dev.snapshot(kind, file);
  },
};
