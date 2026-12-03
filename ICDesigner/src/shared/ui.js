'use strict';
/* global THEMES */
// Shared page helpers: DOM building, settings, menus, dialogs, toasts, number formatting.

const Host = window.host;
const PathUtil = Host.path;
const IS_MAC = Host.platform === 'darwin';
const MOD = IS_MAC ? 'Cmd' : 'Ctrl';

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const icon = (name, extra = '', title = null) => h('span', { class: `codicon codicon-${name} ${extra}`, title });
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { if (v === undefined) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

function currentTheme() {
  const s = Host.settings();
  return THEMES[s.themeID] || THEMES.darkModern;
}

// Theme tokens as CSS variables, plus the colors of the drawing canvases.
function applyTheme() {
  const t = currentTheme();
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(t)) if (typeof v === 'string') root.setProperty('--' + k, v);
  root.setProperty('--canvasBG', t.dark ? '#141414' : '#FFFFFF');
  document.body.classList.toggle('light', !t.dark);
  document.body.classList.toggle('dark', !!t.dark);
  Host.setTheme(t);
  return t;
}

// Canvas palette for schematics, symbols and plots (the syntax colours of the theme).
function drawColors(t = currentTheme()) {
  const d = t.dark;
  return {
    bg: d ? '#141414' : '#FFFFFF',
    grid: d ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.14)',
    gridMajor: d ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.22)',
    wire: d ? '#4EC9B0' : '#16825D',
    symbol: d ? '#DCDCAA' : '#795E26',
    pin: d ? '#F14C4C' : '#E51400',
    instName: d ? '#9CDCFE' : '#001080',
    param: d ? '#B5CEA8' : '#098658',
    label: d ? '#CE9178' : '#A31515',
    port: d ? '#EE9D28' : '#D67E00',
    note: d ? '#6A9955' : '#008000',
    select: d ? '#3794FF' : '#005FB8',
    hilite: d ? '#FFD700' : '#B8860B',
    text: t.fg, dim: t.dimFG,
    junction: d ? '#4EC9B0' : '#16825D',
    rubber: d ? 'rgba(55,148,255,0.15)' : 'rgba(0,95,184,0.12)',
    annot: d ? '#C586C0' : '#AF00DB',
  };
}

// ---------------------------------------------------------------- Menus

const Menus = {
  // Native popup menu. items: { label, action, accelerator, enabled, checked, submenu } | { type: 'separator' }
  async popup(items, ev) {
    const actions = new Map();
    let n = 1;
    const conv = (list) => list.filter(Boolean).map((it) => {
      if (it.type === 'separator' || it.type === 'header') return it;
      const o = { label: it.label, enabled: it.enabled, accelerator: it.accelerator, type: it.checked != null ? 'checkbox' : undefined, checked: it.checked };
      if (it.submenu) o.submenu = conv(it.submenu);
      else { o.id = n++; actions.set(o.id, it.action); }
      return o;
    });
    let pos = null;
    if (ev && ev.currentTarget && ev.currentTarget.getBoundingClientRect && ev.type === 'click') {
      const r = ev.currentTarget.getBoundingClientRect();
      pos = { x: r.left, y: r.bottom + 2 };
    } else if (ev && ev.clientX != null) pos = { x: ev.clientX, y: ev.clientY };
    const id = await Host.popupMenu(conv(items), pos);
    const fn = id != null && actions.get(id);
    if (fn) fn();
  },
};

// Title bar with a menu bar (File, Edit, ...), a title, and buttons. menus: [{ label, items: () => [...] }]
function titleBar({ appIcon = 'circuit-board', menus = [], title = '', right = [] }) {
  const bar = h('div', { class: 'titlebar' });
  bar.append(h('span', { class: 'codicon codicon-' + appIcon + ' tb-appicon' }));
  for (const m of menus) {
    bar.append(h('button', { class: 'tb-menu', onclick: (e) => Menus.popup(typeof m.items === 'function' ? m.items() : m.items, e) }, m.label));
  }
  const t = h('div', { class: 'tb-title' }, title);
  bar.append(h('div', { class: 'tb-spacer' }), t, h('div', { class: 'tb-spacer' }));
  for (const r of right) bar.append(r);
  bar.append(h('div', { class: 'tb-overlay-space' }));
  bar.addEventListener('dblclick', (e) => { if (e.target === bar || e.target.classList.contains('tb-spacer')) Host.toggleMaximize(); });
  bar.setTitle = (s) => { t.textContent = s; };
  return bar;
}
const tbButton = (iconName, title, onclick, extra = '') => h('button', { class: 'tb-btn ' + extra, title, onclick }, icon(iconName));

// ---------------------------------------------------------------- Toasts, modals, forms

