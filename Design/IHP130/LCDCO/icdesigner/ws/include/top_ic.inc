* tb_lcdco fine-tuning runs: initial voltage of vtune (the filter capacitor of dco_rdac), chosen so that vtune is at the
* settled tap voltage Vt = vdd (64 - icode - en frac/64) / 64 of the run's code when the digital block first selects it.
* Until then (reset and the 3-cycle latency after the first clk16 edges, t1ic) the block selects code 0, the vdd end of
* the string, and the filter charges towards vdd with tau1ic (R_f + switch, C_f + varactor well; 203 ns measured in a
* first run, against 224 ns from the code-0 pole of 712 kHz with a 100 fF well):
*   v(t1) = vdd + (v(0) - vdd) exp(-t1/tau1) = Vt   ->   v(0) = vdd + (Vt - vdd) exp(t1/tau1)
* Without it, vtune would need about 2 us (6 time constants of the 475-731 kHz pole) to settle within 0.1 LSB.
.param t1ic=16.53n tau1ic=208.9n
.ic v(xdut.vtune)={vdd+(vdd*(64-icode-en*frac/64)/64-vdd)*exp(t1ic/tau1ic)}
