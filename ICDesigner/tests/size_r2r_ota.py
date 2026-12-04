#!/usr/bin/env python3
"""size_r2r_ota.py -- gm/Id sizing of the rail-to-rail-input folded-cascode OTA of the analysis examples
(docs/ANALYSIS_EXAMPLES.md, cell demo_ihp r2r_fc_ota) with GMIDTool's LUTs and circuit engine.

    python3 tests/size_r2r_ota.py --gmidtool <GMIDTool folder> [--out sizing.json]

GMIDTool (https://github.com/emmanestallo/GMIDTool) supplies the LUTs of sg13_lv_nmos / sg13_lv_pmos (tt, 27 °C,
W = 1 um, source = bulk) in <folder>/luts and the engine gui_qt/circuits.py. Its rail-to-rail folded-cascode topology
(single-ended, wide-swing cascode mirror) sizes the core from the KCL and VDS rules and predicts A0, the unity-gain
frequency, the phase margin, the slew rate and the input noise. The engine has single-transistor tails; the tails
here are cascoded, so the tail stacks, Gm against the input common mode (each pair on its cascoded tail, solved from
the LUT) and the common-mode ranges are computed below with the engine's LUT functions (DesignLUT.operating_point,
the lookup of gmid_plot.size_device, and stack_current). The bias network is sized from the same LUTs:

  root leg      iref -> MB2 (cascode, gate vbnc) -> MB1 (gate on iref = vbn): a copy of the NMOS tail M0n/M0nc
  NMOS feeders  MB3/MB4, MB5/MB6, MB7/MB8, MB9/MB10: copies of the root leg (gates vbn, vbnc), 1 unit each
  PMOS legs     MB11/MB12 (copy of M3/M5: vbp, gate on its drain; cascode gate vbpc) and MB13/MB14 (copy of the
                PMOS tail M0p/M0pc: vbpt, cascode gate vbptc), fed by MB3/MB4 and MB5/MB6
  PMOS feeders  MB15/MB16, MB17/MB18: copies of MB11/MB12 (gates vbp, vbpc)
  Sooch legs    a diode-connected device matched to the cascode it biases, on a triode device whose gate is on the
                same line: vbn2 (MB19 on MB20, fed by MB15/MB16; VDS9 = VDS20), vbnc (MB21 on MB22, fed by MB17/MB18;
                VDS of the tail M0n = VDS22), vbpc (MB23 under MB24, fed by MB7/MB8; VSD3 = VSD24), vbptc (MB25 under
                MB26, fed by MB9/MB10; VSD of M0p = VSD26)

Every mirror device has the L, gm/Id and current density of the device it biases and sits at the same VDS. Prints
the device table and the prediction as JSON; the widths, rounded to 0.05 um and to fingers of at most 10 um on the 5 nm grid, are the ones frozen in
tests/demo_lib.js (ICDDemo.examples).
"""
import argparse
import json
import math
import sys
from pathlib import Path

VDD, CL, VICM = 1.2, 2e-12, 0.6
IU = 5e-6                                     # unit current: iref and every bias leg
CURRENTS = {"I1n": 5e-6, "I1p": 5e-6, "I2": 10e-6}
MARGIN = 0.05                                 # VDS − Vdsat chosen for the devices whose VDS the bias sets
# core device groups of the engine's topology: gm/Id (S/A), L (um), and VDS where the circuit leaves it free
CORE = {
    "M0n": dict(gmid=18, L=1.0),              # NMOS tail (bottom device of the cascoded tail)
    "M1n,2n": dict(gmid=22, L=2.0),           # NMOS pair: weak inversion, low VGS
    "M0p": dict(gmid=18, L=1.0),              # PMOS tail (bottom device)
    "M1p,2p": dict(gmid=22, L=1.0),           # PMOS pair
    "M3,4": dict(gmid=14, L=2.0, VDS=0.23),   # top folding sources
    "M5,6": dict(gmid=15, L=1.0),             # PMOS cascodes
    "M7,8": dict(gmid=20, L=2.0),             # NMOS (mirror) cascodes
    "M9,10": dict(gmid=8, L=2.0, VDS=0.28),   # bottom sinks, wide-swing mirror (gates on node X)
}
TAIL_CAS = dict(gmid=22, L=0.5)               # tail cascodes M0nc, M0pc
WGRID = 0.05                                  # um


