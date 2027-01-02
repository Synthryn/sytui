#!/usr/bin/env bash
# Runs under Miri what Miri can really execute. Whole terminal sessions cannot: they need a real
# terminal, child processes and wall-clock deadlines that the interpreter is far too slow for.
set -euo pipefail

export MIRIFLAGS="-Zmiri-disable-isolation -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check"
export PROPTEST_CASES=4

miri() { cargo +nightly-2026-09-21 miri test --locked --all-features "$@"; }

miri -p sytui-frontend
miri -p sytui-protocol --lib
# Tests that lay out a scene stay out: taffy tags its pointers with plain integers, which strict
# provenance refuses, and drawing the scene takes the interpreter too long.
miri -p sytui-native-session --lib -- session::worker \
  --skip worker::commit::output:: --skip worker::footer_redraw:: --skip worker::input:: \
  --skip the_follow_up_that_lands_the_last_picture_publishes_that_none_is_pending
# The pure modules of the terminal crate. The two clipboard tests stay out: they must send more than
# the megabyte that is kept, and the interpreter needs more than ten minutes for that. So do the
# two tests that give each of 262,144 cells, and each letter of 1,100 rows, a colour.
miri -p sytui-terminal --lib -- capabilit capability_ child_vt cursor_position_probe:: \
  geometry_probe:: graphics_resource:: key:: motion:: passthrough:: probe_ route:: sha256:: \
  terminal_placement:: terminal_residency:: \
  --skip a_long_clipboard_write_is_kept_and_an_endless_one_is_dropped \
  --skip a_dropped_clipboard_text_is_reported \
  --skip new_colours_stay_cheap_when_every_cell_of_the_largest_pane_has_its_own \
  --skip a_program_with_a_colour_for_every_letter_keeps_its_history
