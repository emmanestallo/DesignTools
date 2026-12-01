#!/usr/bin/env bash
# ------------------------------------------------------------------
# install-eda-tools.sh -- the local open-source EDA setup of the design tools.
#
#   setup/install-eda-tools.sh deps    # print the apt command for klayout + build dependencies (`build`)
#   setup/install-eda-tools.sh deps digital  # print the apt command for the `digital` build prerequisites
#   setup/install-eda-tools.sh build   # build ngspice, xschem, magic, netgen into ~/eda/tools
#   setup/install-eda-tools.sh pdkfix  # make the PDK magicrc files work outside the container
#   setup/install-eda-tools.sh links   # tool commands in ~/.local/bin -> this checkout's bin/osic
#   setup/install-eda-tools.sh check   # versions and what the launchers resolve to
#   setup/install-eda-tools.sh all     # build + pdkfix + links + check
#   setup/install-eda-tools.sh digital # yosys, OpenROAD and Node.js into ~/eda/tools (no root; for HDLPhy
#                                      # and the HDLTool Linux apps; OpenROAD takes ~1 h and ~15 GB of cache;
#                                      # needs the `deps digital` packages)
#   setup/install-eda-tools.sh node    # Node.js only (to build the Electron apps: ICDesigner, HDLTool)
#   setup/install-eda-tools.sh cmake   # CMake only, the upstream binary into ~/eda/tools/cmake (Xyce, yosys)
#
# ../install.sh at the top of this repository runs these (and ICDesigner/install_dependencies.sh) for both flows.
#
# Layout (override with EDA_HOME, default ~/eda):
#   ~/eda/src/<tool>          sources        ~/eda/tools/<tool>   installs (prefix per tool)
#   ~/eda/pdks                PDK_ROOT: sky130A (ciel layout), ihp-sg13g2
# Re-running is safe: `build` rebuilds only tools whose installed version differs.
# ------------------------------------------------------------------
set -euo pipefail

EDA=${EDA_HOME:-$HOME/eda}
SRC=$EDA/src
TOOLS=$EDA/tools
PDK_ROOT=${PDK_ROOT:-$EDA/pdks}
REPO=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd -P)
JOBS=${JOBS:-$(nproc)}

# pinned versions (2026-11-26; IIC-OSIC-TOOLS 2026.11 had ngspice-47, xschem 3.4.8RC,
# magic 8.3.706, netgen 1.5.332)
# IIC-OSIC-TOOLS: H. Pretl, G. Zachl, S. Dorrer, https://github.com/iic-jku/IIC-OSIC-TOOLS, doi:10.5281/zenodo.14387234
NGSPICE_VERSION=47
XSCHEM_REF=520d72b1      # master (3.4.8RC), 2026-11-25; last release tag 3.4.7 is from 2025-05
MAGIC_REF=8.3.707
NETGEN_REF=1.5.334
XSCHEM_URL=https://github.com/StefanSchippers/xschem.git
MAGIC_URL=https://github.com/RTimothyEdwards/magic.git
NETGEN_URL=https://github.com/RTimothyEdwards/netgen.git
MULTITOOL_URL=https://github.com/iic-jku/osic-multitool.git

# digital flow (2026-11-26): yosys and OpenROAD from source, CMake/Node/bazelisk as upstream binaries
YOSYS_REF=v0.71
OPENROAD_REF=9a6ae2e63d27b768cc9c090e42a367dd00677b54   # master 2026-11-26 (Bazel is its only build system)
CMAKE_VERSION=4.5.1          # yosys needs CMake >= 3.28
NODE_VERSION=v26.13.1        # LTS; runs the Electron apps in HDLTool/linux
BAZELISK_VERSION=1.28.1
BAZELISK_MD5=2dc74b7ad6bdd6b6b08f6802d14fc1fd   # from OpenROAD's etc/DependencyInstaller.sh
YOSYS_URL=https://github.com/YosysHQ/yosys.git
OPENROAD_URL=https://github.com/The-OpenROAD-Project/OpenROAD.git

APT_PACKAGES="klayout xvfb bison flex gawk m4 tcsh tcl8.6-dev tk8.6-dev tk
  libx11-dev libxpm-dev libxrender-dev libx11-xcb-dev libxcb1-dev libcairo2-dev
  libxaw7-dev libxmu-dev libxext-dev libxft-dev libfreetype-dev libreadline-dev
  libfftw3-dev libncurses-dev mesa-common-dev libglu1-mesa-dev"

