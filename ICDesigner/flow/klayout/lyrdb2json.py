# KLayout batch script (ICDesigner): DRC report database -> JSON markers in top-cell coordinates (µm).
#   klayout -b -r lyrdb2json.py -rd rdb=<report.lyrdb> -rd out=<markers.json> -rd engine=<name> [-rd limit=500]
# Items reported in subcells (deep mode) are placed at every instance of the subcell in the top cell.
import json

import pya

LIMIT = int(globals().get('limit', '500'))
db = pya.ReportDatabase('')
db.load(rdb)  # noqa: F821

cells = {c.rdb_id(): c for c in db.each_cell()}
parents = {}
for c in db.each_cell():
    for r in c.each_reference():
        parents.setdefault(c.rdb_id(), []).append((r.parent_cell_id, r.trans))
top_ids = [cid for cid in cells if cid not in parents]


def placements(cid, depth=0):
    """DCplxTrans from cell cid to the top cell, one per instance path."""
    if cid not in parents or depth > 20:
        return [pya.DCplxTrans()]
    out = []
    for pid, t in parents[cid]:
        for up in placements(pid, depth + 1):
            out.append(up * t)
            if len(out) > 64:
                return out
    return out


def shapes(item):
    out = []
    for v in item.each_value():
        try:
            if v.is_polygon():
                out.append(('poly', v.polygon()))
            elif v.is_box():
                out.append(('box', v.box()))
            elif v.is_edge_pair():
                out.append(('epair', v.edge_pair()))
            elif v.is_edge():
                out.append(('edge', v.edge()))
            elif v.is_path():
                out.append(('poly', v.path().polygon()))
        except Exception:  # noqa: BLE001
            pass
    return out


def coords(kind, s, t):
    if kind == 'poly':
        p = s.transformed(t)
        return [[round(q.x, 4), round(q.y, 4)] for q in p.each_point_hull()]
    if kind == 'box':
        b = s.transformed(t)
        return [[round(b.left, 4), round(b.bottom, 4)], [round(b.right, 4), round(b.top, 4)]]
    if kind == 'epair':
        e = s.transformed(t)
        return [[round(e.first.p1.x, 4), round(e.first.p1.y, 4)], [round(e.first.p2.x, 4), round(e.first.p2.y, 4)],
                [round(e.second.p1.x, 4), round(e.second.p1.y, 4)], [round(e.second.p2.x, 4), round(e.second.p2.y, 4)]]
    e = s.transformed(t)
    return [[round(e.p1.x, 4), round(e.p1.y, 4)], [round(e.p2.x, 4), round(e.p2.y, 4)]]


rules = {}
for cat in db.each_category():
    def walk(c):
        rules[c.rdb_id()] = {'name': c.path().strip("'"), 'desc': c.description or '', 'count': 0, 'items': []}
        for sub in c.each_sub_category():
            walk(sub)
    walk(cat)
for item in db.each_item():
    r = rules.get(item.category_id())
    if r is None:
        continue
    r['count'] += 1
    if len(r['items']) >= LIMIT:
        continue
    for t in placements(item.cell_id()):
        for kind, s in shapes(item):
            r['items'].append({'t': kind, 'c': coords(kind, s, t)})
            if len(r['items']) >= LIMIT:
                break
out_rules = [r for r in rules.values() if r['count']]
out_rules.sort(key=lambda r: -r['count'])
json.dump({'engine': globals().get('engine', 'klayout'), 'total': sum(r['count'] for r in out_rules), 'rules': out_rules},
          open(out, 'w'))  # noqa: F821
print('##ICDOK %d' % sum(r['count'] for r in out_rules))
