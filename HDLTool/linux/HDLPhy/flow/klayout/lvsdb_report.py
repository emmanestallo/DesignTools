# HDLPhy: KLayout LVS database -> JSON summary and a text report a designer can read.
# Run with:  klayout -b -r lvsdb_report.py -rd lvsdb=FILE.lvsdb -rd top=TOP -rd json_out=OUT.json -rd report=OUT.rpt
#
# The verdict is computed here rather than taken from the deck's compare result:
#  - every circuit pair (top cell and standard cells) must match, with every net, device, pin and subcircuit
#    (cell instance) pair matched;
#  - every top-level pin of the schematic must have a layout pin of the same name, and no layout pin name may
#    occur on more than one net (a label on a piece of metal cut off from the rest of its net, e.g. a power
#    stripe whose vias are gone: KLayout keeps both pieces as separate nets of the same name). The deck runs
#    with ignore_top_ports_mismatch because flag_missing_ports needs a newer KLayout than 0.30.0.
import json

import pya

g = globals()
db = pya.LayoutVsSchematic()
db.read(g['lvsdb'])
top = g['top']
xref = db.xref()
lay, sch = db.netlist(), db.reference

GOOD = ('Match', 'MatchWithWarning')


def nm(o):
    return o.expanded_name() if o is not None else '-'


def status(s):
    s = str(s)
    return s.split('.')[-1]


def flat_devices(circuit, memo):
    """Devices of a circuit with everything below it flattened; {class name: count}."""
    if circuit is None:
        return {}
    key = circuit.name
    if key in memo:
        return memo[key]
    out = {}
    for d in circuit.each_device():
        k = d.device_class().name
        out[k] = out.get(k, 0) + 1
    for sc in circuit.each_subcircuit():
        for k, v in flat_devices(sc.circuit_ref(), memo).items():
            out[k] = out.get(k, 0) + v
    memo[key] = out
    return out


def top_circuit(nl):
    if nl is None:
        return None
    c = nl.circuit_by_name(top)
    if c is None:
        tops = [x for x in nl.each_circuit_top_down()]
        c = tops[0] if tops else None
    return c


lt, st = top_circuit(lay), top_circuit(sch)
summary = {'top': top, 'circuits': [], 'match': True}
problems = []
for cp in xref.each_circuit_pair():
    a, b = cp.first(), cp.second()
    rec = {'layout': a.name if a else None, 'schematic': b.name if b else None, 'status': status(cp.status()),
           'nets': [], 'devices': [], 'pins': [], 'subcircuits': []}
    ok = a is not None and b is not None and rec['status'] in GOOD + ('NoComparison', 'Skipped')
    for np in xref.each_net_pair(cp):
        if status(np.status()) not in GOOD:
            rec['nets'].append([nm(np.first()), nm(np.second()), status(np.status())])
    for dp in xref.each_device_pair(cp):
        if status(dp.status()) not in GOOD:
            d = dp.first() or dp.second()
            rec['devices'].append([nm(dp.first()), nm(dp.second()), status(dp.status()), d.device_class().name])
    for pp in xref.each_pin_pair(cp):
        if status(pp.status()) not in GOOD:
            rec['pins'].append([nm(pp.first()), nm(pp.second()), status(pp.status())])
    for sp in xref.each_subcircuit_pair(cp):
        if status(sp.status()) not in GOOD:
            s = sp.first() or sp.second()
            ref = s.circuit_ref()
            rec['subcircuits'].append([nm(sp.first()), nm(sp.second()), status(sp.status()), ref.name if ref else '?'])
    if rec['nets'] or rec['devices'] or rec['pins'] or rec['subcircuits']:
        ok = False
    rec['ok'] = ok
    summary['match'] = summary['match'] and ok
    summary['circuits'].append(rec)
if not summary['circuits']:
    summary['match'] = False
    problems.append('no circuits were compared')
if lt is None or st is None:
    summary['match'] = False
    problems.append('top cell %s missing in the %s netlist' % (top, 'layout' if lt is None else 'schematic'))

# top-level pins, by name. The SPICE reader turns the source's names to upper case, so names are compared
# without case (the netlist writer refuses ports that differ only in case).
lay_pins, sch_pins = {}, []
if lt is not None:
    for p in lt.each_pin():
        n = p.expanded_name()
        lay_pins[n] = lay_pins.get(n, 0) + 1
    # nets with the same name (pins or not): one label on unconnected pieces of metal
    seen = {}
    for net in lt.each_net():
        if net.name:
            seen[net.name] = seen.get(net.name, 0) + 1
    split = sorted(n for n, k in seen.items() if k > 1)
else:
    split = []
if st is not None:
    sch_pins = [p.expanded_name() for p in st.each_pin()]
