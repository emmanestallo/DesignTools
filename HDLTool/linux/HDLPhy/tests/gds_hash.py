# HDLPhy regression: content hash of a GDS file (KLayout batch script).
#   klayout -b -r gds_hash.py -rd gds=FILE.gds
# Hashes every cell's shapes (per layer) and instances, sorted, so two files with the same geometry give the same
# hash whatever their record order or header dates. Prints 'GDSHASH <sha256> cells=N items=M'.
import hashlib

import pya

ly = pya.Layout()
ly.read(gds)  # noqa: F821
h = hashlib.sha256()
n_items = 0
for c in sorted(ly.each_cell(), key=lambda c: c.name):
    items = []
    for li in ly.layer_indexes():
        info = ly.get_info(li)
        for sh in c.shapes(li).each():
            items.append('%d/%d %s' % (info.layer, info.datatype, sh.to_s()))
    for inst in c.each_inst():
        items.append('I %s %s' % (inst.cell.name, inst.to_s()))
    items.sort()
    n_items += len(items)
    h.update(('C ' + c.name + '\n' + '\n'.join(items) + '\n').encode())
print('GDSHASH %s cells=%d items=%d' % (h.hexdigest(), ly.cells(), n_items))