# what `digital` builds with (checked before it starts). yosys (CMake): a C++ compiler and make, bison >= 3.6,
# flex >= 2.6, Python 3, pkg-config and the zlib/libffi/readline headers (the reference build found and linked
# all three; without zlib, yosys cannot read gzipped Liberty files). OpenROAD (Bazel, its own LLVM toolchain):
# the runtime libraries of OpenROAD's etc/DependencyInstaller.sh -bazel: libc6-dev, libxml2 (lld wants
# libxml2.so.2; on Ubuntu 26.04 only libxml2-dev brings a libxml2.so.* to link it to), libtinfo6, zlib1g, libstdc++6.
# Downloads (Node.js, CMake, bazelisk, the Git checkouts): curl, ca-certificates, git, xz-utils.
APT_DIGITAL="build-essential pkg-config git curl ca-certificates xz-utils python3 bison flex
  zlib1g-dev libffi-dev libreadline-dev libc6-dev libxml2-dev libtinfo6 zlib1g libstdc++6"

TCL_DIR=/usr/lib/tcl8.6    # tclConfig.sh / tkConfig.sh of Tcl/Tk 8.6 (not 9)
TK_DIR=/usr/lib/tk8.6

say() { echo "==> $*"; }
die() { echo "install-eda-tools: $*" >&2; exit 1; }

need_deps() {   # need_deps [package list]   (default: the `build` packages)
    local missing=() p
    for p in ${1:-$APT_PACKAGES}; do
        dpkg-query -W -f='${Status}' "$p" 2> /dev/null | grep -q 'install ok installed' || missing+=("$p")
    done
    if [ ${#missing[@]} -gt 0 ]; then
        echo "Missing packages: ${missing[*]}" >&2
        die "install them first: sudo apt install -y ${missing[*]}"
    fi
}

checkout() {   # checkout <dir> <url> <ref>
    local dir=$1 url=$2 ref=$3
    if [ ! -d "$dir/.git" ]; then git clone -q "$url" "$dir"; fi
    git -C "$dir" fetch -q --tags origin
    git -C "$dir" checkout -q --force "$ref"
    git -C "$dir" clean -qfdx
}

build_ngspice() {
    local have
    have=$("$TOOLS/ngspice/bin/ngspice" --version 2> /dev/null | grep -o 'ngspice-[0-9.]*' | head -1) || true
    if [ "$have" = "ngspice-$NGSPICE_VERSION" ]; then say "ngspice-$NGSPICE_VERSION already installed"; return; fi
    say "building ngspice-$NGSPICE_VERSION"
    mkdir -p "$SRC"
    if [ ! -d "$SRC/ngspice-$NGSPICE_VERSION" ]; then
        curl -fsSL -o "$SRC/ngspice-$NGSPICE_VERSION.tar.gz" \
            "https://sourceforge.net/projects/ngspice/files/ng-spice-rework/$NGSPICE_VERSION/ngspice-$NGSPICE_VERSION.tar.gz/download"
        tar -C "$SRC" -xzf "$SRC/ngspice-$NGSPICE_VERSION.tar.gz"
    fi
    rm -rf "$SRC/ngspice-$NGSPICE_VERSION/release"
    mkdir -p "$SRC/ngspice-$NGSPICE_VERSION/release"
    (cd "$SRC/ngspice-$NGSPICE_VERSION/release" &&
     ../configure --prefix="$TOOLS/ngspice" --with-x --with-readline=yes \
         --enable-xspice --enable-cider --enable-osdi --enable-klu --enable-openmp \
         --enable-predictor --disable-debug CFLAGS="-O2" > configure.out &&
     make -j"$JOBS" > make.out 2>&1 && make install > install.out) \
        || die "ngspice build failed; see $SRC/ngspice-$NGSPICE_VERSION/release/*.out"
}

build_xschem() {
    say "building xschem ($XSCHEM_REF)"
    checkout "$SRC/xschem" "$XSCHEM_URL" "$XSCHEM_REF"
    (cd "$SRC/xschem" && ./configure --prefix="$TOOLS/xschem" > configure.out &&
     make -j"$JOBS" > make.out 2>&1 && make install > install.out) \
        || die "xschem build failed; see $SRC/xschem/*.out"
    echo "$XSCHEM_REF" > "$TOOLS/xschem/.ref"
}

build_magic() {
    say "building magic $MAGIC_REF"
    checkout "$SRC/magic" "$MAGIC_URL" "$MAGIC_REF"
    (cd "$SRC/magic" && ./configure --prefix="$TOOLS/magic" --with-tcl="$TCL_DIR" --with-tk="$TK_DIR" > configure.out &&
     make -j"$JOBS" > make.out 2>&1 && make install > install.out) \
        || die "magic build failed; see $SRC/magic/*.out and make.log"
}

build_netgen() {
    say "building netgen $NETGEN_REF"
    checkout "$SRC/netgen" "$NETGEN_URL" "$NETGEN_REF"
    # GCC 15 defaults to C23, in which netgen's old-style prototypes (int (*)()) are errors
    (cd "$SRC/netgen" && CFLAGS="-O2 -std=gnu17" ./configure --prefix="$TOOLS/netgen" \
         --with-tcl="$TCL_DIR" --with-tk="$TK_DIR" > configure.out &&
     make -j"$JOBS" > make.out 2>&1 && make install > install.out) \
        || die "netgen build failed; see $SRC/netgen/*.out and make.log"
    [ -x "$TOOLS/netgen/bin/netgen" ] || die "netgen build installed no $TOOLS/netgen/bin/netgen"
    echo "$NETGEN_REF" > "$TOOLS/netgen/.ref"
}

# Site settings in xschem's systemwide xschemrc (read on every start, before the folder's
# or the PDK's xschemrc); `make install` overwrites it, so this runs after every build.
#   xschem_execute_scripts yes: run scripts embedded in schematics (tcleval) without the
#   "Allow xschem to execute scripts ..." prompt. Set it to 'ask' to get the prompt back.
cfg_xschem() {
    local rc=$TOOLS/xschem/share/xschem/xschemrc
    [ -f "$rc" ] || return 0
    if ! grep -q '^set xschem_execute_scripts ' "$rc"; then
        printf '\n# design tools: always allow (set by setup/install-eda-tools.sh; '\''ask'\'' to get the prompt back)\nset xschem_execute_scripts yes\n' >> "$rc"
        say "xschem: scripts embedded in schematics always allowed ($rc)"
    fi
}

installed_ref() {   # the version a tool reports, to skip rebuilds
    case $1 in
        xschem) [ -f "$TOOLS/xschem/.ref" ] && cat "$TOOLS/xschem/.ref" ;;
        magic)  "$TOOLS/magic/bin/magic" --version 2> /dev/null | tail -1 ;;
        netgen) [ -f "$TOOLS/netgen/.ref" ] && cat "$TOOLS/netgen/.ref" ;;
    esac
}

