#!/usr/bin/env python3
"""openems-python tests/em_gap_test.py — checks the EM runner's gap check (flow/em/icd_openems.py layer_gap,
check_gaps, gap_text): gaps between conductors of one layer, between shapes and within one shape (a notch, the turns of
a spiral drawn as one polygon), not a wire's own width, not a concave corner, Euclidean at corners; the effective gap
g / (|nx| + |ny|) (n: the unit vector across the gap), whose minimum over all pairs is taken, against a brute-force
oracle on random rectangles; the levels against the cell in metal (error: effective gap under one cell, warning: under
1.25 cells) for axis-parallel and 45-degree gaps; the gap of an in-plane port named; the mesh check (mesh_sites,
refine_gap_mesh, check_mesh_gaps) on the workflow's own mesh against a model of openEMS's discretization, on fixed
cases and 2000 random two-conductor layouts (seed 31). Needs the openEMS Python (shapely 2, numpy, CSXCAD):
~/eda/tools/openems/bin/openems-python, and the IHP PDK's gds2openEMS workflow ($PDK_ROOT or ~/eda/pdks).
Exit code 1 on any failure."""
import importlib.util
import json
import math
import os
import random
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('icd_openems', os.path.join(HERE, '..', 'flow', 'em', 'icd_openems.py'))
R = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)

passes, fails = 0, 0


def ok(cond, name, detail=''):
    global passes, fails
    if cond:
        passes += 1
    else:
        fails += 1
        print('FAIL', name, detail)


def near(a, b, tol, name):
    ok(a is not None and abs(a - b) <= tol, name, 'got %r, want %r +- %r' % (a, b, tol))


def rect(x1, y1, x2, y2):
    return [(x1, y1), (x1, y2), (x2, y2), (x2, y1)]


def gap(polys, radius=10000):
    """the geometric gap of the pair with the smallest effective gap"""
    g = R.layer_gap(polys, radius)
    return g[0] if g else None


def geff(polys, radius=10000):
    g = R.layer_gap(polys, radius)
    return g[3] if g else None


# ---------------------------------------------------------------- basic cases (nm)
near(gap([rect(0, 0, 12000, 100000), rect(14100, 0, 26100, 100000)]), 2100, 1e-6, 'two parallel wires 2.1 um apart')
ok(gap([rect(0, 0, 12000, 100000)]) is None, 'one wire: its width is no gap')
ok(gap([rect(0, 0, 12000, 100000), rect(12000, 0, 24000, 100000)]) is None, 'touching wires: one conductor')
ok(gap([rect(0, 0, 12000, 100000), rect(6000, 0, 24000, 100000)]) is None, 'overlapping wires: one conductor')
ok(gap([rect(0, 0, 12000, 100000), rect(0, 0, 100000, 12000)]) is None, 'L shape: the concave corner is no gap')
# U shape as one polygon: a notch 2.1 um wide between its arms (a gap within one shape)
U = [(0, 0), (0, 50000), (12000, 50000), (12000, 12000), (14100, 12000), (14100, 50000), (26100, 50000), (26100, 0)]
near(gap([U]), 2100, 1e-6, 'U shape: the notch between its arms (gap within one polygon)')
near(gap([rect(0, 0, 10000, 10000), rect(11000, 11000, 20000, 20000)]), 1000 * math.sqrt(2), 1e-6, 'corner to corner: Euclidean')
near(geff([rect(0, 0, 10000, 10000), rect(11000, 11000, 20000, 20000)]), 1000, 1e-6, 'corner to corner at 45 degrees: effective gap g / sqrt(2)')
near(geff([rect(0, 0, 12000, 100000), rect(14100, 0, 26100, 100000)]), 2100, 1e-6, 'axis-parallel gap: effective gap = gap')
near(gap([rect(0, 0, 10000, 1000), rect(10500, 0, 20000, 1000)]), 500, 1e-6, 'end to end of two collinear wires')
ok(gap([rect(0, 0, 12000, 100000), rect(40000, 0, 52000, 100000)], radius=4000) is None, 'gap beyond the search radius: not reported')
# a chamfered concave corner (135 degrees, as in an octagonal spiral): no gap
CH = [(0, 0), (0, 40000), (10000, 40000), (10000, 15000), (15000, 10000), (40000, 10000), (40000, 0)]
ok(gap([CH], radius=20000) is None, 'chamfered concave corner: no gap')


