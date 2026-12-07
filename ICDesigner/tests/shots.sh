#!/usr/bin/env bash
# tests/shots.sh [part ...] — regenerate the documentation screenshots (docs/screenshots, docs/SCREENSHOTS.md), headless
# (tests/run.sh, Xvfb), all at 1600x1000. Parts (default: all, in this order):
#   main        01-31, 40-48, 57-67  tests/t_screens.js (HDLPhy SKY130 import and its transistor-level transient)
#   wave        68                   tests/t_wave_shots.js (calculator: freq(...) and the measurements; raw files made
#                                    by tests/wave_fixtures.sh in <root>/wave_raw)
#   va          50, 51               tests/t_veriloga.js
#   cosim       52-56                tests/t_cosim.js (Icarus co-simulation, Xyce)
#   valib       70, 71               tests/t_valib_pll_shots.js running build_valib_pll.js (VACASK)
#   em          72-81                tests/t_em_shots.js (mesh with openEMS; the result copied from em_ref)
#   hdlphy_ihp  82-87                tests/t_hdlphy_ihp_shots.js
#   em_ct       88, 89               tests/t_em_shots.js part=ct (Create Model on a 3-port centre-tapped result, em_ref3)
# Everything the app opens or creates is under ICD_SHOTS_ROOT (default /tmp/icd-demo), never in a scratch folder: the
# workspace shown in the shots is <root>/ws (emptied before each part; main also makes <root>/pdk_sky130). The shot
# scripts check every window before it is captured (tests/shot_guard.js) and fail if it shows '.claude', '/jobs/', a
# '/tmp/claude-' folder or the home directory. The PDKs are reached through the link <root>/pdks (PDK_ROOT, made here
# from $PDK_ROOT or ~/eda/pdks), so that netlists and logs show /tmp/icd-demo/pdks instead of a path in the home directory.
# Inputs in <root> (copies; the app must not open the originals). em_ref is the output of a test of this repository and
# em_ref3 a copy from its example workspace; the HDLPhy projects, the PLL workspace and its build script are not in the
# repository and must be provided:
#   MASH11DSM_SKY130  an HDLPhy project on SKY130 (hdlphy.json, its Verilog sources, and a finished run
#                     hdlphy_run/<top>/ with results/final.gds and results/final_pg.v), imported for shots 40-48
#   MASH11DSM_IHP     the same kind of HDLPhy project on IHP SG13G2 (hdlphy.json with pdk ihp-sg13g2), shots 82-87
#   em_ref            the EM folder of the full reference run of tests/t_em.js (full=1, about 20 min of openEMS)
#   SamplingPLL_ws    an ICDesigner workspace (icd.json) with the IHP SG13G2 library SamplingPLL, in which
#                     build_valib_pll.js draws the PLL cell rspll_valib from vaLib blocks (shots 70, 71)
#   build_valib_pll.js  that build script (ICD_VALIB_SCRIPT names another copy): a test script for the Library Manager
#                     (an async function, run by tests/t_valib_pll_shots.js) that draws the cell, simulates it with
#                     VACASK in the Analysis window and writes ana_valib_pll.png and wave_valib_pll.png to <out>
#   em_ref3           the EM folder of a 3-port result of a centre-tapped inductor: a copy of the example workspace's
#                     Design/IHP130/LCDCO/icdesigner/ws/em/LCDCO/dco_ind/layout, and em_ref3/layout.json, the layout
#                     view of that cell (Design/IHP130/LCDCO/icdesigner/ws/LCDCO/dco_ind/layout/layout.json)
# Raw captures and logs: <root>/out/<part>/. ICD_SHOTS_DOCS=0 leaves docs/screenshots unchanged.
set -u
HERE=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd -P)
ROOT=${ICD_SHOTS_ROOT:-/tmp/icd-demo}
DOCS=$HERE/docs/screenshots
VALIB=${ICD_VALIB_SCRIPT:-$ROOT/build_valib_pll.js}
WS=$ROOT/ws
export ICD_TEST_TIMEOUT=${ICD_TEST_TIMEOUT:-5400}
parts=("$@"); [ ${#parts[@]} -eq 0 ] && parts=(main wave va cosim valib em hdlphy_ihp em_ct)
fail=0

need() { [ -e "$1" ] || { echo "shots.sh: missing $1 ($2)" >&2; exit 2; }; }
fresh() { rm -rf "$WS"; }
# run <part> <script> [run.sh args...]: the part's captures and log in <root>/out/<part>
run() {
  local part=$1 script=$2; shift 2
  local out=$ROOT/out/$part
  rm -rf "$out"; mkdir -p "$out"
  echo "== $part ($(date +%T))"
  "$HERE/tests/run.sh" "$HERE/tests/$script" "$out" libmgr --size 1600x1000 --test-arg timeout="$ICD_TEST_TIMEOUT" "$@" >"$out/run.log" 2>&1
  grep -E '^\[test\]' "$out/run.log" | cut -c1-400
  if grep -qE '^\[test\] (error|timeout)|shot guard|"pass":false' "$out/run.log"; then echo "!! $part failed (see $out/run.log)"; fail=1; fi
}
# put <part> <raw name> <doc name>: copy a capture under its documentation name
put() {
  local f=$ROOT/out/$1/$2.png
  if [ ! -f "$f" ]; then echo "!! $1: no $2.png"; fail=1; return; fi
  [ "${ICD_SHOTS_DOCS:-1}" = 0 ] || cp "$f" "$DOCS/$3.png"
}
putAll() { local f; for f in "$ROOT/out/$1"/[0-9][0-9]_*.png; do [ -f "$f" ] && put "$1" "$(basename "$f" .png)" "$(basename "$f" .png)"; done; }

mkdir -p "$ROOT"
PDKS=$(readlink -f "${PDK_ROOT:-$HOME/eda/pdks}")
[ -d "$PDKS" ] || { echo "shots.sh: no PDK folder $PDKS (PDK_ROOT)" >&2; exit 2; }
ln -sfn "$PDKS" "$ROOT/pdks"
export PDK_ROOT=$ROOT/pdks
for p in "${parts[@]}"; do
  case $p in
    main)
      need "$ROOT/MASH11DSM_SKY130" 'a SKY130 HDLPhy project with a finished run (not in the repository)'
      fresh; rm -rf "$ROOT/pdk_sky130"
      run main t_screens.js --test-arg ws="$WS" --test-arg hdlphyRun="$ROOT/MASH11DSM_SKY130" && putAll main ;;
    wave)
      rm -rf "$ROOT/wave_raw"; "$HERE/tests/wave_fixtures.sh" "$ROOT/wave_raw" >/dev/null || { echo "!! wave: fixtures failed"; fail=1; continue; }
      run wave t_wave_shots.js --test-arg raw="$ROOT/wave_raw" && put wave 68_wave_calculator_measurements 68_wave_calculator_measurements ;;
    va)
      fresh; run va t_veriloga.js --test-arg ws="$WS" --test-arg shots=1
      put va ed_veriloga 50_veriloga_editor; put va ed_va_tb 51_veriloga_instance ;;
    cosim)
      fresh; run cosim t_cosim.js --test-arg ws="$WS" --test-arg shots=1
      put cosim ed_verilog 52_verilog_editor; put cosim ed_cosim_tb 53_cosim_bridge_parameters
      put cosim ana_cosim 54_ana_cosim; put cosim wave_cosim 55_waveforms_cosim; put cosim ana_xyce_inv 56_ana_xyce ;;
    valib)
      need "$ROOT/SamplingPLL_ws" 'the workspace of the vaLib PLL (not in the repository)'; need "$VALIB" 'build_valib_pll.js, not in the repository (ICD_VALIB_SCRIPT)'
      fresh; cp -a "$ROOT/SamplingPLL_ws" "$WS"
      run valib t_valib_pll_shots.js --test-arg ws="$WS" --test-arg script="$(readlink -f "$VALIB")"
      put valib ana_valib_pll 70_ana_vacask_valib; put valib wave_valib_pll 71_wave_vacask_valib ;;
    em)
      need "$ROOT/em_ref/result.json" 'the EM folder of the full reference run of tests/t_em.js'
      fresh; run em t_em_shots.js --test-arg ws="$WS" --test-arg emRef="$ROOT/em_ref" && putAll em ;;
    hdlphy_ihp)
      need "$ROOT/MASH11DSM_IHP" 'an IHP SG13G2 HDLPhy project with a finished run (not in the repository)'
      fresh; run hdlphy_ihp t_hdlphy_ihp_shots.js --test-arg ws="$WS" --test-arg hdlphyRun="$ROOT/MASH11DSM_IHP" && putAll hdlphy_ihp ;;
    em_ct)
      need "$ROOT/em_ref3/result.json" 'the EM folder of a 3-port centre-tapped inductor result'; need "$ROOT/em_ref3/layout.json" 'the layout view of that cell'
      fresh; run em_ct t_em_shots.js --test-arg part=ct --test-arg ws="$WS" --test-arg emRef3="$ROOT/em_ref3" --test-arg lay3="$ROOT/em_ref3/layout.json" && putAll em_ct ;;
    *) echo "shots.sh: unknown part $p" >&2; exit 2 ;;
  esac
done
exit $fail
