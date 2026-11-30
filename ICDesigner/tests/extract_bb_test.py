#!/usr/bin/env python3
"""python3 tests/extract_bb_test.py: unit test of the IHP extraction helpers in flow/icd_flow.py that need no tools:
MOS finger merging of Magic's netlist, the S/D order of KLayout's MOS lines, Magic's label nodes and warning
texts, the black-box calls of inductors and black-box cells, moving KLayout's varactor lines onto Magic's
nodes, the shorted dummy resistors, the rules for wiring on a black box's conductors.
Exit code 0 when all cases pass."""
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'flow'))
from icd_flow import (bb_calls, bb_open_pins, bb_touch_refusals, device_tally, drop_models, drop_shorted_res, ext_devices, ihp_sim_netlist,  # noqa: E402
                      ind_pin_map, insert_top, kept_device_lines, magic_label_nodes, magic_substrate, magic_warnings,
                      merge_mos_fingers, model_block, spice_num, substrate_net)

FAILS = []


def check(name, cond, detail=''):
    print('%-52s %s%s' % (name, 'ok' if cond else 'FAIL', '' if cond else '  ' + str(detail)))
    if not cond:
        FAILS.append(name)


def kv(line):
    return {k.lower(): v for k, v in (x.split('=', 1) for x in line.split() if '=' in x)}


# ---------------------------------------------------------------- merge_mos_fingers (Magic: one line per finger)
# 4 fingers of 1u, alternating S/D: outer diffusions (0.34u) on s, inner (0.38u, half per finger) on s and d
M4 = """.subckt m d g s b
X0 d g s b sg13_lv_nmos ad=0.19p pd=2.38u as=0.34p ps=2.68u w=1u l=0.13u
X1 s g d b sg13_lv_nmos ad=0.19p pd=2.38u as=0.19p ps=2.38u w=1u l=0.13u
X2 d g s b sg13_lv_nmos ad=0.19p pd=2.38u as=0.19p ps=2.38u w=1u l=0.13u
X3 s g d b sg13_lv_nmos ad=0.34p pd=2.68u as=0.19p ps=2.38u w=1u l=0.13u
C0 d s 0.1f
.ends
"""
txt, n = merge_mos_fingers(M4)
xs = [l for l in txt.splitlines() if l.startswith('X')]
p = kv(xs[0]) if xs else {}
check('fingers: 4 lines -> 1, 3 removed', n == 3 and len(xs) == 1, xs)
check('fingers: total w, ng=4', spice_num(p.get('w')) == 4e-6 and p.get('ng') == '4', p)
# net d: 4 inner halves 0.19p = 0.76p; net s: 2 outer 0.34p + 2 inner halves 0.19p = 1.06p; the first finger has S on s
check('fingers: diffusion per net (as on s, ad on d)', abs(spice_num(p['as']) - 1.06e-12) < 1e-18 and abs(spice_num(p['ad']) - 0.76e-12) < 1e-18, p)
check('fingers: perimeter per net', abs(spice_num(p['ps']) - 10.12e-6) < 1e-12 and abs(spice_num(p['pd']) - 9.52e-6) < 1e-12, p)
check('fingers: capacitor kept', 'C0 d s 0.1f' in txt)
check('fingers: single finger unchanged', merge_mos_fingers('X0 d g s b sg13_lv_nmos w=1u l=0.13u\n') == ('X0 d g s b sg13_lv_nmos w=1u l=0.13u\n', 0))
two = 'X0 d g s b sg13_lv_nmos w=1u l=0.13u\nX1 d g s b sg13_lv_nmos w=1u l=0.18u\nX2 d g2 s b sg13_lv_nmos w=1u l=0.13u\nX3 d g s b sg13_lv_nmos w=1u l=0.13u m=2\n'
check('fingers: other l, other gate, m=2 not merged', merge_mos_fingers(two)[1] == 0)
check('fingers: tally keeps total W', device_tally(txt)['sg13_lv_nmos']['w'] == device_tally(M4)['sg13_lv_nmos']['w'])

