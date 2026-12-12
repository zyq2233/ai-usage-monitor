# AI Usage Monitor 2.2.0

## 这次更新

- 重新设计全部十个页面和应用图标。总览可以切换总量、输入、输出，点击趋势图可核对该时间段的请求，返回时保留原筛选。
- 按 **Ctrl + K** 查找页面、模型、项目或搜索日志。新增本周、本月、每周活跃时段、可收起的侧栏和页码跳转。
- 性能页先对筛选范围内的全部 Codex 轮次排序，再分页。计时样本和缺失项分开显示。
- 校正跨时区的订阅日期、缓存写入计费和小数精度。未定价筛选在会话、明细和导出间保持一致。导出与删除各有独立的范围。
- 修正 OpenCode 消息后续结算、DeepSeek Harness 分叉边界和 Codex 日志异常行处理。
- 在「设置 → 数据源与扫描」统一查看四个来源的解析、入库、计时和异常原因。调整大批量导入时的 SQLite 页缓存与检查点间隔，保留完整事务同步。
- 在「设置 → 显示与隐私」可关闭公开价格与汇率查询。默认仍允许查询，关闭后可使用本地价格、缓存汇率和原币付款记录。

## 安装与升级

适用于 Windows x64。选择 `-setup.exe` 安装到当前用户，或解压 ZIP 运行 `AI Usage Monitor.exe`。二者使用同一个本地账本。建议先在旧版中备份并退出。2.2.0 沿用 2.1.1 的数据库结构，保留原有语言和主题。Windows 二进制文件未签署 Authenticode。

| 发行文件 | SHA-256 |
| --- | --- |
| `AI-Usage-Monitor-2.2.0-windows-x64-setup.exe` | `9e5c07c02a05e9a275ba813aa079d68a7e40b9ecd590d8c53a5261a4766af4d8` |
| `AI-Usage-Monitor-2.2.0-windows-x64.zip` | `cc7c1d7019a32a0a6bb268b4401b0ba29e57b407b42573f45f8b2ca6ea105158` |

## 验证范围

31 项核心测试、双语生产构建和 26 项便携版桌面流程通过。两种发行包都验证了九种图标尺寸、十页英文导航、切回中文、五种强调色、跟随系统、离线开关与重启后的偏好。已在 Windows x64 上从 2.1.1 升级，升级前后账本各表的内容校验一致。

[桌面使用说明](https://github.com/zyq2233/ai-usage-monitor/blob/v2.2.0/README.md) · [指标口径](https://github.com/zyq2233/ai-usage-monitor/blob/v2.2.0/docs/METRICS.md) · [架构与验证](https://github.com/zyq2233/ai-usage-monitor/blob/v2.2.0/docs/ARCHITECTURE.md)
