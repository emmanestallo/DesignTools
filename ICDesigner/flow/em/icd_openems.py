#!/usr/bin/env python3
"""ICDesigner EM runner: S-parameters of a layout with openEMS through the PDK's gds2openEMS workflow.

    openems-python icd_openems.py <job.json>

Runs under the Python of the openEMS install (CSXCAD, openEMS, gdspy, shapely, numpy). The gds2openEMS modules are
imported from the PDK (job "workflow" folder, GPL-3) and called, not copied. Nothing is written into the PDK.

job.json (written by src/shared/em.js EM.job()):
  mode       "mesh": model and mesh of the first excitation, mesh.json; no solve
             "run":  one excitation per port, the N x N S matrix as <top>.s<N>p, result.json
  workflow   <pdk>/libs.tech/openems/workflow (holds modules/)
  stackup    XML stackup file
  gds, top   the exported layout (any GDS unit: converted here), its top cell
  work       output folder
  fstart, fstop (Hz), numfreq, refined_cellsize, margin, merge_polygon_size (um), cells_per_wavelength,
  energy_limit (dB), boundaries [6], numThreads
  time_limit (s per excitation, 0: none): the solver is stopped then; result.json flags the excitation not converged
  gap_check  "refuse" (default): conductors of one layer that the mesh joins (checked edge by edge on the final mesh,
             after splitting cells wider than the cell around gaps with an effective gap g / (|nx| + |ny|) of at
             least one cell) stop the job before mesh.json and the solve; "warn": it is a warning (a marginal gap,
             effective gap under 1.25 cells, always is)
  ports      [{ n, name, gds (port layer), type: "inplane"|"via", layer | from, to, dir, z0, b: [x1,y1,x2,y2] nm }]
  extra      [{ gds, layer, b: [x1,y1,x2,y2] nm }]   rectangles added to the model (SUBGND reference patch)
  stamp      hash of the layout and setup (copied into mesh.json and result.json)

Output: log lines (the solver's progress lines among them), "##EM {json}" event lines (excitation, excitation_end),
then one line "##ICD {json}". The same output goes to em_mesh.log or em_run.log in the work folder (one per mode, so
that a mesh preview keeps the last run's log). Exit code 0 only on success.
"""
import ctypes
import json
import math
import os
import re
import shutil
import struct
import sys
import threading
import time
from collections import deque

# the PDK folder stays untouched (no __pycache__) and plots never open a window
sys.dont_write_bytecode = True
os.environ.setdefault('MPLBACKEND', 'Agg')

UM = 1e-6        # workflow length unit (settings['unit']): 1 um
NM_PER_UM = 1000.0
RESERVED = range(201, 241)   # GDS port layers 200 + n, n = 1..40 (datatype 0)
EPS = 0.1        # nm, contact tolerance of the port checks (below the 1 nm database grid)


class RunError(Exception):
    pass


def emit(tag, obj):
    sys.stdout.write(tag + ' ' + json.dumps(obj) + '\n')
    sys.stdout.flush()


def log(msg):
    sys.stdout.write(str(msg) + '\n')
    sys.stdout.flush()


# ---------------------------------------------------------------- output capture
# openEMS (C++) writes to the C library's stdout, which is block-buffered when stdout is a pipe: the progress lines
# would arrive minutes late. Line buffering fixes that. Python and C output both go through one pipe read by a thread
# that forwards every chunk at once, keeps a log file and the last lines, and reads the solver's numbers.

_libc = ctypes.CDLL(None)


def c_line_buffered():
    try:
        out = ctypes.c_void_p.in_dll(_libc, 'stdout')
        _libc.setvbuf(out, None, 1, 0)    # _IOLBF
    except (ValueError, AttributeError, OSError):
        pass


class Capture:
    PATTERNS = {
        'iterations': re.compile(r'Time for (\d+) iterations'),
        'endcrit': re.compile(r'end-criteria of .* reached after (\d+) timesteps'),
        'dt': re.compile(r'FDTD timestep is: ([-+0-9.eE]+) s'),
        'exclen': re.compile(r'Excitation signal length is: (\d+) timesteps'),
        'size': re.compile(r'FDTD simulation size: (\d+)x(\d+)x(\d+)'),
        # the last progress line (timestep, energy in dB below its peak) and the end-criterion line's energy
        'progress': re.compile(r'Timestep:\s*(\d+)\s*\|\|.*Energy:\s*~?\s*[-+0-9.eE]+\s*\(\s*(-?)\s*([0-9.]+)\s*dB\s*\)'),
        'enddb': re.compile(r'end-criteria of .* reached after (\d+) timesteps\s*\(\s*(-?)\s*([0-9.]+)\s*dB\s*\)'),
        'maxts': re.compile(r'Max\. number of timesteps was reached'),
    }
    ENGINE = re.compile(r'Running FDTD engine')     # the operator is set up, the timesteps begin

    def __init__(self, logfile):
        self.tail = deque(maxlen=40)
        self.found = {}
        self.lock = threading.Lock()
        self.engine = threading.Event()             # set when the solver starts its timesteps (cleared by take())
        sys.stdout.flush()
        sys.stderr.flush()
        _libc.fflush(None)
        self.out = os.dup(1)
        self.err = os.dup(2)
        r, w = os.pipe()
        os.dup2(w, 1)
        os.dup2(w, 2)
        os.close(w)
        self.log = open(logfile, 'wb')     # one log per mode (em_mesh.log, em_run.log), written anew by each job
        self.thread = threading.Thread(target=self._pump, args=(r,), daemon=True)
        self.thread.start()

    def _pump(self, r):
        buf = b''
        while True:
            try:
                chunk = os.read(r, 65536)
            except OSError:
                break
            if not chunk:
                break
            os.write(self.out, chunk)
            self.log.write(chunk)
            self.log.flush()
            buf += chunk
            *lines, buf = buf.split(b'\n')
            for raw in lines:
                self._line(raw.decode('utf-8', 'replace').rstrip('\r'))
        if buf:
            self._line(buf.decode('utf-8', 'replace'))
        os.close(r)

    def _line(self, line):
        with self.lock:
            self.tail.append(line)
            for k, rx in self.PATTERNS.items():
                m = rx.search(line)
                if m:
                    self.found[k] = m.groups()
            if self.ENGINE.search(line):
                self.engine.set()

    def take(self):
        """The solver numbers seen since the last call."""
        sys.stdout.flush()
        _libc.fflush(None)
        time.sleep(0.05)    # let the reader thread catch up with the pipe
        with self.lock:
            f, self.found = self.found, {}
            self.engine.clear()
        return f

    def last_lines(self, n=12):
        with self.lock:
            return [l for l in self.tail if l.strip()][-n:]

    def close(self):
        sys.stdout.flush()
        sys.stderr.flush()
        _libc.fflush(None)
        os.dup2(self.out, 1)
        os.dup2(self.err, 2)
        self.thread.join(5)
        os.close(self.out)
        os.close(self.err)
        self.log.close()


# ---------------------------------------------------------------- model GDS

def real8(v):
    """GDSII 8-byte real (excess-64, base 16), the encoding ICDesigner's own GDS writer uses (src/shared/gds.js)."""
    if v == 0:
        return b'\0' * 8
    s, v, e = (0x80 if v < 0 else 0), abs(v), 64
    while v >= 1:
        v /= 16
        e += 1
    while v < 1 / 16:
        v *= 16
        e -= 1
    m = int(round(v * 2 ** 53)) << 3
    return struct.pack('>Q', ((s | e) << 56) | min(m, (1 << 56) - 1))


