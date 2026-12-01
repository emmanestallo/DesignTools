#!/usr/bin/env bash
# ------------------------------------------------------------------
# install_dependencies.sh — install everything ICDesigner needs, then build and install the app.
# For Ubuntu/Debian on x86_64 (tested on Ubuntu 26.04). See INSTALL.md.
#
#   ./install_dependencies.sh             # everything; asks for the sudo password once, for apt
#   ./install_dependencies.sh --check     # only report what is installed; exit 1 if a required item is missing
#   ./install_dependencies.sh --print-apt # print the apt command and stop
#
# Options (to skip steps):  --no-apt  --no-tools  --no-xyce  --no-vacask  --no-openems  --no-pdks  --no-sky130  --no-ihp
#                           --no-app    (with --check: what they skip is not required)
# JOBS=<n>: parallel compile jobs (default: all cores). ../install.sh installs this and the digital flow (HDLTool).
# RETRIES=<n>: how often a failed VACASK download is tried again (default 10; 0: fail at once).
#
# Steps
#   1. apt: KLayout, Python 3, git, curl, compilers and the libraries ngspice/Magic/netgen are built
#      with, the libraries Electron needs, Xvfb (for the headless tests)
#   2. ngspice, Magic and netgen (and xschem) built from source into ~/eda/tools, by
#      ../setup/install-eda-tools.sh build; OpenVAF-Reloaded (Verilog-A compiler) into ~/eda/tools/openvaf;
#      Icarus Verilog 13 with libvvp (Verilog blocks co-simulated in ngspice) into ~/eda/tools/iverilog
#   2b. Xyce 7.10 (optional simulator) with Trilinos 14.4 and ADMS, built from source (~1 hour), and the
#      IHP Verilog-A models as Xyce plugins; skip with --no-xyce
#   2c. VACASK 0.3.4 (Verilog-A circuit simulator for vaLib, with its own OpenVAF-Reloaded): the prebuilt release
#      into ~/eda/tools/vacask; without the KLU/OpenBLAS system libraries they go to its deplib/ (apt-get download,
#      no root); a failed download is tried again (RETRIES); skip with --no-vacask
#   2d. openEMS 0.37 (FDTD EM solver for the IHP gds2openEMS flow) with CSXCAD and their Python bindings, from
#      source, without root: a conda-forge environment (micromamba) with Python 3.12, the compilers and the
#      libraries, a minimal VTK 9.7.2 from source, then fparser/CSXCAD/openEMS into ~/eda/tools/openems
#      (~30 min); ICDesigner runs it through ~/eda/tools/openems/bin/openems-python; skip with --no-openems
#   3. Node.js into ~/eda/tools/node (../setup/install-eda-tools.sh node)
#   4. PDKs into ~/eda/pdks:
#        sky130A     ciel (in a Python venv in ~/eda/tools/ciel), pinned version
#        ihp-sg13g2  IHP-Open-PDK at a pinned commit (~/eda/src/IHP-Open-PDK, linked into ~/eda/pdks), with
#                    its Verilog-A models compiled to OSDI by OpenVAF-Reloaded (~/eda/tools/openvaf)
#   5. ICDesigner: npm install, build, install into ~/.local (command ic-designer, menu entry)
#
# Locations: EDA_HOME (default ~/eda), PDK_ROOT (default $EDA_HOME/pdks). Nothing outside them, apt and
# ~/.local is touched. Re-running is safe: finished steps are skipped.
# ------------------------------------------------------------------
set -euo pipefail

HERE=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)
REPO=$(cd "$HERE/.." && pwd -P)
SETUP=$REPO/setup/install-eda-tools.sh
EDA=${EDA_HOME:-$HOME/eda}
SRC=$EDA/src
TOOLS=$EDA/tools
PDK_ROOT=${PDK_ROOT:-$EDA/pdks}
export EDA_HOME=$EDA PDK_ROOT
JOBS=${JOBS:-$(nproc)}       # parallel compile jobs of the Icarus, ADMS, Trilinos and Xyce builds
RETRIES=${RETRIES:-10}       # further attempts after a failed download (step_vacask)

# pinned versions: the ones ICDesigner was tested with (2026-11-27)
SKY130_VERSION=1689ac3f2dc763876eaf967227c7dfe831b031ae     # open_pdks build, from ciel
CIEL_VERSION=3.3.0
IHP_URL=https://github.com/IHP-GmbH/IHP-Open-PDK.git
IHP_COMMIT=63b8b4c493f8822b3fd3c1797a21e2768e7a1ad5          # IHP-Open-PDK dev branch, 2026-11-23
OPENVAF_VERSION=v24.0.2mob                                    # OpenVAF-Reloaded
OPENVAF_SHA256=b12b7b1726d103e18c2588c3a1f91f8475cf03df8a3bde14d919797d221e3110
OPENVAF_URL=https://github.com/OpenVAF/OpenVAF-Reloaded/releases/download/$OPENVAF_VERSION/openvaf-r-$OPENVAF_VERSION-linux-x86_64.tar.gz
KLAYOUT_MIN=0.29          # the IHP PCells and LVS deck need it
IVERILOG_TAG=v13_0                                            # Icarus Verilog: --enable-libvvp is new in 13
XYCE_TAG=Release-7.10.0
TRILINOS_BRANCH=trilinos-release-14-4-branch                  # the Trilinos Xyce 7.10 names (14.4 .. 16.1)
ADMS_VERSION=2.3.7                                            # release tarball: no Perl XML::LibXML needed
VACASK_VERSION=0.3.4                                          # Verilog-A circuit simulator (vaLib)
VACASK_SHA256=780949fc75181d5839cc8c8091e05c2ca2e70a73c9f920e88553228061c44027
VACASK_URL=https://codeberg.org/arpadbuermen/VACASK/releases/download/_$VACASK_VERSION/vacask_${VACASK_VERSION}_linux-x86_64.tar.gz
OSDI_MODELS="psp103 psp103_nqs r3_cmc mosvar cap_cmomi cap_cmomf"   # what the IHP .spiceinit loads
# openEMS (2026-11-29): openEMS-Project release, with its submodules at that tag: openEMS 305df56 (v0.37.0),
# CSXCAD c46e320 (v0.7.0), fparser 4b9c845 (master). AppCSXCAD/QCSXCAD (Qt GUI) and hyp2mat are not built.
OPENEMS_URL=https://github.com/thliebig/openEMS-Project.git
OPENEMS_TAG=v0.37.0
OPENEMS_COMMIT=974294ba7d812ef5a46a4760593057aee7ce6866
OPENEMS_VTK_VERSION=9.7.2                                     # minimal VTK built from source (see step_openems)
OPENEMS_VTK_SHA256=fecef55df5caec6298ce190024060a90ce3bb515033c0f18968b9ab5c12bf796
# the conda-forge environment: Python for the bindings and the IHP workflow (gdspy, shapely), the C/C++ compilers
# and the libraries openEMS links (HDF5, CGAL, TinyXML, Boost)
OPENEMS_CONDA_SPECS="python=3.12.16 hdf5=1.14.6 cgal-cpp=6.2.1 tinyxml=2.6.2 libboost-devel=1.90.0 numpy=2.5.5
  h5py=3.16.0 matplotlib-base=3.11.2 shapely=2.2.0 gdspy=1.6.13 cython=3.3.2 setuptools=84.2.1 setuptools-scm=10.3.4
  pip c-compiler=2.0.0 cxx-compiler=2.0.0 cmake=4.5.1 make=4.4.1"
