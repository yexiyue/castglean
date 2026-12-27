# TaleTwill · 织声官网

在此目录使用 Node 24 和 pnpm 12。运行 `pnpm install --frozen-lockfile`、`pnpm check`、`pnpm build`。使用 `pnpm preview --host 127.0.0.1 --port 4321` 查看 [静态站](http://127.0.0.1:4321/taletwill/)。本地内容开发用 `pnpm dev`。可在根项目安装依赖后用 `node scripts/smoke.cjs` 检查预览，使用 Playwright Chromium 或设置 BROWSER_EXECUTABLE。此测试针对未启用统计的构建。

[部署流程](../.github/workflows/website.yml) 在 develop 构建，main 才发布。GitHub Pages 需选择 GitHub Actions 来源。Desktop release 成功后触发默认分支重建。CI 使用 `node scripts/release.mjs` 读取 latest stable 并校验两个平台的文件和校验清单地址，失败时停止。离线开发使用 src/release.json 快照。更新时复核安装警告、签名状态、平台和旧名称。

试听用原创中文短篇片段，独立调用桌面宿主依赖的 TaleChime Engine，Kokoro CPU 24 kHz。0～4 依次为 zf_001、zf_003、zm_009、zf_001、zf_003，5～7 为 zf_001 重读第 2、3、5 句。FFmpeg 响度归一至 -18 LUFS，导出单声道 MP3。图为本仓库桌面前端配「山海之间」测试数据，未读取用户小说。公开前复核素材许可和听感。

默认无统计。经同意后加载 PostHog，仓库变量 WEBSITE_POSTHOG_KEY 使用公开的项目令牌，WEBSITE_POSTHOG_HOST 为采集地址。使用独立的官网变量，未设置时不启用。事件以 website_ 开头，surface 为 website。内存身份不跨页或跨端，不能据此归因安装。关闭自动捕获与录屏。上线前验证真实采集和撤回。