def write_flat_gds(path, top, shapes):
    """One cell of BOUNDARY elements; shapes: { (layer, datatype): [[(x, y), ...] integer nm] }.
    Units: database unit 1 nm, user unit 1 um (UNITS 0.001 / 1e-9), the same as ICDesigner's export, so the workflow
    reads the coordinates as nm * 0.001 = um exactly like the exported file."""
    out = bytearray()

    def rec(t, dt, payload=b''):
        out.extend(struct.pack('>HBB', 4 + len(payload), t, dt) + payload)

    def text(s):
        b = s.encode('ascii', 'replace')
        return b + (b'\0' if len(b) % 2 else b'')

    date = struct.pack('>12h', *([1970, 1, 1, 0, 0, 0] * 2))    # fixed: the same model gives the same bytes
    rec(0x00, 2, struct.pack('>h', 600))
    rec(0x01, 2, date)
    rec(0x02, 6, text('ICD_EM'))
    rec(0x03, 5, real8(0.001) + real8(1e-9))
    rec(0x05, 2, date)
    rec(0x06, 6, text(top))
    for (layer, dt) in sorted(shapes):
        for pts in shapes[(layer, dt)]:
            for part in split_points(pts):
                xy = [c for p in part for c in p] + list(part[0])
                rec(0x08, 0)
                rec(0x0D, 2, struct.pack('>h', layer))
                rec(0x0E, 2, struct.pack('>h', dt))
                rec(0x10, 3, struct.pack('>%di' % len(xy), *xy))
                rec(0x11, 0)
    rec(0x07, 0)
    rec(0x04, 0)
    with open(path, 'wb') as fh:
        fh.write(out)


def split_points(pts):
    """A BOUNDARY holds at most 8191 points (closing point included): larger polygons are fractured by gdspy."""
    if len(pts) <= 8000:
        return [pts]
    import gdspy
    parts = gdspy.Polygon([(x / NM_PER_UM, y / NM_PER_UM) for x, y in pts]).fracture(max_points=8000, precision=1e-3).polygons
    return [[(int(round(x * NM_PER_UM)), int(round(y * NM_PER_UM))) for x, y in q] for q in parts]


def build_model_gds(job, out_path, stack_layers, warnings):
    """Flattened layout + port rectangles + extra shapes -> out_path. Returns { (layer, datatype): [polygons] }, integer nm.

    Units: gdspy converts the exported file's coordinates into this library's user unit of 1 um (units='convert',
    whatever unit the file has); they are rounded back to integer nm (the layout database unit) here, flattening
    rotations included. Job rectangles arrive in nm. The model file has the export's units (write_flat_gds): the
    workflow's mesher compares coordinates for exact equality, so they must not pick up rounding noise."""
    import gdspy
    src = gdspy.GdsLibrary(unit=UM, precision=1e-9)
    try:
        src.read_gds(job['gds'], units='convert')
    except Exception as e:  # noqa: BLE001
        raise RunError('cannot read the exported GDS %s: %s' % (job['gds'], e))
    tops = src.top_level()
    if not tops:
        raise RunError('the exported GDS %s has no cells' % job['gds'])
    cell = src.cells.get(job.get('top')) or tops[0]
    cell.flatten()
    by_spec = cell.get_polygons(by_spec=True)
    # reserved port layers: shapes of the layout there would become extra port elements; a layer the stackup itself
    # uses (legacy SG13G2.xml: SUBGND on 210) is a drawing layer and stays
    reserved = [l for l in RESERVED if l not in stack_layers]
    removed = {}
    shapes = {}
    for (layer, dt), polys in by_spec.items():
        layer, dt = int(layer), int(dt)
        if dt == 0 and layer in reserved:
            removed[layer] = removed.get(layer, 0) + len(polys)
            continue
        lst = shapes.setdefault((layer, dt), [])
        for p in polys:
            lst.append([(int(round(x * NM_PER_UM)), int(round(y * NM_PER_UM))) for x, y in p])
    if removed:
        w = 'removed layout shapes on the reserved port layers: ' + ', '.join('%d/0 (%d)' % (l, n) for l, n in sorted(removed.items()))
        warnings.append(w)
        log('Warning: ' + w)
    if not any(dt == 0 and layer in stack_layers for (layer, dt) in shapes):
        raise RunError('the layout has no shapes on the layers of the stackup %s (drawing datatype 0)' % os.path.basename(job['stackup']))

    def rect(b):
        x1, y1, x2, y2 = (int(round(float(v))) for v in b)
        x1, x2 = min(x1, x2), max(x1, x2)
        y1, y2 = min(y1, y2), max(y1, y2)
        return [(x1, y1), (x1, y2), (x2, y2), (x2, y1)]

    for p in job['ports']:
        shapes.setdefault((int(p['gds']), 0), []).append(rect(p['b']))
    for x in job.get('extra') or []:
        shapes.setdefault((int(x['gds']), 0), []).append(rect(x['b']))
    write_flat_gds(out_path, cell.name, shapes)
    return shapes


def check_ports(job, shapes, stack, warnings):
    """Every port must touch metal: an in-plane port both of its ends (along dir) on its layer, a via port its
    from and to layers (GND: the bottom of the simulation box)."""
    from shapely.geometry import box, Polygon
    from shapely.strtree import STRtree
    trees = {}

    def tree(gds):
        if gds not in trees:
            polys = [Polygon(p) for p in shapes.get((gds, 0), [])]
            polys = [p if p.is_valid else p.buffer(0) for p in polys]
            trees[gds] = (STRtree(polys), polys) if polys else (None, [])
        return trees[gds]

    def touches(gds, geom):
        t, polys = tree(gds)
        if t is None:
            return False
        return len(t.query(geom, predicate='intersects')) > 0

    um = lambda v: v / NM_PER_UM   # noqa: E731
    for p in job['ports']:
        # nm, like the shapes
        x1, y1, x2, y2 = (float(v) for v in p['b'])
        x1, x2 = min(x1, x2), max(x1, x2)
        y1, y2 = min(y1, y2), max(y1, y2)
        tag = 'port %d%s' % (p['n'], ' (%s)' % p['name'] if p.get('name') else '')
        if p['type'] == 'inplane':
            g = stack[p['layer']]['gds']
            axis = p['dir'].lstrip('+-')
            if axis == 'x':
                ends = [('left', 'x = %g um' % um(x1), box(x1 - EPS, y1, x1 + EPS, y2)), ('right', 'x = %g um' % um(x2), box(x2 - EPS, y1, x2 + EPS, y2))]
            else:
                ends = [('bottom', 'y = %g um' % um(y1), box(x1, y1 - EPS, x2, y1 + EPS)), ('top', 'y = %g um' % um(y2), box(x1, y2 - EPS, x2, y2 + EPS))]
            for side, where, geom in ends:
                if not touches(g, geom):
                    raise RunError('%s does not touch metal: no %s (GDS %d/0) at its %s end (%s). An in-plane port bridges '
                                   'a gap between two %s shapes along %s.' % (tag, p['layer'], g, side, where, p['layer'], axis))
        else:
            foot = box(x1 - EPS, y1 - EPS, x2 + EPS, y2 + EPS)
            for which in ('from', 'to'):
                name = p[which]
                if name == 'GND':
                    continue
                g = stack[name]['gds']
                if not touches(g, foot):
                    raise RunError('%s does not touch metal: no %s (GDS %d/0) under its footprint [%g, %g, %g, %g] um (its "%s" layer).'
                                   % (tag, name, g, um(x1), um(y1), um(x2), um(y2), which))


