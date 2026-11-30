'use strict';
/* global Host, h, icon, clear, drawColors, Menus, formDialog, promptText, confirmBox, toast, keyName, isTyping, deepCopy, uid,
   Geom, Draw, Tech, Symbols, Conn, Netlist, Viewport, Workspace, logMsg, parseSI */
// Schematic and symbol editor (one class, kind = 'schematic' | 'symbol').
// Coordinates: schematic units, y up, grid 10. Objects carry ids; the undo stack keeps JSON snapshots.

const GRID = 10;
const PORT_SHAPES = {
  in: [[0, 0], [-6, 5], [-20, 5], [-20, -5], [-6, -5]],
  out: [[0, 5], [14, 5], [20, 0], [14, -5], [0, -5]],
  inout: [[0, 0], [5, 5], [15, 5], [20, 0], [15, -5], [5, -5]],
};

class SchematicEditor {
  constructor(shell, doc) {
    this.shell = shell;
    this.ws = shell.ws;
    this.doc = doc;
    this.kind = doc.type;      // 'schematic' | 'symbol'
    this.tech = this.ws.techOf(doc.lib);
    this.readOnly = !!(this.ws.lib(doc.lib) || {}).ref;
    const d = this.ws.read(doc.lib, doc.cell, doc.view);
    this.data = this.normalize(d ? deepCopy(d) : Workspace.emptyView(this.kind));
    this.sel = new Set();
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.tool = 'select';
    this.hover = null;
    this.cursor = [0, 0];
    this.diagnostics = [];
    this.annot = null;
    this.highlightNet = null;
    this.symCache = new Map();
    this.junctions = null;
    this.conn = null;
  }

  normalize(d) {
    if (this.kind === 'schematic') {
      for (const k of ['instances', 'wires', 'pins', 'labels', 'notes']) d[k] = d[k] || [];
      for (const k of ['instances', 'wires', 'pins', 'labels', 'notes']) for (const o of d[k]) if (!o.id) o.id = uid(k[0]);
      for (const i of d.instances) { i.orient = i.orient || 'R0'; i.params = i.params || {}; i.view = i.view || 'symbol'; }
    } else {
      d.shapes = d.shapes || []; d.pins = d.pins || []; d.labels = d.labels || [];
      for (const k of ['shapes', 'pins', 'labels']) for (const o of d[k]) if (!o.id) o.id = uid(k[0]);
    }
    return d;
  }

