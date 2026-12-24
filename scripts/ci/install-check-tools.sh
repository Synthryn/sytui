#!/usr/bin/env bash
# Installs the pinned cargo-deny and cargo-machete the `checks` shard runs, verified by digest.
set -euo pipefail

deny_version=0.21.0
machete_version=0.9.1

install_tool() {
  local url="$1" sha="$2" member="$3"
  curl -fsSL -o "$RUNNER_TEMP/tool.tgz" "$url"
  echo "$sha  $RUNNER_TEMP/tool.tgz" | sha256sum -c -
  tar -xzf "$RUNNER_TEMP/tool.tgz" -C "$HOME/.cargo/bin" --strip-components=1 "$member"
}
deny="cargo-deny-${deny_version}-x86_64-unknown-linux-musl"
install_tool "https://github.com/EmbarkStudios/cargo-deny/releases/download/${deny_version}/$deny.tar.gz" \
  a2170b854ff697e79e39c4c538981c9c1bdd803addbae6719a4cb66b4585a903 "$deny/cargo-deny"
machete="cargo-machete-v${machete_version}-x86_64-unknown-linux-musl"
install_tool "https://github.com/bnjbvr/cargo-machete/releases/download/v${machete_version}/$machete.tar.gz" \
  640b0814480b401e4e72201e52a13e1311b8eb8d7c27faa08bbe9886f252f26d "$machete/cargo-machete"
