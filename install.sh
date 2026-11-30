#!/usr/bin/env bash
# ------------------------------------------------------------------
# install.sh — install everything the two flows of the design tools need, on Ubuntu/Debian x86_64. See INSTALL.md.
#
#   ./install.sh                 # both flows
#   ./install.sh --analog        # analog/RF flow only: ICDesigner
#   ./install.sh --digital       # digital flow only: HDLTool (HDL Simulator, HDL Viewer, HDLPhy)
#   ./install.sh --check         # report what is installed, change nothing; exit 1 if a required part is missing
#   ./install.sh --print-apt     # print the one apt command for the selected flow(s), change nothing
#   ./install.sh --dry-run       # print the ordered steps with the exact commands, change nothing
#
# Options:  --no-apt  --no-xyce  --no-vacask  --no-openems  --no-ihp  --no-apps
#           --jobs N     parallel compile jobs (default: min(cores, RAM in GB / 2))
#           --launchers  also link the osic launchers into ~/.local/bin (setup/install-eda-tools.sh links); this
#                        replaces ~/.local/bin/{osic,ngspice,xschem,magic,netgen,klayout}; not from a worktree
#
# Steps (each one is an existing installer, which holds the package lists and the pinned versions):
#   1. apt, once, for the selected flows: sudo is asked here, at the start; the builds after it need no root
#   2. ICDesigner/install_dependencies.sh --no-apt: ngspice, xschem, Magic, netgen, OpenVAF, Icarus Verilog,
#      Xyce, VACASK, openEMS, Node.js, sky130A, ihp-sg13g2 and the ICDesigner app
#      (digital only: ngspice, xschem, Magic, netgen, OpenVAF, Icarus Verilog, sky130A and ihp-sg13g2:
#      HDLPhy places and routes on both PDKs; --no-ihp leaves the IHP PDK out of either flow)
#   3. digital: setup/install-eda-tools.sh digital: Node.js, CMake, yosys, OpenROAD
#   4. digital: HDLTool/linux/build_apps.sh --install: hdl-simulator, hdl-viewer, hdl-phy
#   5. --launchers: setup/install-eda-tools.sh links
#   6. the --check report and the commands to start the tools
# ICDesigner/ and HDLTool/ are folders of this repository: the installer builds them as they are checked out.
#
# Environment: EDA_HOME (default ~/eda), PDK_ROOT (default $EDA_HOME/pdks), JOBS, OPENROAD_JOBS, OPENEMS_JOBS.
# Logs: $EDA_HOME/logs/install-<date>-<time>/. Re-running is safe: every step skips the work that is already done.
# ------------------------------------------------------------------
set -euo pipefail

REPO=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)
SETUP=$REPO/setup/install-eda-tools.sh
ICD=$REPO/ICDesigner/install_dependencies.sh
HDL=$REPO/HDLTool
EDA=${EDA_HOME:-$HOME/eda}
TOOLS=$EDA/tools
PDK_ROOT=${PDK_ROOT:-$EDA/pdks}
export EDA_HOME=$EDA PDK_ROOT
HDL_APPS="hdl-simulator hdl-viewer hdl-phy"
EXAMPLE_WS=Design/IHP130/LCDCO/icdesigner/ws   # the example project's ICDesigner workspace (relative to $REPO)

# Disk space in GB, from the reference install (Ubuntu 26.04, 2026-11; du -sh of ~/eda/src, ~/eda/tools, ~/eda/pdks,
# the Bazel caches and the app builds), rounded up with some margin:
#   shared   ngspice, xschem, Magic, netgen, osic-multitool, OpenVAF, Icarus Verilog, Node.js, sky130A   ~3.5 -> 4
#            (a clean container install: sources 1.2, tools 0.8, PDKs 2.2: ciel enables sky130A and sky130B)
#   xyce     ADMS, Trilinos 14.4 (sources 1.2 + build 0.7), Xyce (0.4), CMake, installs 0.5        ~3.0 -> 4
#   vacask   release and its libraries                                                             ~0.3 -> 1
#   openems  micromamba environment and package cache (6.2), VTK sources and build (1.3), openEMS  ~8.0 -> 9
#   ihp      IHP-Open-PDK shallow checkout and the OSDI models                                     ~1.3 -> 2
#   digital  OpenROAD sources (2.2) and Bazel output tree (2.5), yosys (1.0), CMake (0.3)          ~6.0 -> 7
# outside EDA_HOME, in $HOME:
#   bazel    ~/.cache/bazel-repository-cache (4.8), bazel-disk-cache (1.5), bazel, bazelisk        ~6.6 -> 7
#   ICDesigner  node_modules 0.4, dist 0.3, ~/.local/opt 0.3, npm/Electron caches 0.2               ~1.2 -> 2
#   HDLTool     three apps: node_modules 1.3, dist 1.0, ~/.local/opt 1.0, the checkout              ~3.3 -> 4
GB_SHARED=4 GB_XYCE=4 GB_VACASK=1 GB_OPENEMS=9 GB_IHP=2 GB_DIGITAL=7 GB_BAZEL=7 GB_ICD_APP=2 GB_HDL_APPS=4

