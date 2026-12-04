# Rail-to-Rail Folded-Cascode OTA: gm/ID Sizing against ngspice

Prediction of GMIDTool's lookup tables and circuit engine compared with ngspice-47 for the OTA of the analysis examples

IHP SG13G2 · tt · 27 °C · VDD = 1.2 V · cell `demo_ihp r2r_fc_ota` (built by `ICDDemo.examples` in `tests/demo_lib.js`)

- **Result:** the prediction holds within 0.1 dB in A0, 0.8 % in the unity-gain frequency and 2.6° in the phase margin.
- **Bias points:** drain currents within 1.6 % and gm/ID within 10 % of the design values in every core device group.
- **Largest deviations:** the saturation voltages (vdss) are 10 to 20 mV above the LUT estimate, and VGS of the NMOS pair is 15 mV higher (body effect).
- **Consequence:** at vcm = 0.6 V the cascoded PMOS tail has 39 mV less than its saturation voltage; Gm still reaches its full value.
- **Reproduce:** `python3 tests/size_r2r_ota.py --gmidtool <GMIDTool folder>` (prediction) and `tests/run.sh tests/t_examples.js <out>` (simulation, `t_examples.json`).

## 1. Specification

| Item | Target |
|---|---|
| Load | CL = 2 pF |
| Input common mode of the operating point | vcm = 0.6 V |
| DC gain | A0 ≥ 55 dB |
| Unity-gain frequency, phase margin | UGF ≥ 10 MHz, PM ≥ 60° |
| Supply current, bias network included | ≤ 250 µA |
| Input common-mode range | 0 to 1.2 V, no gap between the NMOS and PMOS ranges |

**Table 1.** Specification of the OTA.

## 2. Sizing Choices

