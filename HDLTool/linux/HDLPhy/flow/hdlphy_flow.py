#!/usr/bin/env python3
"""HDLPhy flow: RTL -> standard-cell gate netlist -> placed and routed layout -> GDS, for SKY130 or IHP SG13G2.

Stages (each one reads the previous stage's result from <run>/results):
  synth      yosys: RTL view (rtl.json), gate-level netlist (netlist.v, gate.json), area report
  floorplan  OpenROAD: die/core, rows, tracks, tap cells (SKY130), power grid
  place      OpenROAD: global placement, I/O pins, buffering, detailed placement
  cts        OpenROAD: clock tree (skipped when the design has no clock), setup and hold repair at the
             timing-repair corners (repair_corners; by default the sign-off corners, one STA scene each)
  route      OpenROAD: global routing, one more setup and hold repair with the global-routing parasitics,
             detailed routing, filler cells, timing/area/power reports, and the sign-off timing at the slow,
             typical and fast corners (OpenRCX parasitics, scripts/signoff.tcl)
  gds        KLayout: DEF + cell GDS -> final.gds, plus the geometry file the Layout tab draws
  drc        full DRC of final.gds with the PDK's KLayout deck
             (SKY130: sky130A_mr.drc front end, back end, off-grid, and Magic drc(full);
              IHP: ihp-sg13g2.drc main rule tables, no density)
  lvs        layout vs. the power-aware netlist (final_pg.v)
             (SKY130: Magic extraction + netgen; IHP: the PDK's KLayout deck sg13g2.lvs)

The PDK is chosen with the config keys pdk / scl / corner (see PDKS below for the choices and defaults).
A run folder holds the results of one PDK, library and corner (recorded in reports/metrics.json under "run"):
a run that starts after synthesis with other settings is refused.

Usage:
  hdlphy_flow.py run CONFIG.json [--from STAGE] [--to STAGE]
      exit code 0: done and clean; 1: a stage failed; 2: the run could not start (config, PDK file, tool);
      3: DRC violations or LVS mismatch; 4: timing not met (negative sign-off slack; 3 wins when both occur).
      With 3 or 4 every stage has run and the results and reports are complete.
  hdlphy_flow.py view CONFIG.json STAGE     # layout view of an intermediate stage (floorplan/place/cts/route)
  hdlphy_flow.py check [CONFIG.json] [--pdk NAME]   # tools, PDK files and the supported PDKs (JSON)
  hdlphy_flow.py example OUT_DIR [--pdk NAME]       # writes a config for examples/counter.v

Progress goes to stdout as lines starting with '##HDLPHY ' followed by one JSON object, so the
app can follow the run; everything else is the tools' own output.
Only the Python standard library is used.
"""
import fnmatch
import glob
import gzip
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, 'scripts')
TECHMAP = os.path.join(HERE, 'techmap')
KLAYOUT_SCRIPTS = os.path.join(HERE, 'klayout')
STAGES = ['synth', 'floorplan', 'place', 'cts', 'route', 'gds', 'drc', 'lvs']
STAGE_TITLES = {'synth': 'Synthesis', 'floorplan': 'Floorplan', 'place': 'Placement', 'cts': 'Clock Tree',
                'route': 'Routing', 'gds': 'GDS', 'drc': 'DRC', 'lvs': 'LVS'}
TOOLS = ('yosys', 'openroad', 'klayout', 'magic', 'netgen')
HOME = os.path.expanduser('~')
# Exit codes of `run` (`view` and the other commands use 0, 1 and 2). A run that ends with 3 or 4 has
# finished every stage it was asked for, and its results and reports are complete.
EXIT_OK = 0          # every stage finished; the sign-off checks of the stages that ran found nothing
EXIT_FAILED = 1      # a stage failed (a tool error or a missing result); later stages did not run
EXIT_USAGE = 2       # the run did not start or stopped at once: bad config, missing PDK file or tool, ...
EXIT_SIGNOFF = 3     # DRC violations or an LVS mismatch (takes precedence over 4 when both occur)
EXIT_TIMING = 4      # timing not met: negative setup or hold slack at a sign-off corner

DEFAULTS = {
    'design': None, 'top': None, 'sources': [], 'include_dirs': [], 'defines': {}, 'params': {},
    'clock_port': 'clk', 'clock_period_ns': 10.0,
    # min_core_um: smallest core side; None takes the PDK's value (PDKS[...]['min_core_um'])
    'utilization': 40.0, 'aspect_ratio': 1.0, 'core_margin_um': 5.0, 'min_core_um': None,
    'place_density': 0.6, 'flatten': True,
    # die edge for the I/O pins: 'any' (the pin placer chooses), 'left', 'right', 'top' or 'bottom';
    # the clock can also follow the inputs ('inputs')
    'pin_input_side': 'any', 'pin_output_side': 'any', 'pin_clock_side': 'inputs',
    # bus pins: 'free' (the pin placer orders them), 'ascending' or 'descending' (bits together, in index order)
    'pin_bus_order': 'free',
    # timing constraints: clock uncertainty (ns) of setup and of hold checks, and an SDC file appended to the
    # generated constraints (path relative to the config file; None: none), e.g. for real input/output delays
    'clock_uncertainty_setup_ns': 0.25, 'clock_uncertainty_hold_ns': 0.25, 'extra_sdc': None,
    # cells synthesis and the OpenROAD stages must not use: None takes the PDK's list (the library's
    # synth_excluded file); a list of cell names or glob patterns replaces it
    'dont_use': None,
    # corners of the sign-off timing report after routing: None takes the library's slow/typical/fast set of
    # the configured corner (PDKS[...]['signoff_sets']); a list of corner names replaces it, [] turns it off
    'signoff_corners': None,
    # corners the timing repair (clock tree stage, and after global routing) optimizes for, one STA scene each:
    # None takes the sign-off corners (setup repaired at the slow corner, hold at the fast one); a list of corner
    # names replaces it; [the configured corner] or [] is the single-corner repair of earlier versions
    'repair_corners': None,
    # hold slack (ns) the timing repair aims for beyond 0 at every repair corner: it covers the difference between
    # the estimated parasitics of the repair and the extracted ones of the sign-off
    'repair_hold_margin_ns': 0.05,
    'pdk_root': os.environ.get('PDK_ROOT') or os.path.join(HOME, 'eda', 'pdks'),
    # scl and corner: None takes the PDK's default library and that library's default corner
    'pdk': 'sky130A', 'scl': None, 'corner': None,
    'threads': max(1, min(8, os.cpu_count() or 1)),
    'tools': {},
}

# ---------------------------------------------------------------- PDKs
# Everything the flow needs to know about a PDK and its standard-cell library. File paths are relative to
# <pdk_root>/<pdk>, with {scl} and {corner} filled in. The values follow the PDK's own LibreLane settings
# (libs.tech/librelane/config.tcl and libs.tech/librelane/<scl>/config.tcl). The placement site's size is read
# from the LEF files, the I/O pin pitches from tracks.info.
SKY130_HD = 'sky130_fd_sc_hd__'
PDKS = {
    'sky130A': {
        'title': 'SkyWater SKY130 (sky130A)', 'short': 'SKY130', 'default_scl': 'sky130_fd_sc_hd',
        'libraries': {
            'sky130_fd_sc_hd': {
                'title': 'SKY130 high-density standard cells', 'default_corner': 'tt_025C_1v80',
                'cell_prefix': SKY130_HD,
                # flip-flops and latches for the statistics (not dlygate)
                'flop_pattern': r'__(dfx|dfr|dfs|dfb|dlx|dlr|sdf|edf)',
                'site': 'unithd',
                'tie': [SKY130_HD + 'conb_1', 'HI', SKY130_HD + 'conb_1', 'LO'],   # hi cell, pin, lo cell, pin
                'buffer': [SKY130_HD + 'buf_2', 'A', 'X'],
                'driving_cell': [SKY130_HD + 'inv_2', 'Y'],
                'output_load_pf': 0.033442,
                'tap_cell': SKY130_HD + 'tapvpwrvgnd_1', 'endcap_cell': SKY130_HD + 'decap_3', 'tap_distance_um': 13,
                'fill_cells': [SKY130_HD + 'decap_*', SKY130_HD + 'fill_*'],      # decaps first, then plain fill
                'cts_root_buffer': SKY130_HD + 'clkbuf_16',
                'cts_buffers': [SKY130_HD + 'clkbuf_4', SKY130_HD + 'clkbuf_8'],
                # power net, cell pin pattern, global-connection type
                'pg_connect': [['VPWR', '^VPWR$', 'power'], ['VPWR', '^VPB$', ''],
                               ['VGND', '^VGND$', 'ground'], ['VGND', '^VNB$', '']],
                # layout view: instance kind from the cell name after the prefix, and from the instance name
                'view_kinds': 'tapvpwrvgnd=tap,decap=decap,fill=fill,clkbuf=clock,clkinv=clock,conb=tie',
                'view_inst_kinds': '',
                # sign-off timing corners: slow (setup), typical, fast (hold); LibreLane's STA_CORNERS
                'signoff_sets': [['ss_100C_1v60', 'tt_025C_1v80', 'ff_n40C_1v95']],
                'files': {
                    'tech_lef': 'libs.ref/{scl}/techlef/{scl}__nom.tlef',
                    'cell_lef': 'libs.ref/{scl}/lef/{scl}.lef',
                    'cell_gds': 'libs.ref/{scl}/gds/{scl}.gds',
                    'lib_plain': 'libs.ref/{scl}/lib/{scl}__{corner}.lib',
                    'tracks': 'libs.tech/librelane/{scl}/tracks.info',
                    'synth_excluded': 'libs.tech/librelane/{scl}/synth_excluded.cells',
                    'pnr_excluded': 'libs.tech/librelane/{scl}/pnr_excluded.cells',
                    'latch_map': 'libs.tech/librelane/{scl}/latch_map.v',
                    'tribuf_map': 'libs.tech/librelane/{scl}/tribuff_map.v',
                    'cell_spice': 'libs.ref/{scl}/spice/{scl}.spice',
                },
            },
        },
        'files': {
            'lyp': 'libs.tech/klayout/tech/sky130A.lyp',
            'lyt': 'libs.tech/klayout/tech/sky130A.lyt',
            'layer_map': 'libs.tech/klayout/tech/sky130A.map',
            'drc_deck': 'libs.tech/klayout/drc/sky130A_mr.drc',
            'magicrc': 'libs.tech/magic/sky130A.magicrc',
            'netgen_setup': 'libs.tech/netgen/sky130A_setup.tcl',
            # OpenRCX rules for the sign-off timing report (LibreLane's nominal RCX_RULESETS)
            'rcx_rules': 'libs.tech/librelane/rules.openrcx.sky130A.nom.calibre',
        },
        'pin_layers': {'h': 'met3', 'v': 'met2'},          # I/O pins: left/right edges, top/bottom edges
        'route_layers': {'signal': 'met1-met5', 'clock': 'met1-met5'},
        # wire parasitics: per-layer values (none: the tech LEF's), then the layers that stand for signal/clock wires
        'rc': {'layers': [], 'vias': [], 'signal_layer': 'met2', 'clock_layer': 'met5'},
        # power grid: met1 rails, met4 vertical and met5 horizontal stripes (LibreLane's width), pitch scaled to
        # the core between pitch_min and pitch_max
        'pdn': {'rail_layer': 'met1', 'rail_width': 0.48, 'v_layer': 'met4', 'h_layer': 'met5',
                'width': 1.6, 'spacing': 1.7, 'pitch_min': 13.6, 'pitch_max': 153.6,
                'connect': [['met1', 'met4'], ['met4', 'met5']]},
        'min_core_um': 30.0,
        # layout view: drawing order (bottom to top); these layers and 'view_shown' are visible by default
        'view_stack': ['nwell.drawing', 'pwell.drawing', 'diff.drawing', 'tap.drawing', 'poly.drawing',
                       'licon1.drawing', 'li1.drawing', 'mcon.drawing', 'met1.drawing', 'via.drawing', 'met2.drawing',
                       'via2.drawing', 'met3.drawing', 'via3.drawing', 'met4.drawing', 'via4.drawing', 'met5.drawing'],
        'view_shown': ['prBoundary.boundary'],
        'drc_engines': ['klayout', 'magic'],
        # the deck's sections default to off, so each one is switched on
        'drc_klayout': {'title': 'front end, back end, off-grid', 'short': 'feol, beol, offgrid',
                        'defines': [['input', '{gds}'], ['top_cell', '{top}'], ['report', '{report}'],
                                    ['feol', 'true'], ['beol', 'true'], ['offgrid', 'true'],
                                    ['floating_met', 'false'], ['seal', 'false'], ['thr', '{threads}']]},
        'lvs': 'magic_netgen',
        'required': ['tech_lef', 'cell_lef', 'cell_gds', 'tracks', 'lyp', 'layer_map', 'drc_deck', 'magicrc',
                     'netgen_setup', 'cell_spice'],
    },
    'ihp-sg13g2': {
        'title': 'IHP SG13G2 (ihp-sg13g2)', 'short': 'IHP SG13G2', 'default_scl': 'sg13g2_stdcell',
        'libraries': {
            'sg13g2_stdcell': {
                'title': 'SG13G2 standard cells (1.2 V core)', 'default_corner': 'typ_1p20V_25C',
                'cell_prefix': 'sg13g2_',
                # flip-flops (dfrbp, sdfrbp, sdfbbp, ...) and latches (dlhq, dllr, ...), not dlygate
                'flop_pattern': r'^sg13g2_(s?dfr|sdfbb|dl[hl])',
                'site': 'CoreSite',
                'tie': ['sg13g2_tiehi', 'L_HI', 'sg13g2_tielo', 'L_LO'],
                'buffer': ['sg13g2_buf_1', 'A', 'X'],
                'driving_cell': ['sg13g2_buf_4', 'X'],
                'output_load_pf': 0.006,
                'tap_cell': '', 'endcap_cell': '', 'tap_distance_um': 0,      # no tap or end-cap cells
                'fill_cells': ['sg13g2_decap_*', 'sg13g2_fill_1', 'sg13g2_fill_2'],
                'cts_root_buffer': 'sg13g2_buf_16',
                'cts_buffers': ['sg13g2_buf_8', 'sg13g2_buf_4', 'sg13g2_buf_2'],
                'pg_connect': [['VPWR', '^VDD$', 'power'], ['VGND', '^VSS$', 'ground']],
                'view_kinds': 'decap=decap,fill=fill,tiehi=tie,tielo=tie',
                'view_inst_kinds': 'clkbuf_=clock,clkload=clock',    # the clock tree uses plain buffers
                # sign-off timing corners per supply: slow (setup), typical, fast (hold); LibreLane's STA_CORNERS
                'signoff_sets': [['slow_1p08V_125C', 'typ_1p20V_25C', 'fast_1p32V_m40C'],
                                 ['slow_1p35V_125C', 'typ_1p50V_25C', 'fast_1p65V_m40C']],
                # the only set/reset flip-flop: on the PDK's dont-use list (IHP marks it obsolete and its liberty
                # has dont_use : true); when a project's dont_use list allows it, async-set registers are mapped
                # to it with this techmap (dfflibmap cannot use its scan-mux next state)
                'async_set_map': ['sg13g2_sdfbbp_1', 'sg13g2_async_set_map.v'],
                'files': {
                    'tech_lef': 'libs.ref/{scl}/lef/sg13g2_tech.lef',
                    'cell_lef': 'libs.ref/{scl}/lef/{scl}.lef',
                    'cell_gds': 'libs.ref/{scl}/gds/{scl}.gds',
                    'lib_plain': 'libs.ref/{scl}/lib/{scl}_{corner}.lib',
                    'tracks': 'libs.tech/librelane/{scl}/tracks.info',
                    'synth_excluded': 'libs.tech/librelane/{scl}/synth_exclude.cells',
                    'pnr_excluded': 'libs.tech/librelane/{scl}/pnr_exclude.cells',
                    'latch_map': 'libs.tech/librelane/{scl}/latch_map.v',
                    'tribuf_map': 'libs.tech/librelane/{scl}/tribuff_map.v',
                    'cell_spice': 'libs.ref/{scl}/spice/{scl}.spice',
                    'cell_cdl': 'libs.ref/{scl}/cdl/{scl}.cdl',
                },
            },
        },
        'files': {
            'lyp': 'libs.tech/klayout/tech/sg13g2.lyp',
            'lyt': 'libs.tech/klayout/tech/sg13g2.lyt',
            'layer_map': 'libs.tech/klayout/tech/sg13g2.map',
            'drc_deck': 'libs.tech/klayout/tech/drc/ihp-sg13g2.drc',
            'lvs_deck': 'libs.tech/klayout/tech/lvs/sg13g2.lvs',
            'magicrc': 'libs.tech/magic/ihp-sg13g2.magicrc',
            'netgen_setup': 'libs.tech/netgen/ihp-sg13g2_setup.tcl',
            'rcx_rules': 'libs.tech/librelane/openrcx/IHP_rcx_patterns.rules',
        },
        'pin_layers': {'h': 'Metal3', 'v': 'Metal2'},
        'route_layers': {'signal': 'Metal2-TopMetal2', 'clock': 'Metal2-TopMetal2'},
        # LibreLane's LAYERS_RC (OpenROAD's RC fit) and VIAS_R
        'rc': {'layers': [['Metal1', '8.54576E-03', '1e-10'], ['Metal2', '2.53519E-03', '1.69121E-04'],
                          ['Metal3', '1.54329E-03', '1.82832E-04'], ['Metal4', '6.31424E-04', '1.66454E-04'],
                          ['Metal5', '6.84051E-04', '8.57431E-05']],
               'vias': [['Cont', '2.2E-3'], ['Via1', '2.0E-3'], ['Via2', '2.0E-3'], ['Via3', '2.0E-3'],
                        ['Via4', '2.0E-3'], ['TopVia1', '0.4E-3'], ['TopVia2', '0.22E-3']],
               'signal_layer': 'Metal2', 'clock_layer': 'Metal5'},
        # Metal1 rails, TopMetal1 vertical and TopMetal2 horizontal stripes, 2.2 um wide and 4.0 um apart
        # (LibreLane; its pitch 75.6 um is the upper limit)
        'pdn': {'rail_layer': 'Metal1', 'rail_width': 0.44, 'v_layer': 'TopMetal1', 'h_layer': 'TopMetal2',
                'width': 2.2, 'spacing': 4.0, 'pitch_min': 16.0, 'pitch_max': 75.6,
                'connect': [['Metal1', 'TopMetal1'], ['TopMetal1', 'TopMetal2']]},
        'min_core_um': 30.0,
        'core_on_row_grid': True,      # core margin in y a multiple of the row height (see floorplan_geometry)
        # a label on every stripe of the power pins, so LVS sees a stripe cut off from its net (def2gds.py)
        'label_pin_shapes': True,
        'view_stack': ['NWell.drawing', 'PWell.drawing', 'Activ.drawing', 'GatPoly.drawing', 'Cont.drawing',
                       'Metal1.drawing', 'Via1.drawing', 'Metal2.drawing', 'Via2.drawing', 'Metal3.drawing',
                       'Via3.drawing', 'Metal4.drawing', 'Via4.drawing', 'Metal5.drawing', 'TopVia1.drawing',
                       'TopMetal1.drawing', 'TopVia2.drawing', 'TopMetal2.drawing'],
        'view_shown': ['prBoundary.boundary'],
        'drc_engines': ['klayout', 'magic'],
        # LibreLane's settings: the deck's main tables (FEOL, BEOL, off-grid, angle, pin, forbidden layers),
        # recommended rules off; density, antenna and the untested extra rules are separate decks, not run
        'drc_klayout': {'title': 'main rule tables: FEOL, BEOL, off-grid, angle, pin, forbidden; no density',
                        'short': 'main tables',
                        'defines': [['input', '{gds}'], ['topcell', '{top}'], ['report', '{report}'],
                                    ['log', '{log}'], ['run_mode', 'deep'], ['no_recommended', 'true'],
                                    ['threads', '{threads}']]},
        'lvs': 'klayout',
        # label connectivity check (klayout/label_nets.py): GatPoly, Cont, Metal1, Via1, ..., TopVia2, TopMetal2
        # from the bottom up, and the text layer of each metal
        'label_check': {'stack': ['5/0', '6/0', '8/0', '19/0', '10/0', '29/0', '30/0', '49/0', '50/0', '66/0',
                                  '67/0', '125/0', '126/0', '133/0', '134/0'],
                        'texts': ['8/0:8/25', '10/0:10/25', '30/0:30/25', '50/0:50/25', '67/0:67/25',
                                  '126/0:126/25', '134/0:134/25']},
        'required': ['tech_lef', 'cell_lef', 'cell_gds', 'tracks', 'lyp', 'layer_map', 'drc_deck', 'lvs_deck',
                     'cell_cdl', 'magicrc'],
    },
}


