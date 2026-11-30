#!/usr/bin/env bash
# tests/sim.sh <sky130A|ihp-sg13g2> <deck.cir> — run ngspice in batch mode with the environment ICDesigner uses
set -u
HERE=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd -P)
tech=$1; deck=$(readlink -f "$2")
export PDK_ROOT=${PDK_ROOT:-$HOME/eda/pdks} PDK=$tech
case $tech in
    sky130A) export SPICE_USERINIT_DIR=$HERE/flow/spiceinit/sky130A ;;
    *) export SPICE_USERINIT_DIR=$PDK_ROOT/$tech/libs.tech/ngspice ;;
esac
cd "$(dirname "$deck")"
timeout 300 "$HOME/eda/tools/ngspice/bin/ngspice" -b "$deck" > "${deck%.cir}.log" 2>&1
rc=$?
echo "rc=$rc"
grep -i -E "^error|error:|warning:|fatal" "${deck%.cir}.log" | head -8
exit $rc