  // ------------------------------------------------------------ mounting
  mount(stage) {
    this.stage = stage;
    this.cv = h('canvas', { tabindex: 0 });
    this.hint = h('div', { class: 'ed-hint hidden' });
    stage.append(this.cv, this.hint);
    this.vp = new Viewport(this.cv, { minScale: 0.05, maxScale: 60, onChange: () => this.requestDraw() });
    this.cv.addEventListener('mousedown', (e) => this.onDown(e));
    this.cv.addEventListener('mousemove', (e) => this.onMove(e));
    this.cv.addEventListener('dblclick', (e) => this.onDbl(e));
    this.cv.addEventListener('contextmenu', (e) => this.onContext(e));
    this.cv.addEventListener('mouseleave', () => { this.hover = null; this.requestDraw(); });
    this.ro = new ResizeObserver(() => { this.requestDraw(); if (!this.fitted) { this.fitted = true; this.fit(); } });
    this.ro.observe(stage);
    this.invalidate();
  }
  unmount() { if (this.ro) this.ro.disconnect(); }
  focus() { if (this.cv) this.cv.focus(); }
  requestDraw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = null; this.draw(); });
  }
  invalidate() { this.junctions = null; this.conn = null; this.requestDraw(); }
  connectivity() {
    if (this.kind !== 'schematic') return null;
    if (!this.conn) { try { this.conn = Conn.extract(this.ws, this.data); } catch (e) { console.error(e); this.conn = null; } }
    return this.conn;
  }

  symbolOf(inst) {
    const k = inst.lib + '/' + inst.cell + '/' + (inst.view || 'symbol');
    if (!this.symCache.has(k)) this.symCache.set(k, this.ws.symbol(inst.lib, inst.cell, inst.view || 'symbol'));
    return this.symCache.get(k);
  }
  refreshSymbols() { this.symCache.clear(); this.invalidate(); }

  // ------------------------------------------------------------ geometry of objects
  instT(i) { return { o: i.orient || 'R0', x: i.x, y: i.y }; }
  bboxOf(kind, o) {
    if (kind === 'inst') {
      const sym = this.symbolOf(o);
      const b = sym ? sym.bbox : [-10, -10, 10, 10];
      return Geom.bboxTx(this.instT(o), b);
    }
    if (kind === 'wire') { const b = Geom.bboxEmpty(); for (const [x, y] of o.pts) Geom.bboxAdd(b, x, y); return b; }
    if (kind === 'pin') {
      if (this.kind === 'symbol') return [o.x - 3, o.y - 3, o.x + 3, o.y + 3];
      const pts = (PORT_SHAPES[o.dir] || PORT_SHAPES.inout).map(([x, y]) => Geom.tx({ o: o.orient || 'R0', x: o.x, y: o.y }, x, y));
      const b = Geom.bboxEmpty(); for (const [x, y] of pts) Geom.bboxAdd(b, x, y);
      const w = o.name.length * 5.5 + 6;
      const [dx] = Geom.apply(o.orient || 'R0', o.dir === 'in' ? -1 : 1, 0);
      if (dx < 0) b[0] -= w; else if (dx > 0) b[2] += w;
      return b;
    }
    if (kind === 'label') { const w = (o.text || '').length * 5 + 4; return o.anchor === 'end' ? [o.x - w, o.y - 2, o.x + 2, o.y + 9] : [o.x - 2, o.y - 2, o.x + w, o.y + 9]; }
    if (kind === 'note') { const s = o.size || 8; const w = (o.text || '').split('\n').reduce((m, l) => Math.max(m, l.length), 1) * s * 0.55; const n = (o.text || '').split('\n').length; return [o.x, o.y - n * s * 1.25 + s, o.x + w, o.y + s * 0.6]; }
    if (kind === 'shape') {
      if (o.t === 'line' || o.t === 'poly') { const b = Geom.bboxEmpty(); for (const [x, y] of o.pts) Geom.bboxAdd(b, x, y); return b; }
      if (o.t === 'rect') return Geom.normRect(...o.b);
      if (o.t === 'circle') return [o.c[0] - o.r, o.c[1] - o.r, o.c[0] + o.r, o.c[1] + o.r];
      if (o.t === 'text') { const w = (o.text || '').length * (o.size || 7) * 0.55; const a = o.anchor || 'middle'; const x0 = a === 'start' ? o.x : a === 'end' ? o.x - w : o.x - w / 2; return [x0, o.y - 4, x0 + w, o.y + 4]; }
    }
    if (kind === 'slabel') return [o.x - 2, o.y - 5, o.x + 40, o.y + 5];
    return [0, 0, 0, 0];
  }
  // all objects as [kind, obj]
  objects() {
    const d = this.data;
    if (this.kind === 'schematic') {
      return [...d.instances.map((o) => ['inst', o]), ...d.wires.map((o) => ['wire', o]), ...d.pins.map((o) => ['pin', o]), ...d.labels.map((o) => ['label', o]), ...d.notes.map((o) => ['note', o])];
    }
    return [...d.shapes.map((o) => ['shape', o]), ...d.pins.map((o) => ['pin', o]), ...d.labels.map((o) => ['slabel', o])];
  }
  objById(id) { return this.objects().find(([, o]) => o.id === id) || null; }
  listOf(kind) {
    const d = this.data;
    return { inst: d.instances, wire: d.wires, pin: d.pins, label: d.labels, note: d.notes, shape: d.shapes, slabel: d.labels }[kind];
  }

  hitTest(x, y) {
    const tol = 6 / this.vp.scale;
    let best = null, bestScore = Infinity;
    for (const [kind, o] of this.objects()) {
      let score = Infinity;
      if (kind === 'wire') {
        for (let i = 1; i < o.pts.length; i++) {
          const d = Geom.segDist(x, y, o.pts[i - 1][0], o.pts[i - 1][1], o.pts[i][0], o.pts[i][1]);
          if (d <= tol) score = Math.min(score, d);
        }
      } else if (kind === 'shape' && (o.t === 'line' || o.t === 'poly')) {
        const pts = o.t === 'poly' ? [...o.pts, o.pts[0]] : o.pts;
        for (let i = 1; i < pts.length; i++) {
          const d = Geom.segDist(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
          if (d <= tol) score = Math.min(score, d);
        }
      } else if (kind === 'shape' && o.t === 'rect' && !o.fill) {
        const [x1, y1, x2, y2] = Geom.normRect(...o.b);
        const d = Math.min(Geom.segDist(x, y, x1, y1, x2, y1), Geom.segDist(x, y, x2, y1, x2, y2), Geom.segDist(x, y, x2, y2, x1, y2), Geom.segDist(x, y, x1, y2, x1, y1));
        if (d <= tol) score = d;
      } else if (kind === 'shape' && o.t === 'circle') {
        const d = Math.abs(Math.hypot(x - o.c[0], y - o.c[1]) - o.r);
        if (d <= tol) score = d;
      } else {
        const b = this.bboxOf(kind, o);
        if (Geom.bboxHit(b, x, y, tol)) {
          const area = (b[2] - b[0]) * (b[3] - b[1]);
          score = tol + Math.sqrt(Math.max(area, 1)) * 0.01 + (kind === 'inst' ? 1 : 0);
        }
      }
      if (score < bestScore) { bestScore = score; best = { kind, o }; }
    }
    return best;
  }

  // connection points (for wire endpoints): instance pins, ports, wire vertices
  connPoints() {
    const pts = [];
    if (this.kind !== 'schematic') return pts;
    for (const i of this.data.instances) {
      const sym = this.symbolOf(i);
      if (!sym) continue;
      for (const p of sym.pins) pts.push(Geom.tx(this.instT(i), p.x, p.y).map(Math.round));
    }
    for (const p of this.data.pins) pts.push([p.x, p.y]);
    for (const w of this.data.wires) for (const p of w.pts) pts.push(p);
    return pts;
  }
  isConnPoint(x, y) {
    if (this.connPoints().some(([a, b]) => a === x && b === y)) return true;
    return this.data.wires.some((w) => w.pts.some((p, i) => i > 0 && Geom.onSeg(x, y, w.pts[i - 1][0], w.pts[i - 1][1], p[0], p[1], 0.01)));
  }

  // ------------------------------------------------------------ editing primitives
  snapshot() { return JSON.stringify(this.data); }
  change(fn, { keepSel = true } = {}) {
    if (this.readOnly) { toast('This cellview is read-only', 'warn'); return false; }
    const before = this.snapshot();
    fn();
    const after = this.snapshot();
    if (before === after) return false;
    this.undoStack.push(before);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
    this.setDirty(true);
    if (!keepSel) this.sel.clear();
    this.invalidate();
    this.shell.refreshInspector();
    return true;
  }
  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(this.snapshot());
    this.data = JSON.parse(this.undoStack.pop());
    this.cleanSel(); this.setDirty(true); this.invalidate(); this.shell.refreshInspector();
  }
  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(this.snapshot());
    this.data = JSON.parse(this.redoStack.pop());
    this.cleanSel(); this.setDirty(true); this.invalidate(); this.shell.refreshInspector();
  }
  cleanSel() { const ids = new Set(this.objects().map(([, o]) => o.id)); for (const id of [...this.sel]) if (!ids.has(id)) this.sel.delete(id); }
  setDirty(v) { if (this.dirty !== v) { this.dirty = v; this.shell.updateTabs(); } }

  snap(v, g = GRID) { return Math.round(v / g) * g; }
  snapPt([x, y], g = GRID) { return [this.snap(x, g), this.snap(y, g)]; }

  nextName(prefix) {
    let n = 0;
    const re = new RegExp('^' + prefix + '(\\d+)$');
    for (const i of this.data.instances) { const m = re.exec(i.name); if (m) n = Math.max(n, +m[1] + 1); }
    return prefix + n;
  }
  prefixFor(lib, cell) {
    const d = Tech.device(lib, cell);
    if (d) return d.prefix || (cell === 'gnd' ? 'gnd' : cell === 'vdd' ? 'vdd' : 'nc');
    return 'I';
  }

  selected() { return this.objects().filter(([, o]) => this.sel.has(o.id)); }
  selectOnly(ids) { this.sel = new Set(ids); this.requestDraw(); this.shell.refreshInspector(); }

  deleteSel() {
    if (!this.sel.size) return;
    this.change(() => {
      for (const k of ['instances', 'wires', 'pins', 'labels', 'notes', 'shapes']) if (this.data[k]) this.data[k] = this.data[k].filter((o) => !this.sel.has(o.id));
    }, { keepSel: false });
  }

  moveObjects(objs, dx, dy, stretch = true) { this.xformObjects(objs, 'R0', [0, 0], dx, dy, stretch); }

  // Rigid transform of objects: orientation op about ref, then a shift by (dx, dy). In schematics the
  // connections follow (stretch):
  //   - a wire with one end on moved geometry gets its end segment moved with it; when that would take the
  //     wire away from something attached to it (a T junction, a label, a pin), it keeps its shape and gets
  //     a jog to the new place instead;
  //   - a wire with both ends on moved geometry moves along (and so do wires hanging on it);
  //   - labels on moved pins and wires move with them;
  //   - a pin or port that touched a moved pin directly is joined to it by a new wire.
  xformObjects(objs, op, ref, dx, dy, stretch = true) {
    const tf = (x, y) => { const [a, b] = Geom.apply(op, x - ref[0], y - ref[1]); return [Math.round(a + ref[0] + dx), Math.round(b + ref[1] + dy)]; };
    const plan = stretch && this.kind === 'schematic' ? this.stretchPlan(objs) : null;
    for (const [kind, o] of objs) {
      if (kind === 'inst' || (kind === 'pin' && this.kind === 'schematic')) { [o.x, o.y] = tf(o.x, o.y); if (op !== 'R0') o.orient = Geom.compose(op, o.orient || 'R0'); }
      else if (o.pts) o.pts = o.pts.map(([x, y]) => tf(x, y));
      else if (kind === 'shape' && o.t === 'rect') { const a = tf(o.b[0], o.b[1]), b = tf(o.b[2], o.b[3]); o.b = Geom.normRect(a[0], a[1], b[0], b[1]); }
      else if (kind === 'shape' && o.t === 'circle') o.c = tf(o.c[0], o.c[1]);
      else [o.x, o.y] = tf(o.x, o.y);
    }
    if (plan) this.applyStretch(plan, tf);
  }

  // what follows a move, from the geometry before it
  stretchPlan(objs) {
    const d = this.data;
    const moved = new Set(objs.map(([, o]) => o.id));
    const key = (p) => p[0] + ',' + p[1];
    const pinPts = (inst) => { const sym = this.symbolOf(inst); return sym ? sym.pins.map((p) => Geom.tx(this.instT(inst), p.x, p.y).map(Math.round)) : []; };
    const movedPts = new Map(), movedSegs = [];
    const addWire = (w) => { for (const p of w.pts) movedPts.set(key(p), p); for (let i = 1; i < w.pts.length; i++) movedSegs.push([w.pts[i - 1], w.pts[i]]); };
    for (const [kind, o] of objs) {
      if (kind === 'inst') for (const p of pinPts(o)) movedPts.set(key(p), p);
      else if (kind === 'pin') movedPts.set(key([o.x, o.y]), [o.x, o.y]);
      else if (kind === 'wire') addWire(o);
    }
    const onMoved = (p) => movedPts.has(key(p)) || movedSegs.some(([a, b]) => Geom.onSeg(p[0], p[1], a[0], a[1], b[0], b[1], 0.01));
    // wires attached at both ends move along; repeat, since a wire can hang on such a wire
    const rigid = new Set();
    for (let more = true; more;) {
      more = false;
      for (const w of d.wires) {
        if (moved.has(w.id) || rigid.has(w.id) || !onMoved(w.pts[0]) || !onMoved(w.pts[w.pts.length - 1])) continue;
        rigid.add(w.id); addWire(w); more = true;
      }
    }
    const ends = [];
    for (const w of d.wires) {
      if (moved.has(w.id) || rigid.has(w.id)) continue;
      const n = w.pts.length;
      if (onMoved(w.pts[0])) ends.push({ w, e: 0 }); else if (onMoved(w.pts[n - 1])) ends.push({ w, e: n - 1 });
    }
    // connection points that stay in place
    const fixed = [];
    for (const i of d.instances) if (!moved.has(i.id)) for (const p of pinPts(i)) if (!onMoved(p)) fixed.push({ p, owner: i.id });
    for (const p of d.pins) if (!moved.has(p.id) && !onMoved([p.x, p.y])) fixed.push({ p: [p.x, p.y], owner: p.id });
    for (const l of d.labels) if (!moved.has(l.id) && !onMoved([l.x, l.y])) fixed.push({ p: [l.x, l.y], owner: l.id });
    for (const w of d.wires) if (!moved.has(w.id) && !rigid.has(w.id)) for (const p of w.pts) if (!onMoved(p)) fixed.push({ p, owner: w.id });
    const labels = d.labels.filter((l) => !moved.has(l.id) && onMoved([l.x, l.y]));
    // connection points that move (their new places are obstacles for the reshaped wires)
    const moving = [...movedPts.values()];
    for (const l of labels) moving.push([l.x, l.y]);
    // moved pins and wire ends that something staying put touches directly (not through a wire end)
    const cand = new Map();
    for (const [kind, o] of objs) {
      if (kind === 'inst') for (const p of pinPts(o)) cand.set(key(p), p);
      else if (kind === 'pin') cand.set(key([o.x, o.y]), [o.x, o.y]);
      else if (kind === 'wire') for (const p of [o.pts[0], o.pts[o.pts.length - 1]]) cand.set(key(p), p);
    }
    const same = (a, b) => a[0] === b[0] && a[1] === b[1];
    const contacts = [];
    for (const p of cand.values()) {
      const touch = d.instances.some((i) => !moved.has(i.id) && pinPts(i).some((q) => same(q, p)))
        || d.pins.some((q) => !moved.has(q.id) && q.x === p[0] && q.y === p[1])
        || d.wires.some((w) => !moved.has(w.id) && !rigid.has(w.id) && !same(w.pts[0], p) && !same(w.pts[w.pts.length - 1], p) && onPolyline(p, w.pts));
      if (touch) contacts.push(p);
    }
    return { rigid, ends, fixed, labels, contacts, moving };
  }

  applyStretch(plan, tf) {
    const d = this.data;
    const same = (a, b) => a[0] === b[0] && a[1] === b[1];
    for (const w of d.wires) if (plan.rigid.has(w.id)) w.pts = w.pts.map(([x, y]) => tf(x, y));
    for (const l of plan.labels) [l.x, l.y] = tf(l.x, l.y);
    const movingNew = plan.moving.map(([x, y]) => tf(x, y));
    // the first shape that stays on everything attached to the wire and touches nothing new
    const choose = (cands, old, q, owner) => {
      const keep = plan.fixed.filter((f) => f.owner !== owner && onPolyline(f.p, old));
      const others = plan.fixed.filter((f) => f.owner !== owner && !onPolyline(f.p, old));
      const keeps = (pts) => keep.every((f) => onPolyline(f.p, pts));
      const clean = (pts) => !others.some((f) => onPolyline(f.p, pts)) && !movingNew.some((p) => !same(p, q) && onPolyline(p, pts) && !onPolyline(p, old));
      return cands.find((c) => keeps(c) && clean(c)) || cands.find(keeps) || cands[0];
    };
    for (const { w, e } of plan.ends) {
      const old = w.pts.map((p) => [...p]);
      const q = tf(old[e][0], old[e][1]);
      if (same(q, old[e])) continue;
      const keepPts = plan.fixed.filter((f) => f.owner !== w.id && onPolyline(f.p, old)).map((f) => f.p);
      w.pts = choose([stretchNeat(old, e, q), stretchTrim(old, e, q, keepPts, false), stretchTrim(old, e, q, keepPts, true),
        stretchJog(old, e, q, false), stretchJog(old, e, q, true), stretchNeat(old, e, q, true)], old, q, w.id);
    }
    for (const p of plan.contacts) {
      const q = tf(p[0], p[1]);
      if (same(q, p)) continue;
      const a = simplifyPts([p, [q[0], p[1]], q]), b = simplifyPts([p, [p[0], q[1]], q]);
      const pts = choose([a, b], [p], q, null);
      if (pts.length >= 2) d.wires.push({ id: uid('w'), pts });
    }
  }

  rotateSel(op) {
    const objs = this.selected();
    if (!objs.length) return;
    const b = Geom.bboxEmpty();
    for (const [k, o] of objs) { const bb = this.bboxOf(k, o); Geom.bboxAdd(b, bb[0], bb[1]); Geom.bboxAdd(b, bb[2], bb[3]); }
    const cx = this.snap((b[0] + b[2]) / 2), cy = this.snap((b[1] + b[3]) / 2);
    this.change(() => this.xformObjects(this.selected(), op, [cx, cy], 0, 0, true));
  }
  // new orientation of an instance (or schematic pin) about its origin, the wires following
  setOrient(o, orient) {
    const op = Geom.compose(orient, Geom.inverse(o.orient || 'R0'));
    const kind = this.data.instances.includes(o) ? 'inst' : 'pin';
    this.xformObjects([[kind, o]], op, [o.x, o.y], 0, 0, true);
    o.orient = orient;
  }

  // ------------------------------------------------------------ tools and mouse
  setTool(t, opts = {}) {
    if (this.readOnly && t !== 'select') { toast('Read-only cellview', 'warn'); return; }
    this.tool = t;
    this.draft = null;
    this.toolOpts = opts;
    const hints = {
      select: '', wire: 'Click to start the wire, click for corners, click a pin or wire (or double-click) to end. / changes the corner direction. Esc ends.',
      inst: 'Click to place. r rotates, Shift+X / Shift+Y mirror. Esc ends.', pin: 'Click to place the pin. r rotates. Esc ends.',
      label: 'Click on a wire or pin to name its net. Esc ends.', note: 'Click to place the note.', move: 'Click to drop. r rotates.', copy: 'Click to place the copy.',
      line: 'Click points, double-click to end.', rect: 'Drag a rectangle.', circle: 'Drag from the center.', text: 'Click to place the text.', spin: 'Click to place the symbol pin.',
    };
    this.hint.textContent = hints[t] || '';
    this.hint.classList.toggle('hidden', !hints[t]);
    this.shell.updateToolbar();
    this.requestDraw();
  }

  onDown(e) {
    this.cv.focus();
    if (e.button !== 0) return;
    const [wx, wy] = this.vp.worldOf(e);
    const g = this.kind === 'symbol' ? 5 : GRID;
    const p = this.snapPt([wx, wy], g);
    const t = this.tool;
    if (t === 'select') return this.selectDown(e, wx, wy, p);
    if (t === 'wire') return this.wireClick(p, e.detail >= 2);
    if (t === 'inst' || t === 'pin' || t === 'move' || t === 'copy' || t === 'spin') return this.dropGhost(p);
    if (t === 'label') return this.placeLabel(p);
    if (t === 'note' || t === 'text') return this.placeText(p);
    if (t === 'line') return this.lineClick(p, e.detail >= 2);
    if (t === 'rect' || t === 'circle') return this.shapeDrag(e, p);
    return null;
  }

  selectDown(e, wx, wy, p) {
    const hit = this.hitTest(wx, wy);
    if (hit && !this.readOnly) {
      if (e.shiftKey || e.ctrlKey) { if (this.sel.has(hit.o.id)) this.sel.delete(hit.o.id); else this.sel.add(hit.o.id); this.shell.refreshInspector(); this.requestDraw(); return; }
      if (!this.sel.has(hit.o.id)) this.selectOnly([hit.o.id]);
      // drag to move
      const start = p;
      const objs = this.selected();
      const before = this.snapshot();
      const orig = deepCopy(this.data);
      let moved = false;
      const g = this.kind === 'symbol' ? 5 : GRID;
      const move = (ev) => {
        const q = this.snapPt(this.vp.worldOf(ev), g);
        const dx = q[0] - start[0], dy = q[1] - start[1];
        if (!moved && Math.abs(dx) + Math.abs(dy) === 0) return;
        moved = true;
        this.data = deepCopy(orig);
        const cur = this.objects().filter(([, o]) => this.sel.has(o.id));
        this.moveObjects(cur, dx, dy, !ev.altKey);
        this.invalidate();
      };
      const up = () => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        if (moved && this.snapshot() !== before) { this.undoStack.push(before); this.redoStack = []; this.setDirty(true); this.invalidate(); this.shell.refreshInspector(); }
      };
      void objs;
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      return;
    }
    if (hit && this.readOnly) { this.selectOnly([hit.o.id]); return; }
    // rubber band
    const [sx0, sy0] = this.vp.eventPos(e);
    if (!e.shiftKey) { this.sel.clear(); this.shell.refreshInspector(); }
    const move = (ev) => { const [sx, sy] = this.vp.eventPos(ev); this.band = [sx0, sy0, sx, sy]; this.requestDraw(); };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      if (this.band) {
        const [a, b, c, d] = this.band;
        const [x1, y1] = this.vp.toWorld(Math.min(a, c), Math.max(b, d)), [x2, y2] = this.vp.toWorld(Math.max(a, c), Math.min(b, d));
        const box = [x1, y1, x2, y2];
        const crossing = c < a;   // right-to-left selects what the box touches
        for (const [k, o] of this.objects()) {
          const bb = this.bboxOf(k, o);
          if (crossing ? Geom.bboxOverlap(bb, box) : Geom.bboxInside(bb, box)) this.sel.add(o.id);
        }
        this.band = null;
        this.shell.refreshInspector();
      }
      this.requestDraw();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    void p;
  }

  onMove(e) {
    const [wx, wy] = this.vp.worldOf(e);
    const g = this.kind === 'symbol' ? 5 : GRID;
    this.cursor = this.snapPt([wx, wy], g);
    this.rawCursor = [wx, wy];
    if (this.tool === 'select') {
      const hit = this.hitTest(wx, wy);
      const id = hit ? hit.o.id : null;
      if (id !== this.hover) { this.hover = id; this.requestDraw(); }
    } else this.requestDraw();
    this.shell.setStatus('xy', `x ${this.cursor[0] / GRID}  y ${this.cursor[1] / GRID}`);
  }

  onDbl(e) {
    if (this.tool !== 'select') return;
    const [wx, wy] = this.vp.worldOf(e);
    const hit = this.hitTest(wx, wy);
    if (!hit) return;
    if (hit.kind === 'wire' && this.kind === 'schematic') {
      const c = this.connectivity();
      const net = c && c.netOfPoint(hit.o.pts[0][0], hit.o.pts[0][1]);
      this.highlightNet = this.highlightNet === net ? null : net;
      if (net) this.shell.setStatus('msg', `net ${net}`);
      this.requestDraw();
    } else if (hit.kind === 'inst') this.properties();
    else this.properties();
  }

  onContext(e) {
    e.preventDefault();
    const [wx, wy] = this.vp.worldOf(e);
    if (this.tool === 'wire' && this.draft) { this.finishWire(); return; }
    if (this.tool === 'line' && this.draft) { this.finishLine(); return; }
    if (this.tool !== 'select') { this.setTool('select'); return; }
    const hit = this.hitTest(wx, wy);
    if (hit && !this.sel.has(hit.o.id)) this.selectOnly([hit.o.id]);
    const one = this.selected();
    const inst = one.length === 1 && one[0][0] === 'inst' ? one[0][1] : null;
    Menus.popup([
      inst && !Tech.device(inst.lib, inst.cell) ? { label: 'Descend (e)', action: () => this.descend() } : null,
      { label: 'Properties… (q)', enabled: one.length > 0, action: () => this.properties() },
      { type: 'separator' },
      { label: 'Move (m)', enabled: one.length > 0 && !this.readOnly, action: () => this.startMove(false) },
      { label: 'Copy (c)', enabled: one.length > 0 && !this.readOnly, action: () => this.startMove(true) },
      { label: 'Rotate (r)', enabled: one.length > 0 && !this.readOnly, action: () => this.rotateSel('R90') },
      { label: 'Mirror Horizontally (Shift+X)', enabled: one.length > 0 && !this.readOnly, action: () => this.rotateSel('MY') },
      { label: 'Mirror Vertically (Shift+Y)', enabled: one.length > 0 && !this.readOnly, action: () => this.rotateSel('MX') },
      { label: 'Delete', enabled: one.length > 0 && !this.readOnly, action: () => this.deleteSel() },
      { type: 'separator' },
      { label: 'Fit (f)', action: () => this.fit() },
    ], e);
  }

  // wires
  wireClick(p, dbl) {
    if (!this.draft) { this.draft = { pts: [p], hv: true }; this.requestDraw(); return; }
    const pts = this.wirePreview(p);
    this.draft.pts = pts;
    const n = pts.length;
    const endsOnConn = n >= 2 && this.isConnPoint(p[0], p[1]);
    if (dbl || endsOnConn) this.finishWire();
    else this.requestDraw();
  }
  wirePreview(p) {
    const pts = this.draft.pts.slice();
    const last = pts[pts.length - 1];
    if (last[0] !== p[0] && last[1] !== p[1]) pts.push(this.draft.hv ? [p[0], last[1]] : [last[0], p[1]]);
    if (last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
    return pts;
  }
  finishWire() {
    const pts = simplifyPts(this.draft ? this.draft.pts : []);
    this.draft = null;
    if (pts.length >= 2) this.change(() => this.data.wires.push({ id: uid('w'), pts }));
    this.requestDraw();
  }

  // ghost placement for instances, pins, move and copy
  startPlace(inst) {
    this.setTool('inst');
    this.ghost = { kind: 'inst', obj: inst };
  }
  startPin(names, dir) {
    this.setTool('pin');
    this.pinQueue = names.slice();
    this.ghost = { kind: 'pin', obj: { name: this.pinQueue[0], dir, x: 0, y: 0, orient: dir === 'out' ? 'R0' : 'R0' } };
  }
  startSymPin(names, dir) {
    this.setTool('spin');
    this.pinQueue = names.slice();
    this.ghost = { kind: 'spin', obj: { name: this.pinQueue[0], dir, x: 0, y: 0 } };
  }
  startMove(copy) {
    const objs = this.selected();
    if (!objs.length) { toast('Select something first'); return; }
    const b = Geom.bboxEmpty();
    for (const [k, o] of objs) { const bb = this.bboxOf(k, o); Geom.bboxAdd(b, bb[0], bb[1]); Geom.bboxAdd(b, bb[2], bb[3]); }
    this.setTool(copy ? 'copy' : 'move');
    this.ghost = { kind: 'group', objs: deepCopy(objs), ref: this.snapPt([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]), orient: 'R0' };
  }
  dropGhost(p) {
    const g = this.ghost;
    if (!g) return;
    if (g.kind === 'inst') {
      const inst = { ...deepCopy(g.obj), id: uid('i'), x: p[0], y: p[1] };
      this.change(() => this.data.instances.push(inst));
      g.obj.name = this.nextName(this.prefixFor(g.obj.lib, g.obj.cell));
    } else if (g.kind === 'pin') {
      const pin = { ...deepCopy(g.obj), id: uid('p'), x: p[0], y: p[1] };
      if (this.data.pins.some((q) => q.name === pin.name)) { toast(`pin ${pin.name} exists`, 'warn'); }
      else this.change(() => this.data.pins.push(pin));
      this.pinQueue.shift();
      if (!this.pinQueue.length) { this.ghost = null; this.setTool('select'); return; }
      g.obj.name = this.pinQueue[0];
    } else if (g.kind === 'spin') {
      const pin = { ...deepCopy(g.obj), id: uid('p'), x: p[0], y: p[1] };
      this.change(() => this.data.pins.push(pin));
      this.pinQueue.shift();
      if (!this.pinQueue.length) { this.ghost = null; this.setTool('select'); return; }
      g.obj.name = this.pinQueue[0];
    } else if (g.kind === 'group') {
      const copy = this.tool === 'copy';
      const dx = p[0] - g.ref[0], dy = p[1] - g.ref[1];
      this.change(() => {
        let objs;
        if (copy) {
          objs = deepCopy(g.objs);
          for (const [k, o] of objs) {
            o.id = uid(k[0]);
            if (k === 'inst') o.name = this.nextName(this.prefixFor(o.lib, o.cell));
            this.listOf(k).push(o);
          }
        } else objs = this.objects().filter(([, o]) => this.sel.has(o.id));
        // rotation about the reference point and the shift in one transform, so the wires follow both
        this.xformObjects(objs, g.orient || 'R0', g.ref, dx, dy, !copy);
        this.sel = new Set(objs.map(([, o]) => o.id));
      });
      if (!copy) { this.ghost = null; this.setTool('select'); }
    }
    this.requestDraw();
  }
  orientGroup(objs, op, ref) {
    const tf = (x, y) => { const [a, c] = Geom.apply(op, x - ref[0], y - ref[1]); return [Math.round(a + ref[0]), Math.round(c + ref[1])]; };
    for (const [kind, o] of objs) {
      if (kind === 'inst' || kind === 'pin') { [o.x, o.y] = tf(o.x, o.y); if (kind === 'inst' || this.kind === 'schematic') o.orient = Geom.compose(op, o.orient || 'R0'); }
      else if (o.pts) o.pts = o.pts.map(([x, y]) => tf(x, y));
      else if (o.b) { const a = tf(o.b[0], o.b[1]), c = tf(o.b[2], o.b[3]); o.b = Geom.normRect(a[0], a[1], c[0], c[1]); }
      else if (o.c) o.c = tf(o.c[0], o.c[1]);
      else [o.x, o.y] = tf(o.x, o.y);
    }
  }
  ghostRotate(op) {
    const g = this.ghost;
    if (!g) return false;
    if (g.kind === 'group') g.orient = Geom.compose(op, g.orient);
    else if (g.obj) g.obj.orient = Geom.compose(op, g.obj.orient || 'R0');
    this.requestDraw();
    return true;
  }

  async placeLabel(p) {
    const q = this.toolOpts.queue || [];
    if (!q.length) { this.setTool('select'); return; }
    const text = q[0];
    this.change(() => this.data.labels.push({ id: uid('l'), text, x: p[0], y: p[1] }));
    q.shift();
    if (!q.length) this.setTool('select'); else this.hint.textContent = `Click to place label "${q[0]}"`;
  }
  async placeText(p) {
    const t = this.toolOpts.text;
    if (!t) { this.setTool('select'); return; }
    if (this.kind === 'schematic') this.change(() => this.data.notes.push({ id: uid('n'), text: t, x: p[0], y: p[1], size: this.toolOpts.size || 8 }));
    else this.change(() => this.data.shapes.push({ id: uid('s'), t: 'text', text: t, x: p[0], y: p[1], size: 7, anchor: 'start' }));
    this.setTool('select');
  }
  lineClick(p, dbl) {
    if (!this.draft) { this.draft = { pts: [p] }; return; }
    const last = this.draft.pts[this.draft.pts.length - 1];
    if (last[0] !== p[0] || last[1] !== p[1]) this.draft.pts.push(p);
    if (dbl) this.finishLine();
    this.requestDraw();
  }
  finishLine() {
    const pts = this.draft ? this.draft.pts : [];
    this.draft = null;
    if (pts.length >= 2) this.change(() => this.data.shapes.push({ id: uid('s'), t: 'line', pts }));
    this.requestDraw();
  }
  shapeDrag(e, p) {
    const t = this.tool;
    const move = (ev) => { this.draft = { t, a: p, b: this.snapPt(this.vp.worldOf(ev), 5) }; this.requestDraw(); };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      const d = this.draft; this.draft = null;
      if (!d) return;
      if (t === 'rect' && d.a[0] !== d.b[0] && d.a[1] !== d.b[1]) this.change(() => this.data.shapes.push({ id: uid('s'), t: 'rect', b: Geom.normRect(d.a[0], d.a[1], d.b[0], d.b[1]) }));
      if (t === 'circle') { const r = Math.round(Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1])); if (r > 0) this.change(() => this.data.shapes.push({ id: uid('s'), t: 'circle', c: d.a, r })); }
      this.requestDraw();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  // ------------------------------------------------------------ commands
  fit() {
    const b = Geom.bboxEmpty();
    for (const [k, o] of this.objects()) { const bb = this.bboxOf(k, o); Geom.bboxAdd(b, bb[0], bb[1]); Geom.bboxAdd(b, bb[2], bb[3]); }
    if (!Geom.bboxValid(b)) { this.vp.scale = 3; this.vp.centerOn(0, 0); return; }
    // room for parameter texts, which reach past the symbol outlines
    b[0] -= 20; b[2] += 50; b[1] -= 10; b[3] += 10;
    this.vp.fit(b, 50);
    if (this.vp.scale > 6) { const [cx, cy] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; this.vp.scale = 6; this.vp.centerOn(cx, cy); }
  }
  zoomTo(b) { this.vp.fit([b[0] - 40, b[1] - 40, b[2] + 40, b[3] + 40], 30); }

  async addInstance() {
    if (this.readOnly) return;
    const r = await this.shell.pickCell({ tech: this.tech, title: 'Add Instance', forSchematic: true });
    if (!r) return;
    const dev = Tech.device(r.lib, r.cell);
    const inst = { lib: r.lib, cell: r.cell, view: 'symbol', orient: 'R0', params: r.params || (dev ? Tech.defaultParams(dev) : {}), name: r.name || this.nextName(this.prefixFor(r.lib, r.cell)) };
    if (!this.ws.symbol(inst.lib, inst.cell)) { toast(`${r.lib} ${r.cell} has no symbol: create one first`, 'warn'); return; }
    this.startPlace(inst);
  }
  async addPin() {
    if (this.readOnly) return;
    const r = await formDialog(this.kind === 'symbol' ? 'Add Symbol Pin' : 'Add Pin', [
      { key: 'names', label: 'Names', value: '', placeholder: 'in out vdd vss (several, separated by spaces)', validate: (v) => (!v.trim() ? 'enter a name' : null) },
      { key: 'dir', label: 'Direction', type: 'select', value: 'in', options: [{ value: 'in', label: 'input' }, { value: 'out', label: 'output' }, { value: 'inout', label: 'inout' }] },
    ], { ok: 'Place' });
    if (!r) return;
    const names = r.names.split(/[\s,]+/).filter(Boolean);
    if (this.kind === 'symbol') this.startSymPin(names, r.dir); else this.startPin(names, r.dir);
  }
  async addLabel() {
    if (this.readOnly) return;
    const t = await promptText('Wire Name (net label)', '', { label: 'Names', msg: 'Several names separated by spaces are placed one after the other.' });
    if (!t) return;
    this.setTool('label', { queue: t.split(/\s+/).filter(Boolean) });
  }
  async addNote() {
    if (this.readOnly) return;
    const r = await formDialog(this.kind === 'symbol' ? 'Add Text' : 'Add Note', [{ key: 'text', label: 'Text', type: 'textarea', rows: 3, value: '' }], { ok: 'Place' });
    if (!r || !r.text.trim()) return;
    this.setTool(this.kind === 'symbol' ? 'text' : 'note', { text: r.text.trim() });
  }

  async properties() {
    const objs = this.selected();
    if (objs.length !== 1) { if (!objs.length) toast('Select one object'); return; }
    const [kind, o] = objs[0];
    if (kind === 'inst') {
      const dev = Tech.device(o.lib, o.cell);
      const fields = [{ key: 'name', label: 'Instance name', value: o.name }, { type: 'static', value: `${o.lib} / ${o.cell} / ${o.view}` }];
      if (dev) for (const p of dev.params || []) fields.push({ key: 'p_' + p.n, label: p.label || p.n, value: (o.params || {})[p.n] != null ? o.params[p.n] : p.def, mono: true });
      // parameters of a Verilog-A module: empty means the module default
      const cp = dev ? [] : this.ws.cellParams(o.lib, o.cell);
      for (const p of cp) fields.push({ key: 'p_' + p.n, label: p.kind === 'bridge' ? p.n.slice(3) + ' (bridge)' : p.n, value: (o.params || {})[p.n] != null ? o.params[p.n] : '', placeholder: p.def, mono: true });
      fields.push({ key: 'orient', label: 'Orientation', type: 'select', value: o.orient, options: Geom.NAMES });
      const r = await formDialog(`Properties: ${o.name}`, fields, { ok: 'Apply', width: 500 });
      if (!r) return;
      this.change(() => {
        o.name = r.name.trim() || o.name;
        if (r.orient !== o.orient) this.setOrient(o, r.orient);
        if (dev) for (const p of dev.params || []) o.params[p.n] = r['p_' + p.n];
        for (const p of cp) { const v = String(r['p_' + p.n] || '').trim(); if (v) o.params[p.n] = v; else delete o.params[p.n]; }
      });
    } else if (kind === 'pin') {
      const r = await formDialog('Pin', [{ key: 'name', label: 'Name', value: o.name }, { key: 'dir', label: 'Direction', type: 'select', value: o.dir, options: [{ value: 'in', label: 'input' }, { value: 'out', label: 'output' }, { value: 'inout', label: 'inout' }] }]);
      if (r) this.change(() => { o.name = r.name.trim() || o.name; o.dir = r.dir; });
    } else if (kind === 'label') {
      const t = await promptText('Net Label', o.text);
      if (t) this.change(() => { o.text = t.trim(); });
    } else if (kind === 'note' || (kind === 'shape' && o.t === 'text')) {
      const r = await formDialog('Text', [{ key: 'text', label: 'Text', type: 'textarea', rows: 3, value: o.text }, { key: 'size', label: 'Size', value: String(o.size || 8) }]);
      if (r) this.change(() => { o.text = r.text; o.size = parseFloat(r.size) || o.size; });
    }
  }

  descend() {
    const objs = this.selected();
    const inst = objs.length === 1 && objs[0][0] === 'inst' ? objs[0][1] : null;
    if (!inst) { toast('Select one cell instance'); return; }
    if (Tech.device(inst.lib, inst.cell)) { toast(`${inst.cell} is a primitive device`); return; }
    const views = this.ws.views(inst.lib, inst.cell);
    const v = views.find((x) => x.type === 'schematic') || views.find((x) => x.type === 'veriloga') || views.find((x) => x.type === 'verilog') || views.find((x) => x.type === 'layout') || views.find((x) => x.type === 'symbol');
    if (!v) { toast(`${inst.cell} has no views to open`); return; }
    this.shell.open(inst.lib, inst.cell, v.name, { parent: this.doc });
  }

  // auto symbol from the schematic pins
  async createSymbol() {
    if (this.kind !== 'schematic') return;
    const pins = this.data.pins.map((p) => ({ name: p.name, dir: p.dir || 'inout' }));
    if (!pins.length) { toast('The schematic has no pins', 'warn'); return; }
    const exists = this.ws.hasView(this.doc.lib, this.doc.cell, 'symbol');
    if (exists && !confirmBox(`Replace the symbol of ${this.doc.cell}?`, 'A new box symbol is generated from the schematic pins.', ['Replace', 'Cancel'])) return;
    const sym = Symbols.boxSymbol(pins, { title: this.doc.cell });
    const data = { shapes: sym.shapes.map((s) => ({ id: uid('s'), ...s })), pins: sym.pins.map((p) => ({ id: uid('p'), ...p })),
      labels: sym.labels.map((l) => ({ id: uid('b'), ...l, title: undefined })) };
    const e = this.ws.write(this.doc.lib, this.doc.cell, 'symbol', 'symbol', data);
    if (e) { toast(e, 'error'); return; }
    logMsg(`symbol of ${this.doc.lib} ${this.doc.cell} generated (${pins.length} pins)`, 'ok');
    toast('Symbol created', 'ok');
    this.shell.symbolsChanged();
  }

  checkSchematic() {
    const diags = [];
    if (this.kind === 'schematic') {
      this.conn = null;
      const c = this.connectivity();
      if (c) diags.push(...c.diagnostics);
      // symbol pins against schematic pins
      const sym = this.ws.hasView(this.doc.lib, this.doc.cell, 'symbol') ? this.ws.symbol(this.doc.lib, this.doc.cell) : null;
      if (sym) {
        const sp = new Set(sym.pins.map((p) => p.name)), cp = new Set(this.data.pins.map((p) => p.name));
        for (const n of sp) if (!cp.has(n)) diags.push({ kind: 'error', msg: `symbol pin ${n} has no schematic pin` });
        for (const n of cp) if (!sp.has(n)) diags.push({ kind: 'warning', msg: `schematic pin ${n} is not on the symbol (Create > Symbol from Schematic)` });
      }
      for (const i of this.data.instances) {
        const d = Tech.device(i.lib, i.cell);
        if (d && d.tech && this.tech && d.tech !== this.tech) diags.push({ kind: 'error', msg: `${i.name}: ${i.lib} belongs to ${d.tech}, this library to ${this.tech}`, ref: i.id });
        // values the device's layout generator cannot draw as given (IHP finger widths off the grid, varactor sizes)
        for (const m of Tech.checkParams(d, i.params)) diags.push({ kind: 'error', msg: `${i.name} (${i.cell}): ${m}`, ref: i.id });
        if (d && this.tech === 'sky130A' && d.tech === 'sky130A') {
          for (const k of ['w', 'l']) if (/u$/i.test(String((i.params || {})[k] || ''))) diags.push({ kind: 'warning', msg: `${i.name}: SKY130 ${k} is in µm without a suffix (${i.params[k]} means ${i.params[k]}×1e-6 µm)`, ref: i.id });
        }
      }
    } else {
      const names = new Set();
      for (const p of this.data.pins) { if (names.has(p.name)) diags.push({ kind: 'error', msg: `two pins are named ${p.name}`, ref: p.id }); names.add(p.name); if (p.x % 10 || p.y % 10) diags.push({ kind: 'warning', msg: `pin ${p.name} is off the 10-unit grid`, ref: p.id }); }
    }
    this.diagnostics = diags;
    this.shell.showProblems(this, diags);
    return diags;
  }

  async save() {
    if (this.readOnly) return true;
    const data = deepCopy(this.data);
    if (this.kind === 'symbol') Symbols.finish(data);
    const e = this.ws.write(this.doc.lib, this.doc.cell, this.doc.view, this.kind, data);
    if (e) { toast(e, 'error'); return false; }
    this.setDirty(false);
    if (this.kind === 'symbol') this.shell.symbolsChanged();
    return true;
  }
  async checkAndSave() {
    const d = this.checkSchematic();
    const ok = await this.save();
    const ne = d.filter((x) => x.kind === 'error').length, nw = d.filter((x) => x.kind === 'warning').length;
    if (ok) {
      this.shell.setStatus('msg', `saved: ${ne} errors, ${nw} warnings`);
      logMsg(`check and save ${this.doc.lib} ${this.doc.cell} ${this.doc.view}: ${ne} errors, ${nw} warnings`, ne ? 'error' : nw ? 'warn' : 'ok');
      toast(`Saved. ${ne} errors, ${nw} warnings`, ne ? 'error' : nw ? 'warn' : 'ok');
    }
  }

  copySel() {
    const objs = this.selected();
    if (!objs.length) return;
    this.shell.clipboard = { kind: this.kind, objs: deepCopy(objs) };
    toast(`${objs.length} objects copied`);
  }
  paste() {
    const c = this.shell.clipboard;
    if (!c || c.kind !== this.kind) return;
    const b = Geom.bboxEmpty();
    for (const [k, o] of c.objs) { const bb = this.bboxOf(k, o); Geom.bboxAdd(b, bb[0], bb[1]); Geom.bboxAdd(b, bb[2], bb[3]); }
    this.sel = new Set(c.objs.map(([, o]) => o.id));
    this.setTool('copy');
    this.ghost = { kind: 'group', objs: deepCopy(c.objs), ref: this.snapPt([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]), orient: 'R0' };
  }

  // ------------------------------------------------------------ keys
  onKey(e) {
    const k = keyName(e);
    const map = {
      Escape: () => {
        if (this.tool === 'wire' && this.draft) { this.finishWire(); return; }
        if (this.tool === 'line' && this.draft) { this.finishLine(); return; }
        if (this.tool !== 'select') { this.ghost = null; this.setTool('select'); return; }
        this.sel.clear(); this.highlightNet = null; this.shell.refreshInspector(); this.requestDraw();
      },
      Delete: () => this.deleteSel(), Backspace: () => this.deleteSel(),
      U: () => this.undo(), 'Ctrl+Z': () => this.undo(), 'Shift+U': () => this.redo(), 'Ctrl+Y': () => this.redo(), 'Ctrl+Shift+Z': () => this.redo(),
      F: () => this.fit(), Z: () => this.vp.zoomAt(1.6), 'Shift+Z': () => this.vp.zoomAt(1 / 1.6),
      Q: () => this.properties(), M: () => this.startMove(false), C: () => this.startMove(true),
      R: () => { if (!this.ghostRotate('R90')) this.rotateSel('R90'); },
      'Shift+X': () => { if (!this.ghostRotate('MY')) this.rotateSel('MY'); },
      'Shift+Y': () => { if (!this.ghostRotate('MX')) this.rotateSel('MX'); },
      'Ctrl+C': () => this.copySel(), 'Ctrl+V': () => this.paste(), 'Ctrl+A': () => this.selectOnly(this.objects().map(([, o]) => o.id)),
      'Ctrl+S': () => (this.kind === 'schematic' ? this.checkAndSave() : this.save().then((ok) => ok && toast('Saved', 'ok'))),
      ArrowLeft: () => this.vp.pan(80, 0), ArrowRight: () => this.vp.pan(-80, 0), ArrowUp: () => this.vp.pan(0, 80), ArrowDown: () => this.vp.pan(0, -80),
      '/': () => { if (this.draft && this.tool === 'wire') { this.draft.hv = !this.draft.hv; this.requestDraw(); } },
    };
    if (this.kind === 'schematic') Object.assign(map, {
      I: () => this.addInstance(), W: () => this.setTool('wire'), P: () => this.addPin(), L: () => this.addLabel(), N: () => this.addNote(),
      E: () => this.descend(), 'Ctrl+E': () => this.shell.returnUp(), X: () => this.checkAndSave(),
    });
    else Object.assign(map, {
      P: () => this.addPin(), L: () => this.setTool('line'), 'Shift+R': () => this.setTool('rect'), O: () => this.setTool('circle'), T: () => this.addNote(), 'Ctrl+E': () => this.shell.returnUp(),
    });
    const fn = map[k];
    if (fn) { e.preventDefault(); fn(); return true; }
    return false;
  }

  // ------------------------------------------------------------ drawing
  draw() {
    if (!this.cv || !this.cv.isConnected) return;
    const ctx = this.vp.prep();
    const v = this.vp.view;
    const col = drawColors();
    const W = this.vp.w, H = this.vp.h;
    ctx.fillStyle = col.bg;
    ctx.fillRect(0, 0, W, H);
    this.drawGrid(ctx, v, col);
    const selCol = col.select;
    const hl = this.highlightNet;
    const conn = hl || this.annot ? this.connectivity() : null;

    if (this.kind === 'schematic') {
      // wires
      ctx.lineCap = 'round';
      const lw = Math.max(1, Math.min(2.4, v.scale * 0.18));
      for (const w of this.data.wires) {
        const s = this.sel.has(w.id), hov = this.hover === w.id;
        const onNet = hl && conn && conn.netOfPoint(w.pts[0][0], w.pts[0][1]) === hl;
        ctx.strokeStyle = s ? selCol : onNet ? col.hilite : col.wire;
        ctx.lineWidth = s || onNet ? lw + 1.5 : hov ? lw + 1 : lw;
        Draw.path(ctx, v, Geom.T0, w.pts); ctx.stroke();
      }
      this.drawJunctions(ctx, v, col);
      // instances
      for (const i of this.data.instances) {
        const sym = this.symbolOf(i);
        const s = this.sel.has(i.id), hov = this.hover === i.id;
        if (!sym) {
          ctx.strokeStyle = col.pin; ctx.lineWidth = 1.5;
          const [x, y] = this.vp.toScreen(i.x, i.y);
          ctx.strokeRect(x - 10 * v.scale, y - 10 * v.scale, 20 * v.scale, 20 * v.scale);
          Draw.text(ctx, v, i.x, i.y, '?', 10, col.pin, 'middle');
          Draw.text(ctx, v, i.x, i.y - 16, `${i.cell}`, 6, col.pin, 'middle');
          continue;
        }
        Draw.symbol(ctx, v, sym, this.instT(i), {
          color: s ? selCol : col.symbol, pinColor: col.pin, nameColor: s ? selCol : col.instName, paramColor: col.param, textColor: s ? selCol : col.symbol,
          inst: i, lw: s || hov ? Math.max(1.5, Math.min(3.2, v.scale * 0.24)) : undefined,
        });
      }
      // ports
      for (const p of this.data.pins) this.drawPort(ctx, v, p, this.sel.has(p.id) ? selCol : this.hover === p.id ? col.hilite : col.port);
      // labels
      for (const l of this.data.labels) {
        const c = this.sel.has(l.id) ? selCol : this.hover === l.id ? col.hilite : col.label;
        const [x, y] = this.vp.toScreen(l.x, l.y);
        ctx.fillStyle = c; const r = Math.max(1.5, v.scale * 0.2); ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        // anchor 'end': the text runs to the left of the point (labels on the left side of a symbol)
        if (l.anchor === 'end') Draw.text(ctx, v, l.x - 2, l.y + 2, l.text, 7, c, 'end', 'bottom');
        else Draw.text(ctx, v, l.x + 2, l.y + 2, l.text, 7, c, 'start', 'bottom');
      }
      for (const n of this.data.notes) {
        const c = this.sel.has(n.id) ? selCol : this.hover === n.id ? col.hilite : col.note;
        (n.text || '').split('\n').forEach((line, k) => Draw.text(ctx, v, n.x, n.y - k * (n.size || 8) * 1.25, line, n.size || 8, c, 'start'));
      }
      if (this.annot && conn) this.drawAnnotations(ctx, v, col, conn);
    } else {
      // symbol view
      const tmpSym = { shapes: this.data.shapes, pins: [], labels: [] };
      for (const s of this.data.shapes) {
        const c = this.sel.has(s.id) ? selCol : this.hover === s.id ? col.hilite : col.symbol;
        Draw.symbol(ctx, v, { shapes: [s], pins: [], labels: [] }, Geom.T0, { color: c, showPins: false, lw: this.sel.has(s.id) ? 2.4 : undefined });
      }
      void tmpSym;
      for (const p of this.data.pins) {
        const c = this.sel.has(p.id) ? selCol : this.hover === p.id ? col.hilite : col.pin;
        const [x, y] = this.vp.toScreen(p.x, p.y);
        const r = Math.max(2.5, v.scale * 0.3);
        ctx.fillStyle = c; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        Draw.text(ctx, v, p.x + 3, p.y + 4, `${p.name} (${p.dir})`, 5.5, c, 'start', 'bottom');
      }
      for (const l of this.data.labels) {
        const c = this.sel.has(l.id) ? selCol : this.hover === l.id ? col.hilite : col.instName;
        const txt = l.kind === 'name' ? '[@instName]' : l.kind === 'cell' ? (l.title || this.doc.cell) : l.kind === 'params' ? '[@params]' : '[' + l.kind + ']';
        Draw.text(ctx, v, l.x, l.y, txt, 7, c, l.anchor || 'start');
      }
      // origin mark
      const [ox, oy] = this.vp.toScreen(0, 0);
      ctx.strokeStyle = col.dim; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(ox - 6, oy); ctx.lineTo(ox + 6, oy); ctx.moveTo(ox, oy - 6); ctx.lineTo(ox, oy + 6); ctx.stroke();
    }

    // tool previews
    this.drawPreview(ctx, v, col);
    if (this.band) {
      const [a, b, c, d] = this.band;
      ctx.fillStyle = col.rubber; ctx.strokeStyle = col.select; ctx.lineWidth = 1;
      if (c < a) ctx.setLineDash([4, 3]);
      ctx.fillRect(Math.min(a, c), Math.min(b, d), Math.abs(c - a), Math.abs(d - b));
      ctx.strokeRect(Math.min(a, c) + 0.5, Math.min(b, d) + 0.5, Math.abs(c - a), Math.abs(d - b));
      ctx.setLineDash([]);
    }
    this.vp.drawZoomBox(ctx, col.select);
    if (this.readOnly) Draw.text(ctx, { scale: 1, ox: 0, oy: 0 }, 10, -H + 14, 'read only', 11, col.dim, 'start');
  }

  drawGrid(ctx, v, col) {
    const step = GRID * v.scale;
    if (step < 5) return;
    const [x1, y1, x2, y2] = this.vp.visibleBox();
    ctx.fillStyle = col.grid;
    const major = 5;
    const sx0 = Math.floor(x1 / GRID), sx1 = Math.ceil(x2 / GRID), sy0 = Math.floor(y1 / GRID), sy1 = Math.ceil(y2 / GRID);
    if ((sx1 - sx0) * (sy1 - sy0) > 40000) return;
    for (let i = sx0; i <= sx1; i++) {
      for (let j = sy0; j <= sy1; j++) {
        const isMajor = i % major === 0 && j % major === 0;
        if (step < 9 && !isMajor) continue;
        const [x, y] = this.vp.toScreen(i * GRID, j * GRID);
        const r = isMajor ? 1.3 : 0.8;
        ctx.fillStyle = isMajor ? col.gridMajor : col.grid;
        ctx.fillRect(x - r / 2, y - r / 2, r, r);
      }
    }
  }

  drawPort(ctx, v, p, color) {
    const T = { o: p.orient || 'R0', x: p.x, y: p.y };
    const shape = PORT_SHAPES[p.dir] || PORT_SHAPES.inout;
    Draw.path(ctx, v, T, shape); ctx.closePath();
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, Math.min(2, v.scale * 0.15));
    ctx.globalAlpha = 0.18; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1; ctx.stroke();
    const out = p.dir !== 'in';
    const [tx, ty] = Geom.tx(T, out ? 24 : -24, 0);
    Draw.text(ctx, v, tx, ty, p.name, 7.5, color, Draw.anchorFor(T.o, out ? 'start' : 'end'));
  }

  drawJunctions(ctx, v, col) {
    if (!this.junctions) {
      const count = new Map();
      const inc = (x, y, n = 1) => { const k = x + ',' + y; count.set(k, (count.get(k) || 0) + n); };
      for (const w of this.data.wires) {
        w.pts.forEach((p, i) => inc(p[0], p[1], i === 0 || i === w.pts.length - 1 ? 1 : 2));
      }
      // ends on segment interiors (T junctions)
      for (const w of this.data.wires) {
        for (const end of [w.pts[0], w.pts[w.pts.length - 1]]) {
          for (const o of this.data.wires) {
            if (o === w) continue;
            for (let i = 1; i < o.pts.length; i++) {
              const a = o.pts[i - 1], b = o.pts[i];
              if ((end[0] === a[0] && end[1] === a[1]) || (end[0] === b[0] && end[1] === b[1])) continue;
              if (Geom.onSeg(end[0], end[1], a[0], a[1], b[0], b[1], 0.01)) inc(end[0], end[1], 2);
            }
          }
        }
      }
      this.junctions = [...count.entries()].filter(([, n]) => n >= 3).map(([k]) => k.split(',').map(Number));
    }
    ctx.fillStyle = col.junction;
    const r = Math.max(2, Math.min(5, v.scale * 0.35));
    for (const [x, y] of this.junctions) { const [a, b] = this.vp.toScreen(x, y); ctx.beginPath(); ctx.arc(a, b, r, 0, Math.PI * 2); ctx.fill(); }
  }

  drawAnnotations(ctx, v, col, conn) {
    for (const [name, net] of conn.nets) {
      const val = this.annot[Netlist.net(name).toLowerCase()];
      if (val == null || !net.points.length) continue;
      // label at the top-most wire point of the net
      let best = net.points[0];
      for (const p of net.points) if (p[1] > best[1]) best = p;
      // below and right of the point, clear of the net label drawn above it
      Draw.text(ctx, v, best[0] + 3, best[1] - 3, fmtV(val), 6.5, col.annot, 'start', 'top', Draw.MONO);
    }
  }

  drawPreview(ctx, v, col) {
    const c = this.cursor;
    if (this.tool === 'wire') {
      const [x, y] = this.vp.toScreen(c[0], c[1]);
      ctx.strokeStyle = col.select; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x - 7, y); ctx.lineTo(x + 7, y); ctx.moveTo(x, y - 7); ctx.lineTo(x, y + 7); ctx.stroke();
      if (this.draft) {
        ctx.strokeStyle = col.wire; ctx.lineWidth = Math.max(1, Math.min(2.4, v.scale * 0.18)); ctx.setLineDash([5, 3]);
        Draw.path(ctx, v, Geom.T0, this.wirePreview(c)); ctx.stroke(); ctx.setLineDash([]);
      }
    }
    if (this.tool === 'line' && this.draft) {
      ctx.strokeStyle = col.select; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]);
      Draw.path(ctx, v, Geom.T0, [...this.draft.pts, c]); ctx.stroke(); ctx.setLineDash([]);
    }
    if ((this.tool === 'rect' || this.tool === 'circle') && this.draft) {
      ctx.strokeStyle = col.select; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]);
      const d = this.draft;
      if (d.t === 'rect') { Draw.path(ctx, v, Geom.T0, [d.a, [d.b[0], d.a[1]], d.b, [d.a[0], d.b[1]], d.a]); ctx.stroke(); }
      else { const [x, y] = this.vp.toScreen(d.a[0], d.a[1]); ctx.beginPath(); ctx.arc(x, y, Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]) * v.scale, 0, Math.PI * 2); ctx.stroke(); }
      ctx.setLineDash([]);
    }
    const g = this.ghost;
    if (!g || !['inst', 'pin', 'move', 'copy', 'spin'].includes(this.tool)) return;
    ctx.globalAlpha = 0.75;
    if (g.kind === 'inst') {
      const sym = this.ws.symbol(g.obj.lib, g.obj.cell);
      if (sym) Draw.symbol(ctx, v, sym, { o: g.obj.orient || 'R0', x: c[0], y: c[1] }, { color: col.select, pinColor: col.pin, nameColor: col.select, paramColor: col.param, inst: g.obj });
    } else if (g.kind === 'pin') this.drawPort(ctx, v, { ...g.obj, x: c[0], y: c[1] }, col.select);
    else if (g.kind === 'spin') { const [x, y] = this.vp.toScreen(c[0], c[1]); ctx.fillStyle = col.select; ctx.fillRect(x - 3, y - 3, 6, 6); Draw.text(ctx, v, c[0] + 3, c[1] + 4, g.obj.name, 6, col.select, 'start', 'bottom'); }
    else if (g.kind === 'group') {
      const dx = c[0] - g.ref[0], dy = c[1] - g.ref[1];
      const objs = deepCopy(g.objs);
      if (g.orient !== 'R0') this.orientGroup(objs, g.orient, g.ref);
      for (const [k, o] of objs) {
        if (o.pts) o.pts = o.pts.map(([x, y]) => [x + dx, y + dy]); else if (o.b) o.b = [o.b[0] + dx, o.b[1] + dy, o.b[2] + dx, o.b[3] + dy]; else if (o.c) o.c = [o.c[0] + dx, o.c[1] + dy]; else { o.x += dx; o.y += dy; }
        if (k === 'inst') { const sym = this.symbolOf(o); if (sym) Draw.symbol(ctx, v, sym, this.instT(o), { color: col.select, inst: o }); }
        else if (k === 'wire' || (k === 'shape' && o.t === 'line')) { ctx.strokeStyle = col.select; ctx.lineWidth = 1.5; Draw.path(ctx, v, Geom.T0, o.pts); ctx.stroke(); }
        else if (k === 'shape') Draw.symbol(ctx, v, { shapes: [o], pins: [], labels: [] }, Geom.T0, { color: col.select, showPins: false });
        else if (k === 'pin' && this.kind === 'schematic') this.drawPort(ctx, v, o, col.select);
        else { const b = this.bboxOf(k, o); const [a, bb] = this.vp.toScreen(b[0], b[3]); ctx.strokeStyle = col.select; ctx.strokeRect(a, bb, (b[2] - b[0]) * v.scale, (b[3] - b[1]) * v.scale); }
      }
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------ shell integration
  toolbar() {
    const T = (ic, title, tool, fn) => {
      const b = h('button', { class: 'tool' + (this.tool === tool ? ' on' : ''), title, onclick: () => { fn(); this.focus(); } }, icon(ic));
      if (this.readOnly && tool !== 'select' && tool != null) b.classList.add('disabled');
      return b;
    };
    const S = () => h('div', { class: 'tsep' });
    const items = [T('debug-pause', 'Select (Esc)', 'select', () => this.setTool('select'))];
    if (this.kind === 'schematic') {
      items.push(S(), T('symbol-misc', 'Instance (i)', 'inst', () => this.addInstance()), T('git-commit', 'Wire (w)', 'wire', () => this.setTool('wire')),
        T('arrow-swap', 'Pin (p)', 'pin', () => this.addPin()), T('tag', 'Wire name / label (l)', 'label', () => this.addLabel()), T('note', 'Note (n)', 'note', () => this.addNote()));
    } else {
      items.push(S(), T('dash', 'Line (l)', 'line', () => this.setTool('line')), T('primitive-square', 'Rectangle (Shift+R)', 'rect', () => this.setTool('rect')),
        T('circle-large', 'Circle (o)', 'circle', () => this.setTool('circle')), T('text-size', 'Text (t)', 'text', () => this.addNote()), T('arrow-swap', 'Pin (p)', 'spin', () => this.addPin()));
    }
    items.push(S(), T('move', 'Move (m)', 'move', () => this.startMove(false)), T('copy', 'Copy (c)', 'copy', () => this.startMove(true)),
      T('refresh', 'Rotate (r)', null, () => { if (!this.ghostRotate('R90')) this.rotateSel('R90'); }), T('mirror', 'Mirror (Shift+X)', null, () => { if (!this.ghostRotate('MY')) this.rotateSel('MY'); }),
      T('trash', 'Delete (Del)', null, () => this.deleteSel()), S(), T('discard', 'Undo (u)', null, () => this.undo()), T('redo', 'Redo (Shift+U)', null, () => this.redo()),
      S(), T('screen-full', 'Fit (f)', null, () => this.fit()), T('zoom-in', 'Zoom in (z)', null, () => this.vp.zoomAt(1.6)), T('zoom-out', 'Zoom out (Shift+Z)', null, () => this.vp.zoomAt(1 / 1.6)));
    if (this.kind === 'schematic') {
      items.push(S(), T('arrow-down', 'Descend (e)', null, () => this.descend()), T('arrow-up', 'Return (Ctrl+E)', null, () => this.shell.returnUp()),
        S(), T('check-all', 'Check and Save (x)', null, () => this.checkAndSave()), T('pulse', 'Analysis (ANA)', null, () => this.shell.openANA(this.doc)));
    } else items.push(S(), T('save', 'Save (Ctrl+S)', null, () => this.save().then((ok) => ok && toast('Saved', 'ok'))));
    return items;
  }

  menus() {
    const sch = this.kind === 'schematic';
    return {
      Edit: [
        { label: 'Undo', accelerator: 'U', action: () => this.undo() }, { label: 'Redo', accelerator: 'Shift+U', action: () => this.redo() },
        { type: 'separator' },
        { label: 'Copy', accelerator: 'Ctrl+C', action: () => this.copySel() }, { label: 'Paste', accelerator: 'Ctrl+V', action: () => this.paste() },
        { label: 'Delete', accelerator: 'Delete', action: () => this.deleteSel() }, { label: 'Select All', accelerator: 'Ctrl+A', action: () => this.selectOnly(this.objects().map(([, o]) => o.id)) },
        { type: 'separator' },
        { label: 'Move', accelerator: 'M', action: () => this.startMove(false) }, { label: 'Copy (place)', accelerator: 'C', action: () => this.startMove(true) },
        { label: 'Rotate', accelerator: 'R', action: () => this.rotateSel('R90') }, { label: 'Mirror Horizontally', accelerator: 'Shift+X', action: () => this.rotateSel('MY') },
        { label: 'Mirror Vertically', accelerator: 'Shift+Y', action: () => this.rotateSel('MX') },
        { label: 'Properties…', accelerator: 'Q', action: () => this.properties() },
        sch ? { type: 'separator' } : null,
        sch ? { label: 'Descend', accelerator: 'E', action: () => this.descend() } : null,
        { label: 'Return', accelerator: 'Ctrl+E', action: () => this.shell.returnUp() },
      ],
      Create: sch ? [
        { label: 'Instance…', accelerator: 'I', action: () => this.addInstance() }, { label: 'Wire', accelerator: 'W', action: () => this.setTool('wire') },
        { label: 'Pin…', accelerator: 'P', action: () => this.addPin() }, { label: 'Wire Name (label)…', accelerator: 'L', action: () => this.addLabel() },
        { label: 'Note…', accelerator: 'N', action: () => this.addNote() },
        { type: 'separator' },
        { label: 'Symbol from Schematic', action: () => this.createSymbol() },
      ] : [
        { label: 'Line', accelerator: 'L', action: () => this.setTool('line') }, { label: 'Rectangle', accelerator: 'Shift+R', action: () => this.setTool('rect') },
        { label: 'Circle', accelerator: 'O', action: () => this.setTool('circle') }, { label: 'Text…', accelerator: 'T', action: () => this.addNote() },
        { label: 'Pin…', accelerator: 'P', action: () => this.addPin() },
        { label: 'Instance Name Label', action: () => this.change(() => this.data.labels.push({ id: uid('b'), kind: 'name', x: this.cursor[0], y: this.cursor[1], anchor: 'start' })) },
        { label: 'Cell Name Label', action: () => this.change(() => this.data.labels.push({ id: uid('b'), kind: 'cell', x: this.cursor[0], y: this.cursor[1], anchor: 'middle' })) },
      ],
      Check: sch ? [
        { label: 'Check and Save', accelerator: 'X', action: () => this.checkAndSave() },
        { label: 'Check', action: () => this.checkSchematic() },
        { label: 'Show Netlist', action: () => this.shell.showNetlist(this.doc) },
      ] : [{ label: 'Check', action: () => this.checkSchematic() }],
      View: [
        { label: 'Fit', accelerator: 'F', action: () => this.fit() }, { label: 'Zoom In', accelerator: 'Z', action: () => this.vp.zoomAt(1.6) }, { label: 'Zoom Out', accelerator: 'Shift+Z', action: () => this.vp.zoomAt(1 / 1.6) },
        sch ? { label: 'DC Operating Point Annotation', checked: !!this.annot, enabled: !!this.annot || !!this.lastAnnot, action: () => { this.annot = this.annot ? null : this.lastAnnot; this.requestDraw(); } } : null,
        sch ? { label: 'Clear Net Highlight', enabled: !!this.highlightNet, action: () => { this.highlightNet = null; this.requestDraw(); } } : null,
      ],
    };
  }

  // left panel: navigator (instances, nets, pins)
  sidePanel() {
    if (this.kind !== 'schematic') return null;
    const wrap = h('div', { class: 'ed-side' });
    const filt = h('input', { class: 'vs-input', placeholder: 'Filter', style: 'height:24px;font-size:12px' });
    const list = h('div', { class: 'scroll' });
    const render = () => {
      clear(list);
      const f = filt.value.toLowerCase();
      const c = this.connectivity();
      const sec = (title, items) => {
        if (!items.length) return;
        list.append(h('div', { class: 'section-header' }, icon('chevron-down'), title, h('span', { class: 'sub' }, String(items.length))));
        list.append(...items);
      };
      sec('INSTANCES', this.data.instances.filter((i) => !f || i.name.toLowerCase().includes(f) || i.cell.toLowerCase().includes(f)).slice(0, 2000).map((i) => h('div', {
        class: 'trow' + (this.sel.has(i.id) ? ' sel' : ''), style: 'padding-left:18px',
        onclick: () => { this.selectOnly([i.id]); this.zoomTo(this.bboxOf('inst', i)); },
      }, icon(Tech.device(i.lib, i.cell) ? 'chip' : 'symbol-misc', 'ficon'), h('span', { class: 'nm' }, i.name), h('span', { class: 'detail' }, i.cell))));
      if (c) sec('NETS', [...c.nets.values()].filter((n) => !f || n.name.toLowerCase().includes(f)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).slice(0, 3000).map((n) => h('div', {
        class: 'trow' + (this.highlightNet === n.name ? ' sel' : ''), style: 'padding-left:18px',
        onclick: () => { this.highlightNet = this.highlightNet === n.name ? null : n.name; render(); this.requestDraw(); },
      }, icon('git-merge', 'ficon'), h('span', { class: 'nm' }, n.name), h('span', { class: 'detail' }, `${n.conns.length}`))));
      sec('PINS', this.data.pins.filter((p) => !f || p.name.toLowerCase().includes(f)).map((p) => h('div', {
        class: 'trow' + (this.sel.has(p.id) ? ' sel' : ''), style: 'padding-left:18px',
        onclick: () => { this.selectOnly([p.id]); this.zoomTo(this.bboxOf('pin', p)); },
      }, icon(p.dir === 'in' ? 'arrow-right' : p.dir === 'out' ? 'arrow-left' : 'arrow-both', 'ficon'), h('span', { class: 'nm' }, p.name), h('span', { class: 'detail' }, p.dir))));
    };
    filt.addEventListener('input', render);
    wrap.append(h('div', { class: 'sb-title' }, 'NAVIGATOR'), h('div', { class: 'pad-x' }, filt), list);
    this.refreshSide = render;
    render();
    return wrap;
  }

  inspector() {
    const body = h('div', { class: 'insp-body' });
    const objs = this.selected();
    const field = (label, value, onChange, opts = {}) => {
      const inp = opts.options
        ? h('select', { class: 'vs-select' }, opts.options.map((o) => h('option', { value: o.value != null ? o.value : o, selected: String(o.value != null ? o.value : o) === String(value) }, o.label || o)))
        : h('input', { class: 'vs-input' + (opts.mono ? ' mono' : ''), value: value == null ? '' : value, spellcheck: 'false', readonly: this.readOnly || opts.readOnly, placeholder: opts.placeholder });
      inp.addEventListener('change', () => onChange(inp.value));
      if (!opts.options) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { inp.blur(); } e.stopPropagation(); });
      return [h('div', { class: 'k', title: label }, label), inp];
    };
    if (!objs.length) {
      const c = this.kind === 'schematic' ? this.connectivity() : null;
      body.append(h('div', { class: 'insp-section' }, this.kind.toUpperCase()), h('div', { class: 'prop-grid' },
        h('div', { class: 'k' }, 'Cell'), h('div', null, `${this.doc.lib} / ${this.doc.cell}`),
        h('div', { class: 'k' }, 'View'), h('div', null, this.doc.view),
        h('div', { class: 'k' }, 'Technology'), h('div', null, this.tech || '—'),
        ...(this.kind === 'schematic' ? [h('div', { class: 'k' }, 'Instances'), h('div', null, String(this.data.instances.length)), h('div', { class: 'k' }, 'Nets'), h('div', null, c ? String(c.nets.size) : '—')] :
          [h('div', { class: 'k' }, 'Pins'), h('div', null, String(this.data.pins.length))])));
      body.append(h('div', { class: 'insp-note' }, this.kind === 'schematic'
        ? 'i instance · w wire · p pin · l net label · q properties · e descend · x check and save. Wheel zooms, middle-drag pans, right-drag zooms to a box.'
        : 'Draw the symbol with lines, rectangles, circles and text, and place the pins on the 10-unit grid. Create > Symbol from Schematic (in the schematic) makes a box symbol.'));
      return body;
    }
    if (objs.length > 1) {
      body.append(h('div', { class: 'insp-section' }, `${objs.length} OBJECTS`), h('div', { class: 'insp-note' }, 'm move · c copy · r rotate · Shift+X mirror · Del delete'));
      return body;
    }
    const [kind, o] = objs[0];
    if (kind === 'inst') {
      const dev = Tech.device(o.lib, o.cell);
      const grid = h('div', { class: 'prop-grid' });
      grid.append(...field('Name', o.name, (v) => this.change(() => { o.name = v.trim() || o.name; })));
      grid.append(h('div', { class: 'k' }, 'Cell'), h('div', { class: 'small' }, `${o.lib} / ${o.cell}`));
      grid.append(...field('Orientation', o.orient, (v) => this.change(() => this.setOrient(o, v)), { options: Geom.NAMES }));
      body.append(h('div', { class: 'insp-section' }, dev ? (dev.label || o.cell).toUpperCase() : 'INSTANCE'), grid);
      if (dev && (dev.params || []).length) {
        const pg = h('div', { class: 'prop-grid' });
        for (const p of dev.params) pg.append(...field(p.label || p.n, (o.params || {})[p.n] != null ? o.params[p.n] : p.def, (v) => this.change(() => { o.params[p.n] = v.trim(); }), { mono: true }));
        body.append(h('div', { class: 'insp-section' }, 'PARAMETERS'), pg);
        if (dev.note) body.append(h('div', { class: 'insp-note' }, dev.note));
        if (dev.model) body.append(h('div', { class: 'insp-note' }, 'model ' + dev.model));
      }
      const cp = dev ? [] : this.ws.cellParams(o.lib, o.cell);
      const groups = [['veriloga', 'VERILOG-A PARAMETERS', 'Empty fields keep the module defaults (shown greyed). Values are SPICE numbers (1k, 2.5m, 1meg: m is milli) or expressions of design variables.'],
        ['verilog', 'VERILOG PARAMETERS', 'Fixed when Icarus compiles the block: numbers, or a design variable (its value is used). Empty keeps the module default.'],
        ['bridge', 'MIXED-SIGNAL BRIDGES', 'For the ports on analog nets: logic levels and input threshold (V, design variables allowed), output rise and fall times, and the d_cosim output delay.']];
      for (const [kind, title, note] of groups) {
        const ps = cp.filter((p) => p.kind === kind);
        if (!ps.length) continue;
        const pg = h('div', { class: 'prop-grid' });
        for (const p of ps) {
          pg.append(...field(kind === 'bridge' ? p.n.slice(3) : p.n, (o.params || {})[p.n] != null ? o.params[p.n] : '', (v) => this.change(() => {
            o.params = o.params || {};
            if (v.trim()) o.params[p.n] = v.trim(); else delete o.params[p.n];
          }), { mono: true, placeholder: p.def }));
        }
        body.append(h('div', { class: 'insp-section' }, title), pg, h('div', { class: 'insp-note' }, note));
      }
      const c = this.connectivity();
      const nets = c && c.instNets.get(o.id);
      if (nets) {
        const ng = h('div', { class: 'prop-grid' });
        for (const [pin, net] of Object.entries(nets)) ng.append(h('div', { class: 'k' }, pin), h('div', { class: 'link small', onclick: () => { this.highlightNet = net; this.requestDraw(); } }, net));
        body.append(h('div', { class: 'insp-section' }, 'CONNECTIONS'), ng);
      }
      if (!dev) body.append(h('button', { class: 'vs-button small secondary', style: 'margin-top:8px', onclick: () => this.descend() }, icon('arrow-down'), 'Descend'));
    } else if (kind === 'wire') {
      const c = this.connectivity();
      const net = c && c.netOfPoint(o.pts[0][0], o.pts[0][1]);
      body.append(h('div', { class: 'insp-section' }, 'WIRE'), h('div', { class: 'prop-grid' }, h('div', { class: 'k' }, 'Net'), h('div', null, net || '—'), h('div', { class: 'k' }, 'Points'), h('div', null, String(o.pts.length))));
    } else if (kind === 'pin') {
      const grid = h('div', { class: 'prop-grid' });
      grid.append(...field('Name', o.name, (v) => this.change(() => { o.name = v.trim() || o.name; })));
      grid.append(...field('Direction', o.dir, (v) => this.change(() => { o.dir = v; }), { options: [{ value: 'in', label: 'input' }, { value: 'out', label: 'output' }, { value: 'inout', label: 'inout' }] }));
      if (this.kind === 'schematic') grid.append(...field('Orientation', o.orient || 'R0', (v) => this.change(() => this.setOrient(o, v)), { options: Geom.NAMES }));
      body.append(h('div', { class: 'insp-section' }, 'PIN'), grid);
    } else if (kind === 'label') {
      const grid = h('div', { class: 'prop-grid' });
      grid.append(...field('Net name', o.text, (v) => this.change(() => { o.text = v.trim() || o.text; })));
      grid.append(...field('Text', o.anchor || 'start', (v) => this.change(() => { if (v === 'end') o.anchor = 'end'; else delete o.anchor; }), { options: [{ value: 'start', label: 'right of the point' }, { value: 'end', label: 'left of the point' }] }));
      body.append(h('div', { class: 'insp-section' }, 'NET LABEL'), grid);
    } else if (kind === 'note' || (kind === 'shape' && o.t === 'text')) {
      const grid = h('div', { class: 'prop-grid' });
      grid.append(...field('Text', o.text, (v) => this.change(() => { o.text = v; })), ...field('Size', o.size || 8, (v) => this.change(() => { o.size = parseFloat(v) || 8; })));
      if (kind === 'shape') grid.append(...field('Anchor', o.anchor || 'middle', (v) => this.change(() => { o.anchor = v; }), { options: ['start', 'middle', 'end'] }));
      body.append(h('div', { class: 'insp-section' }, 'TEXT'), grid);
    } else if (kind === 'slabel') {
      const grid = h('div', { class: 'prop-grid' });
      grid.append(...field('Shows', o.kind, (v) => this.change(() => { o.kind = v; }), { options: ['name', 'cell', 'params'] }));
      grid.append(...field('Anchor', o.anchor || 'start', (v) => this.change(() => { o.anchor = v; }), { options: ['start', 'middle', 'end'] }));
      body.append(h('div', { class: 'insp-section' }, 'LABEL'), grid);
    } else body.append(h('div', { class: 'insp-section' }, (o.t || kind).toUpperCase()));
    return body;
  }

  status() { return { mode: this.tool, sel: this.sel.size ? `${this.sel.size} selected` : '' }; }
  setAnnotation(values) { this.lastAnnot = values; this.annot = values; this.requestDraw(); }
}

