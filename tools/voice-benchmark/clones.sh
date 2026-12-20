#!/bin/bash
# Local engineering trial. The chosen take is not a reviewer decision.
set -eu
cd "$1"
export HF_HUB_OFFLINE=1
mkdir clones
cp bench clones/
cd clones
for id in N1 N2 D1 D2; do
  cp "../voices/$id-自然.wav" "$id.wav"
  awk -F'|' -v id="$id" '$1==id"-自然" {print id "\t" $3}' ../voices/candidates.txt >> references.tsv
  printf '%s\n' "$id-短句|$id|车到了，我们走吧。|" "$id-数字|$id|林舟在七点四十五分登上了三号列车。|" "$id-长句|$id|窗外的雨逐渐停了，广场上挤满了刚刚下班的人。他把手里的信收进口袋，沿着河堤慢慢向前走。|" "$id-跨段|$id|你怎么来了？她低声问。别怕，大家都在等你。|" >> clones.txt
done
/usr/bin/time -l ./bench qwen 1.7b-base metal < clones.txt > clones.log 2>&1
