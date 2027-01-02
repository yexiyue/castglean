# 第三方组件

- Vulkan 与 ROCm 的来源及许可见随包的 `licenses/candle/`、`candle-rocm-NOTICE.txt` 和 `candle-rocm-MIT.txt`。Windows 按需从 AMD 下载运行库，驱动由用户维护。

- [TaleChime](https://github.com/yexiyue/talechime) 使用 MIT 许可。引擎和 Candle fork 提交见构建清单和项目锁文件。
- [Candle](https://github.com/yexiyue/candle) 来自 TaleTwill 固定的 fork，适用 MIT 或 Apache-2.0。
- Windows 按需下载 TaleChime GPU 程序，Linux 随包提供。许可见 `licenses/TaleChime-GPU.zip`。Windows 可复用系统 CUDA 或从 NVIDIA 下载运行库，Linux 使用系统 CUDA。适用 [NVIDIA CUDA Toolkit EULA](https://docs.nvidia.com/cuda/archive/13.0.2/eula/index.html)。
- IndexTTS 的 NVIDIA GPU 克隆另需 [NVIDIA cuDNN](https://developer.nvidia.com/cudnn-downloads)，可在 Windows 应用内从 NVIDIA 下载。
- Linux AppImage 包含 WebKitGTK 与 [GStreamer](https://gstreamer.freedesktop.org/) 媒体组件。相关库及插件各自适用上游许可。
- UI 包含仓库 `licenses/` 下列出的第三方组件。模型权重由应用运行时准备，适用模型各自条款。
- [TaleTwill 中文参考音色](https://huggingface.co/datasets/yexiyue/castglean-voices)可选下载，安装包仅含音色目录。原声、试听和参考包采用[独立的非商业条款](https://huggingface.co/datasets/yexiyue/castglean-voices/blob/a0005566eba44b1deed1b323521903eb746f6ef7/LICENSE)，须署名 TaleTwill 并标明 AI 合成。禁止冒充他人、诈骗或传播虚假信息。
- 音色制作使用 [Qwen 1.7B VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign)、[Qwen 1.7B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base) 和 [VoxCPM2](https://huggingface.co/openbmb/VoxCPM2) 的 [GGUF 量化版本](https://huggingface.co/DennisHuang648/VoxCPM2-GGUF)。模型卡标注的 Apache-2.0 与音频使用条款分开适用。具体修订见音色仓库。
