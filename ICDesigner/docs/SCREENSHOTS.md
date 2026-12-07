# ICDesigner screenshots

The screenshots were taken from the demo libraries that the tests build (`tests/demo_lib.js`, `tests/demo_layouts.js`), on both PDKs.

## Library Manager

| | |
|---|---|
| ![](screenshots/01_library_manager.png) | ![](screenshots/02_library_manager_pdk_devices.png) |
| Libraries, cells and views, with a preview of the selected view. The LIBRARY column lists the workspace's libraries, then DEFAULT (analogLib, vaLib), then PDK. The console collects messages from all windows. | The PDK device library (`sky130_fd_pr`): each device has a symbol, parameters and a layout generator. |
| ![](screenshots/03_library_manager_stdcells.png) | ![](screenshots/04_new_library_dialog.png) |
| Standard cells (`sky130_fd_sc_hd`), read from the PDK SPICE, Verilog and GDS. | New library: each library is bound to one PDK. |
| ![](screenshots/05_new_cellview_dialog.png) | ![](screenshots/57_library_manager_pdk_scope.png) |
| New cell view: schematic, symbol, layout or config. | A workspace in a folder whose `.pdk` file names `sky130A`: only the SKY130 libraries are listed under PDK, and the status bar shows the PDK. |

## Schematic and symbol

| | |
|---|---|
| ![](screenshots/06_schematic_editor.png) | ![](screenshots/07_schematic_check.png) |
| Schematic editor: navigator (instances, nets, pins), canvas, properties. | Check and save: floating pins, shorts between names, and pin mismatches are listed and marked. |
| ![](screenshots/08_schematic_netlist.png) | ![](screenshots/09_add_instance_dialog.png) |
| The hierarchical SPICE netlist, with the PDK models and the design variables. | Add instance: library/cell browser with the device parameters. |
| ![](screenshots/10_symbol_editor.png) | ![](screenshots/12_schematic_dc_annotation.png) |
| Symbol editor. | The DC operating point annotated on the schematic after a run. |

## Analysis (ANA) and waveforms

| | |
|---|---|
| ![](screenshots/11_ana_transient.png) | ![](screenshots/13_waveforms_transient.png) |
| Analysis window after a single transient run: run bar with the simulator switch, setup panel, the list of chosen analyses (operating point and transient), outputs table with values and specs, Log tab. | Waveform viewer: cursors A and B at the 50 % points of in and out (Δx = tpHL), legend chips with the values at the mouse, navigator and trace table. |
| ![](screenshots/14_ana_netlist.png) | ![](screenshots/15_ana_analysis_dialog.png) |
| The Netlist tab: the deck sent to ngspice, with line numbers and colouring. | The Choose Analyses dialog on the transient: the analysis types by group (check mark: in the list), and the form of the selected type with its notes, scrolling inside the dialog. |
| ![](screenshots/58_ana_running.png) | ![](screenshots/16_ana_corners_results.png) |
| A corner run in progress: progress bar, elapsed time and the run map, one cell per run. | Corners × temperatures: outputs table with Min, Max, Pass and run columns, the specs pill, and the Results matrix with range bars, worst case and Min/Max/Mean. |
| ![](screenshots/17_waveforms_corners.png) | ![](screenshots/18_ana_ac_sweep.png) |
| The output of all nine runs in one strip, one colour per run (the ninth dashed), with cursor A. | AC analysis with a parametric sweep and bandwidth measures. |
| ![](screenshots/19_waveforms_ac.png) | ![](screenshots/59_ana_log_errors.png) |
| AC magnitude (dB) and phase of three runs, cursor A at 159 MHz. | A sweep with one failing run (`rval = bad`): run map, `3/4 ok`, and the Log tab with the Errors filter. |
| ![](screenshots/60_wave_trace_style.png) | ![](screenshots/61_wave_xy_lissajous.png) |
| Trace style: palette slot or custom colour, width and dash. | X-Y graph: the Lissajous figure `yvsy(v(out), v(in))` of an RC low-pass at its −3 dB frequency (steady state, saved from 20 ns); cursors A and B are times. |
| ![](screenshots/62_wave_xy_nyquist.png) | ![](screenshots/63_wave_light_theme.png) |
| X-Y graph: the Nyquist plot `yvsy(imag(v(out)), real(v(out)))` for three resistor values; marker A at 159.15 MHz on each curve. | The waveform viewer in the Light theme. |
| ![](screenshots/65_lna_testbench.png) | ![](screenshots/64_ana_choose_sp_ports.png) |
| The IHP LNA testbench `lna_tb`: RF port P1 (50 Ω) at the input, a common-source `sg13_lv_nmos` with inductor feeds, RF port P2 at the output, the gate bias VG. | Run with the S-parameter analysis chosen but no ports: the Choose Analyses dialog asks for the input and the output port and marks both fields. |
| ![](screenshots/66_ana_nfmin_sweep.png) | ![](screenshots/67_wave_nfmin.png) |
| After the NFmin sweep (VG 0.4 to 1.2 V in 25 mV steps at 2.4 GHz): `ymin(nfmin)` = 70.7 mdB at `xmin(nfmin)` = 0.925 V, where `db20(s_2_1)` = 3.60 dB and Rn = 63.2 Ω. | nfmin, the NF at 50 Ω and `db20(s_2_1)` against VG on a linear axis, cursor A at the optimum. |
| ![](screenshots/68_wave_calculator_measurements.png) | |
| Calculator: a clock settling from 2.0 to 2.4 GHz, its per-cycle frequency `freq(v(clk))` in Hz, and the measurements list (average frequency, settling time to 2.35 GHz at cursor A, mean duty cycle, lowest cycle frequency). | |