# ---------------------------------------------------------------- KLayout MOS line: S G D B order -> model d g s b
with tempfile.TemporaryDirectory() as tmp:
    src, dst = os.path.join(tmp, 'k.cir'), os.path.join(tmp, 'o.cir')
    open(src, 'w').write('.SUBCKT top s d g b\nM$1 s g d b sg13_lv_nmos L=0.13u W=44u AS=9.185p AD=8.36p PS=56.18u\n+ PD=50.08u NG=16 rfmode=0\n'
                         'M$2 s g d b sg13_lv_nmos L=0.13u W=2u AS=0.68p AD=0.68p PS=4.68u PD=4.68u NG=1\n.ENDS top\n')
    nm = {}
    ihp_sim_netlist(src, dst, 'top', {'s', 'd', 'g', 'b'}, netmap=nm)
    out = [l for l in open(dst).read().splitlines() if l.startswith('X')]
    q = kv(out[0])
    check('klayout: AS of S (first node) becomes ad', q.get('ad') == '9.185p' and q.get('as') == '8.36p' and q.get('pd') == '56.18u', out[0])
    check('klayout: ng kept, ng=1 dropped', q.get('ng') == '16' and 'ng=' not in out[1], out)
    check('klayout: net map of the top subcircuit', nm.get('s') == 's' and nm.get('d') == 'd', nm)
    # the hook's keepers of black-box nets are taken out
    open(src, 'w').write('.SUBCKT top a\nX$1 a ICD_KEEP\nR$2 a 0 rppd w=1u l=2u\n.ENDS top\n.SUBCKT ICD_KEEP a\n.ENDS ICD_KEEP\n')
    ihp_sim_netlist(src, dst, 'top', {'a'})
    check('klayout: ICD_KEEP calls and subcircuit removed', 'ICD_KEEP' not in open(dst).read(), open(dst).read())

# ---------------------------------------------------------------- Magic: label nodes, warnings
EXT = '''port "g1" 1 231 28 231 28 m1
node "g1" 2 221.1 231 28 m1 0 0
equiv "g1" "icdm_0"
node "a_10_20#" 1 3.0 10 20 m1 0 0
equiv "a_10_20#" "icdm_1"
equiv "icdm_1" "icdb_3"
node "w_0_0#" 1 1 0 0 nw 0 0
'''
nodes = magic_label_nodes(EXT, ['icdm_0', 'icdm_1', 'icdb_3', 'g1', 'icdm_9'], {'g1', 'a_10_20#'})
check('magic labels: by equiv, chained, by name', nodes == {'icdm_0': 'g1', 'icdm_1': 'a_10_20#', 'icdb_3': 'a_10_20#', 'g1': 'g1'}, nodes)
W = magic_warnings('Warning: Calma reading is not undoable!  I hope that\'s OK.\nWarning:  Ports "w" and "g2" are electrically shorted.\n'
                   'WARNING: RLIMIT_NOFILE is above 1024\nError while reading cell "x" (byte position 12)\n',
                   'feedback add "Device has no terminals" vertical 120 340 121 341\n')
check('magic warnings: texts, harmless ones left out', W == ['Warning:  Ports "w" and "g2" are electrically shorted.', 'Error while reading cell "x" (byte position 12)',
                                                           'Magic extraction: Device has no terminals (at 120, 340)'], W)

# ---------------------------------------------------------------- inductor black box: pins by label, then by name
DEV = {'name': '$2', 'class': 'inductor3', 'bbox': [-194, 0, 194, 388],
       'terminals': {'inductor3_1': {'net': 'la', 'cluster': 3}, 'inductor3_2': {'net': 'ct', 'cluster': 6},
                     'inductor3_3': {'net': 'lb', 'cluster': 7}, 'inductor3_sub': {'net': 'sub', 'cluster': 1}},
       'drawn_in': {'cell': 'ind', 'labels': {'inductor3_1': ['p'], 'inductor3_2': [], 'inductor3_3': ['n'], 'inductor3_sub': []}}}
pm = ind_pin_map(DEV, ['p', 'n', 'ct', 'sub'])
check('inductor pins: by the cell\'s labels and by name', pm == {'p': 'inductor3_1', 'n': 'inductor3_3', 'ct': 'inductor3_2', 'sub': 'inductor3_sub'}, pm)
try:
    ind_pin_map(DEV, ['p', 'x'])
    check('inductor pins: unknown pin refused', False)
except ValueError as e:
    check('inductor pins: unknown pin refused', 'model pin x' in str(e), e)
