# Linux AppImage 与可选 CUDA 进程

2026-12-27，TaleTwill 0.3.1，Tauri CLI 2.12.4，Ubuntu 24.04 x86_64。

[第二次构建](https://github.com/yexiyue/taletwill/actions/runs/52118932872)中 CPU 宿主和 CUDA 进程均通过链接，随后 linuxdeploy 报错找不到 `libcuda.so.1`。Tauri 默认把资源放在 `usr/lib/TaleTwill`，linuxdeploy 会递归分析这个目录下的 ELF 依赖。把可选的 GPU 进程作为普通资源复制进去，就会让制作 CPU 安装包的环境也需要显卡驱动。给 Tauri 构建命令加 `--verbose` 才能看到具体依赖和路径。

[发布配置](../../../.github/scripts/desktop_release.py)通过 `bundle.linux.appimage.files` 把进程放到 `usr/libexec/taletwill`。[宿主](../../../src-tauri/src/engine/cuda/host.rs)从实际可执行文件所在的 `usr/bin` 定位，子进程使用系统 CUDA 13.0 运行库。Windows 的应用资源路径不变。

[修正后构建](https://github.com/yexiyue/taletwill/actions/runs/52120649529)通过[解包和启动检查](../../../.github/scripts/check_linux.sh)。主程序无需 NVIDIA 动态库，CUDA 辅助进程依赖驱动、cuRAND、cuBLAS 和 CUDA Runtime。包中没有附带这些库。在没有显卡的虚拟显示器上看到了窗口。尚未验证真机 CUDA 推理、录音、声音输出、系统密钥服务和跨版本安装。