# ---------------------------------------------------------------- gaps between conductors
# How openEMS 0.37 discretizes a conductor (its material, PEC and operator dumps; tests/em_gap_test.py holds a model of
# it): the E edge from mesh node (x_i, y_j) along x takes the conductivity of the lossy metal averaged over the four
# quarter cells around it, sampled at (x_i + dx/2, y_j + dy+/4) and (x_i + dx/2, y_j - dy-/4) (dy+, dy-: the cells above
# and below); an edge along y at (x_i +- dx/4, y_j + dy/2). One sample in metal makes the edge a conductor (a quarter of
# 3e7 S/m is still metal). PEC layers and sheets take the edge middle instead, (x_i + dx/2, y_j). Every sample of the
# edges at a node lies in its dual cell [x_i - dx-/2, x_i + dx+/2] x [y_j - dy-/2, y_j + dy+/2], so two conductors are
# joined exactly when the samples of one node fall on both: on two pieces of the metal inside its dual cell that are
# not one piece within the 3 x 3 dual cells around it (that would be the tip of a notch).
# With cells of at most c around a gap, the samples of a node are within c of each other in the Chebyshev metric, so
# two edges further apart than c in that metric stay apart. For two segments that distance is at least
# g_eff = g / (|nx| + |ny|) (g, n: the Euclidean gap and the unit vector across it: the difference of two convex sets
# lies beyond the plane normal to n through its point closest to the origin), with equality for facing parallel edges:
# any cell up to g_eff resolves the gap. The workflow's mesher does not keep cells of at most c, though: it joins lines
# closer than 0.8 c and fills diagonal edges only where they extend over more than 2 c, which leaves cells of up to
# about 2 c next to diagonal edges, where gaps with g_eff above the cell merged (2 of 3000 random layouts). Hence:
#  1. g_eff is measured before meshing (layer_gap, check_gaps), for the message and the marginal warning;
#  2. the workflow's mesh is checked node by node (mesh_sites); where a gap with g_eff >= c merges in cells wider than
#     c, those cells are split to at most c (refine_gap_mesh): the mesh gets the pitch the rule assumes there and
#     nothing else of it changes;
#  3. the job is refused when conductors are still joined on the final mesh (a gap with g_eff under the cell).
# A gap under the cell that the mesh keeps apart (an axis-parallel gap of 0.8 to 1 cell: its edges are mesh lines) is
# a warning. Measured: inductor3 with 2.1 um spacing (2.0966 um across its 45-degree edges, g_eff 1.4825 um) merged at
# c = 2 um (80 pH instead of 2 nH), resolved at c = 1.4 um.

GAP_TOUCH = 0.5   # nm: shapes closer than this touch (the database grid is 1 nm)
GAP_MARGIN = 1.25  # a cell within this factor of the effective gap is marginal (a warning)
GAP_TOL = 1e-3    # nm: a sample this close to a conductor's boundary is in it (openEMS counts the boundary in)
GAP_REFINE_ITER = 20   # rounds of mesh refinement at most (one is the usual case)


def layer_union(polys):
    """The conductor of one layer: the union of its polygons (nm; invalid ones repaired), or None."""
    import shapely
    from shapely.geometry import Polygon
    geoms = []
    for p in polys:
        if len(p) < 3:
            continue
        g = Polygon(p)
        if not g.is_valid:
            g = g.buffer(0)
        if not g.is_empty:
            geoms.append(g)
    return shapely.union_all(geoms) if geoms else None


def layer_gap(polys, radius):
    """The facing edge pair of one layer with the smallest effective gap g / (|nx| + |ny|), among pairs closer than
    radius (nm): polys [[(x, y), ...]] in nm. Returns (gap_nm, (x1, y1), (x2, y2), geff_nm) with the geometric gap and
    the two closest points, or None.

    The DRC "space" measure: the shapes are united (overlapping and touching shapes are one conductor), every boundary
    edge is a segment with the metal on its left (rings oriented), and a pair of edges counts when the edges are not
    neighbours on one ring, their closest points face each other across the space side of both edges and the midpoint
    between them lies outside the metal. This finds gaps between two shapes and within one shape (the turns of a spiral
    drawn as one polygon) and excludes a wire's own width. Candidate pairs come from an STR tree query within radius:
    O(n log n + k) for n edges and k candidate pairs, not O(n^2)."""
    import numpy as np
    import shapely
    from shapely.geometry.polygon import orient
    U = layer_union(polys)
    if U is None:
        return None
    parts = [g for g in getattr(U, 'geoms', [U]) if g.geom_type == 'Polygon' and not g.is_empty]
    if not parts:
        return None
    A, B, ring, idx, rlen = [], [], [], [], []
    r = 0
    for part in parts:
        part = orient(part, sign=1.0)            # exterior counter-clockwise, holes clockwise: metal on the left
        for lr in [part.exterior, *part.interiors]:
            c = np.asarray(lr.coords, dtype=float)[:, :2]
            n = len(c) - 1                       # the ring is closed: last point = first point
            if n < 3:
                continue
            A.append(c[:-1])
            B.append(c[1:])
            ring.append(np.full(n, r))
            idx.append(np.arange(n))
            rlen.append(np.full(n, n))
            r += 1
    if not A:
        return None
    A, B = np.concatenate(A), np.concatenate(B)
    ring, idx, rlen = np.concatenate(ring), np.concatenate(idx), np.concatenate(rlen)
    lines = shapely.linestrings(np.stack([A, B], axis=1))
    tree = shapely.STRtree(lines)
    i, j = tree.query(lines, predicate='dwithin', distance=radius)
    keep = i < j
    i, j = i[keep], j[keep]
    # neighbours on one ring share a vertex (distance 0): not a gap
    adj = (ring[i] == ring[j]) & ((np.abs(idx[i] - idx[j]) == 1) | (np.abs(idx[i] - idx[j]) == rlen[i] - 1))
    i, j = i[~adj], j[~adj]
    if not len(i):
        return None
    d = shapely.distance(lines[i], lines[j])
    keep = (d > GAP_TOUCH) & (d < radius)
    i, j, d = i[keep], j[keep], d[keep]
    if not len(i):
        return None
    pts = shapely.get_coordinates(shapely.shortest_line(lines[i], lines[j])).reshape(-1, 2, 2)
    p1, p2 = pts[:, 0], pts[:, 1]               # p1 on edge i, p2 on edge j
    ti, tj = B[i] - A[i], B[j] - A[j]
    # parallel edges: the closest points are not unique (GEOS returns an end, which may lie on the boundary of a notch);
    # take the middle of the overlap of the two edges instead
    li2 = (ti * ti).sum(1)
    par = np.abs(ti[:, 0] * tj[:, 1] - ti[:, 1] * tj[:, 0]) <= 1e-9 * np.sqrt(li2 * (tj * tj).sum(1))
    if par.any():
        sa = ((A[j] - A[i]) * ti).sum(1) / li2
        sb = ((B[j] - A[i]) * ti).sum(1) / li2
        lo, hi = np.maximum(0.0, np.minimum(sa, sb)), np.minimum(1.0, np.maximum(sa, sb))
        use = par & (hi > lo)
        if use.any():
            s = ((lo + hi) / 2)[use]
            q1 = A[i][use] + s[:, None] * ti[use]
            u = tj[use] / np.linalg.norm(tj[use], axis=1)[:, None]
            q2 = A[j][use] + ((q1 - A[j][use]) * u).sum(1)[:, None] * u     # foot of q1 on edge j's line
            p1, p2 = p1.copy(), p2.copy()
            p1[use], p2[use] = q1, q2
    v = p2 - p1
    ni = np.stack([ti[:, 1], -ti[:, 0]], axis=1)  # right-hand normal: the space side
    nj = np.stack([tj[:, 1], -tj[:, 0]], axis=1)
    tol = 1e-9 * np.linalg.norm(v, axis=1)
    facing = ((v * ni).sum(1) > tol * np.linalg.norm(ni, axis=1)) & ((-v * nj).sum(1) > tol * np.linalg.norm(nj, axis=1))
    i, d, p1, p2 = i[facing], d[facing], p1[facing], p2[facing]
    if not len(i):
        return None
    mid = (p1 + p2) / 2
    shapely.prepare(U)
    outside = ~shapely.covers(U, shapely.points(mid))
    d, p1, p2, mid = d[outside], p1[outside], p2[outside], mid[outside]
    if not len(d):
        return None
    n = (p2 - p1) / d[:, None]                   # unit vector across the gap
    geff = d / (np.abs(n[:, 0]) + np.abs(n[:, 1]))
    k = np.lexsort((mid[:, 1], mid[:, 0], np.round(d, 6), np.round(geff, 6)))[0]   # smallest g_eff; ties: g, position
    return float(d[k]), (float(p1[k][0]), float(p1[k][1])), (float(p2[k][0]), float(p2[k][1])), float(geff[k])


