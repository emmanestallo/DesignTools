#!/usr/bin/env python3
"""python3 tests/devtally_test.py: unit test of the device tally and its comparison (flow/icd_flow.py), which
cross-check the devices Magic extracts with parasitic capacitance against KLayout's device extraction (IHP), and of
the search for floating conductors (capacitor-only nodes) in Magic's netlist. No tools needed. Exit code 0 when all
cases pass."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'flow'))
from icd_flow import capacitor_only_nodes, compare_tallies, device_tally, spice_num  # noqa: E402

FAILS = []


def check(name, cond, detail=''):
    print('%-44s %s%s' % (name, 'ok' if cond else 'FAIL', '' if cond else '  ' + str(detail)))
    if not cond:
        FAILS.append(name)


# Magic flat extraction with capacitance: one X line per finger, wiring capacitors as C lines with a value
MAGIC = """* NGSPICE file created from icd_flat.ext - technology: ihp-sg13g2

.subckt inv in out vss vdd
X0 out in vdd vdd sg13_lv_pmos ad=0.68p pd=4.68u as=0.68p ps=4.68u w=2u l=0.13u
X1 out in vss vss sg13_lv_nmos ad=0.34p pd=2.68u as=0.34p ps=2.68u w=1u l=0.13u
C0 vdd in 0.08449f
C1 vdd out 0.21475f
C2 in out 0
.ends
"""
# KLayout's netlist of the same layout after ihp_sim_netlist (X calls, lower-case parameters)
KLAYOUT = """* Extracted by KLayout with SG13G2 LVS runset

