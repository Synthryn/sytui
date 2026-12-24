#!/usr/bin/env bash
# Build every fuzz target and replay its saved failing inputs. Run from the repository root.
set -euo pipefail

toolchain="+${FUZZ_TOOLCHAIN:-nightly-2026-09-21}"
cargo "$toolchain" fuzz build
for target in $(cargo "$toolchain" fuzz list); do
  cargo "$toolchain" fuzz run "$target" "fuzz/regressions/$target" -- -runs=0 -timeout=25
done
