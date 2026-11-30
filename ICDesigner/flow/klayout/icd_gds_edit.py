# KLayout batch script (ICDesigner): a copy of a layout prepared for extraction with black boxes.
#   klayout -b -r icd_gds_edit.py -rd job=<job.json>
# job.json: { "in": <gds>, "out": <gds>, "top": <cell>,
#             "clear": [<cell>, ...],              cells emptied (shapes and instances): the spiral-inductor PCells
#                                                  for Magic, which does not know the device and would short its ends
#             "abstracts": { <cell>: [{ "name": <pin>, "layer": [l, d], "text": [l, d], "box": [x1, y1, x2, y2] }] },
#                                                  black-box cells: their content is replaced by their pins (a rectangle
#                                                  on the pin's metal per pin, um in the cell's coordinates)
#             "marks": <json out>, "texts": true,  texts false: the marks are listed but not written (Magic
#                                                  would make ports of them)
#             "stack": { conductors, connect, devices, device_pairs },   the conductor layers (below), optional
#             "conductors": true,                  a conductor of a black box with exactly one pin stays whole
#             "touches": <json out> }              where the layout around a black box touches its conductors
# For every placement of an abstract cell (anywhere below the top cell, in a stable order: cell name, then x, y of the
# placement) the top cell gets a text "icd~bb<k>~<pin>" on the pin's text layer at the centre of each pin: the
# extraction finds the net there (icd_lvs_hooks.lvs, marks) and the text names no net. marks gets
# [{ "mark", "k", "cell", "pin", "x", "y", "trans" }] (um, top-cell coordinates).
#
# Conductors (with "stack"): the content of each abstract cell is split into its conductors, the connected pieces of
# its metals, vias and contacts with the pin rectangles (stack.conductors: { name, layers: [[l, d]], minus: [[l, d]]
# (taken out, e.g. metal slits and metal-resistor marks), draw: [l, d] (the layer a kept piece is written on), text:
# [l, d] (metals only: the layer of their labels) }; stack.connect: [[layer, layer]] pairs that connect; the KLayout
# netlist extractor finds the pieces). A conductor with exactly one pin is written whole ("conductors": true, the
# KLayout copy), so wiring anywhere on it reaches that pin; the other conductors (no pin, or several pins on one piece
# of metal, as the ends of a coil) leave only their pin rectangles. For every placement, the shapes of the layout
# around it (outside every abstract cell, plus what the other placements keep) that touch one of its conductors on a
# connected layer get a probe text "icd~bt<k>~<n>" on a metal of that shape: the extraction finds the net there, and
# icd_flow.py (bb_calls) decides from the nets whether the touch is a connection through a pin (allowed) or wiring
# on the black box's metal away from its pins (refused). Touches that need no net to judge are refused here:
# stack.devices ({ name, layers }: poly, active, well) and stack.device_pairs ([[layer of the layout around, layer of
# the black box]]): a touch of the black box's device layers; a via of the layout around on a conductor with no metal
# of the layout around on it; two placements whose content touches outside what they keep.
# touches gets { "placements": [{ k, cell, x, y, angle, mirror, conductors: [{ pins, kept }] }],
#                "probes": [{ mark, k, cell, conductor, pins, kept, layer, on, x, y, at }],
#                "refusals": [{ k, cell, kind: device|via|overlap, layer, on, at, other }] } (um, top-cell coordinates).
# Cost: the conductors of a cell once, O(n log n) in its shapes (KLayout's netlist extractor); per placement the shapes
# of the layout that touch its bounding box (a box query) and region operations on them, O((m + n) log(m + n)).
# Prints "##ICDOK <out>" or "##ICDERR <message>".
import json

import pya

spec = json.load(open(job))  # noqa: F821 (job is set by -rd)
ly = pya.Layout()
ly.read(spec['in'])
top = ly.cell(spec['top'])
if top is None:
    print('##ICDERR no cell %s in %s' % (spec['top'], spec['in']))
    raise SystemExit(1)
missing = [c for c in list(spec.get('clear') or []) + list((spec.get('abstracts') or {}).keys()) if not ly.has_cell(c)]
if missing:
    print('##ICDERR cells not in the layout: %s' % ', '.join(sorted(missing)))
    raise SystemExit(1)
dbu = ly.dbu
NEAR = 5      # dbu: a touch along an edge is looked for within this distance

# the placements of the abstract cells, before any cell is changed
abstracts = spec.get('abstracts') or {}
stack = spec.get('stack') if abstracts and spec.get('touches') else None
places = []
if abstracts:
    it = pya.RecursiveInstanceIterator(ly, top)
    it.targets = [ly.cell(c).cell_index() for c in abstracts]
    while not it.at_end():
        t = it.trans() * it.inst_trans()
        # a black box inside another black box goes with the outer one
        if not any(ly.cell(e.cell_inst().cell_index).name in abstracts for e in it.path()):
            places.append((it.inst_cell().name, t))
        it.next()
    places.sort(key=lambda p: (p[0], p[1].disp.x, p[1].disp.y, str(p[1])))


