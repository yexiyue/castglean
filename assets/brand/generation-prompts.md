# TaleTwill · 织声品牌资产

2026-12-27。使用内置 imagegen 对比设计。

- Logo 取六款斜体 TT 变体中的左下④。深墨绿色方形圆角底、粗白斜体双 T、同一基线、顶部细斜缝。按选定原图描绘 logo.svg 和 mark.svg。使用 pnpm exec tauri icon assets/brand/logo.svg 生成桌面图标，icon.png 同步为 logo.png。
- 吉祥物基于 B 版。Extract only the ivory layered papercraft owl with dark green quotation eyes and forest wings reading a red book into a vintage standing microphone. Preserve head tilt, expression and feet. Transparent background, no lettering.
- 备选封面 `readme-cover.png` 用浏览器排版，以米白纸色衬底，左侧为织声、双 T、TaleTwill 和标语，右侧为吉祥物。尺寸 2160 × 696。
- 官网的[静态光束](../../website/src/underwater.webp)取自 [Particle Rays](../../website/src/components/react-bits/ParticleRays.tsx) 的首帧。沿用 [HeroBackdrop](../../website/src/components/HeroBackdrop.tsx) 的参数，设置 `paused={true}`。在 Chromium 的 1600 × 960 视口中以 1 倍像素密度将画布铺满 `#0b0c0c` 背景，首帧就绪后截取画布和底色，保留蒙版与文字给网页单独绘制。用 `cwebp -q 92 -m 6 underwater.png -o underwater.webp` 编码。组件作者为 David Haz，详见[许可文件](../../website/public/react-bits-license.txt)。
- README 横幅 `readme-weave.png` 和官网分享图使用同一张 PNG。Chromium 禁用脚本后，在 1440 × 900 视口、1.5 倍像素密度下截取 `.hero-mark`，隐藏标题，输出 2160 × 596 PNG。按[官网验证步骤](../../website/README.md#本地检查)生成候选图，确认画面后再替换并更新清单。
