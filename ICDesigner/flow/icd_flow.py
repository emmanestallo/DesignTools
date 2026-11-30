#!/usr/bin/env python3
"""ICDesigner flow driver: device generators, DRC, LVS and layout extraction with the PDK's own decks.

    python3 icd_flow.py <job.json>

job.json: { "cmd": "pcell" | "drc" | "lvs" | "extract", "tech": "sky130A" | "ihp-sg13g2", "pdk_root": "...",
            "tools": { "magic": ..., "netgen": ..., "klayout": ... }, "work": "<folder>", ... }

  pcell    "jobs": [{ "gen": "magic"|"klayout", "type"|"pcell", "params", "cell", "gds" }]
           SKY130: Magic's device procedures (open_pdks); IHP: KLayout SG13_dev PCells.
  drc      "gds", "top", "engines": ["klayout", "magic"], "threads"
           KLayout deck of the PDK (sky130A_mr.drc with feol/beol/offgrid, ihp-sg13g2.drc), Magic drc(full)
           for SKY130. Markers in top-cell coordinates go to <work>/drc_<engine>.json.
  lvs      "gds", "top", "netlist" (schematic SPICE, top subckt = top cell), "extra_spice": [...]
           SKY130: Magic extraction + netgen (sky130A_setup.tcl); IHP: KLayout sg13g2.lvs.
  extract  "gds", "top", "out", "parasitics": "none" | "c"
           Netlist of the layout for simulation (subcircuit calls the PDK models accept). SKY130: Magic; IHP:
           KLayout (devices only) or, with "c", Magic on the flattened layout with the PDK's Magic tech file,
           cross-checked against KLayout's devices. IHP black boxes (optional):
           "inductor_models": { <GDS cell>: { file, subckt, pins, cell, view } }  the model each PDK inductor drawn
               in that cell calls; "blackboxes": { <GDS cell>: { file, subckt, pins, cell, view, abstract: [pins] } }
               sub-cells netlisted as calls of a view (bb_calls). The result lists each warning's text (warning_list).

Output: tool output lines, then one line "##ICD <json result>".
"""
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
KL = os.path.join(HERE, 'klayout')


def result(obj):
    print('##ICD ' + json.dumps(obj), flush=True)


def log(msg):
    print(msg, flush=True)


def tcl(s):
    return '"' + str(s).replace('\\', '\\\\').replace('"', '\\"').replace('$', '\\$').replace('[', '\\[') + '"'


def run(args, cwd=None, env=None, timeout=3600, logfile=None, echo=True):
    """Run a tool with stdin closed; returns (exit code, output text)."""
    t0 = time.time()
    try:
        p = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, errors='replace')
    except OSError as e:
        return -1, str(e)
    lines = []
    try:
        for line in p.stdout:
            lines.append(line)
            if echo:
                sys.stdout.write(line)
                sys.stdout.flush()
            if time.time() - t0 > timeout:
                p.kill()
                lines.append('\n[timeout]\n')
                break
        p.wait(timeout=60)
    except Exception as e:  # noqa: BLE001
        p.kill()
        lines.append(str(e))
    out = ''.join(lines)
    if logfile:
        with open(logfile, 'a') as fh:
            fh.write(out)
    return p.returncode, out


def pdk_files(job):
    root, tech = os.path.expanduser(job['pdk_root']), job['tech']
    t = os.path.join(root, tech, 'libs.tech')
    if tech.startswith('sky130'):
        return {
            'magicrc': os.path.join(t, 'magic', tech + '.magicrc'),
            'netgen_setup': os.path.join(t, 'netgen', tech + '_setup.tcl'),
            'drc_deck': os.path.join(t, 'klayout', 'drc', tech + '_mr.drc'),
            'cell_spice': os.path.join(root, tech, 'libs.ref', 'sky130_fd_sc_hd', 'spice', 'sky130_fd_sc_hd.spice'),
        }
    return {
        'magicrc': os.path.join(t, 'magic', tech + '.magicrc'),
        'netgen_setup': os.path.join(t, 'netgen', tech + '_setup.tcl'),
        'drc_deck': os.path.join(t, 'klayout', 'tech', 'drc', 'ihp-sg13g2.drc'),
        'lvs_deck': os.path.join(t, 'klayout', 'tech', 'lvs', 'sg13g2.lvs'),
        'pdk_dir': os.path.join(root, tech),
    }


def magic_env(job):
    env = dict(os.environ)
    env['PDK_ROOT'] = os.path.expanduser(job['pdk_root'])   # the PDK's magicrc reads the tech file from $PDK_ROOT
    env['PDK'] = job['tech']
    env.pop('MAGTYPE', None)
    return env


def klayout_env():
    env = dict(os.environ)
    env.pop('KLAYOUT_PATH', None)   # no autorun macros of other PDKs
    return env


def tool(job, name):
    t = (job.get('tools') or {}).get(name)
    if not t:
        raise SystemExit(result({'ok': False, 'error': name + ' not found'}))
    return t


# ---------------------------------------------------------------- device generators

def cmd_pcell(job):
    work = job['work']
    os.makedirs(work, exist_ok=True)
    jobs = job['jobs']
    done, errors = {}, {}
    magic_jobs = [j for j in jobs if j['gen'] == 'magic']
    kl_jobs = [j for j in jobs if j['gen'] == 'klayout']
    if magic_jobs:
        files = pdk_files(job)
        lines = ['proc icd_gen {lib type cellname params gdsfile} {',
                 '  set p [dict merge [${lib}::${type}_defaults] $params]',
                 '  catch {set p [${lib}::${type}_check $p]}',
                 '  cellname create $cellname',
                 '  load $cellname -silent',
                 '  units internal',
                 '  box values 0 0 0 0',
                 '  if {[catch {${lib}::${type}_draw $p} err]} { puts "##ICDERR $cellname $err"; return }',
                 '  select top cell',
                 '  set b [box values]',
                 '  gds write $gdsfile',
                 '  set um [cif scale out]',
                 '  puts "##ICDOK $cellname [lmap v [box values] {expr {$v * $um}}]"',
                 '}']
        lib = 'sky130' if job['tech'].startswith('sky130') else 'sg13g2'
        for j in magic_jobs:
            params = ' '.join('%s %s' % (k, v) for k, v in j['params'].items())
            lines.append('icd_gen %s %s %s {%s} %s' % (lib, j['type'], j['cell'], params, tcl(j['gds'])))
        lines.append('quit -noprompt')
        script = os.path.join(work, 'pcell_magic.tcl')
        open(script, 'w').write('\n'.join(lines) + '\n')
        rc, out = run([tool(job, 'magic'), '-dnull', '-noconsole', '-rcfile', files['magicrc'], script], cwd=work,
                      env=magic_env(job), timeout=600, echo=False)
        for m in re.finditer(r'^##ICDOK (\S+) (.*)$', out, re.M):
            done[m.group(1)] = [float(x) for x in m.group(2).split()]
        for m in re.finditer(r'^##ICDERR (\S+) (.*)$', out, re.M):
            errors[m.group(1)] = m.group(2)
        if rc != 0 and not done:
            errors['*'] = out[-2000:]
    if kl_jobs:
        files = pdk_files(job)
        jf = os.path.join(work, 'pcell_jobs.json')
        json.dump(kl_jobs, open(jf, 'w'))
        rc, out = run([tool(job, 'klayout'), '-b', '-r', os.path.join(KL, 'pcell_ihp.py'), '-rd', 'jobs=' + jf,
                       '-rd', 'pdk=' + files['pdk_dir']], cwd=work, env=klayout_env(), timeout=600, echo=False)
        for m in re.finditer(r'^##ICDOK (\S+) (.*)$', out, re.M):
            done[m.group(1)] = [float(x) for x in m.group(2).split()]
        for m in re.finditer(r'^##ICDERR (\S+) (.*)$', out, re.M):
            errors[m.group(1)] = m.group(2)
        if rc != 0 and not done:
            errors['*'] = out[-2000:]
    for j in jobs:
        if j['cell'] in done and not os.path.isfile(j['gds']):
            errors[j['cell']] = 'no GDS written'
            done.pop(j['cell'])
    result({'ok': not errors, 'done': done, 'errors': errors})


# ---------------------------------------------------------------- DRC

def cmd_drc(job):
    work, gds, top = job['work'], job['gds'], job['top']
    os.makedirs(work, exist_ok=True)
    files = pdk_files(job)
    engines = job.get('engines') or ['klayout']
    thr = str(job.get('threads', 4))
    summary = {'ok': True, 'engines': {}}
    logf = os.path.join(work, 'drc.log')
    open(logf, 'w').close()
    if 'klayout' in engines:
        lyrdb = os.path.join(work, 'drc_klayout.lyrdb')
        if os.path.exists(lyrdb):
            os.remove(lyrdb)
        if job['tech'].startswith('sky130'):
            # the deck's sections default to off: switch them on explicitly
            args = ['-rd', 'input=' + gds, '-rd', 'top_cell=' + top, '-rd', 'report=' + lyrdb, '-rd', 'feol=true',
                    '-rd', 'beol=true', '-rd', 'offgrid=true', '-rd', 'floating_met=false', '-rd', 'seal=false', '-rd', 'thr=' + thr]
        else:
            args = ['-rd', 'input=' + gds, '-rd', 'topcell=' + top, '-rd', 'report=' + lyrdb, '-rd', 'log=' + os.path.join(work, 'drc_klayout.log'),
                    '-rd', 'run_mode=' + job.get('run_mode', 'deep'), '-rd', 'threads=' + thr]
        log('KLayout DRC: ' + os.path.basename(files['drc_deck']))
        rc, _ = run([tool(job, 'klayout'), '-b', '-r', files['drc_deck']] + args, cwd=work, env=klayout_env(), logfile=logf)
        if rc != 0 or not os.path.isfile(lyrdb):
            summary['ok'] = False
            summary['engines']['klayout'] = {'error': 'KLayout DRC did not finish (exit code %s)' % rc}
        else:
            mj = os.path.join(work, 'drc_klayout.json')
            run([tool(job, 'klayout'), '-b', '-r', os.path.join(KL, 'lyrdb2json.py'), '-rd', 'rdb=' + lyrdb, '-rd', 'out=' + mj,
                 '-rd', 'engine=klayout'], cwd=work, env=klayout_env(), echo=False)
            d = json.load(open(mj)) if os.path.isfile(mj) else {'total': -1, 'rules': []}
            summary['engines']['klayout'] = {'total': d['total'], 'json': mj, 'lyrdb': lyrdb}
    if 'magic' in engines and os.path.isfile(files['magicrc']):
        rpt = os.path.join(work, 'drc_magic.txt')
        script = os.path.join(work, 'drc_magic.tcl')
        open(script, 'w').write('\n'.join([
            'gds read %s' % tcl(gds), 'load %s' % tcl(top), 'select top cell', 'drc euclidean on', 'drc style drc(full)',
            'drc check', 'drc catchup', 'set um [cif scale out]', 'set total 0', 'set fh [open %s w]' % tcl(rpt),
            'foreach {why boxes} [drc listall why] {',
            '  incr total [llength $boxes]',
            '  puts $fh "##RULE [llength $boxes] $why"',
            '  foreach b [lrange $boxes 0 499] { puts $fh [format "%.4f %.4f %.4f %.4f" {*}[lmap v $b {expr {$v * $um}}]] }',
            '}', 'close $fh', 'puts "##ICD-DRC-TOTAL $total"', 'quit -noprompt', '']))
        log('Magic DRC: drc(full)')
        rc, out = run([tool(job, 'magic'), '-dnull', '-noconsole', '-rcfile', files['magicrc'], script], cwd=work,
                      env=magic_env(job), logfile=logf, echo=False)
        tot = re.findall(r'^##ICD-DRC-TOTAL (\d+)', out, re.M)
        if rc != 0 or not tot:
            summary['ok'] = False
            summary['engines']['magic'] = {'error': 'Magic DRC did not finish (exit code %s)' % rc}
        else:
            rules, cur = [], None
            for line in open(rpt):
                m = re.match(r'^##RULE (\d+) (.*)$', line)
                if m:
                    cur = {'name': m.group(2).strip(), 'desc': '', 'count': int(m.group(1)), 'items': []}
                    rules.append(cur)
                elif cur is not None and line.strip():
                    x1, y1, x2, y2 = map(float, line.split())
                    cur['items'].append({'t': 'box', 'c': [[x1, y1], [x2, y2]]})
            mj = os.path.join(work, 'drc_magic.json')
            json.dump({'engine': 'magic', 'total': int(tot[-1]), 'rules': rules}, open(mj, 'w'))
            summary['engines']['magic'] = {'total': int(tot[-1]), 'json': mj}
            log('Magic DRC: %d' % int(tot[-1]))
    result(summary)