# ---------------------------------------------------------------- helpers

def emit(event, **kw):
    kw['event'] = event
    sys.stdout.write('##HDLPHY ' + json.dumps(kw) + '\n')
    sys.stdout.flush()


def die(msg):
    emit('error', message=msg)
    sys.stderr.write('hdlphy: ' + msg + '\n')
    sys.exit(EXIT_USAGE)


def find_tool(name, cfg):
    """A tool from the config, $HDLPHY_<NAME>, ~/eda/tools, the OSS CAD Suite, then PATH."""
    custom = (cfg.get('tools') or {}).get(name) or os.environ.get('HDLPHY_' + name.upper())
    cands = []
    if custom:
        cands.append(os.path.join(custom, name) if os.path.isdir(custom) else custom)
    if name == 'klayout':
        cands.append('/usr/bin/klayout')   # the plain binary; ~/.local/bin/klayout may be a PDK launcher
    cands += [os.path.join(HOME, 'eda', 'tools', name, 'bin', name),
              os.path.join(HOME, 'oss-cad-suite', 'bin', name), '/opt/oss-cad-suite/bin/' + name]
    for c in cands:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return shutil.which(name)


def resolve_pdk(cfg, strict=True):
    """Fills in the library and corner defaults of the config's PDK and checks the combination.
    Returns (pdk entry, library entry). With strict=False an unknown PDK or library falls back to the default."""
    names = ', '.join(sorted(PDKS))
    if cfg.get('pdk') not in PDKS:
        if strict:
            die('unknown PDK "%s" (supported: %s)' % (cfg.get('pdk'), names))
        cfg['pdk'] = DEFAULTS['pdk']
    pdk = PDKS[cfg['pdk']]
    if not cfg.get('scl'):
        cfg['scl'] = pdk['default_scl']
    if cfg['scl'] not in pdk['libraries']:
        if strict:
            others = [p for p, e in sorted(PDKS.items()) if cfg['scl'] in e['libraries']]
            die('standard-cell library "%s" is not a library of %s (valid: %s)%s' % (
                cfg['scl'], cfg['pdk'], ', '.join(sorted(pdk['libraries'])),
                '; it belongs to %s' % others[0] if others else ''))
        cfg['scl'] = pdk['default_scl']
    lib = pdk['libraries'][cfg['scl']]
    if not cfg.get('corner'):
        cfg['corner'] = lib['default_corner']
    return pdk, lib


def pdk_files(cfg):
    pdk, lib = resolve_pdk(cfg, strict=False)
    root = os.path.join(os.path.expanduser(cfg['pdk_root']), cfg['pdk'])
    f = {'pdk_dir': root}
    for k, rel in list(lib['files'].items()) + list(pdk['files'].items()):
        f[k] = os.path.join(root, *rel.format(scl=cfg['scl'], corner=cfg['corner']).split('/'))
    f['lib_gz'] = f['lib_plain'] + '.gz'
    return f


CORNER_PATTERNS = [
    # SKY130: tt_025C_1v80, ff_n40C_1v95, ...
    (r'^(tt|ff|ss|fs|sf)_(n?)(\d+)C_(\d+)v(\d+)$',
     lambda m: (m.group(1), (-1 if m.group(2) else 1) * int(m.group(3)), float('%s.%s' % (m.group(4), m.group(5))))),
    # IHP: typ_1p20V_25C, slow_1p08V_125C, fast_1p32V_m40C
    (r'^(typ|fast|slow)_(\d+)p(\d+)V_(m?)(\d+)C$',
     lambda m: (m.group(1), (-1 if m.group(4) else 1) * int(m.group(5)), float('%s.%s' % (m.group(2), m.group(3))))),
]
PROCESS_NAMES = {'tt': 'typical', 'typ': 'typical', 'ff': 'fast', 'fast': 'fast', 'ss': 'slow', 'slow': 'slow',
                 'fs': 'fast n / slow p', 'sf': 'slow n / fast p'}


def corner_info(name):
    """{'name', 'process', 'temp_c', 'voltage_v', 'label'} for a corner name (process etc. None if unknown)."""
    for pat, fn in CORNER_PATTERNS:
        m = re.match(pat, name)
        if m:
            proc, temp, volt = fn(m)
            return {'name': name, 'process': proc, 'temp_c': temp, 'voltage_v': volt,
                    'label': '%s (%s, %d °C, %.2f V)' % (PROCESS_NAMES.get(proc, proc).capitalize(), proc, temp, volt)}
    return {'name': name, 'process': None, 'temp_c': None, 'voltage_v': None, 'label': name}


def available_corners(cfg_pdk_root, pdk_name, scl):
    """Corners of a library whose liberty file (plain or gzip) exists, sorted by name (CCS-noise variants left out)."""
    rel = PDKS[pdk_name]['libraries'][scl]['files']['lib_plain'].format(scl=scl, corner='\x00')
    folder, name = rel.rsplit('/', 1)
    head, tail = name.split('\x00')
    pat = re.compile(r'^%s(\w+)%s(\.gz)?$' % (re.escape(head), re.escape(tail)))
    try:
        names = os.listdir(os.path.join(os.path.expanduser(cfg_pdk_root), pdk_name, *folder.split('/')))
    except OSError:
        return []
    return sorted({m.group(1) for m in map(pat.match, names) if m and not m.group(1).endswith('_ccsnoise')})


def lef_site(files, site):
    """(width, height) in um of a placement site, from the technology or the cell LEF."""
    for key in ('tech_lef', 'cell_lef'):
        try:
            text = open(files[key], errors='replace').read()
        except OSError:
            continue
        m = re.search(r'^\s*SITE\s+%s\b(.*?)^\s*END\s+%s\b' % (re.escape(site), re.escape(site)), text, re.M | re.S)
        if m:
            s = re.search(r'\bSIZE\s+([0-9.]+)\s+BY\s+([0-9.]+)', m.group(1))
            if s:
                return float(s.group(1)), float(s.group(2))
    die('placement site %s not found in %s or %s' % (site, files['tech_lef'], files['cell_lef']))


def track_pitches(files):
    """{layer: {'X': pitch, 'Y': pitch}} from the PDK's tracks.info."""
    out = {}
    for line in open(files['tracks']):
        w = line.split()
        if len(w) >= 4 and w[1] in ('X', 'Y'):
            out.setdefault(w[0], {})[w[1]] = float(w[3])
    return out


def read_patterns(path):
    if not os.path.isfile(path):
        return []
    out = []
    for line in open(path):
        line = line.split('#', 1)[0].strip()
        if line:
            out.extend(line.split())
    return out


def dont_use_cells(cfg, files):
    """Cells synthesis and the OpenROAD stages must not use: the config's dont_use list, else the PDK's."""
    if cfg.get('dont_use') is None:
        return read_patterns(files['synth_excluded'])
    return list(cfg['dont_use'])


def is_dont_use(cell, patterns):
    return any(fnmatch.fnmatchcase(cell, pat) for pat in patterns)


def name_list(cfg, key, what):
    """A config key that holds a list of names: a list of strings, a space-separated string, or None."""
    v = cfg.get(key)
    if isinstance(v, str):
        v = v.split()
    if v is not None and not (isinstance(v, list) and all(isinstance(x, str) for x in v)):
        die('%s must be a list of %s (or null for the default)' % (key, what))
    cfg[key] = v


