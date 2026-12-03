# ICDesigner

A custom-IC design environment for **SKY130** (`sky130A`) and **IHP SG13G2** (`ihp-sg13g2`): a library manager, schematic, symbol and layout editors, an analysis window and a waveform viewer, in the dark theme of HDLTool. It runs on the open-source tools: ngspice (or Xyce, or VACASK), Magic, netgen, KLayout, OpenVAF and Icarus Verilog. **vaLib**, a library of circuit-tied Verilog-A blocks (op amp, comparator, switch, sample-and-hold, VCO, PLL sampler, noise sources, ...), sits next to analogLib and simulates in VACASK with transient noise (User Guide sections 3 and 10).

| Window | What it does |
|---|---|
| **Library Manager** | Libraries, cells and views, with a console for messages from all windows. Each library is bound to one PDK; a workspace lists the reference libraries of its PDKs only. |
| **Editor** | Tabs of cellviews: **schematic**, **symbol**, **layout**, **config** (hierarchy editor), **veriloga** (Verilog-A models) and **verilog** (digital blocks). IHP SG13G2 layouts have **EM simulation** with openEMS: ports from pins, mesh preview, S-parameters and inductor figures (User Guide section 14). **Create Model…** fits a lumped R, L, C model to a 1- or 2-port inductor result and writes it as the cell's `em_model` schematic view, which ngspice, Xyce and VACASK simulate in transient, AC and noise analysis. |
| **Analysis** | The analysis window (ANA): design variables, model libraries and corners, temperatures, a list of chosen analyses set up in one Choose Analyses dialog (op, tran, dc, ac, noise, transfer function, pole-zero, sensitivity, noise figure, and S-parameters with NF, NFmin, Rn and the optimum source; ac, noise, noise figure and S-parameters also against a source, a design variable or the temperature), outputs with expressions and specs, parametric sweeps. Run asks for what an analysis still needs, such as the input and output port of the S-parameters. A run bar switches between ngspice, Xyce and VACASK and shows the progress and a map of the runs; the bottom panel holds the log (with a severity filter), the netlist and a results matrix (run × output, worst case, Min/Max/Mean, CSV). |
| **Waveforms** | Raw-file viewer: graphs per analysis, strips, dB/phase for AC, cursors A/B, a trace table (values at the cursors, min, max, peak-to-peak, mean and RMS of the visible window), a navigator, a calculator, X-Y graphs (`yvsy`: Lissajous, transfer and Nyquist plots), CSV/PNG export. |

| | |
|---|---|
| ![Schematic editor](docs/screenshots/06_schematic_editor.png) | ![Analysis window](docs/screenshots/16_ana_corners_results.png) |
| ![Layout with LVS](docs/screenshots/23_lvs_match_sky130.png) | ![Waveforms](docs/screenshots/19_waveforms_ac.png) |

More in [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md). Every function of the tool is described in the **[User Guide](docs/USER_GUIDE.md)**.

## Install

One script installs the dependencies, then builds and installs the app (Ubuntu/Debian, x86_64). The dependencies are the apt packages, ngspice, Magic and netgen built from source, Node.js, and the sky130A and IHP SG13G2 PDKs. See [INSTALL.md](INSTALL.md) for the details, the options and manual installation.

```bash
cd ICDesigner
./install_dependencies.sh                              # sudo once for apt; the rest goes into ~/eda and ~/.local
ic-designer ../Design/IHP130/LCDCO/icdesigner/ws       # the example workspace; in a project folder: ic-designer
./run.sh <workspace>                                 # or from source, no build
```

With the dependencies already in place, `./build_app.sh --install` only rebuilds the app.

**Requirements.** At run time ICDesigner uses:

- ngspice, Magic and netgen from `~/eda/tools/<tool>/bin`, else from `PATH`;
- OpenVAF-Reloaded (`openvaf-r`) from `~/eda/tools/openvaf/bin`, else from `PATH`, for Verilog-A views;
- Icarus Verilog 13 built with `--enable-libvvp`, from `~/eda/tools/iverilog`, for Verilog blocks;
- optionally Xyce (`~/eda/tools/xyce`, with plugin support and ADMS) as the second simulator;
- VACASK (`~/eda/tools/vacask`, prebuilt release) for vaLib and Verilog-A circuits with transient noise;
- openEMS (`~/eda/tools/openems`, installed by `install_dependencies.sh`) for EM simulation of IHP layouts;
- KLayout (`/usr/bin/klayout`) and `python3`;
- the PDKs in `~/eda/pdks` (or `$PDK_ROOT`).