# octagonal rings (an octagonal spiral without the crossings): inner ring, outer ring, spacing s along the normals
def octagon(r):
    a = r * math.tan(math.pi / 8)
    return [(a, r), (r, a), (r, -a), (a, -r), (-a, -r), (-r, -a), (-r, a), (-a, r)]


import shapely  # noqa: E402
from shapely.geometry import Point, Polygon  # noqa: E402
w, s = 12000, 2100
inner = Polygon(octagon(100000), [octagon(100000 - w)])
outer = Polygon(octagon(100000 + s + w), [octagon(100000 + s)])
g = R.layer_gap([[(x, y) for x, y in outer.exterior.coords][:-1]], 10000)
ok(g is None, 'one solid octagon: no gap')
# two octagonal rings, drawn as polygons with holes (the shapes the reader gives are hole-free: cut each ring in two)
def halves(poly):
    from shapely.geometry import box
    out = []
    for b in (box(-1e6, -1e6, 1e6, 0), box(-1e6, 0, 1e6, 1e6)):
        h = poly.intersection(b)
        out.append([(x, y) for x, y in h.exterior.coords][:-1])
    return out


near(gap(halves(inner) + halves(outer)), s, 1e-3, 'octagonal rings 2.1 um apart: the pair with the smallest effective gap is diagonal')
near(geff(halves(inner) + halves(outer)), s / math.sqrt(2), 1e-3, 'octagonal rings: effective gap 2.1 / sqrt(2) = 1.485 um across the 45-degree edges')
# minimum of the effective gap, not of the gap: a 2.1 um axis-parallel gap and a 2.5 um diagonal one (g_eff 1.77 um)
mix = [rect(0, 0, 12000, 50000), rect(14100, 0, 26100, 50000),
       rect(100000, 0, 110000, 10000), [(110000 + 1768, 10000 + 1768), (110000 + 1768, 20000), (120000, 20000), (120000, 10000 + 1768)]]
g_mix = R.layer_gap(mix, 10000)
ok(g_mix and abs(g_mix[0] - 1768 * math.sqrt(2)) < 1 and abs(g_mix[3] - 1768) < 1,
   'the minimum is taken over the effective gap: a 2.5 um corner gap (1.77 um effective) wins over a 2.1 um axis-parallel gap', g_mix)

# ---------------------------------------------------------------- brute-force oracle: random disjoint rectangles
# rectangles in separate grid slots never overlap; for convex disjoint shapes the closest points of each pair give its
# gap and direction: the oracle is the smallest g / (|nx| + |ny|) over all pairs whose midpoint is outside every
# rectangle (the check's "faces across space" rule), O(n^2)
random.seed(5)
for t in range(60):
    rects = []
    for gx in range(4):
        for gy in range(4):
            if random.random() < 0.6:
                x0, y0 = gx * 10000, gy * 10000
                x1 = x0 + random.randint(0, 3000)
                y1 = y0 + random.randint(0, 3000)
                rects.append(rect(x1, y1, x1 + random.randint(1000, 7000), y1 + random.randint(1000, 7000)))
    radius = 6000
    brute = None
    P = [Polygon(r_) for r_ in rects]
    for a in range(len(P)):
        for b in range(a + 1, len(P)):
            d = P[a].distance(P[b])
            if not (R.GAP_TOUCH < d < radius):
                continue
            (x1, y1), (x2, y2) = shapely.shortest_line(P[a], P[b]).coords
            # the closest points of two axis-parallel rectangles overlapping in x or y: the middle of the overlap
            ox = (max(P[a].bounds[0], P[b].bounds[0]), min(P[a].bounds[2], P[b].bounds[2]))
            oy = (max(P[a].bounds[1], P[b].bounds[1]), min(P[a].bounds[3], P[b].bounds[3]))
            if ox[1] > ox[0]:
                x1 = x2 = (ox[0] + ox[1]) / 2
            if oy[1] > oy[0]:
                y1 = y2 = (oy[0] + oy[1]) / 2
            if any(q.contains(Point((x1 + x2) / 2, (y1 + y2) / 2)) for q in P):
                continue
            e = d / ((abs(x2 - x1) + abs(y2 - y1)) / d)
            if brute is None or e < brute:
                brute = e
    got = geff(rects, radius)
    if not ((got is None and brute is None) or (got is not None and brute is not None and abs(got - brute) < 1e-6)):
        ok(False, 'random rectangles: effective gap = brute force (case %d)' % t, 'got %r, brute %r' % (got, brute))
        break
