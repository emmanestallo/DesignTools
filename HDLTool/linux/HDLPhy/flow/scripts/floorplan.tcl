# HDLPhy stage 2: floorplan — die and core, rows, routing tracks, tap cells (SKY130), power grid.
source [file join $::env(HDLPHY_SCRIPTS) common.tcl]

read_lef $::env(TECH_LEF)
read_lef $::env(CELL_LEF)
read_libs
read_verilog [result netlist.v]
link_design $::env(TOP)
read_sdc $::env(SDC)
set_rc
set_dont_use_cells

initialize_floorplan -die_area $::env(DIE_AREA) -core_area $::env(CORE_AREA) -site [env_or SITE unithd]

# Routing tracks from the PDK's tracks.info (layer, direction, offset, pitch)
set tracks [dict create]
set fh [open $::env(TRACKS_INFO)]
while {[gets $fh line] >= 0} {
  if {[regexp {^\s*(\S+)\s+([XY])\s+(\S+)\s+(\S+)} $line -> layer dir off pitch]} {
    dict set tracks $layer $dir [list $off $pitch]
  }
}
close $fh
dict for {layer d} $tracks {
  lassign [dict get $d X] xo xp
  lassign [dict get $d Y] yo yp
  make_tracks $layer -x_offset $xo -x_pitch $xp -y_offset $yo -y_pitch $yp
}

# Well taps and end caps where the library has them (SKY130: tapvpwrvgnd_1 every 13 um, decap_3 as end caps,
# LibreLane's sky130_fd_sc_hd settings; IHP SG13G2 has none)
if {[env_or TAP_CELL ""] ne ""} {
  tapcell -distance $::env(TAP_DISTANCE) -tapcell_master $::env(TAP_CELL) -endcap_master $::env(ENDCAP_CELL)
}

# Power grid: rails along the rows (SKY130 met1, IHP Metal1), vertical stripes (met4, TopMetal1) and horizontal
# stripes (met5, TopMetal2); PG_CONNECT: net, cell pin pattern, type (power, ground or none) per rule
foreach {net pattern type} $::env(PG_CONNECT) {
  if {$type ne ""} {
    add_global_connection -net $net -pin_pattern $pattern -$type
  } else {
    add_global_connection -net $net -pin_pattern $pattern
  }
}
global_connect
set_voltage_domain -power VPWR -ground VGND
set vlayer $::env(PDN_VLAYER)
set hlayer $::env(PDN_HLAYER)
define_pdn_grid -name stdcell -pins [list $vlayer $hlayer]
add_pdn_stripe -grid stdcell -layer $::env(PDN_RAIL_LAYER) -width $::env(PDN_RAIL_WIDTH) -followpins
add_pdn_stripe -grid stdcell -layer $vlayer -width $::env(PDN_WIDTH) -spacing $::env(PDN_SPACING) \
  -pitch $::env(PDN_VPITCH) -offset $::env(PDN_VOFFSET) -starts_with POWER
add_pdn_stripe -grid stdcell -layer $hlayer -width $::env(PDN_WIDTH) -spacing $::env(PDN_SPACING) \
  -pitch $::env(PDN_HPITCH) -offset $::env(PDN_HOFFSET) -starts_with POWER
foreach {from to} $::env(PDN_CONNECT) {
  add_pdn_connect -grid stdcell -layers [list $from $to]
}
pdngen

report_metrics floorplan
set die [[ord::get_db_block] getDieArea]
metric die_width_um [format %.2f [ord::dbu_to_microns [$die dx]]]
metric die_height_um [format %.2f [ord::dbu_to_microns [$die dy]]]
save_stage 2_floorplan