# ---------------------------------------------------------------- LVS

def magic_extract(job, work, gds, top, out, lvs=True, parasitics='none'):
    files = pdk_files(job)
    script = os.path.join(work, 'extract.tcl')
    cap = parasitics == 'c'
    lines = ['gds read %s' % tcl(gds), 'load %s' % tcl(top), 'select top cell', 'extract do local']
    if lvs or not cap:
        lines += ['extract no capacitance', 'extract no coupling']
    else:
        lines += ['extract do capacitance', 'extract do coupling']
    lines += ['extract no resistance', 'extract no adjust']
    if lvs:
        # no joining of nets by label name: an open net must show up as an LVS error
        lines.append('extract unique')
    lines += ['extract all']
    if not lvs:
        # the extraction's warnings with their text and place (feedback entries, magic_warnings)
        lines.append('feedback save %s' % tcl(os.path.join(work, 'magic_feedback.tcl')))
    # the LVS settings (hierarchy, µm W/L, the top cell as a subcircuit); for simulation also the capacitances
    lines.append('ext2spice lvs')
    if not lvs and cap:
        lines.append('ext2spice cthresh 0')
    lines += ['ext2spice -o %s %s' % (tcl(out), tcl(top + '.ext')), 'quit -noprompt', '']
    open(script, 'w').write('\n'.join(lines))
    if os.path.exists(out):
        os.remove(out)
    rc, txt = run([tool(job, 'magic'), '-dnull', '-noconsole', '-rcfile', files['magicrc'], script], cwd=work,
                  env=magic_env(job), logfile=os.path.join(work, 'extract.log'), echo=False)
    warn = re.findall(r'^Total of (\d+) warnings', txt, re.M)
    return rc == 0 and os.path.isfile(out), (int(warn[-1]) if warn else 0), txt


def cmd_lvs(job):
    work, gds, top, sch = job['work'], job['gds'], job['top'], job['netlist']
    os.makedirs(work, exist_ok=True)
    files = pdk_files(job)
    if job['tech'].startswith('sky130'):
        ext = os.path.join(work, top + '_extracted.spice')
        log('Magic: extracting %s' % top)
        ok, nwarn, txt = magic_extract(job, work, gds, top, ext, lvs=True)
        if not ok:
            return result({'ok': False, 'error': 'Magic extraction failed', 'log': txt[-3000:]})
        rpt, js = os.path.join(work, 'lvs.rpt'), os.path.join(work, 'lvs.json')
        for f in (rpt, js):
            if os.path.exists(f):
                os.remove(f)
        nscript = os.path.join(work, 'lvs.tcl')
        lines = ['set layout [readnet spice %s]' % tcl(ext)]
        extra = job.get('extra_spice') or []
        if extra:
            # standard-cell netlists first, then the schematic (which calls them)
            lines.append('set source [readnet spice %s]' % tcl(extra[0]))
            for x in extra[1:]:
                lines.append('readnet spice %s $source' % tcl(x))
            lines.append('readnet spice %s $source' % tcl(sch))
        else:
            lines.append('set source [readnet spice %s]' % tcl(sch))
        lines.append('lvs "$layout %s" "$source %s" %s %s -json' % (top, top, tcl(files['netgen_setup']), tcl(rpt)))
        open(nscript, 'w').write('\n'.join(lines) + '\n')
        log('netgen: layout vs. schematic')
        rc, out = run([tool(job, 'netgen'), '-batch', 'source', nscript], cwd=work, logfile=os.path.join(work, 'netgen.log'))
        if not os.path.isfile(rpt):
            return result({'ok': False, 'error': 'netgen did not finish (exit %s)' % rc})
        text = open(rpt, errors='replace').read()
        final = re.findall(r'^Final result:\s*(.*)$', text, re.M)
        verdict = final[-1].strip() if final else 'no result'
        details = {'badnets': 0, 'baddevices': 0, 'pins': 0}
        try:
            circuits = json.load(open(js))
            c = ([x for x in circuits if x.get('name') == [top, top]] or circuits[-1:])[-1]
            details['badnets'] = len(c.get('badnets', []))
            details['baddevices'] = len(c.get('badelements', []))
            pins = c.get('pins') or [[], []]
            details['pins'] = sum(1 for a, b in zip(*pins) if '(no matching pin)' in (a, b))
            devs = c.get('devices') or [[], []]
            details['layout_devices'] = sum(n for _, n in devs[0]) if devs else 0
            details['schematic_devices'] = sum(n for _, n in devs[1]) if len(devs) > 1 else 0
        except (OSError, ValueError, KeyError, IndexError, TypeError):
            pass
        # netgen leaves pins that connect to nothing out of lvs.json but lists them as "(no matching pin)"
        details['pins'] = max(details['pins'], len(re.findall(r'\(no matching pin\)', text)))
        prop = 'Property errors were found' in text
        match = verdict.startswith('Circuits match') and not prop and details['badnets'] == 0 and details['baddevices'] == 0 and details['pins'] == 0
        return result({'ok': True, 'match': match, 'verdict': verdict + (' (property errors)' if prop else ''), 'details': details,
                       'report': rpt, 'extracted': ext, 'extract_warnings': nwarn})
    # IHP: the PDK's KLayout LVS deck, through ICDesigner's wrapper (top-level net names, interchangeable terminals)
    lvsdb = os.path.join(work, top + '.lvsdb')
    ext = os.path.join(work, top + '_extracted.cir')
    labels = os.path.join(work, 'top_labels.json')
    for f in (lvsdb, ext, labels):
        if os.path.exists(f):
            os.remove(f)
    # flag_missing_ports (strict port mode) needs a newer KLayout; pins are checked from the lvsdb instead
    args = [tool(job, 'klayout'), '-b', '-r', ihp_lvs_deck(job, work), '-rd', 'input=' + gds, '-rd', 'topcell=' + top, '-rd', 'schematic=' + sch,
            '-rd', 'report=' + lvsdb, '-rd', 'target_netlist=' + ext, '-rd', 'log=' + os.path.join(work, 'lvs_klayout.log'),
            '-rd', 'run_mode=' + job.get('run_mode', 'flat'), '-rd', 'top_lvl_pins=true', '-rd', 'disable_tap_extraction=true',
            '-rd', 'ignore_top_ports_mismatch=true', '-rd', 'icd_labels=' + labels]
    log('KLayout LVS: sg13g2.lvs')
    rc, out = run(args, cwd=work, env=klayout_env(), logfile=os.path.join(work, 'lvs.log'))
    if not os.path.isfile(lvsdb):
        return result({'ok': False, 'error': 'KLayout LVS did not finish (exit %s)' % rc, 'log': out[-3000:]})
    sj = os.path.join(work, 'lvs.json')
    pj = os.path.join(work, 'schematic_ports.json')
    json.dump(subckt_ports(sch, top) or [], open(pj, 'w'))
    run([tool(job, 'klayout'), '-b', '-r', os.path.join(KL, 'lvsdb2json.py'), '-rd', 'lvsdb=' + lvsdb, '-rd', 'out=' + sj, '-rd', 'top=' + top,
         '-rd', 'ports=' + pj], cwd=work, env=klayout_env(), echo=False)
    s = json.load(open(sj)) if os.path.isfile(sj) else {'match': False, 'circuits': []}
    warnings = list(s.get('warnings') or [])
    try:
        for u in json.load(open(labels)).get('unplaced', []):
            warnings.append('layout label %s at (%g, %g) on %s: on no shape, names no net' % (u['label'], u['x'], u['y'], u['layer']))
    except (OSError, ValueError):
        warnings.append('the top-level net names of %s were not checked (no label record from the LVS run)' % top)
    for w in warnings:
        log('warning: ' + w)
    verdict = 'Netlists match' if s['match'] else "Netlists don't match"
    result({'ok': True, 'match': s['match'], 'verdict': verdict, 'details': s, 'report': lvsdb, 'extracted': ext, 'pin_warnings': warnings})


def ihp_lvs_deck(job, work):
    """IHP: a wrapper deck in work that runs icd_lvs_hooks.lvs and then the PDK's sg13g2.lvs unchanged (KLayout's
    '%include' keeps the PDK deck's own relative includes). Returns its path."""
    deck = os.path.join(work, 'icd_sg13g2.lvs')
    open(deck, 'w').write('# ICDesigner: the PDK LVS deck with ICDesigner\'s hooks (flow/klayout/icd_lvs_hooks.lvs)\n'
                          '# %%include %s\n# %%include %s\n' % (os.path.join(KL, 'icd_lvs_hooks.lvs'), pdk_files(job)['lvs_deck']))
    return deck


# ---------------------------------------------------------------- extraction for simulation

# Poly resistors (rsil, rppd, rhigh) drawn by the PDK PCell, as sg13g2.lvs measures them (custom_extractor.lvs,
# calc_res_params): l = the shortest body edge that meets a contact edge, plus w when the resistor is bent.
# The PCell's l is the length of one leg (the model: leff = (b+1) l + (2 w/kappa + ps) b). Straight: l. Bent with one
# bend, or with ps >= 0.4 um: the inner edge of the first leg is l, so the deck reports l + w. Three or more legs and
# ps < 0.4 um (Sal_c + Sal_d): the PCell moves the contacts out of the body by c = w + 0.2 um and shortens every leg by
# r = GridFix(2c / (b+1)) + 5 nm (GridFix: down to the 5 nm grid), so the first leg's inner edge is l - r + c and the
# deck reports l - r + c + w. Lengths in um. Same rule as ihpResLvsL in src/shared/tech.js.
IHP_RES_PS = 0.18


def _ihp_res_push(w, b, ps):
    """(contact push c, leg shortening r) in um of a bent IHP poly resistor; (0, 0) when the contacts stay in the body."""
    if b < 2 or ps >= 0.4 - 1e-9:
        return 0.0, 0.0
    c = w + 0.2
    return c, int((2 * c / (b + 1)) * 200 + 0.001) * 0.005 + 0.005


def ihp_res_lvs_l(w, l, b, ps=IHP_RES_PS):
    """Length (um) that sg13g2.lvs extracts from a PCell resistor of leg length l, width w, b bends, poly space ps."""
    if b <= 0:
        return l
    c, r = _ihp_res_push(w, b, ps)
    return round(l - r + c + w, 6)


def ihp_res_pcell_l(w, l_lvs, b, ps=IHP_RES_PS):
    """Inverse of ihp_res_lvs_l: the PCell's leg length (um) of a resistor that the deck extracted with l_lvs."""
    if b <= 0:
        return l_lvs
    c, r = _ihp_res_push(w, b, ps)
    return round(l_lvs - w - c + r, 6)


IHP_MODELS = re.compile(r'^(sg13_\w+|rsil|rppd|rhigh|cap_cmim|cap_rfcmim|npn13g2\w*|pnpmpa|rfcmim|dantenna|dpantenna)$', re.I)
# the spiral inductors of sg13g2.lvs (class "inductor" is the PCell inductor2): no compact model in the PDK
IHP_INDUCTORS = re.compile(r'^(inductor|inductor2|inductor3)$', re.I)
IHP_KEEP = {'w', 'l', 'ng', 'm', 'as', 'ad', 'ps', 'pd', 'b', 'nx', 'rfmode', 'mf'}


def gds_texts(path, cell):
    """Strings of the text elements of one cell of a GDS file (that cell only, not its subcells); None if the
    file cannot be read or has no such cell."""
    try:
        data = open(path, 'rb').read()
    except OSError:
        return None
    texts, cur, in_text, found, pos = set(), None, False, False, 0
    while pos + 4 <= len(data):
        n, rt = int.from_bytes(data[pos:pos + 2], 'big'), data[pos + 2]
        if n < 4:
            break
        body = data[pos + 4:pos + n]
        if rt == 0x06:      # STRNAME
            cur = body.rstrip(b'\0').decode('latin-1')
            found = found or cur == cell
        elif rt == 0x07:    # ENDSTR
            cur = None
        elif rt == 0x0C:    # TEXT
            in_text = True
        elif rt == 0x11:    # ENDEL
            in_text = False
        elif rt == 0x19 and in_text and cur == cell:   # STRING
            st = body.rstrip(b'\0').decode('latin-1')
            if not st.startswith('icd~'):             # the flow's own marks (icd_gds_edit.py) are no labels
                texts.add(st)
        elif rt == 0x04:    # ENDLIB
            break
        pos += n
    return texts if found else None


