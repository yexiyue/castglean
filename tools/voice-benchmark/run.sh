#!/bin/bash
set -eu
cd "$1"
export HF_HUB_OFFLINE=1
for item in "qwen 1.7b-customvoice metal uncle_fu" "kokoro 1.1-zh-g2pw metal zf_001" "moss nano-candle cpu Weiguo" "voxcpm 2b-q8_0 metal narrator"; do
  read -r backend model device voice <<<"$item"
  echo "base-$backend|$voice|雨停了，林舟推开窗。|" > "$backend.txt"
  /usr/bin/time -l ./bench "$backend" "$model" "$device" < "$backend.txt" > "$backend.log" 2>&1 || cat "$backend.log"
done