// is point p on the polyline (a vertex or a segment)
function onPolyline(p, pts) {
  if (pts.length === 1) return pts[0][0] === p[0] && pts[0][1] === p[1];
  for (let i = 1; i < pts.length; i++) if (Geom.onSeg(p[0], p[1], pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], 0.01)) return true;
  return false;
}
// a corner wherever two points are not on a horizontal or vertical line
function orthogonalize(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = out[out.length - 1], b = pts[i];
    if (a[0] !== b[0] && a[1] !== b[1]) out.push([b[0], a[1]]);
    out.push(b);
  }
  return out;
}
// end e of a wire moved to q: the end segment keeps its direction and moves with the end
// (flip: a one-segment wire turns the other way)
function stretchNeat(pts, e, q, flip = false) {
  const n = pts.length, p = pts[e], nb = e === 0 ? 1 : n - 2;
  const horiz = pts[nb][1] === p[1], vert = pts[nb][0] === p[0];
  if (n > 2 && !flip) {
    const out = pts.map((x) => [...x]);
    out[e] = q;
    if (horiz) out[nb] = [out[nb][0], q[1]]; else if (vert) out[nb] = [q[0], out[nb][1]];
    return simplifyPts(orthogonalize(out));
  }
  const f = pts[nb];
  const h = flip ? !horiz : horiz;
  const c = h ? [f[0], q[1]] : [q[0], f[1]];
  const rest = e === 0 ? pts.slice(1) : pts.slice(0, n - 1);
  if (n > 2) return simplifyPts(e === 0 ? [q, c, ...rest] : [...rest, c, q]);
  return simplifyPts(e === 0 ? [q, c, f] : [f, c, q]);
}
// end e moved to q: the wire keeps its shape and gets a jog to q, at right angles to the end segment
// (other: the jog turns the other way)
function stretchJog(pts, e, q, other = false) {
  const n = pts.length, p = pts[e], nb = e === 0 ? 1 : n - 2;
  const horiz = pts[nb][1] === p[1];
  const h = other ? !horiz : horiz;
  const c = h ? [p[0], q[1]] : [q[0], p[1]];
  return simplifyPts(e === 0 ? [q, c, ...pts] : [...pts, c, q]);
}
// end e moved to q: the wire is cut back to the last point something is attached to (seen from the moved
// end), then an L goes to q (other: the L turns the other way)
function stretchTrim(pts, e, q, keepPts, other = false) {
  const path = e === 0 ? pts.slice() : pts.slice().reverse();   // from the moved end
  let cut = null;
  for (let i = 1; i < path.length && !cut; i++) {
    const a = path[i - 1], b = path[i];
    // attachment on this segment nearest to a
    let best = null, bd = Infinity;
    for (const k of keepPts) {
      if (!Geom.onSeg(k[0], k[1], a[0], a[1], b[0], b[1], 0.01) || (k[0] === a[0] && k[1] === a[1] && i === 1)) continue;
      const dd = Math.abs(k[0] - a[0]) + Math.abs(k[1] - a[1]);
      if (dd < bd) { bd = dd; best = k; }
    }
    if (best) cut = { i, p: best };
  }
  // the kept part, from the cut point to the far end
  const kept = cut ? [cut.p, ...path.slice(cut.i)] : [path[path.length - 1]];
  const s = kept[0];
  const c = other ? [s[0], q[1]] : [q[0], s[1]];
  const out = simplifyPts([q, c, ...kept]);
  return e === 0 ? out : out.reverse();
}
function simplifyPts(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) continue;
    out.push([p[0], p[1]]);
  }
  // remove collinear middle points
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1], b = out[i], c = out[i + 1];
    if ((a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1])) out.splice(i, 1);
  }
  return out;
}
function fmtV(v) {
  const a = Math.abs(v);
  if (a >= 1e-3 || a === 0) return (+v.toPrecision(4)) + ' V';
  return (+(v * 1e3).toPrecision(4)) + ' mV';
}

if (typeof module !== 'undefined') module.exports = { SchematicEditor, simplifyPts };
