#!/usr/bin/env bash
# ------------------------------------------------------------------
# build_app.sh — build (and install) ICDesigner for Linux.
#
#   ./build_app.sh               # build into dist/linux-unpacked
#   ./build_app.sh --install     # build, then install for this user (no root):
#                                #   ~/.local/opt/ic-designer, ~/.local/bin/ic-designer, menu entry, icon
#   ./build_app.sh --package     # also make .deb and .tar.gz packages in dist/
#   ./build_app.sh --uninstall   # remove what --install put in ~/.local
#
# Needs Node.js (npm): ~/eda/tools/node/bin when present, else PATH. Run from source: ./run.sh
# ------------------------------------------------------------------
set -euo pipefail
HERE=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)
[ -x "$HOME/eda/tools/node/bin/node" ] && export PATH="$HOME/eda/tools/node/bin:$PATH"
EXE=ic-designer
NAME=ICDesigner
install=0 package=0 uninstall=0
for a in "$@"; do
    case "$a" in
        --install) install=1 ;;
        --package) package=1 ;;
        --uninstall) uninstall=1 ;;
        -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
        *) echo "unknown option $a" >&2; exit 2 ;;
    esac
done
say() { echo "==> $*"; }
if [ $uninstall = 1 ]; then
    rm -rf "$HOME/.local/opt/$EXE" "$HOME/.local/bin/$EXE" "$HOME/.local/share/applications/$EXE.desktop" "$HOME/.local/share/icons/hicolor/256x256/apps/$EXE.png"
    say "removed $EXE"
    exit 0
fi
command -v npm > /dev/null || { echo "npm not found: install Node.js (sudo apt install nodejs npm, or unpack it into ~/eda/tools/node)" >&2; exit 1; }
cd "$HERE"
[ -f build/icon.png ] || python3 build/make_icon.py
say "building $NAME"
npm install --no-fund --no-audit > /dev/null
node node_modules/electron/install.js
npx electron-builder --linux dir --publish never
[ $package = 1 ] && npx electron-builder --linux deb tar.gz --publish never
if [ $install = 1 ]; then
    src="$HERE/dist/linux-unpacked" dest="$HOME/.local/opt/$EXE"
    [ -x "$src/$EXE" ] || { echo "$src/$EXE missing: the build failed?" >&2; exit 1; }
    say "installing into $dest"
    rm -rf "$dest"
    mkdir -p "$HOME/.local/opt" "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/256x256/apps"
    cp -a "$src" "$dest"
    cp build/icon.png "$HOME/.local/share/icons/hicolor/256x256/apps/$EXE.png"
    # Chromium's sandbox needs chrome-sandbox owned by root with mode 4755 (Ubuntu 24.04+ also restricts the
    # user-namespace sandbox). Without that the app starts with --no-sandbox; it only loads its own pages.
    # ICD_DESIGN_DIR: the repository's Design folder (its PDK folders and projects, listed on the welcome page), when
    # there is one beside this ICDesigner folder; a value already set in the environment is kept
    design=$(cd "$HERE/.." && pwd -P)/Design
    designLine="# (no Design folder beside $HERE at install time)"
    [ -d "$design" ] && designLine="export ICD_DESIGN_DIR=\"\${ICD_DESIGN_DIR:-$design}\""
    cat > "$HOME/.local/bin/$EXE" << EOF
#!/bin/sh
# $NAME launcher (written by ICDesigner/build_app.sh)
$designLine
app="$dest/$EXE"
sb="$dest/chrome-sandbox"
if [ "\$(stat -c %u:%a "\$sb" 2> /dev/null)" = "0:4755" ]; then exec "\$app" "\$@"; fi
exec "\$app" --no-sandbox "\$@"
EOF
    chmod +x "$HOME/.local/bin/$EXE"
    cat > "$HOME/.local/share/applications/$EXE.desktop" << EOF
[Desktop Entry]
Type=Application
Name=$NAME
Comment=Custom IC design: schematic, layout, DRC/LVS and ngspice analysis for SKY130 and IHP SG13G2
Exec=$HOME/.local/bin/$EXE %F
Icon=$EXE
Terminal=false
Categories=Development;Electronics;
StartupWMClass=$NAME
EOF
    command -v update-desktop-database > /dev/null && update-desktop-database -q "$HOME/.local/share/applications" || true
    command -v gtk-update-icon-cache > /dev/null && gtk-update-icon-cache -q -t "$HOME/.local/share/icons/hicolor" 2> /dev/null || true
    say "installed: start it from the app menu or run '$EXE [workspace folder]'"
    case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo "note: ~/.local/bin is not on PATH" ;; esac
fi
