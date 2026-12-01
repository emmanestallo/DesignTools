# Installing ICDesigner

ICDesigner is an Electron app that drives open-source EDA tools: ngspice, Magic, netgen and KLayout. It needs those tools, the two PDKs and Node.js, which is used to build the app. One script installs all of them.

To install both flows of the repository, this one and the digital flow (HDLTool), run [`../install.sh`](../install.sh) instead; see [`../INSTALL.md`](../INSTALL.md).

## Quick install

On Ubuntu or Debian (x86_64; tested on Ubuntu 26.04):

```bash
git clone https://github.com/emmanestallo/DesignTools.git      # or use an existing checkout
cd DesignTools/ICDesigner
./install_dependencies.sh
```

The script asks for your sudo password once, for apt. Everything else goes into your home folder.

The first run takes about 15–30 minutes. Most of that is compiling ngspice, Magic and netgen, plus about 2 GB of PDK downloads. Running it again is safe: steps that are already done are skipped. That makes it the way to repair or update an install, too.

When it finishes:

```bash
ic-designer ../Design/IHP130/LCDCO/icdesigner/ws    # the example workspace (IHP SG13G2 libraries only)
cd ../Design/SKY130/<Project> && ic-designer        # in a project folder: its workspace, or the offer to create one
```

A PDK folder (`Design/SKY130`, `Design/IHP130`) holds only the PDK setup files and the projects. Each project is a folder below it, `Design/<PDK>/<Project>`, with its own workspace (a folder with `icd.json`); the PDK of the folder's `.pdk` file applies to it. Started in a project folder without a workspace, ICDesigner offers to create one there; started in a PDK folder itself, it offers to create a new project folder below it. The welcome page lists the workspaces found below each PDK folder, among them the example `Design/IHP130/LCDCO/icdesigner/ws`, and has a **New Project** button for each PDK folder.

ICDesigner also appears in the application menu. In the app, **Tools > Check Tools and PDKs** shows what it found.

## What the script does

