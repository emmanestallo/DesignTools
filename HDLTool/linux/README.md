# HDLTool for Linux

Three Electron apps with the same editor-style interface and themes as the macOS and Windows versions:

| App | Command | What it does |
|---|---|---|
| **HDL Simulator** | `hdl-simulator` | Verilog/SystemVerilog/VHDL editor (**Coder**) and visual testbench builder (**Tester**); simulates with Icarus Verilog. |
| **HDL Viewer** | `hdl-viewer` | VCD waveform viewer (digital and analog display). |
| **HDLPhy** | `hdl-phy` | Synthesis, place-and-route and sign-off (DRC, LVS) of a Verilog design on **SKY130** (`sky130_fd_sc_hd`) or **IHP SG13G2** (`sg13g2_stdcell`), with a **Schematic** tab (after synthesis) and a **Layout** tab (after place and route). |

HDL Simulator and HDL Viewer are the Windows apps' sources (Electron 44.7.0), adapted for Linux: Ctrl shortcuts, Linux tool locations, *Show in File Manager*, and HDL Viewer discovery (`hdl-viewer` on PATH, `~/.local/opt`, `/opt`, or `../HDLViewer` when running from source).

## Requirements

- **Node.js** (npm) to build or run from source. At the repository root, `setup/install-eda-tools.sh digital` unpacks it into `~/eda/tools/node`, or use `sudo apt install nodejs npm`. The scripts below use `~/eda/tools/node` when it exists.
- **HDL Simulator:** Icarus Verilog (`sudo apt install iverilog`). Verilator and GHDL are optional.
- **HDLPhy:** yosys, OpenROAD, KLayout, Magic and netgen, plus the sky130A and/or ihp-sg13g2 PDK in `~/eda/pdks` (or `$PDK_ROOT`).
  - `setup/install-eda-tools.sh digital` builds yosys and OpenROAD into `~/eda/tools`, without root.
  - KLayout comes from apt.
  - HDLPhy also finds the tools in the OSS CAD Suite or on PATH.

## Install

The combined installer at the repository root, `./install.sh --digital`, installs the requirements above and the three apps; see [`INSTALL.md`](../../INSTALL.md). With the requirements already installed, `build_apps.sh` builds and installs the apps alone:

```bash
cd HDLTool/linux                   # from the root of the DesignTools checkout
./build_apps.sh --install          # all three apps; or e.g. ./build_apps.sh --install hdl-phy
```

This builds each app with electron-builder (`<app>/dist/linux-unpacked`) and installs it for the current user:

- the app goes in `~/.local/opt/<app>`;
- a launcher goes in `~/.local/bin/<app>`;
- a menu entry and icon go in `~/.local/share`.

`--package` also writes `.deb` and `.tar.gz` packages to `<app>/dist`. `--uninstall` removes the installed files.

To run from source without building, use `./run.sh hdl-simulator`, `./run.sh hdl-viewer file.vcd` or `./run.sh hdl-phy path/to/design`.

**Sandbox.** Ubuntu 24.04 and later restrict the user-namespace sandbox. Chromium's fallback, `chrome-sandbox`, must be owned by root with mode 4755. Until that is set up, the launchers start the apps with `--no-sandbox`. The apps only load their own local pages. To keep the sandbox on:

```bash
sudo chown root:root ~/.local/opt/<app>/chrome-sandbox && sudo chmod 4755 ~/.local/opt/<app>/chrome-sandbox
```

## HDLPhy

Open a folder of Verilog files: **Open Folder**, drag it onto the window, or run `hdl-phy <folder>`. Then:

