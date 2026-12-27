#!/bin/bash
# Local development only. All audio and scratch libraries stay in a new directory.
set -euo pipefail
umask 077
[[ $# -ge 1 && -x "$1/bench" ]] || { echo "usage: fixed-reference.sh BUILD_DIRECTORY [backend/model ...]" >&2; exit 2; }
cd "$1"
shift
if [[ $# -eq 0 ]]; then set -- qwen/0.6b-base voxcpm/2b-q8_0; fi
bench="$PWD/bench"
mkdir fixed-reference
cd fixed-reference
export HF_HUB_OFFLINE=1
script='清晨的风吹开了窗帘。窗外，树梢上还挂着几滴雨水。'
printf 'Ref|271227|%s|成年女声，普通话，自然放松，语速适中，清晰地讲故事。\n' "$script" > design.txt
/usr/bin/time -l "$bench" design qwen-voicedesign metal < design.txt > design.log 2>&1
printf 'Ref\t%s\n' "$script" > references.tsv
shasum -a 256 Ref.wav > original.sha256
result=0
for route in "$@"; do
  [[ $route =~ ^[a-z0-9]+/[a-z0-9][a-z0-9._-]*$ ]] || exit 2
  backend=${route%/*}
  model=${route#*/}
  dir="$backend-$model"
  mkdir "$dir"
  cp Ref.wav references.tsv "$dir/"
  (
    cd "$dir" || exit 1
    printf 'same|Ref|%s|\nnew|Ref|列车在傍晚六点到达了小镇。|\n' "$script" > lines.txt
    /usr/bin/time -l "$bench" "$backend" "$model" metal < lines.txt > inference.log 2>&1 &&
      shasum -a 256 -c ../original.sha256 && test -s same.wav && test -s new.wav
  ) || { echo "$route failed, see $dir/inference.log" >&2; result=1; }
done
exit "$result"
