#!/usr/bin/env python3
"""python3 tests/extract_names_test.py: unit test of the port names of IHP "devices only" extraction (flow/icd_flow.py):
KLayout's flat extraction of a standard-cell block joins the top cell's label with the pin labels of the flattened
cells ('A|B1|Q|count[4]'); ihp_sim_netlist names the ports by the top cell's labels only (gds_texts reads them).
No tools needed. Exit code 0 when all cases pass."""
import os
import struct
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'flow'))
from icd_flow import gds_texts, ihp_res_lvs_l, ihp_res_params, ihp_res_pcell_l, ihp_sim_netlist, subckt_ports, top_label_name  # noqa: E402

FAILS = []


def check(name, cond, detail=''):
    print('%-52s %s%s' % (name, 'ok' if cond else 'FAIL', '' if cond else '  ' + str(detail)))
    if not cond:
        FAILS.append(name)


# top_label_name
L = {'VPWR', 'VGND', 'count[4]', 'clk', 'a', 'b'}
check('joined name -> the top label', top_label_name('A|B1|Q|count[4]', L) == 'count[4]')
check('plain top label', top_label_name('VPWR', L) == 'VPWR')
check('subcell labels only -> None', top_label_name('D|X$1', L) is None and top_label_name('Y', L) is None)
check('repeated label on a separate piece keeps $n', top_label_name('A|VPWR$1', L) == 'VPWR$1')
check('two top labels on one net: both, in order', top_label_name('a|X|b', L) == 'a|b')
check('a top label is not matched by a prefix', top_label_name('count[45]|A', L) is None)


# gds_texts on a small GDS: top cell "top" with texts "in" and "out" and a reference to "sub" with text "A"
def rec(rt, dt, data=b''):
    if len(data) % 2:
        data += b'\0'
    return struct.pack('>HBB', 4 + len(data), rt, dt) + data


def text(s):
    return rec(0x0C, 0) + rec(0x0D, 2, struct.pack('>h', 8)) + rec(0x16, 2, struct.pack('>h', 25)) + \
        rec(0x10, 3, struct.pack('>ii', 0, 0)) + rec(0x19, 6, s.encode()) + rec(0x11, 0)


def cell(name, body):
    return rec(0x05, 2, b'\0' * 24) + rec(0x06, 6, name.encode()) + body + rec(0x07, 0)


gds = rec(0x00, 2, struct.pack('>h', 600)) + rec(0x01, 2, b'\0' * 24) + rec(0x02, 6, b'lib') + \
    rec(0x03, 5, bytes.fromhex('3e4189374bc6a7ef3944b82fa09b5a51')) + \
    cell('sub', text('A')) + \
    cell('top', text('in') + rec(0x0A, 0) + rec(0x12, 6, b'sub') + rec(0x10, 3, struct.pack('>ii', 0, 0)) + rec(0x11, 0) + text('out')) + \
    rec(0x04, 0)
tmp = tempfile.mkdtemp()
gf = os.path.join(tmp, 't.gds')
open(gf, 'wb').write(gds)
check('gds_texts: top cell only', gds_texts(gf, 'top') == {'in', 'out'}, gds_texts(gf, 'top'))
check('gds_texts: subcell', gds_texts(gf, 'sub') == {'A'}, gds_texts(gf, 'sub'))
check('gds_texts: missing cell or file -> None', gds_texts(gf, 'nope') is None and gds_texts(gf + 'x', 'top') is None)