def load_config(path):
    with open(path) as fh:
        user = json.load(fh)
    cfg = json.loads(json.dumps(DEFAULTS))
    cfg.update({k: v for k, v in user.items() if v is not None})
    cfg['config_path'] = os.path.abspath(path)
    cfg['run_dir'] = os.path.abspath(cfg.get('run_dir') or os.path.dirname(os.path.abspath(path)))
    base = os.path.dirname(cfg['config_path'])
    cfg['sources'] = [os.path.normpath(os.path.join(base, os.path.expanduser(s))) for s in cfg['sources']]
    cfg['include_dirs'] = [os.path.normpath(os.path.join(base, os.path.expanduser(s))) for s in cfg['include_dirs']]
    if not cfg.get('top'):
        die('no top module in the config')
    cfg['design'] = cfg.get('design') or cfg['top']
    name_list(cfg, 'dont_use', 'cell names or patterns')
    name_list(cfg, 'signoff_corners', 'corner names')
    name_list(cfg, 'repair_corners', 'corner names')
    for k in ('clock_uncertainty_setup_ns', 'clock_uncertainty_hold_ns', 'repair_hold_margin_ns'):
        try:
            v = float(cfg[k])
        except (TypeError, ValueError):
            v = -1.0
        if not (0.0 <= v < 1e6):
            die('%s must be a number of ns >= 0 (found %r)' % (k, cfg[k]))
        cfg[k] = v
    if cfg.get('extra_sdc'):
        cfg['extra_sdc'] = os.path.normpath(os.path.join(base, os.path.expanduser(str(cfg['extra_sdc']))))
    else:
        cfg['extra_sdc'] = None
    resolve_pdk(cfg)
    return cfg


def paths(cfg):
    run = cfg['run_dir']
    p = {'run': run, 'results': os.path.join(run, 'results'), 'reports': os.path.join(run, 'reports'),
         'logs': os.path.join(run, 'logs'), 'tmp': os.path.join(run, 'tmp')}
    for d in p.values():
        os.makedirs(d, exist_ok=True)
    return p


def plain_liberty(cfg, files, p):
    """OpenROAD and ABC read an uncompressed copy of the corner's liberty file."""
    if os.path.isfile(files['lib_plain']):
        return files['lib_plain']
    out = os.path.join(p['results'], os.path.basename(files['lib_plain']))
    if not os.path.isfile(out) or os.path.getmtime(out) < os.path.getmtime(files['lib_gz']):
        if not os.path.isfile(files['lib_gz']):
            die('liberty file not found: ' + files['lib_gz'])
        with gzip.open(files['lib_gz'], 'rb') as src, open(out + '.tmp', 'wb') as dst:
            shutil.copyfileobj(src, dst)
        os.replace(out + '.tmp', out)
    return out


def run_tool(stage, args, log_path, env=None, cwd=None, append=False):
    """Runs a tool, echoing its output and keeping it in the stage log. Returns the exit code."""
    with open(log_path, 'a' if append else 'w') as log:
        log.write('$ ' + ' '.join(args) + '\n')
        log.flush()
        try:
            # stdin closed: Magic waits for input when its stdin is open
            proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    env=env, cwd=cwd, bufsize=1, universal_newlines=True, errors='replace')
        except OSError as e:
            log.write(str(e) + '\n')
            emit('log', stage=stage, text='could not start %s: %s' % (args[0], e))
            return 127
        for line in proc.stdout:
            log.write(line)
            sys.stdout.write(line)
        sys.stdout.flush()
        return proc.wait()


def load_metrics(p):
    """reports/metrics.json ({} when missing or unreadable)."""
    try:
        return json.load(open(os.path.join(p['reports'], 'metrics.json')))
    except (OSError, ValueError):
        return {}


def save_metrics(p, stage, values):
    path = os.path.join(p['reports'], 'metrics.json')
    data = {}
    if os.path.isfile(path):
        try:
            data = json.load(open(path))
        except ValueError:
            data = {}
    data.setdefault(stage, {}).update(values)
    with open(path, 'w') as fh:
        json.dump(data, fh, indent=1)
    emit('metrics', stage=stage, values=values)


# ---------------------------------------------------------------- constraints

def write_sdc(cfg, p):
    lib = PDKS[cfg['pdk']]['libraries'][cfg['scl']]
    period = float(cfg['clock_period_ns'])
    clk = (cfg.get('clock_port') or '').strip()
    lines = ['# Written by HDLPhy. Clock period %.4g ns.' % period, 'set period %.6g' % period]
    if clk and cfg.get('has_clock', True):
        lines += ['create_clock -name core_clock -period $period [get_ports {%s}]' % clk,
                  'set inputs [all_inputs -no_clocks]']
    else:
        lines += ['# No clock port: a virtual clock times the input-to-output paths.',
                  'create_clock -name core_clock -period $period',
                  'set inputs [all_inputs]']
    lines += [
        # setup and hold separately (config keys clock_uncertainty_setup_ns, clock_uncertainty_hold_ns)
        'set_clock_uncertainty -setup %g [all_clocks]' % cfg['clock_uncertainty_setup_ns'],
        'set_clock_uncertainty -hold %g [all_clocks]' % cfg['clock_uncertainty_hold_ns'],
        'set_input_delay [expr {$period * 0.2}] -clock core_clock $inputs',
        'set_output_delay [expr {$period * 0.2}] -clock core_clock [all_outputs]',
        'set_driving_cell -lib_cell %s -pin %s $inputs' % tuple(lib['driving_cell']),
        'set_load %g [all_outputs]' % lib['output_load_pf'],
        'set_max_fanout 10 [current_design]',
        'set_max_transition 0.75 [current_design]',
    ]
    extra = cfg.get('extra_sdc')
    if extra:
        # the project's own constraints, after the generated ones so that they take precedence (a later
        # set_input_delay / set_output_delay on the same port replaces the default 20 %)
        try:
            text = open(extra, errors='replace').read()
        except OSError as e:
            die('SDC file (config key extra_sdc) cannot be read: %s (%s)' % (extra, e.strerror or e))
        lines += ['', '# ---- appended from %s (config key extra_sdc)' % extra, text.rstrip('\n'),
                  '# ---- end of %s' % os.path.basename(extra)]
    path = os.path.join(p['results'], 'constraints.sdc')
    with open(path, 'w') as fh:
        fh.write('\n'.join(lines) + '\n')
    return path


# ---------------------------------------------------------------- synthesis

def has_port(cfg, rtl_json, port):
    try:
        mods = json.load(open(rtl_json))['modules']
    except (OSError, ValueError, KeyError):
        return False
    m = mods.get(cfg['top'])
    return bool(m and port in m.get('ports', {}))


def source_base(srcs):
    """The deepest folder that holds every source file."""
    return os.path.commonpath([os.path.dirname(os.path.abspath(s)) for s in srcs])


def synth_workdir(p, src_base, lib, maps):
    """Working folder of yosys, <run>/tmp/synth, with links of fixed names to everything the script reads or
    writes: src (the folder that holds all sources), liberty.lib, results, reports, and the techmap files
    (maps: {link name: file}). The script then holds the
    same text in every project and run folder. With absolute paths in it, yosys numbered the netlist's wires
    differently for a different folder path (yosys 0.71; even an output path of different length changed
    them), and the placed and routed result changed with them."""
    work = fresh_dir(os.path.join(p['tmp'], 'synth'))
    links = [('src', src_base), ('liberty.lib', lib), ('results', p['results']), ('reports', p['reports'])]
    for name, target in links + sorted(maps.items()):
        os.symlink(os.path.abspath(target), os.path.join(work, name))
    return work


def stage_synth(cfg, files, p, tools):
    yosys = tools['yosys']
    if not yosys:
        die('yosys not found (expected ~/eda/tools/yosys/bin/yosys or on PATH)')
    srcs = cfg['sources']
    if not srcs:
        die('no source files')
    for s in srcs:
        if not os.path.isfile(s):
            die('source file not found: ' + s)
        if s.lower().endswith(('.vhd', '.vhdl')):
            die('VHDL needs the GHDL yosys plugin, which is not installed: ' + os.path.basename(s))
    lib = plain_liberty(cfg, files, p)
    r = p['results']
    excluded = dont_use_cells(cfg, files)
    dont_use = ' '.join('-dont_use %s' % pat for pat in excluded)
    # every path in the script relative to yosys's working folder (synth_workdir), so that the script and the
    # netlist do not depend on where the project and the run folder are
    src_base = source_base(srcs)
    pdk = PDKS[cfg['pdk']]
    cl = pdk['libraries'][cfg['scl']]
    amap = cl.get('async_set_map')
    maps = {k + '.v': files[k] for k in ('tribuf_map', 'latch_map') if os.path.isfile(files[k])}
    if amap and not is_dont_use(amap[0], excluded):
        maps['async_set_map.v'] = os.path.join(TECHMAP, amap[1])
    work = synth_workdir(p, src_base, lib, maps)
    def src_rel(path):
        return os.path.join('src', os.path.relpath(path, src_base))
    lib_rel = 'liberty.lib'
    incs = ' '.join('-I"%s"' % src_rel(d) for d in cfg['include_dirs'])
    defs = ' '.join('-D%s' % k if v in (None, '', True) else '-D%s=%s' % (k, v) for k, v in cfg['defines'].items())
    period_ps = int(round(float(cfg['clock_period_ns']) * 1000))
    prefix = cl['cell_prefix']
    emit('log', stage='synth', text='yosys runs in tmp/synth: src = %s, liberty.lib = %s' % (src_base, lib))
    ys = ['# Written by HDLPhy. Run in <run>/tmp/synth, whose links src (the folder of the sources), liberty.lib,',
          '# results and reports keep this script free of absolute paths (synth_workdir in hdlphy_flow.py).',
          'read_liberty -lib -ignore_miss_dir -setattr blackbox "%s"' % lib_rel]
    for s in srcs:
        sv = '-sv' if s.lower().endswith(('.sv', '.svh')) else ''
        ys.append('read_verilog -defer %s %s %s "%s"' % (sv, incs, defs, src_rel(s)))
    params = ' '.join('-set %s %s' % (k, v) for k, v in (cfg.get('params') or {}).items())
    if params:
        ys.append('chparam %s %s' % (params, cfg['top']))
    ys += [
        'hierarchy -check -top %s' % cfg['top'],
        '# RTL view: the elaborated design, before technology mapping',
        'prep -top %s' % cfg['top'],
        'write_json "results/rtl.json"',
        '# Synthesis to %s standard cells' % pdk['short'],
        'synth -top %s %s' % (cfg['top'], '-flatten' if cfg.get('flatten', True) else ''),
    ]
    for k in ('tribuf_map', 'latch_map'):
        if k + '.v' in maps:
            ys.append('techmap -map "%s.v"' % k)
    if 'async_set_map.v' in maps:
        # registers with an asynchronous set onto the library's set/reset flip-flop (see the map file)
        ys.append('techmap -map "async_set_map.v"')
        emit('log', stage='synth', text='%s allowed (not in dont_use): registers with an asynchronous set are mapped to it' % amap[0])
    ys += [
        'dfflibmap -liberty "%s" %s' % (lib_rel, dont_use),
        'opt -purge',
        'abc %s -liberty "%s" %s' % ('-D %d' % period_ps if period_ps > 0 else '', lib_rel, dont_use),
        'setundef -zero',
        'splitnets',
        'opt_clean -purge',
        'hilomap -singleton -hicell %s %s -locell %s %s' % tuple(cl['tie']),
        'insbuf -buf %s %s %s' % tuple(cl['buffer']),
        'opt_clean -purge',
        'hierarchy -top %s' % cfg['top'],
        # name the internal ($...) cells and wires _N_ here, so netlist.v (what OpenROAD places) and gate.json
        # (what the schematic draws) carry the same instance names: needed for cross-probing between the tabs
        'rename -enumerate',
        'check',
        'tee -o "reports/synth_stat.txt" stat -liberty "%s"' % lib_rel,
        'write_verilog -noattr -noexpr -nohex -nodec -defparam "results/netlist.v"',
        'write_json "results/gate.json"',
    ]
    script = os.path.join(r, 'synth.ys')
    with open(script, 'w') as fh:
        fh.write('\n'.join(ys) + '\n')
    rc = run_tool('synth', [yosys, '-s', os.path.join('results', 'synth.ys')], os.path.join(p['logs'], '1_synth.log'),
                  cwd=work)
    if rc != 0:
        return False
    emit('artifact', stage='synth', kind='schematic', view='rtl', path=os.path.join(r, 'rtl.json'))
    emit('artifact', stage='synth', kind='schematic', view='gate', path=os.path.join(r, 'gate.json'))
    # metrics from the stat report
    stat = open(os.path.join(p['reports'], 'synth_stat.txt')).read()
    m = {}
    a = re.findall(r'Chip area for (?:top )?module.*?:\s*([0-9.]+)', stat)
    if a:
        m['cell_area_um2'] = float(a[-1])
    n = re.findall(r'^\s*([0-9]+)\s+[0-9.E+-]*\s*cells\s*$', stat, re.M) or re.findall(r'Number of cells:\s*([0-9]+)', stat)
    if n:
        m['cells'] = int(n[-1])
    cells = {}
    for cnt, name in re.findall(r'^\s*([0-9]+)\s+(?:[0-9.E+-]+\s+)?(%s\S+)\s*$' % re.escape(prefix), stat, re.M):
        cells[name] = cells.get(name, 0) + int(cnt)
    if cells:
        m['cells_by_type'] = cells
        m['cells'] = sum(cells.values())
        m['flops'] = sum(v for k, v in cells.items() if re.search(cl['flop_pattern'], k))  # flip-flops, latches (not dlygate)
    m['has_clock'] = has_port(cfg, os.path.join(r, 'rtl.json'), cfg.get('clock_port') or '')
    save_metrics(p, 'synth', m)
    return True


# ---------------------------------------------------------------- OpenROAD stages

EDGES = ('left', 'right', 'top', 'bottom')
# Edge length per I/O pin: the pin placer keeps pins two routing tracks apart, on the horizontal pin layer on the
# left/right edges and on the vertical pin layer on the top/bottom edges (SKY130: met3, 0.68 um pitch, and met2,
# 0.46 um; IHP: Metal3, 0.42 um, and Metal2, 0.48 um); it also keeps ~1 um clear of each corner.
PIN_CORNER_UM = 1.0


def pin_steps(cfg, files):
    """Edge length per I/O pin on each die edge (um): two tracks of the edge's pin layer."""
    layers = PDKS[cfg['pdk']]['pin_layers']
    tracks = track_pitches(files)
    try:
        h, v = 2 * tracks[layers['h']]['Y'], 2 * tracks[layers['v']]['X']
    except KeyError:
        die('pin layers %s/%s not in %s' % (layers['h'], layers['v'], files['tracks']))
    return {'left': h, 'right': h, 'top': v, 'bottom': v}


