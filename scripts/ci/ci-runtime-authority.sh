#!/usr/bin/env bash
# Packed isolation consumer contracts, run inside the private mount and cgroup namespace.
# Usage: ci-runtime-authority.sh <runtime> <tier>
set -euo pipefail
runtime="$1"
tier="$2"
npm --prefix packages/sytui run metadata:check
if [[ "$tier" == master ]]; then
  "$runtime" packages/sytui/scripts/pack-check.mjs --aggregate-candidate
else
  "$runtime" packages/sytui/scripts/pack-check.mjs packages/sytui
fi