# ihp_sim_netlist with and without labels
RAW = """* Extracted by KLayout
.SUBCKT blk VGND|VSS VDD|VPWR A|B1|Q|count[4] D|X$1
+ A|clk
M$1 VGND|VSS A|clk \\$9 VGND|VSS sg13_lv_nmos L=0.13u W=0.64u AS=0.1p AD=0.1p PS=1u PD=1u rfmode=0
M$2 D|X$1 \\$9 VDD|VPWR VDD|VPWR sg13_lv_pmos L=0.13u W=1u
M$3 A|B1|Q|count[4] D|X$1 VGND|VSS VGND|VSS sg13_lv_nmos L=0.13u W=1u
.ENDS blk
"""
src, dst, old = os.path.join(tmp, 'raw.cir'), os.path.join(tmp, 'new.cir'), os.path.join(tmp, 'old.cir')
open(src, 'w').write(RAW)
ihp_sim_netlist(src, dst, 'blk', {'VPWR', 'VGND', 'count[4]', 'clk'})
out = open(dst).read()
check('ports: top labels only, in KLayout order', subckt_ports(dst, 'blk') == ['VGND', 'VPWR', 'count[4]', 'clk'], subckt_ports(dst, 'blk'))
check('element nodes renamed consistently', 'XMn1 VGND clk n9 VGND sg13_lv_nmos' in out and 'XMn3 count[4] D_Xn1 VGND VGND' in out, out)
check('internal net of subcell labels stays a node', 'XMn2 D_Xn1 n9 VPWR VPWR' in out, out)
ihp_sim_netlist(src, old)
check('without labels: every labelled net is a port', subckt_ports(old, 'blk') == ['VGND_VSS', 'VDD_VPWR', 'A_B1_Q_count[4]', 'D_Xn1', 'A_clk'], subckt_ports(old, 'blk'))
ihp_sim_netlist(src, dst, 'other', {'VPWR'})
check('labels apply to the top subcircuit only', subckt_ports(dst, 'blk') == ['VGND_VSS', 'VDD_VPWR', 'A_B1_Q_count[4]', 'D_Xn1', 'A_clk'], subckt_ports(dst, 'blk'))

# RF devices as sg13g2.lvs writes them (KLayout 0.30, measured): the varactor becomes a call of the PDK subcircuit,
# the inductors (no PDK model) are returned and left out
RF = """* Extracted by KLayout
.SUBCKT rf LA|la LC|ct LB|lb W|w G1|g1 G2|g2
L$1 LA|la LC|ct LB|lb \\$1 inductor3 w=12u s=2.097u d=230.026u nr_r=2
L$2 LA|la LB|lb \\$1 inductor w=12u s=2.1u d=230u nr_r=1
C$3 G1|g1 W|w G2|g2 \\$1 sg13_hv_svaricap w=3.74u l=0.3u Nx=1
.ENDS rf
"""
open(src, 'w').write(RF)
ind = ihp_sim_netlist(src, dst, 'rf', {'la', 'ct', 'lb', 'w', 'g1', 'g2'})
out = open(dst).read()
check('varactor: PDK subcircuit, G1 W G2 SUB, nx kept', 'XCn3 g1 w g2 n1 sg13_hv_svaricap w=3.74u l=0.3u nx=1' in out, out)
check('inductors returned, not written', [x.split()[0] for x in ind] == ['L$1', 'L$2'] and 'inductor' not in out, (ind, out))

