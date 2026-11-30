# HDLPhy regression: plants one layout fault in a copy of final.gds (KLayout batch script).
#   klayout -b -r plant_gds_fault.py -rd gds=IN.gds -rd out=OUT.gds -rd fault=NAME -rd pdk=sky130A|ihp-sg13g2
# Faults:
#   spacing   a metal-2 bar 0.10 um beside the longest metal-2 wire of the top cell (below the minimum space)
#   width     a metal-1 sliver 0.10 um wide in an empty corner of the die (below the minimum width)
#   offgrid   a metal-2 box whose corners are 1 nm off the 5 nm manufacturing grid, in an empty corner
#   short     a bar on the pin layer joining two neighbouring signal pins of the same die edge
#   open      a 0.6 um gap cut across the longest metal-2 wire, away from vias
#   power     every via under one VPWR stripe of the vertical stripe layer removed (the stripe floats)
# Prints '##FAULT <name> <what was done>' (or '##FAULT-ERROR ...' when the fault could not be planted).
import sys

import pya

g = globals()
fault, pdk = g['fault'], g.get('pdk', 'ihp-sg13g2')
L = {
    'ihp-sg13g2': {'m1': (8, 0), 'm2': (10, 0), 'm3': (30, 0), 'm2txt': (10, 25), 'm3txt': (30, 25),
                   'stripe': (126, 0), 'stripe_txt': (126, 25), 'stripe_vias': [(125, 0), (133, 0)],
                   'vias': [(19, 0), (29, 0)]},
    'sky130A': {'m1': (68, 20), 'm2': (69, 20), 'm3': (70, 20), 'm2txt': (69, 5), 'm3txt': (70, 5),
                'stripe': (71, 20), 'stripe_txt': (71, 5), 'stripe_vias': [(70, 44), (71, 44)],
                'vias': [(68, 44), (69, 44)]},
}[pdk]

ly = pya.Layout()
ly.read(g['gds'])
top = ly.top_cell()
um = lambda v: int(round(v / ly.dbu))  # noqa: E731
li = {k: ly.layer(*v) for k, v in L.items() if isinstance(v, tuple)}


def done(text):
    ly.write(g['out'])
    print('##FAULT %s %s' % (fault, text))
    sys.exit(0)


def fail(text):
    print('##FAULT-ERROR %s %s' % (fault, text))
    sys.exit(1)


def longest_m2():
    reg = pya.Region(top.shapes(li['m2'])).merged()
    best = None
    for p in reg.each():
        b = p.bbox()
        if best is None or max(b.width(), b.height()) > max(best.width(), best.height()):
            best = b
    return reg, best


def via_boxes(layers):
    """Bounding boxes (top-cell coordinates) of the shapes on the given via layers, through the hierarchy."""
    out = pya.Region()
    for v in layers:
        out += pya.Region(top.begin_shapes_rec(ly.layer(*v)))
    return out


corner = top.bbox()
if fault == 'spacing':
    # the longest straight edge of the top cell's metal 2; the bar goes on its outer side, 0.10 um away
    reg = pya.Region(top.shapes(li['m2'])).merged()
    best = None
    for e in reg.edges().each():
        if e.length() > um(2.0) and (best is None or e.length() > best.length()):
            best = e
    if best is None:
        fail('no metal-2 wire in the top cell')
    c = best.bbox().center()
    gap, w, half = um(0.10), um(0.20), um(0.5)
    if best.dx() == 0:       # vertical edge
        sides = [pya.Box(c.x + gap, c.y - half, c.x + gap + w, c.y + half), pya.Box(c.x - gap - w, c.y - half, c.x - gap, c.y + half)]
        probes = [pya.Box(c.x + 1, c.y - 1, c.x + 5, c.y + 1), pya.Box(c.x - 5, c.y - 1, c.x - 1, c.y + 1)]
    else:
        sides = [pya.Box(c.x - half, c.y + gap, c.x + half, c.y + gap + w), pya.Box(c.x - half, c.y - gap - w, c.x + half, c.y - gap)]
        probes = [pya.Box(c.x - 1, c.y + 1, c.x + 1, c.y + 5), pya.Box(c.x - 1, c.y - 5, c.x + 1, c.y - 1)]
    for bar, probe in zip(sides, probes):
        if reg.interacting(pya.Region(probe)).is_empty():     # outside the wire
            top.shapes(li['m2']).insert(bar)
            done('metal-2 bar %s, 0.10 um from the wire edge %s' % (bar, best))
    fail('no outer side found')