def fingers(w):
    """Fingers of at most 10 um; the total width rounded to WGRID and then to fingers on the 5 nm grid."""
    ng = max(1, math.ceil(w / 10 - 1e-9))
    finger = max(0.15, round(round(w / WGRID) * WGRID / ng / 0.005) * 0.005)
    return ng, round(finger * ng, 4)


def design(root, core=CORE, currents=CURRENTS):
    """Size the OTA and its bias network from the GMIDTool folder root; returns the result dict."""
    root = Path(root).resolve()
    for p in (root, root / "gui_qt"):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))
    import numpy as np
    from gmid_plot import load_lut
    from circuits import DesignLUT, TOPOLOGIES, default_state, evaluate, stack_current

    luts = {"n": DesignLUT(load_lut(root / "luts/nch_mos_tt_27C.npz")),
            "p": DesignLUT(load_lut(root / "luts/pch_mos_tt_27C.npz"))}
    n, p = luts["n"], luts["p"]

    def size(lut, L, gmid, ID, VDS):
        op = lut.operating_point(L, gmid, ID, VDS)
        op.update(ID=ID, VDS=VDS, L=L, gmid=gmid, VDSAT=max(2 / gmid, 4 * lut.ut), lut=lut)
        return op

    def diode(lut, L, gmid, ID):              # diode-connected: VDS = VGS (fixed point)
        v = 0.4
        for _ in range(60):
            op = size(lut, L, gmid, ID, v)
            if abs(op["VGS"] - v) < 1e-8:
                break
            v = op["VGS"]
        return op

    def triode(lut, L, ID, VDS, VGS):         # gate set by the circuit: gm/Id (and W) follow from VGS
        g = lut.gmid_at(L, VDS, VGS)
        if not math.isfinite(g):
            raise RuntimeError(f"triode device: VGS = {VGS:.3f} V outside the LUT at L = {L} um, VDS = {VDS:.3f} V")
        return size(lut, L, g, ID, VDS)

    # ------------------------------------------------------------ core (GMIDTool engine, single-ended build)
    topo = next(t for t in TOPOLOGIES if t.key == "r2r")
    st = default_state(topo, luts, VDD)
    st["variant"] = "se"
    st["vars"].update(currents)
    for k, c in core.items():
        st["dev"][k].update({kk: float(v) for kk, v in c.items() if kk in ("gmid", "L", "VDS")})
    ctx = {"VDD": VDD, "CL": CL, "Cc": 0.0, "Rz": "none"}
    for _ in range(40):                       # Vicm = (NMOS tail stack voltage) + VGS1n = VICM
        ev = evaluate(topo, st, luts, ctx, True)
        if not ev.ok:
            raise RuntimeError("GMIDTool: " + ev.err)
        new = VICM - ev.rows["M1n,2n"]["op"]["VGS"]
        if abs(new - st["dev"]["M0n"]["VDS"]) < 1e-8:
            break
        st["dev"]["M0n"]["VDS"] = new
    o = {k: r["op"] for k, r in ev.rows.items()}
    plot = ev.plot
    pn, pp, fs, fc, sc, ss = o["M1n,2n"], o["M1p,2p"], o["M3,4"], o["M5,6"], o["M7,8"], o["M9,10"]

    # ------------------------------------------------------------ cascoded tails and the root leg
    # bottom device at VDS = Vdsat + MARGIN; its cascode sized in the bias-leg copy (wide-swing leg: gate of the
    # bottom device on the cascode's drain), where VDS(cascode) = VGS(bottom) − VDS(bottom)
    def tail(lut, key, ID):
        c = core[key]
        vdsb = max(2 / c["gmid"], 4 * lut.ut) + MARGIN
        b = size(lut, c["L"], c["gmid"], ID, vdsb)
        cas = size(lut, TAIL_CAS["L"], TAIL_CAS["gmid"], ID, b["VGS"] - vdsb)
        return b, cas

    t0n, t0nc = tail(n, "M0n", 2 * currents["I1n"])
    t0p, t0pc = tail(p, "M0p", 2 * currents["I1p"])
    vstack_n_op = VICM - pn["VGS"]                 # what the input CM leaves the NMOS tail stack
    vstack_p_op = VDD - VICM - pp["VGS"]
    tails = {}
    for nm, b, c, vop in (("n", t0n, t0nc, vstack_n_op), ("p", t0p, t0pc, vstack_p_op)):
        tails[nm] = {"vds_bottom": b["VDS"], "vstack_min_sat": b["VDSAT"] + c["VDSAT"],
                     "vstack_min_margin": b["VDS"] + c["VDSAT"] + MARGIN, "vstack_op": vop,
                     "cascode_vds_op": vop - b["VDS"], "cascode_margin_op": vop - b["VDS"] - c["VDSAT"]}

    # ------------------------------------------------------------ bias network
    b = {}
    sc_ = lambda op, ID, VDS: size(op["lut"], op["L"], op["gmid"], ID, VDS)   # copy of a device at its density
    b["MB1"] = sc_(t0n, IU, t0n["VDS"])                          # root leg = copy of M0n / M0nc
    b["MB2"] = sc_(t0nc, IU, b["MB1"]["VGS"] - t0n["VDS"])
    vbn, vbnc = b["MB1"]["VGS"], t0n["VDS"] + b["MB2"]["VGS"]
    b["MB11"] = sc_(fs, IU, fs["VDS"])                           # PMOS leg = copy of M3 / M5
    b["MB12"] = sc_(fc, IU, b["MB11"]["VGS"] - fs["VDS"])
    vbp_s, vbpc_s = b["MB11"]["VGS"], fs["VDS"] + b["MB12"]["VGS"]          # source-gate voltages (from VDD)
    b["MB13"] = sc_(t0p, IU, t0p["VDS"])                          # PMOS tail leg = copy of M0p / M0pc
    b["MB14"] = sc_(t0pc, IU, b["MB13"]["VGS"] - t0p["VDS"])
    vbpt_s, vbptc_s = b["MB13"]["VGS"], t0p["VDS"] + b["MB14"]["VGS"]
    # Sooch legs: diode matched to the cascode, triode with its gate on the same line
    b["MB19"] = diode(n, sc["L"], sc["gmid"], IU * sc["ID"] / sc["ID"])
    b["MB20"] = triode(n, ss["L"], IU, ss["VDS"], b["MB19"]["VGS"] + ss["VDS"])
    vbn2 = b["MB19"]["VGS"] + ss["VDS"]
    b["MB21"] = diode(n, t0nc["L"], t0nc["gmid"], IU)
    b["MB22"] = triode(n, t0n["L"], IU, t0n["VDS"], b["MB21"]["VGS"] + t0n["VDS"])
    b["MB23"] = diode(p, fc["L"], fc["gmid"], IU)
    b["MB24"] = triode(p, fs["L"], IU, fs["VDS"], b["MB23"]["VGS"] + fs["VDS"])
    b["MB25"] = diode(p, t0pc["L"], t0pc["gmid"], IU)
    b["MB26"] = triode(p, t0p["L"], IU, t0p["VDS"], b["MB25"]["VGS"] + t0p["VDS"])
    # the Sooch lines as built (they replace the ideal-leg values above in the circuit)
    vbnc_s, vbpc_sooch, vbptc_sooch = b["MB21"]["VGS"] + t0n["VDS"], b["MB23"]["VGS"] + fs["VDS"], b["MB25"]["VGS"] + t0p["VDS"]
    # feeders: copies of the root leg (NMOS sinks) and of the M3/M5 leg (PMOS sources), at their own drain voltage
    for k, d in (("MB3", "MB11"), ("MB5", "MB13"), ("MB7", "MB23"), ("MB9", "MB25")):
        b[k] = sc_(t0n, IU, t0n["VDS"])
        b["MB%d" % (int(k[2:]) + 1)] = sc_(t0nc, IU, b["MB1"]["VGS"] - t0n["VDS"])
    for k in ("MB15", "MB17"):
        b[k] = sc_(fs, IU, fs["VDS"])
        b["MB%d" % (int(k[2:]) + 1)] = sc_(fc, IU, b["MB11"]["VGS"] - fs["VDS"])

    def dev(op, name, typ, n_=1, role=""):
        return {"name": name, "type": typ, "n": n_, "role": role, "ID": op["ID"], "gmid": op["gmid"], "L": op["L"],
                "W": op["W"], "W_round": fingers(op["W"])[1], "ng": fingers(op["W"])[0], "VGS": op["VGS"], "VDS": op["VDS"], "VDSAT": op["VDSAT"],
                "margin": op["VDS"] - op["VDSAT"], "gm": op["GM"], "gds": 1 / op["RO"], "Cgg": op.get("CGG"),
                "fT": op.get("FT")}

    core_rows = [
        dev(t0n, "M0n", "n", 1, "NMOS tail"), dev(t0nc, "M0nc", "n", 1, "NMOS tail cascode"),
        dev(pn, "M1n,M2n", "n", 2, "NMOS input pair"),
        dev(t0p, "M0p", "p", 1, "PMOS tail"), dev(t0pc, "M0pc", "p", 1, "PMOS tail cascode"),
        dev(pp, "M1p,M2p", "p", 2, "PMOS input pair"),
        dev(fs, "M3,M4", "p", 2, "top folding sources"), dev(fc, "M5,M6", "p", 2, "PMOS cascodes"),
        dev(sc, "M7,M8", "n", 2, "NMOS mirror cascodes"), dev(ss, "M9,M10", "n", 2, "mirror (gates on node x)"),
    ]
    roles = {"MB1": "root leg (vbn)", "MB2": "root leg cascode", "MB11": "PMOS leg (vbp)", "MB12": "PMOS leg cascode",
             "MB13": "PMOS tail leg (vbpt)", "MB14": "PMOS tail leg cascode", "MB19": "Sooch vbn2 diode", "MB20": "Sooch vbn2 triode",
             "MB21": "Sooch vbnc diode", "MB22": "Sooch vbnc triode", "MB23": "Sooch vbpc diode", "MB24": "Sooch vbpc triode",
             "MB25": "Sooch vbptc diode", "MB26": "Sooch vbptc triode"}
    for k in ("MB3", "MB5", "MB7", "MB9"):
        roles[k], roles["MB%d" % (int(k[2:]) + 1)] = "NMOS feeder", "NMOS feeder cascode"
    for k in ("MB15", "MB17"):
        roles[k], roles["MB%d" % (int(k[2:]) + 1)] = "PMOS feeder", "PMOS feeder cascode"
    btype = lambda k: "n" if b[k]["lut"] is n else "p"
    bias_rows = [dev(b[k], k, btype(k), 1, roles[k]) for k in sorted(b, key=lambda s: int(s[2:]))]
    for r in bias_rows:
        r["triode"] = r["name"] in ("MB20", "MB22", "MB24", "MB26")

    # ------------------------------------------------------------ Gm against the input CM, cascoded tails (LUT)
    vicm = np.linspace(0.0, VDD, 241)

    def pair_cas(bt, ct, vgb, vgc, pr, vin, vfold, iters=48):
        lo, hi = np.zeros_like(vin), np.maximum(vin, 0.0)
        for _ in range(iters):
            mid = 0.5 * (lo + hi)
            it, _x = stack_current(bt["lut"], bt["L"], bt["W"], vgb, ct["lut"], ct["L"], ct["W"], vgc, mid)
            f = it - 2 * pr["lut"].id_at(pr["L"], pr["W"], vin - mid, vfold - mid)
            up = f > 0
            hi, lo = np.where(up, mid, hi), np.where(up, lo, mid)
        vs = 0.5 * (lo + hi)
        it, _x = stack_current(bt["lut"], bt["L"], bt["W"], vgb, ct["lut"], ct["L"], ct["W"], vgc, vs)
        gm = np.where(vin - vs > 0, pr["lut"].gm_at(pr["L"], pr["W"], vin - vs, vfold - vs), 0.0)
        return it, gm

    itn, gn = pair_cas(t0n, t0nc, t0n["VGS"], vbnc_s, pn, vicm, VDD - fs["VDS"])
    itp, gp = pair_cas(t0p, t0pc, t0p["VGS"], vbptc_sooch, pp, VDD - vicm, VDD - ss["VDS"])
    G = gn + gp
    at = lambda arr, v: float(np.interp(v, vicm, arr))
    # common-mode ranges (node voltages), saturation edges with Vdsat = max(2/(gm/Id), 4 UT)
    lo_n = tails["n"]["vstack_min_sat"] + pn["VGS"]
    hi_n = VDD - fs["VDS"] - pn["VDSAT"] + pn["VGS"]
    lo_p = ss["VDS"] + pp["VDSAT"] - pp["VGS"]
    hi_p = VDD - tails["p"]["vstack_min_sat"] - pp["VGS"]
    vddmin = pn["VGS"] + pp["VGS"] + tails["n"]["vstack_min_sat"] + tails["p"]["vstack_min_sat"]

    sid = lambda k, f: float(np.interp(math.log10(f), np.log10(o[k]["NOISE_F"]), o[k]["SID"]))
    Gm = pn["GM"] + pp["GM"]
    vn = {f"{f:g}": math.sqrt(2 * sum(sid(k, f) for k in ("M1n,2n", "M1p,2p", "M3,4", "M9,10"))) / Gm
          for f in (1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8)}
    i_core = 2 * fs["ID"] + t0p["ID"]
    i_bias = IU * 7                          # root leg + 4 NMOS feeders (which carry the PMOS legs and the
    #                                          P Sooch legs) + 2 PMOS feeders (N Sooch legs)
    pred = {
        "A0_dB": plot["a0db"], "ugf": plot["fu"], "pm": plot["pm"], "Gm_op": Gm, "gm1n": pn["GM"], "gm1p": pp["GM"],
        "Gm_vs_vicm": {f"{v:.2f}": at(G, v) for v in np.round(np.arange(0, VDD + 1e-9, 0.05), 2)},
        "gm1n_vs_vicm": {f"{v:.2f}": at(gn, v) for v in np.round(np.arange(0, VDD + 1e-9, 0.05), 2)},
        "gm1p_vs_vicm": {f"{v:.2f}": at(gp, v) for v in np.round(np.arange(0, VDD + 1e-9, 0.05), 2)},
        "Gm_min_mid": float(G[(vicm > 0.3) & (vicm < 0.9)].min()), "Gm_rail_low": at(G, 0.1), "Gm_rail_high": at(G, 1.1),
        "range_nmos": [lo_n, hi_n], "range_pmos": [lo_p, hi_p], "vdd_min": vddmin, "gap": vddmin - VDD,
        "vn_in": vn, "I_core": i_core, "I_bias": i_bias, "I_total": i_core + i_bias,
        "lines": {"vbn": vbn, "vbnc": vbnc_s, "vbn2": vbn2, "vbp": VDD - vbp_s, "vbpc": VDD - vbpc_sooch,
                  "vbpt": VDD - vbpt_s, "vbptc": VDD - vbptc_sooch, "x": ss["VGS"]},
        "tails": tails, "vicm_op": VICM, "vout_dc": ss["VGS"],
        "out_range": [ss["VDS"] + sc["VDSAT"], VDD - fs["VDS"] - fc["VDSAT"]],
        "sr": None, "metrics": [[r[0], r[1]] for r in ev.metrics.rows],
    }
    for r in ev.metrics.rows:
        if r[0] == "Slew rate":
            pred["sr"] = r[1]
    return {"VDD": VDD, "CL": CL, "VICM": VICM, "IU": IU, "MARGIN": MARGIN, "currents": currents,
            "core": core_rows, "bias": bias_rows, "prediction": pred}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--gmidtool", required=True, help="the GMIDTool folder (luts/, gmid_plot.py, gui_qt/)")
    ap.add_argument("--out", help="also write the JSON to this file")
    a = ap.parse_args()
    res = design(a.gmidtool)
    txt = json.dumps(res, indent=1, default=lambda x: float(x) if hasattr(x, "dtype") else str(x))
    print(txt)
    if a.out:
        Path(a.out).write_text(txt + "\n")


if __name__ == "__main__":
    main()
