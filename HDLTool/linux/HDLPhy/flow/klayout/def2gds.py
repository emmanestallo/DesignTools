# HDLPhy: DEF (+ LEF + standard-cell GDS) -> GDS, and the geometry file the Layout tab draws.
# Run with:  klayout -b -zz -r def2gds.py -rd def_file=... -rd tech_lef=... -rd cell_lef=...
#            -rd cell_gds=... -rd layer_map=... -rd lyp=... -rd top=... -rd view_prefix=... [-rd gds_out=...]
#            [-rd stack=L1,L2,...] [-rd shown=L,...] [-rd cell_prefix=...] [-rd kinds=prefix=kind,...]
#            [-rd inst_kinds=prefix=kind,...] [-rd label_pins=1]
# stack: the .lyp layer names in drawing order (bottom to top), shown by default with the 'shown' layers;
# kinds: instance kind (tap, decap, fill, clock, tie; else logic) from the cell name after cell_prefix, and from
# the instance name (inst_kinds). Without these the SKY130 values below are used.
# label_pins: a text label on every shape of every DEF pin (the reader labels only one shape per layer, so a
# power pin made of several stripes would have unlabelled stripes, which LVS cannot check).
#
# view_prefix.json  layers (name, GDS layer/datatype, colors from the PDK's .lyp), instances, pin labels
# view_prefix.bin   polygons as little-endian int32 (database units), per layer:
#                   for each polygon: contour count, then for each contour: point count, x0, y0, x1, y1, ...
#                   (the first contour is the hull, the others are holes)
import json
import os
import re
import struct
import sys
import xml.etree.ElementTree as ET

import pya

g = globals()
def_file = g['def_file']
tech_lef, cell_lef, cell_gds = g['tech_lef'], g['cell_lef'], g['cell_gds']
layer_map, lyp = g['layer_map'], g['lyp']
top_name = g['top']
view_prefix = g.get('view_prefix')
gds_out = g.get('gds_out')

# Drawing order (bottom to top) and the layers shown by default.
STACK = ['nwell.drawing', 'pwell.drawing', 'diff.drawing', 'tap.drawing', 'poly.drawing', 'licon1.drawing',
         'li1.drawing', 'mcon.drawing', 'met1.drawing', 'via.drawing', 'met2.drawing', 'via2.drawing',
         'met3.drawing', 'via3.drawing', 'met4.drawing', 'via4.drawing', 'met5.drawing']
SHOWN_EXTRA = ['prBoundary.boundary']
KINDS = [('tapvpwrvgnd', 'tap'), ('decap', 'decap'), ('fill', 'fill'), ('clkbuf', 'clock'), ('clkinv', 'clock'),
         ('conb', 'tie')]
INST_KINDS = []
CELL_PREFIX = None       # None: the cell name after its first '__' (SKY130 names)


def pairs(text):
    return [tuple(x.split('=', 1)) for x in text.split(',') if '=' in x]


if g.get('stack'):
    STACK = [x for x in g['stack'].split(',') if x]
if g.get('shown') is not None:
    SHOWN_EXTRA = [x for x in g['shown'].split(',') if x]
if g.get('kinds') is not None:
    KINDS = pairs(g['kinds'])
if g.get('inst_kinds') is not None:
    INST_KINDS = pairs(g['inst_kinds'])
if g.get('cell_prefix'):
    CELL_PREFIX = g['cell_prefix']
SHOWN = set(STACK) | set(SHOWN_EXTRA)


def load_lyp(path):
    """(layer, datatype) -> {name, fill, frame, dither, visible} from a KLayout layer-properties file."""
    out = {}
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError):
        return out
    for props in root.iter('properties'):
        src = (props.findtext('source') or '').strip()
        if '/' not in src:
            continue
        try:
            ld = src.split('@')[0]
            layer, dt = (int(v) for v in ld.split('/'))
        except ValueError:
            continue
        name = (props.findtext('name') or '').split(' - ')[0].strip() or ld
        out[(layer, dt)] = {
            'name': name,
            'fill': props.findtext('fill-color') or '#808080',
            'frame': props.findtext('frame-color') or props.findtext('fill-color') or '#808080',
            'dither': props.findtext('dither-pattern') or 'I1',
            'visible': (props.findtext('visible') or 'true') == 'true',
        }
    return out


