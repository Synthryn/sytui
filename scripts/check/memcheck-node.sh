#!/usr/bin/env bash
# Runs the built native library inside Node under Valgrind memcheck: the only check that executes
# the generated Node-API glue. V8 generates code at run time and is not Valgrind-clean, so only
# reports with a frame in SyTUI's own code fail the run.
set -euo pipefail

cd "$(dirname "$0")/../../packages/sytui"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

valgrind --tool=memcheck --smc-check=all-non-file --leak-check=no --error-limit=no \
  --num-callers=40 --fair-sched=yes --log-file="$log" \
  node --expose-gc scripts/glue-exercise.mjs </dev/null

# Reports are paragraphs separated by lines that hold only the pid prefix.
reports="$(sed 's/^==[0-9]*== \{0,1\}//' "$log" | awk -v RS= '/sytui-napi[^)]*\.node/ { print $0 "\n" }')"
if [[ -n "$reports" ]]; then
  printf '%s\n' "$reports" >&2
  echo "memcheck reported errors in the native library" >&2
  exit 1
fi
