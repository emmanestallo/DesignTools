#!/usr/bin/env bash
# tests/wave_fixtures.sh <out-dir> — small PDK-free ngspice decks whose raw files feed tests/t_wave.js:
#   <out>/tran/tran.raw    pulse into RC and series RLC (ringing), switched load on a supply (i(vsup))
#   <out>/big/tran.raw     a 5 GHz clock sampled every 0.1 ps (>= 100k points, decimation)
#   <out>/dc/dc.raw        diode + resistor DC sweep
#   <out>/dc_desc/dc.raw   the same swept downwards (1.8 V -> 0): x decreases monotonically
#   <out>/noise/noise.raw  RC low-pass output noise
#   <out>/ac_r{500,1k,2k}/ac.raw  RC low-pass AC, R swept (three datasets / runs)
#   <out>/xy/tran.raw      Lissajous: two 1 V sines 90° apart (1 MHz) and a 2 MHz sine, for X-Y plots
#   <out>/vco/tran.raw     a clock whose frequency settles from 2.0 to 2.4 GHz (time constant 3 ns), for freq(...)
set -eu
out=$(mkdir -p "$1" && cd "$1" && pwd -P)
NG=${NGSPICE:-$HOME/eda/tools/ngspice/bin/ngspice}
run() { # dir deck
  mkdir -p "$out/$1"
  printf '%s\n' "$2" > "$out/$1/input.cir"
  (cd "$out/$1" && "$NG" -b input.cir > run.log 2>&1) || { echo "ngspice failed in $1"; tail -20 "$out/$1/run.log"; exit 1; }
}
run tran "* wave fixture: transient
vin in 0 pulse(0 1.8 1n 50p 50p 4n 10n)
r1 in out 1k
c1 out 0 1p
r2 in a 20
l1 a ring 5n
c2 ring 0 1p
vsup vdd 0 dc 1.8
s1 vdd sw in 0 swm
.model swm sw vt=0.9 vh=0.1 ron=10 roff=1e9
rload sw 0 1k
csw sw 0 0.5p
.control
set filetype=binary
tran 5p 20n 0 10p
write tran.raw v(in) v(out) v(ring) v(sw) i(vsup)
quit
.endc
.end"
run big "* wave fixture: fast clock, many points
vclk clk 0 pulse(0 1 0 20p 20p 80p 200p)
rc clk ck2 100
cc ck2 0 0.2p
.control
set filetype=binary
tran 0.1p 20n 0 0.1p
write tran.raw v(clk) v(ck2)
quit
.endc
.end"
run dc "* wave fixture: DC sweep
vin in 0 dc 0
r1 in out 1k
d1 out 0 dmod
.model dmod d is=1e-14
.control
set filetype=binary
dc vin 0 1.8 0.01
write dc.raw v(in) v(out) i(vin)
quit
.endc
.end"
run dc_desc "* wave fixture: DC sweep run downwards
vin in 0 dc 0
r1 in out 1k
d1 out 0 dmod
.model dmod d is=1e-14
.control
set filetype=binary
dc vin 1.8 0 -0.01
write dc.raw v(in) v(out) i(vin)
quit
.endc
.end"
run noise "* wave fixture: noise
vin in 0 dc 0 ac 1
r1 in out 10k
c1 out 0 1p
.control
set filetype=binary
noise v(out) vin dec 20 1k 10g
setplot noise1
write noise.raw all
quit
.endc
.end"
run xy "* wave fixture: X-Y (Lissajous)
va a 0 sin(0 1 1meg 0 0 0)
vb b 0 sin(0 1 1meg 0 0 90)
vc c 0 sin(0 0.6 2meg 0 0 0)
ra a 0 1k
rb b 0 1k
rc c 0 1k
.control
set filetype=binary
tran 1n 2u 0 1n
write tran.raw v(a) v(b) v(c)
quit
.endc
.end"
# phase 2π(f1 t + df τ (exp(−t/τ) − 1)): instantaneous frequency f1 − df exp(−t/τ), 0 to 1.2 V with tanh edges
run vco "* wave fixture: VCO settling, 2.0 -> 2.4 GHz
bclk clk 0 v = 0.6 + 0.6*tanh(4*sin(6.283185307179586*(2.4e9*time + 0.4e9*3e-9*(exp(-time/3e-9) - 1))))
rclk clk 0 1k
.control
set filetype=binary
tran 2p 20n 0 2p
write tran.raw v(clk)
quit
.endc
.end"
for r in 500 1k 2k; do
run "ac_r$r" "* wave fixture: RC low-pass, R = $r
vin in 0 dc 0 ac 1
r1 in out $r
c1 out 0 1p
.control
set filetype=binary
ac dec 50 1meg 100g
write ac.raw v(in) v(out) i(vin)
quit
.endc
.end"
done
ls -l "$out"/*/*.raw