with tempfile.TemporaryDirectory() as tmp:
    mf = os.path.join(tmp, 'm.cir')
    open(mf, 'w').write('* model\n.subckt ind p n ct sub\nL1 p ct 1n\nXk ct n half\n.ends ind\n.subckt half a b\nL1 a b 1n\n.ends half\n')
    text, ren = model_block(mf, 'bb_ind_em__')
    check('model block: subcircuits and calls renamed', ren == {'ind': 'bb_ind_em__ind', 'half': 'bb_ind_em__half'} and 'Xk ct n bb_ind_em__half' in text
          and '.ends bb_ind_em__ind' in text, text)
    job = {'inductor_models': {'ind': {'file': mf, 'subckt': 'ind', 'pins': ['p', 'n', 'ct', 'sub'], 'cell': 'ind', 'view': 'em'}}}
    rec = {'devices': [DEV], 'marks': {}}
    calls, models, refused = bb_calls(job, 'top', rec, lambda di, t: rec['devices'][di]['terminals'][t]['net'], None, [])
    xl = [l for l in calls if l.startswith('X')]
    check('black box: inductor call, pins in model order', xl == ['XL_2 la lb ct sub bb_ind_em__ind'] and not refused, calls)
    _, _, refused = bb_calls({}, 'top', rec, lambda di, t: 'x', None, [])
    check('black box: inductor without a model is refused', len(refused) == 1 and refused[0][1] == 'ind', refused)
    # a black-box cell: pins found by marks, the substrate port without a layout pin on the substrate
    job2 = {'blackboxes': {'ind': {'file': mf, 'subckt': 'ind', 'pins': ['p', 'n', 'ct', 'sub'], 'cell': 'ind', 'view': 'em', 'abstract': []}}}
    marks = [{'mark': 'icd~bb0~p', 'k': 0, 'cell': 'ind', 'pin': 'p', 'x': 1, 'y': 2}, {'mark': 'icd~bb0~n', 'k': 0, 'cell': 'ind', 'pin': 'n', 'x': 3, 'y': 2},
             {'mark': 'icd~bb0~ct', 'k': 0, 'cell': 'ind', 'pin': 'ct', 'x': 2, 'y': 2}]
    rec2 = {'devices': [], 'marks': {'icd~bb0~p': {'net': 'tp', 'cluster': 1}, 'icd~bb0~n': {'net': 'tn', 'cluster': 2}, 'icd~bb0~ct': {'net': '$5', 'cluster': 5}}}
    calls, _, _ = bb_calls(job2, 'top', rec2, None, lambda m: rec2['marks'][m]['net'].replace('$', 'n'), marks, lambda: 'vss')
    check('black box: cell call through its pins', [l for l in calls if l.startswith('X')] == ['XBB0_ind tp tn n5 vss bb_ind_em__ind'], calls)
    rec2['marks'].pop('icd~bb0~n')
    try:
        bb_calls(job2, 'top', rec2, None, lambda m: 'x', marks, lambda: 'vss')
        check('black box: pin on no conductor refused', False)
    except ValueError as e:
        check('black box: pin on no conductor refused', 'pin n touches no conductor' in str(e), e)
    # touches of the black box's conductors (icd_gds_edit.py probes), judged by the nets of the KLayout run
    PL = [{'k': 0, 'cell': 'ind', 'x': 0, 'y': 470.15, 'angle': 0, 'mirror': False,
           'conductors': [{'pins': ['p'], 'kept': True}, {'pins': ['ct', 'n'], 'kept': False}, {'pins': [], 'kept': False}]},
          {'k': 1, 'cell': 'ind', 'x': 60, 'y': 0, 'angle': 90, 'mirror': True, 'conductors': []}]

    def probe(n, ci, pins, kept, at, layer='TopMetal1', k=0):
        return {'mark': 'icd~bt%d~%d' % (k, n), 'k': k, 'cell': 'ind', 'conductor': ci, 'pins': pins, 'kept': kept, 'layer': layer,
                'on': [layer], 'x': at[0], 'y': at[1], 'at': list(at)}
    rec3 = {'devices': [], 'marks': {'icd~bb0~p': {'net': 'tp', 'cluster': 1}, 'icd~bb0~n': {'net': 'tn', 'cluster': 2},
                                     'icd~bb0~ct': {'net': '$5', 'cluster': 5}}}
    ok_probes = [probe(0, 0, ['p'], True, (1, 2)), probe(1, 1, ['ct', 'n'], False, (3, 2))]
    rec3['marks'].update({'icd~bt0~0': {'net': 'tp', 'cluster': 1}, 'icd~bt0~1': {'net': 'tn', 'cluster': 2}})
    T = {'placements': PL, 'probes': list(ok_probes), 'refusals': []}
    check('touch: on a pin\'s net (rule 1), on a one-pin conductor (rule 2)', bb_touch_refusals(T, rec3) == [], bb_touch_refusals(T, rec3))
    calls, _, _ = bb_calls(job2, 'top', rec3, None, lambda m: rec3['marks'][m]['net'].replace('$', 'n'), marks, lambda: 'vss', T)
    check('touch: accepted touches leave the call as it was', [l for l in calls if l.startswith('X')] == ['XBB0_ind tp tn n5 vss bb_ind_em__ind'], calls)
    # rule 4: a net on none of the pin shapes of a conductor with two pins; rule 3: a conductor without a pin
    T['probes'] = ok_probes + [probe(2, 1, ['ct', 'n'], False, (-31.05, 475)), probe(3, 2, [], False, (5.25, 21.75), 'Metal2')]
    rec3['marks'].update({'icd~bt0~2': {'net': 'tq', 'cluster': 7}, 'icd~bt0~3': {'net': 'wz', 'cluster': 8}})
    bad = bb_touch_refusals(T, rec3, {'ind': 'em_model'})
    check('touch: rule 4 names the pins, layer, position', len(bad) == 2 and 'black box ind (placement 0 at (0, 470.15) um)' in bad[0]
          and 'TopMetal1 at (-31.05, 475) um' in bad[0] and 'pins ct, n' in bad[0] and 'land the wire on a pin shape or extend the pin' in bad[0], bad)
    check('touch: rule 3 names the conductor without a pin', len(bad) == 2 and 'Metal2 at (5.25, 21.75) um' in bad[1] and 'has no pin' in bad[1]
          and 'em_model view' in bad[1], bad)
    try:
        bb_calls(job2, 'top', rec3, None, lambda m: 'x', marks, lambda: 'vss', T)
        check('touch: bb_calls refuses', False)
    except ValueError as e:
        check('touch: bb_calls refuses', str(e).startswith('wiring touches black-box conductors') and '(2 places)' in str(e), e)
    # a one-pin conductor that the deck did not join to the wiring at the probe; refusals icd_gds_edit.py makes itself
    T = {'placements': PL, 'probes': [probe(0, 0, ['p'], True, (1, 2))], 'refusals': [
        {'k': 1, 'cell': 'ind', 'kind': 'device', 'layer': 'Activ', 'on': ['Activ'], 'at': [61, 2]},
        {'k': 0, 'cell': 'ind', 'kind': 'overlap', 'layer': 'TopMetal2', 'on': ['TopMetal2'], 'other': 1, 'other_cell': 'ind', 'at': [40, 3]},
        {'k': 0, 'cell': 'ind', 'kind': 'via', 'layer': 'Via2', 'on': ['Metal2'], 'pins': [], 'others': [['ct', 'n']], 'below': [], 'at': [4.65, 20.65]}]}
    rec3['marks']['icd~bt0~0'] = {'net': 'x', 'cluster': 9}
    bad = bb_touch_refusals(T, rec3)
    check('touch: device layer, overlap, via, unjoined one-pin conductor', len(bad) == 4 and 'mirrored, rotated by 90 deg' in bad[0]
          and 'Activ at (61, 2) um' in bad[0] and 'black box ind (placement 1)' in bad[1]
          and 'Via2 at (4.65, 20.65) um' in bad[2] and 'joins a conductor without a pin (Metal2) to the conductor of the pins ct, n' in bad[2]
          and 'pin p' in bad[3] and 'does not connect' in bad[3], bad)
    check('touch: no touches, nothing refused', bb_touch_refusals(None, rec3) == [] and bb_touch_refusals({'placements': PL}, rec3) == [])
    # a black-box pin that connects to nothing: no device, no other black-box pin, no label on its net (a warning)
    rec4 = {'devices': [{'name': '$1', 'class': 'sg13_lv_nmos', 'terminals': {'D': {'net': '$2', 'cluster': 2}, 'S': None}}],
            'marks': {'icd~bb0~p': {'net': 'tp', 'cluster': 1}, 'icd~bb0~n': {'net': '$2', 'cluster': 2},
                      'icd~bb0~ct': {'net': '$5', 'cluster': 5}}}
    W4 = bb_open_pins(rec4, marks, {'placements': PL})
    check('open pin: warned, named with placement and position', len(W4) == 1 and W4[0].startswith('black box ind (placement 0 at (0, 470.15) um): pin ct at (2, 2) um')
          and 'left unconnected in the netlist' in W4[0], W4)
    marks5 = marks + [{'mark': 'icd~bb1~p', 'k': 1, 'cell': 'ind', 'pin': 'p', 'x': 60, 'y': 2}]
    rec4['marks']['icd~bb1~p'] = {'net': '$5', 'cluster': 5}
    check('open pin: a pin of another placement on the net connects it', bb_open_pins(rec4, marks5, {'placements': PL}) == [],
          bb_open_pins(rec4, marks5, {'placements': PL}))
    check('open pin: no marks, no warning', bb_open_pins(rec4, [], None) == [])
