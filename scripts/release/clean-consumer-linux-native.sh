#!/bin/sh
# Builds the linux-arm64-gnu native package inside the pinned manylinux_2_28 producer image and
# writes its tarball to /out. Used by `clean-consumer.mjs linux`; stdin carries `git archive HEAD`.
# The GNU producer closure is exactly the schema's archivePaths taken from this image, extracted
# before anything else is installed so the repo's closure digest check passes.
set -eu

NODE_VERSION="${NODE_VERSION:-22.22.1}"
CLOSURE=/opt/sytui-gnu-toolchain

mkdir -p /opt/sytui-checkout /opt/node /out "$CLOSURE"
tar -x -C /opt/sytui-checkout
cd /opt/sytui-checkout

curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.xz" |
  tar -xJ -C /opt/node --strip-components=1
export PATH="/opt/node/bin:$PATH"

node -e '
  const s = require("./packages/sytui-host-node/native-provenance-schema.json");
  const p = s.build.cargo.gnuTargetConfigurations["aarch64-unknown-linux-gnu"].producer;
  console.log(p.archivePaths.join("\n"));
' >/tmp/closure-paths
(cd / && tar -cf - -T /tmp/closure-paths) | tar -xf - -C "$CLOSURE"

dnf -y -q install git >/dev/null
git config --global user.email clean-consumer@sytui.invalid
git config --global user.name clean-consumer
git init -q . && git add -A && git commit -q -m "source snapshot"

curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --default-toolchain none --profile minimal
. "$HOME/.cargo/env"
rustup toolchain install "$(sed -n 's/^channel *= *"\(.*\)"/\1/p' rust-toolchain.toml)" \
  --profile minimal -c rustfmt -c clippy

# The build refuses an inherited toolchain environment (LD_LIBRARY_PATH, PKG_CONFIG_PATH, ...).
env -i HOME="$HOME" PATH="$PATH" SYTUI_GNU_TOOLCHAIN_ROOT="$CLOSURE" \
  SYTUI_GNU_MACHINE=aarch64-redhat-linux SYTUI_NATIVE_CELL=linux-arm64-gnu \
  CARGO_BUILD_TARGET=aarch64-unknown-linux-gnu SOURCE_DATE_EPOCH=0 \
  node packages/sytui-host-node/scripts/build-native.mjs --cargo-jobs "$(nproc)"
node scripts/build/native-packages.mjs
(cd native/linux-arm64-gnu && npm pack --ignore-scripts --pack-destination /out --loglevel=error)
