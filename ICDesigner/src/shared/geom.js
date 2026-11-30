'use strict';
// Orientations and transforms. World coordinates are y-up (as in GDS) in all editors.
// Orientation names: R0 R90 R180 R270 (counterclockwise), MX (mirror about the x axis,
// y -> -y), MY (x -> -x), MXR90 (MX, then R90), MYR90 (MY, then R90). GDS: reflect about x, then rotate.

const Geom = (() => {
  const M = {
    R0: [1, 0, 0, 1], R90: [0, -1, 1, 0], R180: [-1, 0, 0, -1], R270: [0, 1, -1, 0],
    MX: [1, 0, 0, -1], MY: [-1, 0, 0, 1], MXR90: [0, 1, 1, 0], MYR90: [0, -1, -1, 0],
  };
  const NAMES = Object.keys(M);
  const byKey = new Map(NAMES.map((n) => [M[n].join(','), n]));
  const mat = (o) => M[o] || M.R0;
  const apply = (o, x, y) => { const m = mat(o); return [m[0] * x + m[1] * y, m[2] * x + m[3] * y]; };
  const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3]];
  // orientation of "o2 first, then o1"
  const compose = (o1, o2) => byKey.get(mul(mat(o1), mat(o2)).join(',')) || 'R0';
  const inverse = (o) => NAMES.find((n) => compose(n, o) === 'R0');
  const isMirrored = (o) => { const m = mat(o); return m[0] * m[3] - m[1] * m[2] < 0; };

  // transform T = { o, x, y }: p -> mat(o) p + (x, y)
  const T0 = { o: 'R0', x: 0, y: 0 };
  const tx = (T, x, y) => { const [a, b] = apply(T.o, x, y); return [a + T.x, b + T.y]; };
  // T1 after T2
  const tcompose = (T1, T2) => { const [x, y] = tx(T1, T2.x, T2.y); return { o: compose(T1.o, T2.o), x, y }; };
  const tinverse = (T) => { const oi = inverse(T.o); const [x, y] = apply(oi, -T.x, -T.y); return { o: oi, x, y }; };

  // bounding boxes [x1, y1, x2, y2]
  const bboxEmpty = () => [Infinity, Infinity, -Infinity, -Infinity];
  const bboxAdd = (b, x, y) => { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; return b; };
  const bboxUnion = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  const bboxValid = (b) => b && b[0] <= b[2] && b[1] <= b[3];
  const bboxTx = (T, b) => {
    const r = bboxEmpty();
    for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]]) { const p = tx(T, x, y); bboxAdd(r, p[0], p[1]); }
    return r;
  };
  const bboxHit = (b, x, y, tol = 0) => x >= b[0] - tol && x <= b[2] + tol && y >= b[1] - tol && y <= b[3] + tol;
  const bboxOverlap = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
  const bboxInside = (inner, outer) => inner[0] >= outer[0] && inner[2] <= outer[2] && inner[1] >= outer[1] && inner[3] <= outer[3];
  const normRect = (x1, y1, x2, y2) => [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];

  // distance from point to segment
  function segDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = x1 + t * dx, qy = y1 + t * dy;
    return Math.hypot(px - qx, py - qy);
  }
  // is (px,py) on the axis-parallel or general segment, within tol
  const onSeg = (px, py, x1, y1, x2, y2, tol = 0.01) => segDist(px, py, x1, y1, x2, y2) <= tol;
  function pointInPoly(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  // GDS STRANS <-> orientation
  function fromGds(reflect, angle) {
    const a = ((Math.round(angle / 90) % 4) + 4) % 4;
    if (!reflect) return ['R0', 'R90', 'R180', 'R270'][a];
    return ['MX', 'MXR90', 'MY', 'MYR90'][a];
  }
  function toGds(o) {
    switch (o) {
      case 'R90': return { reflect: false, angle: 90 };
      case 'R180': return { reflect: false, angle: 180 };
      case 'R270': return { reflect: false, angle: 270 };
      case 'MX': return { reflect: true, angle: 0 };
      case 'MXR90': return { reflect: true, angle: 90 };
      case 'MY': return { reflect: true, angle: 180 };
      case 'MYR90': return { reflect: true, angle: 270 };
      default: return { reflect: false, angle: 0 };
    }
  }

  const snap = (v, g) => Math.round(v / g) * g;

  return {
    NAMES, mat, apply, compose, inverse, isMirrored, T0, tx, tcompose, tinverse,
    bboxEmpty, bboxAdd, bboxUnion, bboxValid, bboxTx, bboxHit, bboxOverlap, bboxInside, normRect,
    segDist, onSeg, pointInPoly, fromGds, toGds, snap,
    rotate: (o) => compose('R90', o), mirrorX: (o) => compose('MX', o), mirrorY: (o) => compose('MY', o),
  };
})();

if (typeof module !== 'undefined') module.exports = { Geom };
