# ICDesigner User Guide

ICDesigner is a custom-IC design environment for **SKY130** (`sky130A`) and **IHP SG13G2** (`ihp-sg13g2`): a library manager, schematic, symbol and layout editors with DRC, LVS, extraction and EM simulation, an analysis window and a waveform viewer. It runs on open-source tools:

| Tool | Used for |
|---|---|
| ngspice | the default simulator; OSDI models and Verilog co-simulation |
| Xyce | the optional second simulator |
| OpenVAF | compiling Verilog-A for ngspice |
| ADMS | compiling Verilog-A for Xyce |
| Icarus Verilog | running digital Verilog blocks |
| Magic, netgen, KLayout | device layouts, DRC, LVS and extraction |

This guide covers every function of the tool. For installation see [INSTALL.md](../INSTALL.md); for a short tour see the [README](../README.md) and [the screenshots](SCREENSHOTS.md).

**Contents**

1. [Concepts](#1-concepts)
2. [Library Manager](#2-library-manager)
3. [Reference libraries and devices](#3-reference-libraries-and-devices)
4. [Schematic editor](#4-schematic-editor)
5. [Symbol editor](#5-symbol-editor)
6. [Verilog-A views](#6-verilog-a-views)
7. [Verilog views and mixed-signal simulation](#7-verilog-views-and-mixed-signal-simulation)
8. [Config views (hierarchy editor)](#8-config-views-hierarchy-editor)
9. [Analysis window (ANA)](#9-analysis-window-ana)
10. [Simulators: ngspice, Xyce and VACASK](#10-simulators-ngspice-xyce-and-vacask)
11. [Waveform viewer](#11-waveform-viewer)
12. [Layout editor](#12-layout-editor)
13. [DRC, LVS and extraction](#13-drc-lvs-and-extraction)
14. [EM simulation](#14-em-simulation)
15. [HDLPhy designs and GDS import](#15-hdlphy-designs-and-gds-import)
16. [Keyboard shortcuts](#16-keyboard-shortcuts)
17. [Files and folders](#17-files-and-folders)
18. [Settings, tools and troubleshooting](#18-settings-tools-and-troubleshooting)
19. [Limits](#19-limits)

---

## 1. Concepts

**Workspace.** A folder with `icd.json`, the workspace file that lists the libraries. Started without a workspace argument, ICDesigner opens the workspace the current directory lies in (the directory or the nearest folder above it with `icd.json`). In a folder under a `.pdk` file that has none, it offers to create a workspace there; in a PDK folder itself (a folder that holds the `.pdk` file), it offers to create a new project folder below it instead; anywhere else it opens the last workspace.

**Design folder.** A PDK folder, `Design/SKY130` or `Design/IHP130`, holds only the PDK setup files (`.pdk`, `.spiceinit`, `.magicrc`, `xschemrc`) and the projects. Each project is a folder below it, `Design/<PDK>/<Project>`, and holds its own workspace; the example is `Design/IHP130/LCDCO/icdesigner/ws`. Start `ic-designer` (or `ICDesigner/run.sh`) in a project folder, or name its workspace. ICDesigner never creates `icd.json` in a PDK folder; an `icd.json` that an older setup put there still opens as before. The libraries of a project are its own. **Attach Library** is the exception: it adds any folder with a `lib.json` to the workspace's list, including a library of another project; a library outside the workspace is stored with its absolute path, is not read-only, and its changes are written into the other project's folder. To keep projects independent, create each library in its project's workspace; **Detach from Workspace** removes an attached library from the list and leaves its files in place. The repository's [README](../../README.md#design-folder) describes the convention.

**PDK of a workspace.** The `.pdk` file of the workspace folder or a parent names its PDK (`Design/SKY130/.pdk` holds `sky130A`, `Design/IHP130/.pdk` holds `ihp-sg13g2`). The Library Manager lists the device and standard-cell libraries of that PDK, and of the PDKs its libraries are bound to: a library of the other PDK attached on purpose brings that PDK's libraries along. A workspace without a `.pdk` file lists the PDKs of its libraries, or both PDKs when it has none. The status bar shows the PDKs. A design that already uses a device of an unlisted PDK still opens and netlists as before.

**Library.** A folder with `lib.json`. Each library is bound to one PDK, which sets its devices, standard cells, models, layers and DRC/LVS rules.

**Cell and view.** A library holds cells; a cell holds views. Each view has one type:

| View type | What it holds | Opens in |
|---|---|---|
| `schematic` | instances, wires, pins, net labels, notes | schematic editor |
| `symbol` | the drawing and pins used when the cell is placed | symbol editor |
| `layout` | shapes, pins, device and cell instances (nm) | layout editor |
| `config` | which view each cell or instance uses in simulation | hierarchy editor |
| `veriloga` | a Verilog-A model of the cell | Verilog-A editor |
| `verilog` | a digital block in Verilog | Verilog editor |
| `ana` (view `anastate`) | the Analysis window's setup for the cell | Analysis window |

**Windows.** Four windows work together. Each can be opened from the others' toolbars.

- **Library Manager**: libraries, cells, views and a console.
- **Editor**: tabs of cellviews.
- **Analysis**: simulation setup and results.
- **Waveforms**: plots of the results.

**Themes.** The windows use a dark theme (**Dark**); **Dark Classic** and **Light** are chosen in Tools > Settings (Theme), in the Library Manager.

---

## 2. Library Manager

![Library Manager](screenshots/01_library_manager.png)

The Library Manager has three columns (**Library**, **Cell**, **View**), a **Details** pane with a symbol preview, and a **console** with the messages of all windows. Each column has a filter box. Double-click a view to open it; double-click a cell to open its schematic (or else its Verilog-A, Verilog or layout view).

The **Library** column lists the workspace's own libraries first. Below the separator come the read-only libraries (see [3](#3-reference-libraries-and-devices)): under **Default**, analogLib and vaLib; under **PDK**, the device and standard-cell libraries of the workspace's PDKs (see [1](#1-concepts)). The status bar shows the number of libraries in the workspace and its PDKs. With no workspace open, the start page offers New Workspace, Open Workspace, the PDK folders of the repository's `Design` folder and the recent workspaces. Under each PDK folder it lists the workspaces found below it (folders with `icd.json`, up to four folder levels down, in sorted order; the example `LCDCO/icdesigner/ws` under IHP130) and a **New Project…** button, which asks for the project name, creates `Design/<PDK>/<name>/` with its `icd.json` and opens it. The `Design` folder is the one beside the source tree (`ICDesigner/run.sh`) or the one named by `ICD_DESIGN_DIR`, which the launcher installed by `build_app.sh --install` sets to the repository's `Design` folder; without either, the start page shows no PDK folders.

**File menu**

- New Workspace…, Open Workspace…, Open Recent.
- **New Library…**: name, PDK and location. The PDK defaults to the one of the workspace folder; the location to `<workspace>/<SKY130|IHP130>/<name>` when that folder exists, else `<workspace>/<name>`.
- **Attach Library…**: add an existing library folder (one with `lib.json`).
- **New Cell View…** (Ctrl+N): library (one of the workspace's own libraries), cell, view type and view name. A new veriloga or verilog view starts from a template module named after the cell, and gets a symbol from its ports.
- **Import** submenu:
  - **GDS as Layout View…**: any GDS as a layout view.
  - **Verilog-A File…**: a `.va` file as a veriloga view.
  - **Verilog File…**: a `.v` file as a verilog view.
  - **HDLPhy Design…**: a placed-and-routed HDLPhy design (see [15](#15-hdlphy-designs-and-gds-import)).

  The Verilog-A and Verilog imports copy the files the source `include`s and make a symbol.

**One instance per workspace.** A workspace that is open in another running ICDesigner is refused with a message that names that instance's process: two instances would write the same cells and caches. The lock is a file in the system's temporary folder (`icdesigner-locks-<uid>/`, named by a hash of the workspace path; the message names it), so the design folder gets no file. A lock whose instance no longer runs is taken over.

**Right-click menus**

- **Library:** New Cell View, Technology… (rebind to another PDK), Show in File Manager, Detach from Workspace (the files stay). The read-only libraries have none of these; a vaLib cell can be copied into a workspace library (Copy… on the cell).
- **Cell:** open any view, New View, Analysis (ANA), Copy… (to any library, with references to the cell renamed), Rename… (instances in the library follow), Delete… (to the trash), Show in File Manager.
- **View:** open, open in a new window, Copy View…, Delete View….

**Tools menu**

- **Settings…**: theme, PDK_ROOT and the path of each tool (ngspice, Magic, netgen, KLayout, OpenVAF, Icarus Verilog, Xyce). Empty fields are found automatically.
- **Check Tools and PDKs**: lists what was found.
- Editor Window, Waveform Viewer, Analysis for the selected cell.

**Help menu**: Keyboard Shortcuts, About.

---

## 3. Reference libraries and devices

Every workspace lists **analogLib** and **vaLib**, and the device and standard-cell libraries of its PDKs (see [1](#1-concepts)): `sky130_fd_pr` and `sky130_fd_sc_hd` for SKY130, `sg13g2_pr` and `sg13g2_stdcell` for IHP SG13G2. All are read-only. Only vaLib is on disk, in the ICDesigner folder as Verilog-A sources (below); the others have built-in symbols and netlist lines, and the standard cells are read from the PDK files.

**analogLib** (any PDK)

| Cell | Element | Parameters |
|---|---|---|
| `res`, `cap`, `ind` | R, C, L | value; C and L also take an initial condition; `res` takes `noisy` (0: no thermal noise) |
| `mutual` | magnetic coupling of two `ind` instances of the same schematic (K element; VACASK `mutual`); no pins | `ind1`, `ind2` (instance names), `k` (0 to 1); pin P of each inductor is its dotted end; LVS ignores it |
| `vdc`, `vpulse`, `vsin`, `vpwl`, `vac` | voltage sources | DC, pulse, sine and PWL waveforms; AC magnitude and phase |
| `idc`, `ipulse`, `isin` | current sources | as the voltage sources |
| `vcvs`, `vccs` | E, G controlled sources | gain or transconductance |
| `ccvs`, `cccs` | H, F controlled sources | the name of the controlling source |
| `sw` | voltage-controlled switch | threshold, hysteresis, Ron, Roff (VACASK: no hysteresis, `vh` is the width of a smooth transition) |
| `diode` | ideal diode | Is, n, area |
| `iprobe` | 0 V current probe | — |
| `port` | **RF port**: a source with the internal resistance z0 (its DC and AC voltages lie behind z0), for the S-parameter analysis and as the input source of a noise figure; top cell only | `num` (port number 1, 2, …), `z0` (port impedance, Ω, default 50), `dc` (DC voltage behind z0, default 0), `acm` (AC magnitude, default 0) |
| `hiernet` | **hierarchical net connection**: connects its pin to a net inside a cell of the testbench through a 0 V source, so a source or probe in the testbench acts on that net; `i(V<name>)` is the current into it | `path`: instance path and net, `dut/tp` or `dut/x1/n3` (schematic instance names); a net that is a pin of its cell resolves to the net it connects to above. Top cell only; ngspice and Xyce (VACASK has no hierarchical node names: a netlist error) |
| `gnd`, `vdd` | global ground (net 0) and a global supply net (default name `vdd`) | — |
| `noconn` | marks a pin as intentionally open | — |
| `a2d` | **A/D bridge** (ngspice only): analog A in, digital D out | `vth` (default `vdd/2`), `hys`, `delay` (to the digital side, default 1p) |
| `d2a` | **D/A bridge** (ngspice only): digital D in, analog A out | `vlo`, `vhi` (default `vdd`), `tr`, `tf` |

**RF port.** Number the ports of a testbench 1, 2, … without gaps or repeated numbers; the S-parameter analysis names its input and output port (see [9](#analyses)). A port inside a cell is a netlist error, and LVS does not compare ports. The netlist line depends on the simulator:

| Simulator | Netlist of a port `P1` (num 1, z0 50, AC magnitude 1) between `in` and ground | Behaviour |
|---|---|---|
| ngspice | `VP1 in 0 dc 0 ac 1 portnum 1 z0 50` | ngspice's RF port: a Thevenin source of resistance z0 in op, dc, ac and tran; z0 adds no noise. The S-parameter analysis renumbers the ports in the deck so that the chosen input is port 1 and the output port 2, and renames the results back to the designer's numbers |
| Xyce | a V source behind a VCCS on its own terminals with the conductance 1/z0 | the same Thevenin source with a noiseless z0 (Xyce has no S-parameter analysis) |
| VACASK | a V source behind a resistor z0 with `noisy=0` | the same Thevenin source with a noiseless z0 |

A port of DC 1 V into a 50 Ω load gives v = 0.5 V in op and AC with all three simulators (`tests/t_ananf.js`).

Parameter values are SPICE numbers (`1k`, `2.5e-12`, `10meg`, `5ns`) or expressions of design variables (`vdd/2`, `1-ideal`, `0.5/fck`). A value that is a single number with an optional suffix is written as it is; any other value is written in braces (`{1-ideal}`), also when it starts with a digit, so ngspice and Xyce read it as an expression. A value already in braces is kept.

**vaLib** (any PDK): Verilog-A blocks tied to circuits

The cells are Verilog-A views with symbols, in `ICDesigner/libs/vaLib`, attached read-only to every workspace (open a cell's `veriloga` view to read its source and documentation). They keep all their state on circuit nodes (capacitors, an integrator node), use only standard Verilog-A, and model their noise with `white_noise()`/`flicker_noise()`, so the same cell gives small-signal noise and **transient noise in VACASK**. They run in VACASK and in ngspice (OSDI); see 10.

| Cell | What it is | Main parameters |
|---|---|---|
| `va_opamp` | op amp: single pole, slew rate, soft rails, input noise | `a0`, `gbw`, `sr`, `vhi`, `vlo`, `rout`, `vos`, `en`, `fcorner` |
| `va_comparator` | comparator: finite gain and speed, hysteresis through its output node | `gain`, `tau`, `vhys`, `vhi`, `vlo` |
| `va_gm` | differential transconductor with a soft current limit and channel noise | `gm`, `imax`, `ro`, `gamma` |
| `va_multiplier` | four-quadrant multiplier (mixer) | `k`, `voff` |
| `va_switch` | voltage-controlled switch with its thermal noise | `ron`, `roff`, `vth`, `vw`, `noisy` |
| `va_sample_hold` | track-and-hold; kT/C comes from the switch noise | `ch`, `ron`, `vth`, `noisy` |
| `va_noise_source` | series noise voltage source, white + 1/f | `en`, `fcorner`, `alpha` |
| `va_sine_source` | sine with additive output noise (a reference buffer) | `freq`, `amp`, `vcm`, `en` |
| `va_vco` | VCO: excess-phase output `ph` (cycles) and a sine/clock output, white FM jitter | `f0`, `kvco`, `v0`, `fnom`, `jitter`, `sharp` |
| `va_divider` | phase-domain divider: `ph_out = ph_in/n` | `n` |
| `va_pll_sampler` | reference-sampling PD with a divide-by-n, driven by `va_vco`'s `ph`; kT/C from the tracking switch | `fnom`, `n`, `cs`, `ron`, `noisy` |

A workspace library named `vaLib` takes the place of the built-in one. `tests/build_valib.js` regenerates the symbols from the sources, `tests/t_valib.js` checks every cell.

**sky130_fd_pr**

- MOSFETs: `nfet_01v8`, `nfet_01v8_lvt`, `pfet_01v8`, `pfet_01v8_lvt`, `pfet_01v8_hvt`, `nfet_g5v0d10v5`, `pfet_g5v0d10v5` (W, L, fingers, multiplier).
- Poly resistors: `res_high_po_*`, `res_xhigh_po_*`.
- MIM capacitors: `cap_mim_m3_1`, `cap_mim_m3_2`.
- SKY130 W and L are in µm **without a suffix**, as in the PDK models. Check and Save warns about a `u` suffix. The MOSFET lines carry the PDK's `ad/as/pd/ps/nrd/nrs` expressions.

**sg13g2_pr**

- MOSFETs `sg13_lv_nmos`, `sg13_lv_pmos` (1.2 V) and `sg13_hv_nmos`, `sg13_hv_pmos` (3.3 V), with W, L, gates (ng) and multiplier. `w` is the total width of the ng gates. The PCell draws each gate w/ng wide, rounded down to the 5 nm grid, and `l` on the same grid, so a w/ng off the grid (`w=9.2u ng=3`: 3.0667 µm) cannot be drawn: Check and Save reports it with the nearest drawable widths and gate counts (`w=9.195u` or `9.21u`, or `ng=2`, `ng=4`).
- Resistors `rsil`, `rppd`, `rhigh` (`rppd` and `rhigh` with bends `b`): `l` is the length of one leg, as in the PDK PCell and model. The LVS line writes what the PDK deck measures on the PCell's layout: `ps=0.18u` (the PCell's poly space) for a bent resistor, and the deck's length: `l` straight, `l + w` with one bend, and with three or more legs, where the PCell moves the contacts out of the body, `l − r + c + w` (c = w + 0.2 µm, r = 2c/(b+1) rounded down to 5 nm, plus 5 nm). Example: `rppd w=1u l=23u b=7` is compared as `l=24.895u ps=0.18u`.
- MIM capacitor `cap_cmim` (plate `w` × `l`); SiGe HBT `npn13G2`.
- MOS varactor `sg13_hv_svaricap`: gates G1 and G2, n-well W, substrate B; width and length 3.74u/0.3u or 9.74u/0.8u (the only two sizes the PDK PCell draws: its callback sets `l` from `w`), columns `Nx` (1 to 10). Check and Save reports any other combination. It calls the PDK subcircuit of the same name in ngspice and Xyce. In VACASK it calls a copy of that subcircuit in the deck, `sg13_hv_svaricap_icd`: the PDK's VACASK model writes its well resistor with the node voltage `v(2,4)` in a parameter expression, which VACASK rejects; the three coefficients of that voltage are 0 in this PDK, so the copy writes 0 instead (exact), and the netlist stops with a message should a PDK version make them nonzero. With transient noise the copy's well-substrate diode uses `icd_sp_diode`, VACASK's own SPICE diode with its sidewall flicker source evaluated in every case (VACASK 0.3.4 otherwise stops with "Flicker noise exponent out of range"); DC, AC and noise are unchanged (see [10](#10-simulators-ngspice-xyce-and-vacask)).
- Spiral inductors `inductor2` (LA, LB, substrate B) and the centre-tapped `inductor3` (LA, LB, centre tap LC, substrate B): width `w`, space `s`, inner diameter `d`, turns `nr_r`, and the PCell switches `blockqrc` and `subE`.
  - The PDK has **no simulation model** for them. Simulate an inductor through an EM model view of its cell (`em_model`, see [14](#14-em-simulation)), or set the estimates `l` (inductance from LA to LB) and `r` (series resistance) on the instance: inductor2 is then netlisted as `r` in series with `l`, inductor3 as LA–(`r`/2, `l`/2)–LC–(`r`/2, `l`/2)–LB with uncoupled halves. The estimate is ideal (no coupling between the halves, no capacitance, no substrate); B is not connected to it.
  - With `l` empty the netlister stops with an error that names the instance.
  - LVS compares `w`, `s` and `d` (5 % tolerance) and `nr_r`; LA and LB are interchangeable in the comparison, so the inductor matches in every orientation. The terminals are pin boxes `w` wide and 2 µm high on the PCell's bottom edge (y = −1 µm to 1 µm), marked LA, LB, LC on the IND text layer: inductor3 with 2 turns has LA and LB on TopMetal1 at x = ∓(`w` + `s`) and LC on TopMetal2 at x = 0; inductor2 with 1 or 2 turns has LA and LB at x = ∓(`w` + `s`)/2, on TopMetal2 for 1 turn and TopMetal1 for 2. The layout pins go on these terminals.
- IHP values are in SI units (`w=1u l=0.13u`).
- In layouts only: the `ptap1` and `ntap1` taps.

**Standard cells.**

- `sky130_fd_sc_hd` and `sg13g2_stdcell`, read from the PDK SPICE, Verilog and GDS.
- Placed in schematics, they call the PDK subcircuits.
- Placed in layouts, they come from the PDK GDS.

---

## 4. Schematic editor

![Schematic editor](screenshots/06_schematic_editor.png)

The editor window has a tab bar, a toolbar per view type, the **Navigator** on the left (instances, nets and pins), the **Inspector** on the right (properties of the selection), and a bottom panel with **Problems**, **Output** and the netlist. Ctrl+J toggles the panel; View hides the side panels.

### Drawing

- **`i` instance**:
  - The dialog lists the libraries (filtered to the cellview's PDK), the cells, a symbol preview and the device parameters.
  - The instance follows the mouse; `r` rotates and Shift+X / Shift+Y mirror it while placing.
- **`w` wire**:
  - Click the corners.
  - A wire ends on a pin or another wire, or with a double-click or Esc.
  - `/` switches between horizontal-first and vertical-first.
- **`p` pin**: name(s) and direction. Several names place several pins.
- **`l` net label**: names the net it touches. Equal names connect.
- **`n` note**: free text.

### Editing

- **Select:** click, Ctrl/Shift+click, or drag a box. Ctrl+A selects all.
- **Move and copy:**
  - `m` move, `c` copy, Ctrl+C / Ctrl+V copy and paste between tabs.
  - `r` rotate, Shift+X / Shift+Y mirror, Delete / Backspace delete.
- **Properties:** `q` opens the properties dialog; the Inspector edits the same fields in place.
- **Undo:** `u` or Ctrl+Z undo; Shift+U, Ctrl+Y or Ctrl+Shift+Z redo.
- **Connections follow the edits.** Moving, rotating or mirroring keeps every connection, including a change of orientation in the properties:
  - wires attached at one end stretch and stay horizontal or vertical, with a jog when needed;
  - wires attached at both ends move along;
  - net labels on moved pins follow;
  - pins that touched directly are joined by a new wire;
  - **Alt** while dragging moves without stretching.
- **View:** `f` fit, `z` / Shift+Z zoom, the mouse wheel zooms, middle-drag pans, right-drag zooms to a box, and the arrow keys pan.

### Connectivity and net names

- Wires connect at their vertices. A pin, wire end or label lying on a wire segment connects to it (a T junction). Crossing wires without a vertex do not connect.
- A net takes its name from a schematic pin, else a net label, else a global symbol (`gnd` gives net `0`; `vdd` gives its net name). Unnamed nets are numbered `net0`, `net1`, …
- Two names on one net are reported as a short.
- Double-click a wire to highlight its net; Edit > Clear Net Highlight clears it.

### Hierarchy

- `e` descends into the selected cell instance. It opens the cell's schematic, else its Verilog-A, Verilog, layout or symbol view.
- Ctrl+E returns to the parent.

### Check and Save

`x` or Ctrl+S checks the schematic, saves it, and lists the problems in the Problems panel; click a problem to zoom to it. The checks are:

- floating instance pins and dangling wire ends;
- shorts between names; duplicate instance names;
- symbol pins without a schematic pin, and the reverse;
- a device of another PDK;
- the SKY130 `u` suffix;
- IHP device values the PDK PCell cannot draw (errors): a MOSFET gate width w/ng or a length off the 5 nm grid, with the nearest drawable values; a varactor size other than 3.74u/0.3u and 9.74u/0.8u, or `Nx` outside 1 to 10; a bend count that is not a whole number. Values given by design variables are checked when the layout is generated.

### Other functions

- **Create > Symbol from Schematic**: a box symbol from the schematic pins (inputs left, outputs right, supplies on top, grounds at the bottom).
- **Check > Show Netlist**: the netlist of the cellview, with the PDK's nominal models and the Analysis window's variables.
- **DC operating point annotation**: after an operating point in the Analysis window, the node voltages are shown on the schematic.
- **Parameters of cell instances**: instances of cells with a Verilog-A or Verilog view show their module parameters in the Inspector, and the bridge settings of Verilog blocks (see [6](#6-verilog-a-views) and [7](#7-verilog-views-and-mixed-signal-simulation)).

---

## 5. Symbol editor

![Symbol editor](screenshots/10_symbol_editor.png)

Symbol views open in the same editor, with a 5-unit grid. Its tools:

- `p` symbol pin (name and direction);
- `l` line, Shift+R rectangle, `o` circle, `t` text;
- labels: the instance name label, the cell name label and the parameters label (`[@instName]`, `[@params]`).

Editing works as in the schematic. **Check** reports duplicate pins and pins off the 10-unit schematic grid. Saving a symbol updates every open schematic that uses it.

---

## 6. Verilog-A views

![Verilog-A editor](screenshots/50_veriloga_editor.png)

A **veriloga** view holds a Verilog-A model of a cell (`veriloga.va`). ngspice simulates it through OpenVAF and OSDI; Xyce through an ADMS plugin.

**Create**

- **New Cell View**, type veriloga: a template amplifier module named after the cell, with `gain` and `rout` parameters, plus a symbol.
- **File > Import > Verilog-A File**: copies the file and the files it `include`s with relative paths, and makes a symbol.

**Editor**

- **Text:** syntax colouring and line numbers, Tab / Shift+Tab indent, auto-indent after `begin`, and Ctrl+G go to line.
- **Inspector:**
  - the module (choose one if the file has several);
  - whether the compiled model is up to date, and whether the symbol matches the ports;
  - the ports with their directions;
  - the parameters, with defaults and ranges (click one to jump to its line).
- **Compile** (F7) runs OpenVAF. Errors and warnings go to the Problems panel and are marked in the line-number margin; click one to go to the line.
- **Symbol from Module** regenerates the box symbol after the ports change.
- **File:** open the source in an external editor, show it in the folder.

**Simulation**

- With the default view list `schematic em_model veriloga verilog symbol`, a cell without a schematic (and without an EM model, see [EM model](#em-model-for-circuit-simulation)) is simulated from its Verilog-A view. A config can bind any cell or instance to it.
- ngspice netlists the instance as `N<name> <nets> <model>`, with `.model <model> <module> <parameters>` (one model per parameter set) and `pre_osdi <file>`. Ports are matched to the symbol pins by name.
- **Parameters** are set per instance in the Inspector or with `q`. An empty field keeps the module default (shown greyed). A value is a SPICE number (`1k`, `2.5m`, `1meg`; `m` is milli) or an expression of design variables.
- **Compilation.** The Analysis window compiles the model before a run, only when the source or a file in the view folder has changed. The compiled files go to `<workspace>/.icd_cache/osdi/` (ngspice) or `.icd_cache/xyce/` (Xyce).

![Verilog-A instance parameters](screenshots/51_veriloga_instance.png)

---

## 7. Verilog views and mixed-signal simulation

![Verilog editor](screenshots/52_verilog_editor.png)

A **verilog** view holds a digital block in Verilog (`verilog.v`). ngspice runs it in Icarus Verilog through the XSPICE `d_cosim` element, in step with the analog circuit.

**Create**

- **New Cell View**, type verilog: a template counter.
- **File > Import > Verilog File.**

The symbol has **one pin per bit**: a port `code[3:0]` gives the pins `code[3]` … `code[0]`. The editor works as for Verilog-A; **Compile** (F7) runs Icarus to check the code.

- **Parameters and port ranges.** The parameter list may repeat the keyword for every parameter (`#(parameter A = 2, parameter integer B = 3)`), with a type (`integer`, `signed`, …) and a range (`parameter [3:0] C = 4'd5`); `localparam` holds for the parameters after it. Port ranges are constant expressions of the default parameter values with `+ - * / %`, `**`, `<< >> <<< >>>`, parentheses, sized and based literals and `$clog2()`, in Verilog's precedence: `[(1<<(N/2))-1:0]`, `[$clog2(DEPTH)-1:0]`.
- **Files of the view.** Icarus compiles `verilog.v` and every other `.v`/`.sv` file of the view folder that no file of the folder `include`s; an included file is read where it is included (`-I <view folder>`). So a view may hold its modules in several files, either included or compiled beside `verilog.v`.

**Digital and analog nets**

- A net is **digital** when all its pins are digital (Verilog block pins, or the D pins of A2D/D2A cells) and it is not a pin of the schematic. It stays an XSPICE event node.
- Every other net is analog. A Verilog pin on an analog net gets a **bridge** automatically:
  - an input gets an A/D bridge: 1 above the threshold, 0 below;
  - an output gets a D/A bridge: an ideal source at the logic levels, ramping with the rise and fall times.
- **Bridge settings** are per instance, under MIXED-SIGNAL BRIDGES in the Inspector:

| Setting | Default | Meaning |
|---|---|---|
| `vlo` | 0 | logic 0 level (V) |
| `vhi` | the PDK supply (1.2 V on IHP, 1.8 V on SKY130) | logic 1 level (V) |
| `vth` | (vlo+vhi)/2 | input threshold (V) |
| `tr`, `tf` | 50p | output rise and fall times |
| `delay` | 1p | the `d_cosim` output delay |
| `idelay` | 1p | the input (A/D) bridge delay, from the threshold crossing to the Verilog side |

  Levels may be design variables (`vdd`). Every bridge parameter is written into the netlist, none is left to XSPICE's defaults: the A/D bridge's `rise_delay`/`fall_delay` (XSPICE default 1 ns, which would hold every input change back by 1 ns) come from `idelay`, the D/A bridge's `t_rise`/`t_fall` (XSPICE default 1 ns) from `tr`/`tf`, its `input_load` is written as 1e-12 (the XSPICE default, made explicit), and the `d_cosim` `delay` (XSPICE default 1 ns) from `delay`. With the defaults an input reaches the Verilog side 1 ps after its threshold crossing (`t_simfix.js`: 3 ps from the input crossing to the output crossing through a pass-through block with 1 ps edges, against 1.002 ns before).
- **A2D and D2A cells** in analogLib place a bridge explicitly, with their own threshold, hysteresis and delay (1p), or levels and edges. Their D pin may only meet digital pins; the netlister reports a D pin on an analog net.
- **Verilog parameters** are set per instance. They are fixed when Icarus compiles: a value is a number, or a design variable (its value is used).
- **Initial values.** Every block input starts unknown (X) and takes the analog side's value at time 0, after every block waits on its events, so a level present from t = 0 is an edge: a reset held low from the start is seen by `always @(posedge clk or negedge rst_n)` (X → 0), and a clock that starts high gives a rising edge at t = 0, as at the start of a mixed-signal simulator.

**How it runs**

- ngspice can host only one Icarus simulation. So ICDesigner writes a wrapper module, `icd_cosim.v`, that instantiates every Verilog block of the hierarchy (one per occurrence, with its parameters).
- One `d_cosim` element at the top of the netlist connects the wrapper to the blocks' digital nodes by their hierarchical names (`xsub.node`). The bridges stay in each block's subcircuit.
- The Analysis window compiles the design (cached in `.icd_cache/vvp/cosim`). It puts `icd_cosim.vvp`, `icd_cosim.v` and links to `libvvp.so` and `ivlng.vpi` in the run folder. The runs of a sweep that start together share one compile; a compile writes a file of its own and renames it into the cache when it is complete, so parallel runs and other windows never read a half-written cache entry.

![Bridge settings](screenshots/53_cosim_bridge_parameters.png)

**Example.** `tests/t_cosim.js` builds a tracking ADC on IHP:

- a Verilog counter drives an R-2R DAC through automatic D2A bridges;
- an IHP transistor comparator feeds back through an automatic A2D;
- the clock comes through the IHP inverter, and the reset through an A2D cell;
- a second Verilog block sits on a digital-only net and drives out through a D2A cell.

The loop settles to codes 6 and 7: the DAC toggles between 0.450 and 0.525 V, with an average of 0.4875 V, which equals vin.

![Co-simulation results](screenshots/54_ana_cosim.png)
![Co-simulation waveforms](screenshots/55_waveforms_cosim.png)

---

## 8. Config views (hierarchy editor)

![Config editor](screenshots/30_config_editor.png)

A **config** view chooses, for each cell or each instance, the view used in simulation. Simulate the config by choosing it as the view in the Analysis window.

- **Top cellview** and **view list**. The default list is `schematic em_model veriloga verilog symbol`: each cell instance uses the first of these views it has. `em_model` is the lumped model of a cell's EM result ([EM model](#em-model-for-circuit-simulation)). A config saved earlier keeps its own list.
- **Cell bindings**: one view for every instance of a cell (schematic, extracted layout, Verilog-A or Verilog).
- **Hierarchy**: every instance with the view it uses and why (instance binding, cell binding or view list), with an override per instance.
- **A cell bound to its layout** is simulated from the netlist extracted from the layout. **Layout extraction** chooses what is extracted:
  - **devices only**: Magic for SKY130, KLayout (`sg13g2.lvs`) for IHP;
  - **devices + parasitic capacitance (Magic)**: Magic with the PDK's own Magic tech file, on both PDKs.

  The layout pin names must be the symbol pin names. **extract now** tests the extraction and lists each warning of the extraction with its text in the output panel (the Analysis window's log does the same).
- **Inductor model** (IHP): the view of the cell an inductor is drawn in that each extracted PDK inductor (`inductor2`, `inductor3`) calls, default `em_model` ([EM model](#em-model-for-circuit-simulation)). The model's pins are mapped to the inductor's terminals by the cell's layout pins on them (the EM ports carry the same names), else by name: `la`, `lb`, `ct`/`lc`, `sub`. A layout with an inductor whose cell has no such view is refused, with the cell named and the way to create the model (EM panel > Create Model).
- **Black boxes** (IHP): sub-cells kept as calls of a view instead of being flattened, written `cell:view` or `lib/cell:view` (view default `em_model`), separated by spaces. Every port of the view needs a layout pin of the same name, except a substrate port (`sub`), which goes to the substrate net (the net of most NMOS bulk terminals). The extraction divides the black-box cell's own layout into conductors: pieces of metal joined by the cell's vias and contacts, with the connectivity of the LVS deck, except that the coil metal inside IND counts as metal. Wiring of the layout around a placement connects as follows:
  - wiring on a pin shape connects to that pin;
  - wiring anywhere on a conductor that carries exactly one pin connects to that pin;
  - wiring on a conductor without a pin stops the extraction, because the model has no terminal for it;
  - wiring on a conductor that carries several pins (the ends and the centre tap of a coil are one piece of metal), away from all their pin shapes, stops the extraction: land the wire on a pin shape or extend the pin. A net that already reaches one of these pins through its pin shape may also overlap the conductor elsewhere.

  Wiring on the black box's GatPoly, Activ or NWell, a via of the layout around that joins conductors of the black box with no metal of its own on it, and two placements whose content touches outside their pin shapes also stop the extraction. Each message names the cell, the placement (number, origin and orientation), the layer and the position in µm. With parasitic capacitance, Magic's layout holds only the pin shapes; wiring that reaches a pin through its conductor away from the pin shape is joined to the pin's node by a 1 mΩ resistor (`Ricd_bb…`). A black-box pin whose net has no device, no other black-box pin and no port or label is reported with a warning that names the cell, the placement, the pin and its position; its model terminal is then left unconnected in the netlist.
- **IHP with parasitic capacitance.**
  - **What is extracted:** the devices, the wiring capacitance to substrate and the coupling capacitance between nets, on the flattened layout (Magic with `ihp-sg13g2.magicrc`, Magic 8.3.693 or newer).
  - **What is not:** wiring resistance; device-local parasitics stay in the PDK model (the MOSFET models' default `pre_layout=1` estimate), and the extracted capacitors add the wiring on top.
  - **Ports:** every label of the top cell becomes a port of the extracted subcircuit, with its exact name; labels inside subcells do not name or join nets.
  - **Device cross-check:** KLayout also extracts the devices of the same GDS, and the two device lists are compared per model (count, and for MOSFETs the total W per L). A model found by one tool only, or a MOSFET width differing by more than 1 %, stops the extraction with an error that names the model and lists its devices on both sides (Magic: element and nets; KLayout: device, nets and position): use **devices only** for that layout. Example: Magic's tech file extracts a MOS capacitor (`sg13_moscap_n`) as a plain `sg13_lv_nmos`. Other count differences with the same width are warnings.
  - **Devices Magic does not extract:** the MOS varactor (`sg13_hv_svaricap`, which Magic writes as two Verilog-A half devices) is taken from KLayout's extraction with its drawn parameters and placed on Magic's nodes; the wiring capacitance around it stays. Each terminal is matched by position: a label put at a point of the terminal's metal (next to the terminal) is read back from Magic's extraction; a net with a top-cell label is also matched by that label. A net that the two tools connect differently (a via one tool does not accept) is a warning naming the Magic nodes and points.
  - **Inductors and black boxes:** the inductor PCells and the black-box cells are taken out of Magic's layout (Magic would short the ends of a coil, and the model holds the coil's own capacitance); their calls are placed on Magic's nodes in the same way.
  - **Dummy poly resistors:** a resistor body drawn on GatPoly without PolyRes is no device for the KLayout deck, but Magic extracts it as a shorted `rppd`. Such resistors (both ends on one net, more of them than KLayout finds) are left out, each with a warning that names it, its position and its net. Accepted way to draw a dummy poly resistor: plain GatPoly with its contacts and Metal1, without SalBlock, pSD, PolyRes and HeatRes; neither tool then extracts a device. A dummy that must be a device (an `rppd` with PolyRes) needs its schematic counterpart.
  - **Substrate:** without a substrate tap connected to a labelled net, Magic's substrate node `sub` stays local to the subcircuit; the log warns, because the bulk of the devices in the substrate then floats and the capacitance to substrate has no return path.
  - **Effect:** the IHP demo inverter (20 fF load) has tpHL 67.56 ps and tpLH 65.18 ps from the schematic and from **devices only**, and 68.96 ps and 66.62 ps with parasitic capacitance (+2.1 %, +2.2 %; `tests/t_config.js`).
- **MOSFET fingers** (IHP, both paths): the parallel fingers of a transistor are one device line with the finger count `ng` and the drain and source areas and perimeters of each net (the PDK model takes `as`/`ad` as given and does not scale them by `ng`). The drain capacitance of a 16-finger switch then equals the schematic's; before, the merged line without `ng` gave +35 %.
- **Warnings:** each warning of the extraction is listed with its text: ICDesigner's (cross-check, dummy resistors, substrate, black boxes) and Magic's own (its warning lines and extraction feedback).
- **Cached netlists.** Extraction results are kept in `<workspace>/.icd_cache/extract/<lib>/<cell>/<view>_<none|c>/` and reused while the layout, its devices, the extraction settings and the model views of its inductors and black boxes are unchanged; a cache written by an older extraction recipe is extracted again.

![Config simulated from the extracted layout](screenshots/31_ana_config_extracted_layout.png)

---

## 9. Analysis window (ANA)

![Analysis window after a corner run](screenshots/16_ana_corners_results.png)

Open it from the schematic toolbar, the Library Manager (cell menu **Analysis (ANA)…** or Details) or the editor's Tools menu. Its setup is saved per cell in a state view (a view of type `ana`; the default one is `anastate`): Session > Save State (Ctrl+S), at the start of every run, and on closing when asked. Every save writes the state view that is loaded, which the title bar names (`state anastate_b`); a named state opened from the Library Manager or with Session > Load State… is saved into itself, and Session > Save State As… writes another view and makes it the loaded one.

From top to bottom the window holds the title bar with the menus and the **Run** button, the **run bar**, the **run map** (with two or more runs), the **setup panel** (left) beside the **list of chosen analyses** and the **outputs table** (right), the **bottom panel** with the Log, Netlist and Results tabs, and the status bar. Splitters resize the setup panel and the bottom panel; in a small window these two give up space first.

### Title bar and menus

- **Run** (F5) netlists and runs; during a run it turns into **Stop** (Esc). Beside it: **Plot Outputs**, **Open Schematic** and **Save State**.
- The title shows the library, cell and view, the simulator and the PDK.

| Menu | Entries |
|---|---|
| Session | Save State (Ctrl+S, into the loaded state view), Save State As…, Load State…, Reload State, Reset to Defaults, Open Simulation Folder, Close |
| Setup | Simulator Options… (`.options` text, Parallel runs, ngspice threads per run, run time limit, extra `.include` files, ngspice control lines before and after the analyses), Reset Model Libraries |
| Analyses | **Choose…** (the Choose Analyses dialog), then the chosen analyses, each with a check mark when it is enabled; an entry opens the dialog on that analysis |
| Variables | Copy from Cellview, Add Variable… |
| Outputs | Add Expression…, Add Signals from the Schematic…, the measurement templates, Delete All Outputs |
| Simulation | Netlist and Run (F5), Stop, Netlist (show) |
| Results | Plot Outputs, Annotate DC Operating Point, Results Table, Export Results CSV…, Open Waveform Viewer |

### Run bar and run map

![Analysis window during a corner run: progress and run map](screenshots/58_ana_running.png)

- **Simulator switch** (ngspice, Xyce, VACASK): the simulator of the next run (see [10](#10-simulators-ngspice-xyce-and-vacask)). A simulator that is not installed carries a warning sign and cannot be chosen; its path is set in the Library Manager under Tools > Settings. The switch is locked during a run.
- **Run-matrix pill**: corners × temperatures × sweep values and the number of runs, for example `3 corners × 3 temps = 9 runs`, or `1 run · nominal`. Factors of 1 are left out. A click lists the runs (the first 40).
- **Analysis pills**: one per chosen and enabled analysis with its range (`tran 20n`, `ac 1M–100G`, `sp vs VG DC @2.4G`). An enabled analysis that cannot run carries a warning sign and is counted in an **n incomplete** pill (see [Analyses](#analyses)); without any, a **no analysis** pill.
- **Run state** (right end):
  - before the first run: `ready` and the F5 key;
  - during a run: a progress bar of the finished runs, `running d/n` (with the number of runs active in parallel), the elapsed time and the Esc key;
  - after a run: `k/n ok`, `specs p/t pass` and the total run time. The tooltip of the specs pill lists every failing output with its worst value and the run it occurs in.
- **Spec rule.** An output passes only when its spec passes in every run; a failed run fails every spec. The specs pill counts the outputs that have a valid spec.
- **Run map** (row RUNS under the run bar, for 2 to 200 runs): one cell per run. The cell shows the run's state by colour and glyph: queued (empty), running (dot), ok (check mark), failed (cross), not run because the run was stopped (dash). Its tooltip gives the run label, the state, the duration and the error. A click or right-click on a cell offers **Plot <run>**, **Open Run Folder** and **Show Its Log Lines** (the Log tab, filtered to that run).

### Setup panel

The SETUP header has **Collapse all sections** and **Expand all sections**. A click on a section header collapses or expands that section; the state is remembered.

- **DESIGN**: library, cell and **View** (a schematic or a config view of the cell), and the **Open schematic** link.
- **CONDITIONS** (the badge gives the number of runs):
  - **Temperatures** (°C) are chips; × removes one. The add field takes one or several values separated by spaces (`-40 27 125`); Enter adds them, and a value that is not a number is refused. Without a temperature the runs use 27 °C.
  - **Corners** are toggle chips: SKY130 `tt ff ss sf fs tt_mm`; IHP `tt ff ss sf fs`, which set the MOS, RES, CAP, HBT and DIO sections together. **All** and **None** select every corner or none. Without a corner the model sections below are used as they are.
- **MODEL LIBRARIES** (badge: included / all): the PDK model files. A switch includes or leaves out each file, and the select sets its library section. When every selected corner sets the section of a file, a **corner** pill shows those sections instead of the select; the select applies again when no corner is selected. Setup > Reset Model Libraries restores the list.
- **PARAMETRIC SWEEP**: one **Variable** over **Values**, given as a list (`1.6 1.8 2.0`) or as `start:step:stop` (`0:0.1:1`, at most 500 values). A preview under the fields shows the number of values and their range while typing. It warns when the variable is not a design variable (it is set as a parameter anyway), when the values give no run, and when a value is not a number.
- **DESIGN VARIABLES** (pinned below the other sections, with its own scroll area; the badge gives the count):
  - **Copy from cellview** (sync button) collects the variables used in the parameters of the whole hierarchy, Verilog-A and Verilog instance parameters included. `vdd` gets the PDK supply.
  - **Add variable** (+) adds one by hand; × deletes one. Names and values are edited in place.
  - A variable without a value is marked and counted in an **n empty** pill: it netlists as an empty `.param`.

### Analyses

![Choose Analyses dialog on S-parameters, as Run asks for the ports](screenshots/64_ana_choose_sp_ports.png)

The ANALYSES section lists the **chosen analyses**, one row each: the on/off switch, the name, the arguments on one line (the tooltip gives the full text), a warning pill when the analysis cannot run (the tooltip gives the reason), **Set up** (pencil) and **Remove** (×). The header holds **Choose…** and the badges **n enabled** and **n incomplete**. A new state lists the DC operating point and the transient.

- **Rows:** double-click or Enter opens the setup; Space switches the analysis on or off; Delete removes it; ↑ and ↓ move between the rows.
- **Remove** takes the analysis out of the list and switches it off; its settings are kept for the next time it is chosen.
- **What runs:** only an analysis that is in the list and enabled. A state saved before the list existed lists the analyses that were enabled.
- **Empty list:** a short note with **Choose…**.

**Choose Analyses dialog.** One dialog chooses the analyses and sets them up. It opens from **Choose…**, from the pencil, Enter or a double-click on a row, and from the Analyses menu.

- **Types (left):** the ten analysis types under the headings DC, Time domain, Small signal, and RF and noise; exactly one is selected. A check mark marks a type in the list, a dot a type edited in this dialog. A type the selected simulator does not run is dimmed, with the reason in its tooltip; it can still be selected and set up, and its form shows the issue. ↑, ↓, Home and End move the selection; Tab moves into the form.
- **Form (right):** the one-line description of the type, **Enabled**, and its fields. A field that does not apply to the current values is hidden and appears as soon as it does: the outer-sweep fields of the DC sweep once an outer source is chosen, the sweep fields once the sweep variable is not the frequency. A value typed in a hidden field is kept.
- **Selects** list the design's elements: the independent sources, the ports as `P1 (1)` (instance and port number), the analogLib resistors and the design variables. A stored value that is no longer in the design stays selected and reads `VG (not in the schematic)`.
- **Checks:** required fields carry a `*`. The line under the form gives the issue of the current values, or *Complete: it runs with ngspice*. A long form scrolls inside the dialog.
- **Drafts:** each type keeps its own values while the dialog is open, so switching between types loses nothing.
- **Buttons:** **OK** (or Enter in a field) puts the shown type and every edited type into the list and closes; **Apply** puts the shown type into the list and keeps the dialog open; **Cancel** (or Esc) discards every change. Choose… opens the dialog on the first type that is not in the list; a type chosen for the first time starts enabled.

**Analyses and their fields** (`*`: required)

| Analysis | Group | Fields | Simulators |
|---|---|---|---|
| DC operating point | DC | Annotate the schematic | ngspice, Xyce, VACASK |
| DC sweep | DC | Sweep `*` (a source of the top schematic, or temperature), start, stop, step; Outer sweep (a second source or temperature), outer start, stop, step | ngspice, Xyce, VACASK; outer sweep ngspice only |
| Transfer function | DC | output node, reference node (empty: ground), input source `*` | ngspice |
| Sensitivity | DC | output node, reference node, Analysis: DC, or AC over frequency (dec/oct/lin, points, start and stop frequency) | ngspice |
| Transient | Time domain | stop time, step (print; empty: stop/1000), start (save after), maximum step, use initial conditions (uic); Noise fmax, fmin, seed and LTE floor (transient noise, VACASK only, see [10](#10-simulators-ngspice-xyce-and-vacask)) | ngspice, Xyce, VACASK |
| AC | Small signal | sweep variable and its fields (below); the input source needs an AC magnitude | ngspice, Xyce, VACASK; other sweep variables ngspice only |
| Pole-zero | Small signal | input node + `*` and −, output node + `*` and − (empty −: ground), transfer function (voltage gain `vol`, transimpedance `cur`), find (poles and zeros, poles, zeros) | ngspice |
| Noise | RF and noise | output node, reference node, input source `*`, sweep variable and its fields | ngspice, Xyce, VACASK; other sweep variables ngspice only |
| Noise figure | RF and noise | output node, reference node, input source `*`, source resistor `*` (not with a port as the input), load resistor (its noise is left out), source noise temperature (simulation temperature or 290 K), sweep variable and its fields | ngspice |
| S-parameters | RF and noise | input port, output port (`*` with noise), Noise (NF, NFmin, Rn, sopt), sweep variable and its fields | ngspice |

**Sweep variable** (AC, Noise, Noise figure, S-parameters)

- **frequency:** dec, oct or lin; points (per decade, per octave, or in total); start and stop frequency.
- **source DC value**, **design variable** or **temperature:** the analysis runs at one **Frequency**, once per value of the swept quantity. The values are start, stop and step (stop included; the step may be negative when it leads from start to stop) or a list (`0.4 0.5 0.6`, which replaces start, stop and step); at most 1000 values.
- **Restored afterwards:** the swept quantity gets its netlisted value back after the sweep, so the analyses after it see the circuit as netlisted. A source sweep sets the source with `alter`, a design-variable sweep the parameter with `alterparam` and `reset` (the model files are not read again), a temperature sweep `option temp`.
- **Result:** one plot against the swept quantity, whose scale is named after it: the source name in lower case (`vg`, in V; a current source in A), the variable name (no unit), or `temp` (°C). `frequency` remains a vector of the plot.
- The sweep variables other than the frequency are ngspice only.

**Noise figure (nf).** The noise figure is computed from ngspice's noise analysis and its per-device contributions; output node and input source are those of a noise analysis.

- **Source resistor method:** the input source's series resistor, an analogLib resistor of the top schematic, is the source: F = (N_tot − N_load) / N_Rs, with N_Rs that resistor's own noise at the output.
- **Port method:** an RF port as the input source; its z0 is the source resistance. ngspice's port is noiseless, so its noise 4kT·z0·|H|² is added: F = (N_tot − N_load + N_s) / N_s.
- **AC magnitude:** the noise input source needs one (for example 1); ngspice aborts the noise analysis without it.
- **Load resistor** (optional): an analogLib resistor at the output whose noise is left out of F, as the load of a 50 Ω measurement is.
- **Source noise temperature:** ngspice refers the source noise to the **simulation temperature** (27 °C = 300.15 K by default). **290 K (standard)** refers it to T0 = 290 K: F290 = 1 + (F − 1)·T/290; the added noise stays the same.

**S-parameters (sp).** ngspice's `sp` analysis between all RF ports of the top schematic gives S, Y and Z by the ports' own numbers. With **Noise** on, it also gives, from the input port to the output port:

- **nf:** the noise figure (dB) with the input port's z0 as the source;
- **nfmin:** the minimum noise figure (dB), reached with the optimum source;
- **rn:** the equivalent noise resistance (Ω): how fast F rises when the source moves away from the optimum;
- **sopt:** the optimum source reflection coefficient Γopt (complex, referred to z0).

With linear noise factors (F = 10^(NF/10)), a source of reflection coefficient Γs gives F = Fmin + 4·(Rn/Z0)·|Γs − Γopt|² / ((1 − |Γs|²)·|1 + Γopt|²). For the port's own source, Γs = 0:

**F = Fmin + 4·(Rn/Z0)·|Γopt|² / |1 + Γopt|²**

`tests/nf_check.js` checks this relation within 0.01 dB. Like the noise figure at the simulation temperature, sp's nf refers the source noise to the simulation temperature, not to 290 K. ngspice takes port 1 as the noise input and port 2 as the output: the deck numbers the chosen input port 1 and the output port 2, and the results are renamed back to the designer's numbers. Choosing the output port as the input gives the noise of the reverse direction.

**Result vectors**

| Analysis | Result | Vectors |
|---|---|---|
| Noise figure | `nf` (plot *Noise Figure*) | the scale (frequency or the swept quantity); `nf` (dB); `nfactor` (linear F); `onoise` (output noise density of the source and the circuit, the load left out, V/√Hz); `inoise` (onoise/gain, at the input source); `gain` (\|H\| from the input source to the output); `onoise_src` (the source's part of onoise); `onoise_load` (the load's density, left out); `tkelvin` (the temperature of each point, K) |
| S-parameters | `sp` | `s_i_j`, `y_i_j`, `z_i_j` (complex, by the designer's port numbers); with noise `nf`, `nfmin` (dB), `rn` (Ω), `sopt` (complex) and `cy_i_j` (the noise correlation matrix, without a unit) |
| Transfer function | `tf` (one point) | `transfer_function` (output/input), `input_impedance` (at the source, Ω), `output_impedance` (at the output, Ω) |
| Pole-zero | `pz` (one point, complex) | `pole_1`, `pole_2`, …, `zero_1`, … in rad/s |
| Sensitivity | `sens` | `v(<element>)` and `v(<element>:<parameter>)`, the derivative of the output by the element's value or parameter, for example `v(r1)`; one point at DC, against frequency with AC |
| AC, Noise against a sweep | `ac`, `noise` | the vectors of the frequency sweep, against the swept quantity |

Example expressions: `transfer_function` and `output_impedance`; `real(pole_1)/6.2832` (the real part of the first pole, in Hz); `ymin(nfmin)` and `xmin(nfmin)` (the lowest NFmin and the swept value where it occurs); `db20(s_2_1)`; `mag(sopt)`; `value(nf, 2.4g)`.

**Asking at Run.** Before anything is netlisted, Run (F5) looks for an analysis in the list that is enabled, runs with the selected simulator and has a required field unset. It opens the Choose Analyses dialog on that analysis, with a message on top that says what is missing (*S-parameters: choose the input port and the output port*) and the missing fields marked.

- **OK** with the fields set continues the run; the next incomplete analysis is asked in turn, in the order of the list. OK with a field still unset keeps the dialog open.
- **Cancel** stops the run before any simulator starts; the Log says why (*run cancelled, no simulator started: …*).
- **Fields asked for:** the S-parameter ports (with noise, or when one of them is chosen), the swept source of the DC sweep, the input source of Noise, Noise figure and Transfer function, the source resistor of a noise figure with a voltage source as the input, the swept source or design variable of a sweep, and the nodes of Pole-zero.
- **When the design cannot supply a value,** no form opens: a message box says what to do. For the S-parameters with fewer than two ports it reads *Place a port (analogLib port) at the input and one at the output of the testbench, number them 1 and 2*, with the choices **Run without S-parameters** (the other analyses run) and **Cancel**.
- **Other issues** (an analysis the selected simulator does not run, a port that is no longer in the schematic, a sweep without values) keep their warning in the list; the analysis is skipped and the Log names it (*S-parameters is not run: …*).

**Worked example: NFmin against the gate voltage of an LNA.** The demo testbench `demo_ihp lna_tb` is a common-source stage with an IHP `sg13_lv_nmos`: port P1 (number 1, 50 Ω, AC magnitude 1) at the input through a DC block, port P2 (number 2, 50 Ω) at the output, ideal inductors as gate and drain feeds, VG = `vgs` and VDD = `vdd` = 1.2 V.

![LNA testbench lna_tb with the ports P1 and P2](screenshots/65_lna_testbench.png)

1. Place two `port` instances in the testbench, one at the input and one at the output, and number them 1 and 2.
2. In the Analysis window, **Choose…** › **S-parameters**: Noise on, Input port `P1 (1)`, Output port `P2 (2)`, Sweep variable *source DC value*, Frequency `2.4g`, Swept source `VG`, start `0.4`, stop `1.2`, step `0.025` (33 points). OK.
3. Add the outputs `nfmin` and `db20(s_2_1)` (waveforms against VG) and `ymin(nfmin)` and `xmin(nfmin)` (numbers).
4. Run. With the ports left unset in step 2, Run asks for them (figure at the top of this section).

Result (ngspice-47, IHP tt models, 27 °C): `ymin(nfmin)` = 0.0707 dB at `xmin(nfmin)` = 0.925 V; at that bias `value(db20(s_2_1), xmin(nfmin))` = 3.60 dB and `value(rn, xmin(nfmin))` = 63.2 Ω. The NF at 50 Ω (`nf`) is 3.55 dB there; its lowest value, 3.48 dB, equals that of a Noise figure analysis with P1 as the input source, swept the same way, which finds it at VG = 1.025 V (`tests/t_ananf.js`, `tests/nf_check.js`).

![Analysis window after the NFmin sweep](screenshots/66_ana_nfmin_sweep.png)

![nfmin, the NF at 50 Ω and db20(s_2_1) against VG, cursor A at 0.925 V](screenshots/67_wave_nfmin.png)

> **Caveat on the numbers.** They come from a bare PDK transistor model without gate resistance and without layout parasitics (gate and source routing, pad and ESD capacitance), with ideal inductors. A real device and layout reach an NFmin far above 0.07 dB. Use the example to compare bias points and sizes, not as an achievable noise figure.

### Outputs

An output has a **name**, an **expression**, an **analysis** (`auto`, or one of `tran`, `dc`, `ac`, `noise`, `nf`, `sp`, `tf`, `pz`, `sens`, `op`), a **spec** and a **Plot** switch. With `auto`, the output uses the first of tran, ac, dc, noise, nf, sp, tf, sens, pz and op whose results hold every signal of the expression and every bare vector name it uses (`nfmin`, `s_2_1`; design variables do not count). One-point results (op, tf, pz, DC sensitivity) give numbers; a complex one gives its real part unless the expression takes `real`, `imag` or `mag` itself.

The OUTPUTS header shows the number of outputs and has these buttons:

- **Plot the selected outputs** (with a selection);
- **All n runs** (after a run of several runs): opens the Results tab;
- **Add signals from the schematic**: nets as `v(net)`, voltage sources as `i(V…)`, and **nets inside cells** (one instance path per line, `dut/tp` or `dut/x1/n3`) as the netlist's hierarchical node, `v(xdut.tp)` (ngspice saves the nodes of subcircuits too);
- **Add a measurement**: the templates Delay (in → out, 50%), Gain in dB (AC), Bandwidth −3 dB (AC), Unity-gain frequency (AC), Phase margin (AC) and Supply power (tran), also in the Outputs menu;
- **Add expression** (+).

| Column | Content |
|---|---|
| grip | drag to reorder the outputs; the order is the order of the strips in the waveform viewer |
| Plot (eye) | on: a waveform output is plotted in the waveform viewer after a run |
| Type | known after a run: `wave` (a waveform), `scalar` (a number), `op` (a value of the operating point), `error` (the expression failed; the message is in the tooltip), `n/a` (no analysis of the run holds the signals) |
| Name, Expression, Analysis, Spec | edited in place; a changed expression or analysis is evaluated again on the existing results, without a new run |
| Value, Pass | one run: the value and the result of the spec (pass, fail, n/a) |
| Min, Max, Pass | several runs: minimum and maximum over the successful runs, and the runs that meet the spec out of all runs (`7/9`) |
| run columns | several runs: one column per run, as many as fit beside the other columns (at most 6), each value with a pass or fail mark; **+k runs →** opens the Results tab |

- **Signals:** `v(net)`, `v(a,b)`, `i(V0)` (the current of a source). Design variables can be used by name (`vdd/2`).
- **Specs:** `< 1n`, `> 60`, or a range `40 60` (lower, upper). The field is checked while typing: an invalid spec is outlined, its tooltip says why, and its Pass cell shows `spec?`.
- **Selection:** a click on the grip or the Type cell selects an output; Ctrl+click adds or removes one. Right-click on a row: Plot <name>, Plot Selected Outputs (n), Move Up, Move Down, Delete.

**Expression functions** (also in the waveform viewer's calculator):

| Group | Functions |
|---|---|
| Signals | `v(node)`, `v(a, b)`, `i(source)`, `vdb(node)` (dB20), `vp(node)` (phase in degrees) |
| AC | `db20`, `db`, `db10`, `mag`, `abs`, `ph` / `phase`, `real`, `imag` |
| Math | `sqrt`, `log10`, `ln`, `exp`, `min`, `max`, `deriv`, `integ` |
| Window | `clip(w, x1, x2)` |
| Values | `ymax`, `ymin`, `xmax`, `xmin`, `pp`, `average` / `avg`, `rms`, `value(w, x)`, `initial`, `final` |
| Timing | `cross(w, level, n, "rise"\|"fall"\|"either")`, `risetime(w, lo, hi)`, `falltime(w, hi, lo)`, `slewrate`, `frequency` (average frequency), `overshoot`, `settling(w, tol%)` |
| Per cycle | `freq(w, "rise"\|"fall", level)` (Hz), `period(w, "rise"\|"fall", level)` (s), `duty(w, level)` (%): waveforms against time, one point per cycle |
| Frequency response | `bw(w, dB)`, `ugf`, `pm`, `gm` |
| X-Y | `yvsy(y, x)`: y against x over the same sweep (see [X-Y graphs](#x-y-graphs)) |

Example: `cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")`. An output such as `yvsy(v(out), v(in))` is a waveform output and is plotted in an X-Y graph.

`average(w)` and `rms(w)` integrate over the whole waveform with the trapezoidal rule (for `rms`, applied to y²); `clip(w, x1, x2)` restricts them to a window. Of a one-point waveform they return its value and its magnitude.

**Frequency, period and duty cycle.** A cycle lies between two consecutive crossings of a level in the chosen direction (default `"rise"`); the level defaults to the middle between the maximum and the minimum of the waveform.

- `freq(w)`, `period(w)` and `duty(w)` return waveforms with one point per cycle, placed at the middle of the cycle: 1/T, T, and the time from the rising to the falling crossing divided by T, in %. `duty` always measures from rising crossings. In the waveform viewer they plot in the graph of `w` (for example frequency against time in the Transient graph), and `average(freq(w))` is the mean of the cycle frequencies. With fewer than two crossings they report an error.
- `frequency(w)` is the average frequency as a number: (N − 1)/(t_N − t_1) over the N rising crossings of the middle level; NaN with fewer than two.
- States saved by earlier versions, in which `freq(w)` and `period(w)` were numbers, are converted when they are loaded: `freq(w)` becomes `frequency(w)` and `period(w)` becomes `1/frequency(w)`, so their values and specs stay the same. The state is written in the new form at the next save.

### Running

- **Run** (F5) first asks for the required fields the analyses leave unset (see [Asking at Run](#analyses)), saves the state, then runs every combination of corner × temperature × sweep value, several in parallel (Setup > Simulator Options > Parallel runs, default 4). The bottom panel shows the Log while the runs proceed.
- **Simulator Options** also hold:
  - **ngspice threads per run**: ngspice's OpenMP threads (`set num_threads` in the deck, before the analyses; the installed `spinit` sets 8, which the environment alone does not override). Empty (the default): 1 thread per run when several runs go in parallel, and ngspice's own setting (the `spinit`'s) for a single run. A number sets it for every run. When the deck sets a thread count, the simulator process also gets `OMP_NUM_THREADS` and `OMP_WAIT_POLICY=passive`, so waiting threads sleep instead of spinning. Measured on 16 cores (`t_simfix.js`, 20 IHP inverters, four runs): four in parallel with the default use 1.06 times the CPU time of four sequential one-thread runs in 0.29 times the wall time; with 4 threads each (cores divided by runs) 2.2 times the CPU for about the same wall time;
  - **Run time limit (s)**: empty (the default) means no limit, a run goes on until it ends or is stopped; a number stops each simulator process after that many seconds (the run fails with *timeout* and the Log says why);
  - **Control lines before the analyses** (`set`, `option`, `alter`, … in the `.control` block before `op`, `dc`, `ac`, `noise` and `tran`) and **control lines after the analyses** (`meas`, `print`, `write`, …). States saved before this change keep their control lines after the analyses. Both are ngspice commands: Xyce and VACASK ignore them with a warning.
- **The design is fixed for a campaign.** A campaign of several runs notes the files of every cellview its netlist reads (schematics, symbols, Verilog and Verilog-A views) when it starts. If one of them changes while runs are queued (a schematic saved, a cell rebuilt by a script), the campaign stops before the next run is netlisted and the Log names the cell (*fx sub schematic changed …: the campaign stops so that no run mixes two states of the design*); the runs done so far keep their results, the others are marked as not run. Run again for the rest.
- After the runs, the outputs are evaluated and the outputs table and the Results tab are filled. The outputs with Plot on are plotted in the waveform viewer, and the DC operating point is annotated on the schematic when the operating point is enabled with *Annotate the schematic*.
- After a run of several runs that all succeed, the bottom panel switches to the Results tab; a failed run or a stop keeps the Log in front.
- **Stop** (or Esc) kills the running simulator processes; the runs that had not started are marked as not run in the run map.
- **Runs** go to `<workspace>/simulation/<lib>/<cell>/<view>/<run>/`. Each run folder is named after its corner, temperature and sweep value (`nominal` when there are none). It holds the netlists, the log and the raw files.
- **Simulation > Netlist (show)** shows the netlist of the first run in the Netlist tab, without running.

### Bottom panel

![Log tab with the Errors filter after a sweep with one failing run](screenshots/59_ana_log_errors.png)

- **LOG**: the messages of the netlister, the compilers and the simulator. A single run shows every simulator line; several runs show only the lines with *error*, *warning*, *abort* or *fail*, each tagged with its run label. The tab badge gives the number of error lines (red), else the number of warning lines. Tools:
  - **All**, **Warnings**, **Errors**, each with its line count;
  - **Filter**: shows the lines that contain the text (case-insensitive; Esc clears it) and the number of lines shown;
  - **Auto-scroll** to new lines, **Copy** the shown lines, **Clear**.
- **NETLIST**: the netlist of the first run (with Xyce every deck, each under a header), with line numbers and colours for comments, directives, element names, continuation lines and control lines. Tools: the line count, **Copy**, and **Open the run folder**.
- **RESULTS**, the results matrix (the badge gives the number of runs): one row per run with its label, its status (ok, or the error: `netlist`, `timeout`, `no tran results`, `exit n`), one column per output, and the run folder (a click opens it).
  - The header row and the Run column stay in view when the table scrolls.
  - **Min**, **Max** and **Mean** of every output over the successful runs are pinned at the bottom.
  - **Worst case:** for an output with a spec, the run with the smallest margin to the limit is marked `worst`. A value that fails its spec is marked with a cross.
  - **Range bars:** with three or more numeric values, a bar in each cell shows where the value lies between the minimum and the maximum.
  - **Sorting:** a click on an output's header sorts ascending, then descending, then back to the run order (**Run order** also restores it). Runs without a number stay at the end.
  - **Selection:** a click selects a run, Ctrl+click adds or removes one; **Plot the selected runs** plots them. Right-click on a row: Plot This Run, Plot Selected Runs (n), Open Folder, Show Its Log Lines.
  - **CSV** exports runs × outputs: label, status and the values at full precision (waveform outputs stay empty).

The status bar shows the state (`ready`, `running d/n`, `k/n ok`), the elapsed time during a run, the last message, the PDK and the path of the simulator (`NOT FOUND` when it is missing).

---

## 10. Simulators: ngspice, Xyce and VACASK

**ngspice** (default):

- one deck per run, with all analyses in its `.control` block;
- the PDK's `.spiceinit` (SKY130: `ngbehavior=hsa`; IHP: the OSDI models PSP 103, R3 and MOSVAR);
- Verilog-A through OSDI, and Verilog blocks through Icarus.

**Analyses by simulator.** An analysis that the selected simulator does not run stays in the list with a warning and is skipped (see [Analyses](#analyses)).

| Analysis | ngspice | Xyce | VACASK |
|---|---|---|---|
| DC operating point, Transient | yes | yes | yes (with transient noise) |
| DC sweep | yes, with an outer source | yes, one source | yes, one source |
| AC, Noise against frequency | yes | yes | yes |
| AC, Noise against a source, a design variable or the temperature | yes | no | no |
| Transfer function, Pole-zero, Sensitivity | yes | no | no |
| Noise figure, S-parameters | yes | no | no |

**Xyce**: choose **Xyce** in the simulator switch of the Analysis window's run bar.

![Xyce run](screenshots/56_ana_xyce.png)

- **IHP** uses the PDK's Xyce model library (`libs.tech/xyce/models`, with the same corner sections). The IHP Verilog-A models (PSP 103, R3, MOSVAR) are Xyce plugins, built by the installer for the installed Xyce into `~/eda/tools/xyce/plugins/ihp-sg13g2`.
- **Runs.** Xyce runs one analysis per netlist: each enabled analysis is its own deck (`op.cir`, `tran.cir`, …) and raw file. Outputs, corners, sweeps and annotation work as with ngspice. The Log tab shows Xyce's errors and warnings; everything is in `xyce.log`.
- **Verilog-A views** are compiled by ADMS (`buildxyceplugin`) into a plugin and netlisted as `Y<module>` devices. Parameters declared `(* type="instance" *)` go on the instance line, the others on the `.model` line.
- **Not supported with Xyce:** Verilog blocks and A2D/D2A cells (Xyce has no Verilog co-simulation), and the ngspice control lines. The netlister reports them.

**Agreement on IHP:**

| Test | ngspice | Xyce |
|---|---|---|
| Inverter tpHL / tpLH | 67.56 / 65.18 ps | 67.71 / 65.16 ps |
| RC low-pass −3 dB | 158.78 MHz | 158.78 MHz |

**VACASK** ([VACASK](https://codeberg.org/arpadbuermen/VACASK), `~/eda/tools/vacask`, installed by `install_dependencies.sh`): choose **VACASK** in the simulator switch of the Analysis window's run bar. It is the simulator for **vaLib** and for circuit-tied Verilog-A models in general, with **transient noise**.

![VACASK run of a PLL built from vaLib blocks](screenshots/70_ana_vacask_valib.png)

![Its result in the waveform viewer (ngspice-style names)](screenshots/71_wave_vacask_valib.png)

- **What it simulates:** analogLib (all cells but the A2D/D2A bridges), vaLib, your own Verilog-A views, schematic hierarchy, and **IHP SG13G2 devices and standard cells** (MOSFETs LV/HV, `rsil`/`rppd`/`rhigh`, `cap_cmim`, `npn13G2`, `sg13g2_stdcell`), so vaLib blocks and transistor circuits simulate together. SKY130 devices and standard cells, layouts bound in a config and Verilog blocks are netlist errors with VACASK (simulate those with ngspice or Xyce).
- **IHP models:** the PDK's VACASK models (`libs.tech/vacask`, converted from its ngspice models by VACASK's `sg13g2tovc`: the same subcircuits, pins and corner sections). The deck includes `sg13g2_vacask_common.lib` and, for every model file of the run, the file of the same name with the corner's section; the PDK's `.vacaskrc.toml` (include and OSDI paths) is copied into the run folder and `PDK_ROOT`/`PDK` are set. Corners work as with ngspice.
- **Netlist:** VACASK's own netlist syntax (`input.sim` in the run folder, shown in the Netlist tab). Numbers are written plain (in VACASK `M` is mega and `g` is not giga). Design variables become circuit variables, so a DC sweep over a source whose value is a design variable sweeps that variable.
- **Verilog-A:** VACASK compiles each view's source with its own OpenVAF-Reloaded; the sources are staged in the run folder as `va/<module>/<module>.va`. Its Verilog-A is stateless: no variables kept between time steps, no `@(cross)`/`@(timer)`, `transition()` or `$rdist_normal` (keep state on circuit nodes, as vaLib does). `analysis("static")`, `ddt`, `idt`, `$bound_step`, `white_noise` and `flicker_noise` work. Parameters not marked `(* type="instance" *)` go on the `model` line.
- **Transient noise:** the Transient dialog's **Noise fmax** (with fmin and seed) turns on VACASK's transient noise (SDE mode): every device's noise sources (resistors, vaLib cells, your `white_noise()`) inject noise up to fmax, and the time step is limited to 1/(2·fmax). Empty: off. **Noise LTE floor** sets VACASK's `tran_noiselte` (default 1): a floor of the time-step error tolerance as a multiple of the noise in each unknown, so that the noise does not drive the step down. An LC oscillator can stop at t ≈ 0 with *Timestep too small* at the default; a floor of 100 lets it run, with longer steps and less accurate noise (check the result against a run with a smaller fixed step).
- **IHP varactor:** `sg13_hv_svaricap` runs through the shim described in [3](#3-reference-libraries-and-devices), which works around two defects of the PDK model (a node voltage in a parameter expression, and the flicker-noise exponent of the substrate diode in transient noise): its C(V) in VACASK equals ngspice's (`tests/t_vacask_varactor.js`: 2×10⁻¹⁵ in C, 5×10⁻⁷ in Q, well 0 to 1.2 V at 2.4 GHz), and a transient-noise run completes.
- **Diodes in transient noise:** VACASK 0.3.4's compiled SPICE diode (`sp_diode`) stops every transient-noise run with *Flicker noise exponent out of range*: its sidewall flicker source sits inside `if ($param_given(rsw))`, so without `rsw` its exponent is never evaluated. A deck with transient noise therefore uses `icd_sp_diode` for every `sp_diode` model: VACASK's own `diode.va` from its installation (`src/vacask/devices/spice`) with that source evaluated in every case and weighted 0 without `rsw`, embedded in the deck and compiled by VACASK. This covers the analogLib `diode`, the varactor's substrate diode and the PDK's diode models (`diodes.lib`, `sg13g2_esd.lib`, `sg13g2_dschottky_nbl1_mod.lib`, embedded as copies with `icd_sp_diode`, together with `cornerDIO.lib`). DC, AC and noise are those of the original model (`tests/t_vacask_varactor.js`: identical operating point and AC capacitance with and without the substitution). Without VACASK's source tree a transient-noise deck with a diode stops with a message. A diode with a large series resistance can still stop a run with a high Noise fmax at *Timestep too small* (the PDK's `dantenna` at 100 GHz; it runs at 1 GHz): that is step control, see Noise LTE floor.
- **Results:** VACASK's raw files are rewritten in ngspice's form (`v(node)`, `i(source)`, ngspice plot names; noise in V/√Hz with `v(onoise_total)`), so outputs, the waveform viewer and the annotation work unchanged. Its log is `vacask.log`.
- **Initial conditions:** with *uic*, the `ic` of top-level capacitors is applied.

**Agreement with ngspice** (analogLib, `tests/t_vacask.js`): divider and DC sweep exact; controlled sources exact; RC −3 dB 158.778 MHz in both (2×10⁻⁶); RC step 2.0004/2.0005 ns; diode 640.12 mV (2×10⁻⁶); sine/PWL/switch within 10⁻⁵; resistor noise density and integrated noise within 7×10⁻⁷. vaLib (`tests/t_valib.js`): every cell matches its expected value in VACASK and, where run, ngspice; the sample-and-hold's switch noise gives kT/C within 2 % in a VACASK transient-noise run. IHP SG13G2 (`tests/t_vacask_ihp.js`): MOSFET drain currents identical at tt and ff (HV 3×10⁻⁷), resistors and MIM capacitor identical, npn13G2 7×10⁻⁵, inverter (schematic and `sg13g2_inv_1`) delays within 1.3×10⁻⁴, a vaLib comparator driving a transistor inverter within 10⁻⁵.

---

## 11. Waveform viewer

![Transient waveforms with cursors A and B, the trace table and the navigator](screenshots/13_waveforms_transient.png)

The waveform viewer opens when a run has outputs with Plot on, from the Analysis window (Results > Open Waveform Viewer), from the Library Manager (Tools > Waveform Viewer), or with a raw file on the command line (`ic-designer file.raw`). The plots of a new run replace the previous ones.

The window holds the **results tree** (left), the graph tabs, the **toolbar**, the plot, the **navigator**, the **trace table**, the **measurements** list (while it holds a measurement), the **calculator** row and the status bar. Splitters resize the tree and the trace table; in a small window both give up space so that the plot keeps about half the height. The colours follow the theme chosen in Tools > Settings of the Library Manager (figure: [Light Modern](screenshots/63_wave_light_theme.png)).

### Results tree

- The RESULTS header has **Show device-internal nodes** and **Open raw or Touchstone file**; the field below filters the signal names.
- The tree lists every dataset (one per run, or one raw file), its analyses (Transient, AC, DC, Noise, Noise (integrated), Operating point) with their point counts, and their vectors with units. Operating-point values are shown in the tree. A plotted signal shows the line sample of its trace.
- **Double-click** a signal, or click its plot button, to plot it: in a new strip, or in the active strip when Overlay is on. **Drag** a signal onto a strip to add it there, or below the last strip to give it a new strip.
- **Right-click:** Plot in New Strip, Plot in Active Strip, Plot for All Runs (one trace per run in one strip), Plot <selected trace> Against This, Use as X for New X-Y Plot… (see [X-Y graphs](#x-y-graphs)), Copy Name.

### Touchstone files

File › Open File… also opens Touchstone version 1 S-parameter files (`.s1p`, `.s2p`, … `.sNp`; formats RI, MA and DB, units Hz to GHz, any reference resistance z0; Y, Z, H and G files are refused, and the noise parameters of a 2-port are ignored). The file becomes one dataset with an **S-Parameters** analysis on a linear frequency axis, plotted by default as dB20 of the S-parameters in one strip (above 4 ports, the first row and column) and, for a 1-port, `l` and `q`, for a 2-port, `ldiff` and `qdiff`, each in its own strip. A file that cannot be read is reported with the line number. The vectors, with ω = 2πf: `s11`, `s21`, … (`s1_10` from 10 ports); `z11`, … with Z = z0·(I − S)⁻¹(I + S) in Ω and `y11`, … with Y = (1/z0)·(I + S)⁻¹(I − S) in S (NaN where the matrix does not exist, for example Z of a series element); for a 1-port `l` = Im(z11)/ω (H), `q` = Im(z11)/Re(z11), `r` = Re(z11) (Ω) and `c` = −1/(ω·Im(z11)) (F); for a 2-port the differential `zdiff` = z11 − z12 − z21 + z22 with `ldiff` = Im(zdiff)/ω, `qdiff` = Im(zdiff)/Re(zdiff), `rdiff` = Re(zdiff), and with port 2 grounded `l11` = Im(1/y11)/ω, `q11` = Im(1/y11)/Re(1/y11), `r11` = Re(1/y11). `l`, `q`, `r`, `c` and their variants are real; at f = 0 the quantities divided by ω are undefined (NaN), and such samples are left out of the plot, the statistics and the measures (`ymax`, `average`, …).

### Graphs, strips and traces

- **Graph tabs:** one **sweep graph** per analysis (Transient, AC, DC, Noise), whose x axis is the analysis' sweep variable (time, frequency, the swept source), and one **X-Y graph** per abscissa (`X-Y · v(in)`). A tab shows the number of traces; × closes the graph with its traces.
- **Strips** are stacked plots that share the x axis, each with its own y axis. Dragging the gap between two strips shares their height differently. The active strip, marked at its left edge, receives the traces added in Overlay mode and the Log Y command.
- **Axes** use engineering notation, with the SI prefix in the axis title: `time (ns)`, `voltage (mV)`. A strip with traces of different units is titled `mixed units: V, A`. AC and noise graphs start with a logarithmic x axis, noise strips with a logarithmic y axis.
- **Swept results:** an AC, Noise, Noise figure or S-parameter result against a source's DC value, a design variable or the temperature (see [Analyses](#analyses)) gets its own graph with a **linear** x axis named after the swept quantity and in its unit: `vg (V)`, `temp (°C)`, a design variable without a unit. The same analysis against frequency stays in a graph with a logarithmic frequency axis.
- **Nested DC sweep:** a DC sweep with an outer source is drawn as one curve per outer value, without the line back from the end of one sweep to the start of the next. The trace is still one waveform made of the concatenated sweeps: cursors, hover, the trace table and the measurements (`ymax`, `cross`, `value`, …) run over the concatenated data. `ymax` and `ymin` cover all curves; a look-up by x (a cursor value, `value(w, x)`) assumes one monotonic sweep and can return the point of any of the curves. Measure one curve in a run of its own (the outer value as a parametric sweep instead).
- **Colours:** a trace takes the lowest free slot of an 8-colour palette, which has one variant for dark and one for light themes. Traces 9 to 16 are dashed and 17 to 24 dotted, so that no trace is identified by colour alone. In a multi-run plot every run keeps its colour in all strips.
- **Complex (AC) traces** are shown in dB20; the Trace menu switches a trace to Phase, Magnitude, Real or Imaginary. For magnitude and phase in two strips, add `ph(v(out))` with the calculator.
- **Legend chips** at the top left of each strip show the line sample, the name, the mode of a complex trace and the value at the mouse position. A click on a chip selects its trace; Alt+click shows that trace alone, and a second Alt+click shows all again. Chips that do not fit are collapsed into `+N more`.
- **Hover:** a hairline follows the mouse through all strips, with a dot on every trace, and a tooltip lists x and the values of the strip's traces.
- **Trace menu** (menu bar, right-click on the plot or on a table row; for the selected trace): dB20, Phase, Magnitude, Real, Imaginary (complex traces), Style…, Plot Against…, Hide/Show, Solo, Rename…, Move to New Strip, Delete Trace (Delete).
- **Graph menu:** Fit (F), Zoom In (+), Zoom Out (-), Zoom to Cursors A–B (Z), Previous Zoom (Shift+F), Log X (X), Log Y (Active Strip) (Y), Grid (G), Sample Points (P), Overlay New Traces, Merge All Strips, One Strip per Trace, Trace Table (T), Navigator (N).
- **Right-click on the plot:** Fit, Previous Zoom, Zoom to Cursors A–B, Log X, Log Y (this strip), Fit Y (this strip), Merge with Strip Above, Merge with Strip Below, Delete Strip, and the Trace menu of the selected trace.

### Toolbar

| Control | Action | Key |
|---|---|---|
| Fit | show all data | `f`, double-click |
| Zoom in, Zoom out | x range by a factor of 2 around the mouse position (else the centre) | `+`, `-` |
| Zoom to cursors A–B | x range from A to B, plus 5 % on each side | `z` |
| Previous zoom | back one step in the zoom history (50 steps) | Shift+F, `[` |
| A, B | place cursor A at 1/3 or B at 2/3 of the view; a second click removes it | `a`, `b` at the mouse |
| Clear cursors | remove both cursors | Esc |
| Stacked / Overlay | new traces from the tree, the calculator and Plot Against get their own strip, or join the active strip | |
| log X, log Y | logarithmic x axis; logarithmic y axis of the active strip | `x`, `y` |
| Grid | grid lines | `g` |
| Sample points | dots on the samples, when the view holds at most one sample per 6 px of width | `p` |
| Trace table, Navigator | show or hide the panel | `t`, `n` |
| Export CSV, Save PNG (2×) | see [Export](#export) | |

In a narrow window the Stacked/Overlay labels are dropped first; then whole groups of controls move into the **…** menu, whose button shows how many controls it holds.

### Zoom, pan and selection

- **Wheel** zooms x around the mouse, **Ctrl+wheel** zooms y of the strip under the mouse, **Shift+wheel** pans x.
- **Drag** draws a zoom box: x when it is wider than 4 px, y when it is taller than 12 px. **Middle-drag** pans.
- **Click** selects the nearest trace within 8 px; **double-click** fits.
- Every zoom enters the zoom history: Previous Zoom steps back.

### Cursors

- **A** and **B** are vertical lines through all strips (B dashed), with a lettered flag at the top and a value pill on the x axis. `a` or `b` over the plot places a cursor at the mouse, the toolbar buttons place or remove them, and a drag on a line or its flag moves it.
- A cursor marks a dot where it crosses a trace. Value labels show the values of the selected trace, or of every trace when the strip has at most three. The labels keep the order of their traces and move apart instead of overlapping; a label that does not fit is left out, and its value remains in the trace table.
- With both cursors set, the band between them is shaded, and the line above the plot gives Δx and, on a time axis, 1/Δx.
- The cursor positions are shared by all graphs of the window; an X-Y graph reads them as values of its sweep parameter.

### Trace table

- The TRACES header shows the pills A, B, Δx, 1/Δx (time axis) and **window**, the visible x range over which the statistics are taken. The chevron hides the table.
- The rows are grouped by strip (`Strip n`, its units, `active`); a click on a group row makes that strip active. A click on a trace row selects the trace, a right-click opens the Trace menu, and a double-click on the name renames it. The eye shows or hides the trace (Alt+click: solo).
- **Columns:** Name, Run (with several datasets), @hover, A, B, Δ (B−A), Min, Max, Pk-Pk, and in transient graphs Mean and RMS.
- **Statistics** are taken over the visible window x₀ … x₁, of width Δx = x₁ − x₀, with linear interpolation between samples and at the window edges:
  - Min and Max of y in the window, Pk-Pk = Max − Min;
  - Mean = (1/Δx)·∫y dx;
  - RMS = √((1/Δx)·∫y² dx), where ∫y² dx over each linear segment is computed exactly.

  Mean and RMS are time-weighted, so they are correct for non-uniform time steps. They are shown for real transient traces only. Zoom to a whole number of periods to read the mean and RMS of a periodic signal.

### Navigator

The navigator under the plot shows the envelope of the selected trace (else the first visible one) over the full x range. The brush marks the visible window; the rest is dimmed. Drag the brush to pan, drag its edges to resize it, and click outside it to centre the window there. It is not available in X-Y graphs.

### Trace style

![Trace style dialog](screenshots/60_wave_trace_style.png)

Trace > Style… sets the **Colour** (one of the 8 palette slots, which follow the theme, or a custom colour, which stays fixed), the **Width** (thin, normal, bold: 1, 1.5 and 2.5 px) and the **Style** (solid, dashed, dotted), with a preview. **Reset** returns to the automatic style.

### Calculator

- **ƒx** inserts a function from a menu grouped as Signals, Waveform, Measure and X-Y, each entry with its arguments and meaning.
- The field takes any expression of the Analysis window (see [Outputs](#outputs)). Enter or **Evaluate** evaluates it on the analysis of the active graph, for every dataset that has that analysis.
- A waveform result becomes one trace per dataset, in a new strip unless Overlay is on; runs keep their colours. `freq(v(clk))` plots the frequency of each cycle of a clock against time, in Hz. Errors are shown in red beside the button.
- A number becomes a row of the **MEASUREMENTS** list between the trace table and the calculator: one row per expression, with one value per run (the column headed by the run, `Value` for a single run) and the analysis it was evaluated on. An expression that is already listed is not added again; its row is highlighted. A run on which the expression fails shows `—`, with the reason in the tooltip; an expression that fails on every run adds no row.
- **Measurement rows:** a click on a value copies the number at full precision (the tooltip shows it); × deletes the row and **Clear all** deletes every row. Right-click: Copy Value(s) (tab-separated for several runs), Copy Expression, Edit in Calculator, Delete, Delete All. The list shows five rows and then scrolls; with many runs it scrolls sideways, and the Expression column stays in view.
- The measurements are evaluated on the loaded results: when a new run replaces the plots, the rows stay and show the values of the new run; a row whose analysis or signals are missing there shows `—`. File › Clear All also clears the list.
- ↑ and ↓ recall the last 50 expressions, which are kept between sessions; Esc clears the field.

![Clock settling from 2.0 to 2.4 GHz, its per-cycle frequency and the measurements list](screenshots/68_wave_calculator_measurements.png)

The figure shows a clock whose frequency settles from 2.0 to 2.4 GHz with a time constant of 3 ns. `freq(v(clk))` plots the frequency of each cycle in a second strip, and the measurements list holds `frequency(clip(v(clk), 15n, 20n))` = 2.39866 GHz, the time at which the cycle frequency reaches 2.35 GHz (`cross(freq(v(clk)), 2.35g, 1, "rise")` = 6.24809 ns, cursor A), the mean duty cycle and the lowest cycle frequency.

### X-Y graphs

`yvsy(y, x)` plots y against x over the samples of one analysis. Both operands are evaluated on the same dataset and analysis, and the sweep variable of that analysis (time, frequency, the swept source) becomes the parameter of the curve.

![Lissajous figure of an RC low-pass at its −3 dB frequency, with cursors](screenshots/61_wave_xy_lissajous.png)

**Ways to make an X-Y curve**

- the calculator, or an output of the Analysis window: `yvsy(v(out), v(in))`;
- Trace > **Plot Against…**: the trace as y against a signal chosen from a list, or typed as an expression. When the graph holds the same output for several runs, **for all runs** plots one curve per run in its run's colour;
- results tree, right-click: **Plot <selected trace> Against This** (the selected trace must be a sweep-graph trace of the same dataset and analysis), and **Use as X for New X-Y Plot…** (a dialog asks for y).

**The X-Y graph**

- **Tab:** the curves go to a tab `X-Y · <x>`, one per analysis and abscissa expression; the analysis is added to the name when two tabs share an abscissa.
- **Drawing:** a curve is drawn in sample order, so it may loop and cross itself. The x axis is titled with the quantity and the expression (`voltage v(in) (mV)`), the y axis with the unit of y. Log X and Log Y leave out the non-positive samples.
- **Hover** snaps to the nearest sample of the curves in the strip. The tooltip gives the parameter value and `x ; y` of every curve at that parameter; drop lines and axis pills mark the point on the nearest curve.
- **Cursors** are values of the sweep parameter and are the same A and B as in the sweep graphs: cursor A at 25 ns in the Transient graph puts marker A on every curve at the point where t = 25 ns. The markers are lettered dots on the curves, and a marker can be dragged along its curve. The selected curve gets drop lines, axis pills and an `x ; y` label. The A and B buttons place the cursors at 1/3 and 2/3 of the parameter range; Zoom to cursors A–B zooms to the x span of the markers. The line above the plot gives the parameter difference and, for time, its inverse.
- **Trace table:** @hover, A and B as `x ; y` pairs, `Δx ; Δy · slope` with the chord slope Δy/Δx between the markers (V/V and A/A as plain ratios, A/V in S, V/A in Ω), and Min, Max and Pk-Pk of y over the samples whose x lies in the visible x range. Mean and RMS are not shown, since x is not monotonic.
- **Navigator:** not available.

**Rules of `yvsy`**

- Both arguments must be waveforms. A complex operand enters as its magnitude: `yvsy(v(out), v(in))` of an AC run plots |v(out)| against |v(in)|, and a Nyquist plot is `yvsy(imag(w), real(w))`.
- When x lies on another grid than y (for example `clip(v(in), 20n, 50n)`), x is interpolated onto the sweep points of y where the two overlap, and only those points are kept. Without overlap the result is an error.
- An X-Y waveform combines with numbers and with X-Y waveforms on the same abscissa samples (`2*yvsy(v(out), v(in))`). Functions of the values apply to y: `db20`, `mag`, `abs`, `sqrt`, `ymax`, `ymin`, `pp`, `initial`, `final`, `overshoot`; `xmax` and `xmin` return the x value, that is, the value of the abscissa signal.
- Functions that need a monotonic x refuse an X-Y waveform with *not defined for an X-Y waveform (apply it before yvsy)*: `deriv`, `integ`, `clip`, `average`/`avg`, `rms`, `value`, `cross`, `risetime`, `falltime`, `slewrate`, `freq`, `period`, `duty`, `frequency`, `settling`, `bw`, `ugf`, `pm`, `gm`, and `yvsy` itself. Apply them to the operands instead: `yvsy(deriv(v(out)), v(in))`.
- CSV export writes the parameter, x and y of every curve.

**Example 1: Lissajous figure from a transient.** An RC low-pass (R = 1 kΩ, C = 1 pF, f₋₃dB = 1/(2πRC) = 159.15 MHz) is driven by a 1 V sine at 159.15 MHz. The transient runs to 50 ns and saves from 20 ns (Start (save after) = 20n, that is, after 20 time constants), so the output `yvsy(v(out), v(in))` plots the steady state: an ellipse. At f₋₃dB the gain is 1/√2 and the phase −45°: v(out) = 0.707 V · sin(ωt − 45°). Cursor A at t = 4T = 25.13 ns, where v(in) crosses 0 V upwards, lands at (0 V ; −0.50 V); cursor B a quarter period later, at 26.70 ns, lands at (1 V ; 0.50 V). The phase follows from the height of the ellipse at x = 0: sin|φ| = 0.50 V / 0.707 V, so |φ| = 45°.

![Nyquist plot of the RC low-pass for three resistor values](screenshots/62_wave_xy_nyquist.png)

**Example 2: Nyquist plot from an AC run.** With the AC graph of the same RC low-pass active (1 MHz to 100 GHz), the calculator expression `yvsy(imag(v(out)), real(v(out)))` plots H(jω) = 1/(1 + jωRC) in the complex plane: a half circle of radius 0.5 centred at (0.5 ; 0), from (1 ; 0) at low frequency to the origin. Cursor A at 159.15 MHz marks (0.5 ; −0.5) for R = 1 kΩ. With the parametric sweep R = 500 Ω, 1 kΩ, 2 kΩ the three curves coincide, because R changes only the frequency scale; marker A falls at (0.8 ; −0.4), (0.5 ; −0.5) and (0.2 ; −0.4).

### Export

- **File menu:** Open File… (ngspice raw or Touchstone), Export CSV…, Save PNG…, Clear All, Close Window.
- **Export CSV** writes the visible traces of the active graph: an x and a y column per trace (X-Y curves: parameter, x and y).
- **Save PNG** writes the plot at twice the screen resolution on the theme background, with a title line (graph, design, date and time).

The status bar shows x and y at the mouse, the visible x range, the number of traces and the number of points of the selected trace.

---

## 12. Layout editor

![Layout](screenshots/20_layout_sky130.png)

**Layers.**

- The left panel lists the PDK layers, with the KLayout `.lyp` colours and stipples.
- Click a layer to draw on it, toggle its visibility, or double-click it to show only that layer.

**Shapes.**

- `r` rectangle.
- Shift+P polygon: click the points; Enter or Esc finishes, Backspace removes the last point.
- `p` path, with a width.
- `l` label.
- Shift+L pin: a pin-layer box with its name as text, the ports for LVS.

**Vias.** `o` places via arrays from the PDK rules: cut size, spacing and enclosures, with rows and columns. A rotated variant puts the larger enclosure across.

![Via dialog](screenshots/27_via_dialog.png)

**Instances and devices.**

- `i` places devices, standard cells or cells that have a layout.
- Devices come from the PDKs' own generators: Magic's open_pdks device procedures for SKY130, and the SG13_dev KLayout PCells for IHP. They are cached in `<workspace>/.icd_cache/pcells`; **Regenerate Device Layouts** (below) generates them again.
- IHP devices are drawn at the requested size or not at all. The PDK PCells run a parameter callback before they draw; ICDesigner generates MIM capacitors with `Calculate = C` and poly resistors with `Calculate = R`, so the callback keeps `w`, `l` and `b` (by default it derives them from a capacitance or resistance). After each generation the parameters after the callback and the drawn layout are compared with the request: MOSFET gate fingers (count, width per finger, length), MIM plate, resistor width and length as LVS measures them. A difference is an error that names the instance, the parameter and both values (for example a varactor `w=9.74u l=0.3u`, drawn with `l=0.8u` by the PCell, or an inductor `d` below its minimum), and no layout is cached. Layouts cached by an earlier ICDesigner are generated again once.
- **Create > Devices and Pins from Schematic** places the schematic's devices with their parameters, and its pins, ready to route.

**Regenerate Device Layouts** (Tools menu, layout editor). Generates again the device layouts of the open layout view and of every layout view below it in the hierarchy, at any depth. Each device layout is generated once, since instances with the same device and parameters share it. Cells are visited depth first, in the order of their instances, and a cell that contains itself is reported and not followed. A device that cannot be generated is reported and does not stop the others. The output panel lists:

- the number of layout cells visited and of device layouts regenerated;
- each device layout, with its parameters, its placements and the cells and instances that use it;
- whether the drawn size was measured against the request (IHP MOSFETs, MIM capacitors and poly resistors) or only the parameters were checked;
- every device that failed, by cell, instance and parameter;
- the imported GDS cells below the view.

Open views of the affected cells, in every window, are redrawn with the new layouts.

**Imported device cells.** A layout view imported from GDS records no device or parameters. Regenerate Device Layouts therefore lists such a cell as "not generated by ICDesigner: not regenerated, sizes not checked here; LVS compares their parameters". LVS extracts the devices inside it and compares their parameters with the schematic: a wrong-size device shows up as a parameter mismatch with both values (for example `l: layout 8.5u, schematic 7.5u`).

**Editing.**

- `m` move, `c` copy, `s` stretch, Shift+R rotate, Shift+X / Shift+Y mirror, `q` properties, Delete.
- Ctrl+C / Ctrl+V copy and paste; undo and redo as in the schematic.

**Hierarchy and view.**

- `e` descend, Ctrl+E return.
- Shift+F shows all levels, Ctrl+F the top level only.
- `k` ruler, Shift+K clears the rulers; Grid… sets the snap grid.

**GDS.** Export GDS…, Import GDS into this View… (drawn below the editable shapes), and Open in KLayout.

---

## 13. DRC, LVS and extraction

**DRC (F7).**

- SKY130 is checked with KLayout (`sky130A_mr.drc`: front end, back end and off-grid) plus Magic `drc(full)`; IHP with KLayout `ihp-sg13g2.drc`.
- The DRC panel lists the violations by rule; click a marker to zoom to it.
- **Clear DRC Markers** clears them; **KLayout** opens the report in KLayout.

![DRC markers](screenshots/25_drc_markers.png)

**LVS (F8)** compares the layout with the schematic of the same cell: the view named `schematic`, else the first other schematic view, never an EM model view (`em_model` or the view of the EM folder's `model.json`).

- SKY130: Magic extraction (`extract unique`) and netgen with `sky130A_setup.tcl`. Netgen's "(no matching pin)" lines and property errors count as mismatches.
- IHP: KLayout `sg13g2.lvs`, unchanged, run through a wrapper deck (`flow/klayout/icd_lvs_hooks.lvs`), with taps not extracted. The pins are paired by topology, and each pair must also carry the same name in the layout and the schematic.
  - **Top-level pins come from the top cell's own labels only.** The flat extraction collects the labels of every sub-cell and device PCell on a net; the wrapper names each net of the top cell by the top-cell labels that lie on it (same string at the same position), and a net that only sub-cell labels name becomes internal. So a top-level label on the wrong net fails the name check even where a block's own pin label of the right name sits on that net.
  - The two ends of the spiral inductors (LA, LB) and the two gates of the varactor (G1, G2) are interchangeable in the comparison: the deck orders them by position, and both devices are symmetric in them. A rotated or mirrored device matches.
- The LVS panel shows the result, the device and net counts, and the mismatches. A device that differs from the schematic only in a parameter is listed as a parameter mismatch, with the device, each parameter and both values (`parameter: RF (rppd, layout $305): l 24.895u in the layout, 23u in the schematic; ps 0.18u in the layout, 0u in the schematic`).
- Warnings (the result is kept): a schematic pin that no layout pin pairs with or names, marked when its net reaches only substrate or bulk terminals (`schematic pin sub: no layout pin (substrate)`, for a substrate the layout leaves unnamed); a layout pin without a schematic pin (`layout pin g: no schematic pin`); a top-level label that touches no shape of its layer and names nothing.

![LVS match](screenshots/23_lvs_match_sky130.png)

**Extraction for simulation.** A config can bind a cell to its layout (see [8](#8-config-views-hierarchy-editor)). For IHP, an extracted MOS varactor calls the PDK subcircuit; a spiral inductor (`inductor2`, `inductor3`), which has no PDK model, calls the `em_model` view (or the chosen inductor model view) of the cell it is drawn in, and is refused when that cell has none. Sub-cells listed as black boxes stay calls of their views. Multi-finger MOSFETs keep their finger count. The IHP "devices only" extraction names the ports by the top cell's own labels, as LVS does: a net that carries only sub-cell labels stays an internal node, also when one of them equals a port name (the output of a divider stage labelled `q` in its cell and `ck` at the next stage's input is not the block's `ck`). Two ports of one name are refused. A bent poly resistor gets the PCell's leg length back, so its resistance equals the schematic's.

**Results** go to `<workspace>/verify/<lib>/<cell>/{drc,lvs}/`. `flow/icd_flow.py` drives the tools with JSON jobs and can be run without the app.

LVS refuses Verilog-A and Verilog instances and A2D/D2A cells, since they contain no devices. Bind such cells to a schematic for LVS.

---

## 14. EM simulation

EM simulation computes the S-parameters of a layout with **openEMS** (an FDTD field solver), through the PDK's own gds2openEMS workflow and stackup files. It is meant for passives and interconnect: inductors, transformers, lines, pads. The result is a Touchstone file (`<cell>.s<N>p`) and, for 1- and 2-port results and for 3-port results of a centre-tapped inductor, the inductor figures L, Q and R.

![EM panel with the in-plane port of the 2 nH inductor and its overlay](screenshots/72_em_panel_ports.png)

**Requirements.**

- A layout of an **IHP SG13G2** library. SKY130 has no EM stackup yet: the EM button and menu items say so and open nothing.
- openEMS, installed without root by `install_dependencies.sh` into `~/eda/tools/openems`. Its Python (`openems-python`) is found there or set in Tools > Settings (openEMS Python).

**Entry points.** The **EM** button after LVS, or **Check > EM Simulation…** (F9), opens the EM panel. Check > Preview EM Mesh, Run EM Simulation and Stop EM Simulation work from the menu; **Create > EM Port…** adds a port. The ports and the setup are saved with the layout view and follow undo and redo; GDS export, DRC, LVS and extraction ignore them. Read-only cellviews cannot change them.

### Ports

| Type | What it is | Use it for |
|---|---|---|
| **in-plane** | a lumped port across the gap between two shapes of one layer, along x or y (`-x`, `-y` reverse it) | a differential port between two terminals, e.g. the two ends of an inductor |
| **via** | a vertical port between two stackup layers over the box, `z` pointing up; `GND` is the bottom of the simulation box | a port referenced to substrate ground (`SUBGND`) or to a lower metal |

**Add Port** offers three ways:

- **Between Two Pins…:** an in-plane port in the gap between two layout pins on one layer, directed from the first pin to the second. An error (pins on different layers, overlapping, touching or diagonal) is shown in the dialog.
- **At Pin to Layer…:** a via port under a pin, from a lower layer (a metal below, `SUBGND`, `GND`) up to the pin's metal.
- **Draw Rectangle:** drag a box (snapped to the grid), then choose type, layer or from/to, direction, Z0 and name.

The ports table lists number, name, type, layers, direction, Z0 and box (µm). A click on a row zooms to the port and highlights it; the row buttons reorder, edit and delete. Ports are numbered 1…N in list order; port *n* is drawn on GDS layer 200 + *n* in the model. All ports share one Z0; at most 40 ports.

On the canvas each port is an outlined box with its label (`P1`), an arrow for an in-plane direction, or a circle with a dot (`z`) or a cross (`-z`) for a via port. The substrate-ground patch that joins via ports ending on `SUBGND` is drawn dashed.

**Worked example: the PDK's 2 nH inductor** (`libs.tech/openems/workflow/L_2n0_simplified.gds`, imported with File > Import > GDS as Layout View).

1. Draw two pins on TopMetal1 over the terminals (Shift+L): `ina` at x = −34.2…−22.2 µm and `inb` at x = 22.2…34.2 µm, y = 0…10 µm.
2. Add Port > Between Two Pins…, `ina` to `inb`: port P1, in-plane on TopMetal1, box (−22.2, 0) – (22.2, 10) µm, direction x.
3. The single-ended alternative is one via port from `SUBGND` under each pin (At Pin to Layer…, figure below). The 2-port result then gives the differential figures between the two ports.

![Two via ports from SUBGND with the dashed SUBGND patch](screenshots/73_em_via_ports.png)

### Setup

![EM setup dialog](screenshots/74_em_setup_dialog.png)

| Field | Meaning and trade-off |
|---|---|
| Stackup | the PDK's XML stackup: `latest/IHP` (parameterized, listed first) or `legacy` |
| Start / stop frequency (Hz) | the band of the excitation and of the Touchstone file; SPICE suffixes (`30G`, `500meg`; `M` is milli) |
| Frequency points | points of the Touchstone file; they cost no solver time |
| Cell in metal (µm) | the mesh cell inside conductors: smaller is more accurate and slower. It must resolve the smallest gap between conductors of one layer (the turn spacing of an inductor): at most the gap across axis-parallel edges, at most gap/√2 across 45° edges, see the gap check below |
| Cells per wavelength | the coarsest cell away from metal, relative to the wavelength at the stop frequency (at least 10) |
| Margin (µm) | air and substrate around the layout to the boundary |
| End criterion (dB) | the solve stops when the field energy has fallen this far; −50 dB for results, −20 dB only for quick checks. **Q needs −40 dB or lower:** a truncated solve corrupts the resistance far more than the inductance (on one inductor −30 dB gave Q = 25.6 against 11.5 at −40 dB on the same mesh) |
| Boundary | PEC box (closed, the PDK examples' choice), MUR or PML absorbing |
| Via merge (µm) | via arrays closer than this are merged into one block (fewer cells) |
| Threads | solver threads; 0 uses all cores |
| SUBGND margin (µm) | how far the substrate-ground patch extends beyond the via ports on `SUBGND` |
| Time limit (min per excitation) | 0: none. An excitation still above the end criterion this long after its first timestep is stopped, and the result is marked **not converged** (below) |
| Gap under one cell | **refuse** (default): a mesh or run is refused when the mesh joins conductors of one layer that are separate in the layout; **warn**: it is only a warning |

Errors are shown in the dialog and listed in the panel; a run with errors is refused before any process starts.

### Mesh preview

**Mesh** saves the view, builds the model and the mesh without solving (seconds), and shows `nx × ny × nz = N cells` in the status. The x and y mesh lines are drawn over the layout with the dashed simulation box; **show mesh** toggles them. Lines closer than 2 px on screen are skipped. The panel lists the smallest cell and the z lines (count and spacing).

![Mesh preview over the inductor, with the simulation box](screenshots/75_em_mesh_preview.png)

**Gap check.** The runner checks that the mesh keeps apart the conductors of one layer that are separate in the layout: two shapes, and the turns of a spiral drawn as one polygon. Via layers are not checked, because the mesher merges via arrays. Conductors that merge in the model give a plausible but wrong result: an `inductor3` with 2.1 µm turn spacing gave 80 pH instead of 2 nH at a 2 µm cell, and was resolved at 1.4 µm.

**The rule.** A gap g with unit vector n across it resolves with any cell of at most g / (|nx| + |ny|), the effective gap: g across an axis-parallel edge, g/√2 across a 45° edge. openEMS gives each grid edge the conductivity sampled in the cells around it, so a mesh node joins two conductors when its surrounding cell reaches both. The rule holds where the mesh cells are no larger than the cell in metal. The workflow's mesher leaves cells of up to about twice the cell next to short diagonal edges, where such a gap can still merge. The runner therefore measures the effective gaps before meshing, and then checks the workflow's mesh node by node with openEMS's sampling. Where a gap whose effective gap is at least the cell merges in wider cells, those cells are split to at most the cell; the log and `mesh.json` (`gap_refinement`) list the lines added. Conductors still joined on the final mesh refuse the mesh and the run.

- A gap the mesh merges refuses the mesh and the run (Gap under one cell = refuse). The message gives the layer, the gap, its direction and position, the mesh cell there and the cell to use, e.g. "…is 2.0966 um across a 45-degree edge: any cell of at most 1.4825 um resolves it, and the cell in metal is 2 um: the mesh merges the conductors (mesh cells of 2.7212 um there)…".
- A marginal gap is a warning: the mesh is built, and Run asks before solving. A gap is marginal when its effective gap is less than 1.25 cells, or when it is below the cell but the mesh keeps the conductors apart (an axis-parallel gap of 0.8 to 1 cell, whose two edges are mesh lines).
- The panel shows the gap (red: refused, yellow: warning) with **Show**, which zooms to it; the canvas marks the two closest points with a ring, the gap, the effective gap (`cell ≤ …`) and the cell size. The mark disappears when the layout or the setup changes.

### Run, stop and result

- **Run** saves the view, computes a mesh first when none matches the current layout, ports and setup, and asks before solving a mesh above 20 million cells.
- Each port is one solve (one excitation). The status shows the excitation, the timestep, the field energy against the end criterion, the **decay rate** (dB per 1000 timesteps) and the **estimated time left** to the end criterion of this excitation, and the elapsed time; the status bar repeats it and the solver log goes to OUTPUT. The window stays responsive.
- **Stop** ends the solver at once; the panel then says cancelled. Closing the tab asks and stops the solver; closing the window stops it. Only one mesh or run at a time.
- **Plot** opens the Touchstone file in the waveform viewer (dB(S), L and Q by default, see [Touchstone files](#touchstone-files)); **Folder** opens the EM folder.
- **STALE** in the status means that the layout, the ports or the setup changed since the shown result or mesh; the result block carries its own STALE tag, also after a newer mesh.

**Time to the end criterion.** The field energy is shown in dB below its peak: it stays at 0 dB while the excitation pulse feeds it, then falls. The decay rate is the slope of the last six progress lines of the excitation. The time left assumes that the decay keeps slowing down as a ring-down does (fast modes die first, the slowest one sets the end): the recent samples are fitted as dB = a + b·ln(t − t_peak), and the estimate lies between the straight-line extrapolation (a rate that stays constant) and three times it. It is an estimate for the running excitation only; the next excitation starts its own. On the 3-port `dco_ind` run it was within 25 % of the real remaining time of the slowest excitation from −42 dB on.

**Centre-tap excitations ring longer.** In a 3-port run of a centre-tapped inductor (each terminal to the substrate), the excitation of the centre-tap port drives the coil in common mode: a low-loss resonance that the 50 Ω ports damp only weakly. Its energy falls much more slowly near the end than that of the two end ports. Measured on `dco_ind` (`inductor3`, 2.86 million cells, −50 dB): 159 720, 159 720 and 435 600 timesteps (solver time 62, 66 and 171 min); near the end the centre-tap excitation lost 0.03 dB per 1000 timesteps. The first two excitations therefore do not predict the third: watch the time left of the running excitation, or set a time limit.

**Not converged.** With a time limit, an excitation still above the end criterion is stopped at the limit (counted from its first timestep; the operator setup before it is not included). The solver writes the port data it has and the S-parameters are computed from the truncated signals: the status then reads `done in … · NOT CONVERGED`, the result block shows a warning and the row **Converged: NO: excitation 3 (port 3) stopped by the time limit at −38.2 dB, end criterion −50.0 dB**, and `result.json` holds `not_converged: true`, `converged` (per excitation), `final_db` and `stopped`. Such a result is a preview: Q is not reliable. A limit shorter than the excitation pulse can leave too little data for any S-parameters; the run then fails with a message saying so.

![Result of the reference run: figures at 1 GHz and the run facts](screenshots/76_em_result.png)

The result block shows the figures at an editable frequency (default 1 GHz; the nearest frequency point is used), with ω = 2πf:

- **L, Q, R:** for 1 port, of Z11: L = Im(Z11)/ω, Q = Im(Z11)/Re(Z11), R = Re(Z11). For 2 ports, of the differential impedance Zdiff = Z11 − Z12 − Z21 + Z22 between the two ports.
- **3 ports (centre-tapped inductor, each terminal to the substrate):** the centre-tap port is found by its name (`ct`, `lc`, `tap`, `center`, `centre`), else as the port outside the pair with the largest low-frequency inductance between them. L, Q, R (diff) are those of Zdiff = (Yaa + Ybb + Yab + Yba)/(Yaa·Ybb − Yab·Yba) between the two ends a, b with the centre tap and the substrate at AC ground (as in an oscillator tank); **L (cm), R (cm)** those of Zcm = 1/(Yaa + Ybb + Yab + Yba), the two ends tied against the tap. The block title names the ports. **Plot** adds Ldiff, Qdiff and Lcm as calculator expressions of the Y parameters.
- **Peak Q:** the largest Q in the band and its frequency.
- **Self-resonance:** the first frequency where L changes sign from positive to negative, interpolated linearly between two points.
- **Run facts:** file, ports, frequency range and points, mesh cells, timesteps per excitation, whether every excitation converged, and run time. The block returns when the view is reopened.

Reference: the inductor with the setup `SG13G2.xml`, 0–30 GHz, 401 points, cell 1 µm, 20 cells per wavelength, margin 200 µm, −50 dB, PEC, via merge 1 µm has 265 × 230 × 31 = 1.89 million cells and took 165 852 timesteps in 18 min 25 s on a 16-core machine, with a peak memory of 317 MB. It gives L = 1.649 nH at 0.975 GHz, peak Q 20.5 at 8.55 GHz and self-resonance at 22.86 GHz.

![The result in the waveform viewer: dB(S11), L and Q](screenshots/77_em_waveforms.png)

**Files** go to `<workspace>/em/<lib>/<cell>/<view>/`: `<cell>.gds` (the export), `model.gds` (what the solver sees, with the port layers), `mesh.json` (with the gap check), `<cell>.s<N>p`, `result.json`, the logs `em_mesh.log` (the last mesh job) and `em_run.log` (the last run: the solver's progress per excitation), and `sim/` (the openEMS data per excitation). A run empties the folder except the files of the last Create Model (`model.json`, `<cell>_model.s<N>p`, `<cell>_model.cir`, see [EM model](#em-model-for-circuit-simulation)); a mesh keeps the last result and its `em_run.log`.

### EM model for circuit simulation

Circuit simulators cannot use a Touchstone file in transient or noise analysis. **Create Model…** fits a lumped equivalent circuit of positive R, L and C to a 1- or 2-port inductor result, or to a 3-port result of a centre-tapped inductor (below), and writes it as a schematic view of the cell (default name `em_model`). ngspice, Xyce and VACASK then netlist it like any schematic, in transient, AC and noise analysis.

**Creating the model**

1. Run the EM simulation (or reopen a view with a result). **Create Model…** in the result block is enabled for 1- and 2-port results and for a 3-port result of a centre-tapped inductor; for other 3-port structures and for 4 or more ports it is disabled and its tooltip gives the reason.
2. In the dialog, set the fit band, the skin sections, the view name and whether to create the symbol (below). The fit takes milliseconds and runs when **Create** is pressed; a fit error is shown in the dialog.
3. The model view, the symbol (if the cell has none) and three files in the EM folder are written: `model.json` (the model, its fit report and the stamp of the result it was fitted to), `<cell>_model.s<N>p` (the model's S-parameters at the EM frequencies) and `<cell>_model.cir` (the SPICE subcircuit, for use outside ICDesigner).

![Create Model dialog on the 2-port result of the 2 nH inductor](screenshots/78_em_model_dialog.png)

| Field | Meaning |
|---|---|
| Fit band up to (Hz) | upper end of the fit; default the first self-resonance of the EM data (22.74 GHz for the reference inductor). The model is valid up to this frequency only |
| Skin sections | parallel R ∥ L sections of the series branch: `auto` adds one while it lowers the weighted fit error by at least 30 %, or a fixed 0, 1 or 2 |
| View name | a schematic view of the same cell; replacing an existing view of that name asks first, a name of a view of another type is refused |
| Create the symbol if missing | a symbol with pins `a`, `b` (and `sub` for a 2-port result). An existing symbol is kept; if its pins differ from the model's terminals, the dialog and the panel say so and the model view is still created |

Creating the model twice from the same result writes byte-identical files. Read-only cellviews are refused.

**Topology**

![The generated em_model schematic of the 2 nH inductor (2-port result)](screenshots/80_em_model_schematic.png)

The schematic is drawn from the model's element list: analogLib `res`, `ind` and `cap` instances named like the elements, values with 7 significant digits in engineering notation (`60.79452e-12`), which all three simulators read the same way. The series branch runs down the middle from the `a` rail to the `b` rail, Cp stands to its left, the shunt branch of `a` hangs from the `a` rail on the left and the one of `b` from the `b` rail on the right, both down to the `sub` rail. A note below gives the fit summary.

| Element | Physical meaning |
|---|---|
| Rdc, L0 | DC resistance and high-frequency inductance of the winding |
| Rs*k* ∥ Ls*k* | skin and proximity effect: towards high frequency the resistance rises from Rdc to Rdc + ΣRs*k* and the inductance falls from L0 + ΣLs*k* to L0; corner at Rs*k*/(2π·Ls*k*) |
| Cp | inter-turn and underpass capacitance across the winding |
| Cox1, Cox2 | oxide capacitance under terminal a and terminal b (2-port model only) |
| Rsub1 ∥ Csub1, Rsub2 ∥ Csub2 | lossy substrate under each terminal, to the common `sub` node (2-port model only) |

**Fit report and accuracy.** The **Model** block (below) appears after creation and whenever the view is reopened while `model.json` exists. It lists the element values and the fit report:

- **L error, Q error:** largest relative error of L and Q, model against EM data, with its frequency, over the error band (up to 0.6 × self-resonance)
- **Self-resonance:** of the model and of the EM data
- **|ΔS|:** largest and rms difference of the S-parameters over the fit band
- **Valid band:** the fit band; **DC resistance, DC inductance:** model against the EM data's low-frequency asymptote
- **Warnings:** sections at a limit, a fit that did not converge, a symbol whose pins differ
- **OLDER RESULT:** the model was fitted to another result than the one shown, typically after a new EM run (a run keeps the model files and the `em_model` view). **Plot vs EM** then shows the old model against the new result; Create Model… again for a current model

**Open Schematic** opens the model view; **Plot vs EM** opens the waveform viewer with the EM file and the model file as two datasets (EM, model), overlaying dB(S) and L, Q (Ldiff, Qdiff for 2 ports) (below).

![The Model block: element values and fit report](screenshots/79_em_model_block.png)

Reference: the 2-port result of the PDK's 2 nH inductor (two via ports from SUBGND) gives Rdc = 1.603 Ω, L0 = 1.577 nH, one skin section 1.916 Ω ∥ 60.79 pH, Cp = 23.06 fF, Cox = 58.4 / 61.78 fF, Rsub = 3.004 / 3.018 kΩ, Csub = 20.17 / 20.08 fF. L is within 1.1 % and Q within 4.5 % of the EM data up to 13.6 GHz (0.6 × self-resonance); the model resonates at 22.88 GHz against 22.74 GHz. Simulated through ICDesigner, the input impedance of the model view agrees with the model's S-parameters within 3 × 10⁻⁷ in ngspice, Xyce and VACASK (the 7-digit values), and the ngspice output noise equals 4kT·Re(Z) at 27 °C.

![The model against the EM result in the waveform viewer](screenshots/81_em_model_vs_em.png)

**Use in a testbench.** Place the cell's symbol in a schematic. With the default view list `schematic em_model veriloga verilog symbol`, a cell with layout, symbol and `em_model` is simulated with its EM model without a config; a cell that also has a `schematic` view (for example an ideal inductor) keeps using that schematic. A config switches between them: bind the cell to `em_model` (or to `schematic`) in **Cell Bindings**, or one instance in the hierarchy table, and simulate the config view. LVS compares the layout with the schematic it names and never uses `em_model`.

**Centre-tapped inductors (3-port results)**

Simulate one via port from `SUBGND` at each of the two ends and at the centre tap (At Pin to Layer…). Create Model… then writes a model with four terminals: the two ends, the centre tap and the substrate.

![Create Model dialog on the 3-port result of a centre-tapped inductor](screenshots/88_em_model_dialog_ct.png)

| Field | Meaning |
|---|---|
| Centre tap | the port of the centre tap; preselected by its name (`ct`, `lc`, `tap`, `center`, `centre`), else the port outside the pair with the largest low-frequency inductance between them. The ends: terminal a is the lower port number |
| Terminal a, b, ct, sub | the names of the model's terminals (default `a`, `b`, `ct`, `sub`): the pins of the model view, of a new symbol and of the `.cir` subcircuit. Names start with a letter, differ from each other and from the internal node names `n1`, `n2`, … The symbol note follows the names as they are typed |

The other fields are those of the 2-port case. The fit band defaults to the self-resonance of the differential impedance with the centre tap grounded.

| Element | Physical meaning |
|---|---|
| Rdca, L0a, Rs*k*a ∥ Ls*k*a | half-winding from a to the centre tap: Rdc/2, L0/2 − M and the skin sections Rs*k*/2 ∥ Ls*k*/2 |
| Rs*k*b ∥ Ls*k*b, L0b, Rdcb | the identical half-winding from the centre tap to b |
| Kab | magnetic coupling of L0a and L0b, k = M/(L0/2 − M), an analogLib `mutual` element; pin P of L0a (a side) and of L0b (tap side) are the dotted ends, so a differential current adds the two fluxes |
| Cp | inter-turn and underpass capacitance from a to b |
| Cox1–3, Rsub1–3 ∥ Csub1–3 | oxide capacitance and lossy substrate under a, b and the centre tap, to `sub` |

The T-equivalent explains the fit: arms Zser/2 from a and from b to an inner node and −jωM from that node to the centre tap, where Zser = Rdc + jωL0 + Σ Rs*k* ∥ jωLs*k* is the series impedance of the whole winding. With the centre tap and the substrate at AC ground, the differential impedance is that of the 2-port model (Zser with Cp across, the shunts of a and b in series across it); the common mode (a and b tied, to the tap) sees Zser/4 − jωM. The fit reduces the 3-port data (Y with the mean of Y_ij and Y_ji) to the series branch with the tap open, 1/(y_ab + y_ac·y_bc/(y_ac + y_bc)) with y_ij = −Y_ij, fits it as in the 2-port case, fits each shunt branch to its row sum of Y, and M by linear least squares to the common-mode data up to 0.6 × the self-resonance. 0 ≤ k ≤ 0.99 keeps the inductance matrix positive definite, so the model is passive by construction (checked: the Hermitian part of Y is positive semidefinite up to 4 × the band). The coupling is a K element because VACASK refuses the negative inductance of the T-equivalent.

The fit report adds, for the common mode, the largest L and R error over the error band, the coupling k and M, the centre-tap port and the rule that chose it, and the asymmetry of the data (the two halves' inductance, the ends' capacitance, |ΔS| between the ends); a warning appears above 5 %. A result that is not a centre-tapped inductor (an end without an inductive path to the tap, halves not smaller than the whole winding, an isolated port) is refused with the reason. **Plot vs EM** overlays dB(S) at the three ports, Ldiff, Qdiff and Lcm.

![The generated em_model schematic of a centre-tapped inductor](screenshots/89_em_model_schematic_ct.png)

Reference: the 3-port result of the 2.4 GHz LCDCO tank inductor (`inductor3`, w = 20 µm, d = 244 µm, 2 turns; cell 1 µm, −50 dB, 2.86 million cells, 5 h) gives Ldiff = 1.941 nH and Q = 15.4 at 2.4 GHz and a self-resonance of 15.71 GHz. With 2 skin sections the model is within 0.83 % (L) and 5.5 % (Q) of the EM data from 0.5 GHz to 0.6 × self-resonance, the common-mode inductance within 6.6 % at 2.4 GHz and 1.9 % at 4.8 GHz. `auto` stops at 1 section there, with Q 12 % off at 7.2 GHz: read the Q error and choose 2 sections when it is large. In ngspice, Xyce and VACASK the model subcircuit reproduces the model's Y within 6 × 10⁻⁹.

**Limits**

- **Fit band:** the model is valid up to the fit band only; above it (higher resonances) it is not meant to follow the EM data
- **One port or two ports:** a 1-port result (port between the terminals) gives a two-terminal model without a substrate terminal. For a tank or any circuit where the coil's capacitance to ground matters, simulate two via ports referenced to SUBGND and model the 2-port result
- **Substrate branch:** the least certain part. The EM data carries a small, unphysical low-frequency conductance to ground (about 0.5 % in S), which the model deliberately does not reproduce: with positive elements the shunt branches are capacitive at low frequency
- **Structure:** two-terminal coils (1 or 2 ports) and centre-tapped coils (3 ports, below); 4 or more ports and other 3-port structures are refused; no coupling to other structures, the EM run saw the coil alone
- **Noise:** thermal noise is physical, since all resistors are real resistors (analogLib `res` with noise on)
- **Centre tap:** identical halves are assumed (the asymmetry of the data is reported); the common-mode resistance is that of the winding, Re(Zser)/4, and the inductance of the tap lead is folded into M

---

## 15. HDLPhy designs and GDS import

**File > Import > HDLPhy Design** reads an HDLPhy project folder (with `hdlphy.json`) or a run folder (`hdlphy_run/<top>`). The PDK is taken from the run's configuration (`pdk`); the import needs a library of that PDK and offers only such libraries. It creates a cell with three views:

- **layout**: `final.gds`, drawn below the editable shapes;
- **schematic**: from `final_pg.v`, the power-aware netlist that matches the layout. The standard cells are connected by net labels; fill and tap cells are left out, and decaps stay;
- **symbol**: from the ports.

Place the symbol in an analog schematic and simulate the block at transistor level, or bind it to its layout in a config. Both PDKs support the import, LVS, transistor-level simulation and simulation of the layout through a config:

| | SKY130 | IHP SG13G2 |
|---|---|---|
| Standard cells | `sky130_fd_sc_hd` | `sg13g2_stdcell` (cell supplies VDD/VSS on the block's VPWR/VGND) |
| Left out of the schematic | fill and tap cells | fill cells (`sg13g2_fill_*`); the library has no tap cells |
| Transistor-level simulation | `sky130_fd_sc_hd.spice` | `sg13g2_stdcell.spice`, PSP models through OSDI |
| LVS | Magic and netgen | KLayout `sg13g2.lvs`, cells from `sg13g2_stdcell.cdl`; top-level pin names checked |
| Layout in a config | Magic extraction | KLayout (devices only) or Magic (with parasitic capacitance) |
| MASH11DSM, LVS | 246 = 246 devices | 3034 = 3034 devices (574 cells, 273 nets) |

- **IHP extraction:** the ports of the extracted block carry the top cell's labels. With parasitic capacitance, the floating shapes of fill cells are tied to ground through 1 TΩ, so the operating point has a DC path.
- **IHP simulation:** MASH11DSM on IHP (574 cells, 100 MHz clock, 24 clock cycles) takes about 5 min from the schematic and about 4 min from the extracted layout in ngspice; with parasitic capacitance (23 881 capacitors), 12 cycles take about 9 min. The output bits match an Icarus Verilog simulation of the RTL at every sampling instant in all three cases.
- **Unconnected pins:** a cell pin that `final_pg.v` leaves out (the outputs of OpenROAD's clock-load cells `clkload*`) stays open, and Check and Save reports it as not connected.

![HDLPhy import](screenshots/41_hdlphy_imported.png)

![HDLPhy import on IHP SG13G2](screenshots/82_hdlphy_ihp_imported.png)

**File > Import > GDS as Layout View** imports any GDS file with a chosen top cell.

---

## 16. Keyboard shortcuts

**Schematic**

| Key | Action | Key | Action |
|---|---|---|---|
| `i` | instance | `m` / `c` | move / copy |
| `w` | wire (`/` turns the corner) | `r` | rotate |
| `p` | pin | Shift+X / Shift+Y | mirror |
| `l` | net label | `q` | properties |
| `n` | note | Delete | delete |
| `e` / Ctrl+E | descend / return | `u`, Ctrl+Z / Shift+U, Ctrl+Y | undo / redo |
| `x`, Ctrl+S | check and save | `f`, `z`, Shift+Z | fit, zoom in, zoom out |
| Ctrl+C / Ctrl+V | copy / paste | Esc | cancel, clear selection |

**Symbol**: `p` pin, `l` line, Shift+R rectangle, `o` circle, `t` text; editing keys as in the schematic.

**Layout**

| Key | Action | Key | Action |
|---|---|---|---|
| `r` | rectangle | `m` / `c` / `s` | move / copy / stretch |
| Shift+P | polygon | Shift+R | rotate |
| `p` | path | Shift+X / Shift+Y | mirror |
| `o` | via | `q` | properties |
| Shift+L / `l` | pin / label | `k` / Shift+K | ruler / clear rulers |
| `i` | instance | Shift+F / Ctrl+F | all levels / top level |
| `e` / Ctrl+E | descend / return | F7 / F8 | DRC / LVS |
| | | F9 | EM panel |

**Verilog-A / Verilog editor**: Ctrl+S save, F7 compile, Ctrl+G go to line, Tab / Shift+Tab indent.

**Analysis**: F5 netlist and run, Esc stop the run, Ctrl+S save state.

**Waveforms**

| Key | Action | Key | Action |
|---|---|---|---|
| `f`, double-click | fit | `x` / `y` | log X / log Y (active strip) |
| Shift+F, `[` | previous zoom | `g` | grid |
| `+` (or `=`) / `-` | zoom in / zoom out | `p` | sample points |
| `z` | zoom to cursors A–B | `t` | trace table |
| `a` / `b` | cursor A / B at the mouse | `n` | navigator |
| Esc | clear cursors and selection | Delete, Backspace | delete the selected trace |
| wheel / Ctrl+wheel | zoom x / zoom y | Shift+wheel | pan x |
| drag | zoom box | middle-drag | pan |
| Alt+click (chip, eye) | show one trace alone | Enter, ↑ / ↓, Esc | calculator: evaluate, history, clear |

**Editor window**: Ctrl+W close tab, Ctrl+Tab next tab, Ctrl+1…9 go to tab, Ctrl+Shift+S save all, Ctrl+J toggle panel.

---

## 17. Files and folders

```
<workspace>/icd.json                          libraries
<library>/lib.json                            { name, tech }
<library>/<cell>/<view>/schematic.json        instances, wires, pins, labels, notes (grid 10, y up)
<library>/<cell>/<view>/symbol.json           shapes, pins, labels
<library>/<cell>/<view>/layout.json           shapes, pins, instances in nm, EM ports and setup (+ layout.gds for imports)
<library>/<cell>/<view>/config.json           top, view list, cell and instance bindings, extraction
<library>/<cell>/<view>/veriloga.json/.va     the module choice / the Verilog-A source (+ includes)
<library>/<cell>/<view>/verilog.json/.v       the module choice / the Verilog source (+ other modules)
<library>/<cell>/anastate/ana.json            the Analysis window's setup (other state views: <cell>/<name>/ana.json)
<workspace>/simulation/<lib>/<cell>/<view>/<run>/   netlists, logs, raw files
<workspace>/verify/<lib>/<cell>/{drc,lvs}/          DRC and LVS results
<workspace>/em/<lib>/<cell>/<view>/              EM model, mesh, Touchstone file, result.json, em_mesh.log, em_run.log
<workspace>/.icd_cache/                       device layouts, extractions, OSDI, Xyce plugins, Icarus designs
```

The cellview files are JSON. They can be versioned with git, and edited or generated by scripts (see `tests/demo_lib.js`).

**Paths in the files.** A workspace can be copied to another folder or machine: the paths it stores are written in a portable form, and read in every form.

| Stored path | Written as | Read |
|---|---|---|
| under the PDK root (`PDK_ROOT`) | `$PDK_ROOT/<rest>` | under the PDK root in use when the file is read; `${PDK_ROOT}/<rest>` also |
| inside the workspace | relative to the workspace folder | relative to the workspace folder |
| anywhere else | absolute | as is (files of older versions hold absolute paths; a view is rewritten in the new form when it is next saved) |

The fields are the library paths of `icd.json`, and the model files (`models[].file`) and extra include files (`includes`) of `ana.json`. The record of where a layout, Verilog-A or Verilog view was imported from (`source`) holds the workspace-relative path for a file inside the workspace, else the file name only. The Analysis window, its netlists and its logs show the resolved absolute paths; the netlists and job files in `simulation/`, `verify/` and `em/` are run outputs and hold absolute paths.

---

## 18. Settings, tools and troubleshooting

**Where the tools are found.** In Tools > Settings, else in `~/eda/tools/<tool>/bin`, else on `PATH`:

| Tool | Default location |
|---|---|
| ngspice, Magic, netgen, KLayout | `~/eda/tools/<tool>/bin`; KLayout `/usr/bin/klayout` |
| OpenVAF | `~/eda/tools/openvaf/bin/openvaf-r`, with `lib/libLLVM.so.18.1` next to it |
| Icarus Verilog | `~/eda/tools/iverilog`, built with libvvp |
| Xyce | `~/eda/tools/xyce`, with `buildxyceplugin.sh` and `admsXml` |
| openEMS Python | `~/eda/tools/openems/bin/openems-python` |
| PDKs | `~/eda/pdks` or `$PDK_ROOT` |

**Tools > Check Tools and PDKs** in the Library Manager lists them. `./install_dependencies.sh --check` reports the installation from a terminal.

**Common problems**

| Symptom | Cause and fix |
|---|---|
| "OpenVAF … not found", or OpenVAF does not start | `libLLVM.so.18.1` missing: run `install_dependencies.sh`, which puts it in `~/eda/tools/openvaf/lib` |
| "Icarus Verilog … has no libvvp.so" | the distribution's Icarus 12 cannot be used: run `install_dependencies.sh` (Icarus 13 with `--enable-libvvp`) |
| "Xyce … plugins are not built" | run `install_dependencies.sh`: it builds the IHP plugins for your Xyce |
| "… is digital, but net … is analog" | an A2D/D2A D pin reaches an analog pin or a schematic pin: connect it only to Verilog pins or other D pins |
| "… is a Verilog block: Xyce has no Verilog co-simulation" | simulate with ngspice, or bind the cell to a schematic or Verilog-A view in a config |
| A simulation fails | read the Log tab with the Errors filter, the Netlist tab, and the run folder's `ngspice.log`, `xyce.log` or `vacask.log` (run map: Open Run Folder; Session > Open Simulation Folder) |
| Magic hangs | always run with closed stdin (ICDesigner does) |
| "openEMS is not installed" | run `install_dependencies.sh` (installs openEMS into `~/eda/tools/openems`), or set openEMS Python in Tools > Settings |
| An EM port "does not touch metal" | an in-plane port's two ends must lie on shapes of its layer, a via port's box on both of its layers: check the box against the metal (em_mesh.log or em_run.log names the port, layer and end) |

**Tests.**

- `tests/run.sh <test.js> <out-dir>` runs the app headless (Xvfb) with a test script. Limits: `run.sh` stops the app after 1800 s (`ICD_TEST_TIMEOUT=<s>` to change), and the app ends a test script after 600 s unless `--test-arg timeout=<s>` asks for more; a long test needs both.
- `t_simfix.js` covers the simulation fixes through the Analysis window: Verilog import with a parameter per keyword and shifted ranges, the reset held low from t = 0 in co-simulation, a view whose `verilog.v` includes another file of its folder, a 4-way parallel co-simulation sweep on an empty cache 20 times, source values that start with a digit in ngspice, Xyce and VACASK, control lines before and after the analyses with the thread count, the CPU time of a 4-way sweep against four sequential runs, the bridge delay (a 0.5 ns pulse through a pass-through block, latency under 10 ps), the compile cache of an edited `verilog.v`, the run time limit and Stop, a cell saved during a sweep, `hiernet` (ngspice and Xyce), and the workspace lock (`--test-arg only=<groups>` runs some of them). `t_vacask_varactor.js` checks the IHP varactor in VACASK (C(V) against ngspice, transient noise) and diodes in VACASK transient noise. `node tests/simfix_test.js` checks the parameter lists, range expressions, view files, source values, the varactor shim and `tran_noiselte` without the app.
- `t_cosim.js` (co-simulation and Xyce on IHP), `t_veriloga.js` (with `--test-arg compile=1` for OpenVAF), `t_ana.js`, `t_ana2.js`, `t_layout2.js`, `t_config.js` (schematic against extracted layout, with and without parasitic capacitance), `t_hdlphy.js`, `t_move.js` and `t_ui.js` cover the functions above.
- `t_anaui.js` (the Analysis window), `t_wave.js` (the waveform viewer, on the raw files of `tests/wave_fixtures.sh`), `t_touchstone.js` (Touchstone files in the viewer, on the files of `tests/touchstone_fixtures.js`) and `t_libs.js` (the PDK scope of the Library Manager, and the start page on a scratch `Design` tree: PDK folders, the workspaces below them, New Project) drive those windows; `t_screens.js` takes the screenshots of `docs/screenshots`.
- `t_em.js` (the EM engine on the PDK inductor; `--test-arg full=1` for the 20-minute reference run) and `t_emui.js` (the layout editor's EM panel, overlay, run, stop and persistence; run with `ICD_TEST_MSGBOX=0`) cover EM simulation; `t_em_gap.js` covers the gap check, the separate mesh and run logs and the time limit on `inductor3` (mesh-only jobs and one short solve); `openems-python tests/em_gap_test.py` checks the gap check on synthetic shapes against a brute-force oracle and, in its mesh-check section, the workflow's mesh node by node against a model of openEMS's sampling, with the refinement, on fixed cases and 2000 random two-conductor layouts; `t_em_shots.js` takes its screenshots, and `t_em_toolbar.js` checks at a given `--size` that the layout toolbar keeps DRC, LVS and EM visible.
- `node tests/em_test.js` and `node tests/emview_test.js` check the EM setup, ports, validation and result figures, and the EM panel's helpers.
- `node tests/emmodel_test.js`, `node tests/emmodelview_test.js` and `node tests/emmodel_spice.js` check the EM model (topology against a brute-force nodal analysis, recovery of known elements with and without noise, the centre-tapped 3-port model and its refusals, the model views, and the impedance, noise and ring-down of the model in ngspice, Xyce and VACASK); `t_emmodel.js` and `t_emmodel3.js` (run with `ICD_TEST_MSGBOX=0`) drive Create Model for 1-, 2- and 3-port results and simulate the model views through the Analysis window.
- `python3 tests/flow_test.py <work-dir> <fixture-dir>` runs icd_flow.py's device generation, DRC, LVS and extraction jobs without the app; `python3 tests/devtally_test.py` checks the device cross-check of IHP extraction with parasitic capacitance; `python3 tests/extract_bb_test.py` the finger merging, the black-box calls, the Magic node matching, the warning texts, the dummy resistors and the rules for wiring on a black box's conductors. `t_ihp_extract.js` runs IHP extraction end to end on both paths: finger capacitance against the schematic (1 %), an inductor with its em_model view and a MIM (resonance within 0.1 %, terminal order checked at the centre tap), the varactor with wiring capacitance, the dummy resistors. Its `bbtouch` group checks the wiring rules of black boxes on both paths: wires on a pin shape and on the pin's conductor connect, wires on a conductor without a pin or on a conductor with several pins away from their pin shapes are refused with the cell, placement, layer and position, two placements in different orientations, and the warning for an unconnected pin.
- `t_ihp_regen.js` runs Regenerate Device Layouts on a three-level IHP hierarchy (a planted wrong-size MIM layout generated again and measured, the report counts, a device the PCell cannot draw, an imported GDS cell, the redraw of open views in two editor windows) and checks that LVS lists the length of a wrong-size device inside an imported cell with both values; `node tests/devicetree_test.js` checks the hierarchy walk behind it without the app (visit order, shared device layouts, a diamond, a cycle, a self-instance, missing and imported views).
- `t_ihp_rf.js` takes `inductor3`, `inductor2` and `sg13_hv_svaricap` through layout, DRC and LVS (with planted mismatches, and all eight orientations), compares the varactor's C(V) with a hand-written ngspice netlist and checks the inductor estimate; `node tests/ihp_rf_test.js` checks their symbols, netlist lines and PCell parameters without the app.
- `t_ihp_lvs.js` measures IHP device layouts from the generated GDS (MIM plates, poly resistors with 0 to 7 bends, MOSFET fingers, varactor sizes) and checks the refused ones, the plain LVS of each one-device cell, planted parameter errors and their listing, the resistance of extracted bent resistors, Check and Save, the pin warnings, the top-level label rule (a swapped pin under a block's own label) and the ports of a devices-only extraction; `node tests/ihp_lvs_test.js` checks the resistor LVS lines, the Check and Save rules, the PCell parameters and the cache key without the app.
- `t_ananf.js` runs the noise figure and S-parameter analyses on the IHP LNA (`demo_ihp lna_tb`), the other new analyses, the RF port with every simulator, an old state, and asking at Run (Cancel, the ports chosen, a testbench without ports); `node tests/analyses_test.js` checks the analysis registry (control lines, checks, the list of chosen analyses and its migration, the questions at Run) and `node tests/nf_check.js <out-dir>` the noise figure and NFmin against analytic cases and single-point decks.
- `node tests/expr_test.js`, `node tests/wave_math_test.js`, `node tests/touchstone_test.js` and `node tests/anaview_test.js` check the expression evaluator (with `yvsy`), the plot arithmetic (ticks, statistics, decimation), the Touchstone parser and its S → Z/Y conversions, and the Analysis window's helpers without the app.
- `node tests/storedpath_test.js` checks the stored form of paths in workspace files (`$PDK_ROOT/...`, workspace-relative, absolute) against hand-written cases and Node's `path` module on random paths; `tests/storedpath_app.sh <out>` runs `t_storedpath.js` three times with two PDK roots (save under one, load and simulate under the other, and a state file in the old absolute form).

---

## 19. Limits

- **Verilog-A**:
  - only scalar electrical ports can be netlisted;
  - parameters declared through macros with arguments (the CMC style, e.g. `` `MPRoz(...) ``) are compiled but not listed in the Inspector;
  - module names must be unique within a simulation.
- **Verilog**:
  - bus widths come from the module's default parameters, so overriding a width parameter needs a matching symbol;
  - `inout` ports can only connect Verilog blocks;
  - digital-only nets are not in the raw file (plot their bridged analog nets);
  - two cells cannot define modules of the same name;
  - at most 32 bits per port.
- **Analyses**:
  - Transfer function, Pole-zero, Sensitivity, Noise figure, S-parameters and the sweep variables other than frequency run with ngspice only (see [10](#10-simulators-ngspice-xyce-and-vacask));
  - Sensitivity runs only for designs of analogLib devices without RF ports: ngspice-47's sensitivity analysis fails on the PDK transistor models (IHP OSDI and SKY130 BSIM4) and on RF ports;
  - Pole-zero runs last in the deck: after a pole-zero analysis on OSDI devices (IHP) ngspice-47 stops at the next analysis. The control lines after the analyses (Simulator Options) therefore come after the pole-zero analysis; an analysis started there on an IHP design fails the same way;
  - distortion and periodic steady state are not offered: ngspice's distortion analysis returns zeros for the MOS models of both PDKs, and the ngspice build has no periodic steady-state analysis;
  - a design-variable sweep (AC, Noise, Noise figure, S-parameters) resets the circuit at every point, which discards `alter` commands of the control lines before the analyses;
  - the swept analyses and the S-parameter port renumbering are done in the ngspice control language and in ICDesigner's post-processing; the raw files of the single points (`<analysis>_sweep.raw`) stay in the run folder.
- **Xyce**: no Verilog blocks, A2D/D2A cells or ngspice control lines; SKY130 has no Xyce model library in ICDesigner. Xyce names the nodes inside subcircuits `xdut:tp`; its raw files are rewritten with ngspice's names (`xdut.tp`), so nets inside cells added as signals work with both.
- **Layout**:
  - SKY130 KLayout PCells need gdsfactory, so SKY130 devices come from Magic;
  - extraction has no wiring resistance; IHP parasitic capacitance needs Magic and is refused for layouts with devices that Magic's tech file extracts as another device than KLayout (MOS capacitors, for example; the MOS varactor is taken from KLayout instead);
  - IHP spiral inductors have no simulation model: extraction for simulation needs a model view (em_model) of the cell each one is drawn in;
  - the SVaricap PCell draws only 3.74u/0.3u and 9.74u/0.8u (Check and Save and the generator refuse other sizes); DRC density rules (`density.drc`) are not part of the DRC run;
  - IHP pin labels on GatPoly (5/25) are not read by the PDK LVS deck: put pins on a metal (LVS warns about such a label);
  - IHP poly resistors use the PCell's poly space `ps` = 0.18 µm (not a device parameter).
- **EM simulation**:
  - IHP SG13G2 only; SKY130 has no EM stackup yet;
  - passives and interconnect: devices are not modelled, only the stackup's conductors and vias;
  - one solve per port, minutes to hours each (the 1.9-million-cell inductor: 18 min); one mesh or run at a time;
  - the mesh must resolve the gaps between turns: with a cell in metal larger than about the turn spacing the turns merge in the model (a 2 µm cell on a 2.1 µm spacing gives a short);
  - Create Model takes 1- and 2-port results and 3-port results of centre-tapped inductors; 4 or more ports are refused.
- **KLayout 0.30.0**: the IHP PCells need `Shape.set_properties` (shimmed in `flow/klayout/pcell_ihp.py`); the IHP LVS deck's strict port check is missing, so pins are checked from the LVS cross-reference.
- **Speed**: a transistor-level transient of a few hundred standard cells takes minutes in ngspice.