def gap_layers(metals_list):
    """{ gds: (name, rule) } of the conductor layers whose gaps are checked (vias excluded: the workflow merges via
    arrays). rule: how openEMS samples the layer, 'quarter' (lossy metal: quarter-cell averaging) or 'mid' (PEC
    material and sheets: the edge middle)."""
    out = {}
    for m in metals_list.metals:
        if m.is_via:
            continue
        pec = str(getattr(m, 'material', '') or '').strip().upper() == 'PEC'
        out.setdefault(int(m.layernum), (m.name, 'mid' if pec or getattr(m, 'is_sheet', False) else 'quarter'))
    return out


def gap_port(job, name, mx, my):
    """the number of the in-plane port on layer name whose box holds (mx, my) nm, or None"""
    for p in job['ports']:
        if p['type'] == 'inplane' and p.get('layer') == name:
            x1, y1, x2, y2 = (float(v) for v in p['b'])
            if min(x1, x2) - EPS <= mx <= max(x1, x2) + EPS and min(y1, y2) - EPS <= my <= max(y1, y2) + EPS:
                return int(p['n'])
    return None


def gap_record(job, name, gds, d, p1, p2, geff, level):
    """the gap as the job's result gives it (um): { layer, gds, gap, geff (the largest cell sure to resolve it), angle
    (degrees of the edge from the nearest axis, 0..45), cell, at, p1, p2, port, level }"""
    cell = float(job['refined_cellsize'])
    ang = math.degrees(math.atan2(abs(p2[1] - p1[1]), abs(p2[0] - p1[0])))
    ang = round(min(ang, 90 - ang), 1)
    um = lambda v: round(v / NM_PER_UM, 4)   # noqa: E731
    mx, my = (p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2
    # g_eff rounded down: the cell it names must not exceed the gap's own g_eff (the refinement compares the two)
    return {'layer': name, 'gds': gds, 'gap': um(d), 'geff': math.floor(geff / NM_PER_UM * 1e4 + 1e-6) / 1e4, 'angle': ang, 'cell': cell, 'at': [um(mx), um(my)],
            'p1': [um(p1[0]), um(p1[1])], 'p2': [um(p2[0]), um(p2[1])], 'port': gap_port(job, name, mx, my), 'level': level}


def check_gaps(job, shapes, metals_list):
    """Before meshing: the same-layer gap with the smallest effective gap over the conductor layers of the stackup when
    the cell in metal is above it (level error: g_eff < cell) or within 25 % of it (warning: g_eff < 1.25 cell), else
    None. The level is what g_eff alone tells; the mesh check (check_mesh_gaps) decides whether the job is refused.
    Every shape of the model lies inside the simulation box (the box is the shapes' extent plus the margin). Returns
    gap_record()."""
    cell = float(job['refined_cellsize'])
    radius = GAP_MARGIN * cell * NM_PER_UM * math.sqrt(2) * 1.0001     # g_eff <= g / 1 and >= g / sqrt(2)
    names = {gds: nr[0] for gds, nr in gap_layers(metals_list).items()}
    best = None
    for gds in sorted(names):
        polys = shapes.get((gds, 0))
        if not polys:
            continue
        g = layer_gap(polys, radius)
        if g and (best is None or (round(g[3], 6), round(g[0], 6), names[gds]) < (round(best[5], 6), round(best[0], 6), best[3])):
            best = (g[0], g[1], g[2], names[gds], gds, g[3])
    if best is None or best[5] >= GAP_MARGIN * cell * NM_PER_UM:
        return None
    d, p1, p2, name, gds, geff = best
    return gap_record(job, name, gds, d, p1, p2, geff, 'error' if geff < cell * NM_PER_UM else 'warning')


def _pieces(geom):
    """the polygons of a clipped conductor, those closer than GAP_TOUCH counted as one: (polygons, component index)"""
    import shapely
    parts = [g for g in shapely.get_parts(geom) if g.geom_type == 'Polygon' and not g.is_empty]
    comp = list(range(len(parts)))

    def root(a):
        while comp[a] != a:
            a = comp[a]
        return a
    for a in range(len(parts)):
        for b in range(a + 1, len(parts)):
            if root(a) != root(b) and parts[a].distance(parts[b]) < GAP_TOUCH:
                comp[max(root(a), root(b))] = min(root(a), root(b))
    return parts, [root(a) for a in range(len(parts))]


def _nearest(parts, pts):
    """index of the polygon nearest to each point"""
    return [min(range(len(parts)), key=lambda k: parts[k].distance(q)) for q in pts]


def _pair_gap(A, B):
    """the facing pair of boundary edges of polygons A and B with the smallest effective gap: (g, p1, p2, geff) nm.
    For each edge pair g_eff = g / (|nx| + |ny|) at its closest points is a lower bound of the pair's Chebyshev
    distance, so the minimum over the pairs is one for A and B. O(a b) for a and b edges."""
    import numpy as np
    import shapely

    def segs(P):
        out = []
        for r in [P.exterior, *P.interiors]:
            c = np.asarray(r.coords)[:, :2]
            out.append(np.stack([c[:-1], c[1:]], axis=1))
        return np.concatenate(out)
    sa, sb = segs(A), segs(B)
    ia, ib = np.meshgrid(np.arange(len(sa)), np.arange(len(sb)), indexing='ij')
    la, lb = shapely.linestrings(sa[ia.ravel()]), shapely.linestrings(sb[ib.ravel()])
    d = shapely.distance(la, lb)
    pts = shapely.get_coordinates(shapely.shortest_line(la, lb)).reshape(-1, 2, 2)
    v = pts[:, 1] - pts[:, 0]
    n1 = np.abs(v).sum(1)
    geff = np.where(n1 > 0, d * d / np.maximum(n1, 1e-300), 0.0)      # g / (|nx| + |ny|) = g^2 / (|vx| + |vy|)
    k = np.lexsort((pts[:, 0, 1], pts[:, 0, 0], np.round(d, 6), np.round(geff, 6)))[0]
    return float(d[k]), tuple(pts[k, 0]), tuple(pts[k, 1]), float(geff[k])


def mesh_sites(U, xs, ys, rule='quarter'):
    """Where the discretization joins conductors of one layer that are separate in the layout: U the layer's conductor
    (layer_union, nm), xs, ys the mesh lines (nm, sorted). A node joins them when the metal samples of its edges (see
    the comment above GAP_TOUCH; rule 'quarter' or 'mid') lie on two pieces of U inside its dual cell that are not one
    piece within the 3 x 3 dual cells around it. Returns [{ i, j, x, y, pitch (the widest cell at the node), gap, p1,
    p2, geff (nm) }] in mesh order.

    Cost: the boundary of U is walked through the dual cells it crosses (O(E log L + S) for E boundary edges, L lines,
    S cells crossed); the K nodes there are tested with prepared predicates (O(K log V)); only nodes whose metal
    samples are not joined by straight segments in metal are clipped exactly (O(V) each, V vertices of U)."""
    import numpy as np
    import shapely
    if U is None or U.is_empty or len(xs) < 2 or len(ys) < 2:
        return []
    xs, ys = np.asarray(xs, dtype=float), np.asarray(ys, dtype=float)
    nx, ny = len(xs), len(ys)
    dx, dy = np.diff(xs), np.diff(ys)
    dxm, dxp = np.concatenate([[0.0], dx]), np.concatenate([dx, [0.0]])
    dym, dyp = np.concatenate([[0.0], dy]), np.concatenate([dy, [0.0]])
    mxs, mys = (xs[:-1] + xs[1:]) / 2, (ys[:-1] + ys[1:]) / 2      # dual cell borders
    # 1. the dual cells the boundary of U crosses: each boundary edge is cut at the dual cell borders, one point per
    #    piece; the 3 x 3 nodes around each are candidates
    seen = set()
    rings = [r for g in shapely.get_parts(U) if g.geom_type == 'Polygon' for r in [g.exterior, *g.interiors]]
    for r in rings:
        c = np.asarray(r.coords)[:, :2]
        for (ax, ay), (bx, by) in zip(c[:-1], c[1:]):
            t = [0.0, 1.0]
            if bx != ax:
                lo, hi = sorted((ax, bx))
                t.extend((mxs[(mxs > lo) & (mxs < hi)] - ax) / (bx - ax))
            if by != ay:
                lo, hi = sorted((ay, by))
                t.extend((mys[(mys > lo) & (mys < hi)] - ay) / (by - ay))
            t = np.unique(t)
            tm = (t[:-1] + t[1:]) / 2
            ii = np.searchsorted(mxs, ax + tm * (bx - ax))
            jj = np.searchsorted(mys, ay + tm * (by - ay))
            seen.update(zip(ii.tolist(), jj.tolist()))
    cand = set()
    for i, j in seen:
        for a in (i - 1, i, i + 1):
            for b in (j - 1, j, j + 1):
                if 0 <= a < nx and 0 <= b < ny:
                    cand.add((a, b))
    if not cand:
        return []
    cand = np.array(sorted(cand))
    ii, jj = cand[:, 0], cand[:, 1]
    xn, yn = xs[ii], ys[jj]
    # 2. the samples of the edges at each node, in order around it; an edge beyond the mesh does not exist
    if rule == 'quarter':
        pts = [(xn + dxp[ii] / 2, yn - dym[jj] / 4), (xn + dxp[ii] / 2, yn + dyp[jj] / 4),
               (xn + dxp[ii] / 4, yn + dyp[jj] / 2), (xn - dxm[ii] / 4, yn + dyp[jj] / 2),
               (xn - dxm[ii] / 2, yn + dyp[jj] / 4), (xn - dxm[ii] / 2, yn - dym[jj] / 4),
               (xn - dxm[ii] / 4, yn - dym[jj] / 2), (xn + dxp[ii] / 4, yn - dym[jj] / 2)]
        live = np.stack([dxp[ii] > 0, dxp[ii] > 0, dyp[jj] > 0, dyp[jj] > 0, dxm[ii] > 0, dxm[ii] > 0, dym[jj] > 0, dym[jj] > 0], 1)
    else:
        pts = [(xn + dxp[ii] / 2, yn), (xn, yn + dyp[jj] / 2), (xn - dxm[ii] / 2, yn), (xn, yn - dym[jj] / 2)]
        live = np.stack([dxp[ii] > 0, dyp[jj] > 0, dxm[ii] > 0, dym[jj] > 0], 1)
    S = np.stack([np.stack(p, -1) for p in pts], 1)          # (K nodes, samples, 2)
    shapely.prepare(U)
    inm = shapely.dwithin(U, shapely.points(S.reshape(-1, 2)), GAP_TOL).reshape(S.shape[:2]) & live
    keep = inm.sum(1) >= 2
    ii, jj, S, inm = ii[keep], jj[keep], S[keep], inm[keep]
    if not len(ii):
        return []
    # 3. metal samples joined by straight segments in metal (consecutive around the node) are one piece for sure
    segs, own = [], []
    for k in range(len(ii)):
        idx = np.nonzero(inm[k])[0]
        for a, b in zip(idx, np.roll(idx, -1)):
            segs.append((S[k, a], S[k, b]))
            own.append(k)
    Ut = shapely.buffer(U, GAP_TOL)
    shapely.prepare(Ut)
    covered = shapely.covers(Ut, shapely.linestrings(np.array(segs)))
    split = np.zeros(len(ii), dtype=bool)
    split[np.array(own)[~covered]] = True
    sites = []
    for k in np.nonzero(split)[0]:
        i, j = int(ii[k]), int(jj[k])
        box = shapely.box(xs[i] - dxm[i] / 2, ys[j] - dym[j] / 2, xs[i] + dxp[i] / 2, ys[j] + dyp[j] / 2)
        parts, comp = _pieces(shapely.intersection(U, box))
        if len(set(comp)) < 2:
            continue
        hit = sorted({comp[w] for w in _nearest(parts, shapely.points(S[k][inm[k]]))})
        if len(hit) < 2:
            continue
        # the 3 x 3 dual cells around: pieces joined there are one conductor (the tip of a notch)
        a0, a1, b0, b1 = max(i - 1, 0), min(i + 1, nx - 1), max(j - 1, 0), min(j + 1, ny - 1)
        win = shapely.box(xs[a0] - dxm[a0] / 2, ys[b0] - dym[b0] / 2, xs[a1] + dxp[a1] / 2, ys[b1] + dyp[b1] / 2)
        big, bc = _pieces(shapely.intersection(U, win))
        rep = [parts[comp.index(h)] for h in hit]
        owner = sorted({bc[w] for w in _nearest(big, [p.representative_point() for p in rep])})
        if len(owner) < 2:
            continue
        A = shapely.union_all([big[w] for w in range(len(big)) if bc[w] == owner[0]])
        B = shapely.union_all([big[w] for w in range(len(big)) if bc[w] == owner[1]])
        best = None
        for PA in shapely.get_parts(A):
            for PB in shapely.get_parts(B):
                if PA.geom_type == 'Polygon' and PB.geom_type == 'Polygon':
                    r = _pair_gap(PA, PB)
                    if best is None or (round(r[3], 6), round(r[0], 6)) < (round(best[3], 6), round(best[0], 6)):
                        best = r
        if best is None:
            continue
        sites.append({'i': i, 'j': j, 'x': float(xs[i]), 'y': float(ys[j]), 'pitch': float(max(dxm[i], dxp[i], dym[j], dyp[j])),
                      'gap': best[0], 'p1': best[1], 'p2': best[2], 'geff': best[3]})
    return sites


def refine_lines(lines, lo, hi, cell):
    """mesh lines (sorted) that split every cell overlapping (lo, hi) and wider than cell into equal cells of at most
    cell (each over cell / 2); the existing lines stay as they are"""
    add = []
    for a, b in zip(lines[:-1], lines[1:]):
        if b > lo and a < hi and b - a > cell * (1 + 1e-9):
            n = math.ceil((b - a) / cell - 1e-9)
            add.extend(a + (b - a) * k / n for k in range(1, n))
    return add


def refine_gap_mesh(layers, xs, ys, cell):
    """Split the cells wider than cell around every gap that resolves with cell (g_eff >= cell) but merges on the mesh
    lines xs, ys (um): layers [(gds, name, U nm, rule)]. Repeated until no such gap merges (GAP_REFINE_ITER rounds at
    most). Returns (xs, ys, added: [{ layer, at (um), x, y (lines added) }])."""
    import numpy as np
    xs, ys = np.array(sorted(xs), dtype=float), np.array(sorted(ys), dtype=float)
    added = []
    c = cell * NM_PER_UM
    for _ in range(GAP_REFINE_ITER):
        new_x, new_y = set(), set()
        for gds, name, U, rule in layers:
            for s in mesh_sites(U, xs * NM_PER_UM, ys * NM_PER_UM, rule):
                if s['pitch'] <= c * (1 + 1e-9) or s['geff'] < c - GAP_TOL:
                    continue
                r = 1.5 * s['pitch'] / NM_PER_UM
                ax = refine_lines(xs, s['x'] / NM_PER_UM - r, s['x'] / NM_PER_UM + r, cell)
                ay = refine_lines(ys, s['y'] / NM_PER_UM - r, s['y'] / NM_PER_UM + r, cell)
                if ax or ay:
                    added.append({'layer': name, 'at': [round(s['x'] / NM_PER_UM, 4), round(s['y'] / NM_PER_UM, 4)], 'x': len(ax), 'y': len(ay)})
                new_x.update(ax)
                new_y.update(ay)
        if not new_x and not new_y:
            break
        xs = np.array(sorted(set(xs.tolist()) | new_x))
        ys = np.array(sorted(set(ys.tolist()) | new_y))
    return xs, ys, added


def check_mesh_gaps(job, layers, xs, ys, geo=None):
    """After meshing: the gap where the final mesh (lines xs, ys um) joins conductors that are separate in the layout,
    the one with the smallest effective gap over all layers (layers [(gds, name, U nm, rule)]), as gap_record() with
    level error, merged true, pitch (um, the widest cell at the node that joins them) and use (um, the cell to use: its
    g_eff, or the smallest g_eff of the layout, geo from check_gaps(), when that is smaller; use_at: where that is).
    When every conductor stays apart: geo as a warning (merged false), or None."""
    import numpy as np
    best = None
    for gds, name, U, rule in layers:
        for s in mesh_sites(U, np.asarray(xs) * NM_PER_UM, np.asarray(ys) * NM_PER_UM, rule):
            key = (round(s['geff'], 6), round(s['gap'], 6), name, s['x'], s['y'])
            if best is None or key < best[0]:
                best = (key, gds, name, s)
    if best is None:
        return dict(geo, level='warning', merged=False) if geo else None
    _, gds, name, s = best
    g = gap_record(job, name, gds, s['gap'], s['p1'], s['p2'], s['geff'], 'error')
    g['merged'] = True
    g['pitch'] = round(s['pitch'] / NM_PER_UM, 4)
    # a gap elsewhere with a smaller g_eff may merge at this one's g_eff: the cell to use is the smallest g_eff of all
    g['use'] = g['geff']
    if geo and geo['geff'] < g['geff']:
        g['use'] = geo['geff']
        g['use_at'] = {'layer': geo['layer'], 'at': geo['at']}
    return g


def gap_edge(g):
    """'an axis-parallel edge', 'a 45-degree edge' or 'an edge at 30 degrees to the axes'."""
    a = g.get('angle') or 0
    return 'an axis-parallel edge' if a < 0.5 else 'a 45-degree edge' if a > 44.5 else 'an edge at %g degrees to the axes' % a


def gap_text(g):
    where = 'at (%g, %g) um%s' % (g['at'][0], g['at'][1], ' (the gap of port %d)' % g['port'] if g['port'] else '')
    head = 'the gap between two %s conductors %s is %g um across %s' % (g['layer'], where, g['gap'], gap_edge(g))
    pitch = ' (mesh cells of %g um there)' % g['pitch'] if g.get('pitch') is not None else ''
    if g['level'] == 'error':
        if g['geff'] >= g['cell']:
            # the mesh joins it in cells of at most the cell although g_eff is above the cell: not seen, but said as is
            return ('%s (effective gap %g um), and the conductors merge on the mesh of the cell in metal of %g um%s. Use a '
                    'smaller cell, or set the gap check of the EM setup to warn.' % (head, g['geff'], g['cell'], pitch))
        use, at = g.get('use', g['geff']), g.get('use_at')
        other = (' (the smallest effective gap of the layout, between %s conductors at (%g, %g) um)' % (at['layer'], at['at'][0], at['at'][1])
                 if at else '')
        return ('%s: any cell of at most %g um resolves it, and the cell in metal is %g um: the mesh merges the '
                'conductors%s. Use a cell of at most %g um%s, or set the gap check of the EM setup to warn.'
                % (head, g['geff'], g['cell'], pitch, use, other))
    head = '%s: any cell of at most %g um resolves it' % (head, g['geff'])
    if g['geff'] < g['cell']:
        return ('%s; the cell in metal of %g um is larger, and the conductors stay apart only because of where the mesh '
                'lines lie (checked on this mesh; marginal). A cell of %g um or less has a 25 %% margin.'
                % (head, g['cell'], round(g['geff'] / GAP_MARGIN, 4)))
    return ('%s; the cell in metal of %g um is within 25 %% of that (marginal). A cell of %g um or less has a 25 %% margin.'
            % (head, g['cell'], round(g['geff'] / GAP_MARGIN, 4)))


# ---------------------------------------------------------------- main

def fail(msg, cap=None, extra=None):
    res = {'ok': False, 'error': msg}
    if cap is not None:
        res['log'] = cap.last_lines()
    if extra:
        res.update(extra)
    return res


def grid_info(FDTD):
    grid = FDTD.GetCSX().GetGrid()
    lines = [sorted(float(v) for v in grid.GetLines(a)) for a in ('x', 'y', 'z')]
    # openEMS counts mesh lines as "FDTD cells" (its log: "FDTD simulation size: 265x232x31 --> 1.90588e+06 FDTD cells")
    cells = [len(l) for l in lines]
    return {
        'unit': 'um',
        'x': lines[0], 'y': lines[1], 'z': lines[2],
        'cells': cells, 'ncells': cells[0] * cells[1] * cells[2],
        'bbox': [lines[0][0], lines[1][0], lines[2][0], lines[0][-1], lines[1][-1], lines[2][-1]],
        'min_cell': [min(b - a for a, b in zip(l, l[1:])) if len(l) > 1 else 0 for l in lines],
    }


def fmt_s(sec):
    sec = int(round(sec))
    return '%d s' % sec if sec < 60 else '%d min %02d s' % (sec // 60, sec % 60) if sec < 3600 else '%d h %02d min' % (sec // 3600, sec % 3600 // 60)


def write_json(path, obj):
    tmp = path + '.tmp'
    with open(tmp, 'w') as fh:
        json.dump(obj, fh, indent=1)
        fh.write('\n')
    os.replace(tmp, path)


def run(job, cap):
    t0 = time.time()
    work = os.path.abspath(job['work'])
    mode = job.get('mode', 'mesh')
    warnings = []
    wf = job.get('workflow') or ''
    if not os.path.isdir(os.path.join(wf, 'modules')):
        return fail('gds2openEMS workflow folder not found: %s (expected <PDK>/libs.tech/openems/workflow with modules/)' % wf)
    if not os.path.isfile(job.get('stackup') or ''):
        return fail('stackup file not found: %s' % job.get('stackup'))
    if not os.path.isfile(job.get('gds') or ''):
        return fail('exported GDS not found: %s' % job.get('gds'))
    ports = sorted(job.get('ports') or [], key=lambda p: p['n'])
    if not ports:
        return fail('no ports: an EM model needs at least one port')
    z0s = sorted({float(p['z0']) for p in ports})
    if len(z0s) > 1:
        return fail('the ports have different reference impedances (%s ohm): all ports must share one z0 in this version'
                    % ', '.join('%g' % z for z in z0s))
    z0 = z0s[0]

    sys.path.insert(0, wf)
    try:
        from modules import stackup_reader, gds_reader, utilities, simulation_setup, util_meshlines
        from openEMS import openEMS
        import numpy as np
    except Exception as e:  # noqa: BLE001
        return fail('cannot load the gds2openEMS modules from %s or openEMS: %s' % (wf, e))

    try:
        materials_list, dielectrics_list, metals_list = stackup_reader.read_substrate(job['stackup'])
    except (Exception, SystemExit) as e:  # noqa: BLE001
        return fail('cannot read the stackup %s: %s' % (job['stackup'], e), cap)
    stack = {}
    for m in metals_list.metals:
        stack.setdefault(m.name, {'gds': int(m.layernum), 'via': bool(m.is_via)})
    stack_layers = set(int(n) for n in metals_list.getlayernumbers())
    sname = os.path.basename(job['stackup'])
    for p in ports:
        tag = 'port %d%s' % (p['n'], ' (%s)' % p['name'] if p.get('name') else '')
        names = [p.get('layer')] if p['type'] == 'inplane' else [p.get('from'), p.get('to')]
        for nm in names:
            if nm == 'GND' and p['type'] == 'via':
                continue
            if nm not in stack:
                return fail('%s: layer %s is not in the stackup %s (layers: %s)' % (tag, nm, sname, ', '.join(sorted(stack))))
        if int(p['gds']) in stack_layers:
            return fail('%s: its port layer GDS %d is a layer of the stackup %s' % (tag, int(p['gds']), sname))

    os.makedirs(work, exist_ok=True)
    model = os.path.join(work, 'model.gds')
    try:
        shapes = build_model_gds(job, model, stack_layers, warnings)
    except RunError as e:
        return fail(str(e))
    try:
        check_ports(job, shapes, stack, warnings)
    except RunError as e:
        return fail(str(e))
    # the smallest effective gap of each conductor layer, before meshing; the mesh decides below
    geo = check_gaps(job, shapes, metals_list)
    gap_lay = []
    for gds, (name, rule) in sorted(gap_layers(metals_list).items()):
        U = layer_union(shapes.get((gds, 0)) or [])
        if U is not None:
            gap_lay.append((gds, name, U, rule))

    simulation_ports = simulation_setup.all_simulation_ports()
    for p in ports:
        if p['type'] == 'inplane':
            sp = simulation_setup.simulation_port(portnumber=p['n'], voltage=1, port_Z0=z0, source_layernum=int(p['gds']),
                                                  target_layername=p['layer'], direction=p['dir'])
        else:
            sp = simulation_setup.simulation_port(portnumber=p['n'], voltage=1, port_Z0=z0, source_layernum=int(p['gds']),
                                                  from_layername=p['from'], to_layername=p['to'], direction=p['dir'])
        simulation_ports.add_port(sp)

    sim_path = os.path.join(work, 'sim')
    os.makedirs(sim_path, exist_ok=True)
    settings = {
        'unit': UM, 'margin': job['margin'], 'fstart': job['fstart'], 'fstop': job['fstop'], 'numfreq': int(job['numfreq']),
        'refined_cellsize': job['refined_cellsize'], 'cells_per_wavelength': job['cells_per_wavelength'],
        'energy_limit': job['energy_limit'], 'Boundaries': list(job['boundaries']), 'merge_polygon_size': job['merge_polygon_size'],
        'preprocess_gds': False, 'numThreads': int(job.get('numThreads') or 0),
        # no_gui: no AppCSXCAD preview (os.system call); force_simulation: no reuse of data by model hash
        'no_gui': True, 'preview_only': False, 'force_simulation': True,
    }
    layernumbers = metals_list.getlayernumbers()
    layernumbers.extend(simulation_ports.portlayers)
    try:
        allpolygons = gds_reader.read_gds(model, layernumbers, purposelist=[0], metals_list=metals_list,
                                          preprocess=False, merge_polygon_size=settings['merge_polygon_size'])
    except (Exception, SystemExit) as e:  # noqa: BLE001
        return fail('reading the model GDS failed: %s' % e, cap)

    # same construction as the PDK examples: the end criterion as a power ratio, a Gaussian pulse over fstart..fstop
    FDTD = openEMS(EndCriteria=np.exp(settings['energy_limit'] / 10 * np.log(10)))
    FDTD.SetGaussExcite((settings['fstart'] + settings['fstop']) / 2, (settings['fstop'] - settings['fstart']) / 2)
    FDTD.SetBoundaryCond(settings['Boundaries'])
    settings.update({'simulation_ports': simulation_ports, 'materials_list': materials_list, 'dielectrics_list': dielectrics_list,
                     'metals_list': metals_list, 'layernumbers': layernumbers, 'allpolygons': allpolygons,
                     'sim_path': sim_path, 'model_basename': job['top']})

    stamp = job.get('stamp')
    mesh_file = os.path.join(work, 'mesh.json')

    def setup(n):
        settings['excite_portnumbers'] = [n]
        try:
            simulation_setup.setupSimulation(FDTD=FDTD, settings=settings)
        except (Exception, SystemExit) as e:  # noqa: BLE001
            raise RunError('building the openEMS model failed (excitation %d): %s' % (n, e))

    # the workflow's xy mesh, with the cells split around gaps that resolve with the cell but merge in wider cells
    # (refine_gap_mesh); the same lines for every excitation
    refined = {}

    def xy_mesh(grid, allpolygons, margin, air_around, cellsize, max_cellsize):
        grid = util_meshlines.create_xy_mesh_from_polygons(grid, allpolygons, margin, air_around, cellsize, max_cellsize)
        x0, y0 = tuple(grid.GetLines('x', do_sort=True)), tuple(grid.GetLines('y', do_sort=True))
        if (x0, y0) not in refined:
            xs, ys, added = refine_gap_mesh(gap_lay, x0, y0, float(cellsize))
            refined[(x0, y0)] = (sorted(set(xs.tolist()) - set(x0)), sorted(set(ys.tolist()) - set(y0)), added)
        ax, ay, _ = refined[(x0, y0)]
        if ax:
            grid.AddLine('x', ax)
        if ay:
            grid.AddLine('y', ay)
        return grid
    settings['xy_mesh_function'] = xy_mesh

    try:
        setup(ports[0]['n'])
    except RunError as e:
        return fail(str(e), cap)
    added = [a for v in refined.values() for a in v[2]]
    if added:
        log('gap check: %d x and %d y mesh lines added where gaps that resolve with the cell of %g um merged in wider cells (%s)'
            % (sum(a['x'] for a in added), sum(a['y'] for a in added), float(job['refined_cellsize']),
               ', '.join('%s at (%g, %g) um' % (a['layer'], a['at'][0], a['at'][1]) for a in added[:5]) + (', ...' if len(added) > 5 else '')))
    # the final mesh: conductors joined anywhere refuse the job; else the smallest effective gap may be marginal
    grid = FDTD.GetCSX().GetGrid()
    gap = check_mesh_gaps(job, gap_lay, grid.GetLines('x', do_sort=True), grid.GetLines('y', do_sort=True), geo)
    if gap:
        log('%s: %s' % ('Error' if gap['level'] == 'error' else 'Warning', gap_text(gap)))
        if gap['level'] == 'error' and job.get('gap_check', 'refuse') != 'warn':
            return fail(gap_text(gap)[0].upper() + gap_text(gap)[1:], extra={'gap': gap})
        warnings.append(gap_text(gap))
    else:
        log('gap check: every gap between conductors of one layer resolves with the cell in metal of %g um (25 %% margin)'
            % float(job['refined_cellsize']))
    mesh = grid_info(FDTD)
    mesh['stamp'] = stamp
    mesh['gap'] = gap
    if added:
        mesh['gap_refinement'] = added
    log('mesh %d x %d x %d lines = %d cells' % (mesh['cells'][0], mesh['cells'][1], mesh['cells'][2], mesh['ncells']))

    if mode == 'mesh':
        # the timestep and the pulse length come from the FDTD operator setup (openEMS Run(setup_only=True)): no
        # timestep is computed, no field is updated; it takes seconds and the operator's memory
        if job.get('timestep', True):
            tmp = os.path.join(work, 'setup_only')
            os.makedirs(tmp, exist_ok=True)
            try:
                cap.take()
                ec = FDTD.Run(tmp, setup_only=True, numThreads=settings['numThreads'])
                got = cap.take()
                if ec:
                    warnings.append('openEMS operator setup returned error code %s: no timestep' % ec)
                if 'dt' in got:
                    mesh['timestep'] = float(got['dt'][0])
                if 'exclen' in got:
                    mesh['excitation_timesteps'] = int(got['exclen'][0])
            finally:
                os.chdir(work)
                shutil.rmtree(tmp, ignore_errors=True)
        mesh['warnings'] = warnings
        write_json(mesh_file, mesh)
        return {'ok': True, 'mode': 'mesh', 'mesh': mesh_file, 'model': model, 'nports': len(ports), 'cells': mesh['cells'],
                'ncells': mesh['ncells'], 'timestep': mesh.get('timestep'), 'excitation_timesteps': mesh.get('excitation_timesteps'),
                'seconds': round(time.time() - t0, 3), 'warnings': warnings, 'stamp': stamp, 'gap': gap}

    write_json(mesh_file, mesh)
    timesteps, converged, final_db, stopped = [], [], [], []
    limit = float(job.get('time_limit') or 0)       # s per excitation, 0: none
    for k, p in enumerate(ports):
        emit('##EM', {'event': 'excitation', 'k': k + 1, 'of': len(ports), 'port': p['n']})
        hit, done = threading.Event(), threading.Event()
        timer = None
        try:
            if k:
                setup(p['n'])
            cap.take()
            if hasattr(FDTD, 'SetAbort'):
                FDTD.SetAbort(False)                 # one FDTD object for all excitations: clear an earlier stop
            if limit > 0:
                exc_path = utilities.get_excitation_path(sim_path, [p['n']])

                def watch(exc_path=exc_path, k=k):
                    # the limit counts from the first timestep (the operator setup before it is not the solve);
                    # openEMS then stops gracefully at its next abort check and writes the port data it has (the
                    # time series is truncated: the S-parameters are those of a solve that did not reach the end)
                    while not done.is_set() and not cap.engine.wait(0.2):
                        pass
                    if done.wait(limit):
                        return
                    hit.set()
                    log('Time limit of %s reached in excitation %d: stopping the solver (not converged)' % (fmt_s(limit), k + 1))
                    if hasattr(FDTD, 'SetAbort'):
                        FDTD.SetAbort(True)
                    else:
                        open(os.path.join(exc_path, 'ABORT'), 'w').close()
                timer = threading.Thread(target=watch, daemon=True)
                timer.start()
            simulation_setup.runSimulation(FDTD=FDTD, settings=settings)
        except RunError as e:
            return fail(str(e), cap)
        except (Exception, SystemExit) as e:  # noqa: BLE001
            return fail('openEMS failed for excitation %d (port %d): %s' % (k + 1, p['n'], e), cap)
        finally:
            done.set()
            if timer is not None:
                timer.join(5)
            os.chdir(work)
        if limit > 0:
            try:
                os.remove(os.path.join(utilities.get_excitation_path(sim_path, [p['n']]), 'ABORT'))
            except OSError:
                pass
        got = cap.take()
        ts = got.get('iterations') or got.get('endcrit')
        timesteps.append(int(ts[0]) if ts else None)
        # converged: openEMS reported the end criterion; not: stopped by the time limit or the timestep cap
        db = None
        src = got.get('enddb') or got.get('progress')
        if src:
            db = (float(src[2]) * (-1 if src[1] else 1)) or 0.0      # no -0.0
        reason = 'time limit' if hit.is_set() and 'enddb' not in got else 'max timesteps' if 'maxts' in got else None
        conv = reason is None and ('enddb' in got or 'endcrit' in got)
        converged.append(conv if (reason or conv) else None)
        final_db.append(db)
        ev = {'event': 'excitation_end', 'k': k + 1, 'of': len(ports), 'port': p['n'], 'timesteps': timesteps[-1], 'converged': converged[-1], 'energyDb': db}
        if reason:
            ev['reason'] = reason
            stopped.append({'k': k + 1, 'port': p['n'], 'reason': reason, 'energy_db': db, 'timesteps': timesteps[-1]})
            log('Warning: excitation %d (port %d) stopped by the %s at %s dB, above the end criterion of %g dB: not converged'
                % (k + 1, p['n'], reason, '?' if db is None else '%.2f' % db, job['energy_limit']))
        emit('##EM', ev)

    N = len(ports)
    f = np.linspace(settings['fstart'], settings['fstop'], settings['numfreq'])
    try:
        S = np.empty((N, N, len(f)), dtype=object)
        for i in range(N):
            for j in range(N):
                s = utilities.calculate_Sij(ports[i]['n'], ports[j]['n'], f, sim_path, simulation_ports)
                if s is None:
                    raise RunError('S%d%d is missing: excitation %d produced no data' % (i + 1, j + 1, j + 1))
                S[i, j] = s
        snp = os.path.join(work, '%s.s%dp' % (job['top'], N))
        utilities.write_snp(np.array([S[0, 0]]) if N == 1 else S, f, snp, z0=z0)
    except RunError as e:
        return fail(str(e), cap)
    except (Exception, SystemExit) as e:  # noqa: BLE001
        why = ''
        if stopped:
            why = (' (the time limit stopped %s: too short for the excitation pulse, raise the limit)'
                   % ', '.join('excitation %d after %s timesteps' % (x['k'], x['timesteps']) for x in stopped))
        return fail('S-parameter evaluation failed: %s%s' % (e, why), cap, extra={'stopped': stopped} if stopped else None)
    res = {'ok': True, 'mode': 'run', 'snp': snp, 'nports': N, 'z0': z0, 'cells': mesh['cells'], 'ncells': mesh['ncells'],
           'timesteps': timesteps, 'seconds': round(time.time() - t0, 3), 'fstart': settings['fstart'], 'fstop': settings['fstop'],
           'numfreq': settings['numfreq'], 'warnings': warnings, 'stamp': stamp, 'mesh': mesh_file, 'model': model,
           'energy_limit': job['energy_limit'], 'time_limit': limit, 'converged': converged, 'final_db': final_db,
           'not_converged': bool(stopped), 'stopped': stopped, 'gap': gap}
    if stopped:
        warnings.append('not converged: ' + '; '.join('excitation %d (port %d) stopped by the %s at %s dB' % (x['k'], x['port'], x['reason'], '?' if x['energy_db'] is None else '%.2f' % x['energy_db'])
                                                     for x in stopped) + ' (end criterion %g dB)' % job['energy_limit'])
    write_json(os.path.join(work, 'result.json'), res)
    return res


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(2)
    c_line_buffered()
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except AttributeError:
        pass
    try:
        job = json.load(open(sys.argv[1]))
    except (OSError, ValueError) as e:
        emit('##ICD', {'ok': False, 'error': 'cannot read the job file %s: %s' % (sys.argv[1], e)})
        sys.exit(1)
    work = os.path.abspath(job.get('work') or os.path.dirname(os.path.abspath(sys.argv[1])))
    os.makedirs(work, exist_ok=True)
    os.chdir(work)
    # separate logs: a mesh preview after a run must not replace the run's solver log
    cap = Capture(os.path.join(work, 'em_run.log' if job.get('mode') == 'run' else 'em_mesh.log'))
    try:
        res = run(job, cap)
    except Exception as e:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        res = fail('internal error: %s: %s' % (type(e).__name__, e), cap)
    finally:
        cap.close()
    if not res.get('ok') and res.get('mode') is None:
        res['mode'] = job.get('mode')
    emit('##ICD', res)
    sys.exit(0 if res.get('ok') else 1)


if __name__ == '__main__':
    main()