def top_label_name(name, labels):
    """Name of a net of KLayout's flat extraction in terms of the top cell's labels, or None if no top-cell label
    names it. Flattening brings the labels of the subcells (the pin labels of standard cells) into the top cell, and
    KLayout joins the labels of one net with '|' ('A|B1|Q|count[4]') and makes a repeated name unique with '$<n>'
    ('D|X$1'); only the top cell's own labels name the block's ports."""
    m = re.match(r'^(.*?)(\$\d+)?$', name)
    base, suffix = m.group(1), m.group(2) or ''
    keep = []
    for p in base.split('|'):
        if p in labels and p not in keep:
            keep.append(p)
    return '|'.join(keep) + suffix if keep else None


def ihp_sim_netlist(src, dst, top=None, labels=None, netmap=None):
    """KLayout's extracted IHP netlist (M/R/C/Q elements) -> X calls of the PDK's model subcircuits.
    top, labels: the top cell and its own labels (gds_texts). Then the ports of the top subcircuit are the nets
    that top-cell labels name, under those names, and the nets named only by labels of subcells (the pin labels of
    standard cells, brought in by the flat extraction) are internal nodes. The extraction run names the top-level
    nets by the top cell's labels already (icd_lvs_hooks.lvs, by position); on a netlist with joined names this
    function goes by the names: a top-cell label that is the whole name of one net belongs to that net, not to a
    joined name that also holds it ('ck|q' next to 'ck': the sub-cell labels q and ck of a divider chain).
    Two ports of one name are refused (ValueError): they would short two nets in simulation. Bent poly resistors get
    the PCell's leg length back (the deck reports the length its own way, ihp_res_lvs_l).
    netmap: a dict that gets the netlist name of every net of the top subcircuit, keyed by KLayout's name ('$7', 'la').
    Returns the extracted inductor lines (L elements of the PDK inductors, which have no simulation model); they
    are left out of dst."""
    lines = []
    for l in open(src, errors='replace').read().splitlines():
        if l.startswith('+') and lines:
            lines[-1] += ' ' + l[1:].strip()
        else:
            lines.append(l)
    # the hook's keepers of black-box nets (icd_lvs_hooks.lvs, ICD_KEEP): their calls and their empty subcircuit go
    keep, skip = [], False
    for l in lines:
        t = l.split()
        if t and t[0].upper() == '.SUBCKT' and len(t) > 1 and t[1] == 'ICD_KEEP':
            skip = True
            continue
        if skip:
            skip = not (t and t[0].upper() == '.ENDS')
            continue
        if t and t[0][:1].upper() == 'X' and t[-1] == 'ICD_KEEP':
            continue
        keep.append(l)
    lines = keep
    out = []
    inductors = []
    rename = {}    # net names of the top subcircuit -> netlist names (with labels)

    def clean(n):
        # brackets stay: bus bits such as count[4] are the port names the symbol pins match (ngspice and Xyce take them)
        return re.sub(r'[^A-Za-z0-9_\[\]]', '_', n.replace('\\$', '$').replace('$', 'n'))

    in_top = [False]

    def net(n):
        v = rename.get(n.replace('\\$', '$')) or clean(n)
        if in_top[0] and netmap is not None:
            netmap[n.replace('\\$', '$')] = v
        return v

    for l in lines:
        t = l.split()
        if not t or l.startswith('*'):
            out.append(l)
            continue
        head = t[0][0].upper()
        if t[0].upper() == '.SUBCKT':
            rename = {}
            in_top[0] = top is not None and len(t) > 1 and t[1] == top
            if labels is not None and top is not None and len(t) > 1 and t[1] == top:
                names = [x.replace('\\$', '$') for x in t[2:]]
                base = lambda x: re.match(r'^(.*?)(\$\d+)?$', x).group(1)  # noqa: E731  ('vss$1': a second piece named vss)
                whole = {base(x) for x in names if base(x) in labels}
                ports, internal = [], []
                for x in names:
                    good = x if base(x) in labels else top_label_name(x, set(labels) - whole)
                    if good is not None:
                        rename[x] = clean(good)
                        ports.append(rename[x])
                    else:
                        internal.append(x)
                dup = sorted({p for p in ports if ports.count(p) > 1})
                if dup:
                    raise ValueError('the extracted subcircuit %s would have the port%s %s twice (two nets carry the same top-cell '
                                     'label): check the labels of %s' % (top, 's' if len(dup) > 1 else '', ', '.join(dup), top))
                used = set(ports)
                for x in internal:
                    n = clean(x)
                    while n in used:
                        n += '_i'
                    rename[x] = n
                    used.add(n)
                out.append(' '.join(t[:2] + ports))
                if netmap is not None:
                    netmap.update(rename)
            else:
                out.append(' '.join(t[:2] + [net(x) for x in t[2:]]))
            continue
        if t[0].upper() == '.ENDS':
            rename = {}
            in_top[0] = False
        if head == 'L' and any(IHP_INDUCTORS.match(x) for x in t[1:]):
            inductors.append(l.strip())
            continue
        if head in 'MRCQD':
            # nodes up to the model name
            k = next((i for i in range(1, len(t)) if IHP_MODELS.match(t[i])), None)
            if k is None:
                out.append(l)
                continue
            params = [p.lower() for p in t[k + 1:] if '=' in p and p.split('=')[0].lower() in IHP_KEEP]
            # ng=1 is the model's default: a single-finger device keeps its line (the hook gives the MOS class an NG
            # parameter when it merges the fingers of another device, icd_lvs_hooks.lvs)
            params = [p for p in params if not (p.startswith('ng=') and spice_num(p[3:]) == 1)]
            if IHP_MOS.match(t[k]):
                # KLayout writes a MOSFET's terminals in its class's order S G D B, the PDK subcircuit reads d g s b: the
                # first node is the model's drain, so KLayout's AS/PS (of its S, the first node) are the model's ad/pd
                swap = {'as': 'ad', 'ad': 'as', 'ps': 'pd', 'pd': 'ps'}
                params = [swap[p.split('=')[0]] + '=' + p.split('=', 1)[1] if p.split('=')[0] in swap else p for p in params]
            if t[k].lower() in ('rsil', 'rppd', 'rhigh'):
                params = ihp_res_params(params)
            out.append('X%s %s %s %s' % (net(t[0]), ' '.join(net(x) for x in t[1:k]), t[k], ' '.join(params)))
            continue
        if head == 'X':
            out.append(' '.join([net(t[0])] + [net(x) for x in t[1:-1]] + [t[-1]]))
            continue
        out.append(l)
    open(dst, 'w').write('\n'.join(out) + '\n')
    return inductors


def ihp_res_params(params):
    """Parameters ('w=1u', 'l=24.895u', 'ps=0.18u', 'b=7', ...) of an extracted poly resistor with l as the PCell's
    leg length (what the model takes) instead of the deck's length."""
    kv = dict(p.split('=', 1) for p in params)
    w, l, ps, b = (spice_num(kv.get(k, '')) for k in ('w', 'l', 'ps', 'b'))
    if None in (w, l) or not b:
        return params
    lp = ihp_res_pcell_l(w * 1e6, l * 1e6, int(round(b)), IHP_RES_PS if ps is None else ps * 1e6)
    return ['l=%gu' % lp if p.startswith('l=') else p for p in params]


def prefix_subckts(path, top, prefix):
    """Rename the subcircuits of an extracted netlist except the top one (no clashes with other netlists)."""
    # one element per line: ext2spice wraps long lines with '+' continuations
    text = re.sub(r'\n\+\s*', ' ', open(path, errors='replace').read())
    names = set(re.findall(r'^\.subckt\s+(\S+)', text, re.M | re.I)) - {top}
    for n in sorted(names, key=len, reverse=True):
        text = re.sub(r'(?im)^(\.subckt\s+)%s(\s)' % re.escape(n), r'\g<1>%s%s\2' % (prefix, n), text)
        text = re.sub(r'(?im)^(\.ends\s+)%s\s*$' % re.escape(n), r'\g<1>%s%s' % (prefix, n), text)
        text = re.sub(r'(?im)^(X\S*\s.*\s)%s\s*$' % re.escape(n), r'\g<1>%s%s' % (prefix, n), text)
    open(path, 'w').write(text)


def subckt_ports(path, top):
    text = open(path, errors='replace').read().replace('\n+', ' ')
    # [ \t]: a subcircuit without ports must not take the next line as its port list
    m = re.search(r'^\.subckt[ \t]+%s(?:[ \t]+([^\n]*))?$' % re.escape(top), text, re.M | re.I)
    if not m:
        return None
    return [p for p in (m.group(1) or '').split() if '=' not in p]


# KLayout class names of the spiral inductors (inductor2 is class "inductor") and their terminals in the order the
# deck writes them: role LA, LB, LC (centre tap), SUB
IHP_IND_CLASSES = ('inductor', 'inductor3')
# names of substrate terminals and ports
SUB_TERMS = re.compile(r'^(sub|b|bulk|substrate|\w+_sub)$', re.I)
# device classes Magic's tech file does not extract as KLayout does (the MOS varactor: two half devices with gate and
# well only, as Verilog-A "N" lines): with parasitic capacitance they are kept from KLayout's extraction
MAGIC_KEEP_CLASSES = ('sg13_hv_svaricap',)
# names of model pins for the terminals of an inductor (lower case), when no label of the inductor's cell decides
IND_PIN_ROLES = {'la': 'LA', 'lb': 'LB', 'lc': 'LC', 'ct': 'LC', 'sub': 'SUB', 'substrate': 'SUB', 'bulk': 'SUB', 'b': 'SUB'}
# GDS metal layer -> Magic layer (ihp-sg13g2.tech)
MAGIC_METALS = {(8, 0): 'metal1', (10, 0): 'metal2', (30, 0): 'metal3', (50, 0): 'metal4', (67, 0): 'metal5',
                (126, 0): 'metal6', (134, 0): 'metal7'}


def _ihp_metal(name, l):
    # a metal as sg13g2.lvs connects it: drawn and fill, without slits (x/24) and metal-resistor marks (x/29)
    return {'name': name, 'layers': [[l, 0], [l, 22]], 'minus': [[l, 24], [l, 29]], 'draw': [l, 0], 'text': [l, 25]}


# The conductors of a black-box cell (icd_gds_edit.py, "stack"): the metals, vias and contacts with the connectivity of
# sg13g2.lvs (general_connections.lvs: Cont-Metal1-Via1-...-TopVia2-TopMetal2; a TopVia1 on MIM, 36/0, is the top
# plate's via and joins no Metal5). One deliberate difference: the coil metal inside IND (27/0), which the deck takes
# out of TopMetal1/2 for its inductor device, is a conductor here, because a black box replaces the whole cell and
# wiring on a coil touches that metal on silicon. The device layers (poly, active, well) end the conductors: a pin is
# always on a metal, so wiring of the layout around that touches them is refused.
IHP_BB_STACK = {
    'conductors': [{'name': 'Cont', 'layers': [[6, 0]], 'draw': [6, 0]}, _ihp_metal('Metal1', 8),
                   {'name': 'Via1', 'layers': [[19, 0]], 'draw': [19, 0]}, _ihp_metal('Metal2', 10),
                   {'name': 'Via2', 'layers': [[29, 0]], 'draw': [29, 0]}, _ihp_metal('Metal3', 30),
                   {'name': 'Via3', 'layers': [[49, 0]], 'draw': [49, 0]}, _ihp_metal('Metal4', 50),
                   {'name': 'Via4', 'layers': [[66, 0]], 'draw': [66, 0]}, _ihp_metal('Metal5', 67),
                   {'name': 'TopVia1', 'layers': [[125, 0]], 'minus': [[36, 0]], 'draw': [125, 0]}, _ihp_metal('TopMetal1', 126),
                   {'name': 'TopVia2', 'layers': [[133, 0]], 'draw': [133, 0]}, _ihp_metal('TopMetal2', 134)],
    'connect': [['Cont', 'Metal1'], ['Metal1', 'Via1'], ['Via1', 'Metal2'], ['Metal2', 'Via2'], ['Via2', 'Metal3'],
                ['Metal3', 'Via3'], ['Via3', 'Metal4'], ['Metal4', 'Via4'], ['Via4', 'Metal5'], ['Metal5', 'TopVia1'],
                ['TopVia1', 'TopMetal1'], ['TopMetal1', 'TopVia2'], ['TopVia2', 'TopMetal2']],
    'devices': [{'name': 'GatPoly', 'layers': [[5, 0], [5, 22]]}, {'name': 'Activ', 'layers': [[1, 0], [1, 22]]},
                {'name': 'NWell', 'layers': [[31, 0]]}],
    'device_pairs': [['GatPoly', 'GatPoly'], ['Activ', 'Activ'], ['NWell', 'NWell'], ['Cont', 'GatPoly'], ['Cont', 'Activ'],
                     ['GatPoly', 'Cont'], ['Activ', 'Cont']],
}


