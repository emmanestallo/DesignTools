#!/usr/bin/env python3
"""python3 tests/flow_test.py <work-dir> <t1-dir>: runs icd_flow.py pcell/drc/lvs/extract on both PDKs.
<t1-dir> holds t1.gds (SKY130 nfet with li1.pin labels) and tihp.gds (IHP nmos with Metal1 text labels)."""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FLOW = os.path.join(HERE, '..', 'flow', 'icd_flow.py')
work, t1 = sys.argv[1], sys.argv[2]
home = os.path.expanduser('~')
tools = {'magic': home + '/eda/tools/magic/bin/magic', 'netgen': home + '/eda/tools/netgen/bin/netgen', 'klayout': '/usr/bin/klayout'}
os.makedirs(work, exist_ok=True)


def flow(name, job):
    job.update({'pdk_root': home + '/eda/pdks', 'tools': tools, 'work': os.path.join(work, name)})
    jf = os.path.join(work, name + '.json')
    json.dump(job, open(jf, 'w'))
    out = subprocess.run([sys.executable, FLOW, jf], capture_output=True, text=True).stdout
    res = [l for l in out.splitlines() if l.startswith('##ICD ')]
    r = json.loads(res[-1][6:]) if res else {'ok': False, 'error': 'no result', 'tail': out[-800:]}
    print('%-14s %s' % (name, json.dumps(r)[:600]))
    return r


flow('pcell_sky', {'cmd': 'pcell', 'tech': 'sky130A', 'jobs': [
    {'gen': 'magic', 'type': 'sky130_fd_pr__nfet_01v8', 'params': {'w': 2, 'l': 0.15, 'nf': 2, 'm': 1}, 'cell': 'nf_w2_nf2', 'gds': work + '/nf.gds'},
    {'gen': 'magic', 'type': 'sky130_fd_pr__res_high_po_0p35', 'params': {'w': 0.35, 'l': 3, 'm': 1}, 'cell': 'rhp_l3', 'gds': work + '/rhp.gds'},
    {'gen': 'magic', 'type': 'sky130_fd_pr__cap_mim_m3_1', 'params': {'w': 5, 'l': 5, 'nx': 1}, 'cell': 'mim5', 'gds': work + '/mim.gds'}]})
flow('pcell_ihp', {'cmd': 'pcell', 'tech': 'ihp-sg13g2', 'jobs': [
    {'gen': 'klayout', 'pcell': 'nmos', 'params': {'w': '2u', 'l': '0.13u', 'ng': '2'}, 'cell': 'nm_w2_ng2', 'gds': work + '/nm.gds'},
    {'gen': 'klayout', 'pcell': 'rsil', 'params': {'w': '0.5u', 'l': '2u'}, 'cell': 'rsil_l2', 'gds': work + '/rsil.gds'},
    {'gen': 'klayout', 'pcell': 'cmim', 'params': {'w': '7u', 'l': '7u'}, 'cell': 'cmim7', 'gds': work + '/cmim.gds'},
    {'gen': 'klayout', 'pcell': 'ptap1', 'params': {}, 'cell': 'ptap', 'gds': work + '/ptap.gds'}]})
flow('drc_sky', {'cmd': 'drc', 'tech': 'sky130A', 'gds': work + '/nf.gds', 'top': 'nf_w2_nf2', 'engines': ['klayout', 'magic']})
flow('drc_ihp', {'cmd': 'drc', 'tech': 'ihp-sg13g2', 'gds': work + '/nm.gds', 'top': 'nm_w2_ng2', 'engines': ['klayout']})
open(work + '/t1_sch.spice', 'w').write('* t1\n.subckt t1 D G S B\nXM1 D G S B sky130_fd_pr__nfet_01v8 L=0.15 W=2 nf=1 m=1\n.ends\n.end\n')
open(work + '/tihp_sch.cir', 'w').write('* tihp\n.subckt tihp D S\nMM1 D G S B sg13_lv_nmos w=1u l=0.13u ng=1 m=1\n.ends\n.end\n')
flow('lvs_sky', {'cmd': 'lvs', 'tech': 'sky130A', 'gds': t1 + '/t1.gds', 'top': 't1', 'netlist': work + '/t1_sch.spice'})
flow('lvs_ihp', {'cmd': 'lvs', 'tech': 'ihp-sg13g2', 'gds': t1 + '/tihp.gds', 'top': 'tihp', 'netlist': work + '/tihp_sch.cir'})
open(work + '/t1_bad.spice', 'w').write('* t1 wrong W\n.subckt t1 D G S B\nXM1 D G S B sky130_fd_pr__nfet_01v8 L=0.15 W=3 nf=1 m=1\n.ends\n.end\n')
flow('lvs_sky_bad', {'cmd': 'lvs', 'tech': 'sky130A', 'gds': t1 + '/t1.gds', 'top': 't1', 'netlist': work + '/t1_bad.spice'})
open(work + '/tihp_bad.cir', 'w').write('* tihp wrong L\n.subckt tihp D S\nMM1 D G S B sg13_lv_nmos w=1u l=0.2u ng=1 m=1\n.ends\n.end\n')
flow('lvs_ihp_bad', {'cmd': 'lvs', 'tech': 'ihp-sg13g2', 'gds': t1 + '/tihp.gds', 'top': 'tihp', 'netlist': work + '/tihp_bad.cir'})
flow('ext_sky', {'cmd': 'extract', 'tech': 'sky130A', 'gds': t1 + '/t1.gds', 'top': 't1', 'out': work + '/t1_sim.spice', 'parasitics': 'c'})
flow('ext_ihp', {'cmd': 'extract', 'tech': 'ihp-sg13g2', 'gds': t1 + '/tihp.gds', 'top': 'tihp', 'out': work + '/tihp_sim.cir'})
# IHP with parasitic capacitance: Magic (flat) cross-checked against KLayout's devices
flow('ext_ihp_c', {'cmd': 'extract', 'tech': 'ihp-sg13g2', 'gds': t1 + '/tihp.gds', 'top': 'tihp', 'out': work + '/tihp_sim_c.cir', 'parasitics': 'c'})
for cell, gds in (('nm_w2_ng2', 'nm'), ('rsil_l2', 'rsil'), ('cmim7', 'cmim')):
    flow('ext_ihp_c_' + gds, {'cmd': 'extract', 'tech': 'ihp-sg13g2', 'gds': work + '/' + gds + '.gds', 'top': cell, 'out': work + '/' + gds + '_c.cir', 'parasitics': 'c'})
# a MOS capacitor: Magic's tech file extracts it as a plain nMOS, so the cross-check must refuse it
flow('pcell_ihp_mcap', {'cmd': 'pcell', 'tech': 'ihp-sg13g2', 'jobs': [
    {'gen': 'klayout', 'pcell': 'moscap_n', 'params': {}, 'cell': 'mcap_n', 'gds': work + '/mcap.gds'}]})
flow('ext_ihp_c_mcap', {'cmd': 'extract', 'tech': 'ihp-sg13g2', 'gds': work + '/mcap.gds', 'top': 'mcap_n', 'out': work + '/mcap_c.cir', 'parasitics': 'c'})
