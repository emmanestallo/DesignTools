# klayout -b -r tests/gds_xor.py -rd a=<file1> -rd b=<file2>  — prints differing layers (flat XOR of the top cells)
import pya
la, lb = pya.Layout(), pya.Layout()
la.read(a)
lb.read(b)
ta, tb = la.top_cell(), lb.top_cell()
diffs = 0
infos = {(i.layer, i.datatype) for i in (la.get_info(x) for x in la.layer_indexes())} | {(i.layer, i.datatype) for i in (lb.get_info(x) for x in lb.layer_indexes())}
for (l, d) in sorted(infos):
    ra = pya.Region(ta.begin_shapes_rec(la.layer(l, d))) if la.find_layer(l, d) is not None else pya.Region()
    rb = pya.Region(tb.begin_shapes_rec(lb.layer(l, d))) if lb.find_layer(l, d) is not None else pya.Region()
    x = ra ^ rb
    if not x.is_empty():
        diffs += 1
        print('layer %d/%d differs: %d polygons, area %.6f um2' % (l, d, x.count(), x.area() * la.dbu * la.dbu))
print('XOR: %d differing layers of %d' % (diffs, len(infos)))
