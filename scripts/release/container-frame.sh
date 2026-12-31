#!/usr/bin/env bash
# Draws a frame from the packed packages inside a container, for a built cell the runner cannot
# vouch for itself:
#   musl         the linux-x64-musl module on Alpine
#   glibc-floor  a GNU module on glibc 2.28, the oldest the packages support, with the runner's Node
# Run after `pnpm run build`. Nothing is published.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
out="$root/dist/release-dry-run"
rm -rf "$out"
node "$root/scripts/release/npm-stage.mjs" natives --out="$out"
node "$root/scripts/release/npm-stage.mjs" main --out="$out"
node "$root/scripts/release/npm-stage.mjs" showcase --out="$out"
mounts=(-v "$root:/src:ro" -v "$out:/packages:ro")
verify=(/src/scripts/release/npm-stage.mjs verify --out=/packages)

case "${1:-}" in
  musl)
    docker run --rm "${mounts[@]}" -w /tmp node:22.22.1-alpine node "${verify[@]}"
    ;;
  glibc-floor)
    node_root="$(dirname "$(dirname "$(command -v node)")")"
    docker run --rm "${mounts[@]}" -v "$node_root:/node:ro" -e PATH=/node/bin:/usr/bin:/bin \
      -w /tmp rockylinux:8 node "${verify[@]}"
    ;;
  *)
    echo "usage: container-frame.sh musl|glibc-floor" >&2
    exit 2
    ;;
esac
