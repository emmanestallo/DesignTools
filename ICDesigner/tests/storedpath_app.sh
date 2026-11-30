#!/usr/bin/env bash
# tests/storedpath_app.sh <out-dir> — in-app test of the portable paths in ana.json (tests/t_storedpath.js): two links
# to the PDK folder, <out>/pdkA and <out>/pdkB, stand for the PDK roots of two machines. ICDesigner runs three times
# (headless, tests/run.sh): save with PDK_ROOT=<out>/pdkA, load and simulate with PDK_ROOT=<out>/pdkB, then the state in
# the old absolute form (root A) with PDK_ROOT=<out>/pdkB. Exit code 0 when every check of the three runs passes.
set -u
HERE=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd -P)
out=$(mkdir -p "$1" && cd "$1" && pwd -P)
PDKS=$(readlink -f "${PDK_ROOT:-$HOME/eda/pdks}")
[ -d "$PDKS/ihp-sg13g2" ] || { echo "storedpath_app.sh: no ihp-sg13g2 in $PDKS (PDK_ROOT)" >&2; exit 2; }
ln -sfn "$PDKS" "$out/pdkA"
ln -sfn "$PDKS" "$out/pdkB"
fail=0
for spec in save:pdkA load:pdkB old:pdkB; do
    phase=${spec%%:*} root=$out/${spec#*:}
    rm -rf "$out/$phase"
    PDK_ROOT=$root "$HERE/tests/run.sh" "$HERE/tests/t_storedpath.js" "$out/$phase" libmgr \
        --test-arg phase="$phase" --test-arg ws="$out/ws" --test-arg rootA="$out/pdkA" --test-arg rootB="$out/pdkB" > "$out/$phase.log" 2>&1
    res=$out/$phase/t_storedpath_$phase.json
    if [ -f "$res" ] && grep -q '"pass": true' "$res"; then echo "$phase: PASS ($(grep -c '\[test\] PASS' "$out/$phase.log") checks)"
    else echo "$phase: FAIL"; grep -E '\[test\] (FAIL|error|timeout)|\] error:' "$out/$phase.log" | cut -c1-400; fail=1; fi
done
exit $fail
