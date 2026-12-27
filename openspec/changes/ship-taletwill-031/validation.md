# 0.3.1 交付核对

2026-12-27。仅本版获准在自动化、签名和安装包验证通过后直接发布。后续版本继续按[发行规格](../release-desktop-app/specs/desktop-distribution/spec.md)执行。

- [桌面标识](../../../docs/knowledge/decisions/taletwill.md)统一，发布环境的更新公钥与原渠道一致。新旧稳定版的数据库、工程及凭据定位未变化。未修改本机已有安装。逐个核实候选和稳定环境的新旧公钥相同、两个环境的公钥不同且稳定公钥与仓库固定摘要一致后，移除了两个旧名公钥变量。签名密钥未变。
- 24 项发布脚本测试通过。macOS 上 Rust 宿主 878 项通过、37 项默认忽略，Clippy 和 rustdoc 以警告为错误通过。诊断 ZIP 的日志断言曾有一次未捕获成功事件，25 轮并发诊断测试和随后的串行、默认并发全量复测均通过，未确认偶发原因。
- 前端 56 个测试文件共 317 项通过。官网构建 10 页，Chromium、Firefox、WebKit 各检查 50 组布局。另用模拟的不同稳定版检查三种平台的菜单与实际链接、架构不明确时的行为和 324 组尺寸。实际公开包另行核对。
- 本地拦截 PostHog SDK 的发送请求，核实同意前不加载、匿名会话跨页、撤回、脱敏、菜单与直达选择。[看板](https://us.posthog.com/project/844644/dashboard/2565735)十项强制刷新无报错。未向线上注入测试事件，新字段的转化率需等待真实样本。口径见[运营说明](../../../docs/posthog-release.md#下载与首次收听)。
- [Linux 无密钥构建](https://github.com/yexiyue/taletwill/actions/runs/52120649529)验证 AppImage 启动、CPU 宿主与独立 CUDA 进程的链接边界。详见[打包记录](../../../docs/knowledge/lessons/linux-appimage-cuda.md)。
- [音色 1.0.1](../add-official-voice-packs/edition-1.0.1.md)更新了首批 22 声的署名。独立执行默认忽略的旧安装复用、新目录导入和公开下载离线重开三项复验。桌面浏览器夹具 9 项通过，官网中英文许可链接指向同一固定快照。
- [首次构建](https://github.com/yexiyue/taletwill/actions/runs/52123778113)取消时没有公开发行或草稿。维护者仅授权重建此次未发布的构建标签，以包含已复验的官方许可。预先拉取过旧标签的开发者需要重新获取该标签。已发布版本保持不变。