else:
    ok(True, 'random rectangles: effective gap = brute force (60 cases)')


# ---------------------------------------------------------------- levels, port, message
class M:
    def __init__(self, name, num, via=False):
        self.name, self.layernum, self.is_via = name, num, via


class ML:
    metals = [M('TopMetal1', 126), M('TopVia2', 133, True), M('TopMetal2', 134)]


shapes = {(134, 0): [rect(0, 0, 12000, 100000), rect(14100, 0, 26100, 100000)],
          (133, 0): [rect(0, 0, 360, 360), rect(720, 0, 1080, 360)],     # a via array: never checked
          (126, 0): [rect(0, 0, 10000, 1000), rect(13000, 0, 20000, 1000)]}
job = {'refined_cellsize': 2, 'ports': [{'n': 1, 'type': 'inplane', 'layer': 'TopMetal1', 'b': [10000, 0, 13000, 1000]}]}
g2 = R.check_gaps(job, shapes, ML)
ok(g2 and g2['layer'] == 'TopMetal2' and g2['gap'] == 2.1 and g2['geff'] == 2.1 and g2['angle'] == 0 and g2['level'] == 'warning' and g2['at'] == [13.05, 50.0] and g2['port'] is None,
   'axis-parallel 2.1 um, cell 2 um: marginal (within 25 %), a warning on TopMetal2 at (13.05, 50) (vias ignored)', g2)
ok('across an axis-parallel edge' in R.gap_text(g2) and 'marginal' in R.gap_text(g2) and 'cell of 1.68 um or less' in R.gap_text(g2), 'warning text: direction, marginal, the cell with a 25 % margin', R.gap_text(g2))
g3 = R.check_gaps({**job, 'refined_cellsize': 2.2}, shapes, ML)
ok(g3 and g3['level'] == 'error' and g3['gap'] == 2.1, 'axis-parallel 2.1 um, cell 2.2 um: an error', g3)
ok('2.1 um' in R.gap_text(g3) and '(13.05, 50) um' in R.gap_text(g3) and 'TopMetal2' in R.gap_text(g3) and 'at most 2.1 um' in R.gap_text(g3), 'error text: gap, position, layer, the cell to use', R.gap_text(g3))
ok(R.check_gaps({**job, 'refined_cellsize': 1.6}, shapes, ML) is None, 'axis-parallel 2.1 um, cell 1.6 um: resolved with margin (2.1 >= 1.25 x 1.6), no message')
ok(R.check_gaps({**job, 'refined_cellsize': 1}, shapes, ML) is None, 'cell 1 um: no message (no "two cells" band)')
g4 = R.check_gaps({**job, 'refined_cellsize': 2.6}, {(126, 0): shapes[(126, 0)]}, ML)
ok(g4 and g4['layer'] == 'TopMetal1' and g4['port'] == 1 and g4['gap'] == 3.0 and g4['level'] == 'warning' and 'the gap of port 1' in R.gap_text(g4), 'cell 2.6 um, TopMetal1 only: the 3 um gap of port 1 is named', g4)
# 45-degree gaps: the octagonal rings, 2.1 um apart (as inductor3 w=12u s=2.1u): any cell of at most 2.1 / sqrt(2) = 1.485 um resolves them
octs = {(134, 0): halves(inner) + halves(outer)}
lv = {c: (R.check_gaps({**job, 'refined_cellsize': c}, octs, ML) or {}).get('level') for c in (2, 1.5, 1.4, 1.15, 1)}
ok(lv == {2: 'error', 1.5: 'error', 1.4: 'warning', 1.15: None, 1: None}, '45-degree 2.1 um gap: cell 2 and 1.5 refused, 1.4 marginal, 1.15 and 1 resolved', lv)
g5 = R.check_gaps({**job, 'refined_cellsize': 2}, octs, ML)
ok(g5 and abs(g5['geff'] - 1.4849) < 2e-4 and g5['angle'] == 45 and 'across a 45-degree edge: any cell of at most 1.4849 um resolves it' in R.gap_text(g5),
   '45-degree text: the gap, the direction and the cell to use', R.gap_text(g5) if g5 else g5)