usage() { sed -n '3,/^# ------/p' "$0" | sed '$d; s/^# \{0,1\}//'; }   # the header, up to its closing rule

want_analog=0 want_digital=0 mode=install
do_apt=1 do_xyce=1 do_vacask=1 do_openems=1 do_ihp=1 do_apps=1 launchers=0 opt_jobs=""
while [ $# -gt 0 ]; do
    case "$1" in
        --analog) want_analog=1 ;;
        --digital) want_digital=1 ;;
        --check) mode=check ;;
        --print-apt) mode=print-apt ;;
        --dry-run) mode=dry-run ;;
        --no-apt) do_apt=0 ;;
        --no-xyce) do_xyce=0 ;;
        --no-vacask) do_vacask=0 ;;
        --no-openems) do_openems=0 ;;
        --no-ihp) do_ihp=0 ;;
        --no-apps) do_apps=0 ;;
        --launchers) launchers=1 ;;
        --jobs) [ $# -ge 2 ] || { echo "install.sh: --jobs needs a number (see --help)" >&2; exit 2; }
                opt_jobs=$2; shift ;;
        --jobs=*) opt_jobs=${1#--jobs=} ;;
        -h|--help) usage; exit 0 ;;
        *) echo "install.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
    esac
    shift
done
if [ -n "$opt_jobs" ]; then
    case "$opt_jobs" in ''|*[!0-9]*|0) echo "install.sh: --jobs needs a positive whole number, not '$opt_jobs'" >&2; exit 2 ;; esac
fi
[ $want_analog = 0 ] && [ $want_digital = 0 ] && want_analog=1 want_digital=1

if [ -t 1 ]; then C_B=$'\033[1;34m' C_Y=$'\033[1;33m' C_R=$'\033[1;31m' C_G=$'\033[1;32m' C_0=$'\033[0m'
else C_B="" C_Y="" C_R="" C_G="" C_0=""; fi
say() { printf '%s==>%s %s\n' "$C_B" "$C_0" "$*"; }
warn() { printf '%swarning:%s %s\n' "$C_Y" "$C_0" "$*" >&2; }
die() { printf '%serror:%s %s\n' "$C_R" "$C_0" "$*" >&2; exit 1; }
min() { if [ "$1" -le "$2" ]; then echo "$1"; else echo "$2"; fi; }
quote() { local a out=""; for a in "$@"; do out+="$(printf '%q' "$a") "; done; echo "${out% }"; }

incomplete() { echo "$1 not found: this checkout of the design tools is incomplete; restore it with  git -C $(quote "$REPO") checkout -- .  or clone the repository again"; }
[ -x "$SETUP" ] || die "$(incomplete "$SETUP")"
[ -x "$ICD" ] || die "$(incomplete "$ICD")"
# the digital flow builds the HDLTool apps from $HDL; --check reports a missing folder in its HDLTool row instead
if [ $want_digital = 1 ] && [ ! -f "$HDL/linux/build_apps.sh" ] && { [ $mode = install ] || [ $mode = dry-run ]; }; then
    die "$(incomplete "$HDL/linux/build_apps.sh")"
fi