def pin_box(p):
    x1, y1, x2, y2 = p['box']
    return pya.DBox(x1, y1, x2, y2).to_itype(dbu)


def layer_region(cell, layers, minus=(), box=None):
    """the shapes of cell and its subcells on layers, without those on minus (cell dbu); box: only shapes touching it"""
    def get(lds):
        r = pya.Region()
        for l, d in lds:
            li = ly.find_layer(l, d)
            if li is not None:
                r.insert(cell.begin_shapes_rec_touching(li, box) if box is not None else cell.begin_shapes_rec(li))
        return r
    r = get(layers)
    if minus and not r.is_empty():
        r -= get(minus)
    return r


def poly_key(p):
    b = p.bbox()
    return (b.left, b.bottom, b.right, b.top, str(p))


def inner_point(reg):
    """a point inside reg (dbu): the centre of its largest trapezoid; None if reg is empty"""
    best = None
    for poly in reg.each_merged():
        for tz in poly.decompose_trapezoids():
            a = tz.area()
            if best is None or a > best[0]:
                best = (a, tz)
    if best is None:
        return None
    pts = list(best[1].each_point())
    return pya.Point(round(sum(p.x for p in pts) / len(pts)), round(sum(p.y for p in pts) / len(pts)))


def um(v):
    return round(v * dbu, 4)


def first_at(reg):
    """the centre of the first piece of reg (stable order), top dbu: where a touch is reported"""
    ps = sorted(reg.each_merged(), key=poly_key)
    return ps[0].bbox().center() if ps else reg.bbox().center()


COND = {}            # conductor layer name -> definition
METAL_OF = {}        # draw layer (l, d) -> conductor layer name
NEXT = {}            # layer name -> the layer names it connects to (itself first)
if stack:
    for cd in stack['conductors']:
        COND[cd['name']] = cd
        METAL_OF[tuple(cd['draw'])] = cd['name']
        NEXT[cd['name']] = [cd['name']]
    for a, b in stack['connect']:
        NEXT[a].append(b)
        NEXT[b].append(a)
    DEVS = {d['name']: d for d in stack.get('devices') or []}


def cell_conductors(name):
    """the conductors of an abstract cell (cell dbu): [{ pins, kept, regs: { layer name: Region } }] in a stable order,
    and its device layers { name: Region }"""
    cell = ly.cell(name)
    pins = abstracts[name]
    l2n = pya.LayoutToNetlist(pya.RecursiveShapeIterator(ly, cell, []))
    regs = {}
    for n, cd in COND.items():
        r = layer_region(cell, cd['layers'], cd.get('minus') or ())
        for p in pins:
            if tuple(p['layer']) == tuple(cd['draw']):
                r.insert(pin_box(p))
        regs[n] = r
        l2n.register(r, n)
        l2n.connect(r)
    for a, b in stack['connect']:
        l2n.connect(regs[a], regs[b])
    l2n.extract_netlist()
    circ = l2n.netlist().circuit_by_name(cell.name) or next(iter(l2n.netlist().each_circuit()), None)
    on = {}
    for p in pins:
        n = METAL_OF.get(tuple(p['layer']))
        if n is None:
            raise ValueError('black box %s: pin %s on layer %d/%d, which is no conductor layer' % (name, p['name'], p['layer'][0], p['layer'][1]))
        net = l2n.probe_net(regs[n], pin_box(p).center())
        if net is None:
            raise ValueError('black box %s: no conductor found at pin %s' % (name, p['name']))
        on.setdefault(net.cluster_id, set()).add(p['name'])
    out = []
    for net in (circ.each_net() if circ else []):
        rs = {}
        for n in COND:
            r = l2n.shapes_of_net(net, regs[n], True)
            if not r.is_empty():
                rs[n] = r.merged()
        if not rs:
            continue
        ps = sorted(on.get(net.cluster_id, ()))
        bb = pya.Box()
        for r in rs.values():
            bb += r.bbox()
        out.append({'pins': ps, 'kept': len(ps) == 1, 'regs': rs, 'key': (ps, bb.left, bb.bottom, bb.right, bb.top)})
    out.sort(key=lambda c: c['key'])
    devs = {n: layer_region(cell, d['layers']).merged() for n, d in DEVS.items()}
    return out, devs


try:
    info = {name: cell_conductors(name) for name in sorted(abstracts)} if stack else {}
