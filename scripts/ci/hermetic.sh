#!/usr/bin/env bash
# Runs a command with only the variables a reproducible native build allows. Hosted runners export
# compiler and linker variables that the native producer refuses.
set -euo pipefail

keep=(HOME="$HOME" PATH="$PATH")
for name in CI TMPDIR TERM LANG SYTUI_GNU_TOOLCHAIN_ROOT SYTUI_GNU_MACHINE \
  SYTUI_MUSL_TOOLCHAIN_ROOT SYTUI_NATIVE_CELL \
  SYTUI_NATIVE_VERIFY_REPRODUCIBLE SOURCE_DATE_EPOCH SYTUI_VITEST_MAX_WORKERS \
  SYTUI_TEST_REQUIRE_PTY SYTUI_NATIVE_CARGO_JOBS SYTUI_NATIVE_PREBUILT; do
  if [[ -n "${!name:-}" ]]; then keep+=("$name=${!name}"); fi
done
exec env -i "${keep[@]}" "$@"
