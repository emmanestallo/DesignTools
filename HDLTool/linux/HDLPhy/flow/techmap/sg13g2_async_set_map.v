// HDLPhy: flip-flops with an asynchronous set onto sg13g2_sdfbbp_1, the only set/reset flip-flop of
// sg13g2_stdcell. Applied by hdlphy_flow.py before dfflibmap, and only when the project's dont-use list
// (config key dont_use) does not name sg13g2_sdfbbp_1; the PDK's list does, because IHP marks the cell
// obsolete (sg13g2_stdcell ReleaseNotes, rev 0.1.3) and its liberty has dont_use : true. Without this map,
// dfflibmap builds an async-set register as a reset flip-flop between two inverters.
//
// dfflibmap cannot use the cell itself: its next state is a scan mux, (SCE & SCD) | (!SCE & D). Here the
// scan mux is either off (SCE = 0, SCD = 0: next state D) or, for a clock enable, holds the register
// (SCD = Q, SCE = "not enabled"). Cell: posedge CLK, async clear !RESET_B, async preset !SET_B.
// Types mapped (positive-edge clock only; negedge and reset-only flip-flops are left to dfflibmap):
//   $_DFF_P?1_      async set
//   $_DFFE_P?1?_    async set, clock enable
//   $_DFFSR_P??_    async set and reset
//   $_DFFSRE_P???_  async set and reset, clock enable
// Set and reset asserted together: the cell gives Q = 1 (clear_preset_var1 : H), Yosys's $_DFFSR_ gives
// Q = 0 (reset wins). The two agree whenever set and reset are not asserted at the same time.
// Glue is written as fine-grained gates ($_NOT_), which the following abc pass maps.
// The pattern follows the PDK's libs.tech/librelane/sg13g2_stdcell_hv/sdfbbp_map.v.

// ---------------------------------------------------------------- async set

module \$_DFF_PN1_ (input C, input R, input D, output Q);
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(1'b0), .SCE(1'b0), .SET_B(R), .RESET_B(1'b1));
endmodule

module \$_DFF_PP1_ (input C, input R, input D, output Q);
  wire sb;
  \$_NOT_ _TECHMAP_sb (.A(R), .Y(sb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(1'b0), .SCE(1'b0), .SET_B(sb), .RESET_B(1'b1));
endmodule

// ---------------------------------------------------------------- async set, clock enable (E: enable)

module \$_DFFE_PN1P_ (input C, input R, input E, input D, output Q);
  wire en;
  \$_NOT_ _TECHMAP_en (.A(E), .Y(en));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(en), .SET_B(R), .RESET_B(1'b1));
endmodule

module \$_DFFE_PN1N_ (input C, input R, input E, input D, output Q);
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(E), .SET_B(R), .RESET_B(1'b1));
endmodule

module \$_DFFE_PP1P_ (input C, input R, input E, input D, output Q);
  wire sb, en;
  \$_NOT_ _TECHMAP_sb (.A(R), .Y(sb));
  \$_NOT_ _TECHMAP_en (.A(E), .Y(en));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(en), .SET_B(sb), .RESET_B(1'b1));
endmodule

module \$_DFFE_PP1N_ (input C, input R, input E, input D, output Q);
  wire sb;
  \$_NOT_ _TECHMAP_sb (.A(R), .Y(sb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(E), .SET_B(sb), .RESET_B(1'b1));
endmodule

// ---------------------------------------------------------------- async set and reset (S: set, R: reset)

module \$_DFFSR_PNN_ (input C, input S, input R, input D, output Q);
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(1'b0), .SCE(1'b0), .SET_B(S), .RESET_B(R));
endmodule

module \$_DFFSR_PNP_ (input C, input S, input R, input D, output Q);
  wire rb;
  \$_NOT_ _TECHMAP_rb (.A(R), .Y(rb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(1'b0), .SCE(1'b0), .SET_B(S), .RESET_B(rb));
endmodule

module \$_DFFSR_PPN_ (input C, input S, input R, input D, output Q);
  wire sb;
  \$_NOT_ _TECHMAP_sb (.A(S), .Y(sb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(1'b0), .SCE(1'b0), .SET_B(sb), .RESET_B(R));
endmodule

module \$_DFFSR_PPP_ (input C, input S, input R, input D, output Q);
  wire sb, rb;
  \$_NOT_ _TECHMAP_sb (.A(S), .Y(sb));
  \$_NOT_ _TECHMAP_rb (.A(R), .Y(rb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(1'b0), .SCE(1'b0), .SET_B(sb), .RESET_B(rb));
endmodule

// ---------------------------------------------------------------- async set and reset, clock enable

module \$_DFFSRE_PNNP_ (input C, input S, input R, input E, input D, output Q);
  wire en;
  \$_NOT_ _TECHMAP_en (.A(E), .Y(en));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(en), .SET_B(S), .RESET_B(R));
endmodule

module \$_DFFSRE_PNNN_ (input C, input S, input R, input E, input D, output Q);
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(E), .SET_B(S), .RESET_B(R));
endmodule

module \$_DFFSRE_PNPP_ (input C, input S, input R, input E, input D, output Q);
  wire rb, en;
  \$_NOT_ _TECHMAP_rb (.A(R), .Y(rb));
  \$_NOT_ _TECHMAP_en (.A(E), .Y(en));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(en), .SET_B(S), .RESET_B(rb));
endmodule

module \$_DFFSRE_PNPN_ (input C, input S, input R, input E, input D, output Q);
  wire rb;
  \$_NOT_ _TECHMAP_rb (.A(R), .Y(rb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(E), .SET_B(S), .RESET_B(rb));
endmodule

module \$_DFFSRE_PPNP_ (input C, input S, input R, input E, input D, output Q);
  wire sb, en;
  \$_NOT_ _TECHMAP_sb (.A(S), .Y(sb));
  \$_NOT_ _TECHMAP_en (.A(E), .Y(en));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(en), .SET_B(sb), .RESET_B(R));
endmodule

module \$_DFFSRE_PPNN_ (input C, input S, input R, input E, input D, output Q);
  wire sb;
  \$_NOT_ _TECHMAP_sb (.A(S), .Y(sb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(E), .SET_B(sb), .RESET_B(R));
endmodule

module \$_DFFSRE_PPPP_ (input C, input S, input R, input E, input D, output Q);
  wire sb, rb, en;
  \$_NOT_ _TECHMAP_sb (.A(S), .Y(sb));
  \$_NOT_ _TECHMAP_rb (.A(R), .Y(rb));
  \$_NOT_ _TECHMAP_en (.A(E), .Y(en));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(en), .SET_B(sb), .RESET_B(rb));
endmodule

module \$_DFFSRE_PPPN_ (input C, input S, input R, input E, input D, output Q);
  wire sb, rb;
  \$_NOT_ _TECHMAP_sb (.A(S), .Y(sb));
  \$_NOT_ _TECHMAP_rb (.A(R), .Y(rb));
  sg13g2_sdfbbp_1 _TECHMAP_REPLACE_ (.CLK(C), .D(D), .Q(Q), .Q_N(),
    .SCD(Q), .SCE(E), .SET_B(sb), .RESET_B(rb));
endmodule
