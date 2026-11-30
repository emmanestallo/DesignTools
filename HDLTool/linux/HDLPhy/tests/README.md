# HDLPhy Regression Tests

`run_tests.py` runs the HDLPhy flow (`../flow/hdlphy_flow.py`) on the example designs and checks the results against the sign-off criteria. It uses only the Python standard library and the tools the flow uses (yosys, OpenROAD, KLayout, Magic, netgen). A PDK whose files are missing is skipped with a note.

## Usage

```bash
python3 run_tests.py --quick                 # about 35 s (22 checks)
python3 run_tests.py --full --work DIR       # about 12 min (110 checks)
```

| Option | Meaning |
|---|---|
| `--quick` | Default. `examples/counter.v` through the whole flow, once per PDK. |
| `--full` | The quick checks and the IHP SG13G2 checks listed below. |
| `--work DIR` | Folder for the run folders (default: a new folder in the system temp directory). Kept after the run. |
| `--threads N` | OpenROAD and KLayout threads (default 4). |

The exit code is 0 when every check passes and 1 otherwise. Each check prints one `PASS` or `FAIL` line with the numbers it compared.

## Checks

| Group | Mode | Pass criteria |
|---|---|---|
| Clean run per PDK (counter) | quick, full | exit code 0; PDK recorded; router DRC 0; KLayout DRC 0 with more than 100 rules checked; Magic DRC 0; LVS match with equal device and net counts (IHP: an unconnected cell pin may count as a netlist net only, so layout nets lie between netlist nets − unconnected pins and netlist nets); no unconnected cell power pin; VPWR and VGND grids connected; setup and hold slack reported; sign-off timing at the library's slow, typical and fast corners, with the worst setup and hold slack equal to the smallest per-corner value; the timing repair of the clock-tree and routing stages ran at the same corners (`repair_corners` in `metrics.json`), and timing is met (`timing_met`, no violation) |
| IHP adder (no clock), uart_tx | full | as above; the adder skips clock tree synthesis |
| IHP pin placement | full | pins on the requested edges and layers; buses together, in ascending or descending bit order |
| IHP planted faults | full | the untouched copy passes; each fault ends with exit code 3 and is reported by the right stage |
| PDK change in a run folder | full | `--from place` after a SKY130 run with the PDK changed to IHP is refused and leaves the results unchanged; a run from synthesis rebuilds the folder |
| Missing PDK file | full | the run stops with a message naming the file; `check` lists it |
| Path with spaces | full | the IHP flow passes in `project with spaces/hdlphy_run/counter`; every timing-repair and sign-off scene finds its liberty file (no `STA-1555` in the clock-tree, routing and sign-off logs) |
| Determinism | full | a second run of the same configuration in the same folder gives the same GDS content (`gds_hash.py`) and metrics; the IHP counter and `dco_fine_dsm` run again in a second folder with a longer path (with spaces), with their sources copied there, give the same GDS content and metrics as the first run |
| IHP set/reset flip-flop (`designs/set_reset.v`) | full | with the PDK's dont-use list no `sg13g2_sdfbbp_1`; with it allowed through `dont_use`, 8 `sg13g2_sdfbbp_1` for the 8 registers with an asynchronous set, 12 flip-flops in all, no latch; the clean-run criteria |
| Hold repair at the fast corner (`designs/dco_fine_dsm.v`) | full | the LCDCO fine-tuning block with its project settings (5 ns clock, 0.25 ns hold uncertainty, pins left/right, buses in ascending order): the clock-tree log has one timing-repair scene per sign-off corner; setup and hold slack ≥ 0 at every corner and exit code 0; the clean-run criteria. Negative control: the same run repeated from the clock tree with `repair_corners` = `["typ_1p20V_25C"]` has negative hold slack at `fast_1p32V_m40C` and ends with exit code 4 |
| Timing not met (exit code 4) | full | the IHP counter with a 1 ns clock: exit code 4 after every stage, all result files present (`final.gds`, `final.def`, `final.v`, `final_pg.v`, `final.spef`, `layout.json`, `timing_signoff.rpt`, `signoff_drc.rpt`, `lvs.rpt`, `metrics.json`); the worst violation (corner, setup or hold, slack) is named in the last sign-off log line, in the `finished` event and in `metrics.json` (`route.signoff.timing_met` false, `violations`); router DRC 0, DRC clean, LVS match. The clean IHP counter (10 ns) ends with exit code 0 and no violation. The exit-code rule on a copy of the metrics with DRC errors added: 3 when DRC errors and a timing violation occur together, 4 for the timing violation alone, 0 for a run without the routing stage |
| Timing constraints | full | on a copy of the clean IHP counter, `--from route`: `constraints.sdc` has separate setup and hold uncertainty and the appended SDC file; with the hold uncertainty 0.25 → 0.1 ns every corner's hold slack grows by 0.15 ns and setup slack is unchanged; a missing SDC file stops the run and is named |

The faults are planted in a copy of the clean IHP counter run, which is then checked again with `--from drc`:

| Fault | Planted in | Must be caught by |
|---|---|---|
| `spacing`: metal-2 bar 0.10 µm beside a wire | `final.gds` | DRC (M2.b) |
| `width`: metal-1 sliver 0.10 µm wide | `final.gds` | DRC (M1.a) |
| `offgrid`: metal-2 box 1 nm off the 5 nm grid | `final.gds` | DRC (Metal2_Offgrid) |
| `short`: bar joining two neighbouring signal pins | `final.gds` | LVS |
| `open`: 0.6 µm gap cut across a metal-2 wire | `final.gds` | LVS |
| `swap`: D and RESET_B of a flip-flop exchanged | `final_pg.v` | LVS |
| `power`: vias under one VPWR stripe removed | `final.gds` | LVS (VPWR on unconnected pieces) |
| `nopower`: a cell's VDD pin left unconnected | `final_pg.v` | LVS |
| `extra`, `missing`: an instance added or removed | `final_pg.v` | LVS |

`plant_gds_fault.py` (KLayout) plants the layout faults; it also knows the SKY130 layers.
