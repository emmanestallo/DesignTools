#!/usr/bin/env python3
"""HDLPhy flow regression tests (SKY130 and IHP SG13G2).

  run_tests.py [--quick | --full] [--work DIR] [--threads N]

--quick  one small design (examples/counter.v) per PDK through the whole flow (synth .. lvs), checked against the
         sign-off criteria: exit code 0, no router DRC violations, KLayout DRC clean with its rule tables run,
         Magic DRC clean, LVS match with equal device and net counts, every cell power pin connected, the power
         grid connected, setup and hold slack reported, the sign-off timing report with setup and hold slack
         at the library's slow, typical and fast corners, the timing repair at the same corners, and timing met.
--full   the quick checks, plus on IHP SG13G2: a design without a clock (adder), uart_tx, pin placement on given
         edges and in bus order, eight planted faults (DRC: spacing, width, off-grid; LVS: short, open, swapped
         pins, floating power stripe, unconnected power pin, extra and missing instance) and the untouched copy as
         negative control, a run started after synthesis with another PDK (refused), a missing PDK file, a
         project path with spaces, two runs of one config in one folder and the counter and dco_fine_dsm in a
         second folder giving the same GDS and metrics, the set/reset
         flip-flop sg13g2_sdfbbp_1 allowed through dont_use (one cell per register with an asynchronous set,
         DRC and LVS clean), the timing constraints (separate hold uncertainty, an appended SDC file), the hold
         repair at the fast corner (the LCDCO block dco_fine_dsm: hold met with the multi-corner repair, negative
         with repair_corners = [typical]), and exit code 4 for a design that does not meet timing.

Each run folder is kept under --work (default: a new folder in the system temp directory). Exit code 0 when
every check passes, 1 otherwise. Only the Python standard library is used; KLayout plants the layout faults.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
HDLPHY = os.path.dirname(HERE)
FLOW = os.path.join(HDLPHY, 'flow', 'hdlphy_flow.py')
EXAMPLES = os.path.join(HDLPHY, 'examples')
sys.path.insert(0, os.path.join(HDLPHY, 'flow'))
import hdlphy_flow  # noqa: E402  (the PDK table and tool lookup)

RESULTS = []


def say(text):
    sys.stdout.write(text + '\n')
    sys.stdout.flush()


def check(name, ok, detail=''):
    RESULTS.append((name, bool(ok)))
    say('%s  %s%s' % ('PASS' if ok else 'FAIL', name, ('  (%s)' % detail) if detail else ''))
    return ok


def klayout():
    return hdlphy_flow.find_tool('klayout', {})


def kl_env():
    env = dict(os.environ)
    env.pop('KLAYOUT_PATH', None)
    return env


# ---------------------------------------------------------------- running the flow

DESIGNS = {
    'counter': {'top': 'counter', 'sources': ['counter.v'], 'clock_port': 'clk'},
    'uart_tx': {'top': 'uart_tx', 'sources': ['uart_tx.v'], 'clock_port': 'clk'},
    'adder': {'top': 'ripple_adder', 'sources': ['adder.v'], 'clock_port': 'clk'},
    'set_reset': {'top': 'set_reset', 'sources': [os.path.join(HERE, 'designs', 'set_reset.v')], 'clock_port': 'clk'},
    # the LCDCO fine-tuning block (Design/IHP130/LCDCO/digital), with its project settings
    'dco_fine_dsm': {'top': 'dco_fine_dsm', 'sources': [os.path.join(HERE, 'designs', 'dco_fine_dsm.v')],
                     'clock_port': 'clk', 'clock_period_ns': 5, 'pin_input_side': 'left', 'pin_output_side': 'right',
                     'pin_clock_side': 'left', 'pin_bus_order': 'ascending'},
}


def write_config(run_dir, design, pdk, threads, **extra):
    os.makedirs(run_dir, exist_ok=True)
    cfg = {'design': design, 'clock_period_ns': 10, 'threads': threads}
    base = dict(DESIGNS[design])
    base['sources'] = [os.path.join(EXAMPLES, s) for s in base['sources']]      # (an absolute path stays as it is)
    cfg.update(base)
    if pdk != 'sky130A':
        cfg['pdk'] = pdk
    cfg.update(extra)
    path = os.path.join(run_dir, 'config.json')
    with open(path, 'w') as fh:
        json.dump(cfg, fh, indent=1)
    return path


def run_flow(run_dir, *args):
    """Runs the flow on run_dir/config.json; returns (exit code, events, seconds). Output goes to run_dir/run.log."""
    t0 = time.time()
    with open(os.path.join(run_dir, 'run.log'), 'w') as log:
        rc = subprocess.call([sys.executable, FLOW, 'run', os.path.join(run_dir, 'config.json')] + list(args),
                             stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    events = []
    for line in open(os.path.join(run_dir, 'run.log'), errors='replace'):
        if line.startswith('##HDLPHY '):
            try:
                events.append(json.loads(line[9:]))
            except ValueError:
                pass
    return rc, events, time.time() - t0


def metrics(run_dir):
    try:
        return json.load(open(os.path.join(run_dir, 'reports', 'metrics.json')))
    except (OSError, ValueError):
        return {}


def errors(events):
    return [e.get('message', '') for e in events if e.get('event') == 'error']


def check_clean(label, run_dir, rc, events, pdk, has_clock=True):
    """The sign-off criteria of a clean run."""
    m = metrics(run_dir)
    s, r, d, v = (m.get(k, {}) for k in ('synth', 'route', 'drc', 'lvs'))
    ok = check('%s: exit code 0' % label, rc == 0, 'exit %d%s' % (rc, '; ' + '; '.join(errors(events)) if errors(events) else ''))
    if not m.get('lvs'):
        return check('%s: flow finished' % label, False, 'no LVS metrics')
    run = m.get('run', {})
    ok &= check('%s: PDK recorded' % label, run.get('pdk') == pdk, str(run))
    ok &= check('%s: router DRC 0' % label, r.get('drc_violations') == 0, str(r.get('drc_violations')))
    ok &= check('%s: KLayout DRC 0, rule tables ran' % label,
                d.get('drc_klayout') == 0 and (d.get('drc_klayout_rules_checked') or 0) > 100,
                '%s violations, %s rules checked' % (d.get('drc_klayout'), d.get('drc_klayout_rules_checked')))
    if 'magic' in hdlphy_flow.PDKS[pdk]['drc_engines']:
        ok &= check('%s: Magic DRC 0' % label, d.get('drc_magic') == 0, str(d.get('drc_magic')))
    # an unconnected cell pin is a net of its own in the IHP source netlist; in the layout KLayout keeps it for
    # some cells (the Y of a clock-load inverter) and not for others (the Q_N of sg13g2_sdfbbp_1)
    nc = v.get('lvs_source_unconnected_pins') or 0
    sn, ln = v.get('lvs_source_nets') or 0, v.get('lvs_layout_nets')
    ok &= check('%s: LVS match, equal counts' % label,
                v.get('lvs_match') == 1 and v.get('lvs_layout_devices') == v.get('lvs_source_devices')
                and ln is not None and sn - nc <= ln <= sn,
                'devices %s/%s, nets %s/%s%s' % (v.get('lvs_layout_devices'), v.get('lvs_source_devices'),
                                                  v.get('lvs_layout_nets'), v.get('lvs_source_nets'),
                                                  ' (%d unconnected cell pins)' % nc if nc else ''))
    ok &= check('%s: power pins connected, grid connected' % label,
                r.get('pg_unconnected_pins') == 0 and r.get('pdn_vpwr_connected') == 1 and r.get('pdn_vgnd_connected') == 1,
                'open pins %s, VPWR %s, VGND %s' % (r.get('pg_unconnected_pins'), r.get('pdn_vpwr_connected'),
                                                   r.get('pdn_vgnd_connected')))
    ok &= check('%s: setup and hold slack reported' % label,
                isinstance(r.get('route_wns'), float) and isinstance(r.get('route_whs'), float),
                'WNS %s ns, WHS %s ns' % (r.get('route_wns'), r.get('route_whs')))
    so = r.get('signoff') or {}
    want = hdlphy_flow.signoff_corner_list(dict(hdlphy_flow.DEFAULTS, **{k: run.get(k) for k in ('pdk', 'scl', 'corner')}))
    rows = so.get('corners') or []
    vals = [x.get(k) for x in rows for k in ('setup_wns', 'hold_whs')]
    ok &= check('%s: sign-off timing at %s' % (label, ', '.join(want)),
                [x.get('corner') for x in rows] == want and all(isinstance(x, float) for x in vals)
                and so.get('setup_wns') == min(x['setup_wns'] for x in rows)
                and so.get('hold_whs') == min(x['hold_whs'] for x in rows),
                '; '.join('%s setup %s hold %s' % (x.get('corner'), x.get('setup_wns'), x.get('hold_whs')) for x in rows))
    c, rt = m.get('cts', {}), r
    ok &= check('%s: timing repaired at the sign-off corners, timing met' % label,
                c.get('repair_corners') == want and rt.get('repair_corners') == want and so.get('timing_met') is True
                and not so.get('violations'),
                'repair corners %s; violations %s' % (c.get('repair_corners'), so.get('violations')))
    ok &= check('%s: clock %s' % (label, 'found' if has_clock else 'absent, CTS skipped'),
                s.get('has_clock') == has_clock and (has_clock or 'No clock: skipping clock tree synthesis' in
                                                     open(os.path.join(run_dir, 'logs', '4_cts.log')).read()))
    return ok


def clean_run(work, name, design, pdk, threads, **extra):
    d = os.path.join(work, name)
    if os.path.isdir(d):
        shutil.rmtree(d)
    write_config(d, design, pdk, threads, **extra)
    rc, ev, sec = run_flow(d)
    say('      %s: %s, %s, %.0f s' % (name, design, pdk, sec))
    return d, rc, ev


# ---------------------------------------------------------------- faults

def copy_run(src, dst):
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns('tmp'))
    return dst


def plant_gds(run_dir, fault, pdk):
    gds = os.path.join(run_dir, 'results', 'final.gds')
    out = subprocess.run([klayout(), '-b', '-r', os.path.join(HERE, 'plant_gds_fault.py'), '-rd', 'gds=' + gds,
                          '-rd', 'out=' + gds, '-rd', 'fault=' + fault, '-rd', 'pdk=' + pdk],
                         capture_output=True, text=True, env=kl_env()).stdout
    m = re.search(r'^##FAULT \S+ (.*)$', out, re.M)
    return m.group(1) if m else None


INST_RE = re.compile(r'^ (\S+) (\S+) \((.*?)\);\n', re.M | re.S)


def logic_instances(text, prefix):
    """(match, cell, name, {pin: net}) of the netlist's instances that are not fill, decap or tap cells."""
    out = []
    for mm in INST_RE.finditer(text):
        cell, name, body = mm.group(1), mm.group(2), mm.group(3)
        if not cell.startswith(prefix) or re.search(r'(fill|decap|tap)', cell[len(prefix):]):
            continue
        pins = dict(re.findall(r'\.(\w+)\(([^()]*)\)', body))
        out.append((mm, cell, name, pins))
    return out


