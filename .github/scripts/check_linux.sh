#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 ]]
image=$(realpath "$1")
manifest=$(realpath build-manifest.json)
mapfile -t workers < <(jq -er '.targets["linux-x86_64"].cudaWorkers[]' "$manifest")
(( ${#workers[@]} > 0 ))
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
"$image" --appimage-extract >/dev/null
root="$scratch/squashfs-root/usr"
if find "$root" -name '*.so*' -print | grep -E '/lib(cuda|cublas|curand|nvrtc|cudnn)[^/]*\.so'; then
  echo 'The AppImage must use the system CUDA runtime.'
  exit 1
fi
[[ -x "$root/bin/taletwill" ]]
(
  cd "$root/libexec/taletwill"
  jq -r '.targets["linux-x86_64"].gpuComponents[].sha256 | to_entries[] | "\(.value)  \(.key)"' "$manifest" | sha256sum -c -
)
for name in "${workers[@]}"; do
  worker="$root/libexec/taletwill/$name"
  [[ -x "$worker" ]]
  deps=$(readelf -d "$worker")
  grep -E 'NEEDED.*(libcuda|libcublas|libcurand)' <<< "$deps"
  if [[ "$name" == talechime-cudnn-* ]]; then
    grep -F 'libcudnn.so.9]' <<< "$deps"
  elif grep -F 'libcudnn' <<< "$deps"; then
    echo 'The base CUDA worker must not require cuDNN.'
    exit 1
  fi
done
if readelf -d "$root/bin/taletwill" | grep -E 'NEEDED.*(libcuda|libcublas|libcurand|libcudnn|libnvrtc)'; then
  echo 'The CPU host must not require NVIDIA drivers.'
  exit 1
fi
export TALETWILL_TELEMETRY_DISABLED=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
export XDG_CONFIG_HOME="$scratch/config" XDG_DATA_HOME="$scratch/data" XDG_CACHE_HOME="$scratch/cache"
timeout 75s dbus-run-session -- xvfb-run -a bash -ec '
  ./squashfs-root/AppRun &
  pid=$!
  trap "kill $pid 2>/dev/null || true" EXIT
  xdotool search --sync --onlyvisible --name "^TaleTwill" >/dev/null
  sleep 5
  kill -0 "$pid"
  echo "TaleTwill opened a desktop window without a GPU."
'
