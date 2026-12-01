# Installing the Design Tools

The DesignTools repository holds two tool flows, in the folders `ICDesigner/` and `HDLTool/`. `install.sh` installs both, or one of them, on Ubuntu or Debian (x86_64; tested on Ubuntu 26.04). It runs the existing installers in order, so the package lists and pinned versions stay in `setup/install-eda-tools.sh` and `ICDesigner/install_dependencies.sh`.

- **Analog/RF flow:** ICDesigner (`ic-designer`), with ngspice, Xyce, VACASK, Magic, netgen, KLayout, openEMS and the SKY130 and IHP SG13G2 PDKs.
- **Digital flow:** HDLTool's three apps, HDL Simulator (`hdl-simulator`), HDL Viewer (`hdl-viewer`) and HDLPhy (`hdl-phy`), with Icarus Verilog, yosys, OpenROAD, KLayout, Magic, netgen and the SKY130 and IHP SG13G2 PDKs (HDLPhy places and routes on both).

## Quick Start

```bash
git clone https://github.com/emmanestallo/DesignTools.git
cd DesignTools
./install.sh                # both flows; or --analog, or --digital
```

The script asks for the sudo password once, at the start, for apt. Everything after that runs without root and needs no input. A first install of both flows takes about 2.5 to 4 hours (2 h 26 min measured on 6 cores with 4 compile jobs). Running the script again is safe: finished steps are skipped, so a failed run resumes where it stopped.

## Steps

| Step | Command | Flow |
|---|---|---|
| 1. System packages | one `apt-get install` for the selected flows | both |
| 2. Tools, PDKs, ICDesigner | `ICDesigner/install_dependencies.sh --no-apt` (digital only: ngspice, xschem, Magic, netgen, OpenVAF, Icarus Verilog, sky130A and ihp-sg13g2) | both |
| 3. Digital tools | `setup/install-eda-tools.sh digital` | digital |
| 4. HDLTool apps | `HDLTool/linux/build_apps.sh --install`, from the `HDLTool/` folder of this repository | digital |
| 5. Launchers (optional) | `setup/install-eda-tools.sh links`, with `--launchers` | both |
| 6. Report | the `--check` report and the commands that start the tools | both |

`./install.sh --dry-run` prints these steps with the exact commands for the chosen options. Each step's output is kept in `~/eda/logs/install-<date>-<time>/`. A failed step stops the run with its name and log file.

## Components

| Component | Version | Location | Flow | Required |
|---|---|---|---|---|
| KLayout, compilers, libraries, Xvfb | Ubuntu packages | system (apt) | both | yes |
| ngspice | 47 | `~/eda/tools/ngspice` | analog | yes |
| xschem | 3.4.8RC (`520d72b1`) | `~/eda/tools/xschem` | analog | yes |
| Magic | 8.3.707 | `~/eda/tools/magic` | both | yes |
| netgen | 1.5.334 | `~/eda/tools/netgen` | both | yes |
| OpenVAF-Reloaded | v24.0.2mob | `~/eda/tools/openvaf` | analog | yes |
| Icarus Verilog (with libvvp) | 13.0 | `~/eda/tools/iverilog` | both | yes |
| Xyce (Trilinos 14.4, ADMS 2.3.7) | 7.10.0 | `~/eda/tools/{xyce,trilinos,adms}` | analog | no (`--no-xyce`) |
| VACASK | 0.3.4 | `~/eda/tools/vacask` | analog | no (`--no-vacask`) |
| openEMS (CSXCAD 0.7.0, VTK 9.7.2) | 0.37.0 | `~/eda/tools/openems` | analog | no (`--no-openems`) |
| Node.js | v26.13.1 | `~/eda/tools/node` | both | to build the apps |
| CMake | 4.5.1 | `~/eda/tools/cmake` | both | to build Xyce and yosys |
| yosys | 0.71 | `~/eda/tools/yosys` | digital | yes |
| OpenROAD | master `9a6ae2e6` (2026-11-26) | `~/eda/tools/openroad` | digital | yes |
| sky130A (with `sky130_fd_sc_hd`) | open_pdks `1689ac3f` (ciel 3.3.0) | `~/eda/pdks/sky130A` | both | yes |
| ihp-sg13g2 (with `sg13g2_stdcell`) and OSDI models | IHP-Open-PDK `63b8b4c4` | `~/eda/pdks/ihp-sg13g2` | both | yes (`--no-ihp` skips it) |
| ICDesigner | this checkout | `~/.local/opt/ic-designer`, `~/.local/bin/ic-designer` | analog | yes (`--no-apps` skips it) |
| HDL Simulator, HDL Viewer, HDLPhy | this checkout | `~/.local/opt/<app>`, `~/.local/bin/<app>` | digital | yes (`--no-apps` skips them) |

