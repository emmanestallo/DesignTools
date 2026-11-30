# HDLPhy stage 5: routing — global routing, timing repair with the global-routing parasitics, detailed routing
# (SKY130 met1..met5, IHP Metal2..TopMetal2), then filler cells.
source [file join $::env(HDLPHY_SCRIPTS) common.tcl]
load_stage 4_cts.odb
set has_clock [env_or HAS_CLOCK 1]
if {[llength [all_clocks]] && $has_clock} { catch { set_propagated_clock [all_clocks] } }

set_routing_layers -signal [env_or ROUTE_SIGNAL_LAYERS met1-met5] -clock [env_or ROUTE_CLOCK_LAYERS met1-met5]
global_route -congestion_iterations 50 -verbose
estimate_parasitics -global_routing

# One timing-repair pass with the global-routing parasitics, at the timing-repair corners (one scene each, see
# define_repair_scenes): the clock-tree stage repaired with placement estimates, which miss the routed wires.
# The cells it moves or adds are legalized and their nets routed again (incremental global routing).
report_scene_slacks route-before-repair
if {$has_clock} {
  repair_timing -setup -hold -hold_margin [env_or HOLD_MARGIN 0.05]
} else {
  repair_timing -setup
}
global_route -start_incremental
detailed_placement
global_route -end_incremental
estimate_parasitics -global_routing
report_scene_slacks route-after-repair

detailed_route -output_drc [report_file drc.rpt] -verbose 1

# fill the empty sites (decaps first, then plain fill cells)
filler_placement $::env(FILL_CELLS)
check_placement

# power grid: every cell's power and ground pin on its net, and every VPWR/VGND shape connected to the pins
connect_pg
metric pg_unconnected_pins [unconnected_pg_pins]
foreach net {VPWR VGND} {
  set ok 0
  catch { set ok [check_power_grid -net $net -error_file [report_file pdn_$net.rpt]] }
  metric pdn_[string tolower $net]_connected [expr {$ok ? 1 : 0}]
}

# reports (with several timing-repair scenes: the worst path over them; power at the command scene, the
# configured corner)
set_propagated_clock [all_clocks]
report_checks -path_delay max -fields {slew cap input nets fanout} -format full_clock_expanded > [report_file timing_setup.rpt]
report_checks -path_delay min -fields {slew cap input nets fanout} -format full_clock_expanded > [report_file timing_hold.rpt]
if {[llength [env_or REPAIR_LIBS ""]]} {
  report_power -scene [get_full_name [sta::cmd_scene]] > [report_file power.rpt]
} else {
  report_power > [report_file power.rpt]
}
report_design_area > [report_file area.rpt]
report_metrics route

# wire length and the DRC count come from the router log (hdlphy_flow.py)
catch {
  set pw [sta::design_power [sta::cmd_scene]]
  metric power_total_w [format %.4g [lindex $pw 3]]
}

save_stage 5_route
write_def [result final.def]
write_verilog [result final.v]
write_verilog -include_pwr_gnd [result final_pg.v]