flows() {
    if [ $want_analog = 1 ] && [ $want_digital = 1 ]; then echo "analog/RF and digital flows"
    elif [ $want_analog = 1 ]; then echo "analog/RF flow"; else echo "digital flow"; fi
}
same_flags() {   # the options of this run, for the commands this script suggests
    local a=()
    [ $want_analog = 1 ] && [ $want_digital = 0 ] && a+=(--analog)
    [ $want_digital = 1 ] && [ $want_analog = 0 ] && a+=(--digital)
    [ $do_xyce = 0 ] && a+=(--no-xyce)
    [ $do_vacask = 0 ] && a+=(--no-vacask)
    [ $do_openems = 0 ] && a+=(--no-openems)
    [ $do_ihp = 0 ] && a+=(--no-ihp)
    [ $do_apps = 0 ] && a+=(--no-apps)
    echo "${a[*]:-}"
}
rerun_cmd() { local f; f=$(same_flags); echo "./install.sh${f:+ $f}"; }

# ---------------------------------------------------------------- apt (the lists come from the two installers)

apt_installed() { dpkg-query -W -f='${Status}' "$1" 2> /dev/null | grep -q 'install ok installed'; }
apt_lists_empty() { ! compgen -G '/var/lib/apt/lists/*_Packages*' > /dev/null; }
strip_apt() { sed -E 's/^sudo apt(-get)? install -y //'; }
apt_union() {   # every package the selected flows need, in order, each once
    {
        # ICDesigner's list (with the setup script's `build` list): also needed by the digital flow, for Magic,
        # netgen, Icarus Verilog, sky130A and the Electron runtime libraries of the HDLTool apps
        "$ICD" --print-apt | strip_apt | tr ' ' '\n'
        if [ $want_digital = 1 ]; then "$SETUP" deps digital | strip_apt | tr ' ' '\n'; fi
    } | awk 'NF && !seen[$0]++' | tr '\n' ' ' | sed 's/ $//'
}
apt_missing() { local p; for p in $(apt_union); do apt_installed "$p" || echo "$p"; done | tr '\n' ' ' | sed 's/ $//'; }

step_apt() {
    local sudo="" missing
    [ "$(id -u)" = 0 ] || sudo=sudo
    if [ "$DRY" = 1 ]; then
        apt_lists_empty && echo "    $sudo apt-get update   (the package lists are empty)"
        missing=$(apt_missing)
        if [ -z "$missing" ]; then echo "    (all apt packages are installed: nothing to do)"
        else echo "    $sudo apt-get update && $sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y $missing"; fi
        return
    fi
    command -v apt-get > /dev/null || die "apt-get not found: install the equivalents of the packages that  ./install.sh --print-apt  lists, then run again with --no-apt"
    [ -z "$sudo" ] || command -v sudo > /dev/null || die "sudo not found: as root run  apt-get update && apt-get install -y $(apt_missing)  and then ./install.sh --no-apt"
    # without package lists apt cannot tell which of two alternative names (t64 renames) exists
    local updated=0
    if apt_lists_empty; then $sudo apt-get update; updated=1; fi
    missing=$(apt_missing)
    if [ -z "$missing" ]; then say "apt packages: all installed"; return; fi
    say "installing apt packages: $missing"
    [ $updated = 1 ] || $sudo apt-get update
    # shellcheck disable=SC2086
    $sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y $missing
}

# ---------------------------------------------------------------- HDLTool apps

# build_apps.sh takes Node.js from ~/eda/tools/node or PATH: the one in $TOOLS first (EDA_HOME may differ)
step_hdl_apps() {
    if [ "$DRY" = 1 ]; then
        echo "    PATH=$(quote "$TOOLS/node/bin"):\$PATH $(quote "$HDL/linux/build_apps.sh") --install"; return
    fi
    PATH="$TOOLS/node/bin:$PATH" "$HDL/linux/build_apps.sh" --install
}

# the version of the HDLTool sources: the apps' package version and, in a Git checkout of this repository, the last
# commit that changed HDLTool/ (HDLTool is a folder of the repository, not a repository of its own)
hdltool_version() {
    local v c=""
    v=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$HDL/linux/HDLPhy/package.json" 2> /dev/null | head -1)
    if [ "$(git -C "$REPO" rev-parse --show-toplevel 2> /dev/null)" = "$REPO" ]; then
        c=$(git -C "$REPO" log -1 --format='%h %cs' -- HDLTool 2> /dev/null || true)
    fi
    echo "version ${v:-?}${c:+, last changed in $c}"
}