.SUBCKT inv in out vss vdd
XMn1 out in vdd vdd sg13_lv_pmos l=0.13u w=2u as=0.68p ad=0.68p ps=4.68u pd=4.68u rfmode=0
XMn2 out in vss vss sg13_lv_nmos l=0.13u w=1u as=0.34p ad=0.34p ps=2.68u pd=2.68u rfmode=0
.ENDS inv
"""

# numbers
NUMS = {'0.13u': 0.13e-6, '2e-6': 2e-6, '1meg': 1e6, '3M': 3e-3, '10k': 1e4, '5f': 5e-15, '1uF': 1e-6, '2': 2.0, '.5n': 0.5e-9}
got = {s: spice_num(s) for s in NUMS}
check('spice_num suffixes', all(got[s] is not None and abs(got[s] - v) <= 1e-12 * abs(v) for s, v in NUMS.items()), got)
check('spice_num rejects names', spice_num('sg13_lv_nmos') is None and spice_num('a_94_0#') is None)

# 1. identical device populations (wiring capacitors are not devices)
tm, tk = device_tally(MAGIC), device_tally(KLAYOUT)
check('tally: models', sorted(tm) == ['sg13_lv_nmos', 'sg13_lv_pmos'], tm)
check('tally: nmos W at L=0.13u', abs(tm['sg13_lv_nmos']['w'][1300] - 1e-6) < 1e-15, tm['sg13_lv_nmos'])
e, w = compare_tallies(tm, tk)
check('identical netlists: no errors, no warnings', not e and not w, (e, w))

# 2. a model missing in one netlist (a MOS capacitor Magic extracts as a plain nMOS)
k2 = KLAYOUT.replace('.ENDS inv', 'XCn1 g vss sg13_moscap_n w=1u l=1u\n.ENDS inv')
m2 = MAGIC.replace('.ends', 'X2 vss g vss vss sg13_lv_nmos ad=0.34p pd=2.68u as=2.27p ps=14.24u w=1u l=1u\n.ends')
e, w = compare_tallies(device_tally(m2), device_tally(k2))
check('missing model: error names the model', any('sg13_moscap_n' in x and 'KLayout' in x for x in e), e)
check('missing model: extra L of nmos is an error', any(x.startswith('sg13_lv_nmos L=1u') for x in e), e)

# 3. a wrong MOSFET width (3 % off) is an error; 0.5 % off is not
e, w = compare_tallies(device_tally(MAGIC.replace('w=1u l=0.13u', 'w=1.03u l=0.13u')), tk)
check('wrong width 3 %: error', len(e) == 1 and 'sg13_lv_nmos L=0.13u' in e[0], e)
e, w = compare_tallies(device_tally(MAGIC.replace('w=1u l=0.13u', 'w=1.005u l=0.13u')), tk)
check('width 0.5 % off: within tolerance', not e, e)

# 4. finger merging: Magic writes one device per finger, KLayout merges parallel fingers into one device with
#    the summed W and parallel resistors into one line with m (as both tools do on an nmos ng=2 with strapped
#    fingers and two rsil in parallel)
MF = """.subckt par S D A B
X0 B A sub rsil l=2u w=0.5u
X1 D g S sub sg13_lv_nmos ad=0.19p pd=1.38u as=0.34p ps=2.68u w=1u l=0.13u
X2 B A sub rsil l=2u w=0.5u
X3 S g D sub sg13_lv_nmos ad=0.34p pd=2.68u as=0.19p ps=1.38u w=1u l=0.13u
C0 S D 0.21468f
.ends
"""
KF = """.SUBCKT par A S D B
XMn1 S n6 D n1 sg13_lv_nmos l=0.13u w=2u as=0.53p ad=0.53p ps=4.06u pd=4.06u rfmode=0
XRn3 A B n1 rsil w=0.5u l=2u b=0 m=2
.ENDS par
"""
e, w = compare_tallies(device_tally(MF), device_tally(KF))
check('finger merging: no errors', not e, e)
check('finger merging: MOS count change is a warning', len(w) == 1 and 'sg13_lv_nmos' in w[0] and 'same total W' in w[0], w)
# m multiplies the width; ng does not (W is the total width of all fingers in the IHP models)
e, w = compare_tallies(device_tally('X1 d g s b sg13_lv_nmos w=1u l=0.13u m=2\n'), device_tally('X1 d g s b sg13_lv_nmos w=2u l=0.13u ng=2\n'))
check('m multiplies W, ng does not', not e and len(w) == 1, (e, w))
# a non-MOS count difference (parallel merging without m) is a warning, not an error
e, w = compare_tallies(device_tally(MF), device_tally(KF.replace(' m=2', '')))
check('resistor count change: warning only', not e and any(x.startswith('rsil:') for x in w), (e, w))

# 5. continuation lines and comment lines (also a comment between a line and its continuation)
CONT = """* comment
.SUBCKT inv in out vss vdd
M$1 out in vdd vdd sg13_lv_pmos L=0.13u
* a comment inside the continuation
+ W=2u AS=0.68p
+ AD=0.68p
XMn2 out in vss vss
+ sg13_lv_nmos l = 0.13u w = 1u
.ENDS inv
"""
tc = device_tally(CONT)
e, w = compare_tallies(tc, tk)
check('continuations and comments', not e and not w, (tc, e, w))

# 5b. inline comments: Magic marks the capacitors of floating nets (fill cells of a standard-cell block)
e, w = compare_tallies(device_tally(MAGIC.replace('C2 in out 0', 'C2 in out 0\nC3 a_86_17# vss 0.0757f ; **FLOATING')), tk)
check('inline ; comment: a floating capacitor is no device', not e and not w, (e, w))

# 5c. floating conductors: a node that only capacitors touch (not a port, no device terminal) needs a DC path
FL = MAGIC.replace('C2 in out 0', 'C2 in out 0\nC3 fl1 vss 0.07f ; **FLOATING\nC4 fl1 out 0.01f\nC5 g vss 1f\nX9 g vss cap_cmim w=1u l=1u')
check('capacitor-only nodes: fill piece found, MIM node not', capacitor_only_nodes(FL) == ['fl1'], capacitor_only_nodes(FL))
check('capacitor-only nodes: none in a plain cell', capacitor_only_nodes(MAGIC) == [], capacitor_only_nodes(MAGIC))

# 6. empty netlists
e, w = compare_tallies(device_tally(''), device_tally('* only a comment\n.subckt x a b\n.ends\n'))
check('empty vs empty: nothing to report', not e and not w, (e, w))
e, w = compare_tallies(device_tally(''), tk)
check('empty vs devices: errors per model', len(e) == 2, e)

# deterministic order: sorted by model name
e, w = compare_tallies(device_tally('Xa 1 2 zz_model\nXb 1 2 aa_model\n'), device_tally(''))
check('errors sorted by model name', [x.split(':')[0] for x in e] == ['aa_model', 'zz_model'], e)

print('%d failed' % len(FAILS) if FAILS else 'all passed')
sys.exit(1 if FAILS else 0)
