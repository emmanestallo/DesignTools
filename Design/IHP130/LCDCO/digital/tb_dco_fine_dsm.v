// tb_dco_fine_dsm: self-checking testbench of dco_fine_dsm (RTL or the post-route gate-level netlist),
// 12-bit fine word: fine[11:6] integer RDAC code, fine[5:0] fraction (6-bit MASH 1-1 accumulators, M = 64).
//
// Checks
//   (a) every sampled cycle: sel_lo and sel_hi one-hot, sel_lo_n == ~sel_lo, sel_hi_n == ~sel_hi
//   (b) mean of the decoded code over a multiple of 64 cycles, counted from the MASH zero state,
//       == integer + fraction/64 exactly (no clamping)
//   (c) code - integer in -1 .. +2; every sample equal to an independent MASH 1-1 model of the testbench;
//       the sequence is periodic with P = 128 / gcd(fraction, 64) (odd fraction: 128) and with no shorter period
//   (d) clamping at 0 and 63: samples equal clamp(integer + y), mean reported against the unclamped value
//   (e) dsm_en = 0: constant integer code; latency of the fine -> select path
//   (f) reset: code 0 during reset (asynchronous), restart of the MASH from the zero state after reset
// The DUT is sampled at the falling clock edge; inputs change at the falling edge (after sampling).
// Plusargs: +trace=FILE (all 32 outputs of every sampled cycle, for the RTL / gate-level comparison),
//           +seq=PREFIX  (256 cycles of the code for every fraction 1..63 at integer 31, PREFIX_all.txt,
//                         lines "<fraction> <code>", the input of a spectrum analysis).
// The last line is "TEST PASSED" or "TEST FAILED (<n> errors)"; run_sim.sh turns it into the exit code.
`timescale 1ns/1ps

module tb_dco_fine_dsm;
    localparam FRAC_BITS = 6;
    localparam M       = 1 << FRAC_BITS; // accumulator modulus, 64
    localparam LATENCY = 3;              // clock cycles from fine/dsm_en to the select outputs (header of the RTL)
    localparam MAXN    = 1024;           // longest window of run_case

    reg         clk = 1'b0;
    reg         rstb = 1'b0;
    reg         dsm_en = 1'b0;
    reg  [11:0] fine = 12'd0;
    wire [7:0]  sel_lo, sel_lo_n, sel_hi, sel_hi_n;

    dco_fine_dsm dut (.clk(clk), .rstb(rstb), .dsm_en(dsm_en), .fine(fine),
                      .sel_lo(sel_lo), .sel_lo_n(sel_lo_n), .sel_hi(sel_hi), .sel_hi_n(sel_hi_n));

    always #3.333 clk = ~clk;            // 150 MHz nominal clock (6.666 ns)

    integer errors = 0;
    integer cycles_checked = 0;
    integer trace_fd = 0;
    reg [1023:0] trace_name, seq_prefix;
    reg          have_seq;

    // ------------------------------------------------------------ decoding and the per-cycle check (a)
    function integer onehot_index;       // index of the single set bit, -1 if not one-hot (x/z count as errors)
        input [7:0] v;
        integer i, n, idx;
        begin
            n = 0; idx = -1;
            for (i = 0; i < 8; i = i + 1) if (v[i] === 1'b1) begin n = n + 1; idx = i; end
                else if (v[i] !== 1'b0) n = n + 10;
            onehot_index = (n == 1) ? idx : -1;
        end
    endfunction

    function integer code_of;            // decoded RDAC code 8 * row + column, -1 if the outputs are invalid
        input [7:0] lo, lon, hi, hin;
        integer il, ih;
        begin
            il = onehot_index(lo);
            ih = onehot_index(hi);
            if (il < 0 || ih < 0 || (lon !== ~lo) || (hin !== ~hi)) code_of = -1;
            else code_of = 8 * ih + il;
        end
    endfunction

    always @(negedge clk) begin : per_cycle
        integer c;
        c = code_of(sel_lo, sel_lo_n, sel_hi, sel_hi_n);
        cycles_checked = cycles_checked + 1;
        if (c < 0) begin
            errors = errors + 1;
            if (errors < 20) $display("ERROR (a) t=%0t: outputs not one-hot/complementary: lo=%b lo_n=%b hi=%b hi_n=%b",
                                      $time, sel_lo, sel_lo_n, sel_hi, sel_hi_n);
        end
        if (trace_fd != 0) $fdisplay(trace_fd, "%h %h %h %h", sel_lo, sel_lo_n, sel_hi, sel_hi_n);
    end

    // The decoded outputs now. The initial block samples them itself right after a falling edge (a value
    // stored by the always block above at the same edge would race with it).
    function integer code_now;
        input dummy;
        code_now = code_of(sel_lo, sel_lo_n, sel_hi, sel_hi_n);
    endfunction

    // ------------------------------------------------------------ testbench model of the MASH 1-1
    integer m_s1, m_s2, m_c1, m_c2, m_c2p;
    task model_reset;
        begin m_s1 = 0; m_s2 = 0; m_c1 = 0; m_c2 = 0; m_c2p = 0; end
    endtask
    task model_step;                     // one MASH update with fraction x; y = c1 + c2 - c2_prev
        input integer x;
        output integer y;
        begin
            m_s1 = m_s1 + x;
            m_c1 = (m_s1 >= M) ? 1 : 0;
            m_s1 = m_s1 % M;
            m_c2p = m_c2;
            m_s2 = m_s2 + m_s1;
            m_c2 = (m_s2 >= M) ? 1 : 0;
            m_s2 = m_s2 % M;
            y = m_c1 + m_c2 - m_c2p;
        end
    endtask
    function integer clamp63;
        input integer v;
        clamp63 = (v < 0) ? 0 : ((v > 63) ? 63 : v);
    endfunction
    function integer gcd;
        input integer a, b;
        integer t;
        begin
            while (b != 0) begin t = a % b; a = b; b = t; end
            gcd = a;
        end
    endfunction

    // ------------------------------------------------------------ helpers
    task wait_neg;                       // wait for n falling edges
        input integer n;
        integer i;
        begin for (i = 0; i < n; i = i + 1) @(negedge clk); end
    endtask

    // Holds dsm_en = 0 (MASH in its reset state), then applies {integ, frac} with dsm_en = 1 at a falling
    // edge and checks n cycles of the result against the model (n a multiple of 64, at most MAXN).
    // exact = 1: the mean must equal integ + frac/64 exactly and the period must be 128/gcd(frac, 64).
    // seq_fd != 0: the lines "<frac> <code>" go to that file.
    reg [7:0] codes [0:MAXN-1];
    task run_case;
        input integer integ, frac, n, exact, seq_fd;
        integer i, c, y, expect, sum, sum_unclamped, dev_min, dev_max, nclip, per, per_ok, per_min_ok;
        real mean, target;
        begin
            dsm_en = 1'b0;
            wait_neg(LATENCY + 2);                // MASH cleared
            fine = integ * M + frac;
            dsm_en = 1'b1;
            wait_neg(LATENCY);                    // first sample with the first MASH update (y[1])
            model_reset;
            sum = 0; sum_unclamped = 0; dev_min = 99; dev_max = -99; nclip = 0;
            for (i = 0; i < n; i = i + 1) begin
                c = code_now(0);
                codes[i] = c;
                model_step(frac, y);
                expect = clamp63(integ + y);
                if (expect != integ + y) nclip = nclip + 1;
                if (c != expect) begin
                    errors = errors + 1;
                    if (errors < 20) $display("ERROR (c) int=%0d frac=%0d n=%0d: code %0d, model %0d", integ, frac, i + 1, c, expect);
                end
                if (c - integ < dev_min) dev_min = c - integ;
                if (c - integ > dev_max) dev_max = c - integ;
                sum = sum + c;
                sum_unclamped = sum_unclamped + integ + y;
                if (seq_fd != 0) $fdisplay(seq_fd, "%0d %0d", frac, c);
                @(negedge clk);
            end
            mean = sum * 1.0 / n;
            target = integ + frac * 1.0 / M;
            // period: P = 128 / gcd(frac, 64) (P = 1 for frac = 0); minimal unless clamping removes the variation
            per = (frac == 0) ? 1 : (2 * M) / gcd(frac, M);
            per_ok = 1; per_min_ok = (per == 1);
            for (i = per; i < n; i = i + 1) if (codes[i] != codes[i - per]) per_ok = 0;
            if (per > 1) for (i = per / 2; i < n; i = i + 1) if (codes[i] != codes[i - per / 2]) per_min_ok = 1;
            if (dev_min < -1 || dev_max > 2) begin
                errors = errors + 1;
                $display("ERROR (c) int=%0d frac=%0d: code - int outside -1..+2 (%0d..%0d)", integ, frac, dev_min, dev_max);
            end
            if (exact) begin
                if (sum * M != n * (integ * M + frac) || nclip != 0) begin
                    errors = errors + 1;
                    $display("ERROR (b) int=%0d frac=%0d: mean %0.9f, expected %0.9f exactly", integ, frac, mean, target);
                end else if (n >= 2 * per && (!per_ok || !per_min_ok)) begin
                    errors = errors + 1;
                    $display("ERROR (c) int=%0d frac=%0d: sequence not periodic with exactly P = %0d (window %0d)", integ, frac, per, n);
                end else if (seq_fd == 0)
                    $display("PASS  (b,c) int=%2d frac=%2d N=%4d: mean %0.6f = int + frac/64 exactly; code-int in %0d..%0d; period %0d%0s",
                             integ, frac, n, mean, dev_min, dev_max, per, (n >= 2 * per) ? " (checked)" : " (window < 2P, not checked)");
            end else begin
                // clamped: the samples follow clamp(int + y); the mean moves by (clipped excess)/N
                if (sum_unclamped * M != n * (integ * M + frac) || !per_ok) begin
                    errors = errors + 1;
                    $display("ERROR (d) int=%0d frac=%0d: unclamped model mean not exact or sequence not periodic", integ, frac);
                end else
                    $display("PASS  (d)   int=%2d frac=%2d N=%4d: clamped mean %0.6f, unclamped %0.6f, shift %+0.6f (%0d of %0d samples clipped); code-int in %0d..%0d",
                             integ, frac, n, mean, target, mean - target, nclip, n, dev_min, dev_max);
            end
        end
    endtask

    // ------------------------------------------------------------ test sequence
    integer k, ok, fd, lat, y;
    initial begin
        have_seq = $value$plusargs("seq=%s", seq_prefix);
        if ($value$plusargs("trace=%s", trace_name)) trace_fd = $fopen(trace_name, "w");

        // (f) reset from time 0: code 0 while rstb is low
        #1;
        if (code_now(0) !== 0) begin errors = errors + 1; $display("ERROR (f) code %0d at t = 1 ns in reset, expected 0", code_now(0)); end
        wait_neg(4);
        if (code_now(0) !== 0) begin errors = errors + 1; $display("ERROR (f) code %0d during reset, expected 0", code_now(0)); end
        rstb = 1'b1;
        ok = 1;
        repeat (LATENCY + 5) begin                // every cycle after the release: code 0 (fine = 0)
            @(negedge clk);
            if (code_now(0) !== 0) ok = 0;
        end
        if (!ok) begin errors = errors + 1; $display("ERROR (f) code not 0 in the cycles after reset with fine = 0"); end
        else $display("PASS  (f)   code 0 (sel_lo = sel_hi = 00000001, sel_lo_n = sel_hi_n = 11111110) during and after reset");

        // (e) latency, then dsm_en = 0: integer code only, the fraction ignored
        dsm_en = 1'b0;
        fine = 5 * M + 50;
        wait_neg(LATENCY + 2);
        fine = 42 * M + 63;                      // changed right after a falling edge
        lat = -1;
        for (k = 0; k < 8 && lat < 0; k = k + 1) begin
            @(negedge clk);
            if (code_now(0) == 42) lat = k + 1;
        end
        // a change after falling edge j is sampled at rising edge j+1 and shown after rising edge j+LATENCY
        if (lat != LATENCY) begin errors = errors + 1; $display("ERROR (e) latency %0d cycles, expected %0d", lat, LATENCY); end
        else $display("PASS  (e)   latency fine -> sel_* = %0d clock cycles", lat);
        ok = 1;
        for (k = 0; k < 6; k = k + 1) begin
            fine = (k * 13 % 64) * M + (k * 37 % M) + 1;
            wait_neg(LATENCY);
            repeat (64) begin
                if (code_now(0) != (k * 13 % 64)) ok = 0;
                @(negedge clk);
            end
        end
        if (!ok) begin errors = errors + 1; $display("ERROR (e) dsm_en = 0 does not give the constant integer code"); end
        else $display("PASS  (e)   dsm_en = 0: constant integer code for 6 words with non-zero fractions (64 cycles each)");

        // (b), (c): exact means without clamping, over multiples of 64 cycles
        run_case(31, 0,  64,  1, 0);
        run_case(31, 1,  64,  1, 0);    // window 64 < 2P: the period is checked in the 256-cycle run
        run_case(31, 1,  256, 1, 0);
        run_case(31, 32, 64,  1, 0);
        run_case(31, 63, 256, 1, 0);
        run_case(31, 37, 128, 1, 0);
        run_case(31, 37, 1024, 1, 0);
        run_case(31, 20, 192, 1, 0);
        run_case(1,  37, 256, 1, 0);
        run_case(1,  1,  256, 1, 0);
        run_case(1,  63, 256, 1, 0);
        run_case(0,  0,  64,  1, 0);
        run_case(61, 63, 256, 1, 0);
        run_case(62, 0,  64,  1, 0);
        run_case(63, 0,  64,  1, 0);
        // (d) clamping
        run_case(0,  37, 256, 0, 0);
        run_case(0,  63, 256, 0, 0);
        run_case(62, 37, 256, 0, 0);
        run_case(63, 37, 256, 0, 0);
        run_case(63, 63, 256, 0, 0);

        // (f) asynchronous reset in the middle of a run (between clock edges), then restart from the zero state
        dsm_en = 1'b1;
        fine = 20 * M + 37;
        wait_neg(100);
        #1.1 rstb = 1'b0;
        #0.5;
        if (code_now(0) !== 0) begin errors = errors + 1; $display("ERROR (f) asynchronous reset: code %0d 0.5 ns after rstb fell", code_now(0)); end
        wait_neg(5);
        if (code_now(0) !== 0) begin errors = errors + 1; $display("ERROR (f) code %0d during reset", code_now(0)); end
        rstb = 1'b1;                             // released right after a falling edge, fine and dsm_en held
        wait_neg(LATENCY);
        model_reset;
        ok = 1;
        for (k = 0; k < 256; k = k + 1) begin
            model_step(37, y);
            if (code_now(0) != 20 + y) ok = 0;
            @(negedge clk);
        end
        if (!ok) begin errors = errors + 1; $display("ERROR (f) sequence after reset differs from the MASH started at zero"); end
        else $display("PASS  (f)   asynchronous reset: code 0 within 0.5 ns; after release the MASH restarts from zero (256 cycles match)");

        // every fraction 1..63 at integer 31 (no clamping): exact mean and period, sequences for the spectrum check
        fd = 0;
        if (have_seq) fd = $fopen({seq_prefix, "_all.txt"}, "w");
        k = errors;
        for (lat = 1; lat < M; lat = lat + 1) run_case(31, lat, 256, 1, fd);
        if (errors == k) $display("PASS  (b,c) fractions 1..63 at integer 31, 256 cycles each: means exact, periods 128/gcd(frac, 64)");
        if (fd != 0) begin $fclose(fd); $display("INFO  code sequences written to %0s_all.txt", seq_prefix); end

        if (trace_fd != 0) begin $fclose(trace_fd); trace_fd = 0; end
        $display("INFO  %0d cycles checked for one-hot and complementary outputs (a)", cycles_checked);
        if (errors == 0) $display("TEST PASSED");
        else $display("TEST FAILED (%0d errors)", errors);
        $finish;
    end
endmodule
