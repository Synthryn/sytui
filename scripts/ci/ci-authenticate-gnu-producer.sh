#!/usr/bin/env bash
# Authenticates the preinstalled GNU x64 producer closure before dependencies install.
set -euo pipefail
test "$(uname -m)" = x86_64
test "$SYTUI_GNU_TOOLCHAIN_ROOT" = /opt/sytui-gnu-toolchain
test "$SYTUI_GNU_MACHINE" = x86_64-redhat-linux
node --input-type=module -e '
  import { authenticateGnuProducerClosure } from "./packages/sytui/scripts/native-producer.mjs";
  const producer = authenticateGnuProducerClosure({ target: "x86_64-unknown-linux-gnu" });
  if (producer?.root !== "/opt/sytui-gnu-toolchain") throw new Error("unexpected GNU producer root");
  console.log("authenticated GNU producer closure: " + producer.closureSha256);
'