cmd_build() {
    need_deps
    mkdir -p "$SRC" "$TOOLS"
    build_ngspice
    if [ "$(installed_ref xschem || true)" = "$XSCHEM_REF" ]; then say "xschem $XSCHEM_REF already installed"
    else build_xschem; fi
    cfg_xschem
    if [ "$(installed_ref magic || true)" = "$MAGIC_REF" ]; then say "magic $MAGIC_REF already installed"
    else build_magic; fi
    if [ "$(installed_ref netgen || true)" = "$NETGEN_REF" ]; then say "netgen $NETGEN_REF already installed"
    else build_netgen; fi
    # JKU's magic key bindings (osic-multitool, Apache-2.0: cloned here, not part of this repository), which the PDK
    # magicrc files of IIC-OSIC-TOOLS source
    if [ ! -d "$TOOLS/osic-multitool" ]; then git clone -q "$MULTITOOL_URL" "$TOOLS/osic-multitool"; fi
}

# The PDKs were copied from IIC-OSIC-TOOLS 2026.11, whose magicrc files source
# /foss/tools/osic-multitool/iic-magic-bindkeys. Point that at ~/eda/tools, guarded.
cmd_pdkfix() {
    local f
    for f in "$PDK_ROOT"/sky130A/libs.tech/magic/sky130A.magicrc \
             "$PDK_ROOT"/ihp-sg13g2/libs.tech/magic/ihp-sg13g2.magicrc; do
        [ -f "$f" ] || continue
        if grep -q '^source /foss/tools/osic-multitool/iic-magic-bindkeys' "$f"; then
            [ -f "$f.orig" ] || cp -p "$f" "$f.orig"
            sed -i 's#^source /foss/tools/osic-multitool/iic-magic-bindkeys#if {[file exists $::env(HOME)/eda/tools/osic-multitool/iic-magic-bindkeys]} { source $::env(HOME)/eda/tools/osic-multitool/iic-magic-bindkeys }#' "$f"
            say "patched $f (original: $f.orig)"
        fi
    done
}

