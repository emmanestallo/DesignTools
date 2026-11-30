# HDLTool

Desktop apps for writing, testing and viewing Verilog designs, with an editor-style interface in dark and light themes. HDL Simulator and HDL Viewer run on macOS (native Swift), Windows and Linux (Electron); HDLPhy, which synthesizes and places and routes a design on SKY130 or IHP SG13G2, runs on Linux.

HDLTool is the folder `HDLTool/` of the [DesignTools](https://github.com/emmanestallo/DesignTools) repository, which also holds the analog/RF tool ICDesigner and an installer for both flows at the repository root ([`install.sh`](../install.sh), [`INSTALL.md`](../INSTALL.md)).

| App | What it does |
|---|---|
| **HDL Simulator** | A Verilog/VHDL editor (**Coder**) and a visual testbench builder (**Tester**) in one window, as two tabs. Runs simulations with Icarus Verilog. |
| **HDL Viewer** | A waveform viewer for VCD files, with digital and analog display. Kept as a separate app so it can sit on its own monitor. |
| **HDLPhy** (Linux) | Synthesis (yosys), place-and-route (OpenROAD) and sign-off (DRC, LVS) on SKY130 `sky130_fd_sc_hd` or IHP SG13G2 `sg13g2_stdcell`, with a **Schematic** tab after synthesis and a **Layout** tab after place and route. |

## HDL Simulator

### Coder

Write Verilog, SystemVerilog or VHDL with syntax coloring, automatic `end` / `endmodule`, completions, snippets, go to definition and inline lint errors. Open a folder and the Coder finds modules across files, works out the design hierarchy and the compile order.

![HDL Simulator, Coder tab](docs/screenshots/simulator-coder.png)

### Tester

Build a testbench by drawing it. Drag modules from the left onto the canvas, add sources (clock, reset, sequence, bit stream, counter, random, constant) and wire them to the pins. The Verilog testbench is generated as you go (bottom panel). Press **Run** to simulate, and the waveform opens in HDL Viewer.

![HDL Simulator, Tester tab](docs/screenshots/simulator-tester.png)

From the Coder, the test-tube button (⌥⌘T / Ctrl+Alt+T) turns the module at the caret into a wired-up test in the Tester. **Descend** and **Ascend** move up and down the design hierarchy between the two tabs.

## HDL Viewer

Open a `.vcd` file, pick a scope in the Explorer and add signals. The waveform reloads by itself when the file changes, so re-running the simulation refreshes it. Place a cursor and a marker to measure the time between them (and the matching frequency).

![HDL Viewer, digital waveforms](docs/screenshots/viewer-waveforms.png)

Buses can be drawn as analog traces: unsigned (0 to 1), signed (−1 to +1) or auto range (also for `real` signals), with step or linear interpolation and taller rows. Right-click a signal → **Display**.

![HDL Viewer, analog display](docs/screenshots/viewer-analog.png)

## HDLPhy

Open a folder of Verilog sources, pick the top module and the clock, and press **Run Flow**. The flow has eight stages: synthesis, floorplan, placement, clock tree, routing, GDS, and the sign-off checks DRC (KLayout and Magic) and LVS (SKY130: Magic and netgen; IHP SG13G2: the PDK's KLayout deck). The PDK is chosen in the Design view (saved as the `pdk` key, `sky130A` or `ihp-sg13g2`, in `hdlphy.json`); the layers, cells and decks of each PDK come from its LibreLane settings. Results made with another PDK stay visible, marked with a notice, until the flow runs again from synthesis. **Run DRC + LVS** reruns only the checks on the existing GDS. The timing repair after clock tree synthesis and after global routing works at the library's slow, typical and fast corners at once (setup at the slow corner, hold at the fast one). After routing, a sign-off timing report gives the setup and hold slack at the same corners, with parasitics extracted from the routed wires; a negative slack at any corner ends the run with exit code 4 (timing not met), after all stages have run.

The two title-bar tabs show the result:

- **Schematic.** The netlist drawn with gate symbols, either the elaborated RTL or the gate-level netlist of the chosen PDK. You can select cells, highlight nets and open submodules.
- **Layout.** The routed layout in the PDK's layer colors. It has layer toggles, cell outlines and names, and pin labels, and it can open the result in KLayout.

The flow is also a command-line script. See [`linux/README.md`](linux/README.md).

## Install

```bash
git clone https://github.com/emmanestallo/DesignTools.git
cd DesignTools
```

### Linux

There are two ways to install the three Linux apps:

- **Combined installer:** `./install.sh --digital` at the repository root installs the apps together with the tools and PDKs of the digital flow (Icarus Verilog, yosys, OpenROAD, KLayout, Magic, netgen, sky130A, ihp-sg13g2). See [`INSTALL.md`](../INSTALL.md).
- **Per tool:** when the tools are already installed, build and install only the apps:

```bash
cd HDLTool/linux
./build_apps.sh --install      # HDL Simulator, HDL Viewer and HDLPhy into ~/.local (menu entries, commands)
```

`build_apps.sh` needs Node.js (npm); it uses `~/eda/tools/node` when present, otherwise `npm` on PATH. HDL Simulator needs Icarus Verilog (`sudo apt install iverilog`). HDLPhy needs yosys, OpenROAD, KLayout, Magic, netgen and the sky130A and/or ihp-sg13g2 PDK. At the repository root, `setup/install-eda-tools.sh digital` builds yosys, OpenROAD and Node.js into `~/eda/tools` without root. Details are in [`linux/README.md`](linux/README.md).

### Windows

The Windows installers of HDL Simulator and HDL Viewer (`HDL Simulator Setup 1.0.0.exe`, `HDL Viewer Setup 1.0.0.exe`) are not part of this repository. Each installs for the current user (no administrator rights needed) and adds Start menu and desktop shortcuts. The installers are not code-signed, so SmartScreen warns the first time: click **More info → Run anyway**.

Running simulations needs [Icarus Verilog for Windows](https://bleyer.org/icarus/) (or the OSS CAD Suite). HDL Simulator looks for it in the usual places, or the folder can be set in **Settings → Tools** (Ctrl+,).

On Windows, shortcuts use Ctrl instead of ⌘, and the menus are behind the ☰ button in the title bar.

### macOS

Needs the Command Line Tools (Swift 6) and Icarus Verilog (`brew install icarus-verilog`).

```bash
cd HDLTool/mac/HDLViewer
./build_app.sh --install      # builds HDL Viewer.app and copies it to ~/Applications
```

```bash
cd HDLTool/mac/HDLSimulator
./build_app.sh --install      # builds HDL Simulator.app and copies it to ~/Applications
```

## Folder layout

Paths are relative to `HDLTool/`.

| Path | What it is |
|---|---|
| [`mac/HDLSimulator`](mac/HDLSimulator) | macOS HDL Simulator (Swift). Its [README](mac/HDLSimulator/README.md) covers the tabs, testbench generation and descend/ascend. |
| [`mac/HDLViewer`](mac/HDLViewer) | macOS HDL Viewer (Swift). Its [README](mac/HDLViewer/README.md) lists the shortcuts and the analog display options. |
| [`linux/`](linux) | Linux apps (Electron): HDL Simulator and HDL Viewer (the Windows sources with Linux changes) and HDLPhy with its SKY130 and IHP SG13G2 flow ([README](linux/README.md)). |
| `*/examples` | Example Verilog, VHDL, `.hdltest` and `.vcd` files to try the apps with. |

## Try it

```bash
cd HDLTool/linux/HDLViewer/examples        # the same files are in HDLTool/mac/HDLViewer/examples
iverilog -o sim counter_tb.v && vvp sim    # writes counter.vcd
```

Then open `counter.vcd` in HDL Viewer. In HDL Simulator, **Open Example Project** on the welcome page loads the example designs and tests.

## Third-Party Components

The repository contains the following files that were not written for HDLTool. Their licence texts and copyright notices stay with them.

| Component | Where | Licence | Licence text |
|---|---|---|---|
| Codicons icon font (`codicon.ttf`, font version 1.15) | `linux/HDLPhy/src/vendor/`, `linux/HDLSimulator/src/vendor/`, `linux/HDLViewer/src/vendor/` | CC BY 4.0 | `LICENSE` in the same folder |
| Codicons stylesheet (`codicon.css`) | the same three folders | MIT | `LICENSE-CODE` in the same folder; copyright notice in the header of `codicon.css` |
| HDLPhy schematic skin (`hdlphy-skin.svg`), derived from `lib/default.svg` of netlistsvg 1.0.2 by Neil Turley, with symbols added for the SKY130 and IHP SG13G2 cells | `linux/HDLPhy/src/skin/` | MIT | `LICENSE-netlistsvg` in the same folder |

The Linux apps also bundle npm packages that `npm install` downloads at build time; they are not stored in the repository. Each package's licence text is in `node_modules/<package>/` and in the built app.

| Package | App | Licence |
|---|---|---|
| Electron 44.7.0 (with Chromium) | all three | MIT; Chromium and its components under their own licences (`LICENSE.electron.txt` and `LICENSES.chromium.html` in the built app) |
| Monaco Editor 0.52.2 | HDL Simulator | MIT |
| netlistsvg 1.0.2 and its dependencies | HDLPhy | MIT (netlistsvg); the dependencies under MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, BlueOak-1.0.0, CC0-1.0, CC-BY-3.0 and EPL-1.0 (elkjs 0.3.0, the graph layout engine) |

## Licence

MIT, see [`LICENSE`](../LICENSE) at the repository root.
