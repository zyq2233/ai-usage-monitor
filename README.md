# AI Usage Monitor

**在 Windows 上查看 Codex、OpenCode、Antigravity 和 DeepSeek Harness 的用量、费用与性能。**

应用读取本机已有的用量记录。你可以按时间、模型、项目或会话查看 Token 消耗，核对订阅付款，并在有源记录支持时查看性能数据。

[下载 Windows x64 发行包](https://github.com/zyq2233/ai-usage-monitor/releases/latest) · [了解数据来源](docs/DATA_SOURCES.md) · [查询指标口径](docs/METRICS.md)

![AI Usage Monitor 深色总览，显示用量趋势、来源分布、模型排行和性能摘要](docs/images/overview.png)

*两张截图均来自 Windows 版 v2.4.0，使用独立账本中的模拟数据。*

<details>
<summary>查看浅色界面与每周活跃时段</summary>

![浅色用量分析，显示近 30 天的 Token 趋势、同期对比和每周活跃时段](docs/images/activity.png)

</details>

## 2.4.0 更新

- Codex 重扫识别累计快照的稳定身份。历史重复项核对需要原始证据，升级不会自动清空或重建个人账本。见 [备份与核对](docs/DATA_SOURCES.md#历史重复项核对)。
- 时间范围切换保持一致，跨时段未分配用量单列。性能摘要可选来源，耗时分布单列长尾。
- 成本分析可切换模型估值币种。选择付款行的「对比等值」，再指定数据源与订阅覆盖的模型，核对同周期美元参考等值与整笔实付。订阅之外的 API 用量需由用户排除。

## 开始使用

1. 从 [GitHub Releases](https://github.com/zyq2233/ai-usage-monitor/releases/latest) 下载 Windows x64 安装版 `-setup.exe`，或下载便携 ZIP，解压后运行 **AI Usage Monitor.exe**。两个文件均附有 SHA-256 校验值。目前的 Windows 发行包未签名。
2. 打开应用后等待启动扫描。首页默认看今日用量。点击日期旁的日历可选本周、本月或自定义区间。选择「全部」可查看历史。
3. 如果常用工具没有出现在列表中，到「设置 → 数据源与扫描」检查来源状态，添加自定义数据路径后选择「立即扫描」。

## 日常操作

- 按 **Ctrl + K** 搜索页面、模型或项目。用上下键选择，回车打开，Esc 关闭。也可以用搜索词查请求日志。
- 总览可切换总量、输入和输出。点击趋势图中的时间列打开该时段的记录，通过页面左上角的返回箭头回到原筛选。
- 在「用量分析」查看每周活跃时段，悬停在某个方格上查看对应星期和小时的累计 Token。
- 在「请求日志」按总量或时间排序，输入页码直接跳转。点击一行可核对来源、计费项、计时证据与字段是否缺失。
- 在「成本分析」按原币新增、编辑或删除单笔订阅支付。折算的 USD 合计会标注因缺汇率而未计入的笔数。

## 可以查看什么

| 功能 | 你能看到的内容 |
| --- | --- |
| **用量** | 总 Token、输入和输出、缓存读取和命中率。支持按工具、模型、项目或会话筛选，也可以查看单条记录。 |
| **性能** | Codex 轮次耗时、首 Token 时间和轮次输出 TPS，支持从仍可读的日志回填。请求级耗时、TTFT 和 TPS 依据各自的原始证据，缺失时界面会标明原因。 |
| **成本** | 参考 API 等价值、历史估算、来源报告费用和订阅付款分别呈现。订阅保留原币，可按最近可用的公开汇率折算成 USD。 |
| **账本** | 导出用量记录，备份和恢复本地账本。桌面和便携 CLI 使用同一套统计逻辑。 |

界面支持简体中文、English、深色、浅色和跟随系统。「设置 → 显示与隐私」提供五种强调色。左侧底部可快速切换深浅色或收起导航栏。

## 数据与联网行为

- **本地采集。** 应用以只读方式访问用量来源，把提取的计数、时间和统计维度写入自己的 SQLite。账本不保存提示词、回复正文或 API 凭证。
- **公开汇率与价格。** 打开包含外币付款的成本页时，可以请求 Frankfurter 的公开汇率。模型价格更新由你手动触发，只读取指定供应商的公开页面。请求使用固定地址，不附带你的账本、付款明细或凭证。
- **离线使用。** 在「设置 → 显示与隐私」关闭「允许查询公开价格与汇率」，应用会停止发起这两项查询。可继续使用本地费率、已有汇率缓存和原币金额。默认允许查询。
- **数据保留。** 默认账本位于 `%LOCALAPPDATA%\AI Usage Monitor\usage.sqlite`。安装版与便携版共用该路径，卸载保留账本和偏好。备份含本地来源路径和别名，分享前请检查内容。

## 命令行

在便携版解压目录打开 PowerShell。

```powershell
.\usage.cmd probe
.\usage.cmd scan
.\usage.cmd summary --range today --zone Asia/Shanghai
.\usage.cmd backfill-timings
```

使用 `.\usage.cmd --help` 查看其余命令。

## 从源码构建

需要 Windows x64、PowerShell 7 和 Node.js 22.14 或兼容的新版 Node.js。项目采用 Electron、React、TypeScript 和 SQLite。

```powershell
npm.cmd ci
node node_modules/electron/install.js
npm.cmd test
npm.cmd run build
npm.cmd run desktop
```

运行 `npm.cmd run release:windows` 可在 `release\` 生成安装 EXE、便携 ZIP 和 SHA-256 校验文件。详见 [Windows 构建与发布说明](docs/WINDOWS.md) 和 [架构与维护](docs/ARCHITECTURE.md)。

## 许可

项目源码采用 [MIT 许可证](LICENSE)。第三方依赖沿用各自的许可证，发行包随附相关许可说明。