def plant_netlist(run_dir, fault, pdk):
    """Edits results/final_pg.v; returns what was done (None if the fault could not be planted)."""
    path = os.path.join(run_dir, 'results', 'final_pg.v')
    text = open(path).read()
    lib = hdlphy_flow.PDKS[pdk]['libraries'][hdlphy_flow.PDKS[pdk]['default_scl']]
    insts = logic_instances(text, lib['cell_prefix'])
    power_pin = lib['pg_connect'][0][1].strip('^$')
    done = None
    if fault == 'swap':
        for pair in (('D', 'RESET_B'), ('A1', 'B1'), ('A', 'B')):
            for mm, cell, name, pins in insts:
                a, b = pair
                if a in pins and b in pins and pins[a] != pins[b]:
                    body = mm.group(0)
                    new = body.replace('.%s(%s)' % (a, pins[a]), '.%s(\x00)' % a)
                    new = new.replace('.%s(%s)' % (b, pins[b]), '.%s(%s)' % (b, pins[a]))
                    new = new.replace('.%s(\x00)' % a, '.%s(%s)' % (a, pins[b]))
                    text = text[:mm.start()] + new + text[mm.end():]
                    done = 'pins %s and %s of %s (%s) swapped' % (a, b, name, cell)
                    break
            if done:
                break
    elif fault == 'nopower':
        for mm, cell, name, pins in insts:
            if power_pin in pins:
                body = mm.group(0)
                conns = [c.strip() for c in mm.group(3).split(',')]
                conns = [c for c in conns if not c.startswith('.%s(' % power_pin)]
                new = ' %s %s (%s);\n' % (cell, name, ',\n    '.join(conns))
                text = text[:mm.start()] + new + text[mm.end():]
                done = 'pin %s of %s (%s) left unconnected' % (power_pin, name, cell)
                break
    elif fault in ('extra', 'missing') and insts:
        mm, cell, name, pins = insts[len(insts) // 2]
        if fault == 'extra':
            new = mm.group(0) + mm.group(0).replace(' %s (' % name, ' %s_extra (' % name, 1)
            done = 'instance %s_extra (%s) added, a copy of %s' % (name, cell, name)
        else:
            new = ''
            done = 'instance %s (%s) removed' % (name, cell)
        text = text[:mm.start()] + new + text[mm.end():]
    if done:
        with open(path, 'w') as fh:
            fh.write(text)
    return done


# fault, kind, the stage whose metrics must show it, how to recognise it
FAULTS = [
    ('spacing', 'gds', 'drc', lambda d: any(re.match(r'M2\.b', k) for k in d.get('drc_klayout_rules', {}))),
    ('width', 'gds', 'drc', lambda d: 'M1.a' in d.get('drc_klayout_rules', {})),
    ('offgrid', 'gds', 'drc', lambda d: any('Offgrid' in k or 'offgrid' in k.lower() for k in d.get('drc_klayout_rules', {}))),
    ('short', 'gds', 'lvs', lambda v: v.get('lvs_match') == 0),
    ('open', 'gds', 'lvs', lambda v: v.get('lvs_match') == 0),
    ('swap', 'netlist', 'lvs', lambda v: v.get('lvs_match') == 0),
    ('power', 'gds', 'lvs', lambda v: v.get('lvs_match') == 0 and 'VPWR' in v.get('lvs_split_pins', [])),
    ('nopower', 'netlist', 'lvs', lambda v: v.get('lvs_match') == 0),
    ('extra', 'netlist', 'lvs', lambda v: v.get('lvs_match') == 0),
    ('missing', 'netlist', 'lvs', lambda v: v.get('lvs_match') == 0),
]


def fault_tests(work, clean_dir, pdk):
    say('== planted faults on %s (%s), each re-checked with --from drc' % (os.path.basename(clean_dir), pdk))
    d = copy_run(clean_dir, os.path.join(work, 'fault_none'))
    rc, ev, _ = run_flow(d, '--from', 'drc')
    m = metrics(d)
    check('negative control: untouched copy passes', rc == 0 and m.get('drc', {}).get('drc_clean') == 1
          and m.get('lvs', {}).get('lvs_match') == 1, 'exit %d' % rc)
    for name, kind, stage, caught in FAULTS:
        d = copy_run(clean_dir, os.path.join(work, 'fault_' + name))
        what = plant_gds(d, name, pdk) if kind == 'gds' else plant_netlist(d, name, pdk)
        if not what:
            check('fault %s planted' % name, False)
            continue
        rc, ev, _ = run_flow(d, '--from', 'drc')
        m = metrics(d).get(stage, {})
        issues = [e.get('issues') for e in ev if e.get('event') == 'finished']
        summary = (issues[-1] or [''])[0] if issues and issues[-1] else ''
        check('fault %s caught by %s (exit 3)' % (name, stage.upper()), rc == 3 and caught(m),
              '%s -> exit %d, %s' % (what, rc, summary))


# ---------------------------------------------------------------- other checks

def gds_hash(path):
    out = subprocess.run([klayout(), '-b', '-r', os.path.join(HERE, 'gds_hash.py'), '-rd', 'gds=' + path],
                         capture_output=True, text=True, env=kl_env()).stdout
    m = re.search(r'GDSHASH (\S+)', out)
    return m.group(1) if m else None


def strip_times(m):
    return {k: v for k, v in m.items() if k != 'run'}


def def_pins(run_dir):
    """{edge: [(position, name, layer)]} of the signal pins in final.def."""
    text = open(os.path.join(run_dir, 'results', 'final.def')).read()
    x0, y0, x1, y1 = map(int, re.search(r'DIEAREA \( (\d+) (\d+) \) \( (\d+) (\d+) \)', text).groups())
    sec = re.search(r'^PINS \d+ ;(.*?)^END PINS', text, re.M | re.S).group(1)
    edges = {}
    for e in sec.split(';'):
        mm = re.search(r'- (\S+) \+ NET .*?\+ LAYER (\S+) \( (-?\d+) (-?\d+) \) \( (-?\d+) (-?\d+) \).*?'
                       r'\+ (?:PLACED|FIXED) \( (\d+) (\d+) \)', e, re.S)
        if not mm or 'USE POWER' in e or 'USE GROUND' in e:
            continue
        x, y = int(mm.group(7)), int(mm.group(8))
        hw, hh = max(abs(int(mm.group(3))), abs(int(mm.group(5)))), max(abs(int(mm.group(4))), abs(int(mm.group(6))))
        edge = 'left' if x - hw <= x0 else 'right' if x + hw >= x1 else 'bottom' if y - hh <= y0 else 'top' if y + hh >= y1 else 'inside'
        edges.setdefault(edge, []).append((y if edge in ('left', 'right') else x, mm.group(1), mm.group(2)))
    return {k: sorted(v) for k, v in edges.items()}


def pin_tests(work, pdk, threads):
    say('== pin placement (%s)' % pdk)
    layers = hdlphy_flow.PDKS[pdk]['pin_layers']
    d, rc, ev = clean_run(work, 'pins_left_right', 'uart_tx', pdk, threads, pin_input_side='left',
                          pin_output_side='right', pin_bus_order='ascending')
    e = def_pins(d) if rc == 0 else {}
    left = [n for _, n, _ in e.get('left', [])]
    data = [n for n in left if n.startswith('data[')]
    check('pins: inputs and clock on the left edge, outputs on the right, on %s' % layers['h'],
          rc == 0 and set(left) == {'clk', 'rst', 'start'} | {'data[%d]' % i for i in range(8)}
          and {n for _, n, _ in e.get('right', [])} == {'tx', 'busy'}
          and all(l == layers['h'] for k in ('left', 'right') for _, _, l in e.get(k, [])), 'left: %s' % ' '.join(left))
    check('pins: bus data[7:0] together, bit 0 at the bottom (ascending)',
          data == ['data[%d]' % i for i in range(8)] and
          left[left.index('data[0]'):left.index('data[0]') + 8] == data, ' '.join(data))
    d, rc, ev = clean_run(work, 'pins_top_bottom', 'counter', pdk, threads, pin_input_side='top',
                          pin_output_side='bottom', pin_bus_order='descending')
    e = def_pins(d) if rc == 0 else {}
    bottom = [n for _, n, _ in e.get('bottom', [])]
    count = [n for n in bottom if n.startswith('count[')]
    check('pins: inputs on the top edge, outputs on the bottom, on %s; count[7:0] descending' % layers['v'],
          rc == 0 and {n for _, n, _ in e.get('top', [])} == {'clk', 'en', 'rst_n'}
          and count == ['count[%d]' % i for i in range(7, -1, -1)]
          and all(l == layers['v'] for k in ('top', 'bottom') for _, _, l in e.get(k, [])), 'bottom: %s' % ' '.join(bottom))


def stale_test(work, threads):
    say('== a run folder holds one PDK')
    d, rc, ev = clean_run(work, 'stale', 'counter', 'sky130A', threads)
    check('stale: SKY130 run passes', rc == 0, 'exit %d' % rc)
    cfg = json.load(open(os.path.join(d, 'config.json')))
    cfg['pdk'] = 'ihp-sg13g2'
    json.dump(cfg, open(os.path.join(d, 'config.json'), 'w'), indent=1)
    before = gds_hash(os.path.join(d, 'results', 'final.gds'))
    rc, ev, _ = run_flow(d, '--from', 'place')
    msg = ' '.join(errors(ev))
    check('stale: --from place with the PDK changed to IHP is refused',
          rc == 2 and 'sky130A' in msg and 'ihp-sg13g2' in msg and '--from synth' in msg, msg[:160])
    check('stale: the SKY130 results are left as they were',
          gds_hash(os.path.join(d, 'results', 'final.gds')) == before and metrics(d).get('run', {}).get('pdk') == 'sky130A')
    rc, ev, _ = run_flow(d, '--to', 'floorplan')
    check('stale: a run from synthesis with IHP rebuilds the folder',
          rc == 0 and metrics(d).get('run', {}).get('pdk') == 'ihp-sg13g2' and 'route' not in metrics(d), 'exit %d' % rc)


def missing_file_test(work, threads):
    say('== missing PDK file')
    real = os.path.join(os.path.expanduser(hdlphy_flow.DEFAULTS['pdk_root']), 'ihp-sg13g2')
    root = os.path.join(work, 'pdk_missing')
    if os.path.isdir(root):
        shutil.rmtree(root)
    lib = os.path.join(root, 'ihp-sg13g2', 'libs.ref', 'sg13g2_stdcell')
    os.makedirs(lib)
    os.symlink(os.path.join(real, 'libs.tech'), os.path.join(root, 'ihp-sg13g2', 'libs.tech'))
    for sub in os.listdir(os.path.join(real, 'libs.ref', 'sg13g2_stdcell')):
        if sub != 'gds':          # the standard cells' GDS is missing
            os.symlink(os.path.join(real, 'libs.ref', 'sg13g2_stdcell', sub), os.path.join(lib, sub))
    d = os.path.join(work, 'missing_file')
    write_config(d, 'counter', 'ihp-sg13g2', threads, pdk_root=root)
    rc, ev, _ = run_flow(d)
    msg = ' '.join(errors(ev))
    check('missing file: the run stops and names the file', rc == 2 and 'sg13g2_stdcell.gds' in msg, msg[:160])
    out = subprocess.run([sys.executable, FLOW, 'check', os.path.join(d, 'config.json')], capture_output=True, text=True).stdout
    c = json.loads(out)
    ihp = [p for p in c['pdks'] if p['name'] == 'ihp-sg13g2'][0]
    check('missing file: check lists it', 'cell_gds' in c['missing_pdk_files'] and not ihp['complete'],
          str(c['missing_pdk_files']))


def same_result(label, first, second):
    """Two (GDS hash, metrics) results: the same GDS content and the same metrics."""
    check('%s: the same GDS' % label, first[0] is not None and first[0] == second[0],
          '%s vs %s' % (first[0][:12] if first[0] else None, second[0][:12] if second[0] else None))
    diff = sorted('%s.%s' % (st, k) for st in set(first[1]) | set(second[1])
                  for k in set(first[1].get(st, {})) | set(second[1].get(st, {}))
                  if first[1].get(st, {}).get(k) != second[1].get(st, {}).get(k))
    check('%s: the same metrics' % label, not diff, ', '.join(diff[:5]))


def run_result(run_dir):
    return gds_hash(os.path.join(run_dir, 'results', 'final.gds')), strip_times(metrics(run_dir))


def determinism_test(work, clean_dir, threads):
    say('== determinism: the same config again in the same folder')
    first = run_result(clean_dir)
    rc2, ev2, _ = run_flow(clean_dir)
    check('determinism: the second run in the same folder exits 0', rc2 == 0, 'exit %d' % rc2)
    same_result('determinism: same folder', first, run_result(clean_dir))


def folder_test(work, ref_dir, design, pdk, threads, **extra):
    """The configuration of ref_dir run again in a folder with a longer path, with its sources copied there:
    the same GDS content and metrics (yosys numbered the netlist's wires by the paths in its script before the
    flow ran it on fixed relative paths, and the routed result followed)."""
    say('== determinism: %s in a second folder with a longer path' % design)
    d = os.path.join(work, 'determinism in a folder with a much longer path', 'project', design)
    if os.path.isdir(d):
        shutil.rmtree(d)
    os.makedirs(d)
    srcs = []
    for src in DESIGNS[design]['sources']:
        src = os.path.join(EXAMPLES, src)
        shutil.copy(src, d)
        srcs.append(os.path.join(d, os.path.basename(src)))
    write_config(d, design, pdk, threads, sources=srcs, **extra)
    rc, ev, sec = run_flow(d)
    say('      %s: %.0f s' % (d, sec))
    check('determinism: %s in another folder exits 0' % design, rc == 0, 'exit %d' % rc)
    same_result('determinism: %s in two folders' % design, run_result(ref_dir), run_result(d))


def spaces_test(work, threads):
    say('== project path with spaces')
    d, rc, ev = clean_run(work, 'project with spaces/hdlphy_run/counter', 'counter', 'ihp-sg13g2', threads)
    m = metrics(d)
    check('spaces: full IHP flow in a folder with spaces', rc == 0 and m.get('lvs', {}).get('lvs_match') == 1
          and m.get('drc', {}).get('drc_clean') == 1, 'exit %d' % rc)
    # every STA scene found its liberty file (the configured corner's copy is in the run folder, so its path has
    # spaces): STA-1555 means a scene fell back to another corner's library
    bad = [f for f in ('4_cts.log', '5_route.log', '5_route_signoff.log')
           if 'STA-1555' in open(os.path.join(d, 'logs', f), errors='replace').read()]
    check('spaces: every timing-repair and sign-off scene has its own liberty file', rc == 0 and not bad,
          'STA-1555 in %s' % ', '.join(bad) if bad else 'no STA-1555')


def set_reset_test(work, threads):
    say('== set/reset flip-flop (ihp-sg13g2)')
    pdk = 'ihp-sg13g2'
    lib = hdlphy_flow.PDKS[pdk]['libraries']['sg13g2_stdcell']
    cell = lib['async_set_map'][0]
    default = hdlphy_flow.read_patterns(hdlphy_flow.pdk_files(dict(hdlphy_flow.DEFAULTS, pdk=pdk, scl='sg13g2_stdcell',
                                                                   corner=lib['default_corner']))['synth_excluded'])
    d = os.path.join(work, 'set_reset_default')
    write_config(d, 'set_reset', pdk, threads)
    rc, ev, _ = run_flow(d, '--to', 'synth')
    cells = metrics(d).get('synth', {}).get('cells_by_type', {})
    check('set/reset: the PDK\'s dont-use list keeps %s out' % cell, rc == 0 and default.count(cell) == 1 and not cells.get(cell),
          '%s: %s, flip-flops/latches %s' % (cell, cells.get(cell, 0), metrics(d).get('synth', {}).get('flops')))
    d, rc, ev = clean_run(work, 'set_reset_allowed', 'set_reset', pdk, threads, dont_use=[c for c in default if c != cell])
    s = metrics(d).get('synth', {})
    cells = s.get('cells_by_type', {})
    check('set/reset: with %s allowed, one flip-flop per register (8 %s, 4 reset flip-flops, no latch)' % (cell, cell),
          cells.get(cell) == 8 and s.get('flops') == 12 and cells.get('sg13g2_dfrbpq_1', 0) + cells.get('sg13g2_dfrbp_1', 0) == 4,
          ', '.join('%s %d' % (k, v) for k, v in sorted(cells.items()) if re.search(lib['flop_pattern'], k)))
    check_clean('set/reset %s' % pdk, d, rc, ev, pdk)


def constraints_test(work, clean_dir, threads):
    say('== timing constraints: hold uncertainty, appended SDC (route stage of a copy of %s)' % os.path.basename(clean_dir))
    d = copy_run(clean_dir, os.path.join(work, 'constraints'))
    sdc = os.path.join(d, 'extra constraints.sdc')
    with open(sdc, 'w') as fh:
        fh.write('# project constraints\nset_max_fanout 10 [current_design]\n')
    cfg = json.load(open(os.path.join(d, 'config.json')))
    cfg.update({'clock_uncertainty_hold_ns': 0.1, 'extra_sdc': sdc, 'run_dir': d})
    json.dump(cfg, open(os.path.join(d, 'config.json'), 'w'), indent=1)
    rc, ev, _ = run_flow(d, '--from', 'route', '--to', 'route')
    text = open(os.path.join(d, 'results', 'constraints.sdc')).read()
    check('constraints: setup and hold uncertainty separate, SDC file appended',
          rc == 0 and 'set_clock_uncertainty -setup 0.25 ' in text and 'set_clock_uncertainty -hold 0.1 ' in text
          and '# project constraints' in text and text.index('# project constraints') > text.index('set_max_transition'),
          'exit %d' % rc)
    # placement and clock tree unchanged: every hold slack grows by the 0.15 ns less uncertainty, setup unchanged
    old = {x['corner']: x for x in metrics(clean_dir)['route']['signoff']['corners']}
    new = {x['corner']: x for x in (metrics(d).get('route', {}).get('signoff') or {}).get('corners', [])}
    dh = {c: round(new[c]['hold_whs'] - old[c]['hold_whs'], 4) for c in old if c in new}
    ds = {c: round(new[c]['setup_wns'] - old[c]['setup_wns'], 4) for c in old if c in new}
    check('constraints: hold slack +0.15 ns at every corner, setup slack unchanged',
          len(dh) == len(old) and all(abs(v - 0.15) < 0.002 for v in dh.values()) and all(abs(v) < 0.002 for v in ds.values()),
          'hold %s, setup %s' % (dh, ds))
    cfg['extra_sdc'] = os.path.join(d, 'missing.sdc')
    json.dump(cfg, open(os.path.join(d, 'config.json'), 'w'), indent=1)
    rc, ev, _ = run_flow(d, '--from', 'route', '--to', 'route')
    msg = ' '.join(errors(ev))
    check('constraints: a missing SDC file stops the run and is named', rc == 2 and 'missing.sdc' in msg, msg[:160])


def signoff_rows(run_dir):
    """{corner: sign-off row} of a run (route.signoff.corners)."""
    so = metrics(run_dir).get('route', {}).get('signoff') or {}
    return {x['corner']: x for x in so.get('corners', [])}


def finished_event(events):
    ev = [e for e in events if e.get('event') == 'finished']
    return ev[-1] if ev else {}


def hold_repair_test(work, threads):
    """The LCDCO fine-tuning block (5 ns clock, 0.25 ns hold uncertainty) has a hold violation at the fast
    corner when the timing repair sees the typical corner only; the multi-corner repair (default) removes it."""
    pdk = 'ihp-sg13g2'
    say('== hold repaired at the fast corner (dco_fine_dsm, %s)' % pdk)
    d, rc, ev = clean_run(work, 'hold_multi_corner', 'dco_fine_dsm', pdk, threads)
    rows = signoff_rows(d)
    want = hdlphy_flow.signoff_corner_list(dict(hdlphy_flow.DEFAULTS, pdk=pdk, scl='sg13g2_stdcell',
                                                corner='typ_1p20V_25C'))
    fast = [c for c in want if hdlphy_flow.corner_role(c) == 'hold']
    log = open(os.path.join(d, 'logs', '4_cts.log'), errors='replace').read()
    check('hold repair: the clock-tree repair has one STA scene per sign-off corner',
          'HDLPhy: timing repair scenes %s' % ', '.join(want) in log, ', '.join(want))
    check('hold repair: default repair, hold and setup slack >= 0 at every corner, exit 0',
          rc == 0 and len(fast) == 1 and set(rows) == set(want)
          and all(rows[c]['hold_whs'] >= 0 and rows[c]['setup_wns'] >= 0 for c in want),
          'exit %d; %s' % (rc, '; '.join('%s setup %s hold %s' % (c, rows[c]['setup_wns'], rows[c]['hold_whs'])
                                         for c in want if c in rows)))
    check_clean('hold repair dco_fine_dsm %s' % pdk, d, rc, ev, pdk)
    # negative control: the same placement, clock tree and routing repaired at the typical corner only
    s = copy_run(d, os.path.join(work, 'hold_single_corner'))
    cfg = json.load(open(os.path.join(s, 'config.json')))
    cfg['repair_corners'] = ['typ_1p20V_25C']
    json.dump(cfg, open(os.path.join(s, 'config.json'), 'w'), indent=1)
    rc1, ev1, _ = run_flow(s, '--from', 'cts')
    rows1 = signoff_rows(s)
    fin = finished_event(ev1)
    check('hold repair: with repair_corners = [typical] the fast corner has negative hold slack (exit 4)',
          rc1 == 4 and fast and rows1.get(fast[0], {}).get('hold_whs', 0) < 0
          and metrics(s).get('cts', {}).get('repair_corners') == ['typ_1p20V_25C']
          and any(t.get('corner') == fast[0] and t.get('check') == 'hold' for t in fin.get('timing', [])),
          'exit %d; fast hold %s ns (multi-corner %s ns); hold buffers %d vs %d' % (
              rc1, rows1.get(fast[0], {}).get('hold_whs'), rows.get(fast[0], {}).get('hold_whs'),
              hold_buffers(s), hold_buffers(d)))
    return d


def hold_buffers(run_dir):
    """Hold buffers the clock-tree stage inserted (RSZ-0032 in logs/4_cts.log)."""
    m = re.findall(r'RSZ-0032\] Inserted (\d+) hold buffers', open(os.path.join(run_dir, 'logs', '4_cts.log'), errors='replace').read())
    return sum(int(x) for x in m)


# what a finished run leaves, whatever its sign-off found
RESULT_FILES = ['results/final.gds', 'results/final.def', 'results/final.v', 'results/final_pg.v', 'results/final.spef',
                'results/layout.json', 'reports/timing_signoff.rpt', 'reports/signoff_drc.rpt', 'reports/lvs.rpt',
                'reports/metrics.json']


def timing_exit_test(work, clean_dir, threads):
    """Negative sign-off slack ends the run with exit code 4, after every stage; a met constraint with 0."""
    pdk = 'ihp-sg13g2'
    say('== timing not met: exit code 4 (counter, 1 ns clock, %s)' % pdk)
    d, rc, ev = clean_run(work, 'timing_not_met', 'counter', pdk, threads, clock_period_ns=1.0)
    m = metrics(d)
    so = m.get('route', {}).get('signoff') or {}
    fin = finished_event(ev)
    missing = [f for f in RESULT_FILES if not os.path.isfile(os.path.join(d, *f.split('/')))]
    check('timing: an impossible clock period ends with exit code 4 after every stage',
          rc == hdlphy_flow.EXIT_TIMING == 4 and fin.get('ok') is True and fin.get('exit_code') == 4
          and all(st in m for st in hdlphy_flow.STAGES) and not missing,
          'exit %d; missing %s' % (rc, missing or 'none'))
    worst = min(so.get('violations') or [{}], key=lambda x: x.get('slack_ns', 0))
    logs = [e.get('text', '') for e in ev if e.get('event') == 'log' and e.get('text', '').startswith('sign-off: ')]
    named = '%s slack %+.3f ns at %s' % (worst.get('check'), worst.get('slack_ns', 0), worst.get('corner'))
    check('timing: the violation is named (corner, check, slack) in the log, the summary and metrics.json',
          so.get('timing_met') is False and worst.get('check') == 'setup' and worst.get('slack_ns', 0) < 0
          and fin.get('timing') == so.get('violations') and logs and named in logs[-1]
          and any(named in i for i in fin.get('issues', [])), logs[-1][:160] if logs else 'no sign-off log line')
    check('timing: the results are still DRC and LVS clean',
          m.get('route', {}).get('drc_violations') == 0 and m.get('drc', {}).get('drc_clean') == 1
          and m.get('lvs', {}).get('lvs_match') == 1)
    # the same block with a met constraint: the clean IHP counter run (10 ns; its last full run, in its run.log)
    mc = metrics(clean_dir).get('route', {}).get('signoff') or {}
    fin0 = finished_event([json.loads(line[9:]) for line in open(os.path.join(clean_dir, 'run.log'), errors='replace')
                           if line.startswith('##HDLPHY ')])
    check('timing: the same block with a 10 ns clock exits 0, timing met',
          fin0.get('exit_code') == 0 and fin0.get('timing') == [] and mc.get('timing_met') is True,
          'exit code %s, timing met %s' % (fin0.get('exit_code'), mc.get('timing_met')))
    # the exit code rules on a copy of the metrics with DRC errors added: DRC/LVS errors (3) take precedence over
    # a timing violation (4); a run without the route stage does not judge the sign-off timing
    fake = os.path.join(work, 'exit_code_rules')
    os.makedirs(os.path.join(fake, 'reports'), exist_ok=True)
    data = metrics(d)
    data.setdefault('drc', {})['drc_clean'] = 0
    json.dump(data, open(os.path.join(fake, 'reports', 'metrics.json'), 'w'))
    p = {'reports': os.path.join(fake, 'reports')}
    codes = (hdlphy_flow.finished_code(p, hdlphy_flow.STAGES), hdlphy_flow.finished_code(p, ['route', 'gds']),
             hdlphy_flow.finished_code(p, ['gds']))
    check('timing: DRC errors and a timing violation give 3; timing alone 4; a run without routing 0',
          codes == (3, 4, 0), str(codes))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument('--quick', action='store_true', help='one design per PDK (default)')
    mode.add_argument('--full', action='store_true', help='all checks, with the planted faults')
    ap.add_argument('--work', help='folder for the run folders (default: a new temporary folder)')
    ap.add_argument('--threads', type=int, default=4)
    a = ap.parse_args()
    work = os.path.abspath(a.work) if a.work else tempfile.mkdtemp(prefix='hdlphy_tests_')
    os.makedirs(work, exist_ok=True)
    if not klayout():
        say('FAIL  klayout not found')
        return 1
    say('HDLPhy regression (%s), run folders in %s' % ('full' if a.full else 'quick', work))
    t0 = time.time()
    available = []
    for pdk in sorted(hdlphy_flow.PDKS):
        c = dict(hdlphy_flow.DEFAULTS, pdk=pdk, scl=None, corner=None)
        hdlphy_flow.resolve_pdk(c)
        missing = hdlphy_flow.missing_files(c, hdlphy_flow.pdk_files(c))
        if missing:
            say('SKIP  %s: PDK files missing (%s)' % (pdk, ', '.join(missing)))
        else:
            available.append(pdk)
    clean = {}
    say('== clean runs: counter per PDK')
    for pdk in available:
        d, rc, ev = clean_run(work, 'counter_' + pdk, 'counter', pdk, a.threads)
        check_clean('counter %s' % pdk, d, rc, ev, pdk)
        clean[pdk] = d
    if a.full and 'ihp-sg13g2' in available:
        pdk = 'ihp-sg13g2'
        say('== more clean runs (%s)' % pdk)
        for design, has_clock in (('adder', False), ('uart_tx', True)):
            d, rc, ev = clean_run(work, '%s_%s' % (design, pdk), design, pdk, a.threads)
            check_clean('%s %s' % (design, pdk), d, rc, ev, pdk, has_clock=has_clock)
        pin_tests(work, pdk, a.threads)
        fault_tests(work, clean[pdk], pdk)
        if 'sky130A' in available:
            stale_test(work, a.threads)
        missing_file_test(work, a.threads)
        spaces_test(work, a.threads)
        determinism_test(work, clean[pdk], a.threads)
        set_reset_test(work, a.threads)
        constraints_test(work, clean[pdk], a.threads)
        hold_dir = hold_repair_test(work, a.threads)
        timing_exit_test(work, clean[pdk], a.threads)
        folder_test(work, clean[pdk], 'counter', pdk, a.threads)
        folder_test(work, hold_dir, 'dco_fine_dsm', pdk, a.threads)
    n_fail = sum(1 for _, ok in RESULTS if not ok)
    say('\n%d checks, %d passed, %d failed (%.0f s)' % (len(RESULTS), len(RESULTS) - n_fail, n_fail, time.time() - t0))
    return 1 if n_fail or not RESULTS else 0


if __name__ == '__main__':
    sys.exit(main())