def ind_role(cls, tname, pos):
    """Role (LA, LB, LC, SUB) of terminal tname (position pos in the class's terminal list) of a KLayout inductor class."""
    t = tname.lower()
    if t in ('sub', 'b', 'bulk', 'substrate') or t.endswith('_sub'):
        return 'SUB'
    if cls.lower() == 'inductor3':
        return ['LA', 'LC', 'LB', 'SUB'][min(pos, 3)]
    return ['LA', 'LB', 'SUB'][min(pos, 2)]


def ind_pin_map(dev, pins):
    """{model pin: terminal name} for an inductor device of the device record (icd_lvs_hooks.lvs) and the ports of the
    model subcircuit. A pin goes to the terminal whose net carries a label of that name in the cell the inductor was
    drawn in (the cell's layout pins, which name the EM ports the model was fitted to); otherwise by its name (la, lb,
    ct/lc, sub). Raises ValueError naming the pin that maps to nothing or to two terminals. Pure."""
    terms = list(dev['terminals'].keys())
    labels = ((dev.get('drawn_in') or {}).get('labels')) or {}
    role = {ind_role(dev['class'], t, k): t for k, t in enumerate(terms)}
    out = {}
    for p in pins:
        hit = [t for t in terms if any(x.lower() == p.lower() for x in labels.get(t, []))]
        if len(hit) > 1:
            raise ValueError('model pin %s: the label %s is on %d terminals of the inductor (%s)' % (p, p, len(hit), ', '.join(hit)))
        if not hit and IND_PIN_ROLES.get(p.lower()) in role:
            hit = [role[IND_PIN_ROLES[p.lower()]]]
        if not hit:
            raise ValueError('model pin %s matches no terminal of the inductor: name it after a layout pin of the cell on one of '
                             'the inductor\'s terminals, or la, lb, ct, sub' % p)
        out[p] = hit[0]
    return out


def model_block(path, prefix):
    """(text, {old subcircuit name: new name}) of a model netlist file with every subcircuit renamed prefix + name
    (definitions, ends and X references), so it cannot clash with the extracted netlist. One element per line."""
    text = re.sub(r'\n\+\s*', ' ', open(path, errors='replace').read())
    names = sorted(set(re.findall(r'^\.subckt\s+(\S+)', text, re.M | re.I)), key=len, reverse=True)
    ren = {n: prefix + n for n in names}
    out = []
    for l in text.splitlines():
        t = l.split()
        if t and t[0].lower() in ('.subckt', '.ends') and len(t) > 1 and t[1] in ren:
            t[1] = ren[t[1]]
            l = ' '.join(t)
        elif t and t[0][:1].upper() == 'X':
            pos = [k for k, x in enumerate(t) if '=' not in x]
            if len(pos) > 1 and t[pos[-1]] in ren:
                t[pos[-1]] = ren[t[pos[-1]]]
                l = ' '.join(t)
        elif t and t[0].lower() in ('.end', '.control', '.endc'):
            continue
        out.append(l)
    return '\n'.join(out).strip() + '\n', ren


def safe_name(s):
    return re.sub(r'[^A-Za-z0-9_]', '_', str(s))


def substrate_net(rec):
    """KLayout's substrate net in a device record: the net most bulk terminals of NMOS devices are on, else the most
    common net of the substrate terminals of other devices (inductors, varactor), else None. Ties: the smaller name."""
    count = {}
    for pick in ('nmos', 'other'):
        for d in rec.get('devices') or []:
            nm = re.match(r'^sg13_(lv|hv)_nmos$', d['class'], re.I)
            for tname, tr in d['terminals'].items():
                if not tr:
                    continue
                if (pick == 'nmos' and nm and tname.upper() == 'B') or (pick == 'other' and not nm and SUB_TERMS.match(tname)):
                    count[tr['net']] = count.get(tr['net'], 0) + 1
        if count:
            return sorted(count.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
    return None


def bb_place_text(pl):
    """'black box <cell> (placement <k> at (x, y) um[, mirrored][, rotated by a deg])' for a placement of touches"""
    how = (', mirrored' if pl.get('mirror') else '') + (', rotated by %g deg' % pl['angle'] if pl.get('angle') else '')
    return 'black box %s (placement %d at (%g, %g) um%s)' % (pl['cell'], pl['k'], pl['x'], pl['y'], how)


def bb_touch_text(t, pl, view=''):
    """The refusal text of one touch of a black box (icd_gds_edit.py: a probe judged by bb_touch_refusals, or one of
    its own refusals). Facts a user can find: cell, placement, layer, position in um."""
    where = '%s at (%g, %g) um' % (t['layer'], t['at'][0], t['at'][1])
    on = '/'.join(t.get('on') or []) or '?'
    pins = t.get('pins') or []
    kind = t.get('kind', 'probe')
    head = bb_place_text(pl)
    if kind == 'device':
        return ('%s: the layout around it on %s touches the black box\'s %s, a device layer that no pin of the black box '
                'is on, so its model%s has no terminal for that connection' % (head, where, on, ' (%s view)' % view if view else ''))
    if kind == 'overlap':
        return ('%s: its %s touches the %s of black box %s (placement %d) at (%g, %g) um outside what the extraction keeps '
                'of either (pin shapes, conductors with one pin), so neither model has a terminal for that connection'
                % (head, t['layer'], on, t.get('other_cell', '?'), t.get('other', -1), t['at'][0], t['at'][1]))
    def cond(ps):
        return ('the conductor of pin %s' % ps[0] if len(ps) == 1 else 'the conductor of the pins %s' % ', '.join(ps)) if ps \
            else 'a conductor without a pin'
    if kind == 'via':
        joins = [cond(ps) for ps in t.get('others') or []] + ['the %s of the layout around it' % d for d in t.get('below') or []]
        return ('%s: a via of the layout around it on %s, with no metal of that layout on it, joins %s (%s) to %s; the model has '
                'no terminal for that connection' % (head, where, cond(pins), on, ' and '.join(joins) or '?'))
    if kind == 'kept':
        return ('%s: the wiring on %s touches the conductor of pin %s (%s), but the LVS deck does not connect it there, so the '
                'extraction would leave it open; check the layers at that point' % (head, where, pins[0], on))
    if not pins:
        return ('%s: the wiring on %s touches a conductor inside the black box (%s) that has no pin, so its model%s has no '
                'terminal for it; connect the wiring through a pin, or give that conductor a pin in the layout of %s'
                % (head, where, on, ' (%s view)' % view if view else '', pl['cell']))
    return ('%s: the wiring on %s touches the conductor of the pins %s (%s) away from their pin shapes; these pins are one '
            'piece of metal, so it is not known which terminal of the model the wiring connects to; land the wire on a '
            'pin shape or extend the pin' % (head, where, ', '.join(pins), on))


def bb_touch_refusals(touches, rec, views=None):
    """The touches of the black boxes that the extraction refuses, as texts: icd_gds_edit.py's own refusals (device
    layers, vias with no metal around them, two placements touching) and its probes judged by the nets of the KLayout
    run (rec['marks']). A probe sits on wiring that touches conductor K of placement k; P(K) its pins. Allowed: the
    probe's net is the net of a pin of P(K) at its pin shape (the wiring is connected through that pin; for a K with one
    pin, which the copy keeps whole, every touch is). Refused: P(K) empty (rule 3: no terminal) or several pins and the
    net on none of their pin shapes (rule 4: not known which). Deterministic: placements, then probes in file order.
    views: {cell: view name}. O(probes + pins)."""
    if not touches:
        return []
    views = views or {}
    rm = rec.get('marks') or {}
    pls = {p['k']: p for p in touches.get('placements') or []}
    out = []
    for t in touches.get('refusals') or []:
        out.append(bb_touch_text(t, pls[t['k']], views.get(t['cell'], '')))
    for t in touches.get('probes') or []:
        pl = pls[t['k']]
        r = rm.get(t['mark'])
        pin_cl = {rm['icd~bb%d~%s' % (t['k'], p)]['cluster'] for p in t['pins'] if rm.get('icd~bb%d~%s' % (t['k'], p))}
        if r is not None and r.get('cluster') in pin_cl:
            continue
        # (no net at a probe is not expected: refused rather than left open)
        out.append(bb_touch_text(dict(t, kind='kept' if t['kept'] else 'probe'), pl, views.get(t['cell'], '')))
    return out


def bb_open_pins(rec, marks, touches=None):
    """Warnings for the black-box pins that connect to nothing in the layout around them: the KLayout net at the pin's
    mark carries no device terminal, no pin of another black box or of another pin of the same one (any placement),
    and no top-cell label (port). The call keeps such a pin on a node of its own, so the model terminal is open in the
    netlist; an unused pin can be intended, so this is a warning. Wiring capacitors and Magic's float ties are no
    connection (the check reads KLayout's device record). A substrate port without a layout pin has no mark and keeps
    its substrate net. One warning per pin (placement, then the pin order of the cell's abstract). O(devices + marks)."""
    rm = rec.get('marks') or {}
    used = {}
    for d in rec.get('devices') or []:
        for tr in (d.get('terminals') or {}).values():
            if tr:
                used[tr['cluster']] = used.get(tr['cluster'], 0) + 1
    pins = {}            # cluster -> number of distinct black-box pins (placement, pin) on it
    seen = set()
    for mk in marks or []:
        r = rm.get(mk['mark'])
        if r and (mk['k'], mk['pin']) not in seen:
            seen.add((mk['k'], mk['pin']))
            pins[r['cluster']] = pins.get(r['cluster'], 0) + 1
    pls = {p['k']: p for p in (touches or {}).get('placements') or []}
    out, done = [], set()
    for mk in marks or []:
        if (mk['k'], mk['pin']) in done:
            continue
        done.add((mk['k'], mk['pin']))
        r = rm.get(mk['mark'])
        net = (r or {}).get('net') or ''
        labelled = bool(net) and not net.startswith('$') and not net.startswith('icd_open')
        if r and (used.get(r['cluster']) or pins.get(r['cluster'], 0) > 1 or labelled):
            continue
        pl = pls.get(mk['k'])
        head = bb_place_text(pl) if pl else 'black box %s (placement %d)' % (mk['cell'], mk['k'])
        out.append('%s: pin %s at (%g, %g) um connects to nothing in the layout around it (its net has no device, no other '
                   'black-box pin and no port or label), so this terminal of the model is left unconnected in the netlist'
                   % (head, mk['pin'], mk['x'], mk['y']))
    return out


def bb_refusal_error(texts, limit=6):
    """One error text for the refused touches of black boxes"""
    more = len(texts) - limit
    return ('wiring touches black-box conductors where the model has no terminal (%d place%s): %s%s'
            % (len(texts), '' if len(texts) == 1 else 's', '; '.join(texts[:limit]), '; and %d more' % more if more > 0 else ''))


def bb_calls(job, top, rec, term_node, mark_node, marks, sub_node=None, touches=None):
    """The black-box calls of an extraction: ([X lines], model text, [refusals]).
    rec: the device record of the KLayout run; term_node(device index, terminal name) and mark_node(mark) -> the node
    name in the netlist written (KLayout's or Magic's); marks: icd_gds_edit.py's marks (cell black boxes). An inductor device becomes a call of the model of the cell it was drawn in
    (job['inductor_models'][cell]: { file, subckt, pins, cell, view }); a placement of a black-box cell
    (job['blackboxes'][cell]) a call of the view it is bound to, its pins found by the marks. touches: icd_gds_edit.py's
    touches of the black boxes' conductors; a touch the rules refuse (bb_touch_refusals) raises ValueError. Deterministic:
    devices in record order, black boxes by placement number."""
    lines, models, refused, done = [], [], [], {}
    ind_models = job.get('inductor_models') or {}
    bbs = job.get('blackboxes') or {}
    bad = bb_touch_refusals(touches, rec, {c: b.get('view', '') for c, b in bbs.items()})
    if bad:
        raise ValueError(bb_refusal_error(bad))

    def model(m):
        key = (m['file'], m['subckt'])
        if key not in done:
            pre = 'bb_%s_%s__' % (safe_name(m.get('cell', 'model')), safe_name(m.get('view', 'view')))
            text, ren = model_block(m['file'], pre)
            if m['subckt'] not in ren:
                raise ValueError('no subcircuit %s in the model netlist %s' % (m['subckt'], m['file']))
            done[key] = ren[m['subckt']]
            models.append('* black-box model: %s %s (%s)\n%s' % (m.get('cell', ''), m.get('view', ''), os.path.basename(m['file']), text))
        return done[key]

    for di, dev in enumerate(rec.get('devices') or []):
        if dev['class'].lower() not in IHP_IND_CLASSES:
            continue
        cell = (dev.get('drawn_in') or {}).get('cell')
        m = ind_models.get(cell) if cell else None
        if not m:
            refused.append((dev, cell))
            continue
        try:
            pm = ind_pin_map(dev, m['pins'])
            sub = model(m)
        except ValueError as e:
            raise ValueError('inductor %s in cell %s, model %s %s: %s' % (dev['name'], cell, cell, m.get('view', ''), e))
        nets = []
        for p in m['pins']:
            tr = dev['terminals'].get(pm[p])
            nets.append(term_node(di, pm[p]) if tr else 'nc_%s_%s' % (safe_name(dev['name']), p))
        lines.append('* inductor %s drawn in %s: the %s view of %s (pins %s)' % (dev['name'], cell, m.get('view', ''), cell,
                     ' '.join('%s=%s' % (p, pm[p]) for p in m['pins'])))
        lines.append('XL%s %s %s' % (safe_name(dev['name']), ' '.join(nets), sub))
    by_k = {}
    for mk in marks or []:
        by_k.setdefault(mk['k'], []).append(mk)
    for k in sorted(by_k):
        cell = by_k[k][0]['cell']
        m = bbs[cell]
        sub = model(m)
        at = {mk['pin']: mk for mk in by_k[k]}
        nets = []
        for p in m['pins']:
            mk = at.get(p)
            r = (rec.get('marks') or {}).get(mk['mark']) if mk else None
            if mk is None and SUB_TERMS.match(p) and sub_node:
                nets.append(sub_node())          # a substrate port without a layout pin: the substrate around it
                continue
            if mk is None:
                raise ValueError('black box %s: the port %s of its %s view has no layout pin in %s (only a substrate port, sub, '
                                 'may have none)' % (cell, p, m.get('view', ''), cell))
            if r is None:
                raise ValueError('black box %s (placement %d at %g, %g): its pin %s touches no conductor of the layout around it'
                                 % (cell, k, mk['x'], mk['y'], p))
            nets.append(mark_node(mk['mark']))
        lines.append('* black box %d: %s as its %s view (at %g, %g)' % (k, cell, m.get('view', ''), by_k[k][0]['x'], by_k[k][0]['y']))
        lines.append('XBB%d_%s %s %s' % (k, safe_name(cell), ' '.join(nets), sub))
    return lines, '\n'.join(models), refused


def insert_top(text, top, lines, models):
    """text (a netlist, one element per line) with lines added at the end of subcircuit top and models after it."""
    if not lines and not models:
        return text
    out, done = [], False
    for l in text.splitlines():
        t = l.split()
        if not done and t and t[0].lower() == '.ends' and (len(t) == 1 or t[1] == top):
            out.extend(lines)
            out.append(l)
            if models:
                out.append(models.rstrip('\n'))
            done = True
            continue
        out.append(l)
    if not done:
        raise ValueError('no end of subcircuit %s in the netlist' % top)
    return '\n'.join(out) + '\n'


def run_gds_edit(job, work, spec):
    """icd_gds_edit.py with spec (in, out, top, clear, abstracts, marks, texts; stack, conductors, touches: the
    conductors of the black boxes and what touches them): None or an error text."""
    jf = os.path.join(work, 'gds_edit_%s.json' % os.path.splitext(os.path.basename(spec['out']))[0])
    json.dump(spec, open(jf, 'w'), indent=1)
    if os.path.exists(spec['out']):
        os.remove(spec['out'])
    rc, txt = run([tool(job, 'klayout'), '-b', '-r', os.path.join(KL, 'icd_gds_edit.py'), '-rd', 'job=' + jf], cwd=work,
                  env=klayout_env(), echo=False, logfile=os.path.join(work, 'extract.log'))
    err = re.findall(r'^##ICDERR (.*)$', txt, re.M)
    if err or rc != 0 or not os.path.isfile(spec['out']):
        return (err[-1] if err else 'the layout copy for the black boxes was not written (exit %s)' % rc)
    return None


def bb_abstracts(job):
    """{cell: pin list} of the black-box cells of the job, for icd_gds_edit.py."""
    return {c: b['abstract'] for c, b in sorted((job.get('blackboxes') or {}).items())}


def ind_refusal(top, refused):
    """The error text of an extraction with inductors that have no model view."""
    cells = sorted({c or '?' for _, c in refused})
    def desc(d, c):
        b = d.get('bbox')
        at = ' at (%g, %g) um' % ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2) if b else ''
        return '%s%s%s' % (d.get('class', d['name']), at, ' in cell %s' % c if c else '')
    devs = ', '.join(desc(d, c) for d, c in refused[:6]) + (', ...' if len(refused) > 6 else '')
    return ('the layout of %s contains %d PDK inductor%s without a model view: %s. The IHP PDK has no simulation model for '
            'inductors, so the extraction calls the EM model of the cell each inductor is drawn in instead: create one for %s '
            '(layout editor, EM panel: run the EM simulation, then Create Model..., view em_model) or choose another '
            'inductor model view in the extraction settings of the config.'
            % (top, len(refused), '' if len(refused) == 1 else 's', devs, ', '.join(cells)))