except ValueError as e:
    print('##ICDERR %s' % e)
    raise SystemExit(1)
# the bounding box of each placement (top dbu), before the content goes
pbox = [ly.cell(name).bbox().transformed(t) for name, t in places]

for name in sorted(set(spec.get('clear') or [])):
    ly.cell(name).clear()
for name in sorted(abstracts):
    ly.cell(name).clear()


def kept_shapes(name):
    """{ layer name: Region } (cell dbu) that the copy of abstract cell name keeps besides its pin rectangles"""
    out = {}
    if stack and spec.get('conductors'):
        for c in info[name][0]:
            if c['kept']:
                for n, r in c['regs'].items():
                    out[n] = out.get(n, pya.Region()) + r
    return out


# the layout around each placement: outside every abstract cell (they are empty now), plus what the other
# placements keep (their pin rectangles and kept conductors)
touches = {'placements': [], 'probes': [], 'refusals': []}
if stack:
    keep = {name: kept_shapes(name) for name in sorted(abstracts)}
    pinreg = {}
    for name in sorted(abstracts):
        pr = {}
        for p in abstracts[name]:
            n = METAL_OF[tuple(p['layer'])]
            pr[n] = pr.get(n, pya.Region()) + pya.Region(pin_box(p))
        pinreg[name] = pr
    pairs_dev = [tuple(x) for x in stack.get('device_pairs') or []]
    for k, (name, t) in enumerate(places):
        box = pbox[k].enlarged(NEAR)
        conds, devs = info[name]
        touches['placements'].append({'k': k, 'cell': name, 'x': um(t.disp.x), 'y': um(t.disp.y), 'angle': round(t.angle, 6),
                                      'mirror': t.is_mirror(), 'conductors': [{'pins': c['pins'], 'kept': c['kept']} for c in conds]})
        around = {}
        for n, cd in list(COND.items()) + list(DEVS.items()):
            r = layer_region(top, cd['layers'], cd.get('minus') or (), box)
            for j, (name2, t2) in enumerate(places):
                if j != k and pbox[j].touches(box):
                    for src in (keep[name2], pinreg[name2]):
                        if n in src:
                            r += src[n].transformed(t2)
            around[n] = r.merged()
        tc = [{n: r.transformed(t) for n, r in c['regs'].items()} for c in conds]
        nprobe = 0
        for ci, c in enumerate(conds):
            seen = set()
            for fl in COND:
                kr = pya.Region()
                for kl in NEXT[fl]:
                    if kl in tc[ci]:
                        kr += tc[ci][kl]
                if kr.is_empty() or around[fl].is_empty():
                    continue
                hits = sorted(around[fl].interacting(kr).each(), key=poly_key)
                for poly in hits:
                    pr = pya.Region(poly)
                    touch = pr & kr
                    if touch.is_empty():
                        touch = pr & kr.sized(NEAR)      # along an edge only
                    at = first_at(touch if not touch.is_empty() else pr)
                    on = [kl for kl in NEXT[fl] if kl in tc[ci] and not pr.interacting(tc[ci][kl]).is_empty()]
                    # the probe: on this shape if it is a metal, else on a metal of the layout around on it
                    target = None
                    if COND[fl].get('text'):
                        target = (fl, poly, touch if not touch.is_empty() else pr)
                    else:
                        for ml in NEXT[fl][1:]:
                            if not COND[ml].get('text') or around[ml].is_empty():
                                continue
                            ms = sorted(around[ml].interacting(pr).each(), key=poly_key)
                            if ms:
                                target = (ml, ms[0], pya.Region(ms[0]) & pr.sized(NEAR))
                                break
                    if target is None:
                        # a via of the layout around with no metal of that layout on it: harmless on this conductor alone;
                        # refused when it joins it to another conductor of the black box or to the device layers around
                        # (a contact on poly or active)
                        others = [cj for cj in range(len(tc)) if cj != ci and
                                  any(kl in tc[cj] and not pr.interacting(tc[cj][kl]).is_empty() for kl in NEXT[fl])]
                        below = [dl for a, dl in pairs_dev if a == fl and dl in DEVS and dl in around and not around[dl].is_empty()
                                 and not around[dl].interacting(pr).is_empty()]
                        # a via joining two conductors is reported once, from the first of them
                        if (others and min(others) > ci) or (below and not others):
                            touches['refusals'].append({'k': k, 'cell': name, 'kind': 'via', 'layer': fl, 'on': on, 'conductor': ci,
                                                        'pins': c['pins'], 'others': [conds[cj]['pins'] for cj in others], 'below': below,
                                                        'at': [um(at.x), um(at.y)]})
                        continue
                    ml, mpoly, mreg = target
                    key = (ml, poly_key(mpoly))
                    if key in seen:
                        continue
                    seen.add(key)
                    pt = inner_point(mreg) or inner_point(pya.Region(mpoly))
                    s = 'icd~bt%d~%d' % (k, nprobe)
                    nprobe += 1
                    touches['probes'].append({'mark': s, 'k': k, 'cell': name, 'conductor': ci, 'pins': c['pins'], 'kept': c['kept'],
                                              'layer': ml, 'with': fl, 'on': on, 'gds': COND[ml]['draw'], 'text': COND[ml]['text'],
                                              'x': um(pt.x), 'y': um(pt.y), 'at': [um(at.x), um(at.y)]})
        # the device layers of the black box (no pin is ever on them) and its contacts from below
        allc = {}
        for c in tc:
            for n, r in c.items():
                allc[n] = allc.get(n, pya.Region()) + r
        for fl, bl in pairs_dev:
            mine = devs[bl].transformed(t) if bl in devs else allc.get(bl, pya.Region())
            if mine.is_empty() or around.get(fl) is None or around[fl].is_empty():
                continue
            for poly in sorted(around[fl].interacting(mine).each(), key=poly_key):
                pr = pya.Region(poly)
                touch = pr & mine
                if touch.is_empty():
                    touch = pr & mine.sized(NEAR)
                at = first_at(touch if not touch.is_empty() else pr)
                touches['refusals'].append({'k': k, 'cell': name, 'kind': 'device', 'layer': fl, 'on': [bl], 'at': [um(at.x), um(at.y)]})
    # two placements whose content touches outside what they keep: the wiring of neither side sees it (a touch of a
    # pin rectangle or a kept conductor is a probe of the other placement above)
    gone = []
    for k, (name, t) in enumerate(places):
        g = {}
        for c in info[name][0]:
            if not (c['kept'] and spec.get('conductors')):
                for n, r in c['regs'].items():
                    rest = r - pinreg[name][n] if n in pinreg[name] else r
                    if not rest.is_empty():
                        g[n] = g.get(n, pya.Region()) + rest.transformed(t)
        for n, r in info[name][1].items():
            if not r.is_empty():
                g[n] = r.transformed(t)
        gone.append(g)
    for a in range(len(places)):
        for b in range(a + 1, len(places)):
            if not pbox[a].touches(pbox[b]):
                continue
            # one refusal per pair of placements: the first layer pair (stack order) where they touch
            hit = None
            for la, ra in gone[a].items():
                for lb in (NEXT.get(la) or [la]):
                    if hit is None and lb in gone[b] and not ra.interacting(gone[b][lb]).is_empty():
                        ov = ra & gone[b][lb]
                        hit = (la, lb, first_at(ov if not ov.is_empty() else ra & gone[b][lb].sized(NEAR)))
            if hit:
                touches['refusals'].append({'k': a, 'cell': places[a][0], 'kind': 'overlap', 'layer': hit[0], 'on': [hit[1]],
                                            'other': b, 'other_cell': places[b][0], 'at': [um(hit[2].x), um(hit[2].y)]})