Paths can be changed in **Tools > Settings**. **Tools > Check Tools and PDKs** lists what was found. The Chromium sandbox works the same way as in the HDLTool apps: the launcher adds `--no-sandbox` unless `chrome-sandbox` is setuid root.

## Workflow

1. **Workspace and libraries.** Choose **File > New Workspace** or **Open Workspace**: a folder with `icd.json`, the workspace file that lists the libraries. Started without a workspace argument, ICDesigner opens the workspace the current directory lies in; in a folder under a `.pdk` file without one, it offers to create a workspace there, and in a PDK folder itself a new project folder below it. A PDK folder (`Design/SKY130`, `Design/IHP130`) holds only the PDK setup files and the projects; each project is a folder below it, `Design/<PDK>/<Project>`, with its own workspace (the example: `Design/IHP130/LCDCO/icdesigner/ws`). The welcome page lists the workspaces below each PDK folder and creates new projects there (see the [Design folder convention](../README.md#design-folder)). The libraries of a project are its own. **Attach Library** is the exception: it adds any folder with a `lib.json`, including a library of another project; a library outside the workspace is stored with its absolute path, is not read-only, and its changes are written into the other project's folder. **File > New Library** binds the library to a PDK. A workspace lists the reference libraries of its PDKs (the `.pdk` file of its folder or a parent, and the PDKs of its libraries; with neither, both PDKs):
   - DEFAULT: `analogLib` (sources, R, L, C, controlled sources, switch, diode, gnd/vdd, current probe) and `vaLib`;
   - PDK: `sky130_fd_pr` and `sg13g2_pr`, the PDK devices; `sky130_fd_sc_hd` and `sg13g2_stdcell`, the standard cells, read from the PDK SPICE, Verilog and GDS.
2. **Schematic.**
   - **Drawing:** `i` instance (library and cell browser with the device parameters), `w` wire (click the corners; end on a pin or wire, or double-click), `p` pin, `l` net label, `n` note.
   - **Editing:** `q` properties, `m` move, `c` copy, `r` rotate, `Shift+X`/`Shift+Y` mirror, `u`/`Shift+U` undo/redo.
   - **Connections follow the edits.** Moving, rotating or mirroring something keeps its connections. This includes a change of orientation in the properties, and a rotation during a move.
     - Wires attached to the moved pins stretch and stay horizontal or vertical. A wire that would pull away from a T junction, a label or a pin on it gets a jog instead.
     - Wires attached at both ends move along.
     - Net labels on moved pins move with them.
     - Pins that touched directly are joined by a new wire.
     - Alt while dragging moves without stretching.
   - **Hierarchy and checks:** `e` descends, `Ctrl+E` returns. `x` runs check and save (floating pins, shorts between names, symbol/schematic pin mismatch). **Create > Symbol from Schematic** makes a box symbol.
   - **Navigation:** the Navigator lists the instances, nets and pins. Double-clicking a wire highlights its net.
3. **Simulate.** Open **Analysis** from the schematic (toolbar) or the Library Manager. Then:
   - Variables used in parameters (e.g. `vdd`) are collected by **Variables > Copy from Cellview**.
   - Pick the corners (SKY130: `tt ff ss sf fs tt_mm`; IHP: the MOS, RES, CAP, HBT and DIO sections together) and the temperatures. **Parametric sweep** takes values like `1.6 1.8 2.0` or `0:0.1:1`.
   - Outputs are signals (`v(out)`, `i(V0)`) or measures: `cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")`, `ymax`, `average`, `rms`, `risetime`, `freq`, `bw(v(out), 3)`, `ugf`, `pm`, `gm`, `db20(v(out)/v(in))`, `value(w, x)` and more. Specs such as `< 1n`, `> 60` or `40 60` are shown green or red.
   - **Analyses:** **Choose…** in the ANALYSES section opens the Choose Analyses dialog: pick a type, set it up, OK puts it into the list (User Guide section 9).
   - **Simulator:** the run bar's switch chooses ngspice, Xyce or VACASK (see 10).
   - **Run** (F5) netlists, runs the simulator (several runs in parallel, shown in the run map), fills the outputs table and the results matrix, plots the waveform outputs, and annotates the DC operating point on the schematic.
   - Runs go in `<workspace>/simulation/<lib>/<cell>/<view>/<run>/` (`input.cir`, `ngspice.log`, `*.raw`).
4. **Layout.**
   - **Layers:** the PDK layers with the KLayout `.lyp` colours and stipples (left panel; double-click shows only that layer).
   - **Shapes:** `r` rectangle, `Shift+P` polygon, `p` path, `l` label, `Shift+L` pin (a pin-layer box with its name as text: the ports for LVS), `o` via arrays from the PDK rules (a rotated variant puts the larger enclosure across).
   - **Instances:** `i` places devices, standard cells or cells.
   - **Editing and view:** `m` move, `c` copy, `s` stretch, `Shift+R` rotate, `k` ruler, `Shift+F`/`Ctrl+F` all levels / top level only.
   - **Devices** come from the PDKs' own generators: Magic's open_pdks device procedures for SKY130 and the SG13_dev KLayout PCells for IHP. They are cached in `<workspace>/.icd_cache/pcells`. **Tools > Regenerate Device Layouts** generates them again for the open view and every layout view below it, and lists each device layout, its placements, the size check and the imported GDS cells (whose devices LVS compares).
   - **Create > Devices and Pins from Schematic** places the schematic devices with their parameters, and the pins, ready to route.
5. **DRC (F7):**
   - SKY130 is checked with KLayout (`sky130A_mr.drc`, front end, back end and off-grid) plus Magic `drc(full)`; IHP with KLayout `ihp-sg13g2.drc`.
   - The DRC panel lists the rules; click a marker to zoom to it. **KLayout** opens the report in KLayout.
6. **LVS (F8)** compares the layout with the schematic of the same cell.
   - SKY130: Magic extraction (`extract unique`) and netgen with `sky130A_setup.tcl`. Netgen's "(no matching pin)" lines and property errors count as mismatches.
   - IHP: KLayout `sg13g2.lvs` with top-level pins from the text labels and taps not extracted (as with Magic/netgen).
   - Results go in `<workspace>/verify/<lib>/<cell>/{drc,lvs}/`.
7. **Mixed views (config).** A **config** view (**New Cell View**, type config) is a hierarchy editor. For each cell, or each instance, it chooses the schematic or the layout.
   - A cell bound to **layout** is simulated from its extracted netlist: devices only (Magic for SKY130, KLayout for IHP), or devices + parasitic capacitance (Magic with the PDK's tech file, on both PDKs; for IHP flat, with the devices cross-checked against KLayout's). IHP: multi-finger MOSFETs keep their finger count; a PDK inductor calls the `em_model` view of the cell it is drawn in; listed sub-cells stay black boxes bound to a view, and wiring must land on a black box's pins or on a piece of its metal that carries exactly one pin; the MOS varactor is taken from KLayout on the Magic path.
   - The layout pin names must be the symbol pin names.
   - Choose the config view in the Analysis window to simulate the mix.
8. **Verilog-A blocks.** A **veriloga** view holds a Verilog-A model of a cell. Simulation compiles it with OpenVAF to OSDI, and ngspice loads it.
   - **Create one** with **New Cell View**, type veriloga: it starts from a template module named after the cell and makes a symbol from its ports. **File > Import > Verilog-A File** copies a `.va` file into a new cell, with the files it `include`s, and makes the symbol.
   - **The editor** has syntax colouring and line numbers. The inspector lists the module's ports and parameters. **Compile** (F7) runs OpenVAF: errors go to PROBLEMS (click to go to the line) and are marked in the gutter. **Symbol from Module** regenerates the box symbol when the ports change.
   - **Netlisting.** With the default view list `schematic em_model veriloga verilog symbol`, a cell without a schematic (and without an EM model) is simulated from its Verilog-A model. A config can bind any cell or instance to its veriloga view. The instance becomes `N<name> <nets> <model>`, with `.model <model> <module> <parameters>` (one model per parameter set) and `pre_osdi <file>` in the deck. Ports are matched to symbol pins by name.
   - **Parameters** are set per instance in the inspector or with `q`. An empty field keeps the module default. A value is a SPICE number or an expression of design variables; **Copy from Cellview** collects those variables.
   - **Compilation.** The Analysis window compiles the models before each run, but only when the source (or a file in the view folder) has changed. The OSDI files go in `<workspace>/.icd_cache/osdi/<lib>/<cell>/<view>/`.
   - **Limits.** Only scalar electrical ports can be netlisted. Parameters declared through macros with arguments (the CMC style, e.g. ``` `MPRoz(...) ```) are not listed in the inspector, though OpenVAF compiles them. Each module name must be unique within a simulation. LVS refuses Verilog-A instances, because they contain no devices.
9. **Mixed-signal: Verilog blocks with the analog circuit.** A **verilog** view holds a digital block in Verilog. ngspice runs it in Icarus Verilog through the XSPICE `d_cosim` element, in step with the analog simulation.
   - **Create one** with **New Cell View**, type verilog (a template counter), or **File > Import > Verilog File**. The symbol has one pin per bit: a port `code[3:0]` gives pins `code[3]` … `code[0]`. The editor compiles with Icarus (F7) to check the code.
   - **Digital and analog nets.** A net whose pins are all digital (Verilog block pins, or the D pins of A2D/D2A cells) and that is not a pin of the schematic stays a digital (event) net. Any other net is analog. A Verilog pin on an analog net gets a bridge:
     - an input gets an A/D bridge: 1 above the threshold, 0 below;
     - an output gets a D/A bridge: an ideal source at the logic levels, with rise and fall times.
   - **Bridge settings** are instance parameters, under MIXED-SIGNAL BRIDGES in the inspector: `vlo`, `vhi` (default: the PDK supply, 1.2 V for IHP), `vth` (default the middle), `tr`, `tf`, and the `d_cosim` output delay.
   - **A2D and D2A cells** in analogLib place a bridge explicitly, with its own threshold and hysteresis, or levels and edges. Their D pin may only meet digital pins.
   - **Verilog parameters** are set per instance. They are fixed when Icarus compiles, so a value must be a number, or a design variable (its value is used).
   - **One Icarus simulation per run.** ngspice loads Icarus's `libvvp` globally, and one `libvvp` runs one simulation. So ICDesigner writes a wrapper module, `icd_cosim.v`, that instantiates every Verilog block of the hierarchy, one per occurrence. One `d_cosim` element at the top connects the wrapper to the blocks' digital nodes by their hierarchical names. The bridges stay in each block's subcircuit.
   - **Files.** The Analysis window compiles the design, cached in `.icd_cache/vvp/cosim`. It puts `icd_cosim.vvp` and links to `libvvp.so` and `ivlng.vpi` in the run folder, because ngspice lowercases the netlist line, paths included.
   - **Limits.**
     - Bus widths come from the module's default parameters, so overriding a width parameter needs a matching symbol.
     - `inout` ports can only connect Verilog blocks.
     - Digital-only nets are not in the raw file; plot their bridged analog nets instead.
     - Two cells cannot define modules of the same name.
     - Xyce has no Verilog co-simulation.
10. **Xyce.** Choose **Xyce** in the simulator switch of the Analysis window.
    - **IHP** uses the PDK's Xyce model library (`libs.tech/xyce/models`, with the same corner sections) and the IHP Verilog-A models (PSP 103, R3, MOSVAR) as Xyce plugins. `install_dependencies.sh` builds the plugins for the installed Xyce into `~/eda/tools/xyce/plugins/ihp-sg13g2`.
    - **Runs.** Xyce runs one analysis per netlist, so each enabled analysis is its own deck (`op.cir`, `tran.cir`, …) and raw file. The outputs, corners, sweeps and annotation work as with ngspice.
    - **veriloga views** are compiled with ADMS (`buildxyceplugin`) into a plugin (`.icd_cache/xyce`) and netlisted as `Y<module>` devices. Parameters declared `(* type="instance" *)` go on the instance line, the others on the `.model` line.
    - **Not supported:** Verilog blocks, A2D/D2A cells, and the ngspice control lines. The netlister reports them.
11. **HDLPhy designs.** **File > Import > HDLPhy Design** reads a project folder (with `hdlphy.json`) or `hdlphy_run/<top>` and creates a cell with three views, in a library of the run's PDK:
   - **layout**: `final.gds`, drawn below the editable shapes;
   - **schematic**: from `final_pg.v`, the power-aware netlist that matches the layout. The PDK standard cells are connected by net labels. Fill and tap cells are left out (they have no devices); decaps stay, so LVS compares them.
   - **symbol**: generated from the ports.

   Place the symbol in an analog schematic and simulate the block at transistor level (the standard-cell SPICE models are included), or bind it to its layout in a config. Both PDKs support the import, LVS, transistor-level simulation and the layout in a config:
   - **SKY130:** `sky130_fd_sc_hd`; LVS with Magic and netgen; the layout extracted by Magic.
   - **IHP SG13G2:** `sg13g2_stdcell` (no tap cells; `sg13g2_fill_*` left out); LVS with KLayout `sg13g2.lvs`, top-level pin names included; the layout extracted by KLayout (devices only) or Magic (with parasitic capacitance). MASH11DSM: LVS 3034 = 3034 devices; its transistor-level transient matches the RTL.

   **File > Import > GDS** imports any GDS as a layout view.

## Files

```
<workspace>/icd.json                        libraries
<library>/lib.json                          { name, tech }
<library>/<cell>/<view>/schematic.json      instances, wires, pins, labels, notes (schematic units, grid 10, y up)
<library>/<cell>/<view>/symbol.json         shapes, pins, labels
<library>/<cell>/<view>/layout.json         shapes, pins, instances in nm (+ layout.gds for imported layouts)
<library>/<cell>/<view>/config.json         top, view list, cell/instance bindings, extraction
<library>/<cell>/<view>/veriloga.json       { module } (the module of the file to use; default: the one named like the cell, else the last)
<library>/<cell>/<view>/veriloga.va         Verilog-A source (+ the files it includes)
<library>/<cell>/<view>/verilog.json        { module }
<library>/<cell>/<view>/verilog.v           Verilog source (+ other modules and includes in the folder)
<library>/<cell>/anastate/ana.json          the Analysis window's setup
```

`flow/icd_flow.py` drives the tools: device generation, DRC, LVS and extraction. Each step is a JSON job, and the driver can also be run without the app. `flow/spiceinit/sky130A/.spiceinit` is the ngspice init for SKY130 (`ngbehavior=hsa`, `enable_noisy_r`); IHP uses the PDK's `.spiceinit` (OSDI models).

## Notes

- **SKY130 units.** W and L are µm without a suffix (`W=1 L=0.15`), as in the PDK models; check and save warns about a `u` suffix. The MOSFET lines carry the same `ad/as/pd/ps/nrd/nrs` expressions as the PDK's xschem symbols. IHP uses SI values (`w=1u l=0.13u`).
- **KLayout 0.30.0.**
  - The IHP PCells call `Shape.set_properties`, which this version lacks; `flow/klayout/pcell_ihp.py` adds it.
  - The IHP LVS deck's strict port check (`flag_missing_ports`) is also missing, so the LVS runs with `ignore_top_ports_mismatch` and checks the pins from the lvsdb cross-reference: every pin pair must match and carry the same name on both sides.
- **SKY130 KLayout PCells** need gdsfactory, which is not installed, so SKY130 devices come from Magic.
- The Magic MOSFETs have gate contacts at both ends. An unconnected gate contact's met1 is below the 0.083 µm² area rule until something is connected to it.
- Extraction has no wiring resistance. IHP parasitic capacitance needs Magic and is refused when Magic and KLayout extract different devices (MOS capacitors, for example): use "devices only" for such a layout.
- A transistor-level transient of a few hundred standard cells takes minutes in ngspice.

## Tests

`tests/` holds the scripted checks used during development. Run one with `tests/run.sh <test.js> <out-dir>`, which runs the app under Xvfb; the scripts build demo libraries and drive the windows.

- `t_ana.js`: inverter transient on both PDKs.
- `t_ana2.js`: corners × temperatures, RC AC against theory, sweep.
- `t_anaui.js`: the Analysis window's list of chosen analyses, the Choose Analyses dialog and the outputs and results views. `t_ananf.js`: the noise figure and S-parameter analyses on the IHP LNA (NFmin 0.0707 dB at VG = 0.925 V) and asking at Run; `analyses_test.js` and `nf_check.js` (node): the analysis registry and the noise figure against analytic cases.
- `t_layout2.js`: routed inverters, DRC clean and LVS matched on both PDKs.
- `t_config.js`: the inverter simulated from its extracted layout (IHP: devices only and with parasitic capacitance).
- `t_ihp_extract.js`: IHP extraction on both paths: finger capacitance against the schematic, an inductor with its em_model view and a MIM (resonance), the varactor with wiring capacitance, dummy poly resistors, and (group `bbtouch`) the wiring rules of black boxes.
- `t_ihp_regen.js`: Regenerate Device Layouts on a three-level IHP hierarchy (a planted wrong-size layout generated again and measured, the report, the redraw of open views) and the LVS parameter check inside an imported GDS cell. `devicetree_test.js` (node): the hierarchy walk behind it, without the app.
- `t_hdlphy.js`: HDLPhy import, LVS and a mixed-signal transient.
- `t_hdlphy_ihp.js`: an IHP HDLPhy run (`--test-arg hdlphyRun=<folder>`): import through the dialog, cell and net counts against `final_pg.v`, LVS with three planted faults, and the transistor-level transient (schematic, extracted layout, extracted layout with capacitance) against Icarus Verilog. `t_hdlphy_ihp_shots.js` takes screenshots 82–87.
- `t_ui.js`: editing with synthetic mouse and key events.
- `t_cosim.js`: on IHP, a tracking-ADC loop:
  - a Verilog counter drives an R-2R DAC through automatic D2A bridges;
  - an IHP transistor comparator returns through an automatic A2D;
  - the clock comes through the IHP inverter, and the reset through an explicit A2D;
  - a second Verilog block, on a digital-only net, leaves through an explicit D2A;
  - it settles to codes 6/7 (0.450/0.525 V, average = vin).
  The same file runs the IHP inverter and an RC low-pass in Xyce against ngspice, and a Verilog-A amplifier as a Xyce plugin.
- `t_veriloga.js`: a Verilog-A cell from the template, its symbol, and its netlist (N line, `.model` with a design variable, `pre_osdi`). IHP's `r3_cmc.va` is imported and simulated with the PDK's compiled OSDI; LVS refuses a Verilog-A instance. `--test-arg compile=1` also compiles the template with OpenVAF and checks the simulated gain.
- `t_move.js`: moves, rotations, mirrors and orientation changes keep the connectivity (the net partition) and the wires orthogonal. `t_move_shots.js` takes pictures of the results.
- `t_screens.js`: takes the screenshots in `docs/screenshots` (into its out-dir).
- `t_em_gap.js`: the EM runner on the PDK's `inductor3` (w = 12 µm, s = 2.1 µm, d = 230 µm): the gap check refuses a 2 µm cell (across its 45° edges, any cell of at most 1.48 µm resolves the 2.1 µm spacing), warns at 1.4 µm and passes at 1 µm; a 3 s time limit flags the run not converged; a mesh after a run keeps `em_run.log`. Mesh-only jobs and one short solve, about 2 minutes.
- `em_gap_test.py` (run with `~/eda/tools/openems/bin/openems-python`): the gap check of `flow/em/icd_openems.py` on synthetic shapes (notches, corners, octagonal rings) and against a brute-force oracle of the effective gap on random rectangles; the levels against the cell for axis-parallel and 45° gaps; the mesh check, which tests the workflow's mesh node by node and splits the cells that would merge a resolvable gap (fixed cases and 2000 random two-conductor layouts). Optional arguments `<file.gds> <cell µm>` print the gaps of a real layout.
- `flow_test.py`: icd_flow.py without the app. `devtally_test.py`: the device cross-check of IHP extraction with parasitic capacitance. `extract_names_test.py`: the port names of IHP extraction (top-cell labels only). `extract_bb_test.py`: finger merging, black-box calls, Magic node matching, warning texts, dummy resistors and the rules for wiring on a black box's conductors in IHP extraction.
- `gds_roundtrip.js` and `gds_xor.py`: the GDS reader and writer.

## Third-Party Components

| Component | Where | Licence | Licence text |
|---|---|---|---|
| Codicons icon font (`codicon.ttf`) | `src/vendor/` | CC BY 4.0 | `src/vendor/LICENSE` |
| Codicons stylesheet (`codicon.css`) | `src/vendor/` | MIT | `src/vendor/LICENSE-CODE`, and the copyright header of `codicon.css` |
| ngspice start-up file for sky130A (`.spiceinit`), from [IIC-OSIC-TOOLS](https://github.com/iic-jku/IIC-OSIC-TOOLS) (H. Pretl, G. Zachl, S. Dorrer, doi:10.5281/zenodo.14387234) | `flow/spiceinit/sky130A/` | Apache-2.0 | `LICENSES/Apache-2.0.txt` at the repository root |

The packaged app (`build_app.sh`) also contains Electron and Chromium, under their own licences, which electron-builder puts beside the executable (`LICENSE.electron.txt`, `LICENSES.chromium.html`). The PDKs, the simulators and the layout tools are not part of this repository: ICDesigner calls the installed copies.

## Licence

MIT, see `LICENSE` at the repository root.