| Step | What | Where |
|---|---|---|
| 1. apt | KLayout, Python 3 and venv, git, curl, compilers, the X11/Tcl/Tk/readline/FFTW libraries the tools are built with, the libraries Electron needs, Xvfb | system |
| 2. tools | ngspice 47, Magic 8.3.707, netgen 1.5.334 (and xschem), built from source by `setup/install-eda-tools.sh build` | `~/eda/tools/<tool>` |
| 2c. Icarus Verilog | 13.0 from source with `--enable-libvvp` (its simulator as a library, which ngspice's `d_cosim` loads to run the Verilog blocks) | `~/eda/tools/iverilog` |
| 2d. Xyce (optional, `--no-xyce` skips it) | CMake 4.5.1 (`setup/install-eda-tools.sh cmake`, when no CMake 3.23 or newer is installed), ADMS 2.3.7 (release tarball), Trilinos 14.4 (serial, the packages Xyce uses, no Fortran) and Xyce 7.10 with plugin support, from source (about an hour), then the IHP Verilog-A models (PSP 103, R3, MOSVAR) as plugins for this Xyce | `~/eda/tools/{adms,trilinos,xyce}`, plugins in `~/eda/tools/xyce/plugins/ihp-sg13g2` |
| 2e. openEMS (optional, `--no-openems` skips it) | [openEMS](https://www.openems.de) FDTD EM solver, `openEMS-Project` release v0.37.0 (openEMS 0.37.0, CSXCAD 0.7.0, fparser), with the CSXCAD and openEMS Python bindings, built from source without root (about 30 minutes, 4 parallel jobs; `OPENEMS_JOBS` changes that). A conda-forge environment, created with micromamba, holds Python 3.12, GCC 15, HDF5, CGAL, Boost and TinyXML, and the Python packages the IHP gds2openEMS flow needs (gdspy, shapely, numpy, h5py, matplotlib). VTK 9.7.2 is built from source with only its I/O modules, because conda-forge's VTK depends on Qt and its CMake files need the FFmpeg plugin package. No GUI (AppCSXCAD) is built. ICDesigner runs the solver through the wrapper `openems-python` | `~/eda/tools/openems` (environment in `env/`, wrapper `bin/openems-python`), sources in `~/eda/src/openEMS-Project`, `~/eda/src/VTK-9.7.2`; micromamba in `~/eda/tools/micromamba` |
| 2b. OpenVAF | [OpenVAF-Reloaded](https://github.com/OpenVAF/OpenVAF-Reloaded) v24.0.2mob, the Verilog-A compiler for veriloga views and the IHP models; a binary release, its checksum checked. It is linked against LLVM 18 (`libLLVM.so.18.1`), which newer Ubuntu releases do not have (26.04 ships LLVM 21). So the script unpacks the library from the `libllvm18` package (`apt-get download`, no root) next to the binary, and ICDesigner sets `LD_LIBRARY_PATH` for it | `~/eda/tools/openvaf/bin/openvaf-r`, `~/eda/tools/openvaf/lib/libLLVM.so.18.1` |
| 3. Node.js | Node.js 26 LTS, from nodejs.org with its checksum checked (`setup/install-eda-tools.sh node`) | `~/eda/tools/node` |
| 4a. sky130A | open_pdks build `1689ac3f…`, installed by [ciel](https://github.com/fossi-foundation/ciel), which runs from a Python venv | `~/eda/pdks/sky130A` → `~/eda/pdks/ciel/…` |
| 4b. ihp-sg13g2 | [IHP-Open-PDK](https://github.com/IHP-GmbH/IHP-Open-PDK) at commit `63b8b4c…` (shallow checkout, with the two KLayout Python submodules that the device PCells import). Its Verilog-A models (PSP 103, R3, MOSVAR, MOM caps) are compiled to OSDI by [OpenVAF-Reloaded](https://github.com/OpenVAF/OpenVAF-Reloaded), whose download is checksum-checked | `~/eda/pdks/ihp-sg13g2` → `~/eda/src/IHP-Open-PDK/ihp-sg13g2` |
| 5. app | `npm install`, then an electron-builder build and a per-user install (`build_app.sh --install`) | `~/.local/opt/ic-designer`, `~/.local/bin/ic-designer`, menu entry |

The pinned versions, set at the top of the script and of `setup/install-eda-tools.sh`, are the ones ICDesigner was tested with.

### Options

```
./install_dependencies.sh --check       # report what is installed, change nothing; exit 1 if a required item is missing
./install_dependencies.sh --print-apt   # print the apt command (to run it yourself)
./install_dependencies.sh --no-apt      # skip apt (e.g. no sudo: have an admin run the --print-apt command)
./install_dependencies.sh --no-tools    # skip building ngspice/Magic/netgen (use your own, see below)
./install_dependencies.sh --no-openems  # skip the openEMS EM solver (the longest build after Xyce)
./install_dependencies.sh --no-pdks     # skip both PDKs (or --no-sky130 / --no-ihp for one)
./install_dependencies.sh --no-app      # dependencies only; run the app from source with ./run.sh
```

Environment variables: `EDA_HOME` (default `~/eda`) moves the tools and sources. `PDK_ROOT` (default `$EDA_HOME/pdks`) moves the PDKs. `JOBS` sets the number of parallel compile jobs (default: all cores; use about one job per 2 GB of RAM, because Trilinos needs 1–2 GB per job). openEMS uses `OPENEMS_JOBS` (default 4).

## Doing it by hand

These are the same steps the script runs, for other distributions or for when you already have some of the tools.

1. **System packages.** Run `./install_dependencies.sh --print-apt` to print the apt command. On other distributions, install the equivalents: KLayout ≥ 0.29, Python 3 with venv, a C/C++ toolchain, bison, flex, Tcl/Tk 8.6 development files, X11, Cairo, readline, FFTW and ncurses development files, and the usual GTK/NSS/ALSA libraries for Electron.
2. **ngspice, Magic and netgen.** Run `../setup/install-eda-tools.sh build`. Or use your own builds: ngspice needs OSDI support (`--enable-osdi`), and Magic and netgen need Tcl/Tk. ICDesigner looks in `~/eda/tools/<tool>/bin`, then on `PATH`. Other locations go in **Tools > Settings**.
   **Icarus Verilog** (for verilog views):
   ```bash
   git clone --depth 1 --branch v13_0 https://github.com/steveicarus/iverilog.git && cd iverilog
   sh autoconf.sh && ./configure --prefix=$HOME/eda/tools/iverilog --enable-libvvp && make -j && make install
   ```
   The distribution packages (Icarus 12) have no libvvp.

   **Xyce** (optional): see `step_xyce` in the script. In short:
   - Build ADMS 2.3.7 from its release tarball. Its configure checks for Perl's XML::LibXML even though the tarball already has the generated sources, so a stub module on `PERL5LIB` is enough. Build with `CFLAGS=-std=gnu17` (GCC 15's C23 default rejects the generated parser).
   - Build Trilinos 14.4 with `-C Xyce/cmake/trilinos/trilinos-base.cmake -DTrilinos_ENABLE_Fortran=OFF`.
   - Build Xyce with `-DXyce_PLUGIN_SUPPORT=ON -DBUILD_SHARED_LIBS=ON`, with `admsXml` on `PATH`.
   - Run `buildxyceplugin.sh` on `psp103.va`, `r3_cmc.va` and `mosvar.va` into `~/eda/tools/xyce/plugins/ihp-sg13g2`.

   It needs BLAS, LAPACK and SuiteSparse (AMD): the apt packages `libblas-dev liblapack-dev libsuitesparse-dev`. Without root, OpenBLAS (`NOFORTRAN=1 C_LAPACK=1`, which includes LAPACK) and SuiteSparse's AMD build from source into a prefix. Pass them to Trilinos with `-DTPL_BLAS_LIBRARIES`, `-DTPL_LAPACK_LIBRARIES` and `-DAMD_INCLUDE_DIRS` / `-DAMD_LIBRARY_DIRS`.

   **openEMS** (optional, EM simulation): see `step_openems` in the script. In short: create a conda-forge environment `~/eda/tools/openems/env` with the packages in `OPENEMS_CONDA_SPECS`; build VTK 9.7.2 (modules IOXML, IOGeometry, IOLegacy, IOPLY only), then `fparser`, `CSXCAD` and `openEMS` from `openEMS-Project` v0.37.0, with the environment's compilers, `-DCMAKE_PREFIX_PATH="$HOME/eda/tools/openems;$HOME/eda/tools/openems/env" -DCMAKE_POLICY_VERSION_MINIMUM=3.5` and the prefix `~/eda/tools/openems`; then `pip install --no-deps --no-build-isolation .` in `CSXCAD/python` and `openEMS/python` with `CSXCAD_INSTALL_PATH`/`OPENEMS_INSTALL_PATH` set to that prefix. Use at most 4 compile jobs on a 16 GB machine: VTK's template instantiation files need 1–2 GB each.

   **OpenVAF** (for veriloga views and the IHP models): unpack `openvaf-r` from the [v24.0.2mob release](https://github.com/OpenVAF/OpenVAF-Reloaded/releases/tag/v24.0.2mob) into `~/eda/tools/openvaf/bin/`, or put it on `PATH`. If `ldd openvaf-r` reports `libLLVM.so.18.1 => not found`, copy that library into `~/eda/tools/openvaf/lib/`, for example with `apt-get download libllvm18 && dpkg -x libllvm18_*.deb x`.
3. **Node.js** (for building only): `../setup/install-eda-tools.sh node`, or a recent Node.js (20 or newer) with npm on `PATH`.
4. **SKY130:**
   ```bash
   python3 -m venv ~/eda/tools/ciel && ~/eda/tools/ciel/bin/pip install ciel==3.3.0
   ~/eda/tools/ciel/bin/ciel enable --pdk-root ~/eda/pdks --pdk-family sky130 1689ac3f2dc763876eaf967227c7dfe831b031ae
   ```
5. **IHP SG13G2:**
   ```bash
   git init ~/eda/src/IHP-Open-PDK && cd ~/eda/src/IHP-Open-PDK
   git fetch --depth 1 https://github.com/IHP-GmbH/IHP-Open-PDK.git 63b8b4c493f8822b3fd3c1797a21e2768e7a1ad5
   git checkout FETCH_HEAD
   # the SG13_dev PCells import these (without them IHP devices cannot be generated)
   git submodule update --init --depth 1 -- ihp-sg13g2/libs.tech/klayout/python/pycell4klayout-api \
       ihp-sg13g2/libs.tech/klayout/python/pypreprocessor
   ln -s ~/eda/src/IHP-Open-PDK/ihp-sg13g2 ~/eda/pdks/ihp-sg13g2
   # OSDI models: needs openvaf-r (OpenVAF-Reloaded) on PATH
   cd ~/eda/pdks/ihp-sg13g2/libs.tech/verilog-a && bash openvaf-compile-va.sh
   ```
   The script compiles a scratch copy instead. In that copy, `r3_cmc.va`'s current-density and voltage warnings are put under `` `ifdef SOA_CHECK ``, as [IIC-OSIC-TOOLS](https://github.com/iic-jku/IIC-OSIC-TOOLS) (H. Pretl, G. Zachl, S. Dorrer, doi:10.5281/zenodo.14387234) builds it. This keeps ngspice from printing those warnings during simulations.
6. **The app:** `./build_app.sh --install`. Or skip the build and run from source with `./run.sh [workspace]`.

A PDK already somewhere else can be used through `PDK_ROOT`, or set in **Tools > Settings**. The folder must contain `sky130A/` and/or `ihp-sg13g2/` in the open_pdks layout.

## Checking the install

- `./install_dependencies.sh --check`: versions and PDK paths. It exits with 1 when a required item is missing or does not run; Xyce, VACASK, openEMS and Node.js are optional. With `--no-tools`, `--no-sky130`, `--no-ihp` or `--no-app`, what the option skips is not required.
- In the app: **Tools > Check Tools and PDKs**.
- The test scripts exercise the whole flow: simulation, DRC and LVS on both PDKs, and the HDLPhy import. Run one with `tests/run.sh tests/t_ana.js /tmp/icd-test` (it runs the app under Xvfb), then `tests/run.sh tests/t_layout2.js /tmp/icd-test`.

## Troubleshooting

- **`ic-designer: command not found`.** `~/.local/bin` is not on `PATH`. Add `export PATH="$HOME/.local/bin:$PATH"` to `~/.bashrc`.
- **The app starts with `--no-sandbox`.** Chromium's sandbox needs `chrome-sandbox` to be setuid root. The launcher adds `--no-sandbox` otherwise; the app only loads its own pages. To use the sandbox: `sudo chown root:root ~/.local/opt/ic-designer/chrome-sandbox && sudo chmod 4755 ~/.local/opt/ic-designer/chrome-sandbox`.
- **KLayout older than 0.29** (Ubuntu 22.04/24.04 apt). SKY130 works, but the IHP device generators and LVS do not. Install the `.deb` for your release from <https://www.klayout.de/build.html>.
- **IHP simulations fail with a missing `psp103va` model, or with `.osdi` files that cannot be loaded.** The OSDI models are missing. Run the script again: it compiles them when `~/eda/pdks/ihp-sg13g2/libs.tech/ngspice/osdi/*.osdi` is incomplete.
- **The VACASK download fails.** The release server answers at times with an error. The script tries the download again up to 10 times, with a pause that grows from 5 s to 50 s (`RETRIES=<n>` changes the count). If it still fails, run the script again later: finished steps are skipped. `--no-vacask` installs without it.
- **A tool build failed.** The logs are in `~/eda/src/<tool>/` (`configure.out`, `make.out`). Install the missing `-dev` package, then run the script again.
- **Uninstall.** `./build_app.sh --uninstall` removes the app. The tools and PDKs live only in `~/eda`; delete what you do not need.
