# DesignTools: Open-Source IC Design Flows for SKY130 and IHP SG13G2

DesignTools holds two tool flows for integrated-circuit design on the open PDKs **SKY130** (`sky130A`) and **IHP SG13G2** (`ihp-sg13g2`), with one installer for both. The tools are desktop applications that drive open-source EDA programs.

| Flow | Tool | What it does |
|---|---|---|
| **Analog/RF** | [ICDesigner](ICDesigner/README.md) (`ic-designer`) | Library manager, schematic, symbol and layout editors, an analysis window and a waveform viewer. It simulates with ngspice, Xyce or VACASK, runs DRC and LVS with KLayout, Magic and netgen, compiles Verilog-A with OpenVAF, co-simulates Verilog blocks with Icarus Verilog, and runs EM simulation of IHP layouts with openEMS. |
| **Digital** | [HDLTool](HDLTool/README.md) (`hdl-simulator`, `hdl-viewer`, `hdl-phy`) | HDL Simulator: Verilog editor and testbench builder on Icarus Verilog. HDL Viewer: VCD waveform viewer. HDLPhy: synthesis (yosys), place and route (OpenROAD) and sign-off DRC and LVS on `sky130_fd_sc_hd` or `sg13g2_stdcell`. |

## Quick Start

The installer supports Ubuntu and Debian on x86_64 (tested on Ubuntu 26.04). It asks for the sudo password once, for apt; everything else installs without root into `~/eda` and `~/.local`.

```bash
git clone https://github.com/emmanestallo/DesignTools.git
cd DesignTools
./install.sh                # both flows; or --analog, or --digital
./install.sh --check        # report what is installed
```

A first install of both flows takes about 2.5 to 4 hours and up to 27 GB in `~/eda` and 13 GB elsewhere in the home folder. [INSTALL.md](INSTALL.md) lists the steps, the options, the component versions and the measured figures.

| Tool | Start | From source, without building |
|---|---|---|
| ICDesigner | `ic-designer` in a project folder, or `ic-designer <workspace>` | `ICDesigner/run.sh <workspace>` |
| HDL Simulator | `hdl-simulator` | `HDLTool/linux/run.sh hdl-simulator` |
| HDL Viewer | `hdl-viewer <file.vcd>` | `HDLTool/linux/run.sh hdl-viewer <file.vcd>` |
| HDLPhy | `hdl-phy <folder of Verilog files>` | `HDLTool/linux/run.sh hdl-phy <folder>` |

The tool READMEs describe each window and function: [ICDesigner/README.md](ICDesigner/README.md) (with the [User Guide](ICDesigner/docs/USER_GUIDE.md)) and [HDLTool/README.md](HDLTool/README.md) (with [HDLTool/linux/README.md](HDLTool/linux/README.md) for the Linux apps and the HDLPhy flow).

## Repository Layout

| Path | Content |
|---|---|
| `ICDesigner/` | The analog/RF design environment (Electron app, flow scripts, tests) |
| `HDLTool/` | The digital apps: HDL Simulator, HDL Viewer, HDLPhy (Linux apps in `HDLTool/linux/`) |
| `Design/` | One folder per PDK, `SKY130/` and `IHP130/`, with the PDK setup files; projects go below them |
| `bin/` | `osic`, the launcher that starts ngspice, xschem, Magic, netgen and KLayout with the PDK of the current folder |
| `.designinit` | The PDK environment that `bin/osic` sources; it can also be sourced from `~/.bashrc` |
| `config/` | The ngspice start-up file for SKY130 (`config/ngspice/sky130A/.spiceinit`) |
| `setup/` | `install-eda-tools.sh`: builds and links the shared EDA tools; `install.sh` calls it |
| `install.sh`, `INSTALL.md` | The combined installer and its documentation |

## Design Folder

**Convention.** Each project (working directory) is placed in the folder of its PDK, `Design/<PDK>/<Project>`. The user libraries of a project belong to that project and are independent of the libraries of any other project in the same PDK folder.

```
Design/
├── SKY130/                  PDK folder: .pdk (sky130A), .spiceinit, .magicrc, xschemrc
│   ├── ProjA/               a SKY130 project: its own workspace, libraries and results
│   └── ProjB/               another SKY130 project, independent of ProjA
└── IHP130/                  PDK folder: .pdk (ihp-sg13g2), .spiceinit, .magicrc, xschemrc
    └── LCDCO/               the example project (see Example)
        ├── icdesigner/ws/   ICDesigner workspace: icd.json, library LCDCO
        ├── digital/         Verilog sources, testbench, hdlphy.json
        └── gds/lcdco.gds    final layout
```

Placing a project in its PDK folder has the following effects.

- **PDK of the command-line tools.** `bin/osic` and its links (`ngspice`, `xschem`, `magic`, `netgen`, `klayout`; `install.sh --launchers` puts them in `~/.local/bin`) source `.designinit`. It takes the PDK from the nearest `.pdk` file at or above the current folder and exports `PDK`, `PDKPATH`, `SPICE_USERINIT_DIR`, `KLAYOUT_PATH` and `STD_CELL_LIBRARY`. A folder of the repository without a `.pdk` file above it gets `sky130A`; outside the repository the environment is left unchanged. `osic --which` prints the result for the current folder.
- **Start-up files.** The `.spiceinit`, `.magicrc` and `xschemrc` files of a PDK folder apply only to tools started in the PDK folder itself; folders below do not inherit them. In a project folder the equivalent settings come from `osic`:
  - ngspice reads the first `.spiceinit` it finds in the netlist's folder, in `SPICE_USERINIT_DIR`, in the current folder or in the home folder. `osic` sets `SPICE_USERINIT_DIR` to `config/ngspice/sky130A` for SKY130 and to the PDK's `libs.tech/ngspice` for IHP SG13G2.
  - xschem reads `xschemrc` and Magic reads `.magicrc` from the current folder. In a folder without its own file, `osic` passes the PDK's file with `--rcfile` or `-rcfile`: `$PDK_ROOT/<pdk>/libs.tech/xschem/xschemrc` or `$PDK_ROOT/<pdk>/libs.tech/magic/<pdk>.magicrc`. A project's own start-up files take precedence.
