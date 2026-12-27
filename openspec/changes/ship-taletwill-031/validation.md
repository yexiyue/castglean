# 0.3.1 交付核对

2026-12-27。仅本版获准在自动化、签名和安装包验证通过后直接发布。后续版本继续按[发行规格](../release-desktop-app/specs/desktop-distribution/spec.md)执行。

- [桌面标识](../../../docs/knowledge/decisions/taletwill.md)统一，发布环境的更新公钥与原渠道一致。新旧稳定版的数据库、工程及凭据定位未变化。未修改本机已有安装。逐个核实候选和稳定环境的新旧公钥相同、两个环境的公钥不同且稳定公钥与仓库固定摘要一致后，移除了两个旧名公钥变量。签名密钥未变。
- 24 项发布脚本测试通过。macOS 上 Rust 宿主 878 项通过、37 项默认忽略，Clippy 和 rustdoc 以警告为错误通过。诊断 ZIP 的日志断言曾有一次未捕获成功事件，25 轮并发诊断测试和随后的串行、默认并发全量复测均通过，未确认偶发原因。
- 前端 56 个测试文件共 317 项通过。官网构建 10 页，Chromium、Firefox、WebKit 各检查 50 组布局。另用模拟的不同稳定版检查三种平台的菜单与实际链接、架构不明确时的行为和 324 组尺寸。实际公开包另行核对。
- 本地拦截 PostHog SDK 的发送请求，核实同意前不加载、匿名会话跨页、撤回、脱敏、菜单与直达选择。[看板](https://us.posthog.com/project/844644/dashboard/2565735)十项强制刷新无报错。未向线上注入测试事件，新字段的转化率需等待真实样本。口径见[运营说明](../../../docs/posthog-release.md#下载与首次收听)。
- [Linux 无密钥构建](https://github.com/yexiyue/taletwill/actions/runs/52120649529)验证 AppImage 启动、CPU 宿主与独立 CUDA 进程的链接边界。详见[打包记录](../../../docs/knowledge/lessons/linux-appimage-cuda.md)。
- [音色 1.0.1](../add-official-voice-packs/edition-1.0.1.md)更新了首批 22 声的署名。独立执行默认忽略的旧安装复用、新目录导入和公开下载离线重开三项复验。桌面浏览器夹具 9 项通过，官网中英文许可链接指向同一固定快照。
- [首次构建](https://github.com/yexiyue/taletwill/actions/runs/52123778113)取消时没有公开发行或草稿。维护者仅授权重建此次未发布的构建标签，以包含已复验的官方许可。预先拉取过旧标签的开发者需要重新获取该标签。已发布版本保持不变。

## 2026-12-28 公开发行

北京时间 00:17:48，[v0.3.1](https://github.com/yexiyue/taletwill/releases/tag/v0.3.1) 成为 GitHub Latest。[发行工作流](https://github.com/yexiyue/taletwill/actions/runs/52130781876) 的 8 个作业全部通过。三个目标均使用 TaleTwill `96f7a702f87bc233fc8ed77d02c0ce8df6291307`、TaleChime `c9c5f21515aca0332a6121889e6fea8ddb0517ed` 和 Rust 1.99.0。

匿名下载全部 12 个公开文件，逐个核对 GitHub 摘要，再按 [SHA256SUMS](https://github.com/yexiyue/taletwill/releases/download/v0.3.1/SHA256SUMS) 校验其余 11 个文件。核对构建清单、`taletwill.json` 的版本与地址，并使用稳定版公钥验证 macOS 更新压缩包、Windows 安装器和 Linux AppImage 的独立签名。未发布旧名副本或旧更新清单。

| 安装包 | SHA-256 |
| --- | --- |
| `TaleTwill_0.3.1_aarch64.dmg` | `2145af76c822d6ba5881183d11e3ad5dc9bc1df5536e32fb4a7aa4a741bf7d2f` |
| `TaleTwill_0.3.1_x64-setup.exe` | `67f9844330b5b39ced00d3b71d8902ad11804261ca248e802b449d2aa8856494` |
| `TaleTwill_0.3.1_amd64.AppImage` | `bbed7421a0b1949e90f9031d2807c57e1271538c5d66c5cd43411a4d4d71808f` |

- macOS 只读挂载 DMG，主程序与图标和更新包一致，应用通过 `codesign --verify --deep --strict`。使用临时签名，未经 Apple 公证。
- Windows 托管环境隔离安装正式 NSIS 包，WebView2 显示 1.0.1 目录全部 22 个音色。核对安装器、卸载器与主程序的图标，各六帧与仓库 ICO 一致。未使用 Authenticode 签名。
- Linux 在无 GPU 的虚拟显示环境完成启动检查。公开 AppImage 和签名与构建产物逐字节一致，桌面项为 TaleTwill，三个尺寸的图标与仓库一致。包含独立 CUDA 进程，运行库由系统提供。
- PostHog 按新仓库名通过受信工作负载校验，前端处理 33 个源码映射包。项目中同版本发布标注唯一，时间与 GitHub 发布时刻一致。
- [官网工作流](https://github.com/yexiyue/taletwill/actions/runs/52136469069) 随稳定版自动部署。线上中英文许可页均指向 [1.0.1 固定许可](https://huggingface.co/datasets/yexiyue/castglean-voices/blob/a0005566eba44b1deed1b323521903eb746f6ef7/LICENSE)，署名 TaleTwill。对照公开发行文件验证三平台推荐、下载选项、地址和大小，实测试听、右下角统计提示及拒绝后的行为。未向生产环境发送测试事件。

**实机未验项**包括 NVIDIA 显卡推理、三平台全套干净安装、原机覆盖升级和整章制作收听。Windows 与 Linux 的 CUDA 限 Kokoro 1.1-zh-g2pw 章节生成，硬件和运行库要求见[发行说明](../../../.github/release-notes/v0.3.1.md)。

## 发布后复核

- 官网与 README 的产品名统一为 TaleTwill，双语标题保留中文名“织声”。本地离线快照同步到三平台公开资产。线上继续由[官网工作流](../../../.github/workflows/website.yml)读取最新稳定版。
- 桌面端中文安装提示里的“织声”已改为 TaleTwill，随下次构建交付。已发布的 0.3.1 标签和安装包保持不变。中英文各 2,875 条翻译编译通过，更新与关于页 11 项浏览器测试通过，包括安装失败后隐藏重启提示。
- 使用实际 0.3.1 下载快照复测。Chromium、Firefox、WebKit 共通过 150 组双语布局，以及设备选择、菜单、动效暂停、触屏、试听和失败重试。三种浏览器都通过了独立的统计选择与撤回测试。macOS 上 Playwright WebKit 的点击坐标在空白页也发生偏移，故在隔离的 Linux 环境用 Playwright 1.65.0 的 WebKit按原断言复测。容器给音频解码提供了可写临时目录。
- 桌面前端构建和 lint 通过。与容器准备并行运行时，两项渲染测试超过 30 秒。两份相关测试文件单独复测通过，再按原超时和并发设置运行全量测试，56 个文件共 317 项通过。