MICROMAMBA_VERSION=2.10.0-0
MICROMAMBA_SHA256=701f39c06f8e6a670a0e186c8479b9e5c0502a2f0cda6cef65d83bdd2875e8bd
MICROMAMBA_URL=https://github.com/mamba-org/micromamba-releases/releases/download/$MICROMAMBA_VERSION/micromamba-linux-64

# apt packages besides the ones setup/install-eda-tools.sh builds the tools with (that list is read from it).
# "a|b": the first one apt knows (Ubuntu 24.04 renamed some libraries with a t64 suffix).
APT_EXTRA="build-essential pkg-config git curl ca-certificates xz-utils python3 python3-venv
  autoconf gperf bison flex bc libblas-dev liblapack-dev libsuitesparse-dev libfftw3-dev libopenblas0|libopenblas0-pthread
  libnss3 libatk1.0-0t64|libatk1.0-0 libatk-bridge2.0-0t64|libatk-bridge2.0-0 libcups2t64|libcups2
  libgtk-3-0t64|libgtk-3-0 libgbm1 libasound2t64|libasound2 libxss1 libxkbcommon0 libdrm2
  libxcomposite1 libxdamage1 libxrandr2 libpango-1.0-0"

do_apt=1 do_tools=1 do_xyce=1 do_vacask=1 do_openems=1 do_sky=1 do_ihp=1 do_app=1 mode=install
for a in "$@"; do
    case "$a" in
        --no-apt) do_apt=0 ;;
        --no-tools) do_tools=0 ;;
        --no-xyce) do_xyce=0 ;;
        --no-vacask) do_vacask=0 ;;
        --no-openems) do_openems=0 ;;
        --no-pdks) do_sky=0; do_ihp=0 ;;
        --no-sky130) do_sky=0 ;;
        --no-ihp) do_ihp=0 ;;
        --no-app) do_app=0 ;;
        --check) mode=check ;;
        --print-apt) mode=print-apt ;;
        -h|--help) sed -n '2,39p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option $a (see --help)" >&2; exit 2 ;;
    esac
done

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# retry <what> <command...>: runs the command and, while it fails, again: up to $RETRIES more times, after a
# pause that grows by 5 s each time (a release server answers at times with an error or cuts the transfer)
retry() {
    local what=$1 n=0
    shift
    until "$@"; do
        n=$((n + 1))
        [ "$n" -le "$RETRIES" ] || return 1
        warn "$what failed: retry $n of $RETRIES in $((n * 5)) s"
        sleep $((n * 5))
    done
}

[ -x "$SETUP" ] || die "$SETUP not found: run this script from the ICDesigner/ folder of a full checkout of the repository"
[ "$(uname -m)" = x86_64 ] || warn "only x86_64 is tested (the OpenVAF and Node.js downloads are x86_64)"

# ---------------------------------------------------------------- 1. apt

apt_known() { apt-cache show "$1" > /dev/null 2>&1; }
apt_installed() { dpkg-query -W -f='${Status}' "$1" 2> /dev/null | grep -q 'install ok installed'; }
apt_list() {   # the packages to have, alternatives resolved
    local p alt found
    for p in $("$SETUP" deps | sed 's/^sudo apt install -y //') $APT_EXTRA; do
        case "$p" in
            # none known (no package lists yet, before apt-get update): the first name rather than none
            *'|'*) found=""
                   for alt in ${p//|/ }; do if apt_installed "$alt" || apt_known "$alt"; then found=$alt; break; fi; done
                   echo "${found:-${p%%|*}}" ;;
            *) echo "$p" ;;
        esac
    done
}
apt_missing() { local p; for p in $(apt_list); do apt_installed "$p" || echo "$p"; done; }

step_apt() {
    command -v apt-get > /dev/null || die "apt-get not found: on other distributions install the packages listed by --print-apt by hand, then run with --no-apt"
    local missing
    missing=$(apt_missing | tr '\n' ' ')
    if [ -z "${missing// /}" ]; then say "apt packages: all installed"; return; fi
    say "installing apt packages: $missing"
    local sudo=""
    [ "$(id -u)" = 0 ] || sudo=sudo
    [ -z "$sudo" ] || command -v sudo > /dev/null || die "sudo not found; as root run: apt-get install -y $missing"
    $sudo apt-get update
    # shellcheck disable=SC2086
    $sudo apt-get install -y $missing
}

version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }   # version_ge have need