opt = pya.LoadLayoutOptions()
cfg = opt.lefdef_config
cfg.dbu = 0.001
cfg.map_file = layer_map
cfg.lef_files = [tech_lef, cell_lef]
cfg.read_lef_with_def = False
cfg.macro_layout_files = [cell_gds]      # real cell geometry instead of the LEF abstracts
cfg.instance_property_name = 'inst'      # keep the DEF instance names
cfg.produce_cell_outlines = False
opt.lefdef_config = cfg

ly = pya.Layout()
ly.read(def_file, opt)
top = ly.cell(top_name)
if top is None:
    tops = ly.top_cells()
    if not tops:
        sys.stderr.write('def2gds: no cells read from %s\n' % def_file)
        sys.exit(1)
    top = tops[0]
print('def2gds: read %s, top %s, %d cells, dbu %g' % (os.path.basename(def_file), top.name, ly.cells(), ly.dbu))


def def_pin_shapes(path):
    """[(pin name, LEF layer, (x1, y1, x2, y2) in DEF units)] of the DEF's PINS section (ports placed N only)
    and the DEF's units per micron."""
    text = open(path, errors='replace').read()
    um = re.search(r'^\s*UNITS\s+DISTANCE\s+MICRONS\s+(\d+)', text, re.M)
    sec = re.search(r'^\s*PINS\s+\d+\s*;(.*?)^\s*END\s+PINS', text, re.M | re.S)
    out = []
    if not sec:
        return out, int(um.group(1)) if um else 1000
    for entry in sec.group(1).split(';'):
        w = entry.replace('(', ' ( ').replace(')', ' ) ').split()
        if len(w) < 2 or w[0] != '-':
            continue
        name, i, port = w[1], 2, []
        while i < len(w):
            if w[i] == '+' and i + 1 < len(w):
                key = w[i + 1]
                if key == 'PORT':
                    port = []
                    i += 2
                    continue
                if key == 'LAYER' and i + 10 < len(w) and w[i + 3] == '(':
                    nums = [w[i + 4], w[i + 5], w[i + 8], w[i + 9]]
                    port.append((w[i + 2], tuple(int(round(float(v))) for v in nums)))
                    i += 11
                    continue
                if key in ('PLACED', 'FIXED', 'COVER') and i + 6 < len(w) and w[i + 2] == '(':
                    x, y, orient = int(round(float(w[i + 3]))), int(round(float(w[i + 4]))), w[i + 6]
                    if orient == 'N':
                        for layer, (a, b, c, d) in port:
                            out.append((name, layer, (x + min(a, c), y + min(b, d), x + max(a, c), y + max(b, d))))
                    else:
                        print('def2gds: pin %s placed %s, its shapes keep the reader\'s labels' % (name, orient))
                    port = []
                    i += 7
                    continue
            i += 1
    return out, int(um.group(1)) if um else 1000


def label_layers(path):
    """{LEF layer: (GDS layer, datatype)} of the layer map's NAME entries for pins (NAME Metal1/PIN 8 25)."""
    out = {}
    for line in open(path, errors='replace'):
        w = line.split()
        if len(w) >= 4 and w[0] == 'NAME' and '/' in w[1]:
            for item in w[1].split(','):
                layer, purpose = (item.split('/', 1) + [''])[:2]
                if purpose.upper() in ('PIN', 'LABEL', 'LEFPIN') and layer not in out:
                    try:
                        out[layer] = (int(w[2]), int(w[3]))
                    except ValueError:
                        pass
    return out


if g.get('label_pins') in ('1', 'true'):
    shapes, units = def_pin_shapes(def_file)
    texts_of = label_layers(layer_map)
    scale = 1.0 / units / ly.dbu
    added = 0
    for name, layer, (x1, y1, x2, y2) in shapes:
        if layer not in texts_of:
            continue
        li = ly.layer(*texts_of[layer])
        box = pya.Box(int(round(x1 * scale)), int(round(y1 * scale)), int(round(x2 * scale)), int(round(y2 * scale)))
        if any(sh.text.string == name for sh in top.shapes(li).each_touching(box) if sh.is_text()):
            continue
        top.shapes(li).insert(pya.Text(name, pya.Trans(box.center().x, box.center().y)))
        added += 1
    print('def2gds: %d pin shapes, %d labels added' % (len(shapes), added))

