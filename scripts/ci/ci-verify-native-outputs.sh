#!/usr/bin/env bash
# Accepts only the canonical artifact set for the CELL environment variable.
set -euo pipefail
test -s packages/sytui/dist/native/manifest.json
test -s packages/sytui/dist/native/checksums.json
test -s packages/sytui/dist/native/provenance.json
test "$CELL" = linux-x64-gnu
EXPECTED_ARTIFACT="$(node -p 'require("node:path").basename(require("./packages/sytui/native-artifacts.json").cells.find(cell => cell.id === process.env.CELL).artifact)')"
test -s "packages/sytui/dist/native/$EXPECTED_ARTIFACT"
for ARTIFACT in packages/sytui/dist/native/sytui-napi*.node; do
  if [ "$(basename "$ARTIFACT")" = "$EXPECTED_ARTIFACT" ]; then
    test -s "$ARTIFACT"
    test -s "$ARTIFACT.provenance.json"
    test -s "$ARTIFACT.sha256"
  else
    test ! -e "$ARTIFACT"
    test ! -e "$ARTIFACT.provenance.json"
    test ! -e "$ARTIFACT.sha256"
  fi
done
test ! -e packages/sytui/dist/native/provenance-attestation.json
test "$(find packages/sytui/dist/native -maxdepth 1 -type f -name '*.sha256' | wc -l)" -ge 1
grep -q '"cell": "'"$CELL"'"' packages/sytui/dist/native/manifest.json
node packages/sytui/scripts/native-provenance.mjs --verify-cell "$CELL"