def pin_sides(cfg, has_clock):
    """{'input': edge, 'output': edge, 'clock': edge}, each one of EDGES or 'any'."""
    def edge(key, default):
        v = str(cfg.get(key) or default).strip().lower()
        return v if v in EDGES else 'any'
    sides = {'input': edge('pin_input_side', 'any'), 'output': edge('pin_output_side', 'any')}
    clk = str(cfg.get('pin_clock_side') or 'inputs').strip().lower()
    sides['clock'] = sides['input'] if clk == 'inputs' else edge('pin_clock_side', 'any')
    if not has_clock:
        sides['clock'] = 'any'
    return sides


def bus_order(cfg):
    v = str(cfg.get('pin_bus_order') or 'free').strip().lower()
    return v if v in ('ascending', 'descending') else 'free'


def io_pin_counts(cfg, p, has_clock):
    """Pin (bit) counts of the top module's ports: input (without the clock), output, clock, other; and the
    buses as (group, bits) with group input, output or other."""
    n = {'input': 0, 'output': 0, 'clock': 0, 'other': 0}
    buses = []
    try:
        top = json.load(open(os.path.join(p['results'], 'gate.json')))['modules'][cfg['top']]
    except (OSError, ValueError, KeyError):
        return n, buses
    clk = (cfg.get('clock_port') or '').strip()
    for name, port in top['ports'].items():
        bits = len(port.get('bits', []))
        if has_clock and name == clk:
            n['clock'] += bits
            continue
        group = port.get('direction') if port.get('direction') in ('input', 'output') else 'other'
        n[group] += bits
        if bits > 1:
            buses.append((group, bits))
    return n, buses


def edge_um(n, e, steps):
    """Die edge length for n pins on edge e, with 25 % headroom and the corners kept clear."""
    return n * steps[e] * 1.25 + 2 * PIN_CORNER_UM + 2.0 if n else 0.0


def floorplan_geometry(cfg, files, p):
    """Die and core boxes (um) from the synthesized cell area and the target utilization, grown where
    needed so every die edge has room for the I/O pins assigned to it."""
    pdk = PDKS[cfg['pdk']]
    site_w, row_h = lef_site(files, pdk['libraries'][cfg['scl']]['site'])
    steps = pin_steps(cfg, files)
    met = json.load(open(os.path.join(p['reports'], 'metrics.json'))).get('synth', {})
    area = float(met.get('cell_area_um2') or 100.0)
    util = max(5.0, min(90.0, float(cfg['utilization']))) / 100.0
    ar = max(0.2, min(5.0, float(cfg['aspect_ratio'])))        # height / width
    core_area = area / util
    w = math.sqrt(core_area / ar)
    h = w * ar
    min_core = float(cfg.get('min_core_um') or pdk['min_core_um'])
    notes = []
    # the power grid needs room for one power/ground stripe pair at the first offset in each direction
    # (pdn_params with the smallest pitch): IHP 4.0 + 2 x 2.2 + 4.0 = 12.4 um, SKY130 3.4 + 2 x 1.6 + 1.7 = 8.3 um
    g = pdk['pdn']
    floor = g['pitch_min'] / 4.0 + 2 * g['width'] + g['spacing']
    if min_core < floor:
        notes.append('smallest core side raised from %.2f to %.2f um for the power stripes' % (min_core, floor))
        min_core = floor
    m = float(cfg['core_margin_um'])
    m = math.ceil(m / site_w) * site_w
    has_clock = bool(met.get('has_clock'))
    counts, buses = io_pin_counts(cfg, p, has_clock)
    n_io = sum(counts.values())
    sides = pin_sides(cfg, has_clock)
    if all(e == 'any' for e in sides.values()):
        # pins anywhere: about 1.5 um of edge per pin over the four sides
        min_side = max(min_core, n_io * 1.5 / 4.0)
        w, h = max(w, min_side), max(h, min_side)
    else:
        # pins per edge: the assigned groups, plus a quarter of the unassigned pins on every edge
        demand = {e: 0.0 for e in EDGES}
        loose = counts['other']
        for g in ('input', 'output', 'clock'):
            if sides[g] in EDGES:
                demand[sides[g]] += counts[g]
            else:
                loose += counts[g]
        for e in EDGES:
            demand[e] += loose / 4.0
        need_h = max(edge_um(demand['left'], 'left', steps), edge_um(demand['right'], 'right', steps)) - 2 * m   # core height
        need_w = max(edge_um(demand['top'], 'top', steps), edge_um(demand['bottom'], 'bottom', steps)) - 2 * m   # core width
        w0, h0 = max(w, min_core), max(h, min_core)
        w, h = max(w0, need_w), max(h0, need_h)
        if h > h0 + 1e-6:
            notes.append('core height raised to %.2f um (%s) for the left/right pins' % (math.ceil(h / row_h) * row_h, 'aspect ratio %.2g' % ar))
        if w > w0 + 1e-6:
            notes.append('core width raised to %.2f um (%s) for the top/bottom pins' % (math.ceil(w / site_w) * site_w, 'aspect ratio %.2g' % ar))
    # an ordered bus with no edge of its own needs one edge long enough for all its bits
    loose_bus = max([b for g, b in buses if sides.get(g, 'any') == 'any'] or [0]) if bus_order(cfg) != 'free' else 0
    if loose_bus:
        need_w, need_h = edge_um(loose_bus, 'top', steps) - 2 * m, edge_um(loose_bus, 'left', steps) - 2 * m
        if w < need_w and h < need_h:
            if (need_w - w) * h <= (need_h - h) * w:     # grow the side that costs less area
                w = need_w
                notes.append('core width raised to %.2f um for a %d-bit bus in bit order' % (math.ceil(w / site_w) * site_w, loose_bus))
            else:
                h = need_h
                notes.append('core height raised to %.2f um for a %d-bit bus in bit order' % (math.ceil(h / row_h) * row_h, loose_bus))
    w = math.ceil(w / site_w) * site_w
    h = math.ceil(h / row_h) * row_h
    # OpenROAD moves the core's lower edge up to a multiple of the row height (IFP-0028), which loses a row
    # unless the margin already is one; the SKY130 flow keeps its original geometry
    my = math.ceil(m / row_h - 1e-9) * row_h if pdk.get('core_on_row_grid') else m
    core = (m, my, m + w, my + h)
    die_box = (0.0, 0.0, round(core[2] + m, 2), round(core[3] + my, 2))
    core = tuple(round(v, 2) for v in core)
    return die_box, core, n_io, sides, notes


def pdn_params(cfg, core):
    """Power stripes scaled to the core, on the PDK's vertical and horizontal stripe layers (SKY130: met4/met5,
    1.6 um wide; IHP: TopMetal1/TopMetal2, 2.2 um wide; LibreLane's widths)."""
    g = PDKS[cfg['pdk']]['pdn']
    cw, ch = core[2] - core[0], core[3] - core[1]
    def pitch(span):
        # two stripes (power, ground) per pitch; at least ~2 pitches across the core, at most LibreLane's pitch
        return round(max(g['pitch_min'], min(g['pitch_max'], span / 2.0)), 2)
    pv, ph = pitch(cw), pitch(ch)
    return {'PDN_VPITCH': pv, 'PDN_VOFFSET': round(pv / 4.0, 2), 'PDN_HPITCH': ph, 'PDN_HOFFSET': round(ph / 4.0, 2),
            'PDN_WIDTH': g['width'], 'PDN_SPACING': g['spacing']}


def openroad_env(cfg, files, p, lib):
    pdk = PDKS[cfg['pdk']]
    cl = pdk['libraries'][cfg['scl']]
    g = pdk['pdn']
    env = dict(os.environ)
    env.update({
        'DESIGN': cfg['design'], 'TOP': cfg['top'],
        'RESULTS': p['results'], 'REPORTS': p['reports'], 'LOGS': p['logs'],
        'TECH_LEF': files['tech_lef'], 'CELL_LEF': files['cell_lef'], 'LIB': lib, 'CORNER': cfg['corner'],
        'SDC': os.path.join(p['results'], 'constraints.sdc'),
        'TRACKS_INFO': files['tracks'], 'SCL': cfg['scl'],
        'DONT_USE_CELLS': ' '.join(dont_use_cells(cfg, files)),
        'PLACE_DENSITY': str(cfg['place_density']),
        'CLOCK_PORT': (cfg.get('clock_port') or '').strip() if cfg.get('has_clock') else '',
        'HDLPHY_SCRIPTS': SCRIPTS,
        # the PDK (PDKS): site, cells, layers; lists are space-separated Tcl lists
        'SITE': cl['site'],
        'TAP_CELL': cl['tap_cell'], 'ENDCAP_CELL': cl['endcap_cell'], 'TAP_DISTANCE': str(cl['tap_distance_um']),
        'PG_CONNECT': ' '.join('%s {%s} {%s}' % tuple(c) for c in cl['pg_connect']),
        'PDN_RAIL_LAYER': g['rail_layer'], 'PDN_RAIL_WIDTH': str(g['rail_width']),
        'PDN_VLAYER': g['v_layer'], 'PDN_HLAYER': g['h_layer'],
        'PDN_CONNECT': ' '.join('%s %s' % tuple(c) for c in g['connect']),
        'LAYER_RC': ' '.join(' '.join(x) for x in pdk['rc']['layers']),
        'VIA_RC': ' '.join(' '.join(x) for x in pdk['rc']['vias']),
        'SIGNAL_RC_LAYER': pdk['rc']['signal_layer'], 'CLOCK_RC_LAYER': pdk['rc']['clock_layer'],
        'PIN_HLAYER': pdk['pin_layers']['h'], 'PIN_VLAYER': pdk['pin_layers']['v'],
        'ROUTE_SIGNAL_LAYERS': pdk['route_layers']['signal'], 'ROUTE_CLOCK_LAYERS': pdk['route_layers']['clock'],
        'CTS_ROOT_BUFFER': cl['cts_root_buffer'], 'CTS_BUFFERS': ' '.join(cl['cts_buffers']),
        'FILL_CELLS': ' '.join(cl['fill_cells']),
    })
    return env


def stage_openroad(stage, cfg, files, p, tools, extra_env=None):
    openroad = tools['openroad']
    if not openroad:
        die('openroad not found (expected ~/eda/tools/openroad/bin/openroad or on PATH)')
    lib = plain_liberty(cfg, files, p)
    # constraints from the current settings (clock period changes apply to any re-run stage)
    met = json.load(open(os.path.join(p['reports'], 'metrics.json'))).get('synth', {})
    cfg['has_clock'] = bool(met.get('has_clock'))
    write_sdc(cfg, p)
    env = openroad_env(cfg, files, p, lib)
    env.update({k: str(v) for k, v in (extra_env or {}).items()})
    script = os.path.join(SCRIPTS, stage + '.tcl')
    idx = STAGES.index(stage) + 1
    log = os.path.join(p['logs'], '%d_%s.log' % (idx, stage))
    rc = run_tool(stage, [openroad, '-exit', '-no_init', '-no_splash', '-threads', str(cfg['threads']), script],
                  log, env=env, cwd=p['run'])
    if rc != 0:
        return False
    out = open(log, errors='replace').read()
    m = {}
    for key, val in re.findall(r'^##HDLPHY-METRIC (\S+) (.*)$', out, re.M):
        try:
            m[key] = float(val)
        except ValueError:
            m[key] = val.strip()
    if stage == 'place':
        # PPL-0042: a pin group (ordered bus) found no place in its region and went to the placer's first-fit
        # fallback (PPL-0078 only means one section of an edge was full, and the next one is tried)
        bad = re.findall(r'^\[WARNING PPL-0*42\].*$', out, re.M)
        m['pin_group_warnings'] = len(bad)
        for line in bad[:5]:
            emit('log', stage=stage, text='pin placement: ' + line)
    if stage == 'route':
        # TritonRoute's summary after its last iteration
        v = re.findall(r'Number of violations = (\d+)', out)
        if v:
            m['drc_violations'] = int(v[-1])
        w = re.findall(r'^Total wire length = ([0-9.]+) um', out, re.M)
        if w:
            m['wirelength_um'] = float(w[-1])
        n = re.findall(r'^Total number of vias = (\d+)', out, re.M)
        if n:
            m['vias'] = int(n[-1])
    save_metrics(p, stage, m)
    return True


def stage_floorplan(cfg, files, p, tools):
    die_box, core, n_io, sides, notes = floorplan_geometry(cfg, files, p)
    extra = {'DIE_AREA': ' '.join('%.2f' % v for v in die_box), 'CORE_AREA': ' '.join('%.2f' % v for v in core)}
    extra.update(pdn_params(cfg, core))
    emit('log', stage='floorplan', text='die %s um, core %s um, %d I/O pins' % (extra['DIE_AREA'], extra['CORE_AREA'], n_io))
    if any(e != 'any' for e in sides.values()):
        emit('log', stage='floorplan', text='pin edges: inputs %(input)s, outputs %(output)s, clock %(clock)s' % sides)
    if bus_order(cfg) != 'free':
        emit('log', stage='floorplan', text='bus pins in %s bit order' % bus_order(cfg))
    for note in notes:
        emit('log', stage='floorplan', text=note)
    return stage_openroad('floorplan', cfg, files, p, tools, extra)


def stage_place(cfg, files, p, tools):
    met = json.load(open(os.path.join(p['reports'], 'metrics.json'))).get('synth', {})
    sides = pin_sides(cfg, bool(met.get('has_clock')))
    return stage_openroad('place', cfg, files, p, tools,
                          {'PIN_INPUT_SIDE': sides['input'], 'PIN_OUTPUT_SIDE': sides['output'],
                           'PIN_CLOCK_SIDE': sides['clock'], 'PIN_BUS_ORDER': bus_order(cfg)})


def signoff_corner_list(cfg):
    """Corners of the sign-off timing report: the config's signoff_corners, else the library's slow/typical/fast
    set that holds the configured corner, else the library's first set plus the configured corner."""
    if cfg.get('signoff_corners') is not None:
        names = list(cfg['signoff_corners'])
    else:
        sets = PDKS[cfg['pdk']]['libraries'][cfg['scl']].get('signoff_sets') or []
        chosen = [s for s in sets if cfg['corner'] in s]
        names = list(chosen[0]) if chosen else (list(sets[0]) if sets else []) + [cfg['corner']]
    return list(dict.fromkeys(names))