check_klayout() {
    local v
    v=$(klayout -v 2> /dev/null | awk '{print $2}') || true
    if [ -z "$v" ]; then warn "KLayout not found"; return; fi
    if ! version_ge "$v" "$KLAYOUT_MIN"; then
        warn "KLayout $v is older than $KLAYOUT_MIN: SKY130 works, the IHP device generators and LVS do not."
        warn "  Install a newer one from https://www.klayout.de/build.html (the Ubuntu .deb), e.g."
        warn "  sudo apt install ./klayout_0.30.*_amd64.deb"
    fi
}

# ---------------------------------------------------------------- 2./3. tools and Node.js

step_tools() {
    say "ngspice, Magic, netgen, xschem (setup/install-eda-tools.sh build; the first build takes ~10 min)"
    "$SETUP" build
    "$SETUP" pdkfix
    # compiles the veriloga views of designs (and the IHP models, step 4b)
    install_openvaf
}

step_node() { "$SETUP" node; }

# Icarus Verilog with libvvp: ngspice's d_cosim (simulation="ivlng") runs the Verilog blocks in it
# With --enable-libvvp the vvp program itself is linked against libvvp.so: the run path in the binary lets it
# start from $TOOLS/iverilog/bin without LD_LIBRARY_PATH (HDL Simulator runs it that way)
iverilog_ok() { [ -f "$TOOLS/iverilog/lib/libvvp.so" ] && "$TOOLS/iverilog/bin/vvp" -V > /dev/null 2>&1; }
step_iverilog() {
    if iverilog_ok; then say "Icarus Verilog already in $TOOLS/iverilog"; return; fi
    say "Icarus Verilog $IVERILOG_TAG with libvvp"
    local d=$SRC/iverilog
    [ -d "$d/.git" ] || git clone -q --depth 1 --branch "$IVERILOG_TAG" https://github.com/steveicarus/iverilog.git "$d"
    git -C "$d" clean -qfdx     # a rebuild of an install whose vvp does not start: link everything again
    (cd "$d" && sh autoconf.sh && ./configure --prefix="$TOOLS/iverilog" --enable-libvvp LDFLAGS="-Wl,-rpath,$TOOLS/iverilog/lib" \
        && make -j"$JOBS" && make install) > "$SRC/iverilog-build.log" 2>&1 \
        || die "Icarus Verilog build failed (see $SRC/iverilog-build.log)"
    iverilog_ok || die "Icarus Verilog is installed but $TOOLS/iverilog/bin/vvp does not start (ldd $TOOLS/iverilog/bin/vvp)"
}

# Xyce: ADMS (for the Verilog-A plugins), Trilinos (serial, the packages Xyce uses), Xyce with plugin support
step_xyce() {
    local cm=cmake
    [ -x "$TOOLS/cmake/bin/cmake" ] && cm=$TOOLS/cmake/bin/cmake
    # Trilinos 14.4 needs CMake >= 3.23 (none is installed by apt): without a usable one, the setup script
    # unpacks the upstream binary into $TOOLS/cmake (the one the digital flow builds yosys with)
    if ! version_ge "$("$cm" --version 2> /dev/null | head -1 | awk '{print $3}')" 3.23; then
        "$SETUP" cmake
        cm=$TOOLS/cmake/bin/cmake
    fi
    command -v "$cm" > /dev/null || die "cmake not found (setup/install-eda-tools.sh cmake installs one into $TOOLS/cmake)"
    if [ ! -x "$TOOLS/adms/bin/admsXml" ]; then
        say "ADMS $ADMS_VERSION"
        curl -fsSL -o "$SRC/adms-$ADMS_VERSION.tar.gz" "https://github.com/Qucs/ADMS/releases/download/release-$ADMS_VERSION/adms-$ADMS_VERSION.tar.gz"
        rm -rf "$SRC/adms-$ADMS_VERSION"
        tar -C "$SRC" -xzf "$SRC/adms-$ADMS_VERSION.tar.gz"
        # the tarball has the sources that its Perl scripts (XML::LibXML) generate, but configure still checks
        # for the module: a stub satisfies the check; gnu17 because the generated parser is not C23
        mkdir -p "$SRC/adms-perlstub/XML"
        printf 'package XML::LibXML;\nour $VERSION = "2.0";\n1;\n' > "$SRC/adms-perlstub/XML/LibXML.pm"
        (cd "$SRC/adms-$ADMS_VERSION" && PERL5LIB="$SRC/adms-perlstub" ./configure --prefix="$TOOLS/adms" CFLAGS="-O2 -std=gnu17" \
            && make -j"$JOBS" && make install) > "$SRC/adms-build.log" 2>&1 \
            || die "ADMS build failed (see $SRC/adms-build.log)"
    fi
    [ -d "$SRC/Xyce/.git" ] || git clone -q --depth 1 --branch "$XYCE_TAG" https://github.com/Xyce/Xyce.git "$SRC/Xyce"
    if [ ! -f "$TOOLS/trilinos/lib/cmake/Trilinos/TrilinosConfig.cmake" ]; then
        say "Trilinos ($TRILINOS_BRANCH; ~30 min)"
        [ -d "$SRC/Trilinos/.git" ] || git clone -q --depth 1 --branch "$TRILINOS_BRANCH" https://github.com/trilinos/Trilinos.git "$SRC/Trilinos"
        rm -rf "$SRC/trilinos-build"
        { "$cm" -S "$SRC/Trilinos" -B "$SRC/trilinos-build" -C "$SRC/Xyce/cmake/trilinos/trilinos-base.cmake" \
            -DCMAKE_INSTALL_PREFIX="$TOOLS/trilinos" -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
            -DTrilinos_ENABLE_Fortran=OFF -DAMD_INCLUDE_DIRS=/usr/include/suitesparse \
            -DCMAKE_CXX_FLAGS="-Wno-template-body" -DCMAKE_C_FLAGS="-std=gnu17 -Wno-error=implicit-function-declaration" \
          && "$cm" --build "$SRC/trilinos-build" -j"$JOBS" -t install; } > "$SRC/trilinos-build.log" 2>&1 \
            || die "Trilinos build failed (see $SRC/trilinos-build.log)"
    fi
    # Xyce 7.10 bug: in "-plugin a.so,b.so,c.so" every entry but the first and the last takes the rest of the
    # list along (substr with a position as the length); the IHP models need three plugins
    sed -i 's/Device::registerPlugin(plugin.substr(i, j).c_str());/Device::registerPlugin(plugin.substr(i, j == std::string::npos ? j : j - i).c_str());/' \
        "$SRC/Xyce/src/CircuitPKG/N_CIR_Xyce.C"
    if [ ! -x "$TOOLS/xyce/bin/Xyce" ]; then
        say "Xyce $XYCE_TAG (~20 min)"
        rm -rf "$SRC/xyce-build"
        { PATH="$TOOLS/adms/bin:$PATH" "$cm" -S "$SRC/Xyce" -B "$SRC/xyce-build" -DCMAKE_INSTALL_PREFIX="$TOOLS/xyce" \
            -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DTrilinos_ROOT="$TOOLS/trilinos" \
            -DXyce_PLUGIN_SUPPORT=ON -DBUILD_SHARED_LIBS=ON -DCMAKE_INSTALL_RPATH="$TOOLS/xyce/lib;$TOOLS/trilinos/lib" \
          && "$cm" --build "$SRC/xyce-build" -j"$JOBS" -t install; } > "$SRC/xyce-build.log" 2>&1 \
            || die "Xyce build failed (see $SRC/xyce-build.log)"
    fi
}

