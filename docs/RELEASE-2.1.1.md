# AI Usage Monitor 2.1.1

- 提供 Windows x64 当前用户安装版和便携版，两者沿用原图标和相同的账本路径。
- 支持简体中文和 English。界面可选择深色、浅色或跟随系统，并搭配紫色、蓝色、青绿色或琥珀色。
- 提供本地用量统计、费用估算、订阅支付和可核验的 Codex 轮次性能。
- 发行包使用 Electron renderer sandbox。安装及卸载设置保留账本和偏好。当前 Windows 二进制未签署 Authenticode。

| 发行附件 | SHA-256 |
| --- | --- |
| `AI-Usage-Monitor-2.1.1-windows-x64-setup.exe` | `031f35d2bb1df820999130c0cc43ae55de9568c635d7cc2061b51d02c6ea351b` |
| `AI-Usage-Monitor-2.1.1-windows-x64.zip` | `7c5127b4656e10f7e6b528707db3ea40787efbfeeaddff3918677077c5b5671e` |

21 项核心测试和双语生产构建通过。便携版完成 Windows x64 原生启动、CLI 验证和 22 项桌面回归。安装包完成校验、内容提取和主程序启动验证。两版均通过十页英文导航、明暗与强调色切换和重启后恢复设置。

参见 [Windows 构建与发布](WINDOWS.md) 和 [指标口径](METRICS.md)。