def repair_corner_list(cfg):
    """Corners of the timing repair: the config's repair_corners (empty: the configured corner), else the
    sign-off corners, else (sign-off turned off) the configured corner."""
    if cfg.get('repair_corners') is not None:
        names = list(cfg['repair_corners']) or [cfg['corner']]
    else:
        names = signoff_corner_list(cfg) or [cfg['corner']]
    return list(dict.fromkeys(names))


def corner_libs(cfg, files, p, corners, key):
    """(corner, liberty file) per corner; the configured corner's is the uncompressed copy the other stages read.
    key: the config key that chose the corners (for the message when a liberty file is missing)."""
    libs = []
    for c in corners:
        if c == cfg['corner']:
            libs.append((c, plain_liberty(cfg, files, p)))
            continue
        f = pdk_files(dict(cfg, corner=c))
        lib = f['lib_plain'] if os.path.isfile(f['lib_plain']) else f['lib_gz']
        if not os.path.isfile(lib):
            die('%s corner %s: liberty file not found: %s (corners of %s: %s)' % (
                key, c, f['lib_gz'], cfg['scl'], ', '.join(available_corners(cfg['pdk_root'], cfg['pdk'], cfg['scl']))))
        libs.append((c, lib))
    return libs


def repair_env(cfg, files, p, stage):
    """Environment of a stage that repairs timing: REPAIR_LIBS (corner, liberty file, ...) for one STA scene per
    repair corner; empty when the configured corner alone is repaired (the stage then reads LIB only, as the
    single-corner flow did). The corners are logged and recorded in the stage's metrics (repair_corners)."""
    corners = repair_corner_list(cfg)
    libs = corner_libs(cfg, files, p, corners, 'repair_corners')
    emit('log', stage=stage, text='timing repair corners: %s; hold margin %g ns' % (', '.join(
        '%s (%s)' % (c, corner_role(c)) for c in corners), cfg['repair_hold_margin_ns']))
    single = corners == [cfg['corner']]
    return ({'REPAIR_LIBS': '' if single else ' '.join('{%s} {%s}' % x for x in libs),
             'HOLD_MARGIN': '%g' % cfg['repair_hold_margin_ns']}, corners)


def corner_role(name):
    """What a corner is checked for: setup at the slow corner, hold at the fast one."""
    return {'slow': 'setup', 'fast': 'hold', 'typical': 'typical'}.get(PROCESS_NAMES.get(corner_info(name)['process']), 'other')


def signoff_sta(cfg, files, p, tools):
    """Sign-off timing of the routed design at several corners (signoff_corner_list), with parasitics extracted
    from the routed wires by OpenRCX where the PDK has rules (else estimated from the placement): setup and hold
    slack per corner in metrics.json (route.signoff) and reports/timing_signoff.rpt."""
    corners = signoff_corner_list(cfg)
    if not corners:
        emit('log', stage='route', text='sign-off timing: no corners (signoff_corners is empty), skipped')
        return True
    libs = corner_libs(cfg, files, p, corners, 'sign-off')
    rules = files.get('rcx_rules') if files.get('rcx_rules') and os.path.isfile(files['rcx_rules']) else ''
    para = 'OpenRCX extraction (%s)' % os.path.basename(rules) if rules else 'placement estimate (no OpenRCX rules in the PDK)'
    emit('log', stage='route', text='sign-off timing: %s; parasitics: %s' % (', '.join(corners), para))
    env = openroad_env(cfg, files, p, libs[0][1])
    env.update({'SIGNOFF_LIBS': ' '.join('{%s} {%s}' % x for x in libs), 'RCX_RULES': rules,
                'SIGNOFF_UNCERTAINTY': 'setup %g ns, hold %g ns' % (
                    cfg['clock_uncertainty_setup_ns'], cfg['clock_uncertainty_hold_ns'])})
    log = os.path.join(p['logs'], '5_route_signoff.log')
    rc = run_tool('route', [tools['openroad'], '-exit', '-no_init', '-no_splash', '-threads', str(cfg['threads']),
                            os.path.join(SCRIPTS, 'signoff.tcl')], log, env=env, cwd=p['run'])
    rows = {}
    for line in open(log, errors='replace'):
        w = line.split()
        if len(w) == 6 and w[0] == '##HDLPHY-SIGNOFF':
            rows[w[1]] = [None if x == 'none' else float(x) for x in w[2:]]
    if rc != 0 or set(rows) != set(corners):
        emit('log', stage='route', text='sign-off timing did not finish (exit code %d, logs/5_route_signoff.log)' % rc)
        return False
    out = []
    for c in corners:
        s_wns, s_tns, h_whs, h_tns = rows[c]
        out.append({'corner': c, 'role': corner_role(c), 'setup_wns': s_wns, 'setup_tns': s_tns,
                    'hold_whs': h_whs, 'hold_tns': h_tns})
    def worst(key):
        vals = [(r[key], r['corner']) for r in out if r[key] is not None]
        return min(vals) if vals else (None, None)
    sw, sc = worst('setup_wns')
    hw, hc = worst('hold_whs')
    # every negative slack, per corner and check (setup first), in the corner order of the report
    violations = [{'corner': r['corner'], 'check': check, 'slack_ns': r[key]}
                  for r in out for check, key in (('setup', 'setup_wns'), ('hold', 'hold_whs'))
                  if r[key] is not None and r[key] < 0]
    sign = {'parasitics': para, 'uncertainty_setup_ns': cfg['clock_uncertainty_setup_ns'],
            'uncertainty_hold_ns': cfg['clock_uncertainty_hold_ns'], 'corners': out,
            'setup_wns': sw, 'setup_corner': sc, 'hold_whs': hw, 'hold_corner': hc,
            'timing_met': not violations, 'violations': violations}
    for r in out:
        emit('log', stage='route', text='sign-off %-18s setup %s ns, hold %s ns' % (
            r['corner'], fmt_ns(r['setup_wns']), fmt_ns(r['hold_whs'])))
    save_metrics(p, 'route', {'signoff': sign})
    return True


def fmt_ns(v):
    return 'none' if v is None else '%+.3f' % v


def stage_route(cfg, files, p, tools):
    met = json.load(open(os.path.join(p['reports'], 'metrics.json'))).get('synth', {})
    env, corners = repair_env(cfg, files, p, 'route')
    env['HAS_CLOCK'] = '1' if bool(met.get('has_clock')) and bool(met.get('flops', 1)) else '0'
    if not stage_openroad('route', cfg, files, p, tools, env):
        return False
    save_metrics(p, 'route', {'repair_corners': corners, 'repair_hold_margin_ns': cfg['repair_hold_margin_ns']})
    return signoff_sta(cfg, files, p, tools)


def stage_cts(cfg, files, p, tools):
    met = json.load(open(os.path.join(p['reports'], 'metrics.json'))).get('synth', {})
    has_clock = bool(met.get('has_clock')) and bool(met.get('flops', 1))
    env, corners = repair_env(cfg, files, p, 'cts')
    env['HAS_CLOCK'] = '1' if has_clock else '0'
    ok = stage_openroad('cts', cfg, files, p, tools, env)
    if ok:
        save_metrics(p, 'cts', {'repair_corners': corners, 'repair_hold_margin_ns': cfg['repair_hold_margin_ns']})
    return ok


# ---------------------------------------------------------------- GDS and the layout view

def stage_view(cfg, files, p, tools, def_name, out_prefix, write_gds):
    klayout = tools['klayout']
    if not klayout:
        die('klayout not found')
    script = os.path.join(KLAYOUT_SCRIPTS, 'def2gds.py')
    args = [klayout, '-b', '-zz', '-r', script,
            '-rd', 'def_file=' + os.path.join(p['results'], def_name),
            '-rd', 'tech_lef=' + files['tech_lef'], '-rd', 'cell_lef=' + files['cell_lef'],
            '-rd', 'cell_gds=' + files['cell_gds'], '-rd', 'layer_map=' + files['layer_map'],
            '-rd', 'lyp=' + files['lyp'], '-rd', 'top=' + cfg['top'],
            '-rd', 'view_prefix=' + os.path.join(p['results'], out_prefix)]
    pdk = PDKS[cfg['pdk']]
    cl = pdk['libraries'][cfg['scl']]
    args += ['-rd', 'stack=' + ','.join(pdk['view_stack']), '-rd', 'shown=' + ','.join(pdk['view_shown']),
             '-rd', 'cell_prefix=' + cl['cell_prefix'], '-rd', 'kinds=' + cl['view_kinds'],
             '-rd', 'inst_kinds=' + cl['view_inst_kinds']]
    if pdk.get('label_pin_shapes'):
        args += ['-rd', 'label_pins=1']
    if write_gds:
        args += ['-rd', 'gds_out=' + os.path.join(p['results'], 'final.gds')]
    env = dict(os.environ)
    env.pop('KLAYOUT_PATH', None)
    log = os.path.join(p['logs'], '6_gds.log' if write_gds else 'view_%s.log' % out_prefix)
    rc = run_tool('gds', args, log, env=env)
    return rc == 0


def stage_gds(cfg, files, p, tools):
    ok = stage_view(cfg, files, p, tools, 'final.def', 'layout', True)
    if ok:
        gds = os.path.join(p['results'], 'final.gds')
        emit('artifact', stage='gds', kind='gds', path=gds)
        emit('artifact', stage='gds', kind='layout', path=os.path.join(p['results'], 'layout.json'))
        save_metrics(p, 'gds', {'gds_bytes': os.path.getsize(gds)})
    return ok


# ---------------------------------------------------------------- sign-off: DRC and LVS

def tcl_str(s):
    """A Tcl word for a path or name: braced, so spaces and $ need no escaping."""
    return '{' + str(s) + '}'


def fresh_dir(path):
    if os.path.isdir(path):
        shutil.rmtree(path)
    os.makedirs(path)
    return path


def magic_env(cfg):
    env = dict(os.environ)
    env['PDK_ROOT'] = os.path.expanduser(cfg['pdk_root'])   # the PDK's magicrc loads the tech file from $PDK_ROOT
    env['PDK'] = cfg['pdk']
    env.pop('MAGTYPE', None)
    return env


def need_files(files, keys):
    for k in keys:
        if not os.path.isfile(files[k]):
            die('PDK file not found: ' + files[k])


def lyrdb_counts(path):
    """Violation count per rule in a KLayout report database."""
    import xml.etree.ElementTree as ET
    counts = {}
    items = ET.parse(path).getroot().find('items')
    for item in (items if items is not None else []):
        rule = (item.findtext('category') or '?').strip().strip("'")
        counts[rule] = counts.get(rule, 0) + 1
    return counts


def lyrdb_rules(path):
    """Number of rules (categories) a KLayout report database lists: every rule the deck checked writes one,
    with or without violations, so this proves the rule tables ran."""
    import xml.etree.ElementTree as ET
    cats = ET.parse(path).getroot().find('categories')
    return len(list(cats.iter('category'))) if cats is not None else 0


def stage_drc(cfg, files, p, tools):
    """Full DRC of final.gds: the PDK's KLayout deck, and Magic's drc(full) rules where the PDK lists Magic."""
    pdk = PDKS[cfg['pdk']]
    engines = pdk['drc_engines']
    for t in engines:
        if not tools[t]:
            die('%s not found (needed for DRC)' % t)
    need_files(files, ['drc_deck'] + (['magicrc'] if 'magic' in engines else []))
    top, gds = cfg['top'], os.path.join(p['results'], 'final.gds')
    log = os.path.join(p['logs'], '7_drc.log')
    m = {}
    work = fresh_dir(os.path.join(p['tmp'], 'drc'))
    # KLayout: the PDK's deck with the switches of the PDK table
    lyrdb = os.path.join(p['reports'], 'drc_klayout.lyrdb')
    env = dict(os.environ)
    env.pop('KLAYOUT_PATH', None)
    kd = pdk['drc_klayout']
    subst = {'gds': gds, 'top': top, 'report': lyrdb, 'threads': '%d' % int(cfg['threads']),
             'log': os.path.join(work, 'drc_klayout.log')}
    args = [tools['klayout'], '-b', '-r', files['drc_deck']]
    for key, val in kd['defines']:
        args += ['-rd', '%s=%s' % (key, val.format(**subst))]
    emit('log', stage='drc', text='KLayout DRC: %s (%s)' % (os.path.basename(files['drc_deck']), kd['title']))
    rc = run_tool('drc', args, log, env=env)
    if rc != 0 or not os.path.isfile(lyrdb):
        emit('log', stage='drc', text='KLayout DRC did not finish (exit code %d)' % rc)
        return False
    kl = lyrdb_counts(lyrdb)
    m['drc_klayout'] = sum(kl.values())
    m['drc_klayout_rules'] = kl
    m['drc_klayout_rules_checked'] = lyrdb_rules(lyrdb)
    # the rule tables the IHP deck reports as started ("Starting 5.16. Metal1 table")
    tables = list(dict.fromkeys(re.findall(r"Starting (\S+ [^\n]*?) table", open(log, errors='replace').read())))
    if m['drc_klayout_rules_checked'] == 0:
        emit('log', stage='drc', text='KLayout DRC checked no rules: the deck did not run its rule tables')
        return False
    if 'magic' not in engines:
        m['drc_clean'] = 1 if m['drc_klayout'] == 0 else 0
        drc_summary(cfg, files, p, m, kl, tables)
        emit('artifact', stage='drc', kind='drc', path=lyrdb)
        save_metrics(p, 'drc', m)
        return True
    # Magic: its full rule set, on the whole hierarchy
    rpt = os.path.join(p['reports'], 'drc_magic.rpt')
    script = os.path.join(work, 'drc.tcl')
    with open(script, 'w') as fh:
        fh.write('\n'.join([
            '# Written by HDLPhy: Magic DRC of the final GDS',
            'gds read %s' % tcl_str(gds),
            'load %s' % tcl_str(top),
            'select top cell',
            'drc euclidean on',
            'drc style drc(full)',
            'drc check',
            'drc catchup',
            'set um [cif scale out]',
            'set total 0',
            'set fh [open %s w]' % tcl_str(rpt),
            'puts $fh "Magic DRC, style drc(full), top cell %s"' % top,
            'foreach {why boxes} [drc listall why] {',
            '  incr total [llength $boxes]',
            '  puts "##HDLPHY-DRC [llength $boxes] $why"',
            '  puts $fh "\n$why: [llength $boxes]"',
            '  foreach b [lrange $boxes 0 49] {',
            '    puts $fh [format "  %.3f %.3f %.3f %.3f um" {*}[lmap v $b {expr {$v * $um}}]]',
            '  }',
            '}',
            'puts $fh "\nTotal: $total"',
            'close $fh',
            'puts "##HDLPHY-DRC-TOTAL $total"',
            'quit -noprompt', '']))
    emit('log', stage='drc', text='Magic DRC: drc(full)')
    rc = run_tool('drc', [tools['magic'], '-dnull', '-noconsole', '-rcfile', files['magicrc'], script], log,
                  env=magic_env(cfg), cwd=work, append=True)
    out = open(log, errors='replace').read()
    total = re.findall(r'^##HDLPHY-DRC-TOTAL (\d+)', out, re.M)
    if rc != 0 or not total:
        emit('log', stage='drc', text='Magic DRC did not finish (exit code %d)' % rc)
        return False
    m['drc_magic'] = int(total[-1])
    m['drc_magic_rules'] = {why.strip(): int(n) for n, why in re.findall(r'^##HDLPHY-DRC (\d+) (.*)$', out, re.M)}
    m['drc_clean'] = 1 if m['drc_klayout'] == 0 and m['drc_magic'] == 0 else 0
    drc_summary(cfg, files, p, m, kl, tables)
    emit('artifact', stage='drc', kind='drc', path=lyrdb)
    save_metrics(p, 'drc', m)
    return True