# ---------------------------------------------------------------- report (--check, and the end of an install)

MISSING=()
row() { printf '  %-14s %s\n' "$1" "$2"; }

# the Icarus Verilog HDL Simulator finds: its folders (HDLSimulator/src/coder/toolchain.js), then PATH
hdlsim_iverilog() {
    local d
    local IFS=:
    for d in /usr/bin /usr/local/bin "$HOME/.local/bin" "$HOME/oss-cad-suite/bin" /opt/oss-cad-suite/bin \
             "$HOME/eda/tools/iverilog/bin" /snap/bin $PATH; do
        [ -n "$d" ] && [ -f "$d/iverilog" ] && [ -x "$d/iverilog" ] && { echo "$d/iverilog"; return 0; }
    done
    return 1
}

# HDLPhy's own check (hdlphy_flow.py check, JSON; it always exits 0): the tools and the PDK files it would use.
# hdlphy_check <pdk> <row label> <1: list the tools>
hdlphy_check() {
    local pdk=$1 label=$2 list=$3 flow=$HDL/linux/HDLPhy/flow/hdlphy_flow.py args=(check)
    if [ ! -f "$flow" ]; then row "$label" "not run (no $flow)"; return 1; fi
    command -v python3 > /dev/null || { row "$label" "not run (python3 missing)"; return 1; }
    # a flow from before the IHP support knows neither the PDK nor the --pdk option
    if [ "$pdk" != sky130A ]; then
        if ! grep -q "'$pdk'" "$flow"; then
            row "$label" "MISSING ($flow has no $pdk flow: this checkout is incomplete or out of date)"
            return 1
        fi
        args+=(--pdk "$pdk")
    fi
    python3 "$flow" "${args[@]}" 2> /dev/null | python3 -c '
import json, sys
label, pdk, show = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
try:
    c = json.load(sys.stdin)
except ValueError:
    print("  %-14s %s" % (label, "FAILED (no JSON from hdlphy_flow.py check)")); sys.exit(1)
tools = c.get("tools", {})
gone = [t for t in ("yosys", "openroad", "klayout", "magic", "netgen") if not tools.get(t)]
files = c.get("missing_pdk_files", [])
if gone or files:
    what = (["tools: " + ", ".join(gone)] if gone else []) + ([pdk + " files: " + ", ".join(files)] if files else [])
    print("  %-14s %s" % (label, "MISSING " + "; ".join(what)))
    sys.exit(1)
print("  %-14s %s" % (label, "all 5 tools and the %s files found (%s)" % (pdk, c["pdk"]["pdk_dir"])))
if show:
    for t in ("yosys", "openroad", "klayout", "magic", "netgen"):
        print("  %-14s   %-9s %s" % ("", t, tools[t]))
' "$label" "$pdk" "$list"
}

report_analog() {
    local out rc=0 args=() m
    [ $do_ihp = 0 ] && args+=(--no-ihp)
    [ $do_apps = 0 ] && args+=(--no-app)
    out=$("$ICD" --check "${args[@]}" 2>&1) || rc=$?
    printf '%s\n' "$out" | sed "s/ICDesigner dependencies/Analog\/RF flow (ICDesigner): ICDesigner\/install_dependencies.sh --check/"
    if [ $rc = 1 ]; then
        m=$(printf '%s\n' "$out" | sed -n 's/.*required items missing: \(.*\) (run .*/\1/p')
        MISSING+=("analog: ${m:-see above}")
    elif [ $rc != 0 ]; then
        MISSING+=("analog: install_dependencies.sh --check failed (exit $rc)")
    fi
}

