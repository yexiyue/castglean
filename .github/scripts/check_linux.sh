#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 ]]
image=$(realpath "$1")
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
"$image" --appimage-extract >/dev/null
root="$scratch/squashfs-root/usr"
worker="$root/libexec/taletwill/taletwill-cuda-worker"
if find "$root" -name '*.so*' -print | grep -E '/lib(cuda|cublas|curand|nvrtc)[^/]*\.so'; then
  echo 'The AppImage must use the system CUDA runtime.'
  exit 1
fi
[[ -x "$worker" && -x "$root/bin/taletwill" ]]
readelf -d "$worker" | grep -E 'NEEDED.*(libcuda|libcublas|libcurand)'
if readelf -d "$root/bin/taletwill" | grep -E 'NEEDED.*(libcuda|libcublas|libcurand)'; then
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
