## ADDED Requirements

### Requirement: 公开试听与下载
网站 SHALL 允许访客在中英文页面主动播放示例，按角色跟读，只提供已发布的稳定版安装包。

#### Scenario: 切换试听
- **WHEN** 用户切换单人和多角色
- **THEN** 页面从当前句开始使用新模式，不并行播放

#### Scenario: 下载
- **WHEN** 用户查看下载页面
- **THEN** 展示公开版本、平台、安装限制和校验信息

### Requirement: 自愿参与统计
网站 SHALL 默认关闭统计，用户可在隐私页撤回选择。

#### Scenario: 未授权
- **WHEN** 用户尚未同意
- **THEN** 不加载统计 SDK 或上报行为