report_digital() {
    local v exe a
    echo
    say "Digital flow (HDLTool: HDL Simulator, HDL Viewer, HDLPhy)"
    v=$("$TOOLS/yosys/bin/yosys" -V 2> /dev/null | head -1) || true
    row yosys "${v:-MISSING ($TOOLS/yosys; setup/install-eda-tools.sh digital)}"
    [ -n "$v" ] || MISSING+=(yosys)
    v=""
    if [ -x "$TOOLS/openroad/bin/openroad" ]; then
        v="$("$TOOLS/openroad/bin/openroad" -version 2> /dev/null | head -1 || true)"
        v="${v:-?} (commit $(cut -c1-9 "$TOOLS/openroad/.ref" 2> /dev/null || echo '?'))"
    fi
    row openroad "${v:-MISSING ($TOOLS/openroad; setup/install-eda-tools.sh digital)}"
    [ -n "$v" ] || MISSING+=(openroad)
    exe=/usr/bin/klayout; [ -x "$exe" ] || exe=$(command -v klayout || true)
    v=""; [ -n "$exe" ] && v=$("$exe" -v 2> /dev/null | head -1) || true
    if [ -n "$v" ]; then row klayout "$v ($exe)"; else row klayout "MISSING (apt install klayout)"; fi
    [ -n "$v" ] || MISSING+=(klayout)
    v=$("$TOOLS/magic/bin/magic" --version 2> /dev/null | tail -1) || true
    row magic "${v:-MISSING ($TOOLS/magic; setup/install-eda-tools.sh build)}"
    [ -n "$v" ] || MISSING+=(magic)
    v=""; [ -x "$TOOLS/netgen/bin/netgen" ] && v=$(cat "$TOOLS/netgen/.ref" 2> /dev/null || echo installed)
    row netgen "${v:-MISSING ($TOOLS/netgen; setup/install-eda-tools.sh build)}"
    [ -n "$v" ] || MISSING+=(netgen)
    local scl=$PDK_ROOT/sky130A/libs.ref/sky130_fd_sc_hd
    if [ -f "$scl/lef/sky130_fd_sc_hd.lef" ] && [ -f "$PDK_ROOT/sky130A/libs.tech/magic/sky130A.magicrc" ]; then
        row sky130A "$(readlink -f "$PDK_ROOT/sky130A") (with sky130_fd_sc_hd)"
    else
        row sky130A "MISSING ($PDK_ROOT/sky130A with sky130_fd_sc_hd; ICDesigner/install_dependencies.sh installs it)"
        MISSING+=(sky130A)
    fi
    if [ $do_ihp = 1 ]; then
        local ihp=$PDK_ROOT/ihp-sg13g2
        if [ -f "$ihp/libs.ref/sg13g2_stdcell/lef/sg13g2_stdcell.lef" ] && [ -f "$ihp/libs.tech/klayout/tech/lvs/sg13g2.lvs" ]; then
            row ihp-sg13g2 "$(readlink -f "$ihp") (with sg13g2_stdcell)"
        else
            row ihp-sg13g2 "MISSING ($ihp with sg13g2_stdcell; ICDesigner/install_dependencies.sh installs it; --no-ihp: SKY130 only)"
            MISSING+=(ihp-sg13g2)
        fi
    fi
    v=""; exe=$(hdlsim_iverilog || true)
    if [ -n "$exe" ]; then
        v="$("$exe" -V 2> /dev/null | head -1 | grep -o 'version [0-9.]*' || true)"
        # vvp must start too (an Icarus built with --enable-libvvp needs its libvvp.so at run time)
        if "$(dirname "$exe")/vvp" -V > /dev/null 2>&1; then v="${v:-?} ($exe; HDL Simulator uses this one)"
        else row iverilog "$exe found, but $(dirname "$exe")/vvp does not start"; v=""; fi
    fi
    [ -n "$v" ] && row iverilog "$v"
    [ -n "$v" ] || row iverilog "MISSING (a working iverilog and vvp; ICDesigner/install_dependencies.sh builds them into $TOOLS/iverilog)"
    [ -n "$v" ] || MISSING+=(iverilog)
    v=$("$TOOLS/node/bin/node" --version 2> /dev/null || node --version 2> /dev/null) || true
    row node "${v:-MISSING (builds the apps; setup/install-eda-tools.sh node)}"
    [ -n "$v" ] || [ $do_apps = 0 ] || MISSING+=(node)
    if [ -f "$HDL/linux/build_apps.sh" ]; then
        row HDLTool "$HDL ($(hdltool_version))"
    else
        row HDLTool "MISSING ($HDL/linux/build_apps.sh not found: this checkout of the design tools is incomplete)"
        MISSING+=(HDLTool)
    fi
    for a in $HDL_APPS; do
        if [ -x "$HOME/.local/bin/$a" ] && [ -x "$HOME/.local/opt/$a/$a" ]; then row "$a" "$HOME/.local/bin/$a"
        else
            row "$a" "not installed (HDLTool/linux/build_apps.sh --install)"
            [ $do_apps = 0 ] || MISSING+=("$a")
        fi
    done
    hdlphy_check sky130A "HDLPhy SKY130" 1 || MISSING+=("HDLPhy check (sky130A)")
    if [ $do_ihp = 1 ]; then
        hdlphy_check ihp-sg13g2 "HDLPhy IHP" 0 || MISSING+=("HDLPhy check (ihp-sg13g2)")
    fi
    [ "$EDA" = "$HOME/eda" ] || warn "the HDLTool apps look for tools in ~/eda/tools, not in EDA_HOME=$EDA: put $TOOLS/<tool>/bin on PATH or set the tool paths in the apps"
}