# ---------------------------------------------------------------- GDS
if gds_out:
    out = pya.Layout()
    out.dbu = ly.dbu
    t = out.create_cell(top.name)
    t.copy_tree(top)
    for c in out.each_cell():          # GDS properties need integer keys: drop the name properties
        for inst in c.each_inst():
            if inst.prop_id:
                inst.prop_id = 0
    save = pya.SaveLayoutOptions()
    save.format = 'GDS2'
    out.write(gds_out, save)
    print('def2gds: wrote %s (%d bytes)' % (gds_out, os.path.getsize(gds_out)))

# ---------------------------------------------------------------- view data
if view_prefix:
    props = load_lyp(lyp)
    layers = []
    data = bytearray()
    total = 0
    for li in ly.layer_indexes():
        info = ly.get_info(li)
        if info.layer < 0:
            continue
        reg = pya.Region(top.begin_shapes_rec(li))
        if reg.is_empty():
            continue
        reg.merge()
        p = props.get((info.layer, info.datatype), {})
        name = p.get('name') or info.name or '%d/%d' % (info.layer, info.datatype)
        start = len(data) // 4
        ints = []
        count = 0
        for poly in reg.each():
            contours = [list(poly.each_point_hull())] + [list(poly.each_point_hole(h)) for h in range(poly.holes())]
            ints.append(len(contours))
            for pts in contours:
                ints.append(len(pts))
                for pt in pts:
                    ints.append(pt.x)
                    ints.append(pt.y)
            count += 1
        if count == 0:          # text-only layers (labels are exported separately)
            continue
        data += struct.pack('<%di' % len(ints), *ints)
        total += count
        bb = reg.bbox()
        order = STACK.index(name) if name in STACK else -1
        layers.append({
            'name': name, 'layer': info.layer, 'datatype': info.datatype,
            'fill': p.get('fill', '#808080'), 'frame': p.get('frame', '#808080'), 'dither': p.get('dither', 'I1'),
            'visible': name in SHOWN, 'order': order,
            'offset': start, 'length': len(ints), 'count': count,
            'bbox': [bb.left, bb.bottom, bb.right, bb.top],
        })
    # bottom-to-top drawing order: other layers (implants, markers) first, then the process stack
    layers.sort(key=lambda L: (L['order'], L['layer'], L['datatype']))

    instances = []
    for inst in top.each_inst():
        cname = inst.cell.name
        if cname.startswith('VIA_'):   # DEF vias become cells (KLayout's default prefix); list only cells
            continue
        bb = inst.bbox()
        if CELL_PREFIX is None:
            short = cname.split('__', 1)[-1]
        else:
            short = cname[len(CELL_PREFIX):] if cname.startswith(CELL_PREFIX) else cname
        kind = 'logic'
        for prefix, k in KINDS:
            if short.startswith(prefix):
                kind = k
                break
        name = inst.property('inst')
        if kind == 'logic' and name is not None:
            for prefix, k in INST_KINDS:
                if str(name).startswith(prefix):
                    kind = k
                    break
        instances.append({'name': str(name) if name is not None else '', 'cell': cname, 'kind': kind,
                          'bbox': [bb.left, bb.bottom, bb.right, bb.top]})

    labels = []
    for li in ly.layer_indexes():
        info = ly.get_info(li)
        for sh in top.shapes(li).each(pya.Shapes.STexts):
            t = sh.text
            labels.append({'text': t.string, 'x': t.x, 'y': t.y, 'layer': '%d/%d' % (info.layer, info.datatype)})

    bb = top.bbox()
    header = {
        'format': 'hdlphy-layout-1', 'top': top.name, 'dbu': ly.dbu, 'source': os.path.abspath(def_file),
        'gds': os.path.abspath(gds_out) if gds_out else None,
        'bbox': [bb.left, bb.bottom, bb.right, bb.top], 'polygons': total,
        'layers': layers, 'instances': instances, 'labels': labels,
        'bin': os.path.basename(view_prefix) + '.bin',
    }
    with open(view_prefix + '.bin', 'wb') as fh:
        fh.write(data)
    with open(view_prefix + '.json', 'w') as fh:
        json.dump(header, fh)
    print('def2gds: view %s.json — %d layers, %d polygons, %d instances' % (view_prefix, len(layers), total, len(instances)))
