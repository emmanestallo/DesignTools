# LCDCO: 2.4 GHz Digitally Controlled LC Oscillator in IHP SG13G2

Example project of the design tools: a digitally controlled LC oscillator (DCO) in IHP SG13G2 (130 nm, 1.2 V devices), designed with ICDesigner (schematics, simulation, EM simulation, layout, DRC and LVS) and HDLPhy (RTL-to-GDS flow of the digital block).

## Circuit

- **Oscillator:** tail-less NMOS cross-coupled LC oscillator with a centre-tapped spiral inductor and inverter buffers on both tank nodes.
- **Coarse and medium tuning:** 4-bit and 3-bit switched-capacitor banks.
- **Fine tuning:** a 12-bit fine word; its 6-bit integer drives a varactor through a 6-bit resistor-string DAC (RDAC), and its 6-bit fraction is resolved by a second-order MASH ΣΔ modulator that dithers the RDAC code.
- **ΣΔ clock:** the oscillator divided by 16 in four TSPC divide-by-2 stages.

**Table 1.** Main results (typical corner, 27 °C, nominal supplies).

| Quantity | Result | Condition |
|---|---|---|
| Tuning range | 2.2235 … 2.5987 GHz | post-layout simulation, oscillator extracted, EM model of the inductor |
| Phase noise | −128.9 … −129.3 dBc/Hz at 1 MHz offset | estimate from the post-layout tank and the simulated RDAC noise |
| Power | 5.73 mW | top-level simulation without the digital block (estimated at a further 0.64 mW) |
| Layout | 547.36 µm × 866.39 µm | top cell `lcdco`: DRC 0 violations, LVS 3768 = 3768 devices |

## Contents

| Part | Content |
|---|---|
| `icdesigner/ws/` | ICDesigner workspace: library `LCDCO` (cells, layouts, testbenches and their analysis states), `include/` (the `.include` files of the testbenches), `em/` (the stored EM result of the inductor `dco_ind`) |
| `digital/` | The ΣΔ block: RTL `dco_fine_dsm.v`, self-checking testbench `tb_dco_fine_dsm.v`, simulation script `run_sim.sh`, HDLPhy configuration `hdlphy.json` |
| `gds/lcdco.gds` | The final layout, top cell `lcdco` |

## Opening the Workspace and Running the Analyses

From the root of the repository, `ic-designer Design/IHP130/LCDCO/icdesigner/ws` opens the workspace; alternatively, start `ic-designer` and choose `LCDCO/icdesigner/ws` under the IHP130 PDK folder of the start page. In the Library Manager, a double-click on an analysis state (a view of type `ana`) opens it in the Analysis window; **Run** (F5) simulates it.

**Table 2.** Testbenches and their analysis states.

| Cell | State | Content |
|---|---|---|
| `tb_osc` | `anastate`, `anastate_coarse` | frequency, swing and core power against the coarse code 0 … 15 |
| `tb_osc` | `anastate_medium0`, `_medium8`, `_medium15`, `anastate_fine0`, `_fine8`, `_fine15` | medium code 0 … 7 and varactor voltage 0 … 1.2 V at coarse codes 0, 8 and 15 |
| `tb_osc` | `anastate_push`, `anastate_step05`, `anastate_corners_lo`, `anastate_corners_hi` | pushing by the centre-tap supply, time-step check, corners tt, ss, ff at −40, 27 and 125 °C at both ends of the band |
| `tb_ind` | `anastate` | differential L, Q and R of the inductor's EM model at 2.4 GHz (AC) |
| `tb_rdac`, `tb_rdac_sw` | `anastate` | RDAC output against the code 0 … 63; on-resistance of the tap switch at the corners |
| `tb_clk`, `tb_div16` | `anastate` | buffers and divide-by-16 at 3.2 GHz; divider at 0.25 GHz, ff, 125 °C |
| `tb_fine_path` | `anastate` | RDAC with the ΣΔ block co-simulated in Icarus Verilog: tuning voltage at codes 0, 31 and 63 |
| `tb_lcdco` | `anastate`, `anastate_a`, `_bint`, `_bfrac`, `_c1` | complete DCO with the co-simulated ΣΔ block: start-up, integer and fractional fine codes, coarse codes 0 and 15 |
| `tb_l2_rdac`, `tb_l3_clk`, `tb_l3_div16` | `anastate` | the RDAC, buffer and divider checks on the extracted layouts (view `config_c`) |

The states of `tb_lcdco` are long transients of the whole circuit: each run takes from tens of minutes to more than an hour.

## DRC and LVS

Open the `layout` view of a cell and choose **Check > Run DRC** (F7) or **Check > Run LVS** (F8); LVS compares the layout with the cell's schematic. The results go to `icdesigner/ws/verify/`. For the top cell `lcdco`, DRC reports 0 violations and LVS a match of 3768 = 3768 devices; small cells such as the RDAC switch `dco_rdac_sw` (4 devices) and the RDAC row `dco_rdac_row` (40 devices, with its resistors) match as well.

## Digital Block

`hdl-phy Design/IHP130/LCDCO/digital` opens the block in HDLPhy, which runs synthesis, place and route and the sign-off DRC and LVS on `sg13g2_stdcell` at 200 MHz; its results go to `digital/hdlphy_run/dco_fine_dsm/`. The same flow runs from the command line with `python3 HDLTool/linux/HDLPhy/flow/hdlphy_flow.py run Design/IHP130/LCDCO/digital/hdlphy.json`, which writes `results/`, `reports/`, `logs/` and `tmp/` into the folder of the configuration; it ends with positive setup and hold slack at the slow, typical and fast corners, DRC 0 and an LVS match. `digital/run_sim.sh` simulates the RTL with the self-checking testbench in Icarus Verilog; `digital/run_sim.sh gate` simulates the routed netlist of the HDLPhy run and compares it with the RTL; after the command-line run, name its netlist: `Design/IHP130/LCDCO/digital/run_sim.sh gate Design/IHP130/LCDCO/digital/results/final.v`. The block inside `gds/lcdco.gds` was built with an earlier version of the flow; a new run gives an equivalent block with more hold buffers.

## Not Included

The design report, its notes and the stored simulation results are not part of this example. The Analysis window shows results once the analyses have been run.
