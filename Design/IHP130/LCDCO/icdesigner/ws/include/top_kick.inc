* tb_lcdco: start-up kick and saved vectors
* The kick is the one of tb_osc (current pulse ikick for 0.4 ns, out of tp, through IK, into tn). It is applied here and
* not in the schematic because tp and tn are internal nets of lcdco (hierarchical names xdut.tp, xdut.tn).
IK xdut.tp xdut.tn pulse(0 {ikick} 0.2n 50p 50p 0.4n 1)
* Tank wiring allowance (testbench only, not in lcdco): 290 fF from each tank node to vss, the value with which the
* schematic testbench of the oscillator reproduces its post-layout frequency (within +0.02 % at coarse 8,
* +0.96 % at coarse 0, -0.61 % at coarse 15). Results compare with the band "without rails".
CWTP xdut.tp 0 290f
CWTN xdut.tn 0 290f
.save v(xdut.tp) v(xdut.tn) v(outp) v(outn) v(clk16) v(xdut.vtune) v(xdut.sel_hi[4]) v(xdut.sel_hi_n[4]) v(rstb) i(vdd) i(vddd) i(vh)
* one OpenMP thread per run (ngspice's spinit sets num_threads=8, which overrides OMP_NUM_THREADS; on a loaded machine
* the extra threads cost CPU time without making the run faster); this block runs before the analysis block
.control
set num_threads=1
.endc