def drc_summary(cfg, files, p, m, kl, tables):
    """reports/signoff_drc.rpt: one summary for the engines that ran."""
    kd = PDKS[cfg['pdk']]['drc_klayout']
    gds = os.path.join(p['results'], 'final.gds')
    lines = ['DRC of %s (top cell %s)' % (gds, cfg['top']), '',
             'KLayout, %s (%s): %d' % (os.path.basename(files['drc_deck']), kd['short'], m['drc_klayout'])]
    lines += ['  %-24s %d' % (k, v) for k, v in sorted(kl.items(), key=lambda kv: -kv[1])]
    lines.append('  rules checked: %d (%s)' % (m['drc_klayout_rules_checked'], kd['title']))
    if tables:
        lines.append('  rule tables run (%d): %s' % (len(tables), ', '.join(tables)))
    if 'drc_magic' in m:
        lines += ['', 'Magic, drc(full): %d' % m['drc_magic']]
        lines += ['  %-48s %d' % (k, v) for k, v in sorted(m['drc_magic_rules'].items(), key=lambda kv: -kv[1])]
        lines += ['', 'Locations: drc_klayout.lyrdb (open it in KLayout with the GDS) and drc_magic.rpt.']
    else:
        lines += ['', 'Locations: drc_klayout.lyrdb (open it in KLayout with the GDS).']
    with open(os.path.join(p['reports'], 'signoff_drc.rpt'), 'w') as fh:
        fh.write('\n'.join(lines) + '\n')


def stage_lvs(cfg, files, p, tools):
    """LVS: Magic extracts the devices and nets of final.gds, netgen compares them with final_pg.v, whose
    standard cells netgen reads from the PDK's transistor-level netlists (fill and tap cells are ignored).
    PDKs whose table says 'lvs': 'klayout' use the PDK's KLayout deck instead (stage_lvs_klayout)."""
    if PDKS[cfg['pdk']]['lvs'] == 'klayout':
        return stage_lvs_klayout(cfg, files, p, tools)
    for t in ('magic', 'netgen'):
        if not tools[t]:
            die('%s not found (needed for LVS)' % t)
    need_files(files, ('magicrc', 'netgen_setup', 'cell_spice'))
    top = cfg['top']
    gds, pg = os.path.join(p['results'], 'final.gds'), os.path.join(p['results'], 'final_pg.v')
    if not os.path.isfile(pg):
        die('LVS needs the power-aware netlist final_pg.v; run Routing again')
    log = os.path.join(p['logs'], '8_lvs.log')
    work = fresh_dir(os.path.join(p['tmp'], 'lvs'))
    spice = os.path.join(p['results'], 'extracted.spice')
    if os.path.isfile(spice):
        os.remove(spice)
    script = os.path.join(work, 'extract.tcl')
    with open(script, 'w') as fh:
        fh.write('\n'.join([
            '# Written by HDLPhy: Magic extraction of the final GDS for LVS',
            'gds read %s' % tcl_str(gds),
            'load %s' % tcl_str(top),
            'select top cell',
            'extract do local',
            'extract no capacitance', 'extract no coupling', 'extract no resistance', 'extract no adjust',
            '# no joining of nets by label name: an open net must show up as an LVS error',
            'extract unique',
            'extract all',
            'feedback save %s' % tcl_str(os.path.join(work, 'extract_feedback.txt')),
            'ext2spice lvs',
            'ext2spice -o %s %s' % (tcl_str(spice), tcl_str(top + '.ext')),
            'quit -noprompt', '']))
    emit('log', stage='lvs', text='Magic: extracting final.gds')
    rc = run_tool('lvs', [tools['magic'], '-dnull', '-noconsole', '-rcfile', files['magicrc'], script], log,
                  env=magic_env(cfg), cwd=work)
    if rc != 0 or not os.path.isfile(spice):
        emit('log', stage='lvs', text='Magic extraction did not finish (exit code %d)' % rc)
        return False
    m = {}
    w = re.findall(r'^Total of (\d+) warnings', open(log, errors='replace').read(), re.M)
    m['lvs_extract_warnings'] = int(w[-1]) if w else 0
    rpt = os.path.join(p['reports'], 'lvs.rpt')
    js = os.path.join(p['reports'], 'lvs.json')
    for f in (rpt, js):
        if os.path.isfile(f):
            os.remove(f)
    nscript = os.path.join(work, 'lvs.tcl')
    with open(nscript, 'w') as fh:
        fh.write('\n'.join([
            '# Written by HDLPhy: netgen LVS, layout (extracted) vs. source (final_pg.v)',
            'set layout [readnet spice %s]' % tcl_str(spice),
            'set source [readnet verilog /dev/null]',
            'readnet spice %s $source' % tcl_str(files['cell_spice']),
            'readnet verilog %s $source' % tcl_str(pg),
            'lvs "$layout %s" "$source %s" %s %s -json' % (top, top, tcl_str(files['netgen_setup']), tcl_str(rpt)),
            '']))
    emit('log', stage='lvs', text='netgen: layout vs. final_pg.v')
    rc = run_tool('lvs', [tools['netgen'], '-batch', 'source', nscript], log, cwd=work, append=True)
    if rc != 0 or not os.path.isfile(rpt):
        emit('log', stage='lvs', text='netgen did not finish (exit code %d)' % rc)
        return False
    text = open(rpt, errors='replace').read()
    final = re.findall(r'^Final result:\s*(.*)$', text, re.M)
    m['lvs_result'] = final[-1].strip() if final else 'no result'
    prop_errors = 'Property errors were found' in text
    bad_nets = bad_devices = pin_mm = 0
    try:
        circuits = json.load(open(js))
        topc = [c for c in circuits if c.get('name') == [top, top]] or circuits[-1:]
        c = topc[-1]
        bad_nets, bad_devices = len(c.get('badnets', [])), len(c.get('badelements', []))
        pins = c.get('pins') or [[], []]
        pin_mm = sum(1 for a, b in zip(*pins) if '(no matching pin)' in (a, b))
        devs = c.get('devices') or [[], []]
        m['lvs_layout_devices'] = sum(n for _, n in devs[0]) if devs else 0
        m['lvs_source_devices'] = sum(n for _, n in devs[1]) if len(devs) > 1 else 0
        nets = c.get('nets') or [0, 0]
        m['lvs_layout_nets'], m['lvs_source_nets'] = nets[0], nets[1]
    except (OSError, ValueError, KeyError, IndexError, TypeError) as e:
        emit('log', stage='lvs', text='could not read %s: %s' % (js, e))
        bad_nets = bad_devices = pin_mm = -1
    # netgen leaves pins that connect to no device out of lvs.json and still reports a match, but lists them
    # in the text report as "(no matching pin)": count them from there
    pin_mm = max(pin_mm, len(re.findall(r'\(no matching pin\)', text)))
    # "extract unique" renames a label found on pieces of metal that are not connected to each other to
    # NAME_uqN: e.g. a power strap cut off from the rest of VPWR, whose pin then powers nothing
    split = sorted({mm.group(1) for port in top_ports(spice, top) for mm in [re.match(r'^(.+)_uq\d+$', port)] if mm})
    m.update({'lvs_bad_nets': bad_nets, 'lvs_bad_devices': bad_devices, 'lvs_pin_mismatches': pin_mm,
              'lvs_property_errors': 1 if prop_errors else 0, 'lvs_split_pins': split})
    if split:
        emit('log', stage='lvs', text='pins labelled on unconnected pieces of metal: ' + ', '.join(split))
    m['lvs_match'] = 1 if ('match uniquely' in m['lvs_result'] and not prop_errors
                           and bad_nets == 0 and bad_devices == 0 and pin_mm == 0 and not split) else 0
    emit('artifact', stage='lvs', kind='lvs', path=rpt)
    save_metrics(p, 'lvs', m)
    return True


def stage_lvs_klayout(cfg, files, p, tools):
    """LVS with the PDK's KLayout deck (IHP: sg13g2.lvs, as LibreLane runs it): final.gds against final_pg.v,
    which is written as SPICE with the standard cells' transistor-level subcircuits from the PDK's CDL.
    The verdict comes from the cross-reference (klayout/lvsdb_report.py: every circuit, net, device, pin and
    cell instance matched, every top-level pin present) and from a check that no label sits on two pieces of
    metal (klayout/label_nets.py), which the deck's netlist simplification would hide."""
    if not tools['klayout']:
        die('klayout not found (needed for LVS)')
    need_files(files, ('lvs_deck', 'cell_cdl'))
    pdk = PDKS[cfg['pdk']]
    top = cfg['top']
    gds, pg = os.path.join(p['results'], 'final.gds'), os.path.join(p['results'], 'final_pg.v')
    if not os.path.isfile(pg):
        die('LVS needs the power-aware netlist final_pg.v; run Routing again')
    log = os.path.join(p['logs'], '8_lvs.log')
    work = fresh_dir(os.path.join(p['tmp'], 'lvs'))
    src = os.path.join(p['results'], 'final_pg.spice')
    lvsdb, ext = os.path.join(p['reports'], 'lvs.lvsdb'), os.path.join(p['results'], 'extracted.cir')
    rpt, js = os.path.join(p['reports'], 'lvs.rpt'), os.path.join(p['reports'], 'lvs.json')
    labels = os.path.join(p['reports'], 'lvs_labels.json')
    for f in (src, lvsdb, ext, rpt, js, labels):
        if os.path.isfile(f):
            os.remove(f)
    open(log, 'w').close()
    try:
        info = write_lvs_spice(pg, top, files['cell_cdl'], src)
    except (NetlistError, OSError) as e:
        emit('log', stage='lvs', text='final_pg.v cannot be compared: %s' % e)
        with open(log, 'a') as fh:
            fh.write('final_pg.v -> SPICE failed: %s\n' % e)
        return False
    emit('log', stage='lvs', text='source: final_pg.v as SPICE (%d instances, %d cell types from %s)' % (
        info['instances'], len(info['cells']), os.path.basename(files['cell_cdl'])))
    for pin in info['unconnected'][:10]:
        emit('log', stage='lvs', text='unconnected cell pin in final_pg.v: ' + pin)
    env = dict(os.environ)
    env.pop('KLAYOUT_PATH', None)
    # flag_missing_ports (strict top-pin mode) needs a newer KLayout than 0.30.0: the deck runs without it and
    # lvsdb_report.py checks the top-level pins from the cross-reference instead
    args = [tools['klayout'], '-b', '-r', files['lvs_deck'], '-rd', 'input=' + gds, '-rd', 'topcell=' + top,
            '-rd', 'schematic=' + src, '-rd', 'report=' + lvsdb, '-rd', 'target_netlist=' + ext,
            '-rd', 'log=' + os.path.join(work, 'lvs_klayout.log'), '-rd', 'run_mode=deep',
            '-rd', 'top_lvl_pins=true', '-rd', 'disable_tap_extraction=true', '-rd', 'ignore_top_ports_mismatch=true']
    emit('log', stage='lvs', text='KLayout LVS: %s, final.gds vs. final_pg.v' % os.path.basename(files['lvs_deck']))
    rc = run_tool('lvs', args, log, env=env, cwd=work, append=True)
    if rc != 0 or not os.path.isfile(lvsdb):
        emit('log', stage='lvs', text='KLayout LVS did not finish (exit code %d)' % rc)
        return False
    deck = 'Netlists match' if re.search(r'Netlists match', open(log, errors='replace').read()) else "Netlists don't match"
    rc = run_tool('lvs', [tools['klayout'], '-b', '-r', os.path.join(KLAYOUT_SCRIPTS, 'lvsdb_report.py'),
                          '-rd', 'lvsdb=' + lvsdb, '-rd', 'top=' + top, '-rd', 'json_out=' + js, '-rd', 'report=' + rpt],
                  log, env=env, append=True)
    if rc != 0 or not os.path.isfile(js):
        emit('log', stage='lvs', text='could not read the LVS database (exit code %d)' % rc)
        return False
    lc = pdk['label_check']
    rc = run_tool('lvs', [tools['klayout'], '-b', '-r', os.path.join(KLAYOUT_SCRIPTS, 'label_nets.py'),
                          '-rd', 'gds=' + gds, '-rd', 'top=' + top, '-rd', 'stack=' + ','.join(lc['stack']),
                          '-rd', 'texts=' + ','.join(lc['texts']), '-rd', 'json_out=' + labels],
                  log, env=env, append=True)
    if rc != 0 or not os.path.isfile(labels):
        emit('log', stage='lvs', text='label connectivity check did not finish (exit code %d)' % rc)
        return False
    s = json.load(open(js))
    split = sorted(set(json.load(open(labels)).get('split', [])) | set(s.get('split_pins', [])))
    m = {'lvs_result': deck,
         'lvs_layout_devices': s['layout_instances'], 'lvs_source_devices': s['source_instances'],
         'lvs_layout_nets': s['layout_nets'], 'lvs_source_nets': s['source_nets'],
         'lvs_layout_transistors': s['layout_transistors'], 'lvs_source_transistors': s['source_transistors'],
         'lvs_bad_nets': s['bad_nets'], 'lvs_bad_devices': s['bad_devices'], 'lvs_pin_mismatches': s['pin_mismatches'],
         'lvs_property_errors': 0, 'lvs_split_pins': split,
         'lvs_source_unconnected_pins': len(info['unconnected'])}
    if split:
        emit('log', stage='lvs', text='pins labelled on unconnected pieces of metal: ' + ', '.join(split))
        text = open(rpt).read().replace('Result: MATCH\n', 'Result: MISMATCH (labels on unconnected pieces of metal)\n', 1)
        with open(rpt, 'w') as fh:
            fh.write(text + '\nLabels on unconnected pieces of metal (label connectivity check): %s\n'
                     '  each of these pin names sits on more than one net: a piece of the net is cut off\n' % ', '.join(split))
    if info['unconnected']:
        with open(rpt, 'a') as fh:
            fh.write('\nCell pins left unconnected in final_pg.v: %s\n' % ', '.join(info['unconnected']))
    m['lvs_match'] = 1 if (s['match'] and deck == 'Netlists match' and not split) else 0
    emit('artifact', stage='lvs', kind='lvs', path=rpt)
    save_metrics(p, 'lvs', m)
    return True


