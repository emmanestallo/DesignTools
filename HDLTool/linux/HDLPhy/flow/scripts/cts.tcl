# HDLPhy stage 4: clock tree synthesis and timing repair (only buffering when there is no clock).
# The timing repair sees every timing-repair corner (REPAIR_LIBS, one STA scene each; define_repair_scenes):
# setup is repaired against the slow corner and hold against the fast one, with HOLD_MARGIN ns of extra hold slack.
source [file join $::env(HDLPHY_SCRIPTS) common.tcl]
load_stage 3_place.odb

if {[env_or HAS_CLOCK 0]} {
  # SKY130: clkbuf_16 root, clkbuf_4/8; IHP: buf_16 root, buf_8/4/2 (LibreLane's CTS settings)
  clock_tree_synthesis -root_buf $::env(CTS_ROOT_BUFFER) -buf_list $::env(CTS_BUFFERS) -sink_clustering_enable
  set_propagated_clock [all_clocks]
  estimate_parasitics -placement
  repair_clock_nets
  detailed_placement
  estimate_parasitics -placement
  report_scene_slacks cts-before-repair
  repair_timing -setup -hold -hold_margin [env_or HOLD_MARGIN 0.05]
  report_scene_slacks cts-after-repair
  detailed_placement
} else {
  puts "No clock: skipping clock tree synthesis"
  estimate_parasitics -placement
  repair_timing -setup
  detailed_placement
}
check_placement -verbose

report_metrics cts
save_stage 4_cts
