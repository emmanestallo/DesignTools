#!/usr/bin/env bash
# run.sh — start ICDesigner from source (no build):  ./run.sh [workspace folder] [file.raw]
# Without a workspace folder: the workspace the current directory lies in (or the last one).
# Installs the npm dependencies (and downloads Electron) on first use.
set -euo pipefail
HERE=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)
[ -x "$HOME/eda/tools/node/bin/node" ] && export PATH="$HOME/eda/tools/node/bin:$PATH"
# the invocation directory: ICDesigner opens the workspace it lies in (it is lost by the cd below)
args=(--cwd "$PWD")
for a in "$@"; do case "$a" in -*) args+=("$a") ;; *) args+=("$(readlink -f "$a" 2> /dev/null || echo "$a")") ;; esac; done
cd "$HERE"
if [ ! -x node_modules/electron/dist/electron ]; then
    npm install --no-fund --no-audit > /dev/null
    node node_modules/electron/install.js
fi
# chrome-sandbox in node_modules is not setuid root, so run without the Chromium sandbox (local pages only)
exec node_modules/electron/dist/electron . --no-sandbox "${args[@]}"
