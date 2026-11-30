'use strict';
// GDSII stream reader and writer.
// Library: { name, uu (user units per database unit, e.g. 0.001 µm), dbm (meters per database unit, e.g. 1e-9),
//            cells: Map(name -> cell), order: [names] }
// Cell: { name, boundaries: [{ l, d, xy: Int32Array (x0 y0 x1 y1 ..., closed) }], paths: [{ l, d, w, pt, xy }],
//         texts: [{ l, t, x, y, s, mag, angle, reflect }], srefs: [{ sname, x, y, reflect, angle, mag }],
//         arefs: [{ sname, cols, rows, xy: [x0,y0, xc,yc, xr,yr], reflect, angle, mag }] }

const GDS = (() => {
  const R = {
    HEADER: 0x00, BGNLIB: 0x01, LIBNAME: 0x02, UNITS: 0x03, ENDLIB: 0x04, BGNSTR: 0x05, STRNAME: 0x06, ENDSTR: 0x07,
    BOUNDARY: 0x08, PATH: 0x09, SREF: 0x0A, AREF: 0x0B, TEXT: 0x0C, LAYER: 0x0D, DATATYPE: 0x0E, WIDTH: 0x0F, XY: 0x10,
    ENDEL: 0x11, SNAME: 0x12, COLROW: 0x13, NODE: 0x15, TEXTTYPE: 0x16, PRESENTATION: 0x17, STRING: 0x19, STRANS: 0x1A,
    MAG: 0x1B, ANGLE: 0x1C, PATHTYPE: 0x21, PROPATTR: 0x2B, PROPVALUE: 0x2C, BOX: 0x2D, BOXTYPE: 0x2E, BGNEXTN: 0x30, ENDEXTN: 0x31,
  };

  function real8(dv, o) {
    const b0 = dv.getUint8(o);
    if ((b0 & 0x7f) === 0 && dv.getUint32(o + 1) === 0 && dv.getUint16(o + 5) === 0 && dv.getUint8(o + 7) === 0) return 0;
    const sign = b0 & 0x80 ? -1 : 1;
    const exp = (b0 & 0x7f) - 64;
    let m = 0;
    for (let i = 1; i < 8; i++) m = m * 256 + dv.getUint8(o + i);
    return sign * (m / 2 ** 56) * 16 ** exp;
  }
  function encReal8(v) {
    const out = new Uint8Array(8);
    if (!v) return out;
    let sign = 0;
    if (v < 0) { sign = 0x80; v = -v; }
    let exp = 64;
    while (v >= 1) { v /= 16; exp++; }
    while (v < 1 / 16) { v *= 16; exp--; }
    let m = BigInt(Math.round(v * 2 ** 53)) << 3n;
    if (m >= 1n << 56n) m = (1n << 56n) - 1n;
    out[0] = sign | exp;
    for (let i = 7; i >= 1; i--) { out[i] = Number(m & 0xffn); m >>= 8n; }
    return out;
  }

  function read(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const lib = { name: '', uu: 0.001, dbm: 1e-9, cells: new Map(), order: [] };
    let cell = null, el = null, pos = 0;
    const str = (o, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = u8[o + i]; if (c) s += String.fromCharCode(c); } return s; };
    while (pos + 4 <= u8.length) {
      const len = dv.getUint16(pos);
      const rt = dv.getUint8(pos + 2);
      if (len < 4) break;
      const o = pos + 4, n = len - 4;
      switch (rt) {
        case R.LIBNAME: lib.name = str(o, n); break;
        case R.UNITS: lib.uu = real8(dv, o); lib.dbm = real8(dv, o + 8); break;
        case R.BGNSTR: cell = { name: '', boundaries: [], paths: [], texts: [], srefs: [], arefs: [] }; break;
        case R.STRNAME: if (cell) { cell.name = str(o, n); lib.cells.set(cell.name, cell); lib.order.push(cell.name); } break;
        case R.ENDSTR: cell = null; break;
        case R.BOUNDARY: case R.BOX: el = { kind: 'b', l: 0, d: 0 }; break;
        case R.PATH: el = { kind: 'p', l: 0, d: 0, w: 0, pt: 0 }; break;
        case R.SREF: el = { kind: 's', reflect: false, angle: 0, mag: 1 }; break;
        case R.AREF: el = { kind: 'a', reflect: false, angle: 0, mag: 1 }; break;
        case R.TEXT: el = { kind: 't', l: 0, t: 0, reflect: false, angle: 0, mag: 1 }; break;
        case R.NODE: el = { kind: 'n' }; break;
        case R.LAYER: if (el) el.l = dv.getInt16(o); break;
        case R.DATATYPE: case R.BOXTYPE: if (el) el.d = dv.getInt16(o); break;
        case R.TEXTTYPE: if (el) el.t = dv.getInt16(o); break;
        case R.WIDTH: if (el) el.w = dv.getInt32(o); break;
        case R.PATHTYPE: if (el) el.pt = dv.getInt16(o); break;
        case R.BGNEXTN: if (el) el.bx = dv.getInt32(o); break;
        case R.ENDEXTN: if (el) el.ex = dv.getInt32(o); break;
        case R.SNAME: if (el) el.sname = str(o, n); break;
        case R.STRING: if (el) el.s = str(o, n); break;
        case R.STRANS: if (el) el.reflect = !!(dv.getUint16(o) & 0x8000); break;
        case R.MAG: if (el) el.mag = real8(dv, o); break;
        case R.ANGLE: if (el) el.angle = real8(dv, o); break;
        case R.COLROW: if (el) { el.cols = dv.getInt16(o); el.rows = dv.getInt16(o + 2); } break;
        case R.XY: if (el) { const k = n / 4; const a = new Int32Array(k); for (let i = 0; i < k; i++) a[i] = dv.getInt32(o + 4 * i); el.xy = a; } break;
        case R.ENDEL:
          if (el && cell) {
            if (el.kind === 'b' && el.xy) cell.boundaries.push({ l: el.l, d: el.d, xy: el.xy });
            else if (el.kind === 'p' && el.xy) cell.paths.push({ l: el.l, d: el.d, w: el.w, pt: el.pt, xy: el.xy, bx: el.bx, ex: el.ex });
            else if (el.kind === 's' && el.xy) cell.srefs.push({ sname: el.sname, x: el.xy[0], y: el.xy[1], reflect: el.reflect, angle: el.angle, mag: el.mag });
            else if (el.kind === 'a' && el.xy) cell.arefs.push({ sname: el.sname, cols: el.cols, rows: el.rows, xy: [...el.xy], reflect: el.reflect, angle: el.angle, mag: el.mag });
            else if (el.kind === 't' && el.xy) cell.texts.push({ l: el.l, t: el.t, x: el.xy[0], y: el.xy[1], s: el.s || '', reflect: el.reflect, angle: el.angle, mag: el.mag });
          }
          el = null;
          break;
        case R.ENDLIB: pos = u8.length; continue;
        default: break;
      }
      pos += len;
    }
    return lib;
  }

  function topCells(lib) {
    const used = new Set();
    for (const c of lib.cells.values()) { for (const s of c.srefs) used.add(s.sname); for (const a of c.arefs) used.add(a.sname); }
    return lib.order.filter((n) => !used.has(n));
  }

  // ------------------------------------------------------------ writer
  class Writer {
    constructor() { this.buf = new Uint8Array(1 << 16); this.n = 0; }
    grow(k) { if (this.n + k > this.buf.length) { const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k + 1024)); b.set(this.buf.subarray(0, this.n)); this.buf = b; } }
    rec(type, dtype, payload) {
      const len = 4 + payload.length;
      this.grow(len);
      this.buf[this.n] = len >> 8; this.buf[this.n + 1] = len & 255; this.buf[this.n + 2] = type; this.buf[this.n + 3] = dtype;
      this.buf.set(payload, this.n + 4);
      this.n += len;
    }
    none(type) { this.rec(type, 0, new Uint8Array(0)); }
    i16(type, vals) { const p = new Uint8Array(vals.length * 2); const dv = new DataView(p.buffer); vals.forEach((v, i) => dv.setInt16(i * 2, v)); this.rec(type, 2, p); }
    u16bits(type, v) { const p = new Uint8Array(2); new DataView(p.buffer).setUint16(0, v); this.rec(type, 1, p); }
    i32(type, vals) {
      // XY records hold at most 8191 points; callers split polygons that are larger
      const p = new Uint8Array(vals.length * 4); const dv = new DataView(p.buffer); for (let i = 0; i < vals.length; i++) dv.setInt32(i * 4, Math.round(vals[i])); this.rec(type, 3, p);
    }
    r8(type, vals) { const p = new Uint8Array(vals.length * 8); vals.forEach((v, i) => p.set(encReal8(v), i * 8)); this.rec(type, 5, p); }
    s(type, text) { let t = String(text); if (t.length % 2) t += '\0'; const p = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) p[i] = t.charCodeAt(i) & 255; this.rec(type, 6, p); }
    bytes() { return this.buf.slice(0, this.n); }
  }

  function stamp() {
    const d = new Date();
    return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()];
  }

  function strans(w, e) {
    const mag = e.mag && e.mag !== 1, ang = e.angle && e.angle % 360 !== 0;
    if (!e.reflect && !mag && !ang) return;
    w.u16bits(R.STRANS, e.reflect ? 0x8000 : 0);
    if (mag) w.r8(R.MAG, [e.mag]);
    if (ang) w.r8(R.ANGLE, [e.angle]);
  }

  function write(lib) {
    const w = new Writer();
    w.i16(R.HEADER, [600]);
    const t = stamp();
    w.i16(R.BGNLIB, [...t, ...t]);
    w.s(R.LIBNAME, lib.name || 'ICDESIGNER');
    w.r8(R.UNITS, [lib.uu || 0.001, lib.dbm || 1e-9]);
    const order = lib.order && lib.order.length ? lib.order : [...lib.cells.keys()];
    for (const name of order) {
      const c = lib.cells.get(name);
      if (!c) continue;
      w.i16(R.BGNSTR, [...t, ...t]);
      w.s(R.STRNAME, c.name);
      for (const b of c.boundaries || []) {
        w.none(R.BOUNDARY); w.i16(R.LAYER, [b.l]); w.i16(R.DATATYPE, [b.d]); w.i32(R.XY, b.xy); w.none(R.ENDEL);
      }
      for (const p of c.paths || []) {
        w.none(R.PATH); w.i16(R.LAYER, [p.l]); w.i16(R.DATATYPE, [p.d]);
        if (p.pt) w.i16(R.PATHTYPE, [p.pt]);
        w.i32(R.WIDTH, [p.w]); w.i32(R.XY, p.xy); w.none(R.ENDEL);
      }
      for (const s of c.srefs || []) {
        w.none(R.SREF); w.s(R.SNAME, s.sname); strans(w, s); w.i32(R.XY, [s.x, s.y]); w.none(R.ENDEL);
      }
      for (const a of c.arefs || []) {
        w.none(R.AREF); w.s(R.SNAME, a.sname); strans(w, a); w.i16(R.COLROW, [a.cols, a.rows]); w.i32(R.XY, a.xy); w.none(R.ENDEL);
      }
      for (const x of c.texts || []) {
        w.none(R.TEXT); w.i16(R.LAYER, [x.l]); w.i16(R.TEXTTYPE, [x.t || 0]);
        if (x.size) w.u16bits(R.PRESENTATION, 0);
        strans(w, { reflect: x.reflect, angle: x.angle, mag: x.mag });
        w.i32(R.XY, [x.x, x.y]); w.s(R.STRING, x.s); w.none(R.ENDEL);
      }
      w.none(R.ENDSTR);
    }
    w.none(R.ENDLIB);
    return w.bytes();
  }

  // closed Int32Array polygon from a rectangle
  const rectXY = (x1, y1, x2, y2) => Int32Array.from([x1, y1, x2, y1, x2, y2, x1, y2, x1, y1]);
  function polyXY(pts) {
    const a = [];
    for (const [x, y] of pts) a.push(Math.round(x), Math.round(y));
    if (pts.length && (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1])) a.push(Math.round(pts[0][0]), Math.round(pts[0][1]));
    return Int32Array.from(a);
  }

  return { read, write, topCells, rectXY, polyXY, encReal8 };
})();

if (typeof module !== 'undefined') module.exports = { GDS };