def klayout_sim_extract(job, work, gds, top, out, point_classes=()):
    """IHP: devices and nets of the layout with the PDK's KLayout LVS deck -> out (X calls of the PDK models), with the
    black boxes of the job as calls of their model views (bb_calls). point_classes: device classes whose terminal
    nets also get a point on their metal in the device record (the Magic path). Returns (error result or None, info):
    info = { record, netmap (KLayout net name -> netlist name), marks, touches (icd_gds_edit.py), gds (what KLayout
    extracted), calls, models, warnings (black-box pins that connect to nothing: bb_open_pins) }."""
    raw = os.path.join(work, top + '_klayout.cir')
    recf = os.path.join(work, top + '_devices.json')
    for f in (raw, recf):
        if os.path.exists(f):
            os.remove(f)
    marks = []
    touches = None
    kgds = gds
    abstracts = bb_abstracts(job)
    if abstracts:
        # black-box cells: their content replaced by their pins and their conductors with one pin, a mark per pin of
        # each placement and a probe on each shape around that touches a conductor of it (icd_gds_edit.py)
        kgds = os.path.join(work, top + '_bb.gds')
        mf = os.path.join(work, top + '_bb_marks.json')
        tf = os.path.join(work, top + '_bb_touches.json')
        e = run_gds_edit(job, work, {'in': gds, 'out': kgds, 'top': top, 'clear': [], 'abstracts': abstracts, 'marks': mf,
                                     'stack': IHP_BB_STACK, 'conductors': True, 'touches': tf})
        if e:
            return {'ok': False, 'error': 'black boxes: ' + e}, None
        marks = json.load(open(mf))
        touches = json.load(open(tf))
        npl = len(touches['placements'])
        log('black boxes: %s (%d placement%s; %d touch%s of their conductors to check)' % (
            ', '.join(sorted(abstracts)), npl, '' if npl == 1 else 's', len(touches['probes']), '' if len(touches['probes']) == 1 else 'es'))
        for pl in touches['placements']:
            withp = ['[%s]' % ' '.join(c['pins']) for c in pl['conductors'] if c['pins']]
            log('black box %d (%s): conductors with pins %s, %d without a pin' % (pl['k'], pl['cell'], ' '.join(withp) or 'none',
                                                                                 sum(1 for c in pl['conductors'] if not c['pins'])))
        # the refusals that need no net (device layers, a via with no metal around it, two placements touching)
        bad = bb_touch_refusals({'placements': touches['placements'], 'refusals': touches['refusals']}, {})
        if bad:
            return {'ok': False, 'error': bb_refusal_error(bad), 'blackbox': True}, None
    # the wrapper deck names the top-level nets by the top cell's own labels (icd_lvs_hooks.lvs), so a net that only a
    # sub-cell label names stays an internal node
    args = [tool(job, 'klayout'), '-b', '-r', ihp_lvs_deck(job, work), '-rd', 'input=' + kgds, '-rd', 'topcell=' + top,
            '-rd', 'target_netlist=' + raw, '-rd', 'log=' + os.path.join(work, 'extract_klayout.log'), '-rd', 'net_only=true',
            '-rd', 'run_mode=flat', '-rd', 'top_lvl_pins=true', '-rd', 'disable_tap_extraction=true',
            '-rd', 'icd_labels=' + os.path.join(work, 'top_labels.json'), '-rd', 'icd_devices=' + recf,
            '-rd', 'icd_point_classes=' + ','.join(point_classes)]
    log('KLayout: extracting %s for simulation' % top)
    rc, txt = run(args, cwd=work, env=klayout_env(), logfile=os.path.join(work, 'extract.log'))
    if not os.path.isfile(raw):
        return {'ok': False, 'error': 'KLayout extraction failed (exit %s)' % rc, 'log': txt[-3000:]}, None
    try:
        rec = json.load(open(recf))
    except (OSError, ValueError):
        rec = {'devices': [], 'marks': {}}
    netmap = {}
    try:
        inductors = ihp_sim_netlist(raw, out, top, gds_texts(kgds, top), netmap=netmap)
    except ValueError as e:
        return {'ok': False, 'error': str(e)}, None

    def netname(n):
        return netmap.get(n) or re.sub(r'[^A-Za-z0-9_\[\]]', '_', n.replace('$', 'n'))
    devs = rec.get('devices') or []
    try:
        sn = substrate_net(rec)
        calls, models, refused = bb_calls(job, top, rec, lambda di, t: netname(devs[di]['terminals'][t]['net']),
                                          lambda m: netname(rec['marks'][m]['net']), marks,
                                          lambda: netname(sn) if sn else 'sub', touches)
    except ValueError as e:
        os.remove(out)
        return {'ok': False, 'error': str(e), 'blackbox': True}, None
    if inductors and not any(d['class'].lower() in IHP_IND_CLASSES for d in rec.get('devices') or []):
        refused = [({'name': l.split()[0]}, None) for l in inductors]
    if refused:
        # a spiral inductor has no compact model: a netlist without it (open) or with an invented model would simulate
        # silently wrong, so the extraction stops here
        os.remove(out)
        return {'ok': False, 'error': ind_refusal(top, refused), 'inductors': inductors}, None
    if calls:
        text = insert_top(open(out).read(), top, calls, models)
        open(out, 'w').write(text)
        for l in calls:
            if not l.startswith('*'):
                log('black box: ' + l)
    warns = bb_open_pins(rec, marks, touches)
    return None, {'record': rec, 'netmap': netmap, 'netname': netname, 'marks': marks, 'touches': touches, 'gds': kgds, 'calls': calls,
                  'models': models, 'warnings': warns}


# ---------------------------------------------------------------- IHP: Magic extraction with wiring capacitance

