# KLayout batch script (ICDesigner): LVS database -> JSON summary.
#   klayout -b -r lvsdb2json.py -rd lvsdb=<file.lvsdb> -rd out=<summary.json> [-rd top=<top cell>] [-rd ports=<ports.json>]
# Match = every circuit pair matches and no top-level pin is unmatched. With top: every pin pair of the top cell
# also has the same name on both sides (the pairs are found by topology, so a layout label on the wrong net, or
# two schematic pins named the other way round, still pair up: only the names tell). The layout side of the name
# check holds the top cell's own labels only: the LVS run (icd_lvs_hooks.lvs) names the top-level nets by them.
# ports.json: the schematic's top-level ports (the .subckt line), for the pin warnings: a schematic port that no
# layout pin pairs with, and a layout pin without a schematic port, are listed in 'warnings' (the comparison does not
# fail on them: KLayout drops a schematic pin whose net has no device, and pairs the rest by topology).
# A device that pairs by topology but differs in a parameter (KLayout: MatchWithWarning) is listed under 'params'
# with each differing parameter and both values.
import json
import re

import pya

db = pya.LayoutVsSchematic()
db.read(lvsdb)  # noqa: F821
xref = db.xref()
top = globals().get('top')
ports_file = globals().get('ports')
sch_ports = json.load(open(ports_file)) if ports_file else None


def nm(o):
    return o.expanded_name() if o is not None else None


def pin_names(name):
    """Names of a layout pin, upper case: the labels of one net are joined with ',' in the database ('a,b'; '|' in
    the SPICE netlist) and a repeated name is made unique with '$<n>'. The SPICE reader turns the schematic's names to
    upper case."""
    m = re.match(r'^(.*?)(\$\d+)?$', name or '')
    return {p.upper() for p in re.split(r'[,|]', m.group(1)) if p}


# parameters in µm (lengths) and µm² (areas) as the deck stores them
LEN_PARAMS = {'w', 'l', 'ps', 'pd', 's', 'd', 'wfeed', 'p', 'perim'}
AREA_PARAMS = {'as', 'ad', 'a'}


def fmt_param(name, v):
    k = name.lower()
    if k in LEN_PARAMS:
        return '%gu' % round(v, 6)
    if k in AREA_PARAMS:
        return '%gp' % round(v, 6)
    return '%g' % v


def param_diffs(a, b):
    """[{name, layout, schematic}] for the parameters in which two paired devices differ (relative 1e-6), in the
    order of the device class."""
    out = []
    dc = a.device_class()
    for pd in dc.parameter_definitions():
        va, vb = a.parameter(pd.id()), b.parameter(pd.id())
        if abs(va - vb) > 1e-6 * max(abs(va), abs(vb), 1e-12):
            out.append({'name': pd.name, 'layout': fmt_param(pd.name, va), 'schematic': fmt_param(pd.name, vb)})
    return out


SUB_TERMS = re.compile(r'(^|_)sub$', re.I)
# the SPICE reader keeps an element's name without its letter (RF -> F): the letter back by the device class
ELEM_LETTER = ((pya.DeviceClassMOS3Transistor, 'M'), (pya.DeviceClassBJT3Transistor, 'Q'), (pya.DeviceClassResistor, 'R'),
               (pya.DeviceClassCapacitor, 'C'), (pya.DeviceClassInductor, 'L'), (pya.DeviceClassDiode, 'D'))


def sch_name(d):
    """Name of a schematic device as written in the netlist (RF, MN1)."""
    letter = next((c for t, c in ELEM_LETTER if isinstance(d.device_class(), t)), '')
    return letter + d.expanded_name()


def port_kind(circuit, name):
    """'substrate' or 'bulk' when the schematic net of a port reaches only substrate terminals (inductor, varactor,
    resistor, HBT substrate) or only bulk and substrate terminals (MOSFET B); 'unconnected' when the net has no device
    terminal (KLayout drops such a pin); None otherwise."""
    net = circuit.net_by_name(name.upper()) if circuit else None
    if net is None:
        return 'unconnected'
    kinds = set()
    for tr in net.each_terminal():
        t = tr.terminal_def().name
        cls = tr.device().device_class()
        if SUB_TERMS.search(t) or (t.upper() == 'S' and isinstance(cls, pya.DeviceClassBJT4Transistor)):
            kinds.add('substrate')
        elif t.upper() == 'B' and isinstance(cls, pya.DeviceClassMOS4Transistor):
            kinds.add('bulk')
        else:
            kinds.add('other')
    if not kinds:
        return 'unconnected'
    if kinds == {'substrate'}:
        return 'substrate'
    if kinds <= {'substrate', 'bulk'}:
        return 'bulk'
    return None


