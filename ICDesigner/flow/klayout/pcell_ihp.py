# KLayout batch script (ICDesigner): IHP SG13G2 devices from the PDK's SG13_dev PCell library.
#   klayout -b -r pcell_ihp.py -rd jobs=<jobs.json> -rd pdk=<PDK_ROOT>/ihp-sg13g2
# jobs.json: [{ "pcell": "nmos", "params": {"w": "1u", ...}, "cell": "<name>", "gds": "<out.gds>" }]
# Each job gives a GDS with one flat cell <name>. Prints "##ICDOK <cell> x1 y1 x2 y2" (µm) or "##ICDERR <cell> <msg>".
# Drawn against requested: the PDK PCells run a parameter callback (Tcl, callbacks.json) before they draw, which can
# recompute a requested dimension (cmim and the poly resistors from the default C or R unless Calculate says
# otherwise, the varactor's l from w, the inductor's minimum d). Every job is checked twice before its GDS is written:
# the parameters after the callback must equal the requested ones, and the drawn geometry of MOSFETs (gate width per
# finger on the 5 nm grid, l, ng), MIM capacitors (w, l) and poly resistors (w, l as LVS measures it) must equal them.
# A difference is an error that names the device and the parameter; no GDS is written then.
import json
import math
import os
import re
import sys

import pya

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from icd_flow import IHP_RES_PS, ihp_res_lvs_l  # noqa: E402  (flow/icd_flow.py: the deck's resistor length rule)

# KLayout before 0.30.1 has no Shape.set_properties, which the PDK's pycell API calls for pins
if not hasattr(pya.Shape, 'set_properties'):
    def _set_properties(self, props):
        for k, v in props.items():
            self.set_property(k, v)
    pya.Shape.set_properties = _set_properties

base = os.path.join(pdk, 'libs.tech', 'klayout', 'python')  # noqa: F821 (pdk is set by -rd)
for p in (base, os.path.join(base, 'pycell4klayout-api', 'source', 'python')):
    if p not in sys.path:
        sys.path.append(p)
import sg13g2_pycell_lib  # noqa: E402,F401  (registers SG13_dev)

lib = None
for i in pya.Library.library_ids():
    if pya.Library.library_by_id(i).name() == 'SG13_dev':
        lib = pya.Library.library_by_id(i)
if lib is None:
    print('##ICDERR * SG13_dev PCell library not found')
    sys.exit(1)


def coerce(name, v, typ):
    """A job value as the PCell parameter's declared type: the PDK code does arithmetic on integer parameters
    (inductor nr_r, SVaricap Nx), so '2' must arrive as 2; booleans (blockqrc, subE) from text or numbers."""
    if typ == pya.PCellParameterDeclaration.TypeInt and not isinstance(v, bool):
        try:
            f = float(v)
        except (TypeError, ValueError):
            raise RuntimeError('%s=%s is not an integer' % (name, v))
        if f != int(f):
            raise RuntimeError('%s=%s is not an integer' % (name, v))
        return int(f)
    if typ == pya.PCellParameterDeclaration.TypeBoolean and not isinstance(v, bool):
        return str(v).strip().lower() not in ('0', 'false', 'no', 'off', '')
    return v


# Calculate: which quantity the PCell callback derives. The PDK defaults derive w and l of a MIM capacitor from C and
# the length of a poly resistor from R (both at their default values), so a requested w or l would be replaced.
CALCULATE = {'cmim': 'C', 'rfcmim': 'C', 'rsil': 'R', 'rppd': 'R', 'rhigh': 'R'}
MOS = {'nmos', 'pmos', 'nmosHV', 'pmosHV'}
RES = {'rsil', 'rppd', 'rhigh'}
SI = {'t': 1e12, 'g': 1e9, 'meg': 1e6, 'k': 1e3, 'm': 1e-3, 'u': 1e-6, 'n': 1e-9, 'p': 1e-12, 'f': 1e-15, 'a': 1e-18}


def num(v):
    """A parameter value as a number ('0.3u', '1e-6', 2, True -> 1.0); None if it is not one."""
    if isinstance(v, bool):
        return float(v)
    if isinstance(v, (int, float)):
        return float(v)
    m = re.match(r'^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(meg|[tgkmunpfa])?[a-z]*\s*$', str(v), re.I)
    return float(m.group(1)) * SI.get((m.group(2) or '').lower(), 1.0) if m else None


def um(v):
    return '%gu' % round(v, 6)


def same(a, b):
    x, y = num(a), num(b)
    if x is None or y is None:
        return str(a).strip() == str(b).strip()
    return abs(x - y) <= 1e-9 * max(abs(x), abs(y), 1e-30)


def callback_changes(decl, layout, values, requested):
    """[(param, requested, value after the PCell callback)] for the requested parameters the callback changes."""
    names = [p.name for p in decl.get_parameters()]
    after = dict(zip(names, decl.coerce_parameters(layout, [values[n] for n in names])))
    return [(k, v, after[k]) for k, v in requested.items() if k in after and not same(values[k], after[k])]


