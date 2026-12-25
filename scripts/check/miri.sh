#!/usr/bin/env bash
# Runs under Miri what Miri can really execute. Whole terminal sessions cannot: they need a real
# terminal, child processes and wall-clock deadlines that the interpreter is far too slow for.
set -euo pipefail

export MIRIFLAGS="-Zmiri-disable-isolation -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check"
export PROPTEST_CASES=4

miri() { cargo +nightly-2026-09-21 miri test --locked --all-features "$@"; }

miri -p sytui-frontend
miri -p sytui-protocol --lib
miri -p sytui-native-session --lib -- session::worker
# The pure modules of the terminal crate.
miri -p sytui-terminal --lib -- capabilit capability_ child_vt cursor_position_probe:: \
  geometry_probe:: graphics_resource:: key:: motion:: passthrough:: probe_ route:: sha256:: \
  terminal_placement:: terminal_residency::
