# 系统 CUDA 加速

## Purpose

让用户使用系统安装的 NVIDIA 运行库为支持的本地章节合成任务加速，同时在设备不匹配、依赖缺失或合成失败时保持可诊断的行为。

## ADDED Requirements

### Requirement: 系统环境检查

桌面应用 MUST 仅使用系统运行库，禁止下载、维护或修改运行库。提供按原因区分的检测反馈与重新检测。

#### Scenario: 缺少系统运行库

- **WHEN** 当前架构和驱动符合要求但缺少运行库
- **THEN** 打开 NVIDIA 对应版本官方下载页的操作可用，CPU 功能可用，不发起安装

#### Scenario: 非驱动问题

- **WHEN** 显卡架构不支持或探测异常
- **THEN** 提示实际原因，不建议重装驱动

### Requirement: 章节设备选择

桌面应用 MUST 使用匹配显卡的进程查询模型，保持冻结设备、参考身份、风格、回读与取消语义。

#### Scenario: 多架构和多模型

- **WHEN** 在 8.6、8.9 或 12.0 设备上已启用 CUDA
- **THEN** 仅实际可用模型进入 GPU 路径，原始采样率完整交付

#### Scenario: 恢复克隆任务

- **WHEN** 冻结任务含 CUDA 和克隆引用
- **THEN** 核验原设备及参考指纹后执行，任意不符合即拒绝恢复

#### Scenario: 继续收听与设备偏好

- **WHEN** 自动续跑遇到原先使用 CUDA 的中断任务，用户已经切换到 CPU
- **THEN** 在恢复入队前重新检查冻结模型、系统依赖和显存预算，不能因偏好变化静默重做已完成单元

#### Scenario: 加载与合成取消

- **WHEN** 章节在启动、加载、合成或读取音频期间收到取消
- **THEN** 等待启动、在途文件读操作和子进程回收结束后再释放执行许可

#### Scenario: 无显卡安装

- **WHEN** 无 NVIDIA 驱动或运行库
- **THEN** 主程序可启动，CPU 制作入口可用

### Requirement: 可选 cuDNN 推理

桌面宿主 MUST 分开探测普通 CUDA 和 cuDNN 进程，按实际返回的后端及模型路由。只允许使用系统 cuDNN，缺失时提供 NVIDIA 官网入口。

#### Scenario: 仅安装 CUDA

- **WHEN** 普通进程就绪，cuDNN 缺失或其进程探测失败
- **THEN** 已就绪的模型仍可用 CUDA，新建 IndexTTS 任务可用 CPU，原 CUDA 任务保持冻结设备要求

#### Scenario: IndexTTS 章节克隆

- **WHEN** cuDNN 进程报告 IndexTTS 2.5 可用，已启用加速且显存和参考符合要求
- **THEN** 新章节使用该进程加载 IndexTTS，沿用已确认的参考音色并校验输出