## Layout, DRC and LVS

| | |
|---|---|
| ![](screenshots/20_layout_sky130.png) | ![](screenshots/21_layout_zoom_stipples.png) |
| Layout editor (SKY130 inverter), with the PDK layer colours and stipples. | Zoomed in: stipples, pins, and via arrays. |
| ![](screenshots/22_drc_clean.png) | ![](screenshots/25_drc_markers.png) |
| DRC clean (KLayout `sky130A_mr.drc` and Magic). | DRC errors: rule list and markers. |
| ![](screenshots/23_lvs_match_sky130.png) | ![](screenshots/26_lvs_mismatch.png) |
| LVS match (Magic extraction and netgen). | An LVS mismatch, with devices, pins and nets compared. |
| ![](screenshots/24_layout_ihp_lvs.png) | ![](screenshots/27_via_dialog.png) |
| IHP SG13G2 layout, checked with KLayout `sg13g2.lvs`. | Via arrays sized from the PDK rules. |
| ![](screenshots/28_layout_add_instance.png) | |
| Placing devices and cells in a layout. | |

## EM simulation (openEMS)

| | |
|---|---|
| ![](screenshots/72_em_panel_ports.png) | ![](screenshots/73_em_via_ports.png) |
| The EM panel of the PDK's 2 nH inductor (IHP SG13G2): an in-plane port between the pins `ina` and `inb` on TopMetal1, highlighted on the canvas with its direction arrow. | The single-ended alternative: a via port from SUBGND under each pin, with the dashed SUBGND patch that joins them. |
| ![](screenshots/74_em_setup_dialog.png) | ![](screenshots/75_em_mesh_preview.png) |
| EM setup: stackup, band, mesh density, end criterion and boundary. | Mesh preview: 265 × 230 × 31 = 1.89 million cells, the x/y lines over the layout and the simulation box. |
| ![](screenshots/76_em_result.png) | ![](screenshots/77_em_waveforms.png) |
| The result of the reference run (18 min 25 s): L = 1.649 nH, Q, R at 1 GHz, peak Q 20.5 at 8.55 GHz, self-resonance 22.86 GHz. | The Touchstone file in the waveform viewer: dB(S11), L and Q. |
| ![](screenshots/78_em_model_dialog.png) | ![](screenshots/79_em_model_block.png) |
| Create Model on the 2-port result (two via ports from SUBGND): fit band up to the first self-resonance (22.74 GHz), skin sections, view name, symbol. | The Model block: the 11 element values, L error 1.1 %, Q error 4.5 %, self-resonance 22.88 GHz (EM 22.74 GHz), DC resistance and inductance against the EM data. |
| ![](screenshots/80_em_model_schematic.png) | ![](screenshots/81_em_model_vs_em.png) |
| The generated `em_model` schematic: series branch Rdc, L0, Rs1 ∥ Ls1 between the a and b rails, Cp across it, the shunt branches Cox–(Rsub ∥ Csub) of a and b to the sub rail, the fit summary below. | Plot vs EM: dB(S11), dB(S21), dB(S22), Ldiff and Qdiff of the EM result and of the model overlaid. |
| ![](screenshots/88_em_model_dialog_ct.png) | ![](screenshots/89_em_model_schematic_ct.png) |
| Create Model on the 3-port result of a centre-tapped inductor (via ports from SUBGND at la, lb, ct): the centre tap preselected by its port name, the terminal names la, lb, ct, sub. | The generated `em_model` schematic of the centre-tapped model: the two half-windings from la through ct to lb, the coupling Kab (analogLib `mutual`), Cp, and the shunt branches of la, lb and ct to sub. |

