#!/usr/bin/env bash
# tests/run.sh <test.js> <out-dir> [window] [extra args] — run ICDesigner headless (Xvfb) with a test script.
# The script runs in the first window; it can open other windows and snapshot them (host.dev).
# ICD_TEST_TIMEOUT=<s>: overall limit (default 1800); long EM solves also pass --test-arg timeout=<s> (in-app limit).
set -u
HERE=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd -P)
test=$(readlink -f "$1"); out=$(readlink -f "$2"); win=${3:-libmgr}; shift 3 2>/dev/null || shift $#
mkdir -p "$out"
cd "$HERE"
ICD_TEST_JS="$test" env -u WAYLAND_DISPLAY timeout "${ICD_TEST_TIMEOUT:-1800}" xvfb-run -a -s "-screen 0 1920x1200x24" \
    node_modules/electron/dist/electron . --no-sandbox --ozone-platform=x11 --window "$win" \
    --snapshot "$out/first.png" --size 1400x860 --test-out "$out" "$@" 2>&1 |
    grep -v -E "dbus|Fontconfig|GPU|gpu_|viz_main|ERROR:bus|libva|Gtk-|ozone|sandbox_linux|zygote" || true
