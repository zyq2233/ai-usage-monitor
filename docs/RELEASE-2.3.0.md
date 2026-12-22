# AI Usage Monitor 2.3.0

- 修复 Antigravity 请求缺日期导致的筛选遗漏。首次扫描会补读现存数据库，同一响应跨轨迹去重。缺少时间证据的记录保留在全部历史。
- 总览和性能页按来源显示可用的请求耗时、首 Token 与输出速度。Codex 轮次回填只在适用时出现。
- 增加 OpenCode 会话汇总差额诊断，补充 DeepSeek Harness 历史日志计时。无法凭汇总还原已删除的请求。
- Codex 跨文件重复的初始累计值经同会话明细匹配后排除，保留原始账本行。
- Gemini 显示 Google 并增加参考价。DeepSeek 同一模型跨渠道合并参考价值，保留原始路由、实付和订阅范围。保留 GPT-6.3 Astra 定价并适配官网页面变化。

## Windows x64

升级前请备份账本并关闭旧版。安装包和便携包均未签名，沿用第 7 版账本。首次刷新可能较慢。

| 文件 | SHA-256 |
| --- | --- |
| AI-Usage-Monitor-2.3.0-windows-x64-setup.exe | 39fac95f1f94832a1ffd03f523ae546d8bd578037f44fb399846411fa929436a |
| AI-Usage-Monitor-2.3.0-windows-x64.zip | 4bf0bd95d1d8638d5c96f13527a5dfcd50d4d56ef7387f8fd15c1ccf3aa020b3 |
