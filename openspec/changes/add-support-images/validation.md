# 反馈图片验收

## 2026-12-31 · PostHog 美国区

在 macOS 上以隔离随机会话和合成 PNG 创建[内部工单 4](https://us.posthog.com/project/844644/support/tickets/4)，图文新建和纯图追问各一次，均由 Widget 上传返回 201，消息返回 200，同一会话只有一张工单。通过 Support 管理接口读取第一条消息的图片节点，实际打开图片并与原文件逐字节比较，7,365 字节一致。内部单已标记解决并回读。此验证使用协议探针，未操作真实用户工单。

匿名历史两条消息均有文件名和 MIME 类型，没有原图地址。图文消息的正文末尾附带文件名，纯图片消息正文为文件名。早期仅显示附件名的方案已由下述本机缓存替代。未在本机缓存过的旧图片无法从匿名历史补回。协议依据为 [Widget 上传接口](https://github.com/PostHog/posthog/blob/master/products/conversations/backend/api/widget_attachments.py)和[附件处理服务](https://github.com/PostHog/posthog/blob/master/products/conversations/backend/services/widget_attachments.py)。升级时复核附件数量、大小和匿名读取规则。

## 桌面实现

[Tauri 主窗口](../../../src-tauri/src/file_drop.rs)沿用一次性文件拖放授权。仅消费最近五秒的原生拖入，拒绝目录、符号链接、超限文件及不支持的签名，不向命令传路径。反馈弹窗打开时阻断底层小说与音频导入。[编辑区](../../../src/components/support/support-composer.tsx)在本机解码并展示图片，使用独立会话，提交时覆盖文件名。支持 PNG、JPEG、WebP、GIF、BMP 和 AVIF，以系统 WebView 能解码为限。每条最多 5 张，每张最多 10 MiB。上传失败与无法确认消息送达分开提示。

## 客服图片实测

以团队身份在同一内部测试单发回包含合成图的公开消息。匿名端返回空的 `attachments`，图片实际位于 `rich_content` 的 `image.attrs.src`。只读取附件数组会漏图。WebKit 隔离窗口使用织声的反馈页面、模拟桌面宿主和该单的独立匿名凭据，直接从线上读取对话。媒体返回 200，解码尺寸为 360 × 160，点击可放大。测试单状态仍为已解决。

[消息解析](../../../src/lib/support/images.ts)只接受美国区官方媒体域名下带 GUID 的上传路径；不解析 HTML，也不加载任意链接。[图片组件](../../../src/components/support/support-picture.tsx)请求时不带页面来源。普通文档或不可用的图片不获取额外权限。无图片地址、加载失败、旧消息没有附件字段三种情况分别处理。此验证不代表 Windows、Linux 或安装包内的原生剪贴板、系统拖入已验收。

## 2026-12-31 · 本地图片缓存

开发版在收到匹配的消息回执后才保存用户图片。会话凭据、原路径和附件名不进入缓存键。重开工单时，只在靠近相应消息时读取本机副本。没有命中时保留文件名。客服图片仍按上文的来源规则处理。参见[缓存格式](../../../docs/data-format.md)和[宿主测试](../../../src-tauri/src/support_cache/tests.rs)。

Rust 在临时目录验证读写、缩小限额下的最近最少使用淘汰、跨会话隔离、损坏和符号链接、清理条目数、中断的临时文件以及清理后拒绝迟到写入。另从宿主源码提取未改动的文件读写函数，编译临时探针。在独立进程中依次保存、读取、清理和检查缺失。重新读出的合成 PNG 与原图 7,365 字节逐字节一致。浏览器对 Widget 和 IPC 使用合成数据，验证离开再打开、刷新后放大、清理后保留文件名、断开、损坏会话、写盘失败不重发和清理失败可重试。未用安装包进行跨进程桌面验收，未操作真实用户缓存。

## 本地回归

- 前端 501 项单测、lint、生产构建通过，Lingui 中英文缺译 0。Vite 仍提示已有大分块。
- [反馈回归](../../../e2e/settings/desktop-feedback.spec.mjs)在 Chromium 通过 12 项，另有存储设置回归 1 项。WebKit 通过 6 项图片用例。使用模拟接口，覆盖粘贴与拖入事件、选择、放大移除、失败保稿、工单隔离、纯图追问、客服图片、失效与外链、中文亮色和英文暗色小窗口。
- Rust 格式、Specta 导出、宿主库全量测试（1,015 项通过，44 项忽略）、Clippy（lib 与 tests）、rustdoc（lib）通过。镜像索引未包含已锁定的 hf-hub-multi 0.1.1，使用隔离临时 Cargo 索引和经锁文件校验的本地依赖离线构建。