for name in sorted(abstracts):
    c = ly.cell(name)
    for p in abstracts[name]:
        x1, y1, x2, y2 = p['box']
        c.shapes(ly.layer(p['layer'][0], p['layer'][1])).insert(pya.DBox(x1, y1, x2, y2))
    if stack:
        for n, r in kept_shapes(name).items():
            c.shapes(ly.layer(*COND[n]['draw'])).insert(r)

marks = []
for k, (name, t) in enumerate(places):
    for p in abstracts[name]:
        x1, y1, x2, y2 = p['box']
        cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0
        pt = t * pya.Point(int(round(cx / ly.dbu)), int(round(cy / ly.dbu)))
        s = 'icd~bb%d~%s' % (k, p['name'])
        if spec.get('texts', True):
            top.shapes(ly.layer(p['text'][0], p['text'][1])).insert(pya.Text(s, pya.Trans(pt.x, pt.y)))
        marks.append({'mark': s, 'k': k, 'cell': name, 'pin': p['name'], 'x': round(pt.x * ly.dbu, 4), 'y': round(pt.y * ly.dbu, 4),
                      'trans': str(t)})
if spec.get('texts', True):
    for pb in touches['probes']:
        top.shapes(ly.layer(pb['text'][0], pb['text'][1])).insert(pya.Text(pb['mark'], pya.Trans(int(round(pb['x'] / dbu)), int(round(pb['y'] / dbu)))))
ly.write(spec['out'])
if spec.get('marks'):
    json.dump(marks, open(spec['marks'], 'w'), indent=1)
if spec.get('touches'):
    json.dump(touches, open(spec['touches'], 'w'), indent=1)
print('##ICDOK %s' % spec['out'])