elif fault == 'width':
    bar = pya.Box(corner.left + um(0.6), corner.bottom + um(0.6), corner.left + um(0.7), corner.bottom + um(2.6))
    top.shapes(li['m1']).insert(bar)
    done('metal-1 sliver 0.10 x 2.00 um at %s' % bar)
elif fault == 'offgrid':
    x, y = corner.left + um(1.2) + 1, corner.bottom + um(0.8) + 1
    bar = pya.Box(x, y, x + um(0.5), y + um(1.0))
    top.shapes(li['m2']).insert(bar)
    done('metal-2 box %s, corners 1 nm off the 5 nm grid' % bar)
elif fault == 'short':
    for layer, txt in (('m3', 'm3txt'), ('m2', 'm2txt')):
        pins = []
        for sh in top.shapes(li[txt]).each(pya.Shapes.STexts):
            t = sh.text
            if t.string in ('VPWR', 'VGND'):
                continue
            pins.append((t.x, t.y, t.string))
        if len(pins) < 2:
            continue
        # neighbours on one edge: same x (left/right edges, horizontal pin layer) or same y (top/bottom)
        groups = {}
        for x, y, s in pins:
            groups.setdefault(('x', x) if layer == 'm3' else ('y', y), []).append((x, y, s))
        for key in sorted(groups):
            grp = sorted(groups[key])
            if len(grp) >= 2:
                (x1, y1, s1), (x2, y2, s2) = grp[0], grp[1]
                w = um(0.10)
                bar = pya.Box(min(x1, x2) - w, min(y1, y2) - w, max(x1, x2) + w, max(y1, y2) + w)
                top.shapes(li[layer]).insert(bar)
                done('pins %s and %s joined by a %s bar %s' % (s1, s2, layer, bar))
    fail('no two signal pins on one edge')
elif fault == 'open':
    reg, b = longest_m2()
    if b is None:
        fail('no metal-2 wire in the top cell')
    vias = via_boxes(L['vias'])
    vertical = b.height() >= b.width()
    span = (b.bottom, b.top) if vertical else (b.left, b.right)
    gap = um(0.6)
    pos = span[0] + um(1.0)
    while pos + gap < span[1] - um(1.0):
        cut = pya.Box(b.left - um(0.2), pos, b.right + um(0.2), pos + gap) if vertical else \
            pya.Box(pos, b.bottom - um(0.2), pos + gap, b.top + um(0.2))
        if pya.Region(cut.enlarged(um(0.3), um(0.3))).interacting(vias).is_empty():
            top.shapes(li['m2']).clear()
            top.shapes(li['m2']).insert(reg - pya.Region(cut))
            done('gap %s cut across the metal-2 wire %s' % (cut, b))
        pos += um(0.1)
    fail('no via-free spot on the longest metal-2 wire')
elif fault == 'power':
    stripe = None
    for sh in top.shapes(li['stripe_txt']).each(pya.Shapes.STexts):
        if sh.text.string == 'VPWR':
            pt = pya.Point(sh.text.x, sh.text.y)
            for p in pya.Region(top.shapes(li['stripe'])).merged().each():
                if p.inside(pt) or p.bbox().contains(pt):
                    stripe = p.bbox()
                    break
        if stripe:
            break
    if stripe is None:
        fail('no labelled VPWR stripe')
    via_layers = [ly.layer(*v) for v in L['stripe_vias']]
    gone = 0
    for inst in list(top.each_inst()):
        c = inst.cell
        if any(not c.bbox_per_layer(v).empty() for v in via_layers) and inst.bbox().overlaps(stripe):
            inst.delete()
            gone += 1
    for v in via_layers:              # vias drawn in the top cell itself
        for sh in list(top.shapes(v).each_overlapping(stripe)):
            top.shapes(v).erase(sh)
            gone += 1
    if not gone:
        fail('no vias under the VPWR stripe %s' % stripe)
    done('%d vias under the VPWR stripe %s removed' % (gone, stripe))
else:
    fail('unknown fault')