def magic_extract_flat(job, work, gds, top, out, labels=(), names=()):
    """IHP: Magic extraction of the flattened layout with the PDK's Magic tech file: devices, wiring capacitance to
    substrate and coupling capacitance, no resistance. out gets one subcircuit named top whose ports are the top
    cell's labels. labels: [(name, x um, y um, Magic layer)] put on the flat cell after its ports are made (plain
    labels, no ports), to find Magic's node at those points (equiv records of the .ext file, magic_label_nodes);
    names: labels of the layout (top-cell labels) whose Magic node is wanted as well. Returns (error result, None) or (None, info): info = { warnings: [text] (Magic's own: its warning lines and the
    extraction's feedback entries), floating (substrate node left floating), nodes: { label: Magic node } }."""
    files = pdk_files(job)
    if not os.path.isfile(files['magicrc']):
        return {'ok': False, 'error': 'parasitic extraction for IHP needs the PDK\'s Magic setup, which is missing: %s '
                '(install the IHP PDK with its libs.tech/magic folder, or use "devices only")' % files['magicrc']}, None
    magic = (job.get('tools') or {}).get('magic')
    if not magic:
        return {'ok': False, 'error': 'parasitic extraction for IHP needs Magic, which was not found (set it in Library '
                'Manager > Tools > Settings, or use "devices only")'}, None
    raw = os.path.join(work, top + '_magic.spice')
    script = os.path.join(work, 'extract_magic.tcl')
    fb = os.path.join(work, 'magic_feedback.tcl')
    for f in (raw, out, fb):
        if os.path.exists(f):
            os.remove(f)
    # Flat: the capacitance between shapes of different cells is extracted like any other, with no hierarchical
    # adjustment. The flat cell gets a name that is free in this layout; -dotoplabels keeps the top cell's labels only, so labels
    # inside subcells (the device generators' "nmos" or "sub!", repeated instance labels) neither name nor join nets.
    # Every top-cell label becomes a port, as KLayout's top_lvl_pins does (text labels are not ports in GDS input).
    lines = ['gds read %s' % tcl(gds),
             'if {[cellname list exists %s] eq "0"} { puts "##ICDERR nocell"; quit -noprompt }' % tcl(top),
             'set icd_flat icd_flat', 'set icd_i 0',
             'while {[cellname list exists $icd_flat] ne "0"} { incr icd_i; set icd_flat icd_flat_$icd_i }',
             'load %s' % tcl(top), 'select top cell', 'flatten -dotoplabels $icd_flat', 'load $icd_flat', 'select top cell',
             'port makeall'] + magic_label_lines(labels) + [
             'extract do local', 'extract do capacitance', 'extract do coupling', 'extract no resistance', 'extract no adjust',
             'extract all',
             # the extraction's warnings with their text and place (feedback entries)
             'feedback save %s' % tcl(os.path.join(work, 'magic_feedback.tcl')),
             # LVS-style output (µm W/L, no scale), every capacitor, and a subcircuit even when there are no ports
             'ext2spice lvs', 'ext2spice cthresh 0', 'ext2spice subcircuit top on',
             'ext2spice -o %s $icd_flat.ext' % tcl(raw),
             'puts "##ICDSCALE [cif scale out]"', 'puts "##ICDFLAT $icd_flat"', 'quit -noprompt', '']
    open(script, 'w').write('\n'.join(lines))
    log('Magic: extracting %s for simulation with parasitic capacitance (flat, %s)' % (top, os.path.basename(files['magicrc'])))
    rc, txt = run([magic, '-dnull', '-noconsole', '-rcfile', files['magicrc'], script], cwd=work,
                  env=magic_env(job), logfile=os.path.join(work, 'extract.log'), echo=False)
    if re.search(r'^##ICDERR nocell', txt, re.M):
        return {'ok': False, 'error': 'Magic: no cell %s in %s' % (top, gds), 'log': txt[-3000:]}, None
    flat = re.findall(r'^##ICDFLAT (\S+)', txt, re.M)
    if rc == -1:
        return {'ok': False, 'error': 'Magic could not be started (%s): set its path in Library Manager > Tools > Settings, '
                'or use "devices only"' % txt.strip(), 'log': txt[-3000:]}, None
    if rc != 0 or not flat or not os.path.isfile(raw):
        return {'ok': False, 'error': 'Magic did not finish the extraction (exit %s): check that %s is Magic 8.3.693 or newer '
                '(the IHP tech file needs it), or use "devices only"; log: %s' % (rc, magic, os.path.join(work, 'extract.log')),
                'log': txt[-3000:]}, None
    text = open(raw, errors='replace').read()
    # one element per line; the flat cell becomes the top cell (its .ends carries no name)
    text = re.sub(r'\n\+\s*', ' ', text)
    text, n = re.subn(r'(?m)^(\.subckt\s+)%s(\s|$)' % re.escape(flat[-1]), lambda m: m.group(1) + top + m.group(2), text, count=1)
    if not n:
        return {'ok': False, 'error': 'no subcircuit %s in Magic\'s netlist %s' % (flat[-1], raw), 'log': txt[-3000:]}, None
    # A conductor that touches no device and no port (the floating shapes of standard fill cells) is a node with
    # capacitors only: the simulator finds no DC path for it (singular matrix at the operating point). A 1 TOhm
    # resistor to ground sets its DC level; with RC = 1 ms per femtofarad its capacitive coupling stays.
    fl = capacitor_only_nodes(text)
    if fl:
        ties = ['Ricd_float%d %s 0 1e12' % (k, nd) for k, nd in enumerate(fl)]
        text = re.sub(r'(?im)^\.ends\b', lambda m: '* floating conductors (capacitors only), tied to ground through 1 TOhm\n'
                      + '\n'.join(ties) + '\n' + m.group(0), text, count=1)
        log('%d floating conductors (capacitors only, e.g. in fill cells) tied to ground through 1 TOhm' % len(fl))
    open(out, 'w').write(text)
    warnings = magic_warnings(txt, open(fb, errors='replace').read() if os.path.isfile(fb) else '')
    # Magic names the substrate "sub" unless a tap connects it to a labelled net; then it is a node local to the
    # subcircuit, and the capacitance to substrate has no return path
    ports = subckt_ports(out, top) or []
    body = [l.split() for l in text.splitlines() if l[:1].upper() in 'XCRDQMN']
    floating = 'sub' not in ports and any('sub' in t[1:] for t in body)
    nodes = {}
    if labels or names:
        extf = os.path.join(work, flat[-1] + '.ext')
        used = set()
        for l in text.splitlines():
            t = l.split()
            if t and t[0][:1].upper() in 'XCRDQMNL' and not t[0].startswith('*'):
                used.update(x for x in t[1:] if '=' not in x)
        used.update(ports)
        nodes = magic_label_nodes(open(extf, errors='replace').read() if os.path.isfile(extf) else '', [x[0] for x in labels] + list(names), used)
    sc = re.findall(r'^##ICDSCALE (\S+)', txt, re.M)
    return None, {'warnings': warnings, 'floating': floating, 'nodes': nodes, 'scale': spice_num(sc[-1]) if sc else None}


def magic_label_lines(labels):
    """Magic commands that put plain labels (name, x um, y um, layer) on the loaded cell."""
    if not labels:
        return []
    out = ['units microns']
    for name, x, y, layer in labels:
        out += ['box %s %s %s %s' % (x, y, x, y), 'label %s c %s' % (name, layer)]
    return out + ['units internal']


def magic_label_nodes(ext, names, used):
    """{label: node name in Magic's SPICE output} from a flat .ext file: the node, equiv and port records join names
    (union-find with path halving, near-linear), and each group is named by the member that the netlist uses (used:
    the node names of the SPICE file); a group that the netlist does not mention keeps the label (a node with no
    element). A label that Magic did not place on any conductor is missing from the result. Pure."""
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)
    seen = set()
    for l in ext.splitlines():
        m = re.match(r'^(node|port|equiv)\s+"([^"]+)"(?:\s+"([^"]+)")?', l)
        if not m:
            continue
        seen.add(m.group(2))
        find(m.group(2))
        if m.group(1) == 'equiv' and m.group(3):
            seen.add(m.group(3))
            union(m.group(2), m.group(3))
    groups = {}
    for x in seen:
        groups.setdefault(find(x), []).append(x)
    out = {}
    for n in names:
        if n not in seen:
            continue
        members = sorted(groups[find(n)])
        pick = [x for x in members if x in used]
        out[n] = pick[0] if pick else n
    return out


MAGIC_BENIGN = re.compile(r'Calma reading is not undoable|RLIMIT_NOFILE|Ports? "icd', re.I)


def magic_warnings(txt, feedback=''):
    """Magic's warnings, each as its text: the "Warning"/"Error" lines of its output (not the harmless ones: undo
    of GDS reading, the file limit) and the extraction's feedback entries ('feedback add "<text>" <style> x1 y1 ...',
    with the place in Magic's units). Sorted lines in output order, duplicates once. Pure."""
    out = []
    for l in txt.splitlines():
        s = l.strip()
        if re.match(r'^(warning|error)\b', s, re.I) and not MAGIC_BENIGN.search(s) and s not in out:
            out.append(s)
    for m in re.finditer(r'^feedback add\s+"((?:[^"\\]|\\.)*)"\s+\S+\s+(-?[\d.]+)\s+(-?[\d.]+)', feedback, re.M):
        s = 'Magic extraction: %s (at %s, %s)' % (m.group(1).replace('\\"', '"'), m.group(2), m.group(3))
        if s not in out:
            out.append(s)
    return out


def capacitor_only_nodes(text):
    """Nodes of a flat SPICE subcircuit (one element per line) that only capacitors with a value touch: no device
    terminal, no port, not ground. Sorted. Pure: no I/O."""
    ports, dev, cap = set(), set(), set()
    for raw in text.splitlines():
        t = re.sub(r'\s;.*$', '', raw).split()
        if not t or t[0].startswith('*'):
            continue
        if t[0].lower() == '.subckt':
            ports.update(x for x in t[2:] if '=' not in x)
            continue
        c = t[0][0].lower()
        if c not in 'xmqdjrcl':
            continue
        pos = [x for x in t[1:] if '=' not in x]
        if c in 'rcl' and len(pos) >= 3 and spice_num(pos[2]) is not None:
            (cap if c == 'c' else dev).update(pos[:2])
        else:
            dev.update(pos[:-1])
    return sorted(cap - dev - ports - {'0', 'gnd', 'GND'})


# SPICE scale suffixes (lower case); 'meg' and 'mil' before 'm' (milli)
SI = {'t': 1e12, 'g': 1e9, 'meg': 1e6, 'k': 1e3, 'mil': 25.4e-6, 'm': 1e-3, 'u': 1e-6, 'n': 1e-9, 'p': 1e-12, 'f': 1e-15, 'a': 1e-18}
IHP_MOS = re.compile(r'^sg13_(lv|hv)_[np]mos$', re.I)


def spice_num(s):
    """Value of a SPICE number ('0.13u', '2e-6', '1meg', '1uF'); None if s is not a number."""
    m = re.match(r'^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(meg|mil|[tgkmunpfa])?[a-z]*$', str(s).strip().lower())
    return float(m.group(1)) * SI.get(m.group(2), 1.0) if m else None


def merge_mos_fingers(text, mos=IHP_MOS):
    """Magic's netlist (one element per line) with the parallel fingers of each MOSFET merged into one X line with
    the finger count: (text, number of lines removed). Magic writes one device per finger (w = finger width); the
    IHP PSP subcircuits take the total w with ng and, when as/ad are given, the total drain/source area and perimeter
    of all fingers as they are ("no adjustment for ng is done! -> must be done in the extractor",
    sg13g2_moslv_mod.lib). Fingers are parallel when model, l, gate, bulk and the unordered pair of S/D nets are
    equal (m = 1 only). Each finger's as/ps go to the net on its S terminal and ad/pd to the net on its D terminal,
    so the merged device carries the diffusion of each net, whatever the S/D orientation of the single fingers (alternate
    fingers are swapped). The merged line stands where the first finger stood. One pass with a dict: O(n). Pure."""
    lines = text.splitlines()
    groups, order = {}, []
    for i, raw in enumerate(lines):
        t = raw.split()
        if not t or t[0][0].upper() != 'X':
            continue
        pos = [x for x in t[1:] if '=' not in x]
        if len(pos) != 5 or not mos.match(pos[4]):
            continue
        kv = {}
        for x in t[1:]:
            if '=' in x:
                k, v = x.split('=', 1)
                kv[k.lower()] = v
        w, ln, m = spice_num(kv.get('w', '')), spice_num(kv.get('l', '')), spice_num(kv.get('m', '1'))
        if w is None or ln is None or m != 1:
            continue
        d, g, s, b, model = pos
        key = (model.lower(), int(round(ln * 1e10)), g, b, tuple(sorted((d, s))))
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append((i, t[0], d, g, s, b, model, kv))
    drop, put = set(), {}
    for key in order:
        fl = groups[key]
        if len(fl) < 2:
            continue
        i0, name, d0, g0, s0, b0, model, kv0 = fl[0]
        area, perim = {}, {}
        w = ng = 0.0
        geo = False
        for _, _, d, _, s, _, _, kv in fl:
            w += spice_num(kv['w'])
            ng += spice_num(kv.get('ng', '1')) or 1.0
            for net, a, p in ((s, 'as', 'ps'), (d, 'ad', 'pd')):
                va, vp = spice_num(kv.get(a, '')), spice_num(kv.get(p, ''))
                geo = geo or va is not None or vp is not None
                area[net] = area.get(net, 0.0) + (va or 0.0)
                perim[net] = perim.get(net, 0.0) + (vp or 0.0)
        params = ['w=%gu' % round(w * 1e6, 6), 'l=' + kv0['l'], 'ng=%d' % round(ng)]
        if geo:
            dd = d0 != s0
            params += ['as=%gp' % round(area[s0] * 1e12, 6), 'ad=%gp' % round((area[d0] if dd else 0.0) * 1e12, 6),
                       'ps=%gu' % round(perim[s0] * 1e6, 6), 'pd=%gu' % round((perim[d0] if dd else 0.0) * 1e6, 6)]
        params += ['%s=%s' % (k, v) for k, v in kv0.items() if k not in ('w', 'l', 'ng', 'as', 'ad', 'ps', 'pd', 'm')]
        put[i0] = ' '.join([name, d0, g0, s0, b0, model] + params)
        drop.update(x[0] for x in fl[1:])
    out = [put.get(i, l) for i, l in enumerate(lines) if i not in drop]
    return '\n'.join(out) + ('\n' if text.endswith('\n') else ''), len(drop)


