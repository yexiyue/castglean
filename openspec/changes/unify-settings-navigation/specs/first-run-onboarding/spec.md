# 首次使用引导规格增量

## MODIFIED Requirements

### Requirement: 移除常驻快速上手页面

应用 SHALL 移除常驻的「快速上手」导航目的地、`/start` 路由与设置内「使用指南」分区。首次使用引导仍由桌面宿主状态驱动。

#### Scenario: 侧栏目的地

- **WHEN** 用户查看应用侧栏
- **THEN** 侧栏列出工程、音色中心、模型中心与设置

#### Scenario: 访问已移除的设置分区

- **WHEN** 用户打开 `/settings?section=guide`
- **THEN** 使用未知分区的默认回退，展示「通用」

## REMOVED Requirements

### Requirement: 常驻使用指南

**Reason**: 用户移除设置内的常驻流程说明。
**Migration**: 新手继续从工程首页的一次性首次使用引导开始。旧分区地址由设置的默认回退处理。
