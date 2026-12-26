# 2026-12-26 · 共享推理环境

ORT rc.15 在一个进程中只允许构建一次 Environment。宿主的 WeTTS、音色分析和引擎必须通过同一份 talechime-ort 创建会话；各自保留模型、线程与取消控制。宿主和情绪库独立构建时都固定 Candle 0.11.1 的 [Metal 补丁](https://github.com/yexiyue/candle/commit/02188fcc002560363e4cd549eb734ac95790dff4)。

文本与参考处理进入 v4。音色 ID 和说明沿用已核对的模型资源；路由与克隆仍以 v3 的历史实测版本做精确比较，不能把原有试听结果改标为 v4。旧音频与验收矩阵不重写。macOS ARM 编译和无模型测试不能证明音质、实时率或 Windows 设备兼容性。
