#!/bin/bash
# Build a local offline reader and a separate opt-in resource preparation command.
set -eu
out=$(cd "$1" && pwd)
target="$out/asr-build"
CARGO_TARGET_DIR="$target" CARGO_PROFILE_DEV_DEBUG=0 cargo build \
  --manifest-path ../talechime/Cargo.toml --locked -p talechime-backends \
  --no-default-features --features asr --example sensevoice_aux_readback
deps="$target/debug/deps"
args=()
if [[ $(uname -s) == Darwin ]]; then
  args+=("-Lnative=$(clang -print-resource-dir)/lib/darwin")
fi
for lib in anyhow serde_json talechime_backends tokio; do
  matches=("$deps"/lib"$lib"-*.rlib)
  [[ ${#matches[@]} == 1 && -f "${matches[0]}" ]] || exit 1
  args+=(--extern "$lib=${matches[0]}")
done
for dir in "$target"/debug/build/*/out; do
  args+=("-Lnative=$dir")
done
rustc --edition=2024 -L dependency="$deps" "${args[@]}" \
  tools/voice-benchmark/prepare_readback.rs -o "$out/prepare-readback"