report() {
    MISSING=()
    [ $want_analog = 1 ] && report_analog
    [ $want_digital = 1 ] && report_digital
    echo
    if [ ${#MISSING[@]} = 0 ]; then
        printf '%s==>%s %s\n' "$C_G" "$C_0" "every required part of the $(flows) is installed"
        return 0
    fi
    local list
    list=$(IFS=';'; echo "${MISSING[*]}")
    warn "required parts missing: ${list//;/; }"
    warn "install them with:  $(rerun_cmd)"
    return 1
}

# ---------------------------------------------------------------- the steps

icd_args() {   # ICDesigner/install_dependencies.sh options for this run
    local a=(--no-apt)
    if [ $want_analog = 1 ]; then
        [ $do_xyce = 0 ] && a+=(--no-xyce)
        [ $do_vacask = 0 ] && a+=(--no-vacask)
        [ $do_openems = 0 ] && a+=(--no-openems)
        [ $do_ihp = 0 ] && a+=(--no-ihp)
        [ $do_apps = 0 ] && a+=(--no-app)
    else
        # the digital flow needs Magic, netgen (the setup script's build), Icarus Verilog and the two PDKs
        # HDLPhy targets (sky130A, ihp-sg13g2) from it
        a+=(--no-xyce --no-vacask --no-openems --no-app)
        [ $do_ihp = 0 ] && a+=(--no-ihp)
    fi
    printf '%s\n' "${a[@]}"
}

icd_step_time() {   # the rough time of the ICDesigner installer step
    local t="~15 min (tools), ~10 min (sky130A download)"
    if [ $want_analog = 1 ]; then
        [ $do_xyce = 1 ] && t+=", ~1 h (Xyce)"
        [ $do_openems = 1 ] && t+=", ~30-45 min (openEMS)"
    fi
    [ $do_ihp = 1 ] && t+=", ~10 min (ihp-sg13g2)"
    [ $want_analog = 1 ] && [ $do_apps = 1 ] && t+=", ~5 min (app)"
    echo "$t"
}

STEP_N=0 STEP_TOTAL=0 PASS=plan DRY=0 LOG_DIR=""
step() {   # step <title> <rough time> <command or step_ function> [args...]
    local title=$1 time=$2 rc log
    shift 2
    STEP_N=$((STEP_N + 1))
    case $PASS in
        count) ;;
        plan) printf '  %d. %-52s %s\n' "$STEP_N" "$title" "$time" ;;
        dry)
            printf '%d. %s  (%s)\n' "$STEP_N" "$title" "$time"
            if declare -F "$1" > /dev/null; then "$@"; else echo "    $(quote "$@")"; fi ;;
        run)
            log="$LOG_DIR/$(printf '%02d' "$STEP_N")-$(echo "$title" | tr -cs 'A-Za-z0-9' '-' | sed 's/^-//; s/-$//').log"
            echo
            say "step $STEP_N/$STEP_TOTAL: $title  (log: $log)"
            set +e
            ( set -e; "$@" ) 2>&1 | tee "$log"
            rc=${PIPESTATUS[0]}
            set -e
            [ "$rc" = 0 ] || die "step $STEP_N/$STEP_TOTAL \"$title\" failed (exit $rc). Its output: $log (build logs it names are under $EDA/src). Fix the cause, then run  $(rerun_cmd)  again: finished steps are skipped."
            ;;
    esac
}