def device_tally(text, mos=IHP_MOS):
    """Devices of a flat SPICE netlist per model (lower case): {model: {'n': count, 'w': {L: total W}}}.

    Device lines are X/M/Q/D/J elements and R/C/L elements with a model name; an R/C/L with a value (Magic's wiring
    capacitors) is not a device. count = sum of m. For MOSFETs (M elements, or models matching mos) 'w' sums
    w*m in metres per L in 0.1 nm units. Conventions, measured on an IHP nmos ng=2 PCell: Magic writes one device
    per finger (w = finger width, no ng); KLayout (sg13g2.lvs) also writes one device per finger when the fingers
    are not parallel, but merges parallel fingers into one device with the summed W, and parallel resistors into
    one line with m=<count>. In the IHP models w is the total width of all ng fingers, so ng does not multiply W.
    '+' continuations are joined (also across comment lines); '*' lines are comments, and ' ;' starts an inline
    comment (Magic marks a capacitor of a floating net with '; **FLOATING'). Pure: no I/O."""
    lines = []
    for raw in text.splitlines():
        s = re.sub(r'\s;.*$', '', raw).strip()
        if not s or s.startswith('*'):
            continue
        if s.startswith('+'):
            if lines:
                lines[-1] += ' ' + s[1:].strip()
            continue
        lines.append(s)
    tally = {}
    for l in lines:
        c = l[0].lower()
        if c not in 'xmqdjrcl':
            continue
        params, pos = {}, []
        for tk in re.sub(r'\s*=\s*', '=', l).split()[1:]:
            if '=' in tk:
                k, v = tk.split('=', 1)
                params[k.lower()] = v
            else:
                pos.append(tk)
        if len(pos) < 2 or (c in 'rcl' and (len(pos) < 3 or spice_num(pos[-1]) is not None)):
            continue
        model = pos[-1].lower()
        mult = spice_num(params.get('m', '1'))
        mult = 1.0 if mult is None else mult
        e = tally.setdefault(model, {'n': 0.0, 'w': {}})
        e['n'] += mult
        if c == 'm' or mos.match(model):
            w, ln = spice_num(params.get('w', '')), spice_num(params.get('l', ''))
            lk = None if ln is None else int(round(ln * 1e10))
            e['w'][lk] = e['w'].get(lk, 0.0) + (w or 0.0) * mult
    return tally


def _um(v):
    return '%gu' % round(v * 1e6, 6)


def _lkey(lk):
    return '?' if lk is None else _um(lk * 1e-10)


def _devs(e):
    ws = ', '.join('W %s at L %s' % (_um(e['w'][lk]), _lkey(lk)) for lk in sorted(e['w'], key=lambda k: -1 if k is None else k))
    return '%g device%s%s' % (e['n'], '' if e['n'] == 1 else 's', ' (%s)' % ws if ws else '')


def tally_text(t):
    """'sg13_lv_nmos 2 devices (W 2u at L 0.13u); rsil 1 device', sorted by model name."""
    return '; '.join('%s %s' % (model, _devs(t[model])) for model in sorted(t)) if t else 'no devices'


def compare_tallies(a, b, na='Magic', nb='KLayout', tol=0.01):
    """(errors, warnings) comparing two device_tally results, sorted by model name. A model in one tally only, or a
    MOSFET total W per (model, L) differing by more than tol (relative), is an error; another count difference
    (parallel devices merged by one tool) is a warning. Pure: no I/O."""
    errors, warnings = [], []
    for model in sorted(set(a) | set(b)):
        x, y = a.get(model), b.get(model)
        if x is None or y is None:
            have, name, other = (x, na, nb) if y is None else (y, nb, na)
            errors.append('%s: %s in the %s netlist, none in the %s netlist' % (model, _devs(have), name, other))
            continue
        bad = False
        for lk in sorted(set(x['w']) | set(y['w']), key=lambda k: -1 if k is None else k):
            wa, wb = x['w'].get(lk, 0.0), y['w'].get(lk, 0.0)
            if abs(wa - wb) > tol * max(wa, wb):
                bad = True
                errors.append('%s L=%s: total W %s in the %s netlist, %s in the %s netlist' % (model, _lkey(lk), _um(wa), na, _um(wb), nb))
        if not bad and abs(x['n'] - y['n']) > 1e-9:
            same = ', same total W (parallel devices merged)' if x['w'] or y['w'] else ''
            warnings.append('%s: %g devices in the %s netlist, %g in the %s netlist%s' % (model, x['n'], na, y['n'], nb, same))
    return errors, warnings


IHP_POLY_RES = ('rsil', 'rppd', 'rhigh')


def spice_elements(text, top=None):
    """[(line index, tokens)] of the element lines (not comments, not dot lines) of subcircuit top (or of every line
    when top is None), one element per line."""
    out, inside = [], top is None
    for i, l in enumerate(text.splitlines()):
        t = re.sub(r'\s;.*$', '', l).split()
        if not t or t[0].startswith('*'):
            continue
        if t[0].lower() == '.subckt':
            inside = top is None or (len(t) > 1 and t[1] == top)
            continue
        if t[0].lower() == '.ends':
            inside = top is None
            continue
        if inside and not t[0].startswith('.'):
            out.append((i, t))
    return out


def element_model(t):
    """Model or subcircuit name of an element line (tokens): the last token without '=' (for X, M, N, Q, D lines and
    R/C/L lines with a model), else None."""
    pos = [x for x in t[1:] if '=' not in x]
    if t[0][:1].upper() in 'RCL' and (len(pos) < 3 or spice_num(pos[-1]) is not None):
        return None
    return pos[-1] if len(pos) >= 2 else None


def drop_models(text, models, top=None):
    """text without the element lines whose model is one of models (lower case): (text, [dropped lines]). Pure."""
    ms = {m.lower() for m in models}
    drop = {i for i, t in spice_elements(text, top) if (element_model(t) or '').lower() in ms}
    lines = text.splitlines()
    out = [l for i, l in enumerate(lines) if i not in drop]
    return '\n'.join(out) + '\n', [lines[i].strip() for i in sorted(drop)]


def ext_devices(ext, scale):
    """[(model, x um, y um, [terminal nodes])] of the device records of a Magic .ext file (scale: um per Magic unit).
    Nodes are the quoted names after the parameters in their order (the substrate node first; for a resistor then its
    body and its two terminals). Pure."""
    out = []
    for l in ext.splitlines():
        if not l.startswith('device '):
            continue
        t = l.split()
        if len(t) < 5:
            continue
        try:
            x, y = float(t[3]) * scale, float(t[4]) * scale
        except ValueError:
            continue
        out.append((t[2], round(x, 4), round(y, 4), re.findall(r'"([^"]*)"', l)))
    return out


def drop_shorted_res(text, top, ref_tally, ext_devs=()):
    """Magic's tech file extracts a poly resistor drawn on GatPoly without PolyRes (a dummy) as a shorted rppd,
    which the KLayout deck does not extract. Per poly-resistor model with more devices in text than in ref_tally
    (KLayout), resistors with both ends on one net are dropped, up to the difference, in netlist order. Returns (text,
    [warning texts naming each dropped device with its net and, from Magic's .ext records, its position]). Pure."""
    els = spice_elements(text, top)
    tm = device_tally(text)
    drop, warns = set(), []
    for model in IHP_POLY_RES:
        excess = (tm.get(model, {}).get('n', 0.0)) - (ref_tally.get(model, {}).get('n', 0.0))
        if excess < 0.5:
            continue
        shorted = []
        for i, t in els:
            if (element_model(t) or '').lower() != model:
                continue
            pos = [x for x in t[1:] if '=' not in x]
            if len(pos) >= 3 and pos[0] == pos[1]:
                shorted.append((i, t, pos[0]))
        for i, t, net in shorted[:int(round(excess))]:
            drop.add(i)
            # the .ext record of a resistor: substrate, body, then the two terminals
            at = [(x, y) for m, x, y, nodes in ext_devs if m.lower() == model and len(nodes) >= 2 and nodes[-1] == nodes[-2] == net]
            where = ' at (%g, %g) um' % at[0] if len(at) == 1 else (' at %s um' % ', '.join('(%g, %g)' % a for a in at[:4]) if at else '')
            warns.append('%s %s%s: both ends on net %s, no device for KLayout (a dummy resistor drawn on GatPoly without PolyRes): '
                         'left out of the netlist' % (model, t[0], where, net))
    if not drop:
        return text, []
    lines = text.splitlines()
    return '\n'.join(l for i, l in enumerate(lines) if i not in drop) + '\n', warns


def tally_mismatch_detail(model, text, top, rec, limit=6):
    """Text naming the devices of one model in a Magic netlist (name and nets) and in KLayout's device record (name,
    nets, position), for a cross-check error. Pure."""
    mg = [t for _, t in spice_elements(text, top) if (element_model(t) or '').lower() == model.lower()]
    kl = [d for d in rec.get('devices') or [] if d['class'].lower() == model.lower() or
          (model.lower() in ('inductor2',) and d['class'].lower() == 'inductor')]

    def kdesc(d):
        nets = ' '.join((v or {}).get('net', '?') for v in d['terminals'].values())
        b = d.get('bbox')
        return '%s (%s)%s' % (d['name'], nets, ' at (%g, %g) um' % ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2) if b else '')
    ms = ['%s (%s)' % (t[0], ' '.join(x for x in t[1:] if '=' not in x)[:-len(element_model(t) or '') - 1]) for t in mg[:limit]]
    ks = [kdesc(d) for d in kl[:limit]]
    return '%s in Magic: %s; in KLayout: %s' % (model, ', '.join(ms) + (', ...' if len(mg) > limit else '') if ms else 'none',
                                                 ', '.join(ks) + (', ...' if len(kl) > limit else '') if ks else 'none')


def magic_substrate(text):
    """Magic's substrate node in its netlist: the node most bulk terminals of NMOS devices are on, else "sub"."""
    count = {}
    for _, t in spice_elements(text):
        pos = [x for x in t[1:] if '=' not in x]
        if len(pos) == 5 and re.match(r'^sg13_(lv|hv)_nmos$', pos[4], re.I):
            count[pos[3]] = count.get(pos[3], 0) + 1
    return sorted(count.items(), key=lambda kv: (-kv[1], kv[0]))[0][0] if count else 'sub'


def kept_device_lines(ref_text, top, rec, classes, netname, term_node):
    """The lines of the devices of classes (MAGIC_KEEP_CLASSES) in KLayout's netlist (subcircuit top of ref_text), for
    Magic's netlist: each node replaced by term_node(device index, terminal name), the element named with a K after
    its first letter (no clash with Magic's names). KLayout writes the devices in the order of its device record, with
    the terminals in the class's order; each line is paired with the next record device of its class whose terminal
    nets it carries (raises ValueError if none)."""
    cs = {c.lower() for c in classes}
    devs = [(di, d) for di, d in enumerate(rec.get('devices') or []) if d['class'].lower() in cs]
    out, used = [], set()
    for _, t in spice_elements(ref_text, top):
        model = element_model(t)
        if (model or '').lower() not in cs:
            continue
        pos = [k for k, x in enumerate(t) if k > 0 and '=' not in x][:-1]
        nets = [t[k] for k in pos]
        hit = None
        for di, d in devs:
            if di in used or d['class'].lower() != model.lower():
                continue
            names = list(d['terminals'].keys())
            if len(names) == len(nets) and all(d['terminals'][n] and netname(d['terminals'][n]['net']) == x for n, x in zip(names, nets)):
                hit = (di, names)
                break
        if hit is None:
            raise ValueError('%s (%s): no device of the KLayout record has its nets %s' % (t[0], model, ' '.join(nets)))
        used.add(hit[0])
        r = list(t)
        for k, tn in zip(pos, hit[1]):
            r[k] = term_node(hit[0], tn)
        r[0] = r[0][0] + 'K' + r[0][1:]
        out.append(' '.join(r))
    return out


