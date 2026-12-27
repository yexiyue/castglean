## Why

0.3.0 已切换桌面品牌，构建过程仍生成两份旧包，官网漏斗缺少平台选择和实际试听的区分。Linux 用户尚无安装包。

## What Changes

清理构建、更新源与安装器品牌，验证 Linux x86_64 AppImage 的 CPU 宿主、独立 CUDA 进程和更新签名。官网和桌面补充可在同一次访问或同一安装内核验的事件，保留各自授权和匿名身份。仅 0.3.1 获准直接发布，披露实机未验边界。

## Capabilities

### New Capabilities
- `desktop-delivery`：织声分发和首次收听分析。

## Impact

涉及独立官网、Rust 宿主、桌面前端、构建工作流和 PostHog。保留工程与密钥位置，既有发行资产不改写。