steps() {
    local a
    mapfile -t a < <(icd_args)
    [ $do_apt = 1 ] && step "apt packages (sudo)" "2-10 min" step_apt
    if [ $want_analog = 1 ]; then
        step "analog/RF flow and shared tools (ICDesigner installer)" "$(icd_step_time)" "$ICD" "${a[@]}"
    else
        step "shared tools and PDKs: Magic, netgen, Icarus (ICDesigner installer)" "$(icd_step_time)" "$ICD" "${a[@]}"
    fi
    [ $want_digital = 1 ] && step "digital tools: Node.js, CMake, yosys, OpenROAD" "~1-1.5 h (OpenROAD ~45 min at 6 jobs)" "$SETUP" digital
    [ $want_digital = 1 ] && [ $do_apps = 1 ] && step "HDLTool apps: hdl-simulator, hdl-viewer, hdl-phy" "~10 min" step_hdl_apps
    [ $launchers = 1 ] && step "osic launchers in ~/.local/bin" "seconds" "$SETUP" links
    return 0
}

# ---------------------------------------------------------------- preflight

avail_gb() {   # free GB on the file system that holds $1 (or its first existing parent)
    local d=$1
    while [ ! -e "$d" ]; do d=$(dirname "$d"); done
    df -Pk "$d" | awk 'NR == 2 { printf "%d", $4 / 1048576 }'
}
fs_id() { local d=$1; while [ ! -e "$d" ]; do d=$(dirname "$d"); done; stat -c %d "$d"; }

check_disk() {
    local eda=$GB_SHARED home=0 a_eda a_home
    if [ $want_analog = 1 ]; then
        [ $do_xyce = 1 ] && eda=$((eda + GB_XYCE))
        [ $do_vacask = 1 ] && eda=$((eda + GB_VACASK))
        [ $do_openems = 1 ] && eda=$((eda + GB_OPENEMS))
        [ $do_apps = 1 ] && home=$((home + GB_ICD_APP))
    fi
    [ $do_ihp = 1 ] && eda=$((eda + GB_IHP))
    if [ $want_digital = 1 ]; then
        eda=$((eda + GB_DIGITAL)) home=$((home + GB_BAZEL))
        [ $do_apps = 1 ] && home=$((home + GB_HDL_APPS))
    fi
    a_eda=$(avail_gb "$EDA") a_home=$(avail_gb "$HOME")
    if [ "$(fs_id "$EDA")" = "$(fs_id "$HOME")" ]; then
        say "disk: needs up to ~$((eda + home)) GB on a first install ($eda GB in $EDA, $home GB elsewhere in $HOME); $a_eda GB free"
        [ "$a_eda" -ge $((eda + home)) ] || warn "only $a_eda GB free for ~$((eda + home)) GB: the builds may run out of space (re-runs need less: finished parts are kept)"
    else
        say "disk: needs up to ~$eda GB in $EDA ($a_eda GB free) and ~$home GB in $HOME ($a_home GB free)"
        [ "$a_eda" -ge "$eda" ] || warn "only $a_eda GB free in $EDA for ~$eda GB"
        [ "$a_home" -ge "$home" ] || warn "only $a_home GB free in $HOME for ~$home GB"
    fi
}

pick_jobs() {
    local ncpu mem_gb
    ncpu=$(nproc)
    mem_gb=$(awk '/^MemTotal:/ { printf "%d", $2 / 1048576 }' /proc/meminfo)
    if [ -n "$opt_jobs" ]; then JOBS=$opt_jobs
    elif [ -n "${JOBS:-}" ]; then
        case "$JOBS" in *[!0-9]*|0) die "JOBS=$JOBS is not a positive whole number" ;; esac
    else
        # about 2 GB of RAM per compile job: Trilinos, VTK and OpenROAD use 1-2 GB per job
        JOBS=$(min "$ncpu" $((mem_gb / 2 > 1 ? mem_gb / 2 : 1)))
    fi
    OPENROAD_JOBS=${OPENROAD_JOBS:-$(min "$JOBS" 6)}
    OPENEMS_JOBS=${OPENEMS_JOBS:-$(min "$JOBS" 4)}
    if [ -n "$opt_jobs" ]; then
        OPENROAD_JOBS=$(min "$OPENROAD_JOBS" "$opt_jobs")
        OPENEMS_JOBS=$(min "$OPENEMS_JOBS" "$opt_jobs")
    fi
    export JOBS OPENROAD_JOBS OPENEMS_JOBS
    say "jobs: $JOBS compile jobs (OpenROAD $OPENROAD_JOBS, openEMS $OPENEMS_JOBS); $ncpu cores, $mem_gb GB RAM"
}