ok(R.check_gaps(job, {}, ML) is None, 'no shapes: no gap')

# ---------------------------------------------------------------- the mesh check
# Reference: an independent model of openEMS's discretization (lossy metal: an E edge conducts when one of its
# quarter-cell samples (x + dx/2, y +- dy/4) / (x +- dx/4, y + dy/2) lies in metal), union-find over all edges of the
# grid, two conductors merged when one component touches both. It matched openEMS 0.37's material dump edge for edge
# on 140 random cases (workflow and refined meshes) and its operator dump (PEC: the edge middle) on 60. The mesh is
# the workflow's own xy mesher (gds2openEMS create_xy_mesh_from_polygons) run on the polygons.
PDK = os.environ.get('PDK_ROOT') or os.path.join(os.path.expanduser('~'), 'eda', 'pdks')
WF = os.path.join(PDK, 'ihp-sg13g2', 'libs.tech', 'openems', 'workflow')
if not os.path.isdir(os.path.join(WF, 'modules')):
    ok(False, 'mesh check: the gds2openEMS workflow of the IHP PDK', 'not found at %s (set PDK_ROOT)' % WF)
else:
    import contextlib
    import io
    import numpy as np
    from shapely import affinity
    sys.path.insert(0, WF)
    from modules import util_meshlines  # noqa: E402
    from modules.util_gds_reader import all_polygons_list  # noqa: E402
    from CSXCAD import ContinuousStructure  # noqa: E402

    def pdk_lines(polys, c):
        """the workflow's xy mesh lines (um) of polygons (nm) at cell c (max cell 145 um: 30 GHz, 20 cells per wavelength)"""
        ap = all_polygons_list()
        for pts in polys:
            ap.add_polygon([[x / 1000, y / 1000] for x, y in pts], 134)
        grid = ContinuousStructure().GetGrid()
        grid.SetDeltaUnit(1e-6)
        with contextlib.redirect_stdout(io.StringIO()):
            util_meshlines.create_xy_mesh_from_polygons(grid, ap, 6.0, 0, c, 145.0)
        return np.array(sorted(grid.GetLines('x'))), np.array(sorted(grid.GetLines('y')))

    def ref_merged(conds, xs, ys):
        """the reference: conductors (lists of polygons, nm) joined on the lines xs, ys (um)"""
        P, own = [], []
        for k, cc in enumerate(conds):
            for p in cc:
                P.append(Polygon([(x / 1000, y / 1000) for x, y in p]))
                own.append(k)
        own = np.array(own + [-1])
        tree = shapely.STRtree(P)
        dx, dy = np.diff(xs), np.diff(ys)
        dym, dyp = np.r_[0, dy], np.r_[dy, 0]
        dxm, dxp = np.r_[0, dx], np.r_[dx, 0]
        X, Y = np.meshgrid(xs, ys, indexing='ij')

        def mask(pts):
            lab = np.full(len(pts), -1)
            pi, gi = tree.query(shapely.points(pts), predicate='dwithin', distance=1e-6)
            lab[pi] = gi
            o = own[lab]
            return np.where(o >= 0, 1 << np.maximum(o, 0), 0)
        xm = (X[:-1] + X[1:]) / 2
        ex = [np.stack([xm, Y[:-1] + dyp[None, :] / 4], -1), np.stack([xm, Y[:-1] - dym[None, :] / 4], -1)]
        ym = (Y[:, :-1] + Y[:, 1:]) / 2
        ey = [np.stack([X[:, :-1] + dxp[:, None] / 4, ym], -1), np.stack([X[:, :-1] - dxm[:, None] / 4, ym], -1)]
        mx = mask(ex[0].reshape(-1, 2)) | mask(ex[1].reshape(-1, 2))
        my = mask(ey[0].reshape(-1, 2)) | mask(ey[1].reshape(-1, 2))
        nx, ny = len(xs), len(ys)
        par = list(range(nx * ny))

        def root(a):
            while par[a] != a:
                par[a] = par[par[a]]
                a = par[a]
            return a
        edges = [(i * ny + j, (i + 1) * ny + j, m) for (i, j), m in zip(np.ndindex(nx - 1, ny), mx) if m] + \
                [(i * ny + j, i * ny + j + 1, m) for (i, j), m in zip(np.ndindex(nx, ny - 1), my) if m]
        for a, b, _ in edges:
            ra, rb = root(a), root(b)
            if ra != rb:
                par[max(ra, rb)] = min(ra, rb)
        seen = {}
        for a, _, m in edges:
            r = root(a)
            seen[r] = seen.get(r, 0) | int(m)
        return any(bin(m).count('1') > 1 for m in seen.values())

    TM2 = type('ML2', (), {'metals': [M('TopMetal2', 134)]})

    def new_check(conds, c):
        """the runner as run() uses it: the workflow's lines, the refinement, the final mesh check; (gap, xs, ys, added)"""
        polys = [p for cc in conds for p in cc]
        x0, y0 = pdk_lines(polys, c)
        lay = [(134, 'TopMetal2', R.layer_union(polys), 'quarter')]
        xs, ys, added = R.refine_gap_mesh(lay, x0, y0, c)
        job_c = {'refined_cellsize': c, 'ports': []}
        gap = R.check_mesh_gaps(job_c, lay, xs, ys, R.check_gaps(job_c, {(134, 0): polys}, TM2))
        return gap, xs, ys, x0, y0, added

    # deterministic cases
    A, B = rect(0, 0, 10000, 20000), rect(11500, 0, 21500, 20000)
    g6, xs6, ys6, _, _, _ = new_check([[A], [B]], 2.0)
    ok(g6 and g6['level'] == 'error' and g6['merged'] and g6['gap'] == 1.5 and ref_merged([[A], [B]], xs6, ys6)
       and 'the mesh merges the conductors' in R.gap_text(g6) and 'at most 1.5 um' in R.gap_text(g6),
       'axis-parallel 1.5 um at cell 2 um: the lines of the two edges are joined (closer than 0.8 cells), the mesh merges them: an error', g6)
    B = rect(11700, 0, 21700, 20000)
    g7, xs7, ys7, _, _, _ = new_check([[A], [B]], 2.0)
    ok(g7 and g7['level'] == 'warning' and not g7['merged'] and g7['geff'] == 1.7 and not ref_merged([[A], [B]], xs7, ys7)
       and 'stay apart only because of where the mesh lines lie' in R.gap_text(g7),
       'axis-parallel 1.7 um at cell 2 um: both edges are mesh lines, the conductors stay apart: a warning, not an error', g7)
    # within one polygon: a U whose notch (1 um) is narrower than the cell merges its arms; a 45-degree notch tip does not count
    U1 = [(0, 0), (0, 30000), (8000, 30000), (8000, 6000), (9000, 6000), (9000, 30000), (17000, 30000), (17000, 0)]
    sU = R.mesh_sites(R.layer_union([U1]), *(v * 1000 for v in pdk_lines([U1], 2.0)))
    ok(len(sU) > 0 and all(abs(s['gap'] - 1000) < 1 for s in sU), 'U shape, 1 um notch at cell 2 um: the arms merge (a gap within one polygon)', sU[:2])
    V1 = [(0, 0), (0, 20000), (20000, 20000), (20000, 18000), (6000, 4000), (20000, 4000), (20000, 0)]
    sV = R.mesh_sites(R.layer_union([V1]), *(v * 1000 for v in pdk_lines([V1], 2.0)))
    near_tip = [s for s in sV if math.hypot(s['x'] - 6000, s['y'] - 4000) < 3000]
    ok(not near_tip, 'a 45-degree notch: its tip filled by the mesh is no gap', near_tip[:2])
    # the old rule's misses (both confirmed with openEMS's material dump, before and after the refinement): g_eff 1.58 um
    # at cell 1.4 um (a warning) next to short diagonal edges, merged in 2.7 um cells; g_eff 2.27 um at cell 2 um (an
    # edge at 15.9 degrees), merged in 3.2 um cells
    MISSES = [(1.4, 1.58, [[[(3850, -101), (6542, 2591), (6542, 3199), (1509, 8232), (-1322, 8367), (-2534, 7154), (-2534, 6283)]],
                           [[(-1079, -2268), (1423, -2999), (2505, -1916), (-1704, 2292), (-4173, 2990), (-4370, 2794), (-4322, 975)]]]),
              (2.0, 2.2705, [[[(4109, -2855), (6483, -1937), (8193, 5808), (4716, 6576), (3344, 5699), (2484, 1808), (3649, -2753)]],
                             [[(11473, -10900), (14965, -8051), (16843, -6173), (16843, -2178), (14920, -255), (9983, -1659), (9278, -2363), (7874, -7301)]]])]
    for cm, ge, MISS in MISSES:
        old = R.check_gaps({'refined_cellsize': cm, 'ports': []}, {(134, 0): [p for cc in MISS for p in cc]}, TM2)
        g8, xs8, ys8, x08, y08, add8 = new_check(MISS, cm)
        ok(old and old['level'] == 'warning' and ref_merged(MISS, x08, y08) and add8 and not ref_merged(MISS, xs8, ys8)
           and g8 and g8['level'] == 'warning' and abs(g8['geff'] - ge) < 1e-3,
           'the old miss at cell %g um: passed with g_eff %g um but merged on the workflow mesh; the refined mesh keeps it apart' % (cm, ge), (old, add8, g8))

    # the fixture: 12 layouts the workflow mesh merges although their g_eff resolves with the cell (openEMS-confirmed)
    FX = json.load(open(os.path.join(HERE, 'fixtures', 'em', 'gap_refine_cases.json')))['cases']
    bad = []
    for k, fx in enumerate(FX):
        conds = [[[tuple(v) for v in p] for p in cc] for cc in fx['conductors']]
        g9, xs9, ys9, x09, y09, add9 = new_check(conds, fx['cell'])
        if not (ref_merged(conds, x09, y09) and add9 and not ref_merged(conds, xs9, ys9) and not (g9 and g9['level'] == 'error')):
            bad.append(k)
    ok(len(FX) == 12 and not bad, 'fixture: %d layouts merged on the workflow mesh are kept apart by the refinement, not refused' % len(FX), bad)

    # random two-conductor layouts: chamfered corners (45 degrees and unequal legs), short diagonal edges, rotated
    # shapes (45 degrees and others), parallelograms, gaps of 0.3 to 2.4 cells in any direction; then 45-degree shapes
    # with gaps of 1 to 2 cells, where the workflow's mesh is too coarse most often
    def chamfered(rng, w, h, c):
        pts = []
        for k, (x, y, sx, sy) in enumerate([(0, 0, 1, 1), (w, 0, -1, 1), (w, h, -1, -1), (0, h, 1, -1)]):
            if rng.random() < 0.65:
                a = rng.uniform(0.2, 3.0) * c
                b = a if rng.random() < 0.6 else rng.uniform(0.2, 3.0) * c
                a, b = min(a, w * 0.45), min(b, h * 0.45)
                pts += [(x, y + sy * b), (x + sx * a, y)] if k in (0, 2) else [(x + sx * a, y), (x, y + sy * b)]
            else:
                pts.append((x, y))
        return Polygon(pts)

    def shape(rng, c, diag):
        kind = rng.random()
        p = chamfered(rng, rng.uniform(1.5, 7) * c, rng.uniform(1.5, 7) * c, c)
        if diag or kind < 0.3:
            p = affinity.rotate(p, 45, origin='centroid')
        elif kind < 0.45:
            p = affinity.rotate(p, rng.choice([15, 30, 60, 75]) + rng.uniform(-3, 3), origin='centroid')
        elif kind < 0.55:
            L, W = rng.uniform(0.5, 5) * c, rng.uniform(1, 4) * c
            p = Polygon([(0, 0), (W, 0), (W + L, L), (L, L)])
        return p

    def snap(p):
        out = []
        for v in [(int(round(x * 1000)), int(round(y * 1000))) for x, y in list(p.exterior.coords)[:-1]]:
            if not out or v != out[-1]:
                out.append(v)
        if out[0] == out[-1]:
            out.pop()
        return out

    def two(rng, c, grange, diag):
        while True:
            P, Q = shape(rng, c, diag), shape(rng, c, diag)
            Q = affinity.translate(Q, P.centroid.x - Q.centroid.x, P.centroid.y - Q.centroid.y)
            th = rng.uniform(0, 2 * math.pi) if rng.random() < 0.5 else rng.choice(range(0, 360, 45)) * math.pi / 180
            u, g, lo, hi = (math.cos(th), math.sin(th)), rng.uniform(*grange) * c, 0.0, 100 * c
            for _ in range(60):
                t = (lo + hi) / 2
                lo, hi = (t, hi) if P.distance(affinity.translate(Q, u[0] * t, u[1] * t)) < g else (lo, t)
            a, b = snap(P), snap(affinity.translate(Q, u[0] * hi, u[1] * hi))
            if len(a) >= 3 and len(b) >= 3 and Polygon(a).is_valid and Polygon(b).is_valid and Polygon(a).distance(Polygon(b)) > 20:
                return [[a], [b]]

    # PEC and sheet layers: the edge middle; the same two gaps
    lay_m = [(134, 'TopMetal2', R.layer_union([A, rect(11500, 0, 21500, 20000)]), 'mid')]
    xm, ym = pdk_lines([A, rect(11500, 0, 21500, 20000)], 2.0)
    lay_m2 = [(134, 'TopMetal2', R.layer_union([A, B]), 'mid')]
    xm2, ym2 = pdk_lines([A, B], 2.0)
    ok(R.check_mesh_gaps({'refined_cellsize': 2.0, 'ports': []}, lay_m, xm, ym)['level'] == 'error'
       and R.check_mesh_gaps({'refined_cellsize': 2.0, 'ports': []}, lay_m2, xm2, ym2) is None,
       'PEC rule (edge middle): 1.5 um at cell 2 um merges, 1.7 um stays apart')
    class Mx:
        def __init__(self, name, num, material, via=False, sheet=False):
            self.name, self.layernum, self.material, self.is_via, self.is_sheet = name, num, material, via, sheet
    rules = R.gap_layers(type('MLx', (), {'metals': [Mx('TopMetal2', 134, 'TopMetal2'), Mx('TopVia2', 133, 'TopVia2', via=True),
                                                     Mx('M5pec', 67, 'pec'), Mx('SUBGND', 250, 'PEC', sheet=True), Mx('RSIL', 314, 'RSIL', sheet=True)]}))
    eq_rules = rules == {134: ('TopMetal2', 'quarter'), 67: ('M5pec', 'mid'), 250: ('SUBGND', 'mid'), 314: ('RSIL', 'mid')}
    ok(eq_rules, 'gap layers: lossy metal by quarter cells; PEC and sheets by the edge middle; vias not checked', rules)

    rng = random.Random(31)
    st = {'cases': 0, 'old_refused': 0, 'old_false': 0, 'old_miss': 0, 'merged_workflow_mesh': 0, 'refined': 0,
          'new_refused': 0, 'new_false': 0, 'new_miss': 0, 'x_checked': 0, 'x_wrong': 0}
    for t in range(2000):
        c = rng.choice([1.0, 1.4, 2.0, 2.5])
        conds = two(rng, c, (0.3, 2.4), False) if t < 600 else two(rng, c, (1.0, 2.0), True)
        polys = [p for cc in conds for p in cc]
        gap, xs, ys, x0, y0, added = new_check(conds, c)
        m0 = ref_merged(conds, x0, y0)
        old = R.check_gaps({'refined_cellsize': c, 'ports': []}, {(134, 0): polys}, TM2)
        old_ref = bool(old and old['level'] == 'error')
        st['cases'] += 1
        st['merged_workflow_mesh'] += m0
        st['old_refused'] += old_ref
        st['old_false'] += old_ref and not m0
        st['old_miss'] += m0 and not old_ref
        st['refined'] += bool(added)
        m1 = ref_merged(conds, xs, ys) if (added or m0) else False
        new_ref = bool(gap and gap['level'] == 'error')
        st['new_refused'] += new_ref
        st['new_false'] += new_ref and not m1
        st['new_miss'] += m1 and not new_ref
        if new_ref:
            # the numbers of the message: the cell it names resolves the job
            st['x_checked'] += 1
            gx, xs2, ys2, _, _, _ = new_check(conds, gap['use'])
            if (gx and gx['level'] == 'error') or ref_merged(conds, xs2, ys2):
                st['x_wrong'] += 1
    print('random two-conductor layouts (old: the g_eff rule alone on the workflow mesh; new: the mesh check on the final mesh):', st)
    ok(st['new_miss'] == 0, 'random layouts: the check never passes a job whose mesh merges conductors (%d cases)' % st['cases'], st)
    ok(st['new_false'] == 0, 'random layouts: the check refuses only jobs whose mesh merges conductors', st)
    ok(st['x_checked'] > 50 and st['x_wrong'] == 0, 'random layouts: the cell the message names resolves the job (%d refused jobs)' % st['x_checked'], st)