## Config views (mixed schematic and layout)

| | |
|---|---|
| ![](screenshots/30_config_editor.png) | ![](screenshots/31_ana_config_extracted_layout.png) |
| Hierarchy editor: each cell or instance uses its schematic or its layout. | Simulating the config: the cells bound to layout run from their extracted netlists. |

## HDLPhy designs

| | |
|---|---|
| ![](screenshots/40_hdlphy_import_dialog.png) | ![](screenshots/41_hdlphy_imported.png) |
| Importing an HDLPhy run. | The imported cell, with layout, schematic and symbol views. |
| ![](screenshots/42_hdlphy_schematic.png) | ![](screenshots/43_hdlphy_layout.png) |
| The schematic made from the power-aware netlist. | The placed-and-routed layout (`final.gds`). |
| ![](screenshots/44_hdlphy_layout_zoom.png) | ![](screenshots/45_hdlphy_lvs.png) |
| Zoomed into the standard cells. | LVS of the HDLPhy block. |
| ![](screenshots/46_mixed_signal_testbench.png) | ![](screenshots/47_ana_hdlphy_layout_config.png) |
| The digital block in an analog testbench. | Simulated from its extracted layout through a config. |
| ![](screenshots/48_waveforms_hdlphy_layout.png) | |
| The transistor-level transient of the block. | |

The same block (MASH11DSM) placed and routed by HDLPhy on IHP SG13G2 (`tests/t_hdlphy_ihp_shots.js`):

| | |
|---|---|
| ![](screenshots/82_hdlphy_ihp_imported.png) | ![](screenshots/83_hdlphy_ihp_schematic.png) |
| The IHP import in `demo_ihp`: 122 fill cells left out, 574 standard cells, 39 pins. | The schematic from `final_pg.v` with `sg13g2_stdcell` symbols: 574 instances, 273 nets. |
| ![](screenshots/84_hdlphy_ihp_layout.png) | ![](screenshots/85_hdlphy_ihp_lvs.png) |
| The layout (`final.gds`, 138.72 × 75.6 µm) in the IHP layer colours. | LVS with KLayout `sg13g2.lvs`: netlists match, 3034 devices on each side. |
| ![](screenshots/86_hdlphy_ihp_testbench.png) | ![](screenshots/87_hdlphy_ihp_waveforms.png) |
| The block in an analog testbench: FCW = 0xC000, 100 MHz clock, vdd = 1.2 V. | The transistor-level transient (62 ns): DSM_OUT[1:0] becomes 2, 0 and 1 after the clock edges at 22, 32 and 42 ns, as in the RTL. |

## Verilog-A, Verilog co-simulation, Xyce and VACASK

| | |
|---|---|
| ![](screenshots/50_veriloga_editor.png) | ![](screenshots/51_veriloga_instance.png) |
| The Verilog-A editor: ports, parameters, compilation state and symbol check. | A Verilog-A cell in a testbench; its parameters per instance. |
| ![](screenshots/52_verilog_editor.png) | ![](screenshots/53_cosim_bridge_parameters.png) |
| A digital block in Verilog (Icarus Verilog). | A Verilog instance: its Verilog parameters and the mixed-signal bridge settings. |
| ![](screenshots/54_ana_cosim.png) | ![](screenshots/55_waveforms_cosim.png) |
| The IHP tracking-ADC co-simulation: specs passed. | Its waveforms: the code climbs to 6/7 and the DAC toggles around vin. |
| ![](screenshots/56_ana_xyce.png) | ![](screenshots/70_ana_vacask_valib.png) |
| The IHP inverter simulated with Xyce. | A PLL built from vaLib blocks, simulated with VACASK (Light theme). |
| ![](screenshots/71_wave_vacask_valib.png) | |
| Its control voltage settling in the waveform viewer. | |

