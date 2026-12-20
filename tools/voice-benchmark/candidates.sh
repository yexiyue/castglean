#!/bin/bash
set -eu
cd "$1"
export HF_HUB_OFFLINE=1
{
for style in 沉稳 清晰 自然; do
  echo "N1-$style|uncle_fu|山路尽头，亮起了一盏灯。|用${style}的语气讲故事"
  echo "N2-$style|serena|薄雾散去，河面渐渐亮了。|用${style}的语气讲故事"
  echo "D1-$style|ryan|等等，你听见钟声了吗？|用${style}的普通话交谈"
  echo "D2-$style|vivian|别急，我陪你一起去找。|用${style}的普通话交谈"
done
} > candidates.txt
/usr/bin/time -l ./bench qwen 1.7b-customvoice metal < candidates.txt > candidates.log 2>&1