preflight() {
    local os="unknown system"
    # shellcheck source=/dev/null
    [ -r /etc/os-release ] && os=$(. /etc/os-release && echo "${PRETTY_NAME:-$ID}")
    say "design tools install: $(flows), on $os ($(uname -m))"
    say "checkout: $REPO; tools: $TOOLS; PDKs: $PDK_ROOT"
    [ "$(uname -m)" = x86_64 ] || warn "only x86_64 is tested (the OpenVAF, Node.js, CMake and bazelisk downloads are x86_64)"
    command -v apt-get > /dev/null || warn "not an apt-based system: install the equivalents of  ./install.sh --print-apt  by hand, then use --no-apt"
    if [ $launchers = 1 ]; then
        case "$REPO/" in */.claude/worktrees/*) warn "--launchers: setup/install-eda-tools.sh links refuses to run from a worktree ($REPO); that step will fail" ;; esac
    fi
    check_disk
    pick_jobs
}

# ---------------------------------------------------------------- main

case $mode in
    print-apt)
        echo "sudo apt-get install -y $(apt_union)"
        exit 0 ;;
    check)
        if report; then exit 0; else exit 1; fi ;;
esac

preflight
PASS=count; STEP_N=0; steps; STEP_TOTAL=$STEP_N
echo
say "plan (rough times for a first install on an 8-16 core machine; re-runs skip finished work):"
PASS=plan; STEP_N=0; steps
printf '  %d. %-52s %s\n' $((STEP_N + 1)) "report (as --check)" "seconds"

if [ $mode = dry-run ]; then
    echo
    say "dry run: the commands, in order (nothing is changed)"
    PASS=dry DRY=1 STEP_N=0
    steps
    # shellcheck disable=SC2046  # same_flags: plain options, split on purpose
    printf '%d. report  (seconds)\n    %s\n' $((STEP_N + 1)) "$(quote "$0" --check $(same_flags))"
    exit 0
fi

LOG_DIR=$EDA/logs/install-$(date +%Y%m%d-%H%M%S)
mkdir -p "$LOG_DIR"
PASS=run STEP_N=0
steps
echo
if ! report; then
    die "the install finished, but required parts are missing (listed above). Logs: $LOG_DIR"
fi
echo
say "logs: $LOG_DIR"
say "start the tools with:"
# each project is a folder below the folder of its PDK: Design/SKY130/<project> or Design/IHP130/<project> (README.md)
if [ $want_analog = 1 ]; then
    if [ $do_apps = 1 ]; then icd_cmd=ic-designer; else icd_cmd=$(quote "$REPO/ICDesigner/run.sh"); fi
    echo "    cd $(quote "$REPO/Design")/<SKY130|IHP130>/<project> && $icd_cmd      # ICDesigner: the project's workspace (offered there if it has none)"
    [ -f "$REPO/$EXAMPLE_WS/icd.json" ] && echo "    $icd_cmd $(quote "$REPO/$EXAMPLE_WS")      # the example project, LCDCO (IHP SG13G2)"
fi
if [ $want_digital = 1 ]; then
    if [ $do_apps = 1 ]; then
        echo "    hdl-simulator                     # HDL Simulator (Icarus Verilog)"
        echo "    hdl-viewer <file.vcd>             # HDL Viewer"
        echo "    hdl-phy <folder of Verilog files> # HDLPhy (synthesis to GDS, DRC, LVS on SKY130 or IHP SG13G2), e.g. Design/IHP130/LCDCO/digital"
    else
        echo "    $(quote "$HDL/linux/run.sh") hdl-phy <folder>      # the HDLTool apps from source"
    fi
fi
# shellcheck disable=SC2088  # a literal ~ in the message
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) warn "~/.local/bin is not on PATH: add  export PATH=\"\$HOME/.local/bin:\$PATH\"  to ~/.bashrc" ;; esac
