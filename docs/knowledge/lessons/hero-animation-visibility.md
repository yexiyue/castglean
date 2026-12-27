# 官网首屏离开视口后仍在绘制

2026-12-27 在 macOS 上验证，适用于 Astro 7、React 19 的[官网首页](../../../website/src/components/HeroBackdrop.tsx)。

点「先听一段」跳到 `#listen` 时，画布底边刚好贴着视口顶边。此时 `IntersectionObserver` 的 `isIntersecting` 可能仍为真，页面看起来已经没有动画，WebGL 却继续绘制。手动暂停时也要注意，指针移动和尺寸变化都可能重新触发绘制。

[Particle Rays](../../../website/src/components/react-bits/ParticleRays.tsx) 把观察阈值和恢复绘制的面积比例都设为 1%。手动暂停时保留当前帧，只有尺寸改变才重绘一次。图形上下文丢失时恢复静态背景。

[浏览器测试](../../../website/scripts/smoke.cjs)按画布分别统计 `drawArrays` 调用，避免把下载高光或工作台光束算进首屏。先确认首屏绘制次数递增，再分别检查手动暂停后移动指针、跳到试听区后等待滚动结束，两种情况下次数都应保持不变。Chromium、WebKit 和 Firefox 本地通过。此检查无法衡量真实设备的功耗或帧率。