check('insert_top: lines before .ends, models after', insert_top('.subckt top a\nR1 a 0 1\n.ends\n', 'top', ['X1 a m'], '.subckt m a\n.ends m') ==
      '.subckt top a\nR1 a 0 1\nX1 a m\n.ends\n.subckt m a\n.ends m\n')

# ---------------------------------------------------------------- varactor lines from KLayout onto Magic's nodes
REF = '.SUBCKT top g1 g2\nXMn1 s vg n3 sub sg13_lv_nmos w=4u l=0.13u\nXCn4 g1 n3 g2 sub sg13_hv_svaricap w=3.74u l=0.3u nx=1\n.ENDS top\n'
RECV = {'devices': [{'name': '$1', 'class': 'sg13_lv_nmos', 'terminals': {'S': {'net': 's', 'cluster': 1}}},
                    {'name': '$4', 'class': 'sg13_hv_svaricap', 'terminals': {'G1': {'net': 'g1', 'cluster': 2}, 'W': {'net': '$3', 'cluster': 3},
                                                                            'G2': {'net': 'g2', 'cluster': 4}, 'SUB': {'net': 'sub', 'cluster': 5}}}]}
mag = {'G1': 'g1', 'W': 'a_1094_0#', 'G2': 'g2', 'SUB': 'sub'}
lines = kept_device_lines(REF, 'top', RECV, ['sg13_hv_svaricap'], lambda n: n.replace('$', 'n'), lambda di, t: mag[t])
check('varactor: KLayout line on Magic nodes', lines == ['XKCn4 g1 a_1094_0# g2 sub sg13_hv_svaricap w=3.74u l=0.3u nx=1'], lines)
t2, dropped = drop_models('.subckt top g1 w\nN0 g1 w sg13_hv_svaricap l=0.3u w=3.915u\nC0 g1 w 1f\n.ends\n', ['sg13_hv_svaricap'], 'top')
check('varactor: Magic\'s N lines dropped', len(dropped) == 1 and 'N0' not in t2 and 'C0' in t2, t2)
check('substrate: KLayout (NMOS bulk) and Magic', substrate_net({'devices': [{'class': 'sg13_lv_nmos', 'terminals': {'B': {'net': 'vss'}}}]}) == 'vss'
      and magic_substrate('X0 d g s vss sg13_lv_nmos w=1u l=0.13u\n') == 'vss' and magic_substrate('') == 'sub')

