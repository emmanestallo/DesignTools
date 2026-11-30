// HDLPhy regression design: registers with an asynchronous set (with and without a clock enable), with
// asynchronous set and reset, and plain reset registers. With sg13g2_sdfbbp_1 allowed (config key dont_use),
// each of the 8 registers with a set must be one sg13g2_sdfbbp_1; the 4 reset-only registers stay reset
// flip-flops.
module set_reset (
    input  wire       clk,
    input  wire       rstb,      // asynchronous, active low: sets set_q, clears clr_q
    input  wire       clrb,      // asynchronous clear of both_q, active low
    input  wire       en,
    input  wire [3:0] d,
    output reg  [3:0] set_q,     // async set
    output reg  [1:0] set_en_q,  // async set, clock enable
    output reg  [1:0] both_q,    // async set (rstb) and async clear (clrb), clear wins
    output reg  [3:0] clr_q      // async reset only
);
    always @(posedge clk or negedge rstb)
        if (!rstb) set_q <= 4'b1111; else set_q <= {set_q[2:0], d[0] ^ d[3]};
    always @(posedge clk or negedge rstb)
        if (!rstb) set_en_q <= 2'b11; else if (en) set_en_q <= d[2:1];
    always @(posedge clk or negedge clrb or negedge rstb)
        if (!clrb) both_q <= 2'b00; else if (!rstb) both_q <= 2'b11; else both_q <= d[1:0] & set_q[1:0];
    always @(posedge clk or negedge rstb)
        if (!rstb) clr_q <= 4'b0000; else clr_q <= clr_q + {3'b000, en};
endmodule
