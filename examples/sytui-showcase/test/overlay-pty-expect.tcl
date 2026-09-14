if {$argc != 6} {
  puts stderr "usage: overlay-pty-expect.tcl NODE CHILD OVERLAY COLUMNS ROWS OUTPUT"
  exit 2
}

set node [lindex $argv 0]
set child [lindex $argv 1]
set overlay [lindex $argv 2]
set columns [lindex $argv 3]
set rows [lindex $argv 4]
set output [lindex $argv 5]

log_file -noappend $output
if {[info exists env(NO_COLOR)]} { unset env(NO_COLOR) }
set env(TERM) "xterm-256color"
set env(COLORTERM) "truecolor"
set command "stty columns $columns rows $rows; exec [list $node] [list $child] [list $overlay]"
spawn -noecho /bin/sh -c $command
set timeout 20
expect {
  -exact "\033]9;sytui-showcase-done\007" {}
  timeout {
    puts stderr "overlay PTY did not commit its done marker"
    exit 124
  }
}
expect eof
set status [wait]
set exit_code [lindex $status 3]
if {$exit_code != 0} {
  puts stderr "overlay child exited with code $exit_code"
  exit $exit_code
}