`EDA_HOME` (default `~/eda`) moves the tools and sources; `PDK_ROOT` (default `$EDA_HOME/pdks`) moves the PDKs. The HDLTool apps and HDLPhy look for tools in `~/eda/tools` and on `PATH` only, so a different `EDA_HOME` also needs its tool folders on `PATH`.

## Options

```
./install.sh --analog | --digital   # one flow (both options, or neither: both flows)
./install.sh --check                # report what is installed, change nothing; exit 1 if a required part is missing
./install.sh --print-apt            # print the apt command for the selected flows, change nothing
./install.sh --dry-run              # print the steps and commands, change nothing
./install.sh --no-apt               # skip apt (have an administrator run the --print-apt command first)
./install.sh --no-xyce --no-vacask --no-openems --no-ihp --no-apps   # skip parts
./install.sh --jobs N               # parallel compile jobs
./install.sh --launchers            # also link osic, ngspice, xschem, magic, netgen, klayout into ~/.local/bin
```

- **`--launchers`:** replaces existing files of those names in `~/.local/bin`, so it is off by default. It refuses to run from a Git worktree.
- **Other variables:** `OPENROAD_JOBS` and `OPENEMS_JOBS` override the job counts below. `RETRIES` sets how often a failed VACASK download is tried again (default 10).

## Disk Space, Time and Memory

The figures come from the reference install (Ubuntu 26.04, 16 threads, 15 GB RAM, November 2026) and, for the shared part, from a clean container install with 4 jobs. The script checks the free space before it starts and warns if it is short.

| Part | Disk in `~/eda` | Disk elsewhere in `~` | First-install time |
|---|---|---|---|
| Shared: ngspice, xschem, Magic, netgen, OpenVAF, Icarus Verilog, Node.js, sky130A | 4 GB | – | 10–25 min |
| Xyce with Trilinos and ADMS | 4 GB | – | 1 h |
| VACASK | 1 GB | – | 1 min |
| openEMS: micromamba environment 6.2 GB, VTK 1.3 GB | 9 GB | – | 30–45 min |
| ihp-sg13g2 and its OSDI models | 2 GB | – | 10 min |
| yosys, CMake, OpenROAD (sources and Bazel output tree) | 7 GB | 7 GB (Bazel caches in `~/.cache`) | 1–1.5 h (OpenROAD: 44 min at 6 jobs) |
| ICDesigner app | – | 2 GB | 5 min |
| HDLTool apps | – | 4 GB | 10 min |
| **Total, both flows** | **27 GB** | **13 GB** | **3–4 h** |

- **Measured:** the figures above are upper estimates. One uninterrupted install of both flows in the clean-machine test (Ubuntu 26.04 container, 6 cores, 8 GB memory limit, `--jobs 4`, 29 November 2026) took 2 h 26 min and used 28 GB: 18 GB in `~/eda`, 6.5 GB in `~/.cache`, 1.3 GB in `~/.local` and 2.9 GB in the checkout (HDLTool and the app builds). The ICDesigner installer step took 63 min and the digital tools step took 81 min.

- **Compile jobs:** the default is the smaller of the core count and half the RAM in GB (7 on a 15 GB machine), because Trilinos, VTK and OpenROAD use 1–2 GB per job. OpenROAD uses at most 6 jobs and openEMS at most 4; `--jobs N` caps all three at N.
- **Memory:** with all cores, a 16 GB machine ran out of memory in the VTK and OpenROAD builds (16 jobs). The clean-machine test below runs with an 8 GB limit and `--jobs 4`.

## Verification

- **Report:** `./install.sh --check` lists every component of the selected flows and exits with 1 if a required one is missing. Xyce, VACASK and openEMS are optional.
- **In the apps:** in ICDesigner, **Tools > Check Tools and PDKs**; `python3 HDLTool/linux/HDLPhy/flow/hdlphy_flow.py check` lists the tools and PDK files HDLPhy uses.
- **Clean-machine test:** the installer was run in a Docker container on a fresh Ubuntu image, followed by the smoke tests of both flows: the HDLPhy counter example from synthesis to LVS on SKY130 and on IHP SG13G2, an Icarus Verilog simulation, and ICDesigner's simulation, DRC and LVS tests on both PDKs. On 29 November 2026 all seven checks passed on `ubuntu:26.04` in one uninterrupted run (8 GB memory limit, 6 CPUs); on `ubuntu:24.04` only the package stage (the `--print-apt` list installed with apt, then `--check`) was run.
- **KLayout:** the IHP device generators and LVS need KLayout 0.29 or newer. Ubuntu 24.04's package is older; the installer warns and the SKY130 flows still work. Install the `.deb` from <https://www.klayout.de/build.html> for IHP.

## Further Reading

- **`README.md`:** the repository, its layout and the Design folder convention for projects.
- **`ICDesigner/INSTALL.md`:** the analog installer in detail, manual installation and troubleshooting.
- **`HDLTool/linux/README.md`:** the HDLTool apps and the HDLPhy flow.
