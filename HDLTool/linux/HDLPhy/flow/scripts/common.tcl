# HDLPhy: helpers shared by the OpenROAD stage scripts.
# Parameters come from the environment (set by hdlphy_flow.py).

proc env_or {name default} {
  if {[info exists ::env($name)] && $::env($name) ne ""} { return $::env($name) }
  return $default
}

# One "##HDLPHY-METRIC <key> <value>" line per metric; hdlphy_flow.py collects them into metrics.json.
proc metric {key value} { puts "##HDLPHY-METRIC $key $value" }

proc result {name} { return [file join $::env(RESULTS) $name] }
proc report_file {name} { return [file join $::env(REPORTS) $name] }

proc read_libs {} {
  read_liberty $::env(LIB)
  # the other timing-repair corners (REPAIR_LIBS: corner liberty ...; cts and route stages only)
  foreach {name lib} [env_or REPAIR_LIBS ""] {
    if {$lib ne $::env(LIB)} { read_liberty $lib }
  }
}

# One STA scene per timing-repair corner (REPAIR_LIBS), so that repair_timing repairs setup and hold against
# every corner: setup at the slow one, hold at the fast one. Without REPAIR_LIBS the configured corner's
# library is the only one, as in a single-corner flow. Called after read_sdc and before set_rc (the wire RC
# is set for the scenes that exist).
proc define_repair_scenes {} {
  set libs [env_or REPAIR_LIBS ""]
  if {![llength $libs]} { return }
  set names {}
  foreach {name lib} $libs {
    define_scene $name -liberty [list $lib]
    lappend names $name
  }
  # the command scene (clock-tree characterization, power report) is the configured corner, as in a
  # single-corner run; slack queries and repair_timing look at every scene
  if {[env_or CORNER ""] in $names} { set_scene $::env(CORNER) }
  puts "HDLPhy: timing repair scenes [join $names {, }]"
}

# Wire parasitics: per-layer and per-via values where the PDK gives them (LAYER_RC: layer res cap ...,
# VIA_RC: via res ...), else the technology LEF's; signal wires estimated on SIGNAL_RC_LAYER (SKY130 met2,
# IHP Metal2), clock wires on CLOCK_RC_LAYER (met5, Metal5).
proc set_rc {} {
  foreach {layer res cap} [env_or LAYER_RC ""] { set_layer_rc -layer $layer -resistance $res -capacitance $cap }
  foreach {via res} [env_or VIA_RC ""] { set_layer_rc -via $via -resistance $res }
  set_wire_rc -signal -layer [env_or SIGNAL_RC_LAYER met2]
  set_wire_rc -clock -layer [env_or CLOCK_RC_LAYER met5]
}

proc set_dont_use_cells {} {
  set cells [env_or DONT_USE_CELLS ""]
  if {$cells ne ""} { set_dont_use $cells }
}

# Loads the database written by the previous stage.
proc load_stage {odb} {
  read_libs
  read_db [result $odb]
  read_sdc $::env(SDC)
  define_repair_scenes
  set_rc
  set_dont_use_cells
}

# Power and ground pins of every cell to VPWR/VGND (SKY130: VPWR, VPB / VGND, VNB; IHP: VDD / VSS).
# The rules (floorplan.tcl) are kept in the database,
# so this also connects the cells added since: buffers from repair_design/repair_timing, clock buffers, fillers.
proc connect_pg {} { global_connect }

# Number of cell power/ground pins with no net (0 when connect_pg has run after the last cell was added)
proc unconnected_pg_pins {} {
  set n 0
  foreach inst [[ord::get_db_block] getInsts] {
    foreach it [$inst getITerms] {
      set st [[$it getMTerm] getSigType]
      if {($st eq "POWER" || $st eq "GROUND") && [$it getNet] eq "NULL"} { incr n }
    }
  }
  return $n
}

proc save_stage {name} {
  connect_pg
  write_db [result $name.odb]
  write_def [result $name.def]
}

proc report_metrics {stage} {
  # worst setup / hold slack and total negative slack (ns), when the design has timing paths
  if {[catch {
    metric ${stage}_wns [sta::format_time [sta::worst_slack_cmd max] 4]
    metric ${stage}_whs [sta::format_time [sta::worst_slack_cmd min] 4]
    metric ${stage}_tns [sta::format_time [sta::total_negative_slack_cmd max] 4]
  } err]} { puts "timing metrics unavailable: $err" }
  metric ${stage}_design_area [format %.2f [expr {[rsz::design_area] * 1e12}]]
  metric ${stage}_instances [llength [[ord::get_db_block] getInsts]]
}

# Worst setup and hold slack of each timing-repair scene, one log line each (the sign-off report, with extracted
# parasitics, has the final numbers)
proc report_scene_slacks {stage} {
  if {[catch {
    foreach {name lib} [env_or REPAIR_LIBS ""] {
      set sc [get_scenes $name]
      puts [format "HDLPhy: %s, %-18s setup %s ns, hold %s ns" $stage $name \
              [sta::format_time [sta::worst_slack_scene $sc max] 4] [sta::format_time [sta::worst_slack_scene $sc min] 4]]
    }
  } err]} { puts "scene slacks unavailable: $err" }
}