let toastTimer = null;
function toast(msg, kind = 'info', ms = 2800) {
  let t = document.getElementById('toast');
  if (!t) { t = h('div', { id: 'toast' }); document.body.append(t); }
  t.className = 'show ' + kind;
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// A modal dialog. buttons: [{ label, primary, action }] (action returning false keeps it open). cls: extra class of the
// dialog box; keys(e): the dialog's own keys (arrow keys in a list), true when it handled the key (the dialog's key
// handler runs first and keeps keys from the window behind it).
function modal(title, body, buttons, { msg = null, width = null, onClose = null, cls = null, keys = null } = {}) {
  const overlay = h('div', { class: 'modal-overlay' });
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); if (onClose) onClose(); };
  const primary = buttons.find((b) => b.primary);
  const onKey = (e) => {
    if (keys && keys(e)) { e.stopPropagation(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Enter' && primary && !(e.target && e.target.tagName === 'TEXTAREA')) {
      e.preventDefault(); e.stopPropagation();
      if (!primary.action || primary.action() !== false) close();
    }
    e.stopPropagation();
  };
  const btns = buttons.map((b) => h('button', { class: 'vs-button' + (b.primary ? '' : ' secondary'), onclick: () => { if (b.action && b.action() === false) return; close(); } }, b.label));
  const box = h('div', { class: 'modal' + (cls ? ' ' + cls : ''), style: width ? `width:${width}px` : null }, h('div', { class: 'modal-title' }, title), msg ? h('div', { class: 'modal-msg' }, msg) : null,
    h('div', { class: 'modal-body' }, body), h('div', { class: 'modal-buttons' }, btns));
  overlay.append(box);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  setTimeout(() => { const f = box.querySelector('input:not([type=checkbox]),select,textarea'); if (f) { f.focus(); if (f.select) f.select(); } }, 0);
  return close;
}

// Form dialog. fields: [{ key, label, type: text|select|check|textarea|static|file|dir, value, options, hint,
// placeholder, mono, validate(v, all) -> error|null, onChange }] ; resolves the values or null.
function formDialog(title, fields, { ok = 'OK', msg = null, width = 480 } = {}) {
  return new Promise((resolve) => {
    const inputs = {};
    const errEl = h('div', { class: 'form-error' });
    const body = h('div', { class: 'form' });
    const values = () => {
      const v = {};
      for (const f of fields) {
        if (!f.key) continue;
        const el = inputs[f.key];
        v[f.key] = f.type === 'check' ? el.checked : el.value;
      }
      return v;
    };
    for (const f of fields) {
      let ctl;
      if (f.type === 'select') {
        ctl = h('select', { class: 'vs-select' }, (f.options || []).map((o) => {
          const val = typeof o === 'object' ? o.value : o;
          const lab = typeof o === 'object' ? o.label : o;
          return h('option', { value: val, selected: String(val) === String(f.value) }, lab);
        }));
      } else if (f.type === 'check') {
        ctl = h('input', { type: 'checkbox', checked: !!f.value });
      } else if (f.type === 'textarea') {
        ctl = h('textarea', { class: 'vs-textarea mono', rows: f.rows || 6, placeholder: f.placeholder || '' });
        ctl.value = f.value || '';
      } else if (f.type === 'static') {
        body.append(h('div', { class: 'form-static' + (f.mono ? ' mono' : '') }, f.value));
        continue;
      } else {
        ctl = h('input', { class: 'vs-input' + (f.mono ? ' mono' : ''), type: 'text', value: f.value == null ? '' : f.value, placeholder: f.placeholder || '', spellcheck: 'false' });
      }
      inputs[f.key] = ctl;
      if (f.onChange) ctl.addEventListener(f.type === 'select' || f.type === 'check' ? 'change' : 'input', () => f.onChange(ctl, inputs));
      let row;
      if (f.type === 'check') row = h('label', { class: 'vs-check form-check' }, ctl, h('span', null, f.label));
      else {
        const field = (f.type === 'file' || f.type === 'dir')
          ? h('div', { class: 'form-file' }, ctl, h('button', { class: 'vs-button secondary small', onclick: async () => {
            const r = await Host.openDialog({ properties: [f.type === 'dir' ? 'openDirectory' : 'openFile', 'createDirectory'], defaultPath: ctl.value || undefined, filters: f.filters });
            if (r && r[0]) { ctl.value = r[0]; ctl.dispatchEvent(new Event('input')); }
          } }, 'Browse…'))
          : ctl;
        row = h('div', { class: 'form-row' }, h('label', { class: 'form-label' }, f.label), field);
      }
      body.append(row);
      if (f.hint) body.append(h('div', { class: 'form-hint' }, f.hint));
    }
    body.append(errEl);
    let result = null;
    modal(title, body, [
      { label: 'Cancel' },
      { label: ok, primary: true, action: () => {
        const v = values();
        for (const f of fields) {
          if (f.validate) {
            const e = f.validate(v[f.key], v);
            if (e) { errEl.textContent = e; inputs[f.key].classList.add('invalid'); inputs[f.key].focus(); return false; }
          }
        }
        result = v;
        return true;
      } },
    ], { msg, width, onClose: () => resolve(result) });
  });
}

