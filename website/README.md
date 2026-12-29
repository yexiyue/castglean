# TaleTwill 官网

[中文首页](https://yexiyue.github.io/taletwill/) · [English](https://yexiyue.github.io/taletwill/en/) · [桌面项目](../README.md)

官网用 Astro 生成中英文静态页面。访客可以听《巷口的灯》，在同一句台词上比较单人朗读和多角色配音，再看这句对白在桌面工作台里怎么改。所有示例都在本站，无需启动桌面应用。

## 本地检查

在 `website/` 目录使用 Node.js 24 和 pnpm 12。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm preview --host 127.0.0.1 --port 4321
```

打开 [本地预览](http://127.0.0.1:4321/taletwill/)。日常改文案和样式可用 `pnpm dev`。保留 `/taletwill/` 路径前缀，站内链接和资源都从这里解析。

[浏览器测试](scripts/smoke.cjs)使用仓库根目录安装的 Playwright。保持预览运行，在第二个终端进入 `website/`。使用默认关闭统计的构建，检查五种宽度下的双语页面、安装包与仓库链接、动效绘制和暂停、WebGL 回退、键盘和触屏操作。试听部分还覆盖切换读法、音频重试和禁用脚本时的播放入口。

```sh
node scripts/smoke.cjs
TEST_BROWSER=webkit node scripts/smoke.cjs
TEST_BROWSER=firefox node scripts/smoke.cjs
```

可通过 `BROWSER_EXECUTABLE` 指定浏览器路径。导出首屏和 [README 横幅](../assets/brand/generation-prompts.md)时，给 Chromium 测试指定一个仓库外的截图目录。

```sh
SCREENSHOTS=/tmp/taletwill-shots node scripts/smoke.cjs
```

## 交互

官网采用 [React Bits](https://reactbits.dev/) 的免费 TypeScript + CSS 组件。[本地源码](src/components/react-bits/)的文件头标明上游版本入口，站点随附 [David Haz 的 MIT + Commons Clause 许可](public/react-bits-license.txt)。

| 页面 | 操作 |
| --- | --- |
| [首屏](src/components/HeroBackdrop.tsx) | Particle Rays 从顶部投下光束。画布首次绘制前使用[静态图](src/underwater.webp)，离屏时停止绘制。右上角可暂停或继续首页动效。 |
| [下载](src/components/DownloadPicker.tsx) | [Specular Button](https://www.reactbits.dev/components/specular-button) 为主链接和展开按钮提供高光。菜单用原生 Popover 和 CSS 锚点定位。下载页列出当次发布的安装包和签名说明。 |
| [Star on GitHub](src/components/GitHubLink.tsx) | [Star Border](https://www.reactbits.dev/animations/star-border) 沿按钮边缘移动。链接打开项目仓库，由访客自行在 GitHub 加星。 |
| [工作台](src/components/StudioShot.tsx) | [Laser Flow](https://www.reactbits.dev/animations/laser-flow) 落在截图上沿，入场后停止绘制。点击静态截图或「查看大图」打开[原图](public/studio.png)。 |
| [功能](src/components/Features.astro) | [Pixel Card](https://www.reactbits.dev/components/pixel-card) 在悬停和聚焦时点亮。五张卡片分别链接到导入、旁白、角色、收听和导出的操作指南。 |
| [指南](src/components/react-bits/LineSidebar.tsx) | 目录随阅读位置高亮，使用原生锚点，可分享具体步骤。例如[给角色配音](https://yexiyue.github.io/taletwill/guide/#cast)。 |

系统偏好减少动态效果时，光束、按钮和像素卡片都使用静态样式。WebGL 2 不可用时保留首屏静态背景和原生链接。关闭脚本仍可听第一句、查看大图、跳转指南和下载安装包。

## 文案、图和声音

- [页面](src/pages/%5B...path%5D.astro)维护首页、下载、指南、隐私与许可的中英文内容。
- [夜巷封面](public/demo/alley.svg)、[五幅功能插图](src/components/PixelIllustration.astro)和[睡前书桌](public/demo/desk.svg)用 SVG 网格绘制。封面画出对白里的雨后小巷和路灯，页尾回到听书人的窗边。五幅插图与各自的卡片共享配色。
- [试听组件](src/components/Demo.tsx)按台词匹配[八段录音](public/demo/)。两种读法使用同一段原创中文，英文页面另附译文。TaleChime 通过 Kokoro CPU 以 24 kHz 合成。多角色版的 0–4 号录音依次使用 `zf_001`、`zf_003`、`zm_009`、`zf_001`、`zf_003`。单人版的 5–7 号录音用 `zf_001` 重读第 2、3、5 句。FFmpeg 将响度归一至 −18 LUFS，导出单声道 MP3。
- 只有更换录音时才需要 FFmpeg。运行 `node scripts/waveforms.mjs`，把更新后的 [waveforms.json](src/waveforms.json) 和音频一起提交。构建和播放都直接使用这份峰值数据。
- [工作台截图](public/studio.png)来自桌面前端深色模式下的《山海之间》示例工程。第一章为「巷口的灯」，选中的「我在等一个人。」由小舟朗读。更新时使用测试数据，避免私人正文、录音和路径。公开前复核素材许可和实际听感。

## 下载与发布

[设备判断](src/components/download-device.ts)在浏览器内完成，各入口共享一次结果。能确认 Apple 芯片 Mac、Windows x64 或 Linux x86_64 时主按钮直达安装包，箭头展开全部选项。只知道系统时优先列出该系统，由访客确认芯片。手机和其他平台可以直接选包。只有点击安装包才会触发已授权的下载统计。

**正常发版无需手改官网。** [Desktop release](../.github/workflows/desktop-release.yml) 成功后会触发默认分支上的[官网工作流](../.github/workflows/website.yml)。构建前，[发布脚本](scripts/release.mjs)读取 GitHub 的最新稳定版，校验 TaleTwill 的 DMG、EXE 与 `SHA256SUMS` 的地址及大小。当前版本有 Linux AppImage 时一并校验，生成 [release.json](src/release.json)。[平台列表](src/downloads.ts)、菜单和下载页都使用这份数据。缺少 TaleTwill 安装包时停止构建，旧名文件不能替代。草稿和预发布版不会覆盖稳定版。`pnpm check` 会先跑[发布数据测试](scripts/release.test.mjs)。

GitHub 稳定版附带 `updater.json` 时，构建必须从 CrabNebula 的 `stable` 通道按完整版本文件名解析三份安装包。逐一核对固定资产地址、字节数和 GitHub SHA-256 后才写快照。缺包、渠道未同步或校验失败会终止构建，不会发布半套链接。发布前的历史版本继续使用 GitHub 下载。官网不需要云端密钥。

本地离线构建使用仓库里的快照。需要预览最新公开版本时在 `website/` 下运行 `node scripts/release.mjs` 后重新构建。GitHub Pages 来源设为 GitHub Actions，相关文件推送至 `develop` 时只构建，`main` 才发布。

## 统计偏好

官网统计默认关闭。首次访问时，[统计提示](src/components/AnalyticsChoice.astro)出现在桌面右下角或手机底部。忽略或拒绝都可以正常试听和下载。同意后才加载 PostHog，不补发之前的操作。浏览器用 `localStorage` 记住选择，访客可从页脚进入[隐私与统计](https://yexiyue.github.io/taletwill/privacy/#analytics)修改。仓库变量 `WEBSITE_POSTHOG_KEY` 是官网的公开项目令牌，`WEBSITE_POSTHOG_HOST` 是采集地址。未设置令牌时不显示提示、不启用统计。

[统计实现](src/stats.ts)关闭自动捕获和录屏，事件以 `website_` 开头，`surface` 为 `website`。按标签页会话在 `sessionStorage` 保存匿名标识。撤回时立即清除，同源其他标签页同步停止采集。点击「先听一段」只定位播放器。点击播放、听到音频、播放失败和完整听完分别记录。下载菜单与安装包链接分开计数，点击无法证明已安装。事件定义和看板见[产品分析](../docs/posthog-release.md#下载与首次收听)。

在仓库根运行以下测试时，仅向本地浏览器提供测试令牌。脚本拦截所有浏览器请求，核对双语提示位置、忽略、拒绝、同意、跨页会话、试听定位、失败重试、暂停恢复、切换读法、跳句、完整播放、三种安装包入口、GitHub 点击、地址脱敏、跨标签页撤回和禁用存储。测试后可在官网目录运行 `pnpm build` 恢复无统计构建。

```sh
PUBLIC_POSTHOG_KEY=phc_localtest PUBLIC_POSTHOG_HOST=http://127.0.0.1:46121 pnpm --dir website build
for engine in chromium firefox webkit; do
  TEST_BROWSER=$engine node website/scripts/stats.test.cjs
done
```
