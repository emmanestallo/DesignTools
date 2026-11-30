// dco_fine_dsm: fine-tuning control of the LCDCO (IHP SG13G2).
//
// Function
//   The 12-bit fine word is split into a 6-bit integer RDAC code, fine[11:6], and a 6-bit fraction x = fine[5:0]
//   (widths: parameters INT_BITS, FRAC_BITS). A second-order MASH 1-1 delta-sigma modulator (two cascaded
//   FRAC_BITS-bit accumulators, modulus M = 2^FRAC_BITS = 64)
//   turns the fraction into y in {-1, 0, 1, 2} with
//       y = x/M - (1 - z^-1)^2 * e2,      e2 = sum2/M (quantization error of the second stage)
//   (the second accumulator adds the first one's new sum, so the shaped error has no extra delay). The code is
//       code = clamp(fine[11:6] + y, 0, 63)
//   and is delivered as two registered one-hot buses for the tap switches of the RDAC (64 taps, each selected by one row and one column line):
//       sel_lo[k] = (code[2:0] == k)   column select, sel_lo_n = ~sel_lo
//       sel_hi[k] = (code[5:3] == k)   row select,    sel_hi_n = ~sel_hi
//   i.e. the selected tap is 8 * (index of sel_hi) + (index of sel_lo).
//   Each of the 32 select outputs has its own flip-flop and no decoder logic follows the registers, so the
//   select lines change once per clock without decode glitches. In sg13g2_stdcell the 16 outputs whose reset
//   value is 1 (sel_lo[0], sel_hi[0], sel_lo_n[7:1], sel_hi_n[7:1]) are a reset flip-flop (sg13g2_dfrbpq_1)
//   followed by one inverter, because the library's only set/reset flip-flop is excluded from synthesis; a
//   single-input inverter cannot glitch, it only delays those outputs by one gate.
//
// Pipeline and latency
//   stage 1  input register: fine_q <= fine, en_q <= dsm_en
//   stage 2  MASH accumulators and carries, integer code aligned with them (int_q)
//   stage 3  clamp and one-hot decode into the 32 output flip-flops
//   Latency: 3 clock cycles. A fine word (or dsm_en) that is stable before rising edge k is shown on the
//   select outputs after rising edge k+2; the first MASH output y[1] appears at the same edge.
//
// Clock and the clock domain of fine/dsm_en
//   clk is the oscillator divided by 16 on chip (TSPC divider, analog part): 141-166 MHz over the tuning range,
//   nominal 150 MHz; the block is constrained for 5 ns (200 MHz). fine and dsm_en are sampled by the stage-1
//   register without a synchronizer. They must come from a register clocked by the same divided clock (the
//   macro brings it out as clk16), or be held stable around the rising edge of clk when they change. A word
//   that changes in the setup/hold window of the edge can be sampled partly old and partly new for one cycle.
//
// dsm_en
//   dsm_en = 0: the fraction is ignored, the MASH registers are held in their reset state (all zero, y = 0),
//   and the outputs select the integer code fine[11:6]. When dsm_en returns to 1, the MASH starts again from
//   the zero state.
//
// Reset (rstb, asynchronous, active low)
//   All registers are cleared, the MASH is in its zero state, and the select outputs show code 0:
//   sel_lo = sel_hi = 8'b0000_0001, sel_lo_n = sel_hi_n = 8'b1111_1110. Exactly one row and one column are
//   selected during and after reset, so the RDAC output is always connected to one tap (tap 0, the vdd end of the string: the highest tuning voltage and the highest fine frequency).
//
// Average and period of the code (M = 64)
//   From the zero state, sum1 after n updates is n*x mod M. After any multiple of M updates sum1 = 0, the second
//   carry is 0, and the sum of y over those updates is exactly (updates) * x/M: the mean code over any multiple
//   of 64 cycles counted from the first MASH update is fine[11:6] + x/64 exactly when no clamping occurs.
//   The output sequence is periodic with P = 2M / gcd(x, M) = 128 / gcd(x, 64) cycles (odd x: 128, x = 32: 4,
//   x = 0: constant), so the quantization error is a set of discrete tones at multiples of fclk/P.

