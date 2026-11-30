// Verilog view of dco_fine_dsm for co-simulation: wrapper with literal port widths (INT_BITS = FRAC_BITS = 6) around the
// RTL of Design/IHP130/LCDCO/digital/dco_fine_dsm.v, which lies next to this file as dco_fine_dsm_rtl.v (module renamed
// dco_fine_dsm_rtl, otherwise unchanged; written by build_fine_path.js; ICDesigner compiles every .v file of the view
// folder). The wrapper only exists because ICDesigner's port parser cannot evaluate the parameterized port ranges of
// the RTL.
`timescale 1ns/1ps
module dco_fine_dsm (
    input  wire        clk,
    input  wire        rstb,
    input  wire        dsm_en,
    input  wire [11:0] fine,
    output wire [7:0]  sel_lo,
    output wire [7:0]  sel_lo_n,
    output wire [7:0]  sel_hi,
    output wire [7:0]  sel_hi_n
);
    dco_fine_dsm_rtl #(.INT_BITS(6), .FRAC_BITS(6)) u_rtl (.clk(clk), .rstb(rstb), .dsm_en(dsm_en), .fine(fine),
        .sel_lo(sel_lo), .sel_lo_n(sel_lo_n), .sel_hi(sel_hi), .sel_hi_n(sel_hi_n));
endmodule