- **ICDesigner workspace.** A workspace is a folder with `icd.json`, which lists the workspace's libraries by name and path; the path is relative to the workspace when the library lies inside it. Started without a workspace argument, ICDesigner opens the nearest folder at or above the current folder that holds `icd.json`. If there is none and a `.pdk` file lies above, it offers to create a workspace in the current folder. The PDK folders hold no `icd.json`, so sibling projects never share a workspace.
- **Libraries and PDK binding.** A library is a folder with `lib.json`, whose key `tech` (`sky130A` or `ihp-sg13g2`) binds it to one PDK. **File > New Library** creates the library folder inside the workspace by default and proposes the PDK of the `.pdk` file. Every workspace lists `analogLib` and `vaLib`, and the device and standard-cell libraries of the PDK named by the `.pdk` file and of the PDKs of its own libraries. Simulation, DRC and LVS of a cell use the PDK of its library, and write their results to `<workspace>/simulation/` and `<workspace>/verify/`.
- **HDLPhy project.** An HDLPhy project is a folder with `hdlphy.json`, whose key `pdk` (`sky130A`, the default, or `ihp-sg13g2`) selects the PDK; HDLPhy does not read `.pdk` files. Set the PDK in the Design view to the one of the PDK folder. The source paths in `hdlphy.json` are relative to its folder, and the results go in `hdlphy_run/<top>/` beside it.

**Independence is the default, not an enforced rule.** **Attach Library** in the Library Manager adds any folder with a `lib.json` to the workspace's list, including a library of another project. A library outside the workspace is stored with its absolute path, is not read-only, and its changes are written into the other project's folder. Attach does not check the PDK: a library bound to another PDK keeps its own `tech`, and the workspace then lists the reference libraries of both PDKs. **New Library** also accepts any PDK. To keep projects independent, create each library in its project's workspace; **Detach from Workspace** removes an attached library from the list and leaves its files in place.

## Example

`Design/IHP130/LCDCO` is a 2.4 GHz digitally controlled LC oscillator on IHP SG13G2. It holds the ICDesigner workspace `icdesigner/ws` (library `LCDCO`), the digital block in `digital/` (Verilog source, testbench and HDLPhy configuration `hdlphy.json`) and the final layout `gds/lcdco.gds`. Open the workspace with `ic-designer Design/IHP130/LCDCO/icdesigner/ws`; see [Design/IHP130/LCDCO/README.md](Design/IHP130/LCDCO/README.md).

## Licence and Citation

- **Licence:** MIT, see [LICENSE](LICENSE). The PDKs and the EDA programs that `install.sh` installs are not part of this repository and keep their own licences.
- **Citation:** [CITATION.cff](CITATION.cff) gives the citation of this repository and, under `references`, the citation of IIC-OSIC-TOOLS.
- **Third-party components:** the components bundled with each tool and their licences are listed under "Third-Party Components" in [ICDesigner/README.md](ICDesigner/README.md#third-party-components) and [HDLTool/README.md](HDLTool/README.md#third-party-components).
- **Files from other projects:** the ngspice start-up files below come from projects under the Apache License 2.0 and stay under that licence. Its text is in [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt).

| File | Origin | Change |
|---|---|---|
| `Design/IHP130/.spiceinit` | `ihp-sg13g2/libs.tech/ngspice/.spiceinit` of [IHP-Open-PDK](https://github.com/IHP-GmbH/IHP-Open-PDK) | `$PDK` written out as `ihp-sg13g2` in eight lines; header comment added |
| `config/ngspice/sky130A/.spiceinit`, `Design/SKY130/.spiceinit`, `ICDesigner/flow/spiceinit/sky130A/.spiceinit` | `.spiceinit` of [IIC-OSIC-TOOLS](https://github.com/iic-jku/IIC-OSIC-TOOLS) | Header comment added; first comment reworded in the ICDesigner copy |

## Acknowledgement

The tool setup of this repository replaces an earlier setup in the IIC-OSIC-TOOLS container:

> H. Pretl, G. Zachl and S. Dorrer, "GitHub repository of the IIC-OSIC-TOOLS", 2023. <https://github.com/iic-jku/IIC-OSIC-TOOLS>, doi:[10.5281/zenodo.14387234](https://doi.org/10.5281/zenodo.14387234).

The repository uses IIC-OSIC-TOOLS in these places:

- **ngspice settings for sky130A:** the three `.spiceinit` files in the table above are its `.spiceinit`.
- **Tool versions:** the versions pinned in `setup/install-eda-tools.sh` were chosen against its release 2026.11.
- **Magic key bindings:** `setup/install-eda-tools.sh` clones `osic-multitool` (Apache License 2.0, by the same institute) into `~/eda/tools`; it is not part of this repository.
- **PDK settings file:** `.designinit` takes its name and role from the container, which sources a `.designinit` file of its designs folder at start.