cmd_links() {
    case "$REPO/" in */.claude/worktrees/*) die "run this from the main checkout of this repository, not from a worktree ($REPO)" ;; esac
    mkdir -p "$HOME/.local/bin"
    local t
    for t in osic ngspice xschem magic netgen klayout; do
        ln -sfn "$REPO/bin/osic" "$HOME/.local/bin/$t"
    done
    say "linked osic ngspice xschem magic netgen klayout in ~/.local/bin -> $REPO/bin/osic"
    case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo "NOTE: ~/.local/bin is not on PATH in this shell" ;; esac
}

# ---------------------------------------------------------------- digital flow (HDLPhy)

install_cmake() {
    [ "$("$TOOLS/cmake/bin/cmake" --version 2> /dev/null | head -1)" = "cmake version $CMAKE_VERSION" ] && return
    say "installing CMake $CMAKE_VERSION"
    local f=cmake-$CMAKE_VERSION-linux-x86_64.tar.gz
    curl -fsSL -o "$SRC/$f" "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/$f"
    curl -fsSL "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/cmake-$CMAKE_VERSION-SHA-256.txt" \
        | grep " $f\$" | (cd "$SRC" && sha256sum -c -) || die "CMake checksum mismatch"
    rm -rf "$TOOLS/cmake" && mkdir -p "$TOOLS/cmake"
    tar -C "$TOOLS/cmake" --strip-components=1 -xzf "$SRC/$f"
}

install_node() {
    [ "$("$TOOLS/node/bin/node" --version 2> /dev/null)" = "$NODE_VERSION" ] && { say "Node.js $NODE_VERSION already installed"; return; }
    say "installing Node.js $NODE_VERSION"
    local f=node-$NODE_VERSION-linux-x64.tar.xz
    curl -fsSL -o "$SRC/$f" "https://nodejs.org/dist/$NODE_VERSION/$f"
    curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep " $f\$" | (cd "$SRC" && sha256sum -c -) \
        || die "Node.js checksum mismatch"
    rm -rf "$TOOLS/node" && mkdir -p "$TOOLS/node"
    tar -C "$TOOLS/node" --strip-components=1 -xJf "$SRC/$f"
}

build_yosys() {
    if "$TOOLS/yosys/bin/yosys" -V 2> /dev/null | grep -q "Yosys ${YOSYS_REF#v} "; then say "yosys $YOSYS_REF already installed"; return; fi
    install_cmake
    say "building yosys $YOSYS_REF"
    if [ ! -d "$SRC/yosys/.git" ]; then git clone -q "$YOSYS_URL" "$SRC/yosys"; fi
    git -C "$SRC/yosys" fetch -q --tags origin
    git -C "$SRC/yosys" checkout -q --force "$YOSYS_REF"
    git -C "$SRC/yosys" submodule update -q --init --recursive
    rm -rf "$SRC/yosys/build-rel"
    (cd "$SRC/yosys" && PATH="$TOOLS/cmake/bin:$PATH" &&
     cmake -S . -B build-rel -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$TOOLS/yosys" \
         -DYOSYS_ENABLE_UNIT_TESTS=OFF > build-rel.configure.out &&
     cmake --build build-rel --parallel "$JOBS" > build-rel.make.out 2>&1 &&
     rm -rf "$TOOLS/yosys" && cmake --install build-rel > build-rel.install.out) \
        || die "yosys build failed; see $SRC/yosys/build-rel.*.out"
}

build_openroad() {
    if [ "$(cat "$TOOLS/openroad/.ref" 2> /dev/null)" = "$OPENROAD_REF" ] && [ -x "$TOOLS/openroad/bin/openroad" ]; then
        say "OpenROAD ${OPENROAD_REF:0:9} already installed"; return
    fi
    say "building OpenROAD ${OPENROAD_REF:0:9} with Bazel (about an hour)"
    if [ ! -x "$TOOLS/bazelisk/bin/bazelisk" ]; then
        mkdir -p "$TOOLS/bazelisk/bin"
        curl -fsSL -o "$SRC/bazelisk" "https://github.com/bazelbuild/bazelisk/releases/download/v$BAZELISK_VERSION/bazelisk-linux-amd64"
        echo "$BAZELISK_MD5  $SRC/bazelisk" | md5sum -c - > /dev/null || die "bazelisk checksum mismatch"
        chmod +x "$SRC/bazelisk" && mv "$SRC/bazelisk" "$TOOLS/bazelisk/bin/"
    fi
    if [ ! -d "$SRC/OpenROAD/.git" ]; then git clone -q --depth 1 "$OPENROAD_URL" "$SRC/OpenROAD"; fi
    git -C "$SRC/OpenROAD" fetch -q --depth 1 origin "$OPENROAD_REF"
    git -C "$SRC/OpenROAD" checkout -q --force "$OPENROAD_REF"
    git -C "$SRC/OpenROAD" submodule update -q --init --recursive --depth 1
    # The Bazel LLVM toolchain's lld wants libxml2.so.2; Ubuntu 26.04 ships libxml2.so.16. Upstream adds a
    # system symlink (root); a private one on LD_LIBRARY_PATH does the same without root.
    mkdir -p "$SRC/.bazel-libs"
    local xml
    xml=$(ls /usr/lib/x86_64-linux-gnu/libxml2.so.* 2> /dev/null | grep -v 'libxml2.so.2$' | head -1 || true)
    [ -e /usr/lib/x86_64-linux-gnu/libxml2.so.2 ] || [ -z "$xml" ] || ln -sfn "$xml" "$SRC/.bazel-libs/libxml2.so.2"
    # -j6 and half the RAM: the default (all cores) runs out of memory on 16 GB machines
    (cd "$SRC/OpenROAD" && "$TOOLS/bazelisk/bin/bazelisk" --output_user_root="$SRC/.bazel" run \
         --jobs="${OPENROAD_JOBS:-6}" --local_resources=memory=HOST_RAM*.5 --//:platform=cli \
         --action_env=LD_LIBRARY_PATH="$SRC/.bazel-libs" --host_action_env=LD_LIBRARY_PATH="$SRC/.bazel-libs" \
         //:install -- "$TOOLS/openroad" > "$SRC/openroad-build.log" 2>&1) \
        || die "OpenROAD build failed; see $SRC/openroad-build.log"
    echo "$OPENROAD_REF" > "$TOOLS/openroad/.ref"
}

cmd_digital() {
    need_deps "$APT_DIGITAL"
    mkdir -p "$SRC" "$TOOLS"
    install_node
    build_yosys
    build_openroad
    say "yosys:    $("$TOOLS/yosys/bin/yosys" -V 2> /dev/null)"
    say "OpenROAD: $("$TOOLS/openroad/bin/openroad" -version 2> /dev/null)"
    say "Node.js:  $("$TOOLS/node/bin/node" --version 2> /dev/null)"
}

cmd_check() {
    echo "ngspice: $("$TOOLS/ngspice/bin/ngspice" --version 2> /dev/null | grep -o 'ngspice-[0-9.]*' | head -1)"
    echo "xschem:  $("$TOOLS/xschem/bin/xschem" --version 2> /dev/null | grep -o 'V[0-9.]*[A-Z0-9]*' | head -1) ($(cat "$TOOLS/xschem/.ref" 2> /dev/null))"
    echo "magic:   $("$TOOLS/magic/bin/magic" --version 2> /dev/null | tail -1)"
    echo "netgen:  $(cat "$TOOLS/netgen/.ref" 2> /dev/null)"
    echo "klayout: $(/usr/bin/klayout -v 2> /dev/null)"
    echo "yosys:   $("$TOOLS/yosys/bin/yosys" -V 2> /dev/null)"
    echo "openroad: $("$TOOLS/openroad/bin/openroad" -version 2> /dev/null) ($(cat "$TOOLS/openroad/.ref" 2> /dev/null | cut -c1-9))"
    echo "node:    $("$TOOLS/node/bin/node" --version 2> /dev/null)"
    echo "PDKs in $PDK_ROOT: $(ls "$PDK_ROOT" 2> /dev/null | grep -v '^ciel$' | tr '\n' ' ')"
    "$REPO/bin/osic" --which
}

case "${1:-}" in
    deps)   # shellcheck disable=SC2086,SC2116  # $(echo $list): the list on one line
            case "${2:-}" in
                "")      echo "sudo apt install -y $(echo $APT_PACKAGES)" ;;
                digital) echo "sudo apt install -y $(echo $APT_DIGITAL)" ;;
                *)       die "deps: unknown list '$2' (none, or digital)" ;;
            esac ;;
    build)  cmd_build ;;
    pdkfix) cmd_pdkfix ;;
    links)  cmd_links ;;
    check)  cmd_check ;;
    all)    cmd_build; cmd_pdkfix; cmd_links; cmd_check ;;
    digital) cmd_digital ;;
    node)   mkdir -p "$SRC" "$TOOLS"; install_node; say "Node.js:  $("$TOOLS/node/bin/node" --version)" ;;
    cmake)  mkdir -p "$SRC" "$TOOLS"; install_cmake; say "CMake:    $("$TOOLS/cmake/bin/cmake" --version | head -1)" ;;
    *)      sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
