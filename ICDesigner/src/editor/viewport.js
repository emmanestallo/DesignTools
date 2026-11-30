'use strict';
/* global Draw */
// Pan and zoom of a canvas over y-up world coordinates. Wheel zooms at the cursor (Shift+wheel pans
// sideways, Ctrl+wheel pans vertically), middle-drag pans, right-drag zooms to a box. The owner gets
// world-coordinate mouse events through the handlers it sets.

class Viewport {
  constructor(canvas, { minScale = 1e-4, maxScale = 400, onChange = null } = {}) {
    this.cv = canvas;
    this.scale = 2;
    this.ox = 0;
    this.oy = 0;
    this.minScale = minScale;
    this.maxScale = maxScale;
    this.onChange = onChange;
    this.zoomBox = null;
    this.w = 1; this.h = 1;
    this._bind();
  }
  get view() { return { scale: this.scale, ox: this.ox, oy: this.oy }; }
  toWorld(sx, sy) { return [(sx - this.ox) / this.scale, (this.oy - sy) / this.scale]; }
  toScreen(x, y) { return [this.ox + x * this.scale, this.oy - y * this.scale]; }
  eventPos(e) { const r = this.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  worldOf(e) { const [sx, sy] = this.eventPos(e); return this.toWorld(sx, sy); }
  visibleBox() { const [x1, y2] = this.toWorld(0, 0), [x2, y1] = this.toWorld(this.w, this.h); return [x1, y1, x2, y2]; }
  changed() { if (this.onChange) this.onChange(); }

  zoomAt(f, sx = this.w / 2, sy = this.h / 2) {
    const s = Math.max(this.minScale, Math.min(this.maxScale, this.scale * f));
    const [wx, wy] = this.toWorld(sx, sy);
    this.scale = s;
    this.ox = sx - wx * s;
    this.oy = sy + wy * s;
    this.changed();
  }
  pan(dx, dy) { this.ox += dx; this.oy += dy; this.changed(); }
  measure() {
    if (this.cv.clientWidth > 0) { this.w = this.cv.clientWidth; this.h = this.cv.clientHeight; }
    return this.w > 20 && this.h > 20;
  }
  fit(b, margin = 40) {
    if (!b || !(b[2] >= b[0])) return;
    // the canvas may not be laid out yet: fit when it is
    if (!this.measure()) { this.pendingFit = [b, margin]; return; }
    this.pendingFit = null;
    const v = Draw.fit(b, this.w, this.h, margin);
    this.scale = Math.max(this.minScale, Math.min(this.maxScale, v.scale));
    this.ox = this.w / 2 - ((b[0] + b[2]) / 2) * this.scale;
    this.oy = this.h / 2 + ((b[1] + b[3]) / 2) * this.scale;
    this.changed();
  }
  centerOn(x, y) { this.measure(); this.ox = this.w / 2 - x * this.scale; this.oy = this.h / 2 + y * this.scale; this.changed(); }

  prep() {
    const r = Draw.prepCanvas(this.cv);
    this.w = r.w; this.h = r.h;
    if (this.pendingFit && this.w > 20 && this.h > 20) { const [b, m] = this.pendingFit; this.pendingFit = null; this.onChange = this.onChange || null; this.fit(b, m); }
    return r.ctx;
  }

  _bind() {
    const cv = this.cv;
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [sx, sy] = this.eventPos(e);
      if (e.shiftKey) this.pan(-e.deltaY, 0);
      else if (e.ctrlKey) this.pan(0, -e.deltaY);
      else this.zoomAt(Math.pow(1.0015, -e.deltaY), sx, sy);
    }, { passive: false });
    cv.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        let [lx, ly] = [e.clientX, e.clientY];
        const move = (ev) => { this.pan(ev.clientX - lx, ev.clientY - ly); lx = ev.clientX; ly = ev.clientY; };
        const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      } else if (e.button === 2) {
        const [x0, y0] = this.eventPos(e);
        let moved = false;
        const move = (ev) => {
          const [x, y] = this.eventPos(ev);
          if (Math.abs(x - x0) + Math.abs(y - y0) > 6) moved = true;
          this.zoomBox = moved ? [x0, y0, x, y] : null;
          this.changed();
        };
        const up = (ev) => {
          window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
          const zb = this.zoomBox;
          this.zoomBox = null;
          if (moved && zb) {
            const [ax, ay] = this.toWorld(zb[0], zb[1]), [bx, by] = this.toWorld(zb[2], zb[3]);
            this.fit([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)], 10);
            this._suppressMenu = true;
          } else this.changed();
          void ev;
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      }
    });
    cv.addEventListener('contextmenu', (e) => {
      if (this._suppressMenu) { this._suppressMenu = false; e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
  }

  drawZoomBox(ctx, color) {
    if (!this.zoomBox) return;
    const [a, b, c, d] = this.zoomBox;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.min(a, c) + 0.5, Math.min(b, d) + 0.5, Math.abs(c - a), Math.abs(d - b));
    ctx.setLineDash([]);
  }
}

if (typeof module !== 'undefined') module.exports = { Viewport };