# a net named 'a|b' (sub-cell labels a and b) next to a net 'b' that the top cell's label b names: only 'b' is
# a port; 'a|b' stays internal (before: both became port 'b', shorting the two nets in simulation)
AB = """* Extracted by KLayout
.SUBCKT top vss a|b b vdd
M$1 a|b b vss vss sg13_lv_nmos L=0.13u W=1u
M$2 vdd a|b b vss sg13_lv_nmos L=0.13u W=1u
.ENDS top
"""
open(src, 'w').write(AB)
ihp_sim_netlist(src, dst, 'top', {'b', 'vss', 'vdd'})
out = open(dst).read()
check('a|b next to b: only b is a port', subckt_ports(dst, 'top') == ['vss', 'b', 'vdd'], subckt_ports(dst, 'top'))
check('a|b next to b: a|b internal, not shorted to b', 'XMn1 a_b b vss vss' in out and 'XMn2 vdd a_b b vss' in out, out)
# the l3 divider case: net ck|q (stage-1 q, stage-2 ck) next to the top-level clock ck
L3 = """.SUBCKT top vss ck ck|q q vdd
M$1 ck|q ck vss vss sg13_lv_nmos L=0.13u W=1u
M$2 q ck|q vss vss sg13_lv_nmos L=0.13u W=1u
.ENDS top
"""
open(src, 'w').write(L3)
ihp_sim_netlist(src, dst, 'top', {'ck', 'vss', 'vdd'})
out = open(dst).read()
check('divider chain: ports vss ck vdd', subckt_ports(dst, 'top') == ['vss', 'ck', 'vdd'], subckt_ports(dst, 'top'))
check('divider chain: stage-1 output stays a node of its own', 'XMn1 ck_q ck vss vss' in out and 'XMn2 q ck_q vss vss' in out, out)
# an internal name that collides with a port name after cleaning gets a suffix
open(src, 'w').write(""".SUBCKT top a_b a|b
R$1 a_b a|b \\$1 rppd w=1u l=5u ps=0 b=0 m=1
.ENDS top
""")
ihp_sim_netlist(src, dst, 'top', {'a_b'})
out = open(dst).read()
check('internal name colliding with a port gets a suffix', subckt_ports(dst, 'top') == ['a_b'] and 'XRn1 a_b a_b_i n1 rppd' in out, out)
# a second piece of a top-level label keeps its $n (two ports vss, vssn1, as before)
open(src, 'w').write(""".SUBCKT top vss vss$1 a
M$1 a a vss vss sg13_lv_nmos L=0.13u W=1u
M$2 a a vss$1 vss$1 sg13_lv_nmos L=0.13u W=1u
.ENDS top
""")
ihp_sim_netlist(src, dst, 'top', {'vss', 'a'})
check('second piece of a top label: port with $n', subckt_ports(dst, 'top') == ['vss', 'vssn1', 'a'], subckt_ports(dst, 'top'))
# two joined names that reduce to the same top label (no whole-name net to tell them apart) would be two ports a:
# refused, naming the port
open(src, 'w').write(""".SUBCKT top a|x a|y
M$1 a|x a|y a|x a|x sg13_lv_nmos L=0.13u W=1u
.ENDS top
""")
try:
    ihp_sim_netlist(src, dst, 'top', {'a'})
    check('duplicate port names refused', False, open(dst).read())
except ValueError as e:
    check('duplicate port names refused', 'the port a twice' in str(e), str(e))

# bent poly resistors get the PCell's leg length back (the deck reports leg + w, or l - r + c + w)
check('ihp_res_lvs_l: deck values', (ihp_res_lvs_l(0.5, 36, 1), ihp_res_lvs_l(1, 23, 7), ihp_res_lvs_l(0.5, 10, 2), ihp_res_lvs_l(2, 7.5, 0)) == (36.5, 24.895, 10.73, 7.5))
check('ihp_res_pcell_l inverts it', all(abs(ihp_res_pcell_l(w, ihp_res_lvs_l(w, l, b), b) - l) < 1e-9 for w, l, b in
                                         ((0.5, 36, 1), (1, 23, 7), (0.5, 10, 2), (2, 7.5, 0), (0.5, 3, 3), (3, 20, 5))))
check('extracted rppd b=7: l back to 23u', ihp_res_params(['w=1u', 'l=24.895u', 'ps=0.18u', 'b=7', 'm=1']) == ['w=1u', 'l=23u', 'ps=0.18u', 'b=7', 'm=1'])
check('extracted straight resistor unchanged', ihp_res_params(['w=2u', 'l=7.5u', 'ps=0', 'b=0', 'm=1']) == ['w=2u', 'l=7.5u', 'ps=0', 'b=0', 'm=1'])

print('%d failed' % len(FAILS) if FAILS else 'all passed')
sys.exit(1 if FAILS else 0)