def drawn_problems(pcell, req, top, ly):
    """Messages for drawn dimensions that differ from the requested ones (lengths in µm, compared to 0.5 nm)."""
    reg = lambda l, d: pya.Region(top.shapes(ly.layer(l, d)))  # noqa: E731
    out = []
    tol = 0.0005
    if pcell in MOS:
        w, l, ng = num(req.get('w')), num(req.get('l')), num(req.get('ng', 1)) or 1
        gates = [g.bbox() for g in (reg(1, 0) & reg(5, 0)).each()]      # Activ & GatPoly; the PCell draws vertical gates
        if w is None or l is None:
            return out
        w, l, ng = w * 1e6, l * 1e6, int(ng)
        fw = [g.height() * ly.dbu for g in gates]
        gl = sorted({round(g.width() * ly.dbu, 4) for g in gates})
        if len(gates) != ng:
            out.append('ng=%d: the PCell draws %d gates' % (ng, len(gates)))
        elif abs(sum(fw) - w) > tol:
            f = w / ng
            lo, hi = math.floor(f * 200 + 1e-6) / 200.0, math.ceil(f * 200 - 1e-6) / 200.0
            out.append('w=%s with ng=%d needs fingers of %s, off the 5 nm grid: the PCell draws %d fingers of %s (w=%s). '
                       'Drawable: w=%s or w=%s, or an ng that divides w into 5 nm steps'
                       % (um(w), ng, '%.5gu' % f, ng, um(fw[0]), um(sum(fw)), um(lo * ng), um(hi * ng)))
        if gl and any(abs(x - l) > tol for x in gl):
            out.append('l=%s: the PCell draws gates %s long (l is drawn on the 5 nm grid)' % (um(l), ', '.join(um(x) for x in gl)))
    elif pcell == 'cmim':
        w, l = num(req.get('w')), num(req.get('l'))
        b = reg(36, 0).bbox()                                              # MIM
        if w is not None and l is not None and not b.empty():
            dw, dl = b.width() * ly.dbu, b.height() * ly.dbu
            if abs(dw - w * 1e6) > tol or abs(dl - l * 1e6) > tol:
                out.append('w=%s l=%s: the PCell draws the MIM plate %s x %s' % (um(w * 1e6), um(l * 1e6), um(dw), um(dl)))
    elif pcell in RES:
        w, l, b = num(req.get('w')), num(req.get('l')), int(num(req.get('b', 0)) or 0)
        ps = num(req.get('ps', '%gu' % IHP_RES_PS))
        body = reg(128, 0).merged()                                        # PolyRes: the resistor body
        if w is None or l is None or body.is_empty():
            return out
        w, l, ps = w * 1e6, l * 1e6, ps * 1e6
        # as sg13g2.lvs measures it: the body edges shared with the contact heads (GatPoly) give w; the shortest body
        # edge that touches them gives l, plus w when the resistor is bent
        wedges = body.edges() & reg(5, 0).edges()
        ledges = body.edges().interacting(wedges) - wedges
        dw = min((e.length() for e in wedges), default=0) * ly.dbu
        dl = min((e.length() for e in ledges), default=0) * ly.dbu + (w if b > 0 else 0)
        want = ihp_res_lvs_l(w, l, b, ps)
        if abs(dw - w) > tol:
            out.append('w=%s: the PCell draws the body %s wide' % (um(w), um(dw)))
        if abs(dl - want) > tol:
            out.append('l=%s (b=%d): the PCell draws a body that LVS measures as l=%s, not l=%s' % (um(l), b, um(dl), um(want)))
    return out


for job in json.load(open(jobs)):  # noqa: F821
    name = job['cell']
    try:
        decl = lib.layout().pcell_declaration(job['pcell'])
        if decl is None:
            raise RuntimeError('no PCell ' + job['pcell'])
        pid = lib.layout().pcell_id(job['pcell'])
        values = {p.name: p.default for p in decl.get_parameters()}
        types = {p.name: p.type for p in decl.get_parameters()}
        requested = dict(job.get('params', {}))
        if job['pcell'] in CALCULATE and 'Calculate' in values and 'Calculate' not in requested:
            requested['Calculate'] = CALCULATE[job['pcell']]
        for k, v in requested.items():
            if k in values:
                values[k] = coerce(k, v, types[k])
        what = '%s %s' % (job['pcell'], ' '.join('%s=%s' % (k, v) for k, v in job.get('params', {}).items()))
        ly = pya.Layout()
        ly.dbu = 0.001
        changed = callback_changes(decl, ly, values, {k: v for k, v in requested.items() if k in values})
        if changed:
            raise RuntimeError('%s: the PDK PCell would draw %s (its parameter callback changes %s)'
                               % (what, ', '.join('%s=%s instead of %s' % (k, a, v) for k, v, a in changed), ', '.join(k for k, _, _ in changed)))
        top = ly.create_cell(name)
        ci = ly.add_pcell_variant(lib, pid, [values[p.name] for p in decl.get_parameters()])
        top.insert(pya.CellInstArray(ci, pya.Trans()))
        top.flatten(True)
        if top.bbox().empty():
            # the PCell code failed (KLayout prints its traceback and leaves the variant empty)
            raise RuntimeError('the PCell %s produced no shapes for %s' % (job['pcell'], json.dumps(job.get('params', {}))))
        bad = drawn_problems(job['pcell'], requested, top, ly)
        if bad:
            raise RuntimeError('%s: drawn differently from the request: %s' % (what, '; '.join(bad)))
        opt = pya.SaveLayoutOptions()
        opt.write_context_info = False
        opt.select_cell(top.cell_index())
        ly.write(job['gds'], opt)
        b = top.dbbox()
        print('##ICDOK %s %.4f %.4f %.4f %.4f' % (name, b.left, b.bottom, b.right, b.top))
    except Exception as e:  # noqa: BLE001
        print('##ICDERR %s %s' % (name, str(e).replace('\n', ' ')))