# ---------------------------------------------------------------- optional: real layouts (GDS files given as arguments)
# openems-python tests/em_gap_test.py <file.gds> <cell um>: prints the smallest effective gap per layer (search radius
# 1.25 sqrt(2) cells)
for a in range(1, len(sys.argv) - 1, 2):
    import gdspy
    lib = gdspy.GdsLibrary(unit=1e-6, precision=1e-9)
    lib.read_gds(sys.argv[a], units='convert')
    c = lib.top_level()[0]
    c.flatten()
    sh = {}
    for (l, dt), ps in c.get_polygons(by_spec=True).items():
        sh[(int(l), int(dt))] = [[(int(round(x * 1000)), int(round(y * 1000))) for x, y in p] for p in ps]
    cell = float(sys.argv[a + 1])
    for (l, dt) in sorted(sh):
        if dt == 0:
            r_ = R.layer_gap(sh[(l, dt)], R.GAP_MARGIN * math.sqrt(2) * cell * 1000)
            print('%s layer %d: %s' % (os.path.basename(sys.argv[a]), l, 'no gap in the search radius' if r_ is None else
                                       'gap %.5g um (effective %.5g um) between (%.4g, %.4g) and (%.4g, %.4g) um' % (r_[0] / 1000, r_[3] / 1000, r_[1][0] / 1000, r_[1][1] / 1000, r_[2][0] / 1000, r_[2][1] / 1000)))

print('em_gap_test: %d passed, %d failed' % (passes, fails))
sys.exit(1 if fails else 0)
