# 桌面发版与 PostHog

[发版工作流](../.github/workflows/desktop-release.yml)处理新建的正式和 RC 标签。只有通过 `plan` 的版本、提交历史与发行说明检查后，才进入专用环境。这里不配置客户端异常采集，也不负责上传原生调试符号。

## 接入条件

- GitHub 环境 `desktop-posthog-release` 仅允许 **标签** `v*`，不允许分支。由维护者配置部署限制并在 PostHog US 项目 `844644` 批准该仓库的 OIDC 信任，预设为 `environment=desktop-posthog-release`。授权 `error_tracking:write,annotation:write`，后者涵盖查重和回读。CI 不运行 `hog ci setup`，不需要个人 API 密钥。
- 2026-12-27，仓库更名后，PostHog 的受信工作负载需要同时匹配仓库 ID `1406473259` 和全名 `yexiyue/taletwill`。名称不匹配时 OIDC 登录会失败，构建可能继续但没有源码映射。更名后必须在相同环境、相同权限下核对并更新仓库名，再检查新构建输出的映射数量与提交。已打包的 WebView 无法事后补注入。
- 只有 `frontend` 和 `annotate` 两个任务申请 `id-token: write`，仅有仓库读取权限。签名环境、上传草稿和发布权限保持独立。两个任务会分别进入专用环境，配置人工审批时应考虑两次进入的时机。
- 沿用仓库级公开变量 `VITE_PUBLIC_POSTHOG_KEY` 和 `VITE_PUBLIC_POSTHOG_HOST`。确认公开项目令牌属于上述项目，采集主机为美国区，留空默认使用 `https://us.i.posthog.com`。专用环境与两个签名环境须保持相同原始值，摘要会检查差异。hog 管理端使用 `https://us.posthog.com`。
- [脚本](../scripts/posthog-release.py)通过 npx 固定使用 hog 1.3.4。客户端与 CLI 都使用 `package.json` 的名称 `taletwill` 和不含 `v` 的版本。标签必须匹配，检出提交必须等于 `GITHUB_SHA`，hog 从 GitHub Actions 上下文取仓库和提交。版本不拼接平台、构建号或 SHA。

## 交付与恢复

1. Ubuntu 使用项目固定的 Node、pnpm 和锁文件构建一次 WebView。只有这次构建启用 Vite 隐藏映射。脚本将有相邻映射的 JS 与映射成对复制到临时目录，调用 `hog error-tracking process` 注入并上传。逐文件核对版本、chunk ID 和上传回执，接受已存在的同一符号集，不强制覆盖冲突。
2. 缺少公开项目令牌、OIDC 不可用、CLI 失败或回执不完整时，给出警告并保留原始 JS。所有路径都会清理映射。残留映射或引用、缺少入口、内容或配置摘要不一致会阻止打包。仅清理后的 `dist/` 成为 `webview` 构件。映射含前端源码，只允许发送到指定 PostHog 项目。
3. macOS、Windows 和 Linux 下载同一构件。仅在一次性签名检出目录中将 Tauri 的 `beforeBuildCommand` 从重新构建改为验摘要，避免覆盖已注入的 JS。草稿仅下载三个原生目标。日常开发和本地打包保持原流程。
4. `publish` 完成公开下载和校验后，`annotate` 回读 GitHub 的标签、发布状态、通道与 `publishedAt`。按项目范围及完整文本 `taletwill v<版本> (<完整提交>)` 查重，只在查无记录时创建。写后回读，超时也先回读。查询失败时不创建，不修改组织标注。构建阶段可能已创建错误追踪 release，它不能证明 GitHub 已发布。
5. 标注未确认时检查 Actions 警告和项目权限，可重跑标注任务。映射降级时该构建缺少可用的注入关联，不能靠给另一份 JS 补传映射恢复。不要替换已公开的安装包。

## 验证边界

2026-12-27 在完整 Vite 构建中，Rolldown 输出了一个没有相邻映射的运行时辅助文件。假设每个 JS 都有映射会让整批处理退回原始文件。只注入成对文件，运行时文件原样分发并参与整体摘要。详见[联调记录](../openspec/changes/operate-desktop-posthog/validation.md)。

运行 `python3 -B -m unittest discover -s .github/scripts -p test_posthog_release.py`。测试使用合成文件与模拟回执。另以 Vite 小样例和本机 hog 的 `--dry-run` 检查隐藏映射与命令参数。[0.2.0 正式发行](../openspec/changes/release-desktop-app/validation.md)已验证 GitHub OIDC、33 个分块上传、双平台打包和发布标注。线上异常还原仍待真实事件确认。

