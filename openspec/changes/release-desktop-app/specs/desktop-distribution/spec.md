# Spec Delta

## Purpose

让用户从可追溯的发布页获取适合自己设备的桌面安装包，让维护者能够用同一套记录核对构建身份、公开资产、发布内容和实机验收。

## ADDED Requirements

### Requirement: 可追溯的分发版本

每份正式安装包 MUST 关联唯一版本标签、应用与引擎提交、目标架构、构建记录和最终资产摘要。稳定版 MUST 提供 Apple Silicon DMG 和单一 Windows x64 NSIS 安装器，注明系统目标、已验证的设备与未测范围。除 `v0.1.0` 外，稳定版 MUST 通过 Developer ID 签名、公证、装订及 Windows Authenticode 验证。

#### Scenario: 构建资料与标签一致

- **WHEN** 发布标签构建成功
- **THEN** 标签、实际应用版本、清单和资产一致，安装包可追溯到实际构建的 CastGlean 与 TaleChime 提交

#### Scenario: 发布输入不完整

- **WHEN** 标签与应用版本不符、实际引擎提交偏离锁定值、必需签名不通过或分发资产缺失
- **THEN** 该版本无法进入公开稳定发布

### Requirement: 候选验证与稳定晋级

除首版例外，稳定版打标签前 MUST 完成签名候选包的实机验收。推送版本标签 MUST 自动触发构建、草稿汇总和发布，发布 MUST 保持 CI 已核对的标签、资产内容和签名。候选版 MUST 具备清晰标识并与稳定更新源隔离。

#### Scenario: 推送版本标签后自动发布

- **WHEN** 维护者推送新版本标签，两个目标成功构建且草稿资产与构建清单校验通过
- **THEN** CI 自动发布草稿并确认匿名下载的摘要，候选版标记为 Pre-release，较新稳定版成为 Latest

#### Scenario: 平台证书尚未配置时构建候选

- **WHEN** 从 `develop` 历史中的候选标签构建 Apple Silicon 和 Windows x64 安装包
- **THEN** 构建允许跳过 Apple Developer ID、公证及 Windows Authenticode，Apple Silicon 应用使用 ad-hoc 签名，全部更新资产仍必须通过候选更新签名及版本校验

#### Scenario: 仅首版允许平台签名例外

- **WHEN** 从 `main` 历史中构建 `v0.1.0`
- **THEN** macOS 应用允许临时签名和未经公证，必须核验签名完整性及架构。Windows 安装包、主程序和 CUDA worker 允许未签名。发布页必须显著说明 Gatekeeper、SmartScreen 的拦截风险和未测范围，两个平台仍使用独立于候选渠道的正式更新密钥、稳定应用标识、稳定更新源及签名版本检查

#### Scenario: 后续版本不沿用首版例外

- **WHEN** 其他稳定版本缺少平台签名凭据，或任一版本缺少对应的更新签名或签名版本有误
- **THEN** 发布被拒绝，不能借用候选密钥或改走候选更新源

#### Scenario: 候选包用于实机验证

- **WHEN** 候选版可下载
- **THEN** 页面标明预发布，普通稳定客户端不会收到该候选的更新提示

#### Scenario: 重试发现资产变化

- **WHEN** 同版本重试生成与已登记资产内容不同的同名文件
- **THEN** 晋级停止，维护者能够定位冲突版本及资产

### Requirement: 用户可理解的版本发布页

每个公开稳定版的 Release MUST 提供版本和渠道、用户可见变更、平台和最低系统要求、安装与升级方式、已知问题、许可和反馈入口。手动安装资产、校验材料与应用更新资产 MUST 可以明确区分。

#### Scenario: 用户首次下载安装

- **WHEN** 用户访问首个稳定版发布页
- **THEN** 用户能找到对应系统和架构的安装文件、校验信息、安装步骤、合成设备支持范围和首次合成所需的模型准备说明

### Requirement: 实际装包验收

除 `v0.1.0` 可公开声明未测项，维护者 MUST 在打稳定标签前用签名候选包验证目标平台的首次启动与单章制作。公开后 MUST 按最终稳定包摘要复验并分列未验证项，不能将构建或调试包观察写成安装通过。验收记录 MUST 给出系统、架构、应用版本、安装包摘要、样本与模型，以及每项检查的结果。

#### Scenario: 托管 Windows 安装包检查

- **WHEN** Windows 发布任务生成 NSIS 安装包
- **THEN** 在独立的托管环境核对安装器摘要，安装到本次专用目录，检查主程序、CUDA worker 和许可，启动已安装的应用并在真实 WebView 中核对随客户端固定的官方目录。不得把这项检查记为 SmartScreen、真机听感或 CUDA 验收

#### Scenario: 干净环境完成单章

- **WHEN** 验收人员在声明支持的两种系统上分别从下载的 DMG 和 NSIS 安装包安装，使用干净用户数据目录和公开样章
- **THEN** 应用通过系统分发验证并能启动，可导入 TXT、准备模型、生成与播放、局部重做和采用、关闭重开并导出可读取的 WAV

#### Scenario: Mac 使用系统 GPU 合成

- **WHEN** 用户从 Apple Silicon 安装包启动并准备已支持 Metal 的模型
- **THEN** 应用能使用 Metal 完成一章合成，并提供该模型可用的 CPU 选项，无需另装 GPU 开发工具

#### Scenario: 无 NVIDIA 显卡的 Windows 可完成制作

- **WHEN** 用户在无 NVIDIA 显卡和 CUDA Toolkit 的 x64 Windows 上安装并准备首发模型
- **THEN** 用户可以用 CPU 完成整章生成、播放和导出

#### Scenario: Windows 使用 NVIDIA GPU 合成

- **WHEN** 用户在有已验证的 NVIDIA 显卡及兼容驱动、未安装 CUDA Toolkit 的 Windows x64 上安装应用并在模型中心准备 CUDA 运行库及受支持的模型
- **THEN** 应用通过实际设备探测后开放 CUDA 选项，用户可完成整章生成、播放和 WAV 导出

### Requirement: Windows 按需准备 CUDA

Windows 桌面宿主 MUST 在无 NVIDIA 驱动和 CUDA 运行库时启动并提供模型支持的 CPU 功能。用户明确选择启用 CUDA 后，宿主 MUST 判断模型、GPU、驱动与运行库是否兼容，显示所需运行库的版本和下载大小，并提供可重试的准备流程。运行库 MUST 使用可验证的固定来源和完整性校验，按版本独立安装且仅启用完整验证的版本。

#### Scenario: 驱动或设备不可用

- **WHEN** 用户选择 CUDA，而没有兼容的设备、驱动过旧或实际探测失败
- **THEN** 模型中心显示可操作的原因，缺驱动或驱动过旧时提供 NVIDIA 驱动链接，仍允许使用模型支持的 CPU

#### Scenario: 下载中断或校验失败

- **WHEN** 用户准备运行库时网络中断，或下载内容与固定版本的验证信息不匹配
- **THEN** 应用可继续使用，可信的未完成数据可续传，失败字节不会成为可加载的组件，已有可用运行库得以保留
