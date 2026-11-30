'use strict';
/* global Geom, Tech */
// Canvas drawing of symbols and schematic primitives. view = { scale, ox, oy }: screen = (ox + x*scale, oy - y*scale).

const Draw = (() => {
  const sx = (v, x) => v.ox + x * v.scale;
  const sy = (v, y) => v.oy - y * v.scale;
  const FONT = '"Segoe UI", system-ui, sans-serif';
  const MONO = '"Cascadia Mono", Consolas, monospace';

  function text(ctx, v, x, y, s, size, color, anchor = 'start', baseline = 'middle', font = FONT) {
    const px = size * v.scale;
    if (px < 4.5) return;
    ctx.fillStyle = color;
    ctx.font = `${Math.min(px, 64).toFixed(1)}px ${font}`;
    ctx.textAlign = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left';
    ctx.textBaseline = baseline;
    ctx.fillText(s, sx(v, x), sy(v, y));
  }

  // anchor of a text after an orientation: mirrored horizontally -> start/end swap
  function anchorFor(o, anchor) {
    if (anchor === 'middle') return anchor;
    const [dx] = Geom.apply(o, 1, 0);
    if (dx < -0.5) return anchor === 'start' ? 'end' : 'start';
    return anchor;
  }

  function path(ctx, v, T, pts) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => { const [a, b] = Geom.tx(T, x, y); if (i) ctx.lineTo(sx(v, a), sy(v, b)); else ctx.moveTo(sx(v, a), sy(v, b)); });
  }

  // label texts of an instance
  function labelText(lab, inst) {
    if (!inst) return lab.kind === 'cell' ? (lab.title || '') : '';
    if (lab.kind === 'name') return [inst.name];
    if (lab.kind === 'cell') return [lab.title || inst.cell];
    if (lab.kind === 'net') return [(inst.params && inst.params.net) || 'vdd'];
    if (lab.kind === 'params') {
      const d = Tech.device(inst.lib, inst.cell);
      // cell instances (Verilog-A modules) show the parameters set on the instance
      if (!d) return Object.entries(inst.params || {}).filter(([, v]) => v != null && String(v) !== '').map(([k, v]) => `${k}=${v}`);
      const p = { ...Tech.defaultParams(d), ...(inst.params || {}) };
      return (d.show || []).filter((k) => p[k] != null && String(p[k]) !== '').map((k) => `${k}=${p[k]}`);
    }
    return [];
  }

  // sym in world coordinates under transform T. opts: { color, pinColor, nameColor, paramColor, lw, inst, showPins }
  function symbol(ctx, v, sym, T, opts = {}) {
    const lw = opts.lw || Math.max(1, Math.min(2.2, v.scale * 0.16));
    ctx.lineWidth = lw;
    ctx.strokeStyle = opts.color;
    ctx.fillStyle = opts.color;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const s of sym.shapes) {
      if (s.t === 'line') { path(ctx, v, T, s.pts); ctx.stroke(); }
      else if (s.t === 'poly') { path(ctx, v, T, s.pts); ctx.closePath(); if (s.fill) ctx.fill(); else ctx.stroke(); }
      else if (s.t === 'rect') {
        const [x1, y1, x2, y2] = s.b;
        path(ctx, v, T, [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]); ctx.closePath();
        if (s.fill) { ctx.globalAlpha = 0.15; ctx.fill(); ctx.globalAlpha = 1; }
        ctx.stroke();
      } else if (s.t === 'circle') {
        const [cx, cy] = Geom.tx(T, s.c[0], s.c[1]);
        ctx.beginPath(); ctx.arc(sx(v, cx), sy(v, cy), s.r * v.scale, 0, Math.PI * 2);
        if (s.fill) ctx.fill(); else ctx.stroke();
      } else if (s.t === 'arc') {
        const pts = [];
        const n = 16;
        for (let i = 0; i <= n; i++) {
          const a = ((s.a1 + ((s.a2 - s.a1) * i) / n) * Math.PI) / 180;
          pts.push([s.c[0] + s.r * Math.cos(a), s.c[1] + s.r * Math.sin(a)]);
        }
        path(ctx, v, T, pts); ctx.stroke();
      } else if (s.t === 'text') {
        const [x, y] = Geom.tx(T, s.x, s.y);
        text(ctx, v, x, y, s.text, s.size || 7, opts.textColor || opts.color, anchorFor(T.o, s.anchor || 'middle'));
      }
    }
    if (opts.showPins !== false) {
      ctx.fillStyle = opts.pinColor || opts.color;
      const r = Math.max(1.5, Math.min(3.5, v.scale * 0.22));
      for (const p of sym.pins) {
        const [x, y] = Geom.tx(T, p.x, p.y);
        ctx.fillRect(sx(v, x) - r, sy(v, y) - r, 2 * r, 2 * r);
      }
    }
    for (const lab of sym.labels || []) {
      const lines = labelText(lab, opts.inst);
      if (!lines.length) continue;
      const [x, y] = Geom.tx(T, lab.x, lab.y);
      const color = lab.kind === 'params' ? (opts.paramColor || opts.color) : lab.kind === 'name' ? (opts.nameColor || opts.color) : (opts.textColor || opts.color);
      const size = lab.kind === 'params' ? 6.5 : lab.kind === 'cell' ? 7.5 : 7;
      lines.forEach((s, i) => text(ctx, v, x, y - i * (size + 2), s, size, color, anchorFor(T.o, lab.anchor || 'start'), 'middle', lab.kind === 'params' ? MONO : FONT));
    }
  }

  // fit a world box into a canvas: returns view
  function fit(b, w, h, margin = 20) {
    const bw = Math.max(1, b[2] - b[0]), bh = Math.max(1, b[3] - b[1]);
    const scale = Math.min((w - 2 * margin) / bw, (h - 2 * margin) / bh);
    return { scale, ox: w / 2 - ((b[0] + b[2]) / 2) * scale, oy: h / 2 + ((b[1] + b[3]) / 2) * scale };
  }

  // a canvas sized for the device pixel ratio; returns its 2D context with the DPR transform set
  function prepCanvas(cv) {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  return { text, symbol, fit, prepCanvas, sx, sy, anchorFor, labelText, path, FONT, MONO };
})();

if (typeof module !== 'undefined') module.exports = { Draw };
