# AI Usage Monitor 2.2.1

## 修复 GPT-6.3 Astra 参考价缺失

- 「模型定价」已提供 `gpt-6.3-astra` 的两档标准文本参考价。打开新版或恢复旧备份时会离线补齐缺失的价格区间，保留已有的自定义费率和停用规则。已有请求无需再次扫描。
- 「检查官方价格更新」可以识别 Astra 页面直接列出的长上下文价格。在线查询只显示差异，确认后才保存新版本。
- 参考等价值按标准档计算，订阅实付和历史价格继续独立展示。

根据 [OpenAI 的 GPT-6.3 Astra 价格说明](https://developers.openai.com/api/docs/models/gpt-6.3-astra)，以下金额以每百万 Token 的美元计。超过 272,000 输入 Token 时，整条请求使用长上下文价格。

| 请求输入 Token 数 | 普通输入 | 缓存读取 | 输出 |
| --- | ---: | ---: | ---: |
| ≤ 272,000 | 8.00 | 0.40 | 40.00 |
| ≥ 272,001 | 16.00 | 0.80 | 60.00 |

## Windows x64 升级

建议先在「设置 → 备份与恢复」备份并退出旧版。运行安装包或解压便携版即可，均沿用 2.2.0 的账本格式。Windows 发行文件未签署 Authenticode。

| 发行文件 | SHA-256 |
| --- | --- |
| `AI-Usage-Monitor-2.2.1-windows-x64-setup.exe` | `da762f2c692bd4c0a04741fce1af76b13e32f8d7c63d671fd2c33c4fd0b96ebd` |
| `AI-Usage-Monitor-2.2.1-windows-x64.zip` | `669f762997bd9cb2e15a94a5ef5dcdd3837e3a94174644aa11e822fe527b7d17` |

## 验证范围

34 项核心测试和 26 项便携版桌面流程通过。已验证从 2.2.0 原地升级、旧备份恢复、价格区间边界、自定义费率保护及安装版的实际查价流程。

[指标口径](https://github.com/zyq2233/ai-usage-monitor/blob/v2.2.1/docs/METRICS.md) · [Windows 使用说明](https://github.com/zyq2233/ai-usage-monitor/blob/v2.2.1/docs/WINDOWS.md)