# ---------------------------------------------------------------- structural Verilog -> SPICE (IHP LVS source)

class NetlistError(Exception):
    pass


def verilog_tokens(text):
    """Tokens of a structural Verilog netlist: identifiers (escaped ones without the backslash, tagged 'E'),
    numbers and punctuation, each as (kind, text, line)."""
    toks, i, n, line = [], 0, len(text), 1
    while i < n:
        c = text[i]
        if c == '\n':
            line += 1
            i += 1
        elif c.isspace():
            i += 1
        elif text.startswith('//', i):
            j = text.find('\n', i)
            i = n if j < 0 else j
        elif text.startswith('/*', i):
            j = text.find('*/', i + 2)
            if j < 0:
                raise NetlistError('line %d: unterminated comment' % line)
            line += text.count('\n', i, j)
            i = j + 2
        elif c == '\\':                       # escaped identifier: up to the next white space
            j = i + 1
            while j < n and not text[j].isspace():
                j += 1
            toks.append(('E', text[i + 1:j], line))
            i = j
        elif c.isalnum() or c in '_$\'':
            j = i
            while j < n and (text[j].isalnum() or text[j] in '_$\''):
                j += 1
            toks.append(('I', text[i:j], line))
            i = j
        else:
            toks.append(('P', c, line))
            i += 1
    return toks


def parse_structural_verilog(text, top):
    """The top module of a flat structural netlist (as OpenROAD's write_verilog writes it):
    {'ports': [bit names in port order], 'dirs': {bit: dir}, 'instances': [(cell, name, {pin: net or None}, line)],
     'assigns': [(lhs bit, rhs bit)]}. Buses are expanded to bits named base[i]."""
    toks = verilog_tokens(text)
    pos = [0]

    def peek(k=0):
        return toks[pos[0] + k] if pos[0] + k < len(toks) else ('EOF', '', toks[-1][2] if toks else 0)

    def take(expect=None):
        t = peek()
        if t[0] == 'EOF' or (expect is not None and t[1] != expect):
            raise NetlistError('line %d: expected %s, found %s' % (t[2], expect or 'more text', t[1] or 'end of file'))
        pos[0] += 1
        return t

    def number(tok):
        try:
            return int(tok[1])
        except ValueError:
            raise NetlistError('line %d: expected a number, found %s' % (tok[2], tok[1]))

    def rng():
        """Optional [msb:lsb] -> list of indices in declaration order (None: scalar)."""
        if peek()[1] != '[':
            return None
        take('[')
        msb = number(take())
        take(':')
        lsb = number(take())
        take(']')
        step = -1 if msb >= lsb else 1
        return list(range(msb, lsb + step, step))

    def bit(tok):
        """A net reference: name, name[i], or a constant / concatenation (rejected)."""
        if tok[0] == 'P' and tok[1] == '{':
            raise NetlistError('line %d: concatenations are not supported in cell connections' % tok[2])
        if tok[0] == 'I' and (tok[1][0].isdigit() or "'" in tok[1]):
            raise NetlistError('line %d: constant %s connected to a cell pin (expected a tie cell)' % (tok[2], tok[1]))
        if tok[0] not in ('I', 'E'):
            raise NetlistError('line %d: expected a net name, found %s' % (tok[2], tok[1]))
        name = tok[1]
        if peek()[1] == '[':
            take('[')
            idx = number(take())
            if peek()[1] == ':':
                raise NetlistError('line %d: bus slices are not supported in cell connections' % tok[2])
            take(']')
            name = '%s[%d]' % (name, idx)
        return name

    mod = None
    while peek()[0] != 'EOF':
        t = take()
        if t[1] == 'module':
            name = take()[1]
            if name == top:
                mod = True
                break
            while peek()[0] != 'EOF' and take()[1] != 'endmodule':
                pass
    if not mod:
        raise NetlistError('module %s not found' % top)
    header = []
    if peek()[1] == '(':
        take('(')
        while peek()[1] != ')':
            t = take()
            if t[0] in ('I', 'E'):
                header.append(t[1])
            elif t[1] != ',':
                raise NetlistError('line %d: unexpected %s in the port list' % (t[2], t[1]))
        take(')')
    take(';')
    decl, dirs, instances, assigns, wires = {}, {}, [], [], {}
    while True:
        t = take()
        kw = t[1]
        if kw == 'endmodule':
            break
        if kw in ('input', 'output', 'inout', 'wire', 'supply0', 'supply1', 'tri'):
            if peek()[1] in ('wire', 'reg'):
                take()
            idx = rng()
            while True:
                n = take()
                bits = [n[1]] if idx is None else ['%s[%d]' % (n[1], i) for i in idx]
                if kw in ('input', 'output', 'inout'):
                    decl[n[1]] = bits
                    for b in bits:
                        dirs[b] = kw
                else:
                    wires[n[1]] = bits
                if take()[1] == ';':
                    break
        elif kw == 'assign':
            lhs = bit(take())
            take('=')
            rhs = bit(take())
            take(';')
            assigns.append((lhs, rhs))
        elif t[0] in ('I', 'E'):
            cell, line = kw, t[2]
            if peek()[1] == '#':
                raise NetlistError('line %d: parameterized instance of %s' % (line, cell))
            inst = take()[1]
            take('(')
            pins = {}
            while peek()[1] != ')':
                take('.')
                pin = take()[1]
                take('(')
                if peek()[1] == ')':
                    net = None
                else:
                    net = bit(take())
                take(')')
                if pin in pins:
                    raise NetlistError('line %d: pin %s of %s connected twice' % (line, pin, inst))
                pins[pin] = net
                if peek()[1] == ',':
                    take(',')
            take(')')
            take(';')
            instances.append((cell, inst, pins, line))
        else:
            raise NetlistError('line %d: unexpected %s' % (t[2], kw))
    ports = []
    for name in header:
        if name not in decl:
            raise NetlistError('port %s has no direction declaration' % name)
        ports += decl[name]
    return {'ports': ports, 'dirs': dirs, 'instances': instances, 'assigns': assigns}


def read_subckts(path):
    """{name: (pins, text)} of the .SUBCKT blocks of a SPICE/CDL file (case kept; + continuation lines joined)."""
    out, cur, body = {}, None, []
    lines = []
    for raw in open(path, errors='replace'):
        raw = raw.rstrip('\n')
        if raw.startswith('+') and lines:
            lines[-1] += ' ' + raw[1:]
        else:
            lines.append(raw)
    for line in lines:
        w = line.split()
        if w and w[0].lower() == '.subckt' and len(w) >= 2:
            cur, body = w[1], [line]
            pins = [x for x in w[2:] if '=' not in x]
        elif cur is not None:
            body.append(line)
            if w and w[0].lower() == '.ends':
                out[cur] = (pins, '\n'.join(body))
                cur = None
    return out


SPICE_SAFE = re.compile(r'[^A-Za-z0-9_\[\]\.\$/:<>#|-]')


def write_lvs_spice(pg_path, top, cdl_path, out_path):
    """The power-aware netlist as SPICE for LVS: the top cell as a subcircuit of X calls whose pins follow each
    cell's .SUBCKT line in the PDK's CDL, followed by those cells' transistor-level subcircuits.
    Raises NetlistError for a cell without a CDL definition, a pin the cell does not have, and the like.
    Returns {'instances', 'cells', 'unconnected': [inst.pin], 'ports'}."""
    mod = parse_structural_verilog(open(pg_path, errors='replace').read(), top)
    cdl = read_subckts(cdl_path)
    # assign a = b: one net with two names (union-find; a top port keeps its own name)
    parent = {}

    def find(x):
        while parent.get(x, x) != x:
            parent[x] = parent.get(parent[x], parent[x])
            x = parent[x]
        return x
    ports = mod['ports']
    portset = set(ports)
    for a, b in mod['assigns']:
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra in portset and rb in portset:
                raise NetlistError('assign %s = %s joins two ports; LVS cannot compare one net with two pin names' % (a, b))
            if rb in portset:
                ra, rb = rb, ra
            parent[rb] = ra
    # SPICE names are not case-sensitive (KLayout's reader turns them to upper case): names that differ only in
    # case get a suffix, so two nets never merge; for ports that is an error, as the layout labels keep the case
    names, used = {}, set()

    def spice_name(net):
        net = find(net)
        if net not in names:
            s = SPICE_SAFE.sub('_', net)
            base, k = s, 1
            while s.upper() in used:
                s = '%s_%d' % (base, k)
                k += 1
            names[net] = s
            used.add(s.upper())
        return names[net]
    for p in ports:
        if spice_name(p) != p:
            raise NetlistError('port %s clashes with another port (names differ only in case) or has characters '
                               'SPICE cannot carry' % p)
    lines = ['* %s: power-aware netlist for LVS, written by HDLPhy from %s' % (top, os.path.basename(pg_path)),
             '.SUBCKT %s %s' % (top, ' '.join(names[find(p)] for p in ports))]
    cells, unconnected, n_float = set(), [], 0
    for cell, inst, pins, line in mod['instances']:
        if cell not in cdl:
            raise NetlistError('line %d: cell %s (instance %s) has no subcircuit in %s' % (line, cell, inst, cdl_path))
        order = cdl[cell][0]
        extra = sorted(set(pins) - set(order))
        if extra:
            raise NetlistError('line %d: instance %s connects pin(s) %s, which cell %s does not have (pins: %s)' % (
                line, inst, ', '.join(extra), cell, ' '.join(order)))
        nets = []
        for pin in order:
            net = pins.get(pin)
            if net is None:              # unconnected pin: a net of its own
                n_float += 1
                unconnected.append('%s.%s' % (inst, pin))
                nets.append(spice_name('hdlphy_nc_%d' % n_float))
            else:
                nets.append(spice_name(net))
        lines.append('X%s %s %s' % (SPICE_SAFE.sub('_', inst), ' '.join(nets), cell))
        cells.add(cell)
    lines.append('.ENDS %s' % top)
    lines.append('')
    for c in sorted(cells):
        lines.append(cdl[c][1])
        lines.append('')
    lines.append('.END')
    tmp = out_path + '.tmp'
    with open(tmp, 'w') as fh:
        fh.write('\n'.join(lines) + '\n')
    os.replace(tmp, out_path)
    return {'instances': len(mod['instances']), 'cells': sorted(cells), 'unconnected': unconnected, 'ports': ports}


def top_ports(spice, top):
    """Port names of the top cell's .subckt line (with its + continuation lines) in a SPICE netlist."""
    ports, on = [], False
    for line in open(spice, errors='replace'):
        words = line.split()
        if not on and len(words) >= 2 and words[0].lower() == '.subckt' and words[1] == top:
            ports, on = words[2:], True
        elif on and words and words[0] == '+':
            ports += words[1:]
        elif on:
            break
    return [w for w in ports if '=' not in w]


def timing_issue(signoff):
    """The sign-off timing violations as one line (None when every corner meets timing or there is no report)."""
    v = (signoff or {}).get('violations') or []
    if not v:
        return None
    return 'Timing not met: %s (reports/timing_signoff.rpt)' % '; '.join(
        '%s slack %+.3f ns at %s' % (x['check'], x['slack_ns'], x['corner']) for x in v)


def signoff_issue(p, stage):
    """What a finished routing (sign-off timing), DRC or LVS stage found, as one line (None when clean or for
    other stages)."""
    if stage not in ('route', 'drc', 'lvs'):
        return None
    try:
        m = json.load(open(os.path.join(p['reports'], 'metrics.json'))).get(stage, {})
    except (OSError, ValueError):
        return None
    if stage == 'route':
        return timing_issue(m.get('signoff'))
    if stage == 'drc' and m and not m.get('drc_clean'):
        if 'drc_magic' not in m:
            return 'DRC: %d violations from KLayout (reports/signoff_drc.rpt)' % m.get('drc_klayout', 0)
        return 'DRC: %d violations from KLayout, %d from Magic (reports/signoff_drc.rpt)' % (
            m.get('drc_klayout', 0), m.get('drc_magic', 0))
    if stage == 'lvs' and m and not m.get('lvs_match'):
        split = m.get('lvs_split_pins') or []
        res = m.get('lvs_result', '')
        return 'LVS: %s, %s bad nets, %s bad devices, %s unmatched pins%s (reports/lvs.rpt)' % (
            'mismatch' if ('match uniquely' in res or res == 'Netlists match') else (res or '?').rstrip('.'),
            m.get('lvs_bad_nets'), m.get('lvs_bad_devices'), m.get('lvs_pin_mismatches'),
            ', %s labelled on unconnected pieces' % ', '.join(split) if split else '')
    return None


# ---------------------------------------------------------------- driver