GMIDTool ([github.com/emmanestallo/GMIDTool](https://github.com/emmanestallo/GMIDTool)) supplies the LUTs of `sg13_lv_nmos` and `sg13_lv_pmos` (W = 1 µm, L = 0.13 to 4 µm, source tied to bulk) and the engine `gui_qt/circuits.py`, whose rail-to-rail folded-cascode topology (single-ended, wide-swing cascode mirror) sizes the core from its KCL and VDS rules. The engine has single-transistor tails: `tests/size_r2r_ota.py` sizes the cascoded tails, the bias network and Gm against the input common mode itself, from the same LUTs.

- **Input pairs:** gm/ID = 22 S/A (weak inversion) for the lowest VGS and the largest Gm per current; L = 2 µm (NMOS) and 1 µm (PMOS).
- **Tails:** cascoded; bottom devices at gm/ID = 18 S/A, cascodes at 22 S/A, for the lowest stack voltage with a 50 mV design margin each. High gm/ID costs current matching of the tails (a larger share of the threshold spread appears as current error); their noise is common mode and does not reach the output.
- **Folding sources M3, M4:** gm/ID = 14 S/A, L = 2 µm, VSD = 0.23 V: low gm for a small noise contribution, long L for output resistance.
- **Mirror M9, M10:** gm/ID = 8 S/A, L = 2 µm: a large VGS9, because the wide-swing mirror needs VGS9 = VDS9 + VDS7 with both devices saturated.
- **Cascodes:** M5, M6 at 15 S/A (L = 1 µm), M7, M8 at 20 S/A (L = 2 µm) for headroom.
- **Currents:** I1n = I1p = 5 µA per pair device, I2 = 10 µA in the cascode branch; every bias leg carries 5 µA (iref = 5 µA).
- **Widths:** rounded to 0.05 µm and to fingers of at most 10 µm on the 5 nm grid.

```python
import sys; sys.path[:0] = [GMIDTOOL, GMIDTOOL + "/gui_qt"]          # the GMIDTool folder
from gmid_plot import load_lut
from circuits import DesignLUT, TOPOLOGIES, default_state, evaluate
luts = {"n": DesignLUT(load_lut(GMIDTOOL + "/luts/nch_mos_tt_27C.npz")),
        "p": DesignLUT(load_lut(GMIDTOOL + "/luts/pch_mos_tt_27C.npz"))}
topo = next(t for t in TOPOLOGIES if t.key == "r2r")
st = default_state(topo, luts, 1.2); st["variant"] = "se"
st["vars"].update(I1n=5e-6, I1p=5e-6, I2=10e-6)
st["dev"]["M1n,2n"].update(gmid=22, L=2.0)                           # ... one line per device group
ev = evaluate(topo, st, luts, {"VDD": 1.2, "CL": 2e-12, "Cc": 0, "Rz": "none"}, True)
op = luts["n"].operating_point(1.0, 18, 10e-6, 0.161)                 # a tail device: W, VGS, gm, SID
```

## 3. Device Table

| Devices | Type | W/L (µm) | Fingers | ID (µA) | gm/ID (S/A) |
|---|---|---|---|---|---|
| M1n, M2n | NMOS pair | 20.205/2 | 3 | 5 | 22 |
| M1p, M2p | PMOS pair (bulk on source) | 32.44/1 | 4 | 5 | 22 |
| M0n / M0nc | NMOS tail / cascode | 10.6/1 · 13.05/0.5 | 2 · 2 | 10 | 18 · 22 |
| M0p / M0pc | PMOS tail / cascode | 35.5/1 · 39.4/0.5 | 4 · 4 | 10 | 18 · 22 |
| M3, M4 | folding sources | 47.55/2 | 5 | 15 | 14 |
| M5, M6 | PMOS cascodes | 18.9/1 | 2 | 10 | 15 |
| M7, M8 | NMOS cascodes | 28.905/2 | 3 | 10 | 20 |
| M9, M10 | wide-swing mirror | 3.35/2 | 1 | 15 | 8 |
| MB1/MB2, MB3 … MB10 | root leg and NMOS feeders (copies of M0n/M0nc) | 5.3/1 · 6.55/0.5 | 1 | 5 each | 18 · 22 |
| MB11/MB12, MB15 … MB18 | PMOS leg and feeders (copies of M3/M5) | 15.85/2 · 9.95/1 | 2 · 1 | 5 each | 14 · 15 |
| MB13/MB14 | PMOS tail leg (copy of M0p/M0pc) | 17.75/1 · 19.7/0.5 | 2 · 2 | 5 | 18 · 22 |
| MB19/MB20, MB21/MB22 | Sooch legs vbn2, vbnc (diode on triode) | 14.35/2 · 0.65/2, 6.35/0.5 · 0.85/1 | 2 · 1, 1 · 1 | 5 each | 20 · 5.8, 22 · 8.5 |
| MB23/MB24, MB25/MB26 | Sooch legs vbpc, vbptc (diode under triode) | 9.5/1 · 2.25/2, 18.65/0.5 · 3.15/1 | 1 · 1, 2 · 1 | 5 each | 15 · 5.6, 22 · 8.7 |

**Table 2.** Sizes and design bias points (the triode devices' gm/ID follows from their gate voltage).

## 4. Prediction against Simulation

| Devices | ID pred. / sim. (µA) | gm/ID pred. / sim. (S/A) | VGS pred. / sim. (V) | VDS pred. / sim. (V) | Vdsat pred. / vdss sim. (V) |
|---|---|---|---|---|---|
| M1n, M2n | 5.00 / 5.02 | 22.0 / 22.4 | 0.242 / 0.257 | 0.612 / 0.651 | 0.103 / 0.117 |
| M1p, M2p | 5.00 / 5.07 | 22.0 / 21.3 | 0.369 / 0.377 | 0.689 / 0.699 | 0.103 / 0.118 |
| M0n | 10.00 / 10.02 | 18.0 / 18.2 | 0.312 / 0.292 | 0.161 / 0.161 | 0.111 / 0.132 |
| M0nc | 10.00 / 10.02 | 22.0 / 22.5 | 0.305 / 0.298 | 0.150 / 0.182 | 0.103 / 0.121 |
| M0p | 10.00 / 10.16 | 18.0 / 17.1 | 0.402 / 0.413 | 0.161 / 0.141 | 0.111 / 0.130 |
| M0pc | 10.00 / 10.16 | 22.0 / 19.9 | 0.375 / 0.414 | 0.241 / 0.082 | 0.103 / 0.121 |
| M3, M4 | 15.00 / 15.16 | 14.0 / 13.2 | 0.444 / 0.458 | 0.230 / 0.206 | 0.143 / 0.152 |
| M5, M6 | 10.00 / 10.14 | 15.0 / 14.2 | 0.437 / 0.485 | 0.500 / 0.535 | 0.133 / 0.147 |
| M7, M8 | 10.00 / 10.14 | 20.0 / 20.4 | 0.270 / 0.272 | 0.190 / 0.181 | 0.103 / 0.125 |
| M9, M10 | 15.00 / 15.21 | 8.0 / 8.0 | 0.470 / 0.459 | 0.280 / 0.278 | 0.250 / 0.225 |

**Table 3.** Operating point at vcm = 0.6 V: GMIDTool LUT prediction against the ngspice operating point (`t_examples.json`, `numbers.analog.op.dev`). PMOS values are magnitudes; the M0pc prediction is the VDS of its bias-leg copy.

| Quantity | GMIDTool | ngspice | Deviation |
|---|---|---|---|
| DC gain A0 | 60.04 dB | 60.12 dB | +0.08 dB |
| Unity-gain frequency | 16.61 MHz | 16.74 MHz | +0.8 % |
| Phase margin | 79.4° | 76.7° | −2.6° |
| Gm, both pairs (vcm = 0.6 V) | 220 µS | 221 µS (gm1n + gm1p, op); 210 µS (2π·UGF·CL) | +0.3 %; −4.4 % |
| Gm ratio, mid-range to near the rails | 1.99 (0.1 V), 2.01 (1.1 V) | 1.97, 1.98 (AC at 1 MHz against vcm) | −1 %, −1.5 % |
| Input-referred white noise (1 MHz) | 21.4 nV/√Hz | 21.2 nV/√Hz | −0.7 % |
| Input-referred noise at 1 kHz | 215 nV/√Hz | 216 nV/√Hz | +0.8 % |
| Slew rate, slower edge | 7.4 V/µs (KCL) | 6.79 V/µs (10–90 %) | −8 % |
| Supply current, bias included | 75.0 µA | 75.9 µA | +1.3 % |
| VDD,min = VGS1n + VSG1p + both tail stacks (saturation edge) | 1.041 V | 1.138 V (vdss of the op) | +97 mV |

**Table 4.** Circuit-level prediction against simulation. Tolerances asserted by `tests/t_examples.js`: pair ID and gm within 10 %, A0 within 3 dB, UGF within 15 %, PM within 10°, the Gm ratios within 15 %, the white noise within 25 %.

## 5. Causes of the Deviations

- **Body effect:** the LUTs tie source to bulk. The NMOS pair sits with its source at 0.34 V above the substrate, so VGS1n is 15 mV above the prediction. The cascode lines come from Sooch legs whose diodes sit above a triode device, like the cascodes above their mirror devices, so the cascode bias follows the same shift. The PMOS pair has its own n-well tied to its source and shows 8 mV.
- **Saturation voltage:** the engine uses Vdsat = max(2/(gm/ID), 4·UT), at most 0.104 V in weak inversion; the PSP model's vdss is 0.117 to 0.132 V there. Every margin is therefore 10 to 20 mV smaller in simulation, and VDD,min is 97 mV higher.
- **PMOS tail at vcm = 0.6 V:** the input CM leaves 1.2 − 0.6 − 0.377 = 0.223 V for the PMOS tail stack, below its 0.252 V saturation voltage; the cascode M0pc takes the shortfall (VDS 0.082 V against vdss 0.121 V). The bottom device keeps the current (10.16 µA), so Gm is at its full value from 0.275 V to 0.775 V and no gap opens.
- **Phase margin:** junction capacitances are not in the LUTs; the drain junctions of M3 to M10 lower the folding-node and mirror poles, 2.6° of phase margin.
- **Slew rate:** the 10 to 90 % measurement includes the linear settling at both ends of the edge; the KCL value is the current-limited part only.
- **Mirror accuracy:** M3, M4 and M9, M10 carry 1.0 to 1.6 % more than 3·iref, from the different VDS of the bias-leg copies (channel-length modulation) and the width rounding.
