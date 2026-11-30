#!/usr/bin/env bash
# Simulates dco_fine_dsm with Icarus Verilog and the self-checking testbench tb_dco_fine_dsm.v.
#
#   ./run_sim.sh            RTL (dco_fine_dsm.v)
#   ./run_sim.sh gate [NETLIST]
#                           post-route gate-level netlist (default hdlphy_run/dco_fine_dsm/results/final.v) with the
#                           IHP sg13g2_stdcell Verilog models, zero delay; the RTL is simulated as well and the
#                           32 outputs of every cycle of both runs are compared
#
# Output files go to $OUT (default ../.work/sim): <mode>/sim.log, <mode>/trace.txt (outputs per cycle),
# <mode>/codes_all.txt (256 cycles of the code for every fraction 1..63, the input of a spectrum analysis).
# Exit code 0 when every check passes, 1 otherwise.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="${1:-rtl}"
OUT="${OUT:-$HERE/../.work/sim}"
mkdir -p "$OUT" && OUT="$(cd "$OUT" && pwd)"     # absolute: the simulator runs in the output folder
PDK_ROOT="${PDK_ROOT:-$HOME/eda/pdks}"
CELLS="$PDK_ROOT/ihp-sg13g2/libs.ref/sg13g2_stdcell/verilog/sg13g2_stdcell.v"
UDPS="$PDK_ROOT/ihp-sg13g2/libs.ref/sg13g2_stdcell/verilog/sg13g2_udp.v"     # flip-flop primitives of the cells

find_tool() {   # $1: name; ~/eda/tools first, then PATH
    if [ -x "$HOME/eda/tools/iverilog/bin/$1" ]; then echo "$HOME/eda/tools/iverilog/bin/$1"
    elif command -v "$1" >/dev/null 2>&1; then command -v "$1"
    else echo "run_sim.sh: $1 (Icarus Verilog) not found" >&2; exit 1; fi
}
IVERILOG="$(find_tool iverilog)"
VVP="$(find_tool vvp)"
# the ~/eda build of vvp loads libvvp.so from its own lib folder
[ -d "$HOME/eda/tools/iverilog/lib" ] && export LD_LIBRARY_PATH="$HOME/eda/tools/iverilog/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

# sim MODE SOURCES...: compiles and runs the testbench; returns 0 when the log ends with TEST PASSED
sim() {
    local mode="$1"; shift
    local dir="$OUT/$mode"
    mkdir -p "$dir"
    echo "== $mode simulation ($*)"
    "$IVERILOG" -g2005 -Wall -Wno-timescale -o "$dir/tb.vvp" -s tb_dco_fine_dsm "$HERE/tb_dco_fine_dsm.v" "$@" \
        2>&1 | grep -v "warning: Some design elements have no explicit time unit" || true
    [ -f "$dir/tb.vvp" ] || { echo "compilation failed"; return 1; }
    (cd "$dir" && "$VVP" -n tb.vvp +trace="$dir/trace.txt" +seq="$dir/codes") | tee "$dir/sim.log" | grep -v '^VCD'
    rm -f "$dir/tb.vvp"
    grep -q '^TEST PASSED' "$dir/sim.log"
}

case "$MODE" in
    rtl)
        sim rtl "$HERE/dco_fine_dsm.v"
        ;;
    gate)
        NETLIST="${2:-$HERE/hdlphy_run/dco_fine_dsm/results/final.v}"
        [ -f "$NETLIST" ] || { echo "run_sim.sh: netlist $NETLIST not found (run the HDLPhy flow first)"; exit 1; }
        [ -f "$CELLS" ] && [ -f "$UDPS" ] || { echo "run_sim.sh: cell models $CELLS / $UDPS not found (set PDK_ROOT)"; exit 1; }
        sim rtl "$HERE/dco_fine_dsm.v"
        sim gate "$NETLIST" "$CELLS" "$UDPS"
        if cmp -s "$OUT/rtl/trace.txt" "$OUT/gate/trace.txt"; then
            echo "PASS  gate-level and RTL outputs identical: $(wc -l < "$OUT/gate/trace.txt") cycles x 32 outputs"
        else
            echo "FAIL  gate-level and RTL outputs differ:"
            diff "$OUT/rtl/trace.txt" "$OUT/gate/trace.txt" | head -n 10
            exit 1
        fi
        ;;
    *)
        echo "usage: $0 [rtl | gate [NETLIST]]"; exit 2
        ;;
esac