# the IHP Verilog-A models (PSP 103, R3, MOSVAR) as plugins for this Xyce (the PDK's own .so files are built
# against another Xyce, with MPI)
xyce_plugins_ok() { local m; for m in PSP103_VA r3_cmc mosvar; do [ -f "$TOOLS/xyce/plugins/ihp-sg13g2/libXyce_Plugin_$m.so" ] || return 1; done; }
step_xyce_ihp() {
    [ -x "$TOOLS/xyce/bin/buildxyceplugin.sh" ] || return 0
    if xyce_plugins_ok; then say "IHP Xyce plugins already built"; return; fi
    say "IHP Verilog-A models as Xyce plugins"
    local p=$TOOLS/xyce/plugins/ihp-sg13g2 va=$PDK_ROOT/ihp-sg13g2/libs.tech/verilog-a m b
    mkdir -p "$p"
    # buildxyceplugin.sh runs admsXml in its destination folder: build in a copy of the model folder (where the
    # `include files are), then keep the plugin
    for m in psp103/psp103.va r3_cmc/r3_cmc.va mosvar/mosvar.va; do
        b=$(mktemp -d)
        cp -r "$va/$(dirname "$m")/." "$b/"
        # the PDK's mosvar/discipline.h is the Accellera header (discrete disciplines), which ADMS 2.3.7 cannot
        # parse ("syntax error at line 21"); without it ADMS writes its own simplified header
        rm -f "$b/discipline.h"
        (cd "$b" && PATH="$TOOLS/cmake/bin:$PATH" "$TOOLS/xyce/bin/buildxyceplugin.sh" "$b/$(basename "$m")" "$b") > "$SRC/xyce-plugin-$(basename "$m" .va).log" 2>&1 \
            || die "Xyce plugin $m failed (see $SRC/xyce-plugin-$(basename "$m" .va).log and $b/buildxyceplugin.log)"
        cp "$b"/*.so "$p/"
        rm -rf "$b"
    done
}

# ---------------------------------------------------------------- 4. PDKs

sky130_ok() { [ -f "$PDK_ROOT/sky130A/libs.tech/ngspice/sky130.lib.spice" ] && [ -f "$PDK_ROOT/sky130A/libs.tech/magic/sky130A.magicrc" ]; }

step_sky130() {
    if sky130_ok; then say "sky130A already in $PDK_ROOT"; return; fi
    say "sky130A $SKY130_VERSION with ciel (downloads ~1 GB)"
    local venv=$TOOLS/ciel
    if [ ! -x "$venv/bin/ciel" ]; then
        python3 -m venv "$venv" || die "python3 -m venv failed: install python3-venv"
        "$venv/bin/pip" install -q --upgrade pip
        "$venv/bin/pip" install -q "ciel==$CIEL_VERSION"
    fi
    mkdir -p "$PDK_ROOT"
    # enable also downloads the version into $PDK_ROOT/ciel and links $PDK_ROOT/sky130A to it
    "$venv/bin/ciel" enable --pdk-root "$PDK_ROOT" --pdk-family sky130 "$SKY130_VERSION"
    sky130_ok || die "ciel finished but $PDK_ROOT/sky130A is incomplete"
}

# the SG13_dev PCells (sg13g2_pycell_lib) import these two; they are git submodules of IHP-Open-PDK
IHP_SUBMODULES="ihp-sg13g2/libs.tech/klayout/python/pycell4klayout-api ihp-sg13g2/libs.tech/klayout/python/pypreprocessor"
ihp_ok() {
    local p=$PDK_ROOT/ihp-sg13g2/libs.tech/klayout
    [ -f "$p/tech/lvs/sg13g2.lvs" ] && [ -d "$p/python/pycell4klayout-api/source" ] && [ -d "$p/python/pypreprocessor/pypreprocessor" ]
}
osdi_ok() { local m; for m in $OSDI_MODELS; do [ -f "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/osdi/$m.osdi" ] || return 1; done; }

# the OpenVAF library path: the release binary is linked against LLVM 18 (libLLVM.so.18.1)
openvaf_env() { echo "LD_LIBRARY_PATH=$TOOLS/openvaf/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; }
openvaf_ok() { env "$(openvaf_env)" "$TOOLS/openvaf/bin/openvaf-r" --version > /dev/null 2>&1; }

install_openvaf() {
    local d
    if [ ! -x "$TOOLS/openvaf/bin/openvaf-r" ]; then
        say "OpenVAF-Reloaded $OPENVAF_VERSION"
        d=$(mktemp -d)
        curl -fsSL -o "$d/openvaf.tar.gz" "$OPENVAF_URL"
        echo "$OPENVAF_SHA256  $d/openvaf.tar.gz" | sha256sum -c - > /dev/null || die "OpenVAF checksum mismatch"
        mkdir -p "$d/x" "$TOOLS/openvaf/bin"
        tar -C "$d/x" -xzf "$d/openvaf.tar.gz"
        install -m 755 "$d"/x/openvaf-r-*/bin/openvaf-r "$TOOLS/openvaf/bin/openvaf-r"
        rm -rf "$d"
    fi
    openvaf_ok && return
    # LLVM 18 is not the distribution's LLVM (Ubuntu 26.04 has 21): its library goes next to openvaf-r, from
    # the libllvm18 package (apt-get download needs no root); ICDesigner sets LD_LIBRARY_PATH to it
    say "libLLVM 18 for OpenVAF (into $TOOLS/openvaf/lib)"
    d=$(mktemp -d)
    (cd "$d" && apt-get download libllvm18 > /dev/null 2>&1) || die "OpenVAF needs libLLVM.so.18.1: apt-get download libllvm18 failed (install LLVM 18 and copy libLLVM.so.18.1 into $TOOLS/openvaf/lib)"
    dpkg -x "$d"/libllvm18_*.deb "$d/x"
    mkdir -p "$TOOLS/openvaf/lib"
    cp -L "$d"/x/usr/lib/*/libLLVM.so.18.1 "$TOOLS/openvaf/lib/"
    rm -rf "$d"
    openvaf_ok || die "openvaf-r still does not run: ldd $TOOLS/openvaf/bin/openvaf-r"
}

step_ihp() {
    local dir=$SRC/IHP-Open-PDK
    if ihp_ok; then say "ihp-sg13g2 already in $PDK_ROOT"
    else
        if [ -e "$PDK_ROOT/ihp-sg13g2" ] && [ "$(readlink -f "$PDK_ROOT/ihp-sg13g2")" != "$(readlink -f "$dir/ihp-sg13g2" 2> /dev/null)" ]; then
            die "$PDK_ROOT/ihp-sg13g2 is incomplete (no LVS deck or PCell libraries) and is not this script's checkout: move it away and run again, or keep it with --no-ihp"
        fi
        say "IHP-Open-PDK ${IHP_COMMIT:0:9} (shallow checkout in $dir, ~1.3 GB)"
        mkdir -p "$SRC" "$PDK_ROOT"
        [ -d "$dir/.git" ] || git init -q "$dir"
        if [ "$(git -C "$dir" rev-parse -q --verify HEAD 2> /dev/null)" != "$IHP_COMMIT" ]; then
            git -C "$dir" fetch -q --depth 1 "$IHP_URL" "$IHP_COMMIT"
            git -C "$dir" checkout -q --force FETCH_HEAD
        fi
        # shellcheck disable=SC2086
        git -C "$dir" submodule update -q --init --depth 1 -- $IHP_SUBMODULES \
            || git -C "$dir" submodule update -q --init -- $IHP_SUBMODULES
        echo "$IHP_COMMIT" > "$dir/ihp-sg13g2/COMMIT"
        [ -e "$PDK_ROOT/ihp-sg13g2" ] || ln -s "$dir/ihp-sg13g2" "$PDK_ROOT/ihp-sg13g2"
        ihp_ok || die "$PDK_ROOT/ihp-sg13g2 is incomplete after the checkout"
    fi
    if osdi_ok; then say "IHP OSDI models already compiled"; return; fi
    install_openvaf
    say "compiling the IHP Verilog-A models (PSP 103 takes a few minutes)"
    # in a scratch copy: the PDK's own compile script, with r3_cmc's current-density and voltage
    # warnings only under -DSOA_CHECK (as IIC-OSIC-TOOLS builds it; the tested setup used that)
    # IIC-OSIC-TOOLS: H. Pretl, G. Zachl, S. Dorrer, https://github.com/iic-jku/IIC-OSIC-TOOLS, doi:10.5281/zenodo.14387234
    local b
    b=$(mktemp -d)
    cp -r "$PDK_ROOT/ihp-sg13g2/libs.tech/verilog-a" "$b/verilog-a"
    mkdir -p "$b/ngspice/osdi"
    python3 - "$b/verilog-a/r3_cmc/r3_cmc.va" << 'EOF' || warn "r3_cmc.va not patched (its layout changed); it is compiled as it is"
import sys
p = sys.argv[1]
s = open(p).read()
if '`ifdef SOA_CHECK' not in s:
    a = s.index('        if (abs(Irb/weff_um)>jmax) begin')
    b = s.index('    end // evaluateStatic')
    open(p, 'w').write(s[:a] + '        `ifdef SOA_CHECK\n' + s[a:b] + '        `endif\n' + s[b:])
EOF
    (cd "$b/verilog-a" && env "$(openvaf_env)" PATH="$TOOLS/openvaf/bin:$PATH" bash ./openvaf-compile-va.sh) || die "OSDI compilation failed (in $b)"
    mkdir -p "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/osdi"
    cp "$b"/ngspice/osdi/*.osdi "$PDK_ROOT/ihp-sg13g2/libs.tech/ngspice/osdi/"
    rm -rf "$b"
    osdi_ok || die "OSDI models missing after compilation"
}

# ---------------------------------------------------------------- 5. the app

step_app() {
    say "building and installing ICDesigner"
    "$HERE/build_app.sh" --install
    local exe=$HOME/.local/opt/ic-designer/ic-designer
    if [ -x "$exe" ] && ldd "$exe" | grep -q 'not found'; then
        warn "libraries Electron needs are missing:"; ldd "$exe" | grep 'not found' >&2
    fi
}

# ---------------------------------------------------------------- VACASK

vacask_env() { echo "LD_LIBRARY_PATH=$TOOLS/vacask/deplib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; }
vacask_ok() { [ -x "$TOOLS/vacask/bin/vacask" ] && env "$(vacask_env)" "$TOOLS/vacask/bin/vacask" --help > /dev/null 2>&1; }
# the release tarball into <file>; the checksum is part of the attempt, so that a cut or replaced transfer
# (an error page sent as the file) is fetched again
vacask_fetch() {
    curl -fsSL -o "$1" "$VACASK_URL" || return 1
    echo "$VACASK_SHA256  $1" | sha256sum -c - > /dev/null 2>&1 || { warn "VACASK checksum mismatch"; return 1; }
}
step_vacask() {
    if vacask_ok; then say "VACASK already installed"; return; fi
    local d
    if [ ! -x "$TOOLS/vacask/bin/vacask" ]; then
        say "VACASK $VACASK_VERSION (prebuilt release)"
        d=$(mktemp -d)
        retry "VACASK download" vacask_fetch "$d/vacask.tar.gz" \
            || die "cannot download $VACASK_URL: the server may be down (run the script again later, or skip VACASK with --no-vacask)"
        mkdir -p "$TOOLS"
        tar xzf "$d/vacask.tar.gz" -C "$d"
        rm -rf "$TOOLS/vacask"
        mv "$d/vacask_${VACASK_VERSION}_linux-x86_64" "$TOOLS/vacask"
        rm -rf "$d"
    fi
    vacask_ok && return
    # the shared libraries it links (KLU, OpenBLAS) are not system-wide: fetch the Ubuntu packages without root
    say "VACASK: KLU and OpenBLAS into $TOOLS/vacask/deplib (apt-get download)"
    d=$(mktemp -d)
    local blas=libopenblas0-openmp
    apt_known libopenblas0-pthread && blas=libopenblas0-pthread
    retry "apt-get download of the VACASK libraries" env -C "$d" \
        apt-get download libklu2 libbtf2 libcolamd3 libccolamd3 libcamd3 libamd3 libsuitesparseconfig7 "$blas" > /dev/null \
        || die "apt-get download of the VACASK libraries failed"
    mkdir -p "$d/x" "$TOOLS/vacask/deplib"
    for f in "$d"/*.deb; do dpkg-deb -x "$f" "$d/x"; done
    find "$d/x" -name '*.so*' \( -type f -o -type l \) -exec cp -a {} "$TOOLS/vacask/deplib/" \;
    rm -rf "$d"
    vacask_ok || die "VACASK does not run (check: ldd $TOOLS/vacask/bin/vacask)"
}

# ---------------------------------------------------------------- openEMS

# ICDesigner only calls the wrapper; it sets the library path and runs the environment's Python
OPENEMS=$TOOLS/openems
openems_ok() {
    [ -x "$OPENEMS/bin/openems-python" ] &&
        "$OPENEMS/bin/openems-python" -c "import CSXCAD, openEMS, gdspy, shapely, h5py, numpy" > /dev/null 2>&1
}

install_micromamba() {
    [ -x "$TOOLS/micromamba/bin/micromamba" ] && return
    say "micromamba $MICROMAMBA_VERSION"
    local d
    d=$(mktemp -d)
    curl -fsSL -o "$d/micromamba" "$MICROMAMBA_URL" || die "cannot download $MICROMAMBA_URL"
    echo "$MICROMAMBA_SHA256  $d/micromamba" | sha256sum -c - > /dev/null || die "micromamba checksum mismatch"
    mkdir -p "$TOOLS/micromamba/bin"
    install -m 755 "$d/micromamba" "$TOOLS/micromamba/bin/micromamba"
    rm -rf "$d"
}

# openEMS has no apt/PyPI/conda-forge package: everything is built with the environment's compilers (GCC 15.3,
# against its libstdc++), so the system compiler and libraries are not involved. Parallel compile jobs: 4 by
# default (OPENEMS_JOBS overrides it): VTK's array instantiation files take 1-2 GB of RAM each, and 16 jobs ran
# a 16 GB machine out of memory.
step_openems() {
    if openems_ok; then say "openEMS already installed"; return; fi
    local p=$OPENEMS e=$OPENEMS/env s=$SRC/openEMS-Project v=$SRC/VTK-$OPENEMS_VTK_VERSION m
    local jobs=${OPENEMS_JOBS:-4} vtkmm=${OPENEMS_VTK_VERSION%.*} log=$SRC/openems-build.log
    local path=$e/bin:$PATH
    mkdir -p "$SRC" "$p"
    if [ ! -x "$e/bin/python" ]; then
        install_micromamba
        say "openEMS: conda-forge environment in $e (Python, compilers, HDF5, CGAL, Boost; ~600 MB download)"
        # shellcheck disable=SC2086
        MAMBA_ROOT_PREFIX=$TOOLS/micromamba/root "$TOOLS/micromamba/bin/micromamba" create -y -p "$e" \
            -c conda-forge --override-channels $OPENEMS_CONDA_SPECS > "$SRC/openems-env.log" 2>&1 \
            || { rm -rf "$e"; die "micromamba create failed (see $SRC/openems-env.log)"; }
    fi
    if [ "$(git -C "$s" rev-parse -q --verify HEAD 2> /dev/null)" != "$OPENEMS_COMMIT" ]; then
        say "openEMS-Project $OPENEMS_TAG sources ($s)"
        [ -d "$s/.git" ] || git clone -q "$OPENEMS_URL" "$s"
        git -C "$s" fetch -q --tags origin
        git -C "$s" checkout -q --force "$OPENEMS_TAG"
        [ "$(git -C "$s" rev-parse HEAD)" = "$OPENEMS_COMMIT" ] || die "openEMS-Project $OPENEMS_TAG is not commit $OPENEMS_COMMIT"
    fi
    git -C "$s" submodule update -q --init -- fparser CSXCAD openEMS
    # VTK (field dumps, STL/PLY import): conda-forge's vtk-base cannot be used. Every build of it depends on
    # qt6-main, and its CMake package lists VTK::IOFFMPEG, whose library is in the separate vtk-io-ffmpeg package:
    # find_package(VTK) in CSXCAD fails with 'The imported target "VTK::IOFFMPEG" references the file
    # .../libvtkIOFFMPEG-9.7.so.9.7 but this file does not exist'. vtk-io-ffmpeg pulls in FFmpeg and OpenVINO
    # (the environment grows from ~1.9 to ~3.6 GB). A VTK with only the I/O modules openEMS and CSXCAD use
    # (IOXML, IOGeometry, IOLegacy, IOPLY), no rendering and no Qt, builds in ~15 minutes.
    if [ ! -f "$p/lib/cmake/vtk-$vtkmm/vtk-config.cmake" ]; then
        say "VTK $OPENEMS_VTK_VERSION, I/O modules only (~15 min)"
        if [ ! -f "$v/CMakeLists.txt" ]; then
            curl -fsSL -o "$SRC/VTK-$OPENEMS_VTK_VERSION.tar.gz" "https://www.vtk.org/files/release/$vtkmm/VTK-$OPENEMS_VTK_VERSION.tar.gz" \
                || die "cannot download VTK $OPENEMS_VTK_VERSION"
            echo "$OPENEMS_VTK_SHA256  $SRC/VTK-$OPENEMS_VTK_VERSION.tar.gz" | sha256sum -c - > /dev/null || die "VTK checksum mismatch"
            tar -C "$SRC" -xzf "$SRC/VTK-$OPENEMS_VTK_VERSION.tar.gz"
        fi
        { PATH=$path cmake -S "$v" -B "$v-build" -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$p" \
            -DCMAKE_C_COMPILER="$e/bin/gcc" -DCMAKE_CXX_COMPILER="$e/bin/g++" -DBUILD_SHARED_LIBS=ON \
            -DVTK_BUILD_TESTING=OFF -DVTK_BUILD_EXAMPLES=OFF -DVTK_BUILD_DOCUMENTATION=OFF -DVTK_ENABLE_WRAPPING=OFF \
            -DVTK_WRAP_PYTHON=OFF -DVTK_GROUP_ENABLE_Imaging=DONT_WANT -DVTK_GROUP_ENABLE_MPI=DONT_WANT \
            -DVTK_GROUP_ENABLE_Qt=NO -DVTK_GROUP_ENABLE_Rendering=DONT_WANT -DVTK_GROUP_ENABLE_StandAlone=DONT_WANT \
            -DVTK_GROUP_ENABLE_Views=DONT_WANT -DVTK_GROUP_ENABLE_Web=DONT_WANT \
            -DVTK_MODULE_ENABLE_VTK_IOXML=YES -DVTK_MODULE_ENABLE_VTK_IOGeometry=YES \
            -DVTK_MODULE_ENABLE_VTK_IOLegacy=YES -DVTK_MODULE_ENABLE_VTK_IOPLY=YES \
          && PATH=$path cmake --build "$v-build" -j"$jobs" && PATH=$path cmake --install "$v-build"; } \
            > "$SRC/openems-vtk-build.log" 2>&1 || die "VTK build failed (see $SRC/openems-vtk-build.log)"
    fi
    # fparser, CSXCAD, openEMS (C++). CMake 4 needs CMAKE_POLICY_VERSION_MINIMUM for their old minimum versions;
    # their RPATH (CMAKE_INSTALL_RPATH_USE_LINK_PATH) covers $p/lib and $e/lib.
    if [ ! -x "$p/bin/openEMS" ]; then
        : > "$log"
        for m in fparser CSXCAD openEMS; do
            say "openEMS: building $m"
            { PATH=$path cmake -S "$s/$m" -B "$s/build-$m" -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$p" \
                -DCMAKE_PREFIX_PATH="$p;$e" -DCMAKE_C_COMPILER="$e/bin/gcc" -DCMAKE_CXX_COMPILER="$e/bin/g++" \
                -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DFPARSER_ROOT_DIR="$p" -DCSXCAD_ROOT_DIR="$p" -DTinyXML_ROOT_DIR="$e" \
              && PATH=$path cmake --build "$s/build-$m" -j"$jobs" && PATH=$path cmake --install "$s/build-$m"; } \
                >> "$log" 2>&1 || die "$m build failed (see $log)"
        done
    fi
    # the Python bindings (Cython) into the environment, against the libraries in $p
    for m in CSXCAD openEMS; do
        say "openEMS: $m Python bindings"
        (cd "$s/$m/python" && PATH=$path CSXCAD_INSTALL_PATH=$p OPENEMS_INSTALL_PATH=$p \
            "$e/bin/python" -m pip install --no-deps --no-build-isolation .) >> "$log" 2>&1 \
            || die "$m Python bindings failed (see $log)"
    done
    mkdir -p "$p/bin"
    cat > "$p/bin/openems-python" << 'EOF'
#!/usr/bin/env bash
# Python of the openEMS environment (CSXCAD, openEMS, gdspy, shapely, h5py, numpy, matplotlib).
# Written by ICDesigner/install_dependencies.sh; ICDesigner runs openEMS models through it.
P=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd -P)
export PATH="$P/bin:$P/env/bin:$PATH"
export LD_LIBRARY_PATH="$P/lib:$P/env/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export CSXCAD_INSTALL_PATH="$P" OPENEMS_INSTALL_PATH="$P"
exec "$P/env/bin/python" "$@"
EOF
    chmod 755 "$p/bin/openems-python"
    openems_ok || die "openEMS Python bindings do not import: $p/bin/openems-python -c 'import CSXCAD, openEMS'"
}

# ---------------------------------------------------------------- report

# required items that report() found missing or not running (what a --no-* option skips is not required)
MISSING_REQ=()
req() { [ "$1" = 1 ] && MISSING_REQ+=("$2"); return 0; }   # req <required: 1/0> <name>

report() {
    local v
    MISSING_REQ=()
    echo
    say "ICDesigner dependencies"
    v=$("$TOOLS/ngspice/bin/ngspice" --version 2> /dev/null | grep -o 'ngspice-[0-9.]*' | head -1) || true
    printf '  %-12s %s\n' ngspice "${v:-MISSING ($TOOLS/ngspice)}"
    [ -n "$v" ] || req $do_tools ngspice
    v=$("$TOOLS/magic/bin/magic" --version 2> /dev/null | tail -1) || true
    printf '  %-12s %s\n' magic "${v:-MISSING ($TOOLS/magic)}"
    [ -n "$v" ] || req $do_tools magic
    v=$(cat "$TOOLS/netgen/.ref" 2> /dev/null) || true
    [ -x "$TOOLS/netgen/bin/netgen" ] || v=""
    printf '  %-12s %s\n' netgen "${v:-MISSING ($TOOLS/netgen)}"
    [ -n "$v" ] || req $do_tools netgen
    v=$(klayout -v 2> /dev/null) || true
    printf '  %-12s %s\n' klayout "${v:-MISSING (apt install klayout)}"
    [ -n "$v" ] || req 1 klayout
    v=""; [ -x "$TOOLS/openvaf/bin/openvaf-r" ] && v="$OPENVAF_VERSION ($TOOLS/openvaf/bin/openvaf-r)"
    [ -n "$v" ] && ! openvaf_ok && v="$v, DOES NOT RUN (libLLVM.so.18.1 missing: run the installer)"
    printf '  %-12s %s\n' openvaf "${v:-MISSING (Verilog-A views need it)}"
    openvaf_ok || req $do_tools openvaf
    v=""; [ -f "$TOOLS/iverilog/lib/libvvp.so" ] && v="$("$TOOLS/iverilog/bin/iverilog" -V 2> /dev/null | head -1 | grep -o 'version [0-9.]*') with libvvp"
    [ -n "$v" ] && ! iverilog_ok && v="$v; its vvp DOES NOT START (run the installer: it rebuilds Icarus Verilog)"
    printf '  %-12s %s\n' iverilog "${v:-MISSING (Verilog blocks need it)}"
    [ -n "$v" ] || req $do_tools iverilog
    v=""; [ -x "$TOOLS/xyce/bin/Xyce" ] && v="$("$TOOLS/xyce/bin/Xyce" -v 2> /dev/null | head -1)"
    xyce_plugins_ok && v="$v, IHP plugins"
    printf '  %-12s %s\n' xyce "${v:-not installed (optional; ./install_dependencies.sh builds it)}"
    v=""; vacask_ok && v="$(env "$(vacask_env)" "$TOOLS/vacask/bin/vacask" --help 2> /dev/null | head -1) ($TOOLS/vacask)"
    [ -z "$v" ] && [ -x "$TOOLS/vacask/bin/vacask" ] && v="installed, DOES NOT RUN (libraries missing: run the installer)"
    printf '  %-12s %s\n' vacask "${v:-not installed (vaLib simulations need it; ./install_dependencies.sh installs it)}"
    v=""; openems_ok && v="$("$OPENEMS/bin/openems-python" -c "import CSXCAD, openEMS; print('openEMS', openEMS.__version__, '+ CSXCAD', CSXCAD.__version__)" 2> /dev/null) ($OPENEMS/bin/openems-python)"
    [ -z "$v" ] && [ -e "$OPENEMS" ] && v="incomplete, DOES NOT IMPORT (run the installer)"
    printf '  %-12s %s\n' openems "${v:-not installed (optional, EM simulation; ./install_dependencies.sh builds it)}"
    v=$(python3 --version 2> /dev/null) || true
    printf '  %-12s %s\n' python3 "${v:-MISSING}"
    [ -n "$v" ] || req 1 python3
    v=$("$TOOLS/node/bin/node" --version 2> /dev/null || node --version 2> /dev/null) || true
    printf '  %-12s %s\n' node "${v:-MISSING (only needed to build)}"
    if sky130_ok; then v="$(readlink -f "$PDK_ROOT/sky130A")"; else v="MISSING"; req $do_sky sky130A; fi
    printf '  %-12s %s\n' sky130A "$v"
    if ihp_ok; then v="$(readlink -f "$PDK_ROOT/ihp-sg13g2") ($(cat "$PDK_ROOT/ihp-sg13g2/COMMIT" 2> /dev/null | cut -c1-9))"; else v="MISSING"; req $do_ihp ihp-sg13g2; fi
    printf '  %-12s %s\n' ihp-sg13g2 "$v"
    if osdi_ok; then v="compiled"; else v="MISSING (IHP simulations need them)"; req $do_ihp "IHP OSDI"; fi
    printf '  %-12s %s\n' "IHP OSDI" "$v"
    if [ -x "$HOME/.local/bin/ic-designer" ]; then v="$HOME/.local/bin/ic-designer"; else v="not installed (./build_app.sh --install, or run from source: ./run.sh)"; req $do_app ICDesigner; fi
    printf '  %-12s %s\n' ICDesigner "$v"
    case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) warn "~/.local/bin is not on PATH: add  export PATH=\"\$HOME/.local/bin:\$PATH\"  to ~/.bashrc" ;; esac
    [ ${#MISSING_REQ[@]} = 0 ] || warn "required items missing: ${MISSING_REQ[*]} (run ./install_dependencies.sh)"
}

case $mode in
    print-apt) echo "sudo apt-get install -y $(apt_list | tr '\n' ' ')"; exit 0 ;;
    check) report; check_klayout; [ ${#MISSING_REQ[@]} = 0 ] || exit 1; exit 0 ;;
esac

[ $do_apt = 1 ] && step_apt
check_klayout
[ $do_tools = 1 ] && step_tools
[ $do_tools = 1 ] && step_iverilog
[ $do_xyce = 1 ] && step_xyce
[ $do_vacask = 1 ] && step_vacask
[ $do_openems = 1 ] && step_openems
[ $do_app = 1 ] && step_node
[ $do_sky = 1 ] && step_sky130
[ $do_ihp = 1 ] && step_ihp
[ $do_ihp = 1 ] && [ $do_xyce = 1 ] && step_xyce_ihp
[ $do_app = 1 ] && step_app
report
echo
if [ $do_app = 1 ]; then say "done. Start it with:  ic-designer in a project folder below a PDK folder ($REPO/Design/SKY130/<Project>,
    $REPO/Design/IHP130/<Project>), or ic-designer <workspace folder>; the example: ic-designer $REPO/Design/IHP130/LCDCO/icdesigner/ws"
else say "done (the app was not built: --no-app). Run it from source with:  $HERE/run.sh <workspace folder>"; fi