1. In the Design view, tick the source files, pick the top module and the clock port and period. Each section of the view (Sources, Top Module, Floorplan, Pins, Timing, Technology) folds with a click on its header, and the view remembers which sections are folded; with all sections open, the form fits a 1600 × 1000 window. Hover over a setting for its explanation. Adjust the floorplan if needed: utilization, aspect ratio, core margin and placement density. Under **Pins**, choose the die edge for the inputs, the outputs and the clock (left, right, top, bottom, or any edge). Left/right pins are on the horizontal pin layer, top/bottom pins on the vertical one (SKY130 met3/met2, IHP Metal3/Metal2), and the die grows if an edge is too short for its pins. **Bus order** keeps the bits of each bus together and in index order along the edge: bit 0 at the bottom (left/right edges) or on the left (top/bottom edges), or the reverse. Under **Technology**, choose the **PDK** (SkyWater SKY130 or IHP SG13G2), see its standard-cell **Library**, and pick the **Timing corner** (every corner with a liberty file; the library's default is first and marked). A PDK whose files are missing is listed but cannot be chosen; a note under the list names the missing files or the folder searched. Changing the PDK sets the library and corner to that PDK's defaults and the dont-use cells back to the PDK's list, and keeps all other settings. Under **Timing**, set the clock uncertainty of setup and of hold checks and, optionally, an SDC file appended to the generated constraints; under **Technology**, **Dont-use** lists the cells synthesis and placement must not use (empty: the PDK's list), and for IHP SG13G2 **Set/reset FF** allows the set/reset flip-flop `sg13g2_sdfbbp_1`. See [Timing constraints and sign-off timing](#timing-constraints-and-sign-off-timing) and [Dont-use cells](#dont-use-cells-and-the-ihp-setreset-flip-flop).
2. Press **Run Flow**, or F5. The Flow view shows the stages, and the Output panel streams the tool output. **Run DRC + LVS** (F6, or the checklist button in the title bar) runs only the two sign-off stages on the existing GDS:

   | Stage | Tool | Result |
   |---|---|---|
   | Synthesis | yosys | RTL view (`rtl.json`), gate-level netlist (`netlist.v`, `gate.json`), area report |
   | Floorplan | OpenROAD | die and core sized from the cell area, rows, tracks, tap/end-cap cells (SKY130), power grid |
   | Placement | OpenROAD | global placement, I/O pins on the chosen edges, electrical repair, detailed placement |
   | Clock Tree | OpenROAD | clock tree synthesis (skipped without a clock), setup and hold repair at the slow, typical and fast corners |
   | Routing | OpenROAD | global routing, a second setup and hold repair with the global-routing parasitics, detailed routing, decap/fill cells, power-grid check, timing/power/area reports, sign-off timing at the slow, typical and fast corners (OpenRCX parasitics) |
   | GDS | KLayout | `final.gds` (DEF + cell GDS) and the geometry the Layout tab draws |
   | DRC | KLayout, Magic | full DRC of `final.gds` with the PDK's KLayout deck and Magic's `drc(full)` rules |
   | LVS | SKY130: Magic, netgen; IHP: KLayout | `final.gds` against the power-aware netlist `final_pg.v` (cells from the PDK's transistor netlists) |

   The layers, cells and decks of each stage depend on the PDK; see [PDK choice](#pdk-choice).

3. Switch between the two title-bar tabs (Ctrl+1 / Ctrl+2):
   - **Schematic.** The netlist drawn with gate symbols: either **RTL** (elaborated, before mapping) or **Gate level** (labelled with the PDK, for example **Gate level (IHP SG13G2)**). Both libraries' logic gates, AOI/OAI gates, multiplexers, flip-flops, latches, tri-state, tie and clock-gate cells have symbols; a cell without one is a box with its pin names. Click a cell to see its pins and nets, click a wire to highlight its net, and double-click a submodule to open it.
   - **Layout.** The routed layout in the PDK's layer colors and names (from its KLayout layer properties). It has a layer list (click to toggle, Alt+click for only that layer), cell outlines and names, pin labels, and the coordinates and instance under the cursor. Use **Show** to switch to the floorplan, placement or clock-tree result, and **KLayout** to open the GDS with the PDK's layer properties and, after DRC, the KLayout DRC markers.
   - Cross-probing: *Find in Layout* from a schematic cell, *Show in Schematic* from a layout cell.

   The status bar shows the selected PDK; the Flow and Reports views name the PDK, library and corner of the results, and the DRC and LVS tools of that PDK.

Settings are kept in `<folder>/hdlphy.json`, and results in `<folder>/hdlphy_run/<top>/`:

- `results/`: netlists, ODB/DEF per stage, `final.gds`;
- `reports/`: timing, power, area, router DRC, `metrics.json`, `timing_signoff.rpt` (setup and hold slack per corner, and the worst paths of each corner; the extracted parasitics are `results/final.spef`); sign-off: `signoff_drc.rpt` (DRC engines, per rule, rules checked), `drc_klayout.lyrdb`, `drc_magic.rpt` (locations in µm), `lvs.rpt`, `lvs.json` (IHP also `lvs.lvsdb`, the KLayout cross-reference);
- `logs/`;
- `tmp/`: working folders; `tmp/synth` is the folder yosys runs in, with links `src` (the folder that holds the sources), `liberty.lib`, `results`, `reports` and the techmap files.

**Repeatability.** The same sources and settings give the same GDS content and metrics in any project and run folder, and under any machine load. yosys therefore reads and writes only through the fixed links of `tmp/synth`: with absolute paths in its script, yosys 0.71 numbered the netlist's wires differently when a folder path had another length, and the routed result followed. The regression tests run the counter and the LCDCO block in two folders and compare them.

A run folder holds the results of one PDK, library and corner, recorded in `reports/metrics.json` under `run`. A run that starts after synthesis (`--from place`, **Run DRC + LVS**, and so on) with a different PDK, library or corner is refused, with a message to run the whole flow from synthesis; the existing results are left unchanged. The export of an intermediate layout view (`view`) is refused in the same way. Folders written before this record existed count as SKY130 `sky130_fd_sc_hd` with an unknown corner.

**Results of another technology.** When the design is set to another PDK, library or corner than the results in the run folder were made with, the app keeps showing those results, labelled with their own technology:

- **Notice:** the Design, Flow and Reports views and both tabs show a warning strip that names both technologies, for example "The results shown were made with SKY130 (sky130_fd_sc_hd); the design is now set to IHP SG13G2 (sg13g2_stdcell, typ_1p20V_25C)", with a **Run Full Flow** button; the status bar adds "Results: SKY130 (...)".
- **Labels:** the stage tools, the gate-level button, the sign-off rows and the KLayout layer properties follow the PDK of the results.
- **Actions:** **Run Flow** and **Run Full Flow** start at synthesis and rebuild the folder. **Run DRC + LVS**, the single-stage buttons and the stage menu entries after Synthesis are off; F6 and the remaining paths answer with the reason. **Show** displays the layout views exported earlier and does not export new ones.

### PDK choice

The config keys `pdk`, `scl` (standard-cell library) and `corner` select the technology. Without `scl` and `corner`, the PDK's default library and that library's default corner apply. An unknown PDK, or a library or corner that does not belong to the PDK, stops the run with the list of valid choices.

| Key | SKY130 | IHP SG13G2 |
|---|---|---|
| `pdk` | `sky130A` (default) | `ihp-sg13g2` |
| `scl` | `sky130_fd_sc_hd` | `sg13g2_stdcell` |
| `corner` (default first) | `tt_025C_1v80`; every corner with a liberty file in `libs.ref/sky130_fd_sc_hd/lib`, e.g. `ss_100C_1v60`, `ff_n40C_1v95` | `typ_1p20V_25C`; `fast_1p32V_m40C`, `slow_1p08V_125C`, and the 1.5 V corners `typ_1p50V_25C`, `fast_1p65V_m40C`, `slow_1p35V_125C` |

The settings of each PDK follow its LibreLane configuration (`libs.tech/librelane/config.tcl` and `libs.tech/librelane/<scl>/config.tcl`). The flow keeps them in one table, `PDKS` in `hdlphy_flow.py`:

| Item | SKY130 `sky130_fd_sc_hd` | IHP SG13G2 `sg13g2_stdcell` |
|---|---|---|
| Placement site | `unithd`, 0.46 × 2.72 µm | `CoreSite`, 0.48 × 3.78 µm (read from the LEF) |
| Tie, buffer, driving cell | `conb_1`, `buf_2`, `inv_2` | `tiehi` / `tielo`, `buf_1`, `buf_4` |
| Output load | 33.442 fF | 6.0 fF |
| Tap and end-cap cells | `tapvpwrvgnd_1` every 13 µm, `decap_3` | none |
| Clock tree buffers | root `clkbuf_16`; `clkbuf_4`, `clkbuf_8` | root `buf_16`; `buf_8`, `buf_4`, `buf_2` |
| Fill cells | `decap_*`, `fill_*` | `decap_*`, `fill_1`, `fill_2` |
| I/O pin layers (left/right, top/bottom) | met3, met2 | Metal3, Metal2 |
| Routing layers | met1–met5 | Metal2–TopMetal2 |
| Wire parasitics | technology LEF | LibreLane's per-layer and per-via values |
| Cell power pins → nets | VPWR, VPB → VPWR; VGND, VNB → VGND | VDD → VPWR; VSS → VGND |
| Power rails | met1, 0.48 µm | Metal1, 0.44 µm |
| Power stripes | met4 vertical, met5 horizontal; 1.6 µm wide, 1.7 µm apart | TopMetal1 vertical, TopMetal2 horizontal; 2.2 µm wide, 4.0 µm apart |
| Stripe pitch | half the core side, 13.6–153.6 µm | half the core side, 16.0–75.6 µm |
| Smallest core side | 30 µm (`min_core_um`); at least 8.3 µm | 30 µm (`min_core_um`); at least 12.4 µm |
| DRC, KLayout | `sky130A_mr.drc`: front end, back end, off-grid | `ihp-sg13g2.drc`: main rule tables (FEOL, BEOL, off-grid, angle, pin, forbidden layers), recommended rules off |
| DRC, Magic | `drc(full)` | `drc(full)` |
| LVS | Magic extraction, netgen with `sky130A_setup.tcl` | KLayout with the PDK's `sg13g2.lvs`, cells from `sg13g2_stdcell.cdl` |

Notes on the table:

- **Stripe pitch:** LibreLane's pitch is larger than small blocks, so the flow uses half the core side within the limits above, which gives about two stripe pairs across the core.
- **Smallest core side:** below the lower limit one power/ground stripe pair (offset, two stripes, spacing) does not fit, and OpenROAD stops. A smaller `min_core_um` is raised to the limit, with a note in the Floorplan log.
- **IHP core origin:** the core's lower edge is a whole number of rows above the die edge, because OpenROAD moves it there otherwise and the core loses a row.
- **IHP DRC tables:** density, antenna and the deck's untested extra rules (`sg13g2_maximal.drc`) are separate decks and are not run; `signoff_drc.rpt` lists the rule tables that ran and the number of rules checked (549 with the PDK used here).
- **IHP LVS:** `final_pg.v` is written as SPICE (`results/final_pg.spice`) with each cell's pins in the order of its `.SUBCKT` line in the CDL; a cell without a CDL subcircuit, or a pin the cell does not have, stops the stage. Fill cells contain no devices and are dropped on both sides; decap cells are compared. KLayout 0.30.0 lacks the deck's strict top-pin check (`flag_missing_ports`), so the deck runs with `ignore_top_ports_mismatch` and the flow checks the top-level pins by name from the cross-reference.

### Sign-off

DRC and LVS need Magic and netgen (`~/eda/tools/magic`, `~/eda/tools/netgen`) besides KLayout. DRC errors or an LVS mismatch do not stop the run: both stages finish, the Flow view marks them with a warning, the Reports view lists what they found, and the run ends with exit code 3 and the list. A sign-off timing violation does not stop the run either: the Routing stage is marked with the violation, the later stages run, and the run ends with exit code 4 (see [Exit codes](#exit-codes)). The **KLayout** button in the Layout tab opens the GDS with the KLayout DRC markers loaded. Metal density and fill are not checked: they are chip-level checks.

LVS also fails when a pin label sits on pieces of metal that are not connected to each other, such as a power stripe cut off from the grid, because both netgen and KLayout can still report a match there:

- **SKY130:** Magic's `extract unique` names the pieces `VPWR_uq0` and so on.
- **IHP:** every stripe of a power pin carries a label in `final.gds`, and a metal-only connectivity check (`klayout/label_nets.py`) lists every label name found on more than one net. KLayout's deck alone drops a piece that connects to no device before comparing.

The power grid is a block (macro) grid: rails along the rows, vertical and horizontal stripes, and VPWR/VGND pins on the stripes. There is no core ring and there are no power pins on the die edge. Every stage connects the power pins of the cells it adds, so `final_pg.v` is complete. The routing stage checks the grid (`check_power_grid`) and counts unconnected power pins. The Reports view shows the result as **Power grid**.

In `hdlphy.json` the pin edges are `pin_input_side`, `pin_output_side` and `pin_clock_side`. Each one is `any`, `left`, `right`, `top` or `bottom`; the clock can also be `inputs`, to follow the inputs. Inout pins are always placed automatically. `pin_bus_order` is `free` (the pin placer orders the bits for the shortest wires), `ascending` (bit index rising up the left/right edges and rightwards along the top/bottom edges) or `descending`.

### Timing constraints and sign-off timing

The flow writes `results/constraints.sdc` before every OpenROAD stage: the clock (`clock_port`, `clock_period_ns`; a virtual clock without a clock port), the clock uncertainty, input and output delays of 20 % of the period, the PDK's driving cell and output load, a fan-out limit of 10 and a transition limit of 0.75 ns. Synthesis, placement and clock tree synthesis use the configured corner (`corner`); the timing repair uses the repair corners, by default the sign-off corners.

| Key | Default | Meaning |
|---|---|---|
| `clock_uncertainty_setup_ns` | `0.25` | clock uncertainty of setup (and recovery) checks, ns |
| `clock_uncertainty_hold_ns` | `0.25` | clock uncertainty of hold (and removal) checks, ns; the hold repair uses it too |
| `extra_sdc` | none | SDC file appended to the generated constraints, path relative to `hdlphy.json` (the app stores it so); a missing file stops the run with its name |
| `signoff_corners` | the library's set | corners of the sign-off timing report; `[]` turns the report off |
| `repair_corners` | the sign-off corners | corners the timing repair optimizes for; a list replaces the default; `[]` or the configured corner alone is the single-corner repair of earlier versions |
| `repair_hold_margin_ns` | `0.05` | hold slack the timing repair aims for beyond zero at every repair corner, ns |

- **Uncertainty:** the default of both keys is the former single value, so old projects give the same results. A hold check compares two edges of the same clock cycle: clock jitter does not enter it, and the skew is already part of the propagated clock tree, so a smaller hold uncertainty is usually justified.
- **Appended SDC:** the file is copied into `constraints.sdc` after the generated commands, so its commands take precedence; for example `set_output_delay 1.2 -clock core_clock [get_ports {sel_lo[*]}]` replaces the default output delay of those pins. The generated file defines the clock `core_clock` and the Tcl variables `period` and `inputs` (inputs without the clock). It takes effect from Floorplan.
- **Timing repair:** OpenROAD's `repair_timing` runs twice: in the Clock Tree stage after clock tree synthesis, with parasitics estimated from the placement, and in the Routing stage after global routing, with the global-routing parasitics. After the second pass the cells it changed are legalized and their nets are routed again (incremental global routing) before detailed routing. Both passes see every repair corner at once, one OpenSTA scene per corner (`define_scene`): setup is repaired against the slow corner and hold against the fast corner, and, as with a single corner, a hold buffer is not inserted where it would cause a setup violation. The repair aims for `repair_hold_margin_ns` of hold slack beyond zero, which covers the difference between the estimated parasitics of the repair and the extracted parasitics of the sign-off. Clock tree synthesis and the power report use the configured corner. The stage logs name the repair corners and the worst setup and hold slack of each corner before and after each pass (lines `HDLPhy: cts-before-repair, ...`); `metrics.json` records the corners and the margin under `cts` and `route` (`repair_corners`, `repair_hold_margin_ns`).
  - *Example:* the LCDCO fine-tuning block (`HDLPhy/tests/designs/dco_fine_dsm.v`, 5 ns clock, 0.25 ns hold uncertainty) has a hold slack of −0.039 ns at `fast_1p32V_m40C` after a repair at `typ_1p20V_25C` only (`"repair_corners": ["typ_1p20V_25C"]`, 10 hold buffers). The default repair inserts 25 hold buffers (+245 µm² cell area, +4.5 %) and gives a hold slack of +0.032 ns at the fast corner; the setup slack at the slow corner stays at +0.976 ns (+0.977 ns with the single-corner repair).
  - *Limit:* the repair works on estimated parasitics. When the extracted parasitics of the sign-off differ from the estimate by more than the margin, the sign-off can still show a small negative hold slack; the run then ends with exit code 4, and a larger `repair_hold_margin_ns` closes it. A constraint that no repair can meet (a clock period shorter than the logic delay) also ends with exit code 4.
- **Sign-off timing:** after routing, OpenRCX extracts the parasitics of the routed wires with the PDK's LibreLane rules (the nominal OpenRCX rules in `libs.tech/librelane` of SKY130, `IHP_rcx_patterns.rules` of IHP; without rules, the placement-based estimate is used), and OpenSTA reports setup and hold slack at each corner. The default corners are the library's set that holds the configured corner, as in LibreLane's `STA_CORNERS`:

  | Library | Slow (setup) | Typical | Fast (hold) |
  |---|---|---|---|
  | `sky130_fd_sc_hd` | `ss_100C_1v60` | `tt_025C_1v80` | `ff_n40C_1v95` |
  | `sg13g2_stdcell`, 1.2 V | `slow_1p08V_125C` | `typ_1p20V_25C` | `fast_1p32V_m40C` |
  | `sg13g2_stdcell`, 1.5 V | `slow_1p35V_125C` | `typ_1p50V_25C` | `fast_1p65V_m40C` |

  A corner outside these sets is added to the library's first set. The report checks setup and hold at every corner. The metrics `cts_wns`, `cts_whs`, `route_wns` and `route_whs` are the worst slack over the repair corners with estimated parasitics (placement and global routing); with a single repair corner they are those of that corner.
- **Results:** `metrics.json` holds `route.signoff` with `parasitics`, `uncertainty_setup_ns`, `uncertainty_hold_ns`, `corners` (one entry per corner: `corner`, `role` = `setup`, `typical`, `hold` or `other`, `setup_wns`, `setup_tns`, `hold_whs`, `hold_tns`, in ns; `null` when the corner has no timing path), the worst values `setup_wns`, `setup_corner`, `hold_whs`, `hold_corner`, `timing_met` (`true` when no corner has a negative setup or hold slack) and `violations` (one entry per negative slack: `corner`, `check` = `setup` or `hold`, `slack_ns`). The Reports view shows the worst setup and hold slack with their corner and a table of all corners; the Routing row of the Flow view shows both worst values. Negative slack is shown in red, the Routing stage carries a warning that names each violation, and the run ends with exit code 4 and the message "timing not met". The results stay complete and viewable.

### Dont-use cells and the IHP set/reset flip-flop

`dont_use` lists the cells that synthesis (yosys `dfflibmap` and `abc`) and the OpenROAD stages (`set_dont_use`) must not use, as cell names or glob patterns. Without the key, the PDK's list applies (`libs.tech/librelane/<scl>/synth_exclude(d).cells`); a list replaces it, so it must repeat the PDK's entries that are still wanted. The app's **Dont-use** field writes the key; an empty field removes it.

- **Why `sg13g2_sdfbbp_1` is excluded:** it is the only set/reset flip-flop of `sg13g2_stdcell`. IHP marks it obsolete and not recommended (`sg13g2_stdcell` release notes, rev 0.1.3; its liberty has `dont_use : true`), and LibreLane excludes it because yosys `dfflibmap` cannot use its scan-mux next state. The flow therefore keeps it excluded by default; a register with an asynchronous set is then a reset flip-flop between inverters.
- **Allowing it:** remove `sg13g2_sdfbbp_1` from the list, for example `"dont_use": ["sg13g2_lgcp_1", "sg13g2_sighold", "sg13g2_slgcp_1", "sg13g2_dfrbp_2"]`, or tick **Set/reset FF** in the app. Synthesis then maps every positive-edge register with an asynchronous set, with or without an asynchronous reset and a clock enable, to one `sg13g2_sdfbbp_1` (`flow/techmap/sg13g2_async_set_map.v`; the scan mux is off, or holds the register for a clock enable). Reset-only and negative-edge registers stay with `dfflibmap`.
- **Set and reset together:** the cell gives Q = 1 when set and reset are asserted at the same time, Yosys's model gives Q = 0. Registers written with a priority (`if (!clr) ... else if (!set) ...`) never assert both at the cell, because synthesis gates the set with the reset.
- **Checked:** the map is proven equivalent to Yosys's flip-flop models (`equiv_induct`, all 18 types). The regression test and a 12-register test design pass DRC (KLayout, Magic) and LVS with the cell.

### Color themes and screenshots

The color theme is set under **Settings… > Color theme** or in the menu under **Theme**: **Dark** (default), **Dark Classic** or **Light**. The choice is kept between sessions.

- **Light:** white editor and layout canvas with light-gray side bars. Use it for screenshots in documents with a white background.
- **Layer colors on a light canvas:** PDK layer palettes are made for a black background. On the light canvas, a layer color with too little contrast against white (for example SKY130 `li1`, `licon` and `mcon`, IHP `Metal2`, `Via1` and `TopMetal1`, pure green and cyan) is darkened, with its hue kept, until outlines reach a contrast ratio of 3:1 and fills 1.5:1. The layer list shows the same colors. The dark themes draw the PDK colors unchanged.
- **`--theme <id>`:** starts the app with the theme `darkModern` (Dark), `darkPlus` (Dark Classic) or `lightModern` (Light) and keeps it as the chosen theme. An unknown id is ignored.

Headless screenshot of a design from source, for documentation in the Light theme (`lightModern`):

```bash
cd HDLTool/linux/HDLPhy
env -u WAYLAND_DISPLAY xvfb-run -a -s "-screen 0 1920x1200x24" node_modules/electron/dist/electron . \
    --no-sandbox --ozone-platform=x11 --size 1600x1000 --theme lightModern --snapshot shot.png path/to/design
```

- **`--snapshot <png>`:** writes the window to the PNG after `--wait` seconds (default 3) and quits. The run uses a temporary profile, so the theme and other settings of the installed app are not changed.
- **`HDLPHY_TEST_JS=<file.js>`:** runs the script in the page first (for example to open a view, a log or a report) and takes the snapshot when the script ends.

### Command line

The flow also runs without the app:

```bash
python3 HDLPhy/flow/hdlphy_flow.py example /tmp/counter                 # SKY130 config for examples/counter.v
python3 HDLPhy/flow/hdlphy_flow.py example /tmp/counter --pdk ihp-sg13g2 # the same for IHP SG13G2
python3 HDLPhy/flow/hdlphy_flow.py run /tmp/counter/config.json  # synth .. lvs; exit codes below
python3 HDLPhy/flow/hdlphy_flow.py run CONFIG --from drc         # DRC and LVS only
python3 HDLPhy/flow/hdlphy_flow.py run CONFIG --from place --to route
python3 HDLPhy/flow/hdlphy_flow.py check [CONFIG] [--pdk NAME]   # tools, PDK files and supported PDKs (JSON)
```

#### Exit codes

| Code | Meaning of `run` |
|---|---|
| 0 | every stage finished; the sign-off checks of the stages that ran found nothing |
| 1 | a stage failed (a tool error or a missing result); the later stages did not run |
| 2 | the run did not start or stopped at once: invalid config, unknown PDK, missing PDK file, tool or source file, results of another technology |
| 3 | every stage finished; DRC found violations or LVS a mismatch (a timing violation may also be present) |
| 4 | every stage finished; DRC and LVS are clean (or did not run), and the sign-off timing has a negative setup or hold slack at one or more corners |

With 3 or 4 all results and reports exist. The last progress event, `##HDLPHY {"event": "finished", ...}`, carries `exit_code`, `issues` (one line per finding, for example `Timing not met: hold slack -0.047 ns at fast_1p32V_m40C (reports/timing_signoff.rpt)`) and `timing` (the list `route.signoff.violations`). Only the stages of the run count: a run that starts after routing (`--from gds`, `--from drc`) does not judge the sign-off timing of earlier results. `view`, `check` and `example` return 0, 1 or 2.

`check` prints one JSON object:

| Field | Content |
|---|---|
| `tools`, `versions` | path and version line of yosys, openroad, klayout, magic, netgen (`null` if not found) |
| `pdk` | the PDK files of the selected PDK, library and corner (`pdk_dir`, `tech_lef`, `cell_lef`, `cell_gds`, `lib_gz`, `lyp`, `layer_map`, `drc_deck`, ...) |
| `missing_pdk_files` | keys of `pdk` that the flow needs and that do not exist (`lib`: the corner's liberty file) |
| `selected` | `pdk`, `scl`, `corner` after the defaults are applied |
| `pdks` | one entry per supported PDK: `name`, `title`, `short` (name for labels), `default_scl`, `default_corner`, `pdk_dir`, `lyp` (KLayout layer properties), `pin_layers` (`h`, `v`), `installed`, `complete` (all files present), `drc_engines`, `lvs` (text), `lvs_tools` (tool names), and `libraries` with `name`, `title`, `default_corner`, `cell_prefix`, `tap_cells`, `missing_files` and `corners` (`name`, `process`, `temp_c`, `voltage_v`, `label`) for each corner whose liberty file exists |

`pdks[].libraries[]` also lists `dont_use` (the PDK's list), `set_reset_cell` (`sg13g2_sdfbbp_1` for `sg13g2_stdcell`, else `null`) and `signoff_sets` (the slow/typical/fast corner sets).

The run's first progress event (`##HDLPHY {"event": "run", ...}`) carries `pdk`, `scl` and `corner`. The metrics have the same names for both PDKs. KLayout DRC adds `drc_klayout_rules_checked`; IHP LVS adds `lvs_layout_transistors`, `lvs_source_transistors` and `lvs_source_unconnected_pins`. For IHP, `lvs_result` is the KLayout deck's verdict (`Netlists match` or `Netlists don't match`) and `lvs_property_errors` is always 0 (KLayout reports a parameter mismatch as an unmatched device).

### Regression tests

`HDLPhy/tests/run_tests.py` runs the flow and checks the results; see [`HDLPhy/tests/README.md`](HDLPhy/tests/README.md).

## Layout of this folder

| Path | What it is |
|---|---|
| `HDLSimulator/`, `HDLViewer/` | Electron sources (from the Windows build) with the Linux changes |
| `HDLPhy/main.js`, `preload.js`, `src/` | HDLPhy app: window, flow runner, Schematic (`src/schematic.js`) and Layout (`src/layout.js`) views |
| `HDLPhy/schematic-worker.js`, `src/skin/` | netlistsvg in a worker process; the worker maps SKY130 and IHP SG13G2 cells to the skin's gate symbols |
| `HDLPhy/flow/` | the flow: `hdlphy_flow.py` (driver and PDK table), `scripts/*.tcl` (OpenROAD stages; `signoff.tcl`: multi-corner sign-off timing), `techmap/` (yosys maps: IHP async-set registers to `sg13g2_sdfbbp_1`), `klayout/def2gds.py` (GDS + layout export), `klayout/lvsdb_report.py` and `klayout/label_nets.py` (IHP LVS report and label check) |
| `HDLPhy/tests/` | regression tests: `run_tests.py`, fault planting (`plant_gds_fault.py`), GDS content hash (`gds_hash.py`) |
| `build_apps.sh`, `run.sh` | build/install, run from source |
