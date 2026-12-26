## ADDED Requirements

### Requirement: 共享 ONNX 环境
桌面宿主 SHALL 与引擎共用单一 ORT 环境，同时分别持有会话。
#### Scenario: 并发加载
- **WHEN** 音色分析和离线韵律在同一进程中建立会话
- **THEN** 两者使用共享构建入口且各自设置线程数

### Requirement: 兼容性证据归属
宿主 SHALL 按实测的文本版本判定试听证据。
#### Scenario: 文本版本升级
- **WHEN** 使用新的文本或参考预处理版本
- **THEN** 旧版本的兼容性实测不能直接用于当前模型优选