module dco_fine_dsm #(
    parameter INT_BITS  = 6,
    parameter FRAC_BITS = 6
) (
    input  wire                          clk,
    input  wire                          rstb,
    input  wire                          dsm_en,
    input  wire [INT_BITS+FRAC_BITS-1:0] fine,
    output reg  [(1<<(INT_BITS/2))-1:0]  sel_lo,
    output reg  [(1<<(INT_BITS/2))-1:0]  sel_lo_n,
    output reg  [(1<<(INT_BITS-INT_BITS/2))-1:0] sel_hi,
    output reg  [(1<<(INT_BITS-INT_BITS/2))-1:0] sel_hi_n
);
    localparam LO_BITS = INT_BITS / 2;            // column part of the code (3)
    localparam HI_BITS = INT_BITS - LO_BITS;      // row part of the code (3)
    localparam N_LO    = 1 << LO_BITS;
    localparam N_HI    = 1 << HI_BITS;
    localparam CODE_MAX = (1 << INT_BITS) - 1;
    localparam SW      = INT_BITS + 2;            // signed width of int + y: -1 .. CODE_MAX + 2

    // ---------------------------------------------------------------- stage 1: input register
    reg [INT_BITS+FRAC_BITS-1:0] fine_q;
    reg                          en_q;

    always @(posedge clk or negedge rstb) begin
        if (!rstb) begin
            fine_q <= {(INT_BITS+FRAC_BITS){1'b0}};
            en_q   <= 1'b0;
        end else begin
            fine_q <= fine;
            en_q   <= dsm_en;
        end
    end

    wire [FRAC_BITS-1:0] frac = fine_q[FRAC_BITS-1:0];

    // ---------------------------------------------------------------- stage 2: MASH 1-1 and integer code
    reg [FRAC_BITS-1:0] sum1, sum2;
    reg                 carry1, carry2, carry2_prev;
    reg [INT_BITS-1:0]  int_q;

    wire [FRAC_BITS-1:0] next_sum1, next_sum2;
    wire                 next_carry1, next_carry2;

    // second accumulator fed by the first one's new sum: y = c1 + c2 - c2_prev has no extra delay
    assign {next_carry1, next_sum1} = {1'b0, frac} + {1'b0, sum1};
    assign {next_carry2, next_sum2} = {1'b0, next_sum1} + {1'b0, sum2};

    always @(posedge clk or negedge rstb) begin
        if (!rstb) begin
            sum1        <= {FRAC_BITS{1'b0}};
            sum2        <= {FRAC_BITS{1'b0}};
            carry1      <= 1'b0;
            carry2      <= 1'b0;
            carry2_prev <= 1'b0;
            int_q       <= {INT_BITS{1'b0}};
        end else begin
            int_q <= fine_q[INT_BITS+FRAC_BITS-1:FRAC_BITS];
            if (!en_q) begin
                // dsm_en = 0: MASH held in its reset state (y = 0)
                sum1        <= {FRAC_BITS{1'b0}};
                sum2        <= {FRAC_BITS{1'b0}};
                carry1      <= 1'b0;
                carry2      <= 1'b0;
                carry2_prev <= 1'b0;
            end else begin
                sum1        <= next_sum1;
                carry1      <= next_carry1;
                sum2        <= next_sum2;
                carry2_prev <= carry2;
                carry2      <= next_carry2;
            end
        end
    end

    // y = c1 + c2 - c2_prev in {-1, 0, 1, 2}
    wire signed [SW-1:0] y     = $signed({{(SW-1){1'b0}}, carry1}) + $signed({{(SW-1){1'b0}}, carry2})
                               - $signed({{(SW-1){1'b0}}, carry2_prev});
    wire signed [SW-1:0] sum_c = $signed({2'b00, int_q}) + y;
    wire [INT_BITS-1:0]  code  = (sum_c < 0)        ? {INT_BITS{1'b0}} :
                                 (sum_c > CODE_MAX) ? {INT_BITS{1'b1}} : sum_c[INT_BITS-1:0];

    // ---------------------------------------------------------------- stage 3: one-hot output registers
    wire [N_LO-1:0] onehot_lo = {{(N_LO-1){1'b0}}, 1'b1} << code[LO_BITS-1:0];
    wire [N_HI-1:0] onehot_hi = {{(N_HI-1){1'b0}}, 1'b1} << code[INT_BITS-1:LO_BITS];

    always @(posedge clk or negedge rstb) begin
        if (!rstb) begin
            // code 0: one row and one column selected during and after reset
            sel_lo   <= {{(N_LO-1){1'b0}}, 1'b1};
            sel_lo_n <= ~{{(N_LO-1){1'b0}}, 1'b1};
            sel_hi   <= {{(N_HI-1){1'b0}}, 1'b1};
            sel_hi_n <= ~{{(N_HI-1){1'b0}}, 1'b1};
        end else begin
            sel_lo   <= onehot_lo;
            sel_lo_n <= ~onehot_lo;
            sel_hi   <= onehot_hi;
            sel_hi_n <= ~onehot_hi;
        end
    end

endmodule
