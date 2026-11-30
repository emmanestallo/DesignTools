'use strict';
/* global Host, Tech, GDS, Geom */
// Layout cellviews: data model, via expansion, device (PCell) cache, geometry of masters, GDS export.
//
// layout.json (database units, 1 nm): { dbu: 0.001,
//   shapes: [{ id, t: 'rect', l: [layer, datatype], b: [x1,y1,x2,y2] } | { t: 'poly', l, pts } | { t: 'path', l, w, pts }
//            | { t: 'label', l, text, x, y, size } | { t: 'via', via: '<name>', x, y, cols, rows }],
//   pins: [{ id, name, metal: '<routing layer>', b: [x1,y1,x2,y2], dir }],
//   instances: [{ id, name, lib, cell, view: 'layout', x, y, orient, params }],   devices, standard cells or cells
//   gds?: 'layout.gds', gdsTop?: '<cell>' }   a GDS file below the editable shapes (imported layouts)

const LayoutDB = (() => {
  const lk = (l) => l[0] + '/' + l[1];

  // ------------------------------------------------------------ vias
  function viaShapes(techId, v) {
    const def = Tech.via(techId, v.via);
    if (!def) return [];
    const cols = Math.max(1, v.cols || 1), rows = Math.max(1, v.rows || 1);
    const p = def.size + def.space;
    const W = cols * def.size + (cols - 1) * def.space, H = rows * def.size + (rows - 1) * def.space;
    const x0 = Math.round(v.x - W / 2), y0 = Math.round(v.y - H / 2);
    const out = [];
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) out.push({ l: def.cut, b: [x0 + i * p, y0 + j * p, x0 + i * p + def.size, y0 + j * p + def.size] });
    const lo = def.lo || (Tech.metal(techId, def.from) || {}).d;
    const hi = (Tech.metal(techId, def.to) || {}).d;
    // enclosure: one number, or [horizontal, vertical] (the PDK's "all sides" and "one direction" values)
    // r90: the via turned by 90°, the larger enclosure across
    const enc = (e) => { const a = Array.isArray(e) ? e : [e, e]; return v.r90 ? [a[1], a[0]] : a; };
    const [lh, lv] = enc(def.encLo), [hh, hv] = enc(def.encHi);
    if (lo) out.push({ l: lo, b: [x0 - lh, y0 - lv, x0 + W + lh, y0 + H + lv] });
    if (hi) out.push({ l: hi, b: [x0 - hh, y0 - hv, x0 + W + hh, y0 + H + hv] });
    for (const e of def.extra || []) out.push({ l: e.l, b: [x0 - e.enc, y0 - e.enc, x0 + W + e.enc, y0 + H + e.enc] });
    return out;
  }

  // path -> polygons (rectangles per segment, square ends for pathtype 2)
  function pathRects(pts, w, ext = 0) {
    const out = [];
    const hw = w / 2;
    for (let i = 1; i < pts.length; i++) {
      const [x1, y1] = pts[i - 1], [x2, y2] = pts[i];
      const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
      const ux = dx / L, uy = dy / L, nx = -uy * hw, ny = ux * hw;
      const e1 = i === 1 ? ext : hw, e2 = i === pts.length - 1 ? ext : hw;
      const ax = x1 - ux * e1, ay = y1 - uy * e1, bx = x2 + ux * e2, by = y2 + uy * e2;
      out.push([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]);
    }
    return out;
  }

  // ------------------------------------------------------------ devices (PCells)
  function hash(s) { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; } return x.toString(16).padStart(8, '0'); }
  function pcellDir(ws, techId) { return Host.path.join(ws.dir, '.icd_cache', 'pcells', techId); }
  const PCELL_GEN_KLAYOUT = 2;
  // { key, cellName, gds, params (generator) } of a device instance
  function pcellOf(ws, inst) {
    const dev = Tech.device(inst.lib, inst.cell);
    if (!dev || !dev.layout) return null;
    const p = { ...Tech.defaultParams(dev), ...(inst.params || {}) };
    const gp = dev.layout.params(p);
    for (const [k, v] of Object.entries(gp)) {
      const n = dev.layout.gen === 'magic' ? Number(v) : v;
      if (dev.layout.gen === 'magic' && !Number.isFinite(n)) return { error: `${inst.name}: ${k}=${v} is not a number` };
      gp[k] = n;
    }
    // KLayout (IHP) generator version in the key: layouts cached by a generator that drew some devices at other sizes
    // than requested (MIM, poly resistors, varactor: before the drawn-against-requested check) are not reused
    const keyStr = JSON.stringify(dev.layout.gen === 'klayout' ? [dev.tech, inst.cell, gp, PCELL_GEN_KLAYOUT] : [dev.tech, inst.cell, gp]);
    const cellName = `${inst.cell}_${hash(keyStr)}`;
    const dir = pcellDir(ws, dev.tech);
    return { dev, tech: dev.tech, key: cellName, cellName, gds: Host.path.join(dir, cellName + '.gds'), gen: dev.layout, gparams: gp };
  }

  // ------------------------------------------------------------ GDS libraries (cached by file and mtime)
  const gdsCache = new Map();
  function readGds(path) {
    const st = Host.fs.stat(path);
    if (!st) return null;
    const c = gdsCache.get(path);
    if (c && c.mtime === st.mtime) return c.lib;
    const u8 = Host.fs.readBinary(path);
    if (!u8) return null;
    const lib = GDS.read(u8);
    gdsCache.set(path, { mtime: st.mtime, lib });
    return lib;
  }
  function stdcellGds(techId) { return readGds(Tech.get(techId).stdcell().gds); }

  // ------------------------------------------------------------ masters (geometry for drawing)
  // master: { key, bbox, layers: Map(lkey -> { polys: [[x,y]...], rects: [[x1,y1,x2,y2]] }), insts: [{ key, T }],
  //           texts: [{ l, s, x, y }], missing? }
  const masters = new Map();
  function emptyMaster(key) { return { key, bbox: Geom.bboxEmpty(), layers: new Map(), insts: [], texts: [] }; }
  function addRect(m, l, b) {
    const k = typeof l === 'string' ? l : lk(l);
    if (!m.layers.has(k)) m.layers.set(k, { rects: [], polys: [] });
    m.layers.get(k).rects.push(b);
    Geom.bboxAdd(m.bbox, b[0], b[1]); Geom.bboxAdd(m.bbox, b[2], b[3]);
  }
  function addPoly(m, l, pts) {
    const k = typeof l === 'string' ? l : lk(l);
    if (!m.layers.has(k)) m.layers.set(k, { rects: [], polys: [] });
    m.layers.get(k).polys.push(pts);
    for (const [x, y] of pts) Geom.bboxAdd(m.bbox, x, y);
  }
  function gdsCellMaster(path, lib, name, scale) {
    const key = 'gds:' + path + ':' + name;
    // a master is valid for the GDS library it was read from: a file rewritten in place (Regenerate Device Layouts, in
    // this or another window) gives a new library object (readGds: by mtime), and the master is rebuilt from it
    const old = masters.get(key);
    if (old && old.src === lib) return old;
    const m = emptyMaster(key);
    m.src = lib;
    masters.set(key, m);
    const c = lib.cells.get(name);
    if (!c) { m.missing = true; return m; }
    const s = scale;
    for (const b of c.boundaries) {
      const xy = b.xy;
      const n = xy.length / 2 - (xy[0] === xy[xy.length - 2] && xy[1] === xy[xy.length - 1] ? 1 : 0);
      if (n === 4 && ((xy[0] === xy[2] && xy[3] === xy[5] && xy[4] === xy[6] && xy[7] === xy[1]) || (xy[1] === xy[3] && xy[2] === xy[4] && xy[5] === xy[7] && xy[6] === xy[0]))) {
        addRect(m, [b.l, b.d], Geom.normRect(xy[0] * s, xy[1] * s, xy[4] * s, xy[5] * s));
      } else {
        const pts = [];
        for (let i = 0; i < n; i++) pts.push([xy[2 * i] * s, xy[2 * i + 1] * s]);
        addPoly(m, [b.l, b.d], pts);
      }
    }
    for (const p of c.paths) {
      const pts = [];
      for (let i = 0; i < p.xy.length; i += 2) pts.push([p.xy[i] * s, p.xy[i + 1] * s]);
      const ext = p.pt === 2 ? p.w / 2 : p.pt === 4 ? (p.ex || 0) : 0;
      for (const q of pathRects(pts, Math.abs(p.w) * s, ext * s)) addPoly(m, [p.l, p.d], q);
    }
    for (const t of c.texts) m.texts.push({ l: [t.l, t.t], s: t.s, x: t.x * s, y: t.y * s });
    for (const r of c.srefs) {
      const child = gdsCellMaster(path, lib, r.sname, scale);
      const T = { o: Geom.fromGds(r.reflect, r.angle), x: r.x * s, y: r.y * s };
      m.insts.push({ key: child.key, T, name: r.sname });
      if (Geom.bboxValid(child.bbox)) { const bb = Geom.bboxTx(T, child.bbox); Geom.bboxAdd(m.bbox, bb[0], bb[1]); Geom.bboxAdd(m.bbox, bb[2], bb[3]); }
    }
    for (const a of c.arefs) {
      const child = gdsCellMaster(path, lib, a.sname, scale);
      const [x0, y0, xc, yc, xr, yr] = a.xy;
      const o = Geom.fromGds(a.reflect, a.angle);
      for (let i = 0; i < a.cols; i++) for (let j = 0; j < a.rows; j++) {
        const x = x0 + ((xc - x0) * i) / a.cols + ((xr - x0) * j) / a.rows, y = y0 + ((yc - y0) * i) / a.cols + ((yr - y0) * j) / a.rows;
        const T = { o, x: x * s, y: y * s };
        m.insts.push({ key: child.key, T, name: a.sname });
        if (Geom.bboxValid(child.bbox)) { const bb = Geom.bboxTx(T, child.bbox); Geom.bboxAdd(m.bbox, bb[0], bb[1]); Geom.bboxAdd(m.bbox, bb[2], bb[3]); }
      }
    }
    return m;
  }
  // scale from a GDS library's database unit to nm
  const gdsScale = (lib) => (lib.dbm ? lib.dbm / 1e-9 : 1);

  // master of an instance (device, standard cell or layout view); null if unknown
  function instMaster(ws, inst) {
    const dev = Tech.device(inst.lib, inst.cell);
    if (dev && dev.layout) {
      const pc = pcellOf(ws, inst);
      if (!pc || pc.error) return null;
      const lib = readGds(pc.gds);
      if (!lib) return { key: 'pending:' + pc.key, pending: pc, bbox: [-500, -500, 500, 500], layers: new Map(), insts: [], texts: [] };
      return gdsCellMaster(pc.gds, lib, pc.cellName, gdsScale(lib));
    }
    if (ws.isStdcell(inst.lib)) {
      const techId = (Tech.refLib(inst.lib) || {}).tech;
      const lib = stdcellGds(techId);
      if (!lib) return null;
      return gdsCellMaster(Tech.get(techId).stdcell().gds, lib, inst.cell, gdsScale(lib));
    }
    return viewMaster(ws, inst.lib, inst.cell, inst.view || 'layout');
  }

  // master of a layout view (for instances of user cells); the editor draws its own view itself
  function viewMaster(ws, lib, cell, view, depth = 0) {
    const f = ws.viewFile(lib, cell, view);
    const st = f && Host.fs.stat(f);
    const key = `view:${lib}/${cell}/${view}:${st ? st.mtime : 0}`;
    if (masters.has(key)) return masters.get(key);
    const m = emptyMaster(key);
    masters.set(key, m);
    const d = ws.read(lib, cell, view);
    if (!d || depth > 30) { m.missing = true; return m; }
    fillMaster(ws, m, d, ws.techOf(lib), ws.viewDir(lib, cell, view), depth);
    return m;
  }
  function fillMaster(ws, m, d, techId, dir, depth = 0) {
    for (const s of d.shapes || []) shapeInto(m, s, techId);
    for (const p of d.pins || []) {
      const met = Tech.metal(techId, p.metal);
      if (met) { addRect(m, met.pin, p.b); m.texts.push({ l: met.text, s: p.name, x: (p.b[0] + p.b[2]) / 2, y: (p.b[1] + p.b[3]) / 2, pin: true }); }
    }
    for (const i of d.instances || []) {
      const cm = Tech.device(i.lib, i.cell) || ws.isStdcell(i.lib) ? instMaster(ws, i) : viewMaster(ws, i.lib, i.cell, i.view || 'layout', depth + 1);
      if (!cm) continue;
      const T = { o: i.orient || 'R0', x: i.x, y: i.y };
      m.insts.push({ key: cm.key, T, name: i.name });
      if (Geom.bboxValid(cm.bbox)) { const bb = Geom.bboxTx(T, cm.bbox); Geom.bboxAdd(m.bbox, bb[0], bb[1]); Geom.bboxAdd(m.bbox, bb[2], bb[3]); }
    }
    if (d.gds && dir) {
      const path = Host.path.join(dir, d.gds);
      const lib = readGds(path);
      if (lib) {
        const top = d.gdsTop || GDS.topCells(lib)[0];
        const gm = gdsCellMaster(path, lib, top, gdsScale(lib));
        m.insts.push({ key: gm.key, T: Geom.T0, name: top, base: true });
        if (Geom.bboxValid(gm.bbox)) { Geom.bboxAdd(m.bbox, gm.bbox[0], gm.bbox[1]); Geom.bboxAdd(m.bbox, gm.bbox[2], gm.bbox[3]); }
      }
    }
  }
  function shapeInto(m, s, techId) {
    if (s.t === 'rect') addRect(m, s.l, Geom.normRect(...s.b));
    else if (s.t === 'poly') addPoly(m, s.l, s.pts);
    else if (s.t === 'path') for (const q of pathRects(s.pts, s.w, s.ext || 0)) addPoly(m, s.l, q);
    else if (s.t === 'label') m.texts.push({ l: s.l, s: s.text, x: s.x, y: s.y });
    else if (s.t === 'via') for (const r of viaShapes(techId, s)) addRect(m, r.l, r.b);
  }
  const getMaster = (key) => masters.get(key) || null;
  function invalidate(prefix = null) { if (!prefix) masters.clear(); else for (const k of [...masters.keys()]) if (k.startsWith(prefix)) masters.delete(k); }

  // device instances below a layout view that have no generated GDS yet (recursively)
  function missingPcells(ws, lib, cell, view, seen = new Set(), data = null) {
    const out = [];
    const d = data || ws.read(lib, cell, view);
    if (!d) return out;
    const k = `${lib}/${cell}/${view}`;
    if (seen.has(k)) return out;
    seen.add(k);
    for (const i of d.instances || []) {
      const dev = Tech.device(i.lib, i.cell);
      if (dev && dev.layout) { const pc = pcellOf(ws, i); if (pc && !pc.error && !Host.fs.exists(pc.gds) && !out.some((x) => x.key === pc.key)) out.push(pc); }
      else if (!ws.isStdcell(i.lib) && !dev) out.push(...missingPcells(ws, i.lib, i.cell, i.view || 'layout', seen));
    }
    return out;
  }

  // The layout hierarchy below a layout view, for Regenerate Device Layouts: every layout view reached through cell
  // instances (any depth), visited once each, depth first in the order of the instance lists (deterministic).
  // A cell instance that leads back to a view on the current path is a cycle: it is recorded and not followed.
  // Returns
  //   cells:      ['lib/cell/view'] in visit order (the view itself first)
  //   devices:    [{ pc (pcellOf), users: [{ cell, inst }], placements }] one entry per generated device layout
  //               (instances share it by parameter key), in order of first use
  //   imported:   [{ cell: 'lib/cell/view', gds, gdsTop, placements }] views that hold an imported GDS (not generated by
  //               ICDesigner: they say nothing about the device or parameters they stand for)
  //   stdcells:   number of standard-cell placements (the PDK library's GDS, not generated)
  //   noLayout:   [{ cell, inst, device }] device instances whose device has no layout generator
  //   paramErrors:[{ cell, inst, error }] device instances whose parameters cannot be turned into a layout request
  //   missing:    [{ cell, inst, ref }] cell instances whose layout view does not exist
  //   cycles:     [{ cell, inst, ref }] cell instances that lead back into their own path
  // placements: the number of times the device layout or view is placed in the flattened hierarchy of the view.
  // O(V + E): V layout views reached, E instances in them (each view is read and walked once).
  function deviceTree(ws, lib, cell, view, data = null) {
    const res = { cells: [], devices: [], imported: [], stdcells: 0, noLayout: [], paramErrors: [], missing: [], cycles: [] };
    const state = new Map();      // view key -> 1 on the current path, 2 done
    const post = [];              // views in post order (reverse: parents before children)
    const kids = new Map();       // view key -> [child view key] (one entry per instance)
    const devs = new Map();       // view key -> [device key] (one entry per instance)
    const stdc = new Map();       // view key -> standard-cell instances
    const byKey = new Map();      // device key -> entry of res.devices
    const imp = new Map();        // view key -> entry of res.imported
    const visit = (l, c, v, d) => {
      const k = `${l}/${c}/${v}`;
      state.set(k, 1);
      res.cells.push(k);
      kids.set(k, []); devs.set(k, []); stdc.set(k, 0);
      if (d.gds) { const e = { cell: k, gds: d.gds, gdsTop: d.gdsTop || null, placements: 0 }; imp.set(k, e); res.imported.push(e); }
      for (const i of d.instances || []) {
        const dev = Tech.device(i.lib, i.cell);
        if (dev && dev.layout) {
          const pc = pcellOf(ws, i);
          if (!pc || pc.error) { res.paramErrors.push({ cell: k, inst: i.name, error: pc ? pc.error : 'no layout request' }); continue; }
          let e = byKey.get(pc.key);
          if (!e) { e = { pc, users: [], placements: 0 }; byKey.set(pc.key, e); res.devices.push(e); }
          e.users.push({ cell: k, inst: i.name });
          devs.get(k).push(pc.key);
        } else if (dev) res.noLayout.push({ cell: k, inst: i.name, device: `${i.lib}/${i.cell}` });
        else if (ws.isStdcell(i.lib)) stdc.set(k, stdc.get(k) + 1);
        else {
          const cv = i.view || 'layout', ck = `${i.lib}/${i.cell}/${cv}`;
          const st = state.get(ck);
          if (st === 1) { res.cycles.push({ cell: k, inst: i.name, ref: ck }); continue; }
          if (!st) {
            const sub = ws.read(i.lib, i.cell, cv);
            if (!sub) { res.missing.push({ cell: k, inst: i.name, ref: ck }); continue; }
            visit(i.lib, i.cell, cv, sub);
          }
          kids.get(k).push(ck);
        }
      }
      state.set(k, 2);
      post.push(k);
    };
    const d = data || ws.read(lib, cell, view);
    if (!d) return res;
    visit(lib, cell, view, d);
    // placements: the cycle edges are left out, so the views form a DAG; reverse post order is a topological order
    const count = new Map([[`${lib}/${cell}/${view}`, 1]]);
    for (let n = post.length - 1; n >= 0; n--) {
      const k = post[n], c = count.get(k) || 0;
      for (const ck of kids.get(k)) count.set(ck, (count.get(ck) || 0) + c);
      for (const dk of devs.get(k)) byKey.get(dk).placements += c;
      res.stdcells += c * stdc.get(k);
      if (imp.has(k)) imp.get(k).placements = c;
    }
    return res;
  }

  // ------------------------------------------------------------ GDS export
  // Writes the hierarchy of a layout view to a GDS file. The top cell gets the cell's name.
  function exportGds(ws, lib, cell, view, outPath, { data = null } = {}) {
    const techId = ws.techOf(lib);
    const outLib = { name: cell.toUpperCase(), uu: 0.001, dbm: 1e-9, cells: new Map(), order: [] };
    const errors = [];
    const names = new Map();       // 'lib/cell/view' -> GDS cell name
    const add = (c) => { if (!outLib.cells.has(c.name)) { outLib.cells.set(c.name, c); outLib.order.push(c.name); } };
    // copy a cell (and its children) from a GDS library, scaled to 1 nm
    const copyGds = (src, name, rename = null) => {
      const target = rename || name;
      if (outLib.cells.has(target)) return target;
      const c = src.cells.get(name);
      if (!c) { errors.push(`cell ${name} not in GDS`); return null; }
      const s = gdsScale(src);
      const sc = (a) => (s === 1 ? a : Int32Array.from(a, (v) => Math.round(v * s)));
      const nc = { name: target, boundaries: c.boundaries.map((b) => ({ ...b, xy: sc(b.xy) })), paths: c.paths.map((p) => ({ ...p, w: Math.round(p.w * s), xy: sc(p.xy) })),
        texts: c.texts.map((t) => ({ ...t, x: Math.round(t.x * s), y: Math.round(t.y * s) })), srefs: [], arefs: [] };
      outLib.cells.set(target, nc); outLib.order.push(target);
      for (const r of c.srefs) { const n = copyGds(src, r.sname); if (n) nc.srefs.push({ ...r, sname: n, x: Math.round(r.x * s), y: Math.round(r.y * s) }); }
      for (const a of c.arefs) { const n = copyGds(src, a.sname); if (n) nc.arefs.push({ ...a, sname: n, xy: a.xy.map((v) => Math.round(v * s)) }); }
      return target;
    };
    const sref = (name, i) => { const g = Geom.toGds(i.orient || 'R0'); return { sname: name, x: Math.round(i.x), y: Math.round(i.y), reflect: g.reflect, angle: g.angle, mag: 1 }; };

    const viewCell = (l, c, v, d, gname, depth) => {
      const key = `${l}/${c}/${v}`;
      if (names.has(key)) return names.get(key);
      if (depth > 40) { errors.push('hierarchy too deep at ' + key); return null; }
      const t = ws.techOf(l) || techId;
      let name = gname || c;
      if (outLib.cells.has(name)) name = `${l}__${c}`;
      names.set(key, name);
      const nc = { name, boundaries: [], paths: [], texts: [], srefs: [], arefs: [] };
      // the imported GDS below the shapes: its top cell becomes this cell
      if (d.gds) {
        const path = Host.path.join(ws.viewDir(l, c, v), d.gds);
        const src = readGds(path);
        if (!src) errors.push(`${c}: cannot read ${d.gds}`);
        else {
          const top = d.gdsTop || GDS.topCells(src)[0];
          const sc = src.cells.get(top);
          const s = gdsScale(src);
          const S = (a) => Int32Array.from(a, (x) => Math.round(x * s));
          for (const b of sc.boundaries) nc.boundaries.push({ ...b, xy: S(b.xy) });
          for (const p of sc.paths) nc.paths.push({ ...p, w: Math.round(p.w * s), xy: S(p.xy) });
          for (const x of sc.texts) nc.texts.push({ ...x, x: Math.round(x.x * s), y: Math.round(x.y * s) });
          for (const r of sc.srefs) { const n = copyGds(src, r.sname); if (n) nc.srefs.push({ ...r, sname: n, x: Math.round(r.x * s), y: Math.round(r.y * s) }); }
          for (const a of sc.arefs) { const n = copyGds(src, a.sname); if (n) nc.arefs.push({ ...a, sname: n, xy: a.xy.map((q) => Math.round(q * s)) }); }
        }
      }
      for (const s of d.shapes || []) {
        if (s.t === 'rect') { const b = Geom.normRect(...s.b); nc.boundaries.push({ l: s.l[0], d: s.l[1], xy: GDS.rectXY(...b.map(Math.round)) }); }
        else if (s.t === 'poly') nc.boundaries.push({ l: s.l[0], d: s.l[1], xy: GDS.polyXY(s.pts) });
        else if (s.t === 'path') nc.paths.push({ l: s.l[0], d: s.l[1], w: Math.round(s.w), pt: s.ext ? 2 : 0, xy: Int32Array.from(s.pts.flat().map(Math.round)) });
        else if (s.t === 'label') nc.texts.push({ l: s.l[0], t: s.l[1], x: Math.round(s.x), y: Math.round(s.y), s: s.text });
        else if (s.t === 'via') for (const r of viaShapes(t, s)) nc.boundaries.push({ l: r.l[0], d: r.l[1], xy: GDS.rectXY(...r.b) });
      }
      for (const p of d.pins || []) {
        const met = Tech.metal(t, p.metal);
        if (!met) { errors.push(`pin ${p.name}: no layer ${p.metal}`); continue; }
        const b = Geom.normRect(...p.b).map(Math.round);
        nc.boundaries.push({ l: met.pin[0], d: met.pin[1], xy: GDS.rectXY(...b) });
        nc.texts.push({ l: met.text[0], t: met.text[1], x: Math.round((b[0] + b[2]) / 2), y: Math.round((b[1] + b[3]) / 2), s: p.name });
      }
      for (const i of d.instances || []) {
        const dev = Tech.device(i.lib, i.cell);
        let n = null;
        if (dev && dev.layout) {
          const pc = pcellOf(ws, i);
          if (!pc || pc.error) { errors.push(pc ? pc.error : `${i.name}: no layout generator`); continue; }
          const src = readGds(pc.gds);
          if (!src) { errors.push(`${i.name}: device layout not generated`); continue; }
          n = copyGds(src, pc.cellName);
        } else if (ws.isStdcell(i.lib)) {
          const tt = (Tech.refLib(i.lib) || {}).tech;
          const src = stdcellGds(tt);
          if (!src) { errors.push(`${i.name}: no standard-cell GDS`); continue; }
          n = copyGds(src, i.cell);
        } else {
          const sub = ws.read(i.lib, i.cell, i.view || 'layout');
          if (!sub) { errors.push(`${i.name}: ${i.lib} ${i.cell} has no ${i.view || 'layout'} view`); continue; }
          n = viewCell(i.lib, i.cell, i.view || 'layout', sub, null, depth + 1);
        }
        if (n) nc.srefs.push(sref(n, i));
      }
      add(nc);
      return name;
    };
    const d = data || ws.read(lib, cell, view);
    if (!d) return { ok: false, errors: ['cannot read the layout'] };
    viewCell(lib, cell, view, d, cell, 0);
    // top cell first
    outLib.order = [cell, ...outLib.order.filter((n) => n !== cell)];
    const err = Host.fs.writeBinary(outPath, GDS.write(outLib));
    if (err) errors.push(err);
    // names: 'lib/cell/view' -> the GDS cell name of each layout of the hierarchy (the flow's black boxes refer to them)
    return { ok: !errors.length, errors, top: cell, cells: outLib.cells.size, path: outPath, names: Object.fromEntries(names) };
  }

  return { viaShapes, pathRects, pcellOf, pcellDir, readGds, stdcellGds, instMaster, viewMaster, fillMaster, shapeInto, getMaster, emptyMaster,
    gdsCellMaster, gdsScale, invalidate, missingPcells, deviceTree, exportGds, lk, hash };
})();

if (typeof module !== 'undefined') module.exports = { LayoutDB };