async function promptText(title, value = '', { label = 'Name', validate = null, msg = null } = {}) {
  const r = await formDialog(title, [{ key: 'v', label, value, validate }], { msg });
  return r ? r.v : null;
}

function confirmBox(message, detail = '', buttons = ['OK', 'Cancel']) {
  return Host.messageBox({ type: 'question', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 }) === 0;
}

// Draggable splitter between panes: get() returns the size, set(px) applies it.
function splitter(dir, get, set, invert = false) {
  const el = h('div', { class: 'splitter ' + (dir === 'v' ? 'v' : 'h') });
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const start = dir === 'v' ? e.clientX : e.clientY;
    const s0 = get();
    el.classList.add('dragging');
    const move = (ev) => { const d = (dir === 'v' ? ev.clientX : ev.clientY) - start; set(s0 + (invert ? -d : d)); };
    const up = () => { el.classList.remove('dragging'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  return el;
}

// "Ctrl+Shift+Z" style name of a key event
function keyName(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  let k = e.key;
  if (k === ' ') k = 'Space';
  if (k.length === 1) {
    if (e.shiftKey && /[a-zA-Z]/.test(k)) { parts.push('Shift'); k = k.toUpperCase(); } else if (/[a-z]/.test(k)) k = k.toUpperCase();
    else if (e.shiftKey && !/[^a-zA-Z0-9]/.test(k)) parts.push('Shift');
  } else if (e.shiftKey) parts.push('Shift');
  parts.push(k);
  return parts.join('+');
}
const isTyping = (e) => { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); };

// ---------------------------------------------------------------- Numbers (SPICE style)

const SI = { t: 1e12, g: 1e9, meg: 1e6, k: 1e3, mil: 25.4e-6, m: 1e-3, u: 1e-6, 'µ': 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18 };
// "10n", "1.5meg", "2.2k", "100nF", "1e-6", "-3" -> number; NaN if not a number
function parseSI(s) {
  if (typeof s === 'number') return s;
  if (s == null) return NaN;
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(meg|mil|[tgkmuµnpfa])?[a-zA-Z]*\s*$/i.exec(String(s));
  if (!m) return NaN;
  const v = parseFloat(m[1]);
  return m[2] ? v * SI[m[2].toLowerCase()] : v;
}
// 1.234e-9 -> "1.234n" (+unit)
function fmtSI(v, unit = '', digits = 4) {
  if (v == null || Number.isNaN(v)) return '—';
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '-∞';
  if (v === 0) return '0' + (unit ? ' ' + unit : '');
  const pre = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f'], [1e-18, 'a']];
  const a = Math.abs(v);
  for (const [s, p] of pre) {
    if (a >= s * 0.9999995) {
      const x = v / s;
      return parseFloat(x.toPrecision(digits)) + (p || unit ? ' ' : '') + p + unit;
    }
  }
  return v.toExponential(digits - 1) + (unit ? ' ' + unit : '');
}
// SPICE-friendly number text: 1e-9 -> "1n"
function spiceNum(v) {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  const pre = [[1e12, 't'], [1e9, 'g'], [1e6, 'meg'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']];
  const a = Math.abs(v);
  for (const [s, p] of pre) if (a >= s * 0.9999995) return parseFloat((v / s).toPrecision(8)) + p;
  return v.toExponential(6);
}

const escapeHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function debounce(fn, ms) { let t = null; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
const tilde = (p) => { const home = Host.launch.home; if (p && home && p.startsWith(home)) return '~' + p.slice(home.length); return p || ''; };
const deepCopy = (o) => JSON.parse(JSON.stringify(o));
const uid = (() => { let n = 0; const base = Date.now().toString(36); return (p = 'o') => `${p}${base}${(n++).toString(36)}`; })();

// Messages to the Library Manager console, which collects the messages of all windows.
function logMsg(text, kind = 'info') {
  Host.sendTo('libmgr', 'log', { text, kind, from: Host.launch.kind, time: Date.now() });
}

// Close handling shared by all windows: isDirty() -> true asks before closing.
function installCloseHandler(isDirty, saveAll) {
  Host.on('close-requested', async () => {
    if (isDirty && isDirty()) {
      const r = Host.messageBox({ type: 'warning', message: 'Save changes before closing?', detail: 'Some cellviews have unsaved changes.', buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2 });
      if (r === 2) return;
      if (r === 0 && saveAll && (await saveAll()) === false) return;
    }
    Host.closeConfirmed();
  });
}

if (typeof module !== 'undefined') module.exports = { parseSI, fmtSI, spiceNum };