def ihp_extract_c(job, work, gds, top, out):
    """IHP with parasitics 'c': Magic (flat, with capacitance) for the netlist, KLayout's device extraction of the same
    GDS as a cross-check, so a device the Magic tech file does not extract (or extracts as another model) is an error
    instead of a silently wrong simulation. Devices Magic cannot extract (MAGIC_KEEP_CLASSES: the MOS varactor) and the
    black boxes (inductors, black-box cells) come from KLayout's extraction: their lines are moved into Magic's netlist
    with each node matched by position (a label that Magic puts at a point of the KLayout net's metal, read back from
    the .ext file's equiv records: magic_label_nodes), and Magic's wiring capacitance around them stays. The spiral
    inductor PCells and the black-box cells are taken out of Magic's GDS (Magic would short the ends of a coil, and the
    model holds the coil's own capacitance). A black-box pin whose conductor KLayout kept whole (one pin) reaches the
    wiring that touches that conductor anywhere: Magic has only the pin rectangle, so the Magic node at each such touch
    (a probe of icd_gds_edit.py) is joined to the pin's node by a 1 mOhm resistor. Returns (error result or None,
    [warning texts])."""
    ref = os.path.join(work, top + '_devices.cir')
    keep = list(MAGIC_KEEP_CLASSES) + list(IHP_IND_CLASSES)
    err, kinfo = klayout_sim_extract(job, work, gds, top, ref, point_classes=keep)
    if err:
        if not err.pop('blackbox', False):
            err['error'] = 'device cross-check (KLayout): ' + err['error']
        return err, []
    rec = kinfo['record']
    # Magic's layout: inductor PCells emptied, black-box cells reduced to their pins (no marks: Magic would make ports)
    ind_cells = sorted({p['cell'] for p in rec.get('inductor_pcells') or []}) if kinfo['calls'] else []
    abstracts = bb_abstracts(job)
    mgds = gds
    if ind_cells or abstracts:
        mgds = os.path.join(work, top + '_magic.gds')
        e = run_gds_edit(job, work, {'in': gds, 'out': mgds, 'top': top, 'clear': ind_cells, 'abstracts': abstracts, 'texts': False})
        if e:
            return {'ok': False, 'error': 'black boxes (Magic): ' + e}, []
    # labels for Magic, each at a point of a KLayout net next to a terminal of a kept device (icd_lvs_hooks.lvs) or at a
    # pin of a black-box placement: the node Magic has there is the node that terminal or pin connects to
    keepset = {k.lower() for k in keep}
    devs = rec.get('devices') or []
    labels, lab = [], {}
    for di, d in enumerate(devs):
        if d['class'].lower() not in keepset:
            continue
        for ti, (tname, tr) in enumerate(d['terminals'].items()):
            if tr and tr.get('point'):
                name = 'icdm_%d_%d' % (di, ti)
                labels.append((name, tr['point'][0], tr['point'][1], tr['point'][2]))
                lab[(di, tname)] = name
    pin_layer = {(c, p['name']): MAGIC_METALS.get(tuple(p['layer'])) for c, pins in abstracts.items() for p in pins}
    for j, mk in enumerate(kinfo['marks']):
        ml = pin_layer.get((mk['cell'], mk['pin']))
        if ml:
            name = 'icdb_%d' % j
            labels.append((name, mk['x'], mk['y'], ml))
            lab[('m', mk['mark'])] = name
    # the wiring that touches a black-box conductor with one pin away from its pin rectangle (KLayout's copy keeps the
    # conductor, Magic's only the pin rectangle): a label at each touch finds the Magic node of that wiring
    kept_probes = [pb for pb in (kinfo.get('touches') or {}).get('probes') or [] if pb['kept']]
    for j, pb in enumerate(kept_probes):
        ml = MAGIC_METALS.get(tuple(pb['gds']))
        if ml:
            name = 'icdt_%d' % j
            labels.append((name, pb['x'], pb['y'], ml))
            lab[('t', pb['mark'])] = name
    # the top-cell labels of those nets: Magic names its nodes by the same labels (both tools read the top cell's own
    # labels only), which also finds a net whose metal outside the inductor PCells is just the top cell's pin box
    def label_names(kname):
        return [] if not kname or kname.startswith('$') or kname.startswith('icd_open') else sorted(set(kname.split(',')))
    tnames = set()
    for di, d in enumerate(devs):
        if d['class'].lower() in keepset:
            for tr in d['terminals'].values():
                if tr:
                    tnames.update(label_names(tr['net']))
    for r in (rec.get('marks') or {}).values():
        if r:
            tnames.update(label_names(r['net']))
    err, minfo = magic_extract_flat(job, work, mgds, top, out, labels, sorted(tnames))
    if err:
        return err, []
    warnings = list(minfo['warnings']) + list(kinfo.get('warnings') or [])
    text = open(out, errors='replace').read()
    text, dropped = drop_models(text, MAGIC_KEEP_CLASSES, top)
    if dropped:
        log('%d device line%s of Magic for %s replaced by KLayout\'s devices' % (len(dropped), '' if len(dropped) == 1 else 's', ', '.join(MAGIC_KEEP_CLASSES)))
    text, nmerged = merge_mos_fingers(text)
    if nmerged:
        log('%d MOS finger lines of Magic merged into their devices (finger count ng, diffusion per net)' % nmerged)
    # Magic's node of each label; a KLayout net whose labels land on two Magic nodes is connected differently by the
    # two tools (an open in one of them): each terminal then goes to Magic's node at that terminal, with a warning
    seen = {}      # KLayout net id -> {Magic node: [label point]}
    nc = {}

    def node_of(key, tr, is_sub):
        # the node at the terminal's point first (position decides, also for a label repeated on separate nets), else
        # the node of the net's top-cell label; every node found is recorded for the consistency warning below
        got = seen.setdefault((tr['net'], tr['cluster']), {})
        byl = sorted({minfo['nodes'][n] for n in label_names(tr['net']) if n in minfo['nodes']})
        for nd in byl:
            got.setdefault(nd, []).append('label %s' % tr['net'])
        name = lab.get(key)
        if name and name in minfo['nodes']:
            nd = minfo['nodes'][name]
            pt = next((x for x in labels if x[0] == name), None)
            got.setdefault(nd, []).append('(%g, %g)' % (pt[1], pt[2]))
            return nd
        if byl:
            return byl[0]
        if is_sub:
            return 'sub'           # the substrate without a tap: Magic's node "sub"
        if tr['cluster'] not in nc:
            nc[tr['cluster']] = 'icd_nc_%d' % tr['cluster']
            warnings.append('net %s (KLayout): no metal of it found outside the black boxes, so no Magic node: the terminals on '
                            'it are left on an own node %s' % (tr['net'], nc[tr['cluster']]))
        return nc[tr['cluster']]

    def term_node(di, tname):
        return node_of((di, tname), devs[di]['terminals'][tname], bool(SUB_TERMS.match(tname)))

    mnode = {}

    def mark_node(m):
        if m not in mnode:
            mnode[m] = node_of(('m', m), rec['marks'][m], False)
        return mnode[m]
    # Magic nodes joined through a black-box conductor: union-find over node names (path halving), O(probes)
    joined = {}

    def find(x):
        while joined.get(x, x) != x:
            joined[x] = joined.get(joined[x], joined[x])
            x = joined[x]
        return x
    try:
        calls, models, _ = bb_calls(job, top, rec, term_node, mark_node, kinfo['marks'], lambda: magic_substrate(text))
        moved = kept_device_lines(open(ref, errors='replace').read(), top, rec, MAGIC_KEEP_CLASSES, kinfo['netname'], term_node)
        moved += calls
        for j, pb in enumerate(kept_probes):
            pin = pb['pins'][0]
            pm = 'icd~bb%d~%s' % (pb['k'], pin)
            a = mark_node(pm)
            b = minfo['nodes'].get(lab.get(('t', pb['mark'])) or '')
            if b is None:
                raise ValueError('black box %s (placement %d): the wiring on %s at (%g, %g) um that reaches its pin %s through the '
                                 'conductor of that pin has no Magic node there (metal Magic does not see: inside a spiral '
                                 'inductor or another black box); use "devices only" (KLayout) for this layout'
                                 % (pb['cell'], pb['k'], pb['layer'], pb['at'][0], pb['at'][1], pin))
            if find(a) == find(b):
                continue
            joined[find(b)] = find(a)
            moved.append('* black box %d, pin %s: its conductor (not in Magic\'s layout) reaches the wiring at (%g, %g) um'
                         % (pb['k'], pin, pb['at'][0], pb['at'][1]))
            moved.append('Ricd_bb%d_%s_%d %s %s 1m' % (pb['k'], safe_name(pin), j, a, b))
        text = insert_top(text, top, (['* from KLayout\'s extraction: devices Magic does not extract and the black boxes'] + moved) if moved else [],
                          models)
    except ValueError as e:
        return {'ok': False, 'error': 'moving KLayout\'s devices into Magic\'s netlist: %s' % e}, []
    for (kname, _), nodes in sorted(seen.items()):
        if len({find(n) for n in nodes}) > 1:
            warnings.append('net %s: KLayout connects what Magic sees as %d nets (%s): each terminal of a device from KLayout is '
                            'connected to Magic\'s node at that terminal; check the layout there (a via or contact one tool does '
                            'not accept)' % (kname, len(nodes), '; '.join('%s at %s' % (n, ', '.join(p)) for n, p in sorted(nodes.items()))))
    # shorted dummy poly resistors that only Magic extracts
    tk = device_tally(open(ref, errors='replace').read())
    extf = [f for f in os.listdir(work) if f.startswith('icd_flat') and f.endswith('.ext')]
    scale = minfo.get('scale') or 0.005
    exts = ext_devices(open(os.path.join(work, sorted(extf)[0]), errors='replace').read(), scale) if extf else []
    text, short = drop_shorted_res(text, top, tk, exts)
    warnings += short
    open(out, 'w').write(text)
    tm = device_tally(text)
    errors, cwarn = compare_tallies(tm, tk)
    log('device cross-check, Magic: %s' % tally_text(tm))
    log('device cross-check, KLayout: %s' % tally_text(tk))
    models_bad = sorted({m for m in set(tm) | set(tk) if abs(tm.get(m, {}).get('n', 0) - tk.get(m, {}).get('n', 0)) > 1e-9
                         or m not in tm or m not in tk})
    details = [tally_mismatch_detail(m, text, top, rec) for m in models_bad]
    if errors:
        for e in errors + details:
            log('error: ' + e)
        return {'ok': False, 'error': 'Magic and KLayout extract different devices from this layout (%s). %s. Magic: %s. KLayout: %s. '
                'Use "devices only" (KLayout) for this layout.' % ('; '.join(errors), '; '.join(details), tally_text(tm), tally_text(tk))}, []
    warnings += cwarn + [d for d in details if cwarn]
    log('device cross-check: the devices match')
    if minfo['floating']:
        warnings.append('no substrate tap connects to a labelled net: the substrate node "sub" is left floating inside %s, so the '
                        'bulk of the devices in the substrate floats and the capacitance to substrate has no return path (tie the '
                        'substrate to the ground net with a tap and a label)' % top)
    return None, warnings


def cmd_extract(job):
    work, gds, top, out = job['work'], job['gds'], job['top'], job['out']
    os.makedirs(work, exist_ok=True)
    par = job.get('parasitics', 'none')
    nwarn = 0
    wlist = []
    if job['tech'].startswith('sky130'):
        log('Magic: extracting %s for simulation%s' % (top, ' with parasitic capacitance' if par == 'c' else ''))
        ok, nwarn, txt = magic_extract(job, work, gds, top, out, lvs=False, parasitics=par)
        if not ok:
            return result({'ok': False, 'error': 'Magic extraction failed', 'log': txt[-3000:]})
        wlist = magic_warnings(txt, open(os.path.join(work, 'magic_feedback.tcl'), errors='replace').read()
                               if os.path.isfile(os.path.join(work, 'magic_feedback.tcl')) else '')
    elif par == 'c':
        err, wlist = ihp_extract_c(job, work, gds, top, out)
        if err:
            return result(err)
    else:
        err, kinfo = klayout_sim_extract(job, work, gds, top, out)
        if err:
            return result(err)
        wlist = list(kinfo.get('warnings') or [])
    prefix_subckts(out, top, 'x_%s__' % top)
    ports = subckt_ports(out, top)
    if ports is None:
        return result({'ok': False, 'error': 'no subcircuit %s in the extracted netlist' % top})
    for w in wlist:
        log('warning: ' + w)
    # warnings: the count (as before); warning_list: each warning's text (ICDesigner's and Magic's own)
    result({'ok': True, 'file': out, 'subckt': top, 'ports': ports, 'warnings': max(nwarn, len(wlist)), 'warning_list': wlist})


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(2)
    job = json.load(open(sys.argv[1]))
    {'pcell': cmd_pcell, 'drc': cmd_drc, 'lvs': cmd_lvs, 'extract': cmd_extract}[job['cmd']](job)


if __name__ == '__main__':
    main()
