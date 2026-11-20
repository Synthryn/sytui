#!/usr/bin/env bash
# Builds the addon with failing shadow tools first on PATH; any producer use of them fails.
set -euo pipefail
unset CARGO_INCREMENTAL CARGO_TERM_COLOR
SHADOW_DIR="${RUNNER_TEMP}/sytui-gnu-shadow"
mkdir -p "$SHADOW_DIR"
for TOOL in gcc ld ld.bfd readelf objcopy; do
  printf "#!/bin/sh\n: > \"\$0.invoked\"\nexit 97\n" > "$SHADOW_DIR/$TOOL"
  chmod 755 "$SHADOW_DIR/$TOOL"
done
node scripts/build/native-packages.mjs notices
PATH="$SHADOW_DIR:$PATH" pnpm --dir packages/sytui run build:native
for TOOL in gcc ld ld.bfd readelf objcopy; do
  test ! -e "$SHADOW_DIR/$TOOL.invoked"
done
