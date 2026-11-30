# HDLPhy, after routing: sign-off timing of the routed design at several corners (one STA scene per corner).
# SIGNOFF_LIBS: corner name, liberty file, ... (slow, typical, fast by default; hdlphy_flow.py signoff_corner_list).
# Parasitics: OpenRCX extraction of the routed wires with RCX_RULES (LibreLane's nominal rules), written to
# results/final.spef; without rules, the placement-based estimate with the PDK's wire RC.
# One "##HDLPHY-SIGNOFF <corner> <setup WNS> <setup TNS> <hold WHS> <hold TNS>" line per corner (ns, "none"
# when the corner has no timing path), and reports/timing_signoff.rpt.
source [file join $::env(HDLPHY_SCRIPTS) common.tcl]

set corners {}
foreach {name lib} $::env(SIGNOFF_LIBS) {
  read_liberty $lib
  lappend corners $name $lib
}
read_db [result 5_route.odb]
read_sdc $::env(SDC)
if {[llength [all_clocks]]} { set_propagated_clock [all_clocks] }

set rules [env_or RCX_RULES ""]
if {$rules ne ""} {
  # LibreLane's OpenRCX settings
  set_extraction_rules_file $rules
  extract_parasitics -lef_res -cc_model 12 -max_res 50 -context_depth 5 -coupling_threshold 0.1
  # relative to the run folder (the working directory): write_spef cannot open a path with spaces
  set spef [file join results final.spef]
  write_spef $spef
  # one annotation per scene: scenes that share one SPEF name are reduced with the first scene's library
  # (their slack differs from a single-corner run); separate names match it exactly
  foreach {name lib} $corners { read_spef -name spef_$name $spef }
  foreach {name lib} $corners { define_scene $name -liberty [list $lib] -spef spef_$name }
} else {
  foreach {name lib} $corners { define_scene $name -liberty [list $lib] }
  set_rc
  estimate_parasitics -placement
}

proc ns {v} {
  set s [sta::format_time $v 4]
  return [expr {[string match -nocase *INF* $s] ? "none" : $s}]
}

set rpt [open [report_file timing_signoff.rpt] w]
puts $rpt "Sign-off timing after routing, one scene per corner"
puts $rpt "Parasitics: [expr {$rules ne {} ? "OpenRCX extraction, [file tail $rules] (results/final.spef)" : {placement estimate}}]"
puts $rpt "Constraints: [file tail $::env(SDC)]; clock uncertainty [env_or SIGNOFF_UNCERTAINTY {as set there}]"
puts $rpt ""
puts $rpt [format "%-20s %12s %12s %12s %12s" Corner "Setup WNS" "Setup TNS" "Hold WHS" "Hold TNS"]
foreach {name lib} $corners {
  set sc [get_scenes $name]
  set row [list [ns [sta::worst_slack_scene $sc max]] [ns [sta::total_negative_slack_scene_cmd $sc max]] \
             [ns [sta::worst_slack_scene $sc min]] [ns [sta::total_negative_slack_scene_cmd $sc min]]]
  puts "##HDLPHY-SIGNOFF $name [join $row { }]"
  puts $rpt [format "%-20s %12s %12s %12s %12s" $name {*}$row]
}
puts $rpt "(ns; none: no timing path)"
close $rpt
# the worst setup and hold path of each corner
foreach {name lib} $corners {
  foreach {kind delay} {setup max hold min} {
    set fh [open [report_file timing_signoff.rpt] a]
    puts $fh "\n==== $name, $kind"
    close $fh
    report_checks -path_delay $delay -scenes $name -fields {slew cap input net fanout} -format full_clock_expanded >> [report_file timing_signoff.rpt]
  }
}
