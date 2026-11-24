#!/bin/sh
# Builds the attested linux-x64-gnu native cell for the committed HEAD on a remote x86_64 Linux host
# and copies it to <output-dir>/sytui-native-linux-x64-gnu, the input layout of
# `build-native.mjs --aggregate`. The producer is the pinned manylinux_2_28 GNU closure (executed
# on Linux), so the cell cannot be cross-built on another OS. The remote needs ssh, curl, tar, xz,
# git and an unprivileged account; Node and the pinned Rust toolchain are installed under $HOME.
#
#   scripts/release/remote-linux-cell.sh <ssh-host> <output-dir>
set -eu

host="${1:?usage: remote-linux-cell.sh <ssh-host> <output-dir>}"
output="${2:?usage: remote-linux-cell.sh <ssh-host> <output-dir>}"
node_version="${NODE_VERSION:-22.23.2}"

cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain)" ]; then
  echo "remote-linux-cell: the working tree must be clean; the cell is attested to HEAD" >&2
  exit 1
fi
mkdir -p "$output/sytui-native-linux-x64-gnu"
bundle="$(mktemp)"
trap 'rm -f "$bundle"' EXIT
git bundle create "$bundle" HEAD 2>/dev/null

ssh "$host" 'mkdir -p "$HOME/.cache/sytui-remote-cell" && cat >"$HOME/.cache/sytui-remote-cell/source.bundle"' <"$bundle"
ssh "$host" "NODE_VERSION=$node_version sh -s" <<'REMOTE'
set -eu
work="$HOME/.cache/sytui-remote-cell"
node_root="$HOME/.local/sytui-node-$NODE_VERSION"
if [ ! -x "$node_root/bin/node" ]; then
  mkdir -p "$node_root"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" |
    tar -xJ -C "$node_root" --strip-components=1
fi
export PATH="$node_root/bin:$HOME/.cargo/bin:/usr/bin:/bin"

rm -rf "$work/src" "$work/closure"
mkdir -p "$work/tmp"
git clone -q "$work/source.bundle" "$work/src"
cd "$work/src"

channel="$(sed -n 's/^channel *= *"\(.*\)"/\1/p' rust-toolchain.toml)"
if ! command -v rustup >/dev/null; then
  curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --default-toolchain none --profile minimal
fi
rustup toolchain install "$channel" --profile minimal -c rustfmt -c clippy
rustup default "$channel"

# The closure is exactly the schema's archivePaths, taken from the digest-pinned producer image.
node -e '
  const s = require("./packages/sytui/native-provenance-schema.json");
  const p = s.build.cargo.gnuTargetConfigurations["x86_64-unknown-linux-gnu"].producer;
  require("fs").writeFileSync(process.argv[1] + "/paths", p.archivePaths.join("\n") + "\n");
  require("fs").writeFileSync(process.argv[1] + "/image", p.image);
' "$work"
image="$(cat "$work/image")"
repository="${image%@*}"
digest="${image#*@}"
registry="${repository%%/*}"
name="${repository#*/}"
accept="application/vnd.docker.distribution.manifest.v2+json,application/vnd.oci.image.manifest.v1+json"
curl -fsSL -H "Accept: $accept" "https://$registry/v2/$name/manifests/$digest" -o "$work/manifest.json"
mkdir -p "$work/closure"
node -e 'for (const l of require(process.argv[1]).layers) console.log(l.digest)' "$work/manifest.json" |
  while read -r layer; do
    curl -fsSL "https://$registry/v2/$name/blobs/$layer" -o "$work/layer.tgz"
    # Layers carry only some of the paths; the authentication below rejects an incomplete closure.
    tar -xzf "$work/layer.tgz" -C "$work/closure" -T "$work/paths" --ignore-failed-read 2>/dev/null || true
    rm -f "$work/layer.tgz"
  done

node scripts/build/native-packages.mjs notices
# TMPDIR is on disk: the retained toolchain snapshot is ~600 MB and a tmpfs /tmp would eat the RAM.
env -i HOME="$HOME" PATH="$PATH" TMPDIR="$work/tmp" SYTUI_GNU_TOOLCHAIN_ROOT="$work/closure" \
  SYTUI_GNU_MACHINE=x86_64-redhat-linux SYTUI_NATIVE_CELL=linux-x64-gnu \
  CARGO_BUILD_TARGET=x86_64-unknown-linux-gnu SOURCE_DATE_EPOCH=0 \
  SYTUI_NATIVE_VERIFY_REPRODUCIBLE=1 node packages/sytui/scripts/build-native.mjs --cargo-jobs "$(nproc)"
node packages/sytui/scripts/native-provenance.mjs --verify-cell linux-x64-gnu
REMOTE

ssh "$host" 'tar -C "$HOME/.cache/sytui-remote-cell/src/packages/sytui/dist/native" -cf - .' |
  tar -xf - -C "$output/sytui-native-linux-x64-gnu"
echo "remote-linux-cell: $output/sytui-native-linux-x64-gnu"