参考 [hog CLI 与 OIDC](https://posthog.com/docs/cli)、[源码映射](https://posthog.com/docs/error-tracking/upload-source-maps/cli)、[错误追踪版本](https://posthog.com/docs/error-tracking/releases)和[标注 API](https://posthog.com/docs/api/annotations)。

## 下载与首次收听

[织声看板](https://us.posthog.com/project/844644/dashboard/2565735)分开看官网选择、桌面激活与更新。默认回看 30 天。官网的随机标识仅存在于同一标签页会话，桌面按已有随机安装标识去重。不要用两者相除估算同一批人的安装率。GitHub 资产下载计数还包含重试、自动更新和发布校验。

| 观察点 | 事件及口径 |
| --- | --- |
| 访问到下载 · 01–03 | 官网在 1 天内从 `website_page_viewed` 到 `website_download_clicked`。图 02 额外要求中间有 `website_demo_started`。图 03 区分菜单打开、查看说明、直达点击、菜单点击和下载页点击 |
| 试听 · 12–13 | `website_demo_link_clicked` 只代表从导航或首屏定位试听，直接滚动也能播放。`website_demo_play_requested` 区分播放或恢复、重试、点台词。实际开播、完成、失败和切换读法分别为 `website_demo_started`、`website_demo_completed`、`website_demo_failed`、`website_demo_mode_changed`。图 12 要求 1 天内依次访问、请求、开播和听完。图 13 也能看历史单步与 GitHub 链接点击，无法确认 Star |
| 首次收听 · 04、11 | 稳定版从 `app_launched` 且 `first_launch=true` 起 7 天内到 `listening_started`。图 04 还要求依序发生 `project_imported`、`synthesis_completed`。图 11 允许直接播放已有音频。首次指创建本地状态，从 0.3.1 开始提供，升级和重开引导不重复计数 |
| 初始设置 | 进入为 `setup_started`，单步跳过为 `setup_skipped`，正常完成为 `setup_completed`。0.3.2 后的开发版新增 `setup_skipped_all`，仅在宿主保存成功后记录，按 `first_run` 区分首次和重新引导 |
| 导入 · 05、10、16 | 1 天内从 `import_preview_ready` 到 `import_submitted` 再到宿主确认导入。失败按 `import_failed.stage` 区分预览、建档、读取草稿、提交。取消不计故障。图 05 按安装去重，可能跨次匹配。0.3.2 曾有提交与保存时间反转，详见[实机回归](knowledge/decisions/activation-funnels.md)。图 16 覆盖全部稳定版安装，从导入到合成再开播，限时 7 天 |
| 持续收听 · 06 | 从确认的正文播放到 `listening_milestone` 的 1、5 分钟，窗口 1 天。分钟在单次应用窗口内累计，允许跨书。单句试听和暂停恢复不增加开播 |
| 正文播放 · 17 | 章节和助手操作在实际提交收听请求时记录 `listening_chapter_selected`。失败按 `listening_playback_failed.reason` 区分请求、播放计划、媒体。批次启动后按播放方式计数，无法将每次开播反推到某个具体入口 |
| 历史与缺步 · 14–15 | 缺少渠道的桌面播放只列在图 14。图 15 汇总稳定版观察期内的启动缺失与旧版无首次标记。跨期运行、授权变化或丢报都可能影响结果，不从后续动作推算首次启动 |
| 设备和故障 | `cuda_preference_result` 记录操作意图与结果。实际执行设备读合成事件的 `device`。错误报告可独立关闭，失败报告数不用于直接计算失败率 |
| 更新 | 按目标版本和系统对照发现、开始下载、下载完成、安装开始与重启成功。目标版本未知的检查失败单列 |

官网的首访提示与隐私页共用统计偏好，同意后才加载 SDK。首个浏览事件记在同意时所在的页面。忽略、拒绝和同意前的操作不进入漏斗，无法据此计算总访问量或同意率。对比首访提示上线前后的数据时，需考虑样本范围的变化。测试使用[本地拦截脚本](../website/scripts/stats.test.cjs)，不向生产项目注入测试事件。发布后新字段需等待真实使用数据。

在桌面初始设置或「设置 → 通用」关闭匿名使用分析后，不再发送后续使用事件。错误报告单独开关。0.3.1 之后的开发版新增[首启补报](data-format.md)、完整录音版本与助手章节播放的识别、导入建档与草稿失败分段，并限制 SDK 自动附加字段。正文确认、暂停和重试的验证见[激活链路验收](../openspec/changes/complete-activation-funnels/validation.md)。已发布版本无法补写历史事件。
