#!/bin/bash
# Reuse the desktop build. Never invoke Cargo or fetch dependencies.
set -eu
d=src-tauri/target/debug/deps
native=()
for dir in src-tauri/target/debug/build/*/out; do
  native+=("-Lnative=$dir")
done
# The host Tokio build includes the runtime and macros.
tokio=${TOKIO_RLIB:-$(ls -S "$d"/libtokio-*.rlib | head -1)}
talechime=("$d"/libtalechime-*.rlib)
hound=("$d"/libhound-*.rlib)
if [[ -n ${TALECHIME_RLIB:-} ]]; then talechime=("$TALECHIME_RLIB"); fi
if [[ -n ${HOUND_RLIB:-} ]]; then hound=("$HOUND_RLIB"); fi
[[ ${#talechime[@]} == 1 && ${#hound[@]} == 1 ]] || {
  echo "Ambiguous debug dependencies. Set TALECHIME_RLIB and HOUND_RLIB from the same desktop build." >&2
  exit 1
}
rustc -Lnative="$(clang -print-resource-dir)/lib/darwin" --edition=2024 \
  tools/voice-benchmark/main.rs -L dependency="$d" \
  --extern talechime="${talechime[0]}" --extern tokio="$tokio" \
  --extern hound="${hound[0]}" "${native[@]}" -o "$1/bench"