def check(cfg):
    files = pdk_files(cfg)
    tools = {t: find_tool(t, cfg) for t in TOOLS}
    versions = {}
    for t, exe in tools.items():
        if not exe:
            continue
        try:
            arg = {'yosys': ['-V'], 'openroad': ['-version'], 'klayout': ['-v'], 'magic': ['--version'],
                   'netgen': ['-batch', 'quit']}[t]
            out = subprocess.run([exe] + arg, capture_output=True, text=True, timeout=20).stdout.strip()
            versions[t] = out.splitlines()[0] if out else ''
        except (OSError, subprocess.SubprocessError):
            versions[t] = ''
    missing = missing_files(cfg, files)
    return {'tools': tools, 'versions': versions, 'pdk': files, 'missing_pdk_files': missing,
            'python': sys.version.split()[0],
            'selected': {'pdk': cfg['pdk'], 'scl': cfg['scl'], 'corner': cfg['corner']},
            'pdks': supported_pdks(cfg)}


def missing_files(cfg, files):
    """Keys of the PDK files the flow needs that do not exist ('lib': the corner's liberty file)."""
    missing = [k for k in PDKS[cfg['pdk']]['required'] if not os.path.isfile(files[k])]
    if not (os.path.isfile(files['lib_gz']) or os.path.isfile(files['lib_plain'])):
        missing.append('lib')
    return missing


def supported_pdks(cfg):
    """The PDKs the flow supports, with their libraries, the corners whose liberty files exist, and whether the
    PDK's files are all present under pdk_root."""
    out = []
    for name in sorted(PDKS):
        e = PDKS[name]
        libs = []
        for scl in sorted(e['libraries']):
            entry = e['libraries'][scl]
            c = dict(cfg, pdk=name, scl=scl, corner=entry['default_corner'])
            corners = available_corners(cfg['pdk_root'], name, scl)
            cf = pdk_files(c)
            libs.append({'name': scl, 'title': entry['title'], 'default_corner': entry['default_corner'],
                         'corners': [corner_info(x) for x in corners],
                         'cell_prefix': entry['cell_prefix'], 'tap_cells': bool(entry['tap_cell']),
                         'dont_use': read_patterns(cf['synth_excluded']),
                         'set_reset_cell': (entry.get('async_set_map') or [None])[0],
                         'signoff_sets': [list(x) for x in entry.get('signoff_sets', [])],
                         'missing_files': missing_files(c, cf)})
        lib0 = [x for x in libs if x['name'] == e['default_scl']][0]
        files0 = pdk_files(dict(cfg, pdk=name, scl=e['default_scl'], corner=lib0['default_corner']))
        out.append({'name': name, 'title': e['title'], 'short': e['short'], 'default_scl': e['default_scl'],
                    'default_corner': lib0['default_corner'], 'libraries': libs,
                    'pdk_dir': files0['pdk_dir'], 'lyp': files0['lyp'], 'pin_layers': dict(e['pin_layers']),
                    'installed': os.path.isdir(os.path.join(os.path.expanduser(cfg['pdk_root']), name)),
                    'complete': not lib0['missing_files'],
                    'drc_engines': list(e['drc_engines']),
                    'lvs': {'klayout': 'KLayout (PDK deck)', 'magic_netgen': 'Magic + netgen'}[e['lvs']],
                    'lvs_tools': {'klayout': ['klayout'], 'magic_netgen': ['magic', 'netgen']}[e['lvs']]})
    return out


# What each stage writes (results/ and reports/), so a re-run can drop the stale results of later stages.
STAGE_OUTPUTS = {
    'synth': ['results/rtl.json', 'results/gate.json', 'results/netlist.v', 'results/synth.ys',
              'reports/synth_stat.txt'],
    'floorplan': ['results/2_floorplan.odb', 'results/2_floorplan.def', 'results/layout_floorplan.json', 'results/layout_floorplan.bin'],
    'place': ['results/3_place.odb', 'results/3_place.def', 'results/layout_place.json', 'results/layout_place.bin'],
    'cts': ['results/4_cts.odb', 'results/4_cts.def', 'results/layout_cts.json', 'results/layout_cts.bin'],
    'route': ['results/5_route.odb', 'results/5_route.def', 'results/final.def', 'results/final.v', 'results/final_pg.v',
              'reports/drc.rpt', 'reports/timing_setup.rpt', 'reports/timing_hold.rpt', 'reports/power.rpt', 'reports/area.rpt',
              'reports/timing_signoff.rpt', 'results/final.spef'],
    'gds': ['results/final.gds', 'results/layout.json', 'results/layout.bin'],
    'drc': ['reports/drc_klayout.lyrdb', 'reports/drc_magic.rpt', 'reports/signoff_drc.rpt'],
    'lvs': ['results/extracted.spice', 'reports/lvs.rpt', 'reports/lvs.json',
            'results/final_pg.spice', 'results/extracted.cir', 'reports/lvs.lvsdb', 'reports/lvs_labels.json'],
}


def clean_from(p, start):
    """Removes the results and metrics of `start` and every later stage."""
    later = STAGES[STAGES.index(start):]
    for st in later:
        for rel in STAGE_OUTPUTS[st]:
            f = os.path.join(p['run'], rel)
            if os.path.isfile(f):
                os.remove(f)
    mp = os.path.join(p['reports'], 'metrics.json')
    if os.path.isfile(mp):
        try:
            data = json.load(open(mp))
        except ValueError:
            data = {}
        for st in later:
            data.pop(st, None)
        with open(mp, 'w') as fh:
            json.dump(data, fh, indent=1)


RECORD_KEYS = ('pdk', 'scl', 'corner')
# PDK files each stage reads (beyond the corner's liberty file, which every stage up to routing needs)
STAGE_FILES = {'synth': [], 'floorplan': ['tech_lef', 'cell_lef', 'tracks'], 'place': ['tech_lef', 'cell_lef'],
               'cts': [], 'route': [], 'gds': ['tech_lef', 'cell_lef', 'cell_gds', 'layer_map', 'lyp'],
               'drc': [], 'lvs': []}


def read_record(p):
    """The PDK, library and corner the results in this run folder were made with (None: no record)."""
    try:
        rec = json.load(open(os.path.join(p['reports'], 'metrics.json'))).get('run')
    except (OSError, ValueError):
        return None
    return rec if isinstance(rec, dict) else None


def write_record(cfg, p):
    path = os.path.join(p['reports'], 'metrics.json')
    data = {}
    if os.path.isfile(path):
        try:
            data = json.load(open(path))
        except ValueError:
            data = {}
    data['run'] = {k: cfg[k] for k in RECORD_KEYS}
    with open(path, 'w') as fh:
        json.dump(data, fh, indent=1)


def check_record(cfg, p, start):
    """A run that starts after synthesis must use the PDK, library and corner of the results it builds on.
    Results without a record come from a flow version that only knew SKY130 (corner not recorded)."""
    if start == 'synth':
        return
    rec = read_record(p)
    if rec is None:
        rec = {'pdk': 'sky130A', 'scl': 'sky130_fd_sc_hd', 'corner': None}
    diff = [k for k in RECORD_KEYS if rec.get(k) is not None and rec.get(k) != cfg[k]]
    if diff:
        die('the results in %s were made with %s; this run asks for %s. A run folder holds one PDK, library and '
            'corner: run the whole flow from Synthesis (--from synth) to rebuild them with the new settings' % (
                p['run'], ' / '.join(str(rec.get(k)) for k in RECORD_KEYS), ' / '.join(cfg[k] for k in RECORD_KEYS)))


def run(cfg, start, stop):
    p = paths(cfg)
    files = pdk_files(cfg)
    tools = {t: find_tool(t, cfg) for t in TOOLS}
    funcs = {'synth': stage_synth, 'floorplan': stage_floorplan,
             'place': stage_place,
             'cts': stage_cts, 'route': stage_route,
             'gds': stage_gds, 'drc': stage_drc, 'lvs': stage_lvs}
    i0, i1 = STAGES.index(start), STAGES.index(stop)
    if i0 > 0:
        need = {'floorplan': 'gate.json', 'place': '2_floorplan.odb', 'cts': '3_place.odb', 'route': '4_cts.odb', 'gds': 'final.def',
                'drc': 'final.gds', 'lvs': 'final.gds'}[start]
        if not os.path.isfile(os.path.join(p['results'], need)):
            die('%s needs the result of the previous stage (%s); run the earlier stages first' % (STAGE_TITLES[start], need))
    check_record(cfg, p, start)
    # the PDK files the stages of this run read
    if i0 <= STAGES.index('route') and not (os.path.isfile(files['lib_gz']) or os.path.isfile(files['lib_plain'])):
        corners = available_corners(cfg['pdk_root'], cfg['pdk'], cfg['scl'])
        die('liberty file for corner %s not found: %s (corners of %s: %s)' % (
            cfg['corner'], files['lib_gz'], cfg['scl'], ', '.join(corners) or 'none found'))
    need_files(files, sorted({k for st in STAGES[i0:i1 + 1] for k in STAGE_FILES[st]}))
    clean_from(p, start)
    if start == 'synth':
        write_record(cfg, p)
    emit('run', stages=STAGES[i0:i1 + 1], run_dir=p['run'], tools=tools,
         pdk=cfg['pdk'], scl=cfg['scl'], corner=cfg['corner'])
    for st in STAGES[i0:i1 + 1]:
        emit('stage', stage=st, title=STAGE_TITLES[st], status='start')
        t0 = time.time()
        try:
            ok = funcs[st](cfg, files, p, tools)
        except SystemExit:
            raise
        except Exception as e:  # report the failure to the app, keep the traceback in the log
            import traceback
            traceback.print_exc()
            emit('log', stage=st, text='%s: %s' % (type(e).__name__, e))
            ok = False
        dt = round(time.time() - t0, 2)
        warn = signoff_issue(p, st) if ok else None
        emit('stage', stage=st, title=STAGE_TITLES[st], status='done' if ok else 'failed', seconds=dt, warn=warn)
        if not ok:
            emit('finished', ok=False, failed=st, exit_code=EXIT_FAILED)
            return EXIT_FAILED
    # the stages finish even when sign-off finds errors (a timing violation does not stop GDS, DRC errors do not
    # stop LVS); the run then ends with the list of what they found
    ran = STAGES[i0:i1 + 1]
    issues = [i for i in (signoff_issue(p, st) for st in ran) if i]
    timing = []        # the sign-off timing violations: corner, check (setup or hold), slack_ns
    if 'route' in ran:
        timing = (load_metrics(p).get('route', {}).get('signoff') or {}).get('violations') or []
    code = finished_code(p, ran)
    for i in issues:
        emit('log', stage=STAGES[i1], text='sign-off: ' + i)
    emit('finished', ok=True, issues=issues, timing=timing, exit_code=code)
    return code


def finished_code(p, ran):
    """Exit code of a run whose stages `ran` all finished: EXIT_SIGNOFF when DRC or LVS found errors, else
    EXIT_TIMING when the sign-off timing (made by the route stage of this run) has a negative slack, else EXIT_OK."""
    if any(signoff_issue(p, st) for st in ran if st in ('drc', 'lvs')):
        return EXIT_SIGNOFF
    if 'route' in ran and signoff_issue(p, 'route'):
        return EXIT_TIMING
    return EXIT_OK


def main(argv):
    if len(argv) < 2 or argv[1] in ('-h', '--help'):
        print(__doc__)
        return 0
    cmd = argv[1]
    args, pdk_opt = [], None
    rest = argv[2:]
    i = 0
    while i < len(rest):          # --pdk NAME (check, example); other words stay positional
        if rest[i] == '--pdk':
            if i + 1 >= len(rest):
                die('--pdk needs a PDK name (supported: %s)' % ', '.join(sorted(PDKS)))
            pdk_opt = rest[i + 1]
            i += 2
            continue
        args.append(rest[i])
        i += 1
    if pdk_opt is not None and pdk_opt not in PDKS:
        die('unknown PDK "%s" (supported: %s)' % (pdk_opt, ', '.join(sorted(PDKS))))
    if cmd == 'check':
        if args and not args[0].startswith('--'):
            cfg = load_config(args[0])
            if pdk_opt and pdk_opt != cfg['pdk']:
                cfg.update({'pdk': pdk_opt, 'scl': None, 'corner': None})
                resolve_pdk(cfg)
        else:
            cfg = json.loads(json.dumps(DEFAULTS))
            if pdk_opt:
                cfg['pdk'] = pdk_opt
            resolve_pdk(cfg)
        print(json.dumps(check(cfg), indent=1))
        return 0
    if cmd == 'example':
        out = os.path.abspath(args[0] if args else 'hdlphy_counter')
        os.makedirs(out, exist_ok=True)
        ex = os.path.join(os.path.dirname(HERE), 'examples', 'counter.v')
        cfg = {'design': 'counter', 'top': 'counter', 'sources': [ex], 'clock_port': 'clk', 'clock_period_ns': 10}
        if pdk_opt and pdk_opt != DEFAULTS['pdk']:
            e = PDKS[pdk_opt]
            cfg.update({'pdk': pdk_opt, 'scl': e['default_scl'],
                        'corner': e['libraries'][e['default_scl']]['default_corner']})
        path = os.path.join(out, 'config.json')
        json.dump(cfg, open(path, 'w'), indent=1)
        print(path)
        return 0
    if cmd == 'run':
        cfg = load_config(argv[2])
        start, stop = 'synth', STAGES[-1]
        rest = argv[3:]
        for i, a in enumerate(rest):
            if a == '--from':
                start = rest[i + 1]
            elif a == '--to':
                stop = rest[i + 1]
        if start not in STAGES or stop not in STAGES or STAGES.index(start) > STAGES.index(stop):
            die('bad stage range %s..%s (stages: %s)' % (start, stop, ', '.join(STAGES)))
        return run(cfg, start, stop)
    if cmd == 'view':
        cfg = load_config(argv[2])
        st = argv[3] if len(argv) > 3 else 'route'
        names = {'floorplan': '2_floorplan.def', 'place': '3_place.def', 'cts': '4_cts.def', 'route': 'final.def'}
        if st not in names:
            die('view needs one of: ' + ', '.join(names))
        p = paths(cfg)
        files = pdk_files(cfg)
        tools = {t: find_tool(t, cfg) for t in TOOLS}
        if not os.path.isfile(os.path.join(p['results'], names[st])):
            die('no %s result yet' % st)
        check_record(cfg, p, st)     # the layer map and cells must be those of the PDK the DEF was made with
        ok = stage_view(cfg, files, p, tools, names[st], 'layout_' + st, False)
        if ok:
            emit('artifact', stage=st, kind='layout', path=os.path.join(p['results'], 'layout_%s.json' % st))
        return 0 if ok else 1
    die('unknown command ' + cmd)


if __name__ == '__main__':
    sys.exit(main(sys.argv))