# ---------------------------------------------------------------- shorted dummy resistors
DM = '.subckt dm a b\nX0 dm dm vss rppd l=2u w=0.5u\nX1 b a vss rppd l=2u w=0.5u\nX2 q q vss rppd l=2u w=0.5u\n.ends\n'
exts = ext_devices('device rsubckt rppd -600 0 -599 1 w=100 l=400 "vss" "a_1#" 0 0 "dm" 200 1 "dm" 0 0\n'
                   'device rsubckt rppd 600 0 601 1 w=100 l=400 "vss" "a_2#" 0 0 "b" 100 1 "a" 100 1\n', 0.005)
t3, ws = drop_shorted_res(DM, 'dm', device_tally('X1 b a vss rppd l=2u w=0.5u\nX2 q q vss rppd l=2u w=0.5u\n'), exts)
check('dummy: one shorted rppd dropped (KLayout has 2)', [l.split()[0] for l in t3.splitlines() if l.startswith('X')] == ['X1', 'X2'], t3)
check('dummy: warning names device, position and net', len(ws) == 1 and re.search(r'rppd X0 at \(-3, 0\) um: both ends on net dm', ws[0]), ws)
check('dummy: nothing dropped when the counts agree', drop_shorted_res(DM, 'dm', device_tally(DM), exts)[1] == [])

print('all passed' if not FAILS else '%d failed: %s' % (len(FAILS), ', '.join(FAILS)))
sys.exit(1 if FAILS else 0)