lay_upper = {n.upper(): n for n in lay_pins}
sch_upper = {n.upper() for n in sch_pins}
missing = [n for n in sch_pins if n.upper() not in lay_upper]
extra = sorted(n for n in lay_pins if n.upper() not in sch_upper)
pin_mm = len(missing) + len(extra)
summary.update({'pins_missing_in_layout': missing, 'pins_extra_in_layout': extra, 'split_pins': split})
if pin_mm or split:
    summary['match'] = False

# counts: the top cell's cell instances (subcircuits) and nets, and the transistors below it
memo_l, memo_s = {}, {}
def count(c, what):
    if c is None:
        return 0
    return sum(1 for _ in getattr(c, what)())
summary['layout_instances'] = count(lt, 'each_subcircuit')
summary['source_instances'] = count(st, 'each_subcircuit')
summary['layout_nets'] = count(lt, 'each_net')
summary['source_nets'] = count(st, 'each_net')
summary['layout_devices_by_class'] = flat_devices(lt, memo_l)
summary['source_devices_by_class'] = flat_devices(st, memo_s)
summary['layout_transistors'] = sum(summary['layout_devices_by_class'].values())
summary['source_transistors'] = sum(summary['source_devices_by_class'].values())
topc = [c for c in summary['circuits'] if c['layout'] == top or c['schematic'] == top]
tc = topc[0] if topc else {'nets': [], 'devices': [], 'subcircuits': []}
summary['bad_nets'] = sum(len(c['nets']) for c in summary['circuits'])
summary['bad_devices'] = sum(len(c['devices']) + len(c['subcircuits']) for c in summary['circuits'])
summary['pin_mismatches'] = pin_mm + sum(len(c['pins']) for c in summary['circuits'] if c is not tc)
summary['problems'] = problems

# ---------------------------------------------------------------- text report
L = ['LVS of %s: layout (final.gds, extracted by KLayout with the PDK deck) vs. source (final_pg.v)' % top, '']
L.append('Result: %s' % ('MATCH' if summary['match'] else 'MISMATCH'))
L.append('')
L.append('%-34s %12s %12s' % ('', 'layout', 'source'))
L.append('%-34s %12d %12d' % ('top cell: cell instances', summary['layout_instances'], summary['source_instances']))
L.append('%-34s %12d %12d' % ('top cell: nets', summary['layout_nets'], summary['source_nets']))
L.append('%-34s %12d %12d' % ('transistors (flattened)', summary['layout_transistors'], summary['source_transistors']))
for k in sorted(set(summary['layout_devices_by_class']) | set(summary['source_devices_by_class'])):
    L.append('  %-32s %12d %12d' % (k, summary['layout_devices_by_class'].get(k, 0), summary['source_devices_by_class'].get(k, 0)))
L.append('')
L.append('Top-level pins: %d in the source; %s' % (len(sch_pins), 'all found in the layout' if not missing and not extra else
         'missing in the layout: %s; only in the layout: %s' % (', '.join(missing) or 'none', ', '.join(extra) or 'none')))
if split:
    L.append('Labels on unconnected pieces of metal (one name, several nets): %s' % ', '.join(split))
for p in problems:
    L.append('Problem: ' + p)
L.append('')
bad = [c for c in summary['circuits'] if not c['ok']]
good = [c for c in summary['circuits'] if c['ok']]
L.append('Circuits compared: %d, matching: %d%s' % (len(summary['circuits']), len(good),
         '' if not good else ' (%s)' % ', '.join(sorted(c['layout'] or c['schematic'] for c in good))))
for c in bad:
    L.append('')
    L.append('Circuit %s (layout) / %s (source): %s' % (c['layout'], c['schematic'], c['status']))
    for what, rows, head in (('nets', c['nets'], 'net'), ('devices', c['devices'], 'device'),
                             ('pins', c['pins'], 'pin'), ('subcircuits', c['subcircuits'], 'cell instance')):
        if not rows:
            continue
        L.append('  %d unmatched %s(s):' % (len(rows), head))
        for r in rows[:60]:
            extra_txt = (' [%s]' % r[3]) if len(r) > 3 else ''
            L.append('    layout %-28s source %-28s %s%s' % (r[0], r[1], r[2], extra_txt))
        if len(rows) > 60:
            L.append('    ... %d more' % (len(rows) - 60))
L.append('')
L.append('Cross-reference: lvs.lvsdb (open it in KLayout with final.gds: Tools > Netlist Browser).')
with open(g['report'], 'w') as fh:
    fh.write('\n'.join(L) + '\n')
with open(g['json_out'], 'w') as fh:
    json.dump(summary, fh, indent=1, sort_keys=True)
print('##HDLPHY-LVS %s' % ('match' if summary['match'] else 'mismatch'))