## How to regenerate

All screenshots are real captures of the app, taken headless (Xvfb) at 1600 × 1000 by the shot scripts in `tests/`. `tests/shots.sh` runs them in order and copies the captures here under the names above:

```bash
tests/shots.sh                  # all parts: main wave va cosim valib em hdlphy_ihp em_ct
tests/shots.sh em hdlphy_ihp    # some parts only
```

| Part | Shots | Script |
|---|---|---|
| `main` | 01–31, 40–48, 57–67 | `tests/t_screens.js` |
| `wave` | 68 | `tests/t_wave_shots.js`, on the raw files of `tests/wave_fixtures.sh` (made in `/tmp/icd-demo/wave_raw`) |
| `va` | 50, 51 | `tests/t_veriloga.js` (`shots=1`) |
| `cosim` | 52–56 | `tests/t_cosim.js` (`shots=1`) |
| `valib` | 70, 71 | `tests/t_valib_pll_shots.js`, running the build script `build_valib_pll.js` (an input, not in the repository) |
| `em` | 72–81 | `tests/t_em_shots.js` |
| `hdlphy_ihp` | 82–87 | `tests/t_hdlphy_ihp_shots.js` |
| `em_ct` | 88, 89 | `tests/t_em_shots.js` (`part=ct`) |

- **Neutral folder:** everything the app opens or creates is under `/tmp/icd-demo` (`ICD_SHOTS_ROOT`). The workspace shown in the shots is `/tmp/icd-demo/ws`, emptied before each part; shot 57 uses `/tmp/icd-demo/pdk_sky130/amp_ws`. Raw captures and logs go to `/tmp/icd-demo/out/<part>`. The PDKs are reached through the link `/tmp/icd-demo/pdks` (`PDK_ROOT`), so that netlists and logs name no folder in the home directory.
- **Inputs:** copies, prepared in the neutral folder beforehand. Two of them are made from this repository: `em_ref`, the EM folder of the full reference run of `tests/t_em.js` (`full=1`, about 20 min of openEMS), and `em_ref3`, a copy of the EM folder of the 3-port run of the tank inductor `dco_ind` of the example workspace (`Design/IHP130/LCDCO/icdesigner/ws/em/LCDCO/dco_ind/layout`), with that cell's `layout.json` copied beside it. Shots 76 and 77 show the `em_ref` run; shots 78–81 use the 2-port fixture `tests/fixtures/em/L_2n0_2port_nm.s2p` and need no solver; shots 88 and 89 use `em_ref3`. The other inputs are not in the repository and must be provided:
  - `MASH11DSM_SKY130`: an HDLPhy project on SKY130 (`hdlphy.json`, its Verilog sources and a finished run `hdlphy_run/<top>/` with `results/final.gds` and `results/final_pg.v`), imported for shots 40 to 48 (part `main`)
  - `MASH11DSM_IHP`: the same kind of HDLPhy project on IHP SG13G2 (`hdlphy.json` with `pdk` `ihp-sg13g2`), for shots 82–87
  - `SamplingPLL_ws`: an ICDesigner workspace with the IHP SG13G2 library `SamplingPLL`, and `build_valib_pll.js`: a Library Manager test script that draws the PLL cell `rspll_valib` there from vaLib blocks and simulates it with VACASK (shots 70 and 71; `ICD_VALIB_SCRIPT` names another copy of the script)
- **Path guard:** every capture goes through `tests/shot_guard.js`, which reads the window's title and visible text (title bar, console, status bar, logs, netlist, dialogs) and fails the run if it contains `.claude`, `/jobs/`, a `/tmp/claude-` folder or the home directory as an absolute path. Text drawn on a canvas (schematic notes, layout, plots) is not covered and is checked by eye.
- **Run-dependent values:** run times, timestamps and the waveform read-out under the mouse pointer change from run to run; the simulated and measured values do not.
