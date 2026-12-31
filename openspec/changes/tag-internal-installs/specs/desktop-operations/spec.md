## ADDED Requirements

### Requirement: 内部安装标记
系统 SHALL 为桌面宿主、WebView、首启补报和错误报告的每个事件附带布尔属性 `is_internal`。当本地偏好 `internal_install` 为真，或进程环境变量 `TALETWILL_ANALYTICS_INTERNAL` 取 `1`、`true`、`yes`、`on` 之一（不区分大小写）时，该属性为真；否则为假。标记 MUST NOT 改变是否上报、上报目标或匿名安装标识，MUST NOT 新增任何身份信息，首次引导 MUST NOT 展示该开关。

#### Scenario: 开发机上的正式包
- **WHEN** 用户在「设置 → 通用设置」开启「标记为内部测试安装」
- **THEN** 之后宿主与 WebView 发出的全部事件都带 `is_internal=true`，偏好跨重启与应用更新保留

#### Scenario: CI 与脚本化验收
- **WHEN** 以 `TALETWILL_ANALYTICS_INTERNAL=1` 启动应用
- **THEN** 本进程的全部事件带 `is_internal=true`，即使本地偏好也已开启，设置页仍显示环境变量已强制标记且开关不可更改，偏好文件不被写入

#### Scenario: 普通安装
- **WHEN** 未开启标记且未设置环境变量
- **THEN** 事件带 `is_internal=false`，首次引导不出现该开关

#### Scenario: 分析已关闭
- **WHEN** 匿名使用分析已关闭
- **THEN** 切换标记不触发任何上报，也不创建安装标识

#### Scenario: 旧状态文件
- **WHEN** 读取没有 `internal_install` 字段的旧版应用状态
- **THEN** 标记按关闭处理，其余偏好保持不变
