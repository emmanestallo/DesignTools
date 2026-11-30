# HDLPhy: top-level labels found on more than one piece of metal (KLayout batch script).
#   klayout -b -r label_nets.py -rd gds=FILE.gds -rd top=TOP -rd stack=L/D,L/D,... -rd texts=L/D,L/D,...
#           -rd json_out=OUT.json
# stack: the conducting layers from the bottom up, each one connected to the next (contact, poly, metal1, via1,
# metal2, ...); texts: the label layer of each metal, as METAL_L/D:TEXT_L/D pairs.
# KLayout's LVS deck simplifies the extracted netlist before comparing, which drops a net that connects to no
# device: a power stripe cut off from the grid, with its own label, would then vanish and LVS would still match.
# This check extracts the metal connectivity alone and lists every label name that sits on several nets.
import json

import pya

g = globals()
ly = pya.Layout()
ly.read(g['gds'])
top = ly.cell(g['top']) or ly.top_cell()


def ld(s):
    a, b = s.split('/')
    return ly.layer(int(a), int(b))


l2n = pya.LayoutToNetlist(pya.RecursiveShapeIterator(ly, top, []))
stack = [x for x in g['stack'].split(',') if x]
regs = {}
for s in stack:
    regs[s] = l2n.make_layer(ld(s), 'L' + s.replace('/', '_'))
    l2n.connect(regs[s])
for a, b in zip(stack, stack[1:]):
    l2n.connect(regs[a], regs[b])
for pair in [x for x in g['texts'].split(',') if x]:
    metal, text = pair.split(':')
    t = l2n.make_text_layer(ld(text), 'T' + text.replace('/', '_'))
    l2n.connect(regs[metal], t)
l2n.extract_netlist()
c = l2n.netlist().circuit_by_name(top.name)
count = {}
if c is not None:
    for net in c.each_net():
        if net.name:
            count[net.name] = count.get(net.name, 0) + 1
split = sorted(n for n, k in count.items() if k > 1)
with open(g['json_out'], 'w') as fh:
    json.dump({'top': top.name, 'labelled_nets': len(count), 'split': split,
               'pieces': {n: count[n] for n in split}}, fh, indent=1, sort_keys=True)
print('##HDLPHY-LABELS %d labelled nets, %d split: %s' % (len(count), len(split), ' '.join(split)))