circuits = []
warnings = []
match = True
for cp in xref.each_circuit_pair():
    a, b = cp.first(), cp.second()
    rec = {'layout': a.name if a else None, 'schematic': b.name if b else None, 'status': str(cp.status()),
           'nets': [], 'devices': [], 'params': [], 'pins': [], 'subcircuits': []}
    ok = str(cp.status()) in ('Match', 'MatchWithWarning', 'NoComparison', 'Skipped')
    if a is None or b is None:
        ok = False
    for np in xref.each_net_pair(cp):
        st = str(np.status())
        if st not in ('Match', 'MatchWithWarning'):
            rec['nets'].append({'layout': nm(np.first()), 'schematic': nm(np.second()), 'status': st})
    lonly, sonly = [], []    # devices left unpaired on one side
    for dp in xref.each_device_pair(cp):
        st = str(dp.status())
        da, ds = dp.first(), dp.second()
        if st == 'MatchWithWarning' and da is not None and ds is not None:
            # paired by topology, rejected for a parameter
            rec['params'].append({'layout': nm(da), 'schematic': sch_name(ds), 'class': da.device_class().name, 'params': param_diffs(da, ds)})
        elif st not in ('Match', 'MatchWithWarning'):
            rec['devices'].append({'layout': nm(da), 'schematic': nm(ds), 'status': st, 'class': (da or ds).device_class().name})
            if da is not None and ds is None:
                lonly.append(da)
            elif ds is not None and da is None:
                sonly.append(ds)
    # KLayout leaves a device that differs only in a parameter unpaired when the topology does not force the pairing
    # (a cell of one device): a class with one unpaired device on each side is taken as that device, with its parameters
    for cls in sorted({d.device_class().name.upper() for d in lonly}):
        la = [d for d in lonly if d.device_class().name.upper() == cls]
        sa = [d for d in sonly if d.device_class().name.upper() == cls]
        if len(la) == 1 and len(sa) == 1:
            diffs = param_diffs(la[0], sa[0])
            if diffs:
                rec['params'].append({'layout': nm(la[0]), 'schematic': sch_name(sa[0]), 'class': la[0].device_class().name, 'params': diffs,
                                      'paired': 'the only unpaired %s on each side' % la[0].device_class().name})
    is_top = top is not None and a is not None and a.name.upper() == str(top).upper()
    paired = set()      # schematic pin names (upper case) that a layout pin pairs with
    lpins = []          # layout pins without a schematic partner
    lnames = set()      # names of all layout pins (upper case)
    for pp in xref.each_pin_pair(cp):
        st = str(pp.status())
        lp, sp = nm(pp.first()), nm(pp.second())
        if lp is not None:
            lnames |= pin_names(lp)
        if lp is not None and sp is not None:
            paired.add(sp.upper())
        if st not in ('Match', 'MatchWithWarning'):
            rec['pins'].append({'layout': lp, 'schematic': sp, 'status': st})
            ok = False
        elif is_top and lp is not None and sp is not None and sp.upper() not in pin_names(lp):
            rec['pins'].append({'layout': lp, 'schematic': sp, 'status': 'NameMismatch'})
            ok = False
        elif is_top and lp is not None and sp is None:
            lpins.append(lp)
    if is_top and sch_ports is not None:
        # a pin is missing on the other side when no pin there pairs with it and none has its name (a failed comparison
        # leaves pins of the same name unpaired: that is not a missing pin)
        ports = {p.upper() for p in sch_ports}
        for lp in lpins:
            if not (pin_names(lp) & ports):
                warnings.append('layout pin %s: no schematic pin' % lp)
        for p in sch_ports:
            if p.upper() in paired or p.upper() in lnames:
                continue
            kind = port_kind(b, p)
            note = {'substrate': ' (substrate)', 'bulk': ' (bulk)', 'unconnected': ' (connected to no device in the schematic)'}.get(kind, '')
            warnings.append('schematic pin %s: no layout pin%s' % (p, note))
    for sp in xref.each_subcircuit_pair(cp):
        st = str(sp.status())
        if st not in ('Match', 'MatchWithWarning'):
            rec['subcircuits'].append({'layout': nm(sp.first()), 'schematic': nm(sp.second()), 'status': st})
    if rec['nets'] or rec['devices'] or rec['params'] or rec['subcircuits']:
        ok = False
    rec['ok'] = ok
    match = match and ok
    circuits.append(rec)

lay = db.netlist()
sch = db.reference
count = lambda nl: sum(1 for c in nl.each_circuit() for _ in c.each_device()) if nl else 0  # noqa: E731
summary = {'match': match and bool(circuits), 'circuits': circuits, 'layout_devices': count(lay), 'schematic_devices': count(sch),
           'warnings': warnings}
json.dump(summary, open(out, 'w'), indent=1)  # noqa: F821
print('##ICDOK %s' % ('match' if summary['match'] else 'mismatch'))
