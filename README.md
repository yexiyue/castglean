[![水下柔光中的 TaleTwill 双 T 标志](assets/brand/readme-weave.png)](https://yexiyue.github.io/taletwill/)

<h1 align="center">TaleTwill 织声</h1>

<p align="center">把 TXT 小说做成多角色有声书，在自己的电脑上边生成边听。</p>

<p align="center">
  <a href="https://yexiyue.github.io/taletwill/#listen"><strong>试听一段</strong></a>　｜　
  <a href="https://yexiyue.github.io/taletwill/download/"><strong>下载桌面版</strong></a>　｜　
  <a href="https://yexiyue.github.io/taletwill/#features">功能一览</a>　｜　
  <a href="https://yexiyue.github.io/taletwill/guide/">使用指南</a>　｜　
  <a href="https://github.com/yexiyue/taletwill/releases/latest">发行说明</a>　｜　
  <a href="https://yexiyue.github.io/taletwill/en/">English</a>
</p>

## 先听一段

> 「你怎么还没走？」<br>
> 「我在等一个人。」

打开[《巷口的灯》](https://yexiyue.github.io/taletwill/#listen)，从「你怎么还没走？」开始听。播放时切换「单人朗读」和「多角色」，听听旁白一人读完这段对话，和阿林、小舟一人一句有什么不同。

在桌面版里，选中「我在等一个人。」就能指定说话人。想换一种读法，可以盲听两个音色，只重录这一句，听过新旧两版再决定用哪一版。原文和其他录音都保留。

![TaleTwill 开发版的示例工程《山海之间》。左侧是目录，中间选中了对白，右侧是小舟的声音和语气设置。](website/public/studio.png)

## 开始听自己的书

1. **导入小说。** 把有权使用的 TXT 拖进书架，核对编码、书名和分章。导入时不需要模型。
2. **选择旁白。** 在模型中心下载朗读模型，第一次可以用模型自带的音色。打开第一章，点「开始听」，第一段做好就能播放。
3. **给角色配音。** 切到多角色模式，手动标出台词，或让配置好的语言模型分析说话人。核对后给角色选声，同一个角色可以跨章沿用。
4. **接着听。** 把后面的章节加入连播队列，睡前可以按时间或章数定时停止。下次从书架续听，也可以在「制作结果」导出整章 WAV。

首次设置的「本地模型」会按设备推荐朗读模型，也可提前下载人声提取、语音转写、声线比对、情绪分析和中文断句资源。可以跳过，稍后在模型中心补齐。语音转写首次推荐 SenseVoiceSmall INT8（约 240 MB），已准备 Qwen3-ASR 的用户可继续使用。[查看转写对照](docs/knowledge/decisions/reference-transcription.md)。

朗读设置中的「中文断句」默认推荐 WeTTS，模型未就绪或预测失败时自动按规则断句，也可选择仅用规则。书籍段落试听和章节生成使用相同的断句和语气策略。任务旁的「生成详情」可查看合成模型、设备、耗时及辅助模型的实际参与情况。

想换个声音？在「音色中心 → 官方音色」试听，下载喜欢的声音和匹配的克隆模型，再到「工程角色」里选用。已有官方 `.voice` 文件也可以离线导入。请留意[音色许可](#许可)。

### 下载与更新

[官网](https://yexiyue.github.io/taletwill/)会按设备推荐安装包。点下载按钮旁的箭头可切换平台，也可以在[下载页](https://yexiyue.github.io/taletwill/download/)核对芯片类型、下载校验值和安装说明。语音模型另行下载。

| 平台 | 安装包 | 章节生成 |
| --- | --- | --- |
| macOS · Apple 芯片 | DMG | CPU 或 Metal |
| Windows · x64 | EXE | CPU、Vulkan，按需安装 CUDA 或实验性 ROCm |
| Linux · x86_64 | AppImage，需 FUSE 和执行权限 | CPU，CUDA 使用系统运行库 |

macOS 应用使用临时签名，未经 Apple 公证。Windows 应用和安装程序未签名。安装前请核对[稳定版发布页](https://github.com/yexiyue/taletwill/releases/latest)的 `SHA256SUMS`。如果系统拦截或校验值不符，请停止安装并[反馈问题](https://github.com/yexiyue/taletwill/issues)。

自 v0.3.4 起，官网安装包和应用更新由 [CrabNebula](openspec/changes/release-desktop-app/operations.md#crabnebula-分发) 分发。GitHub 保留安装包、签名和校验表。v0.3.3 仍使用 GitHub 更新源。

使用 TaleTwill 0.3.0 或更高版本时，可以在「设置 → 关于」检查更新。应用内更新使用独立的签名。从 0.2.0 或更早版本升级时，请先备份工程、退出旧应用，再从官网手动安装 TaleTwill 稳定版。新旧稳定版沿用同一份本机工程和凭据，候选版的工程不会自动迁入稳定版。

### 我的显卡能用吗？

**v0.3.12 默认自动选择。** 首次设置和「设置 → 朗读设置」都可以切换推理加速。新章节和试听按模型优先使用原生加速，其次使用通过自检的 Vulkan，最后使用 CPU。也可以指定设备，重启后仍保留。指定设备不可用或模型不支持时暂用 CPU。生成后在「生成详情」查看实际设备。

| 设备 | v0.3.11 | v0.3.12 |
| --- | --- | --- |
| Mac · Apple 芯片 | Metal、CPU | 优先 Metal，可通过 MoltenVK 使用 Vulkan |
| Windows / Linux · NVIDIA | CUDA 或 CPU。CUDA 要求计算能力 8.6、8.9 或 12.0，驱动主版本至少 580 | 优先 CUDA，无可用 CUDA 时尝试 Vulkan |
| Windows · AMD Radeon 独显 | CPU | 带 ROCm 组件的构建优先尝试 ROCm，否则尝试 Vulkan |
| 其他设备 | 支持 CPU 的模型可用 | 非 Mac 设备目前仅对独显开放 Vulkan |

**Windows v0.3.12 起**　打开「推理加速」，可以直接使用通过自检的 Vulkan 或 CPU。从 v0.3.11 或更早版本升级后，原生加速需另装组件。需要原生加速时，按显卡下载 CUDA 或 ROCm。织声会优先复用通过自检的系统 CUDA 运行库，缺少可用运行库时才额外下载。ROCm 仅下载匹配显卡的设备数据。无需安装开发工具或配置环境变量。IndexTTS 2.5 的 NVIDIA 音色克隆可另装 cuDNN。

**v0.3.14 · Windows 下载恢复**　仅检测到 AMD 核显时隐藏 ROCm。暂停、取消和自检失败后保留下载文件，重试优先复用通过校验的部分。源站不支持续传时只从头下载当前文件。安装成功自动清理该组件下载缓存，未完成的文件保留 7 天，可在「设置 → 存储管理」单独清除。旧版已清除的下载无法恢复。

**Linux 和使用系统 CUDA 的旧版 Windows**　按提示安装 [CUDA Toolkit 13.0.2](https://developer.nvidia.com/cuda-13-0-2-download-archive)，需要 IndexTTS 时另装 [cuDNN 9](https://developer.nvidia.com/cudnn-downloads)，然后重新检测。

#### 哪些组合实际跑过？

三台设备的引擎测试均覆盖 **Qwen3-TTS 0.6B CustomVoice、VoxCPM2 2B Q8_0（固定参考音色）和 OmniVoice 0.6B**。下表区分底层引擎测试与织声应用内的验证。

| 实测设备 | TaleChime 引擎长短句 | TaleTwill 0.3.12 开发构建 |
| --- | --- | --- |
| Apple M4 Pro | Metal、Vulkan | 两个后端均通过三模型试听路径测试 |
| Windows · GeForce RTX 5070 | CUDA、Vulkan | Vulkan 与 CUDA 自检通过，桌面安装包待复验 |
| Windows · Radeon RX 9060 XT 16 GB | ROCm、Vulkan | ROCm 组件的安装、选卡和合成待实机验收 |

[查看三平台性能记录](https://github.com/yexiyue/talechime/blob/8329406d44a135d27a3293a16abbbecb555aa5ea/docs/records/tts-core/radeon-residual-2027-01-02.md) · [查看织声试听验证](openspec/changes/integrate-gpu-inference-metrics/validation.md) · [CUDA 组件与模型覆盖](openspec/changes/unify-cuda-inference/validation.md)

### 哪些数据会离开电脑？

语音合成在本机完成，工程和录音也保存在本机。启用在线分析或助手后，相关文本会发送给你配置的服务商，可能产生费用。

在「意见反馈」中点击发送，消息会通过 PostHog Support 交给开发团队。[v0.3.11 支持截图](openspec/changes/add-support-images/validation.md)，发送前请遮挡敏感内容。你发出的图片会缓存在本机，重开对话仍可放大查看。在「设置 → 存储管理 → 清理应用缓存」中清除后，只显示附件名。

桌面发行版首次安装时默认开启匿名使用分析和自动错误报告，可在初始设置或「设置 → 通用设置」里分别关闭。自动上报不含书籍正文和录音。官网征得同意后才统计访问、试听和下载点击，可随时在[隐私与统计](https://yexiyue.github.io/taletwill/privacy/#analytics)撤回。网站偏好与桌面设置彼此独立。网站统计按标签页会话汇总，桌面按匿名安装汇总，两端不关联。[查看统计范围和撤回方式](docs/posthog-release.md#下载与首次收听)。

## 从源码运行

桌面应用使用 Tauri 2、React 和 TypeScript。先安装 Rust、[Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)、Node.js 24 和 pnpm 12。[TaleChime](https://github.com/yexiyue/talechime) 提供本地语音引擎，两个仓库需要放在同一父目录下。

```sh
git clone https://github.com/yexiyue/taletwill.git
git clone https://github.com/yexiyue/talechime.git
cd taletwill
engine=$(node -p "require('./.github/desktop-build.json').talechime")
git -C ../talechime checkout --detach "$engine"
pnpm install --frozen-lockfile
pnpm tauri dev
```

`pnpm dev` 只启动浏览器预览。真实工程、模型加载、合成与导出需要桌面宿主。官网在 [website/](website/README.md) 独立构建。

## 路线图与贡献

v0.3.10 新安装默认自动选择下载源。已有配置固定原入口，可在「设置 → 存储管理」改为自动。

v0.3.9 增加[听声克隆和本地转写](.github/release-notes/v0.3.9.md)。系统声音采集依赖平台权限和输出设备，仍可直接导入音频。

| 进度 | 功能 |
| --- | --- |
| [v0.3.14](.github/release-notes/v0.3.14.md) | Windows 预检 AMD 独显，支持暂停续传、自检失败后复用文件和按组件清理下载缓存。 |
| [v0.3.13](.github/release-notes/v0.3.13.md) | 推理组件分阶段显示进度，标明系统运行库复用，统一模型就绪提示。 |
| [v0.3.12](.github/release-notes/v0.3.12.md) | 自动选择推理设备，Windows 按需安装原生加速组件。 |
| [v0.3.11](.github/release-notes/v0.3.11.md) | 新建反馈和追问可粘贴、拖入或选择图片。可放大查看客服回图和本机缓存的已发送图片，缓存可从存储管理清理。 |
| [v0.3.10](.github/release-notes/v0.3.10.md) | 首次设置和「设置 → 存储管理」共用[下载策略](docs/knowledge/decisions/download-sources.md)。默认自动，每次下载前检查官方、hf-mirror.com 与 hf-mirror.net，限流最多换源一次。匹配的文件可在魔搭、GitCode、魔乐间续传并校验。仅官方、指定镜像和自定义地址均固定来源。所有请求匿名。自定义源支持[同路径 HTTP 文件](docs/desktop-studio/download-task-design.md)，Xet 接收量和文件进度分开显示，校验独立计数，五秒无新进度只隐藏速度和剩余时间。开发与测试设备可在「设置 → 通用设置」开启[内部安装标记](docs/knowledge/decisions/internal-install-marking.md)。 |
| 已发布 | [单章制作、重录与导出](.github/release-notes/v0.1.0.md)、[连播队列、收听记录和睡眠定时](.github/release-notes/v0.2.0.md)、[录音克隆、全书旁白与应用内更新](.github/release-notes/v0.3.0.md)、[Linux 版、Kokoro CUDA 加速与新版音色许可](.github/release-notes/v0.3.1.md) |
| v0.3.9 | [听声克隆](openspec/changes/add-listen-and-clone/validation.md)从音色中心直接进入「音色克隆」，与「文字设计」独立。小窗统一录制电脑声音和麦克风，支持与导入文件混合追加，在工作室核对并按需选择试听模型，保存后打开对应音色详情。可选本机 Bandit v2 提取人声。各平台采集和实际克隆听感待验收。 |
| v0.3.8 | [首听准备、自动配音与分析失败恢复](.github/release-notes/v0.3.8.md) |
| v0.3.7 | [Windows cuDNN 复检、CUDA 试听和合成音频管道](.github/release-notes/v0.3.7.md) |
| v0.3.5 | [系统 CUDA 与多模型章节加速](docs/knowledge/decisions/system-cuda.md) |
| v0.3.4 | [桌面端自动错误报告与 CUDA 分阶段诊断](docs/posthog-release.md#rust-宿主故障排查)，关联 WebView、IPC、宿主异常与结构化日志，可单独关闭 |
| 计划中 | [多章批量制作](docs/desktop-studio/execution-and-roadmap.md#音频制作页与多章批量生成)、[桌面迷你播放器](https://github.com/yexiyue/taletwill/issues/4) |

开发前可以先看[工程约定与测试命令](docs/engineering.md)、[实现与验收索引](docs/desktop-studio/implementation.md)和[数据格式](docs/data-format.md)。提交 [Issue](https://github.com/yexiyue/taletwill/issues) 时，请附系统、应用版本、模型和复现步骤。需要示例时请用自写的短文，别贴私人正文、录音或密钥。

## 许可

应用源码采用 [MIT 许可](LICENSE)。官网使用的 React Bits 组件遵循[单独的许可](website/public/react-bits-license.txt)。

模型、声音素材和原文各有使用条件。首批 [22 个官方中文音色](https://huggingface.co/datasets/yexiyue/castglean-voices)仅限非商业用途。按 [1.0.1 版许可](https://huggingface.co/datasets/yexiyue/castglean-voices/blob/a0005566eba44b1deed1b323521903eb746f6ef7/LICENSE)，使用时须署名 TaleTwill，并标明声音由 AI 合成。详见[音色许可与适配记录](openspec/changes/add-official-voice-packs/edition-1.0.1.md)。
